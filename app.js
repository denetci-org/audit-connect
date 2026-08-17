const CHUNK_SIZE = 64 * 1024;
    const MAX_BUFFERED_AMOUNT = 1024 * 1024;
    const CONNECTION_TIMEOUT = 15000;
    const ACK_TIMEOUT = 120000;

    const $ = (id) => document.getElementById(id);
    const peer = new Peer({ debug: 2 });

    let pendingIncomingRequest = null;
    let activeIncomingTransfer = null;
    let isSending = false;
    let latestReceipt = null;
    let latestReceiptHash = null;

    hydrateTargetFromUrl();

    peer.on('open', (id) => {
      $('my-id').textContent = id;
      setConnectionState('online', 'Bağlı ve hazır');
      setStatus('Teslim almaya hazır', 'Oturum kimliğiniz oluşturuldu.');
    });

    peer.on('connection', (conn) => setupIncomingConnection(conn));

    peer.on('disconnected', () => {
      setConnectionState('warning', 'Sinyal bağlantısı kesildi');
      setStatus('Bağlantı kesildi', 'PeerJS ağına yeniden bağlanılıyor…');
      try { peer.reconnect(); } catch (_) {}
    });

    peer.on('error', (err) => {
      console.error('Peer error:', err);
      setConnectionState('error', 'Bağlantı hatası');
      setStatus('PeerJS hatası', `${err.type || 'error'}: ${err.message || err}`);
    });

    function setupIncomingConnection(conn) {
      let currentFileInfo = null;
      let receivedBytes = 0;
      let fileChunks = [];

      conn.on('open', () => {
        conn.send({ type: 'receiver-ready' });
        setStatus('Gelen bağlantı kuruldu', `${conn.peer} ile güvenli kanal hazır.`);
      });

      conn.on('data', async (data) => {
        try {
          if (!data || typeof data !== 'object') return;

          if (data.type === 'batch-request') {
            pendingIncomingRequest = { conn, data };
            showRequestModal(conn.peer, data);
            setStatus('Onay bekleniyor', `${conn.peer} size ${data.fileCount || 0} dosya göndermek istiyor.`);
            return;
          }

          if (data.type === 'file-start') {
            currentFileInfo = data;
            receivedBytes = 0;
            fileChunks = [];
            updateProgress(0, data.fileName, `0 / ${formatBytes(data.fileSize)}`);
            setStatus(`Dosya alınıyor (${data.fileIndex + 1}/${data.totalFiles})`, data.fileName);
            return;
          }

          if (data.type === 'file-chunk') {
            if (!currentFileInfo) return;
            let chunk;
            if (data.chunk instanceof ArrayBuffer) {
              chunk = data.chunk;
            } else if (ArrayBuffer.isView(data.chunk)) {
              chunk = data.chunk.buffer.slice(data.chunk.byteOffset, data.chunk.byteOffset + data.chunk.byteLength);
            } else if (data.chunk instanceof Blob) {
              chunk = await data.chunk.arrayBuffer();
            } else {
              throw new Error('Desteklenmeyen dosya parçası alındı.');
            }

            fileChunks.push(chunk);
            receivedBytes += chunk.byteLength;
            const percent = currentFileInfo.fileSize === 0 ? 100 : Math.min(100, Math.floor((receivedBytes / currentFileInfo.fileSize) * 100));
            updateProgress(percent, currentFileInfo.fileName, `${formatBytes(receivedBytes)} / ${formatBytes(currentFileInfo.fileSize)}`);
            return;
          }

          if (data.type === 'file-end') {
            if (!currentFileInfo) return;

            setStatus('Bütünlük kontrol ediliyor', currentFileInfo.fileName);
            const blob = new Blob(fileChunks, { type: currentFileInfo.fileType || 'application/octet-stream' });
            const receivedHash = await calculateHash(blob);
            const ok = receivedHash === currentFileInfo.fileHash;

            if (ok) {
              addReceivedFile(blob, currentFileInfo.fileName, currentFileInfo.fileSize, receivedHash);
              if (activeIncomingTransfer) {
                activeIncomingTransfer.files.push({
                  name: currentFileInfo.fileName,
                  size: currentFileInfo.fileSize,
                  type: currentFileInfo.fileType || 'application/octet-stream',
                  sha256: receivedHash,
                  verified: true
                });
              }
              setStatus('Dosya doğrulandı', `${currentFileInfo.fileName} indirmeye hazır.`);
              updateProgress(100, currentFileInfo.fileName, formatBytes(currentFileInfo.fileSize));
            } else {
              setStatus('Hash doğrulaması başarısız', currentFileInfo.fileName);
            }

            conn.send({
              type: 'file-ack',
              fileIndex: currentFileInfo.fileIndex,
              ok,
              sha256: receivedHash,
              message: ok ? 'verified' : 'hash-mismatch'
            });

            currentFileInfo = null;
            receivedBytes = 0;
            fileChunks = [];
            return;
          }

          if (data.type === 'batch-complete') {
            setStatus('Teslim tamamlandı', 'Tüm dosyalar alındı ve SHA‑256 ile doğrulandı.');
            if (activeIncomingTransfer) {
              const receipt = {
                receiptType: 'AuditConnectTransferReceipt',
                receiptVersion: 1,
                role: 'receiver',
                transferId: activeIncomingTransfer.transferId,
                auditReference: activeIncomingTransfer.auditReference || '',
                senderLabel: activeIncomingTransfer.senderLabel || '',
                note: activeIncomingTransfer.note || '',
                senderPeerId: activeIncomingTransfer.senderPeerId,
                receiverPeerId: peer.id || '',
                requestedAt: activeIncomingTransfer.requestedAt || '',
                acceptedAt: activeIncomingTransfer.acceptedAt,
                completedAt: new Date().toISOString(),
                files: activeIncomingTransfer.files,
                integrityAlgorithm: 'SHA-256',
                disclaimer: 'Bu makbuz dosya bütünlüğü ve aktarım oturumu özetidir; kimlik doğrulama veya hukuki delil niteliği garantisi değildir.'
              };
              await publishReceipt(receipt);
              activeIncomingTransfer = null;
            }
          }
        } catch (err) {
          console.error('Incoming data error:', err);
          setStatus('Dosya alma hatası', err.message || String(err));
          if (currentFileInfo) {
            conn.send({ type: 'file-ack', fileIndex: currentFileInfo.fileIndex, ok: false, message: 'receiver-error' });
          }
        }
      });

      conn.on('error', (err) => {
        console.error('Incoming connection error:', err);
        setStatus('Gelen bağlantı hatası', err.message || String(err));
      });

      conn.on('close', () => {
        if (activeIncomingTransfer) activeIncomingTransfer = null;
        setStatus('Bağlantı kapandı', `${conn.peer} ile bağlantı sona erdi.`);
      });
    }

    $('acceptBtn').addEventListener('click', () => {
      if (!pendingIncomingRequest) return;
      const { conn, data } = pendingIncomingRequest;
      hideRequestModal();
      activeIncomingTransfer = {
        transferId: data.transferId || makeTransferId(),
        auditReference: data.auditReference || '',
        senderLabel: data.senderLabel || '',
        note: data.note || '',
        senderPeerId: conn.peer,
        requestedAt: data.requestedAt || '',
        acceptedAt: new Date().toISOString(),
        files: []
      };
      conn.send({ type: 'response', accepted: true, acceptedAt: activeIncomingTransfer.acceptedAt });
      setStatus('İstek kabul edildi', 'Dosyalar bekleniyor…');
      pendingIncomingRequest = null;
    });

    $('rejectBtn').addEventListener('click', () => {
      if (!pendingIncomingRequest) return;
      const { conn } = pendingIncomingRequest;
      hideRequestModal();
      conn.send({ type: 'response', accepted: false, rejectedAt: new Date().toISOString() });
      setStatus('İstek reddedildi', 'Gönderici bilgilendirildi.');
      pendingIncomingRequest = null;
    });

    $('sendBtn').addEventListener('click', sendFiles);

    async function sendFiles() {
      const targetId = $('target-id').value.trim();
      const files = Array.from($('file-input').files);
      const auditReference = $('audit-ref').value.trim();
      const senderLabel = $('sender-label').value.trim();
      const note = $('transfer-note').value.trim();

      if (!peer.id) return showToast('PeerJS bağlantısı henüz hazır değil.');
      if (!targetId || files.length === 0) return showToast('Alıcı ID ve en az bir dosya seçin.');
      if (targetId === peer.id) return showToast('Kendi oturum ID’nize dosya gönderemezsiniz.');
      if (isSending) return showToast('Devam eden bir gönderim var.');

      const transferId = makeTransferId();
      const requestedAt = new Date().toISOString();

      isSending = true;
      $('sendBtn').disabled = true;
      setStatus('Alıcıya bağlanılıyor', targetId);
      updateProgress(0, 'Bağlantı kuruluyor…', '—');

      const conn = peer.connect(targetId, { reliable: true, metadata: { purpose: 'audit-evidence-transfer-v3' } });
      const ackWaiters = new Map();
      let requestSent = false;
      let transferStarted = false;
      let acceptedAt = '';

      const connectionTimer = setTimeout(() => {
        if (!conn.open) {
          setStatus('Bağlantı zaman aşımı', 'Alıcı çevrimdışı olabilir veya WebRTC bağlantısı kurulamıyor olabilir.');
          finishSending();
          try { conn.close(); } catch (_) {}
        }
      }, CONNECTION_TIMEOUT);

      conn.on('open', () => {
        clearTimeout(connectionTimer);
        setStatus('Alıcıya bağlandı', 'Alıcı uygulamasının hazır mesajı bekleniyor…');
      });

      conn.on('data', async (data) => {
        try {
          if (!data || typeof data !== 'object') return;

          if (data.type === 'receiver-ready' && !requestSent) {
            requestSent = true;
            conn.send({
              type: 'batch-request',
              transferId,
              requestedAt,
              auditReference,
              senderLabel,
              note,
              fileCount: files.length,
              files: files.map(file => ({ name: file.name, size: file.size, type: file.type || 'application/octet-stream' }))
            });
            setStatus('Karşı tarafın onayı bekleniyor', `${files.length} dosya için teslim isteği gönderildi.`);
            return;
          }

          if (data.type === 'response' && !transferStarted) {
            if (!data.accepted) {
              setStatus('İstek reddedildi', 'Karşı taraf transferi kabul etmedi.');
              finishSending();
              return;
            }

            acceptedAt = data.acceptedAt || new Date().toISOString();
            transferStarted = true;
            try {
              const verifiedFiles = await sendBatch(conn, files, ackWaiters);
              conn.send({ type: 'batch-complete', transferId });
              setStatus('Teslim tamamlandı', `${files.length} dosya başarıyla gönderildi ve alıcı tarafından doğrulandı.`);
              updateProgress(100, 'Tamamlandı', `${files.length} dosya`);

              const receipt = {
                receiptType: 'AuditConnectTransferReceipt',
                receiptVersion: 1,
                role: 'sender',
                transferId,
                auditReference,
                senderLabel,
                note,
                senderPeerId: peer.id || '',
                receiverPeerId: targetId,
                requestedAt,
                acceptedAt,
                completedAt: new Date().toISOString(),
                files: verifiedFiles,
                integrityAlgorithm: 'SHA-256',
                disclaimer: 'Bu makbuz dosya bütünlüğü ve aktarım oturumu özetidir; kimlik doğrulama veya hukuki delil niteliği garantisi değildir.'
              };
              await publishReceipt(receipt);
            } catch (err) {
              console.error(err);
              setStatus('Gönderim başarısız', err.message || String(err));
            } finally {
              finishSending();
            }
            return;
          }

          if (data.type === 'file-ack') {
            const waiter = ackWaiters.get(data.fileIndex);
            if (waiter) {
              clearTimeout(waiter.timer);
              ackWaiters.delete(data.fileIndex);
              waiter.resolve(data);
            }
          }
        } catch (err) {
          console.error('Outgoing data handler error:', err);
          setStatus('Gönderim hatası', err.message || String(err));
          finishSending();
        }
      });

      conn.on('error', (err) => {
        clearTimeout(connectionTimer);
        console.error('Outgoing connection error:', err);
        setStatus('Alıcı bağlantı hatası', err.message || String(err));
        finishSending();
      });

      conn.on('close', () => {
        clearTimeout(connectionTimer);
        if (isSending) {
          setStatus('Bağlantı kapandı', 'Dosya aktarımı tamamlanmadan bağlantı kesildi.');
          finishSending();
        }
      });

      function finishSending() {
        isSending = false;
        $('sendBtn').disabled = false;
      }
    }

    async function sendBatch(conn, files, ackWaiters) {
      const verified = [];
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        setStatus(`Hash hesaplanıyor (${i + 1}/${files.length})`, file.name);
        updateProgress(0, file.name, `0 / ${formatBytes(file.size)}`);
        const fileHash = await calculateHash(file);

        setStatus(`Gönderiliyor (${i + 1}/${files.length})`, file.name);
        conn.send({
          type: 'file-start',
          fileName: file.name,
          fileSize: file.size,
          fileType: file.type || 'application/octet-stream',
          fileHash,
          fileIndex: i,
          totalFiles: files.length
        });

        await sendFileChunks(conn, file, (sent) => {
          const percent = file.size === 0 ? 100 : Math.min(100, Math.floor((sent / file.size) * 100));
          updateProgress(percent, file.name, `${formatBytes(sent)} / ${formatBytes(file.size)}`);
        });

        const ackPromise = waitForFileAck(ackWaiters, i);
        conn.send({ type: 'file-end', fileIndex: i });
        setStatus(`Alıcı doğruluyor (${i + 1}/${files.length})`, file.name);

        const ack = await ackPromise;
        if (!ack.ok) throw new Error(`${file.name}: alıcı tarafında hash doğrulaması başarısız.`);
        if (ack.sha256 && ack.sha256 !== fileHash) throw new Error(`${file.name}: alıcı hash cevabı eşleşmedi.`);

        verified.push({ name: file.name, size: file.size, type: file.type || 'application/octet-stream', sha256: fileHash, verified: true });
      }
      return verified;
    }

    async function sendFileChunks(conn, file, onProgress) {
      if (file.size === 0) { onProgress(0); return; }
      let offset = 0;
      while (offset < file.size) {
        await waitForBuffer(conn);
        const slice = file.slice(offset, offset + CHUNK_SIZE);
        const buffer = await slice.arrayBuffer();
        conn.send({ type: 'file-chunk', chunk: buffer });
        offset += buffer.byteLength;
        onProgress(offset);
      }
    }

    function waitForBuffer(conn) {
      if ((conn.dataChannel?.bufferedAmount || 0) < MAX_BUFFERED_AMOUNT) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const started = Date.now();
        const timer = setInterval(() => {
          if (!conn.open) {
            clearInterval(timer);
            reject(new Error('Bağlantı kapandı.'));
            return;
          }
          if ((conn.dataChannel?.bufferedAmount || 0) < MAX_BUFFERED_AMOUNT) {
            clearInterval(timer);
            resolve();
            return;
          }
          if (Date.now() - started > 30000) {
            clearInterval(timer);
            reject(new Error('Gönderim tamponu boşalmadı.'));
          }
        }, 30);
      });
    }

    function waitForFileAck(ackWaiters, fileIndex) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          ackWaiters.delete(fileIndex);
          reject(new Error('Alıcıdan dosya doğrulama cevabı alınamadı.'));
        }, ACK_TIMEOUT);
        ackWaiters.set(fileIndex, { resolve, reject, timer });
      });
    }

    async function calculateHash(fileOrBlob) {
      if (!crypto?.subtle) throw new Error('SHA‑256 için güvenli bağlam gerekli. Sayfayı HTTPS veya localhost üzerinden açın.');
      const arrayBuffer = await fileOrBlob.arrayBuffer();
      const hashBuffer = await crypto.subtle.digest('SHA-256', arrayBuffer);
      return bytesToHex(new Uint8Array(hashBuffer));
    }

    async function hashText(text) {
      const data = new TextEncoder().encode(text);
      const hashBuffer = await crypto.subtle.digest('SHA-256', data);
      return bytesToHex(new Uint8Array(hashBuffer));
    }

    function bytesToHex(bytes) {
      return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
    }

    function showRequestModal(peerId, data) {
      $('requestText').textContent = `${peerId} size ${data.fileCount || 0} dosya göndermek istiyor. Kabul etmeden önce referans ve dosya listesini kontrol edin.`;
      $('requestAuditRef').textContent = data.auditReference || 'Belirtilmedi';
      $('requestSenderLabel').textContent = data.senderLabel || 'Belirtilmedi';
      $('requestFiles').innerHTML = '';

      const note = data.note || '';
      $('requestNoteWrap').style.display = note ? 'block' : 'none';
      $('requestNote').textContent = note;

      (data.files || []).forEach(file => {
        const row = document.createElement('div');
        row.className = 'file-row';
        row.innerHTML = `<span class="name"></span><span class="size"></span>`;
        row.querySelector('.name').textContent = file.name;
        row.querySelector('.size').textContent = formatBytes(file.size);
        $('requestFiles').appendChild(row);
      });
      $('requestModal').classList.add('show');
    }

    function hideRequestModal() { $('requestModal').classList.remove('show'); }

    function addReceivedFile(blob, fileName, fileSize, hash) {
      const url = URL.createObjectURL(blob);
      const row = document.createElement('div');
      row.className = 'file-row';

      const left = document.createElement('div');
      left.style.minWidth = '0';
      const name = document.createElement('div');
      name.className = 'name';
      name.textContent = fileName;
      const hashEl = document.createElement('span');
      hashEl.className = 'hash-mini';
      hashEl.textContent = `SHA-256 ${shortHash(hash)}`;
      left.append(name, hashEl);

      const right = document.createElement('div');
      right.style.display = 'flex';
      right.style.alignItems = 'center';
      right.style.gap = '12px';
      const size = document.createElement('span');
      size.className = 'size';
      size.textContent = formatBytes(fileSize);
      const link = document.createElement('a');
      link.className = 'download-link';
      link.href = url;
      link.download = fileName;
      link.textContent = 'İndir';
      right.append(size, link);
      row.append(left, right);
      $('received-list').appendChild(row);
      $('receivedCard').style.display = 'block';
    }

    $('file-input').addEventListener('change', renderSelectedFiles);

    function renderSelectedFiles() {
      const files = Array.from($('file-input').files);
      $('file-list').innerHTML = '';
      files.forEach(file => {
        const row = document.createElement('div');
        row.className = 'file-row';
        row.innerHTML = `<span class="name"></span><span class="size"></span>`;
        row.querySelector('.name').textContent = file.name;
        row.querySelector('.size').textContent = formatBytes(file.size);
        $('file-list').appendChild(row);
      });
    }

    ['dragenter', 'dragover'].forEach(evt => $('dropzone').addEventListener(evt, (e) => {
      e.preventDefault();
      $('dropzone').classList.add('dragover');
    }));
    ['dragleave', 'drop'].forEach(evt => $('dropzone').addEventListener(evt, (e) => {
      e.preventDefault();
      $('dropzone').classList.remove('dragover');
    }));

    $('copyIdBtn').addEventListener('click', async () => {
      const id = $('my-id').textContent;
      if (!id || id.includes('Yükleniyor')) return;
      await copyText(id, 'Oturum ID kopyalandı.');
    });

    $('copyInviteBtn').addEventListener('click', async () => {
      if (!peer.id) return showToast('Oturum henüz hazır değil.');
      const url = new URL(location.href);
      url.searchParams.set('peer', peer.id);
      await copyText(url.toString(), 'Davet bağlantısı kopyalandı.');
    });

    $('newSessionBtn').addEventListener('click', () => {
      if (isSending) return showToast('Aktif gönderim sırasında yeni oturum başlatılamaz.');
      location.href = location.pathname + location.hash;
    });

    $('downloadReceiptBtn').addEventListener('click', () => {
      if (!latestReceipt) return showToast('Henüz bir teslim makbuzu yok.');
      const blob = new Blob([JSON.stringify(latestReceipt, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `kanit-gecidi-makbuz-${latestReceipt.transferId}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    });

    $('copyReceiptHashBtn').addEventListener('click', async () => {
      if (!latestReceiptHash) return showToast('Henüz bir makbuz hash’i yok.');
      await copyText(latestReceiptHash, 'Makbuz SHA‑256 hash’i kopyalandı.');
    });

    async function publishReceipt(receipt) {
      latestReceipt = receipt;
      latestReceiptHash = await hashText(canonicalJson(receipt));
      receipt.receiptSha256 = latestReceiptHash;

      $('receiptTransferId').textContent = receipt.transferId || '—';
      $('receiptRole').textContent = receipt.role === 'sender' ? 'Gönderici' : 'Alıcı';
      $('receiptAuditRef').textContent = receipt.auditReference || 'Belirtilmedi';
      $('receiptFileCount').textContent = String(receipt.files?.length || 0);
      $('receiptCard').style.display = 'block';
    }

    function canonicalJson(value) {
      if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
      if (value && typeof value === 'object') {
        return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
      }
      return JSON.stringify(value);
    }

    function hydrateTargetFromUrl() {
      try {
        const peerParam = new URL(location.href).searchParams.get('peer');
        if (peerParam) $('target-id').value = peerParam;
      } catch (_) {}
    }

    function makeTransferId() {
      if (crypto?.randomUUID) return crypto.randomUUID();
      return `kg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    }

    async function copyText(text, successMessage) {
      try {
        await navigator.clipboard.writeText(text);
        showToast(successMessage);
      } catch (_) {
        showToast(text);
      }
    }

    function shortHash(hash) {
      if (!hash) return '—';
      return `${hash.slice(0, 12)}…${hash.slice(-10)}`;
    }

    function updateProgress(percent, fileName = '—', bytes = '—') {
      const safe = Math.max(0, Math.min(100, percent || 0));
      $('progressBar').style.width = `${safe}%`;
      $('progressText').textContent = `${safe}%`;
      $('progressFile').textContent = fileName;
      $('progressBytes').textContent = bytes;
    }

    function setStatus(title, detail = '') {
      $('status').textContent = title;
      $('statusDetail').textContent = detail;
    }

    function setConnectionState(type, text) {
      $('connectionText').textContent = text;
      const dot = $('connectionDot');
      dot.style.background = type === 'online' ? 'var(--success)' : type === 'error' ? 'var(--danger)' : 'var(--warning)';
    }

    function showToast(message) {
      const toast = $('toast');
      toast.textContent = message;
      toast.classList.add('show');
      clearTimeout(showToast.timer);
      showToast.timer = setTimeout(() => toast.classList.remove('show'), 2400);
    }

    function formatBytes(bytes) {
      if (!Number.isFinite(bytes) || bytes < 0) return '—';
      if (bytes === 0) return '0 B';
      const units = ['B', 'KB', 'MB', 'GB', 'TB'];
      const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
      const value = bytes / Math.pow(1024, i);
      return `${value.toFixed(i === 0 ? 0 : value >= 10 ? 1 : 2)} ${units[i]}`;
    }
