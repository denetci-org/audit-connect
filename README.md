# AuditConnect

AuditConnect, denetim kanıtlarının ve ilgili çalışma dosyalarının iki tarayıcı arasında iletilmesi için geliştirilmiş, statik olarak çalışabilen bir P2P dosya aktarım uygulamasıdır.

Uygulama; alıcı onayı, denetim referansı, SHA-256 bütünlük doğrulaması ve işlem sonunda indirilebilir JSON teslim makbuzu sağlar. Ayrı bir uygulama sunucusu gerektirmeden GitHub Pages üzerinde yayınlanabilir.

## Özellikler

- Tarayıcıdan tarayıcıya dosya aktarımı
- Alıcı oturum ID'si ve paylaşılabilir davet bağlantısı
- Transfer başlamadan önce alıcı onayı
- Birden fazla dosyanın tek teslim isteğinde gönderilmesi
- Denetim / talep referansı ekleme
- Gönderici etiketi ve açıklama alanı
- Dosya bazında SHA-256 bütünlük doğrulaması
- Aktarım ilerleme durumu
- Doğrulanmış dosyaları tarayıcıdan indirme
- Transfer ID ve dosya hash'lerini içeren JSON teslim makbuzu
- Makbuz için ayrıca SHA-256 özeti
- Responsive arayüz
- Tamamen statik GitHub Pages dağıtımı

## Nasıl çalışır?

1. Alıcı AuditConnect'i açar ve kendisine oluşturulan oturum ID'sini göndericiyle paylaşır.
2. Gönderici alıcı ID'sini, denetim referansını ve iletmek istediği dosyaları seçer.
3. AuditConnect iki taraf arasında PeerJS/WebRTC bağlantısı kurar.
4. Alıcı gelen teslim isteğini ve dosya listesini görür; kabul veya reddeder.
5. Kabul edilen dosyalar parçalar halinde aktarılır.
6. Her dosya için gönderici tarafında SHA-256 özeti hesaplanır.
7. Alıcı dosyayı aldıktan sonra aynı özeti yeniden hesaplar ve iki değeri karşılaştırır.
8. Doğrulama başarılıysa dosya indirmeye açılır ve transfer sonunda teslim makbuzu oluşturulur.

> SHA-256 kontrolü dosyanın aktarım sırasında değişip değişmediğini doğrulamak için kullanılır. Gönderen kişinin kimliğini, belgenin kaynağını veya hukuki delil niteliğini tek başına kanıtlamaz.

## Proje yapısı

```text
.
├── index.html      # Sayfa yapısı ve PeerJS bağımlılığı
├── styles.css      # Arayüz stilleri
├── app.js          # P2P aktarım, doğrulama, makbuz ve UI davranışları
└── README.md
```

## Yerelde çalıştırma

Projeyi klonlayın veya dosyaları aynı klasöre indirin.

```bash
git clone <repository-url>
cd <repository-directory>
python3 -m http.server 8080
```

Ardından tarayıcıda şu adresi açın:

```text
http://localhost:8080
```

`file://` üzerinden doğrudan açmak yerine bir yerel HTTP sunucusu kullanılması önerilir. Web Crypto API için güvenli bağlam gerekir; `localhost` geliştirme ortamında bu amaçla kullanılabilir.

## Teslim makbuzu

Başarılı bir transferden sonra AuditConnect her iki tarafta da bir teslim makbuzu oluşturabilir. Makbuz JSON formatındadır ve aşağıdaki türde bilgileri içerir:

- Makbuz türü ve sürümü
- Gönderici / alıcı rolü
- Transfer ID
- Denetim referansı
- Gönderici etiketi
- Açıklama
- Gönderici ve alıcı Peer ID'leri
- İstek, kabul ve tamamlanma zamanları
- Dosya adı, boyutu ve MIME türü
- Her dosyanın SHA-256 özeti
- Bütünlük doğrulama sonucu

Makbuz tarayıcıda üretilir ve uygulama tarafından kalıcı bir veritabanına kaydedilmez.

## Güvenlik notları

AuditConnect mevcut haliyle hafif, statik bir dosya iletim aracıdır. Üretim veya yüksek hassasiyetli denetim süreçlerinde aşağıdaki noktalar ayrıca değerlendirilmelidir:

- Peer ID bir kullanıcı kimliği veya kurumsal kimlik doğrulaması değildir.
- SHA-256 bütünlük sağlar; dijital imza veya belge kaynağı doğrulaması sağlamaz.
- İndirilen JSON makbuzu dijital olarak imzalanmış değildir ve sonradan değiştirilebilir.
- Tarayıcı kapatıldığında uygulama içindeki transfer geçmişi kalıcı olarak tutulmaz.
- Eş bulma ve bağlantı kurulumu için PeerJS altyapısından yararlanılır.
- `index.html` şu anda PeerJS kütüphanesini harici CDN üzerinden yükler. Kontrollü kurumsal kullanımda bağımlılığın self-host edilmesi ve Content Security Policy gibi ek önlemler değerlendirilmelidir.
- Hassas veya düzenlemeye tabi veriler için kurumun bilgi güvenliği, veri sınıflandırma ve saklama politikaları dikkate alınmalıdır.