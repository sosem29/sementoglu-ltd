# Ortaklık Takip Platformu

Kapalı bir çevre içinde yürüyen **anonim şirket ortaklığı** için takip paneli.
Ortak üye olur, şirketin IBAN'ını görür, parayı gönderir, dekontu yükler; yönetim
onaylayınca payı pay defterine işlenir. Makinelerin kaçının aktif iş yaptığı,
doluluk oranı, kâr dağıtımı ve çıkış kuralları aynı yerden takip edilir.

Ayırt edici tarafı: **ortaklar sözleşmesindeki kurallar metin olarak değil, kod
olarak duruyor.** 24 aylık bağlılık süresi dolmadan çıkış talebi açılamaz, ihbar
süresi dolmadan pay pazara çıkamaz, pencere kapalıyken devir tamamlanamaz,
yıllık %20 tavanı aşan devir kaydedilemez. Sistem bunları kendi denetler.

> **Demo.** Gerçek para transferi yapmaz, gerçek IBAN içermez. Hukuki tavsiye
> değildir — esas sözleşme, kurucu intifa senedi ve bağlam hükmü için avukata,
> vergi ve değerleme tarafı için mali müşavire danışılmalıdır.

---

## Kurulum

Node.js 20+ dışında hiçbir şey gerekmez. Veritabanı tek bir dosya, harici servis yok.

```bash
npm install
npm run seed     # demo verisi: 10 ortak, 4 makine, 8 iş, değerleme, kâr dağıtımı
npm start        # http://localhost:3000
```

`npm run dev` dosya değişince otomatik yeniden başlatır.

### Demo giriş bilgileri

Parola hepsinde `demo1234`.

| Hesap | Rol | Ne gösterir |
|---|---|---|
| `admin@demo.local` | Yönetim kurulu | Dekont onayı, değerleme, kâr dağıtımı, devir onayı |
| `elif@demo.local` | Ortak | Bağlılık süresi dolmuş — çıkış talebi açabilir |
| `onur@demo.local` | Ortak | Bağlılık süresi dolmamış — çıkış engelli görünür |
| `selin@demo.local` | Aday | Üyeliği onay bekliyor |

`npm run seed` her çalıştığında veriyi sıfırlar.

---

## Kullanılan araçlar

Hepsi ücretsiz ve açık kaynak; hiçbiri ücretli plan, API anahtarı veya harici
servis istemez.

| Araç | Lisans | Ne için |
|---|---|---|
| [Node.js](https://nodejs.org) | MIT | Çalışma ortamı |
| [Express](https://expressjs.com) | MIT | HTTP sunucusu ve yönlendirme |
| [better-sqlite3](https://github.com/WiseLibs/better-sqlite3) | MIT | Veritabanı (tek dosya, sunucu gerektirmez) |
| [EJS](https://ejs.co) | Apache-2.0 | Sunucu tarafı şablonlar |
| [express-session](https://github.com/expressjs/session) | MIT | Oturum yönetimi |
| [Multer](https://github.com/expressjs/multer) | MIT | Dekont dosyası yükleme |

Bilerek **kullanılmayanlar:** build adımı yok (webpack/vite yok), CSS çatısı yok
(Tailwind yok), CDN'den çekilen hiçbir şey yok, parola için harici kütüphane yok
(Node'un yerleşik `scrypt`'i kullanılıyor). Oturum deposu da `better-sqlite3`
üzerine elle yazıldı (`src/session-store.js`) — ikinci bir native bağımlılık
kurmamak için. İnternet olmadan da çalışır.

---

## Dosya düzeni

```
server.js                 Express kurulumu, ortak şablon değişkenleri
src/
  schema.sql              Veritabanı şeması
  db.js                   Bağlantı + ayarlar (kural sayıları burada tutulur)
  rules.js                KURAL MOTORU — sözleşme maddelerinin koda dökülmüş hâli
  auth.js                 scrypt parola, oturum, rol kontrolü
  session-store.js        better-sqlite3 tabanlı oturum deposu
  seed.js                 Demo verisi
  routes/
    public.js             Kayıt, giriş, kurallar sayfası
    member.js             Ortak paneli
    admin.js              Yönetim kurulu paneli
views/                    EJS şablonları
public/css/style.css      Tasarım (açık + koyu tema)
data/                     Veritabanı ve yüklenen dekontlar (git'e girmez)
```

---

## Kurallar nasıl uygulanıyor

Tüm sayısal değerler **Ayarlar** ekranından değiştirilebilir; madde değişirse
kod değil ayar değişir. `src/rules.js` bunları okuyup uygular.

### Madde 1 — Likidite ve çıkış

Çıkış, şirketin ortağa para vermesi değil, **payın başkasına satılmasıdır.**
Şirket kendi payını satın almaz (TTK 379). Bir çıkış talebi şu zincirden geçer:

```
Talep → İhbar süresi (3 ay) → Pay pazarı → Alıcı eşleşmesi
      → Yönetim kurulu onayı (bağlam hükmü) → Devir penceresi → Pay defteri
```

Sistem her adımda engel koyar:

| Kural | Nerede uygulanıyor |
|---|---|
| Bağlılık süresi 24 ay | Talep açılırken ve devir tamamlanırken kontrol edilir |
| İhbar süresi 3 ay | Süre dolmadan "Pazara aç" düğmesi çalışmaz |
| Yıllık tavan %20 | Bekleyen talepler de rezerve sayılır, tavan aşılamaz |
| 3 ayda bir pencere | Pencere kapalıyken "Devri tamamla" reddedilir |
| Bağlam hükmü | YK onayı olmadan devir tamamlanamaz |

Ortak "Çıkış" ekranında bu maddelerin hangisinin yeşil hangisinin kırmızı
olduğunu gerekçesiyle görür — reddedilince neden reddedildiğini anlar.

### Madde 2 — Anonim şirket

Devir akışı A.Ş. varsayımına göre kurgulanmıştır: nama yazılı pay senedinde
**ciro + teslim + pay defterine kayıt**. Noter ve tescil adımı yoktur.
Pay defteri `share_ledger` tablosudur; her hareket ayrı satırdır, bakiye
silinmez, hareketlerin toplamıdır.

### Madde 3 — Kurucunun payı

Üç kalem birbirinden ayrı tutulur ve dağıtım ekranında ayrı satırlarda görünür:

- **Kurucu intifa senedi** — dağıtılabilir kârın %10'u (TTK 348 tavanı; ayarda
  10'un üzerine çıkılsa bile kod bunu kırpar). Kullanıcıda `is_founder` işareti.
- **Yönetim/çalışma ücreti** — `is_working_partner` + aylık ücret alanı.
- **Normal pay** — sermaye karşılığı, diğer ortaklarla aynı statüde.

### Madde 4 — Pay değeri

```
Birim pay değeri = (Özsermaye + Ekipman rayiç değeri − Ekipman defter değeri) ÷ Toplam pay
```

Değerleme ekranında dönem açılır, eksper adı kaydedilir, birim değer hesaplanır.
**Bir sonraki değerlemeye kadar tüm giriş ve çıkışlar bu fiyattan yapılır** —
dekont onayında da, pay devrinde de aynı fiyat kullanılır, pazarlık yoktur.
Yeni sermaye girdiğinde özsermaye ve toplam pay güncellenir, birim fiyat sabit kalır.

### Madde 5 — Kâr dağıtımı

Brüt kâr girilir, gerisi otomatik:

```
Brüt kâr
− Çalışan ortak ücretleri        (kâr payından ÖNCE gelen gider)
= Net kâr
− Kanuni yedek akçe %5           (sermayenin %20'sine kadar; birikmiş tutar takip edilir)
− Yatırım / yenileme fonu %35    (ayarlanabilir, önerilen aralık %30–40)
= Dağıtılabilir kâr
− Kurucu intifa payı %10         (TTK 348 tavanı)
= Paylara oranla dağıtılan
```

Dağıtım önce **taslak** olarak kaydedilir, onaylanana kadar ortaklara görünmez.
Onaylanınca her ortak kendi payını "Kâr Payları" ekranında kalem kalem görür.

### Madde 6 — İzinsiz halka arz sınırı

- Ortak sayısı tavanı ayardan gelir (varsayılan 50); tavan dolunca kayıt formu
  kapanır ve admin onay veremez.
- Üyelik açık değildir — her başvuru yönetim kurulu onayından geçer.
- Platform getiri vaadi içermez; sadece geçmiş dağıtımları gösterir.
- Duyuru ekranında bu sınır yönetime hatırlatılır.

### Madde 7 — İşletme kuralları

- **Doluluk eşiği:** Bekleyen iş yükü ÷ çalışabilir kapasite. Planlanan ve
  bakımdaki makineler paydaya girmez — bugün iş alamayacak bir tezgâh oranı
  yapay olarak düşürmemeli. Eşik (varsayılan %60) geçilmeden yeni makine
  alınmaması gerektiği ilgili ekranlarda yazar.
- **Yönetim kurulu:** Üye sayısı ve tek imza karar limiti ayarlardadır.

---

## Güvenlik notları

Demo olarak yazıldı; kendi çevrenizde gerçek veriyle kullanacaksanız:

- `SESSION_SECRET` ortam değişkenini mutlaka ayarlayın (varsayılan sabit bir
  değerdir, oturum çalınabilir).
- HTTPS arkasına koyun ve `cookie.secure = true` yapın.
- Dekontlar `data/uploads/` altında tutulur ve yalnızca dosya sahibi ile
  yönetim erişebilir; yine de bu klasörü yedekleyin, web sunucusundan
  doğrudan servis etmeyin.
- `data/` klasörü `.gitignore` içindedir — veritabanı ve dekontlar repoya girmez.

## Ortam değişkenleri

| Değişken | Varsayılan | Açıklama |
|---|---|---|
| `PORT` | `3000` | Sunucu portu |
| `SESSION_SECRET` | sabit demo değeri | Oturum imzalama anahtarı |
| `DATA_DIR` | `./data` | Veritabanı ve yüklemelerin yeri |
