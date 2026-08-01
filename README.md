# Ortaklık Takip Platformu

Kapalı bir çevre içinde yürüyen **anonim şirket ortaklığı** için takip paneli.
Ortak üye olur, şirketin IBAN'ını görür, parayı gönderir, dekontu yükler; yönetim
onaylayınca payı pay defterine işlenir. Makinelerin kaçının aktif iş yaptığı,
doluluk oranı, kâr dağıtımı ve çıkış kuralları aynı yerden takip edilir.

İş modeli **3D baskı ile başlar**; kârlı bir düzen kurulduktan sonra sıradaki
makine fırsata göre seçilir (CNC, fiber lazer, nakış ya da başka bir hat).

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
npm run seed     # demo: 10 ortak, 3+1 makine, 8 iş, 18 gider, tahsilat, oylama, belgeler
npm start        # http://localhost:3000
npm run backup   # elle yedek (sunucu zaten günde bir alır)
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

### Aşama merdiveni

Kuralların bir kısmı sabit değildir — **toplanan sermaye** (onaylı dekont toplamı)
büyüdükçe gevşer. Erken aşama daha sıkıdır; şirket kendini ispatladıkça açılır.

| Toplanan sermaye | Ne değişir |
|---|---|
| `0 – 2.500.000` | Dağıtılabilir kârın **%50'si acil durum fonunda** tutulur · erken çıkışta **%15 iskonto** · kurucu payı **doğmaz** |
| `2.500.000` | Acil durum fonu durur · çıkış iskontosu kalkar · dağıtılan kâr iki katına çıkar |
| `5.000.000` *(veya 100 ortak)* | **Kurucu payı başlar** · **kapalı çevre kapanır**, yeni ortak alınmaz |
| `7.500.000` | **Geçmiş emek primi** gündeme gelir — YK önerir, ortaklar sistemden oylar; nakit ya da paya çevrilerek ödenir |

Yönetim kurulu üyesinin tek imza karar limiti de buna bağlıdır: toplanan
sermayenin **%20'si**, tavan yoktur (500.000 TL'de 100.000, 5.000.000 TL'de 1.000.000).

`src/rules.js` içindeki `phase()` bu durumu tek yerden hesaplar; bütün ekranlar
ve kural kontrolleri onu okur.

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
| Erken çıkış iskontosu %15 | Hedef sermayeye kadar: alıcı tam öder, satıcı %85 alır, %15 şirkette kalır |

İskonto bilinçli olarak alıcıya değil şirkete gider — yoksa "kalan ortaklara
kalsın" amacı gerçekleşmez. Şirkette kalan kısım özsermayeye eklenir ve bir
sonraki değerlemede birim pay değerini yükseltir.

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
  **Toplanan sermaye 5.000.000 TL'ye ulaşana kadar bu pay hiç doğmaz** — biriktirilmez,
  sonradan da talep edilmez (tam feragat).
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

### Ücretlendirme — garanti + prim

```
Ödenen = taban + min( prim payı , kişiye özel tavan )      # prim_mode = additive (varsayılan)
Ödenen = max( taban , min( prim payı , tavan ) )           # prim_mode = offset
```

- **Taban** kanunen zorunludur (İş Kanunu m.39) ve her iki yapıda da ödenir. Peşin ücret
  feragati geçersiz sayılabilir, sigortasız çalıştırmanın SGK yaptırımı bütün ortaklara
  yansır — bu yüzden "gönüllü çalışma" tercih edilmedi.
- **Garanti + prim** varsayılandır: prim her dönem taban üstüne eklenir, yani fiilen ödenir.
  Mahsuplu yapıda prim ancak brüt kâr `taban × çalışan × 100/havuz%` eşiğini aşarsa
  tabanı geçer; küçük ölçekte bu eşik ulaşılamaz kalır ve model sabit ücretten farksız
  çalışır. Sistem o durumda uyarı verir.
- **Prim havuzu** brüt kârın %10'u, çalışan sayısına eşit bölünür. Ciro değil brüt kâr
  esas alınır: yüksek cirolu ama düşük marjlı bir işte prim, kazanılmamış paradan ödenmesin.
- **Tavan** taban × katsayı (varsayılan 3). Kişi bazında ayarlanır — kalifiye farkı YK
  kararıyla yansıtılır. Kanuni zorunluluk değil, tasarım tercihi: prim kâr şelalesinden
  önce düşer, sınırsız olursa yatıran ortağın payını eritir.

İki uyarı `rules.js` içinde hesaplanır ve dağıtım ekranında gösterilir:

| Uyarı | Ne zaman | Neden önemli |
|---|---|---|
| Taban kârı aşıyor | `floorTotal > gross` | Şirket bordrodan zarar ediyor; taban ödenmek zorunda |
| Prim fiilen ödenmiyor | mahsuplu yapıda prim < taban | Model sabit ücretten farksız çalışıyor demektir; eşik ekranda gösterilir |

`compensation_model` ayarı `salary` yapılırsa eski model (piyasa ücreti + ertelenmiş
alacak) devreye girer.

### Gelir, gider ve kasa

Brüt kâr **elle yazılmaz**, kayıtlardan hesaplanır:

```
Brüt kâr = dönem geliri − (iş maliyetleri + şirket giderleri)
```

- `expenses` — kategori, KDV, tedarikçi, fatura görseli, makine bazlı maliyet
- `payments` — iş bazlı tahsilat; fatura tarihi ve vadeden gecikme hesaplanır
- `receivables()` — 30/60/90+ gün alacak yaşlandırma
- `cashPosition()` — giren (sermaye + tahsilat + devir kesintisi) eksi çıkan
  (gider + iş maliyeti + ücret + dağıtım)

Elle geçersiz kılma mümkündür ama ekranda ayrıca işaretlenir ve denetim izine düşer.

### Ortak oylaması

`votes` + `vote_ballots`. Oy ağırlığı **oyun kullanıldığı andaki pay adedi**.
Nisap (`quorum_pct`) katılım üzerinden, kabul eşiği (`pass_pct`) evet+hayır üzerinden
hesaplanır. Oylar açıktır; kim ne oy verdi hem yönetim hem ortak ekranında görünür.
Kapalı oylamaya oy verilemez.

### Madde 5 — Kâr dağıtımı

Brüt kâr girilir, gerisi otomatik:

```
Brüt kâr
− Çalışan ortak ücretleri        (fiilen ödenen; kâr payından ÖNCE gelen gider)
= Net kâr
− Kanuni yedek akçe %5           (sermayenin %20'sine kadar; birikmiş tutar takip edilir)
− Yatırım / yenileme fonu %35    (ayarlanabilir, önerilen aralık %30–40)
= Dağıtılabilir kâr
− Acil durum fonu %50            (yalnız 2.500.000 TL eşiğine kadar)
− Kurucu intifa payı %10         (TTK 348 tavanı; 5.000.000 TL eşiğine kadar sıfır)
= Paylara oranla dağıtılan
− Kâr payı stopajı               (ayardan; ücretten kesilmez, sadece kâr payı ve intifadan)
= Ortağın hesabına yatan net
```

Her dağıtım satırında brüt, stopaj ve net ayrı ayrı saklanır (`distribution_lines`).
Stopaj oranı mevzuatla değişir — `withholding_tax_pct` ayarından güncellenmelidir.

Erken aşamada 100 TL net kârın **~31 TL'si** ortaklara ulaşır; her iki eşik de
aşıldıktan sonra ~56 TL. Fonda tutulan kısım kaybolmaz — özsermayeye, dolayısıyla
pay değerine yazılır.

**Ertelenmiş emek alacağı.** Hedef sermayeye kadar çalışan ortaklar asgari ücretle
ve **sigortalı** çalışır; piyasa karşılığı ile aradaki fark her dönem
`distribution_lines` içinde `kind='deferred'` satırı olarak kayda geçer ve tüm
ortaklara görünür. Tamamen ücretsiz çalıştırma bilinçli olarak tercih edilmedi:
peşin ücret feragati iş mahkemesinde geçersiz sayılabilir ve sigortasız
çalıştırmanın SGK yaptırımı bütün ortaklara yansır.

Dağıtım önce **taslak** olarak kaydedilir, onaylanana kadar ortaklara görünmez.
Onaylanınca her ortak kendi payını "Kâr Payları" ekranında kalem kalem görür.

### Madde 6 — İzinsiz halka arz sınırı

- Kapalı çevre iki eşikten biriyle kapanır: **100 ortak** ya da **5.000.000 TL**
  toplanan sermaye — hangisi önce gelirse. Kapanınca kayıt formu, üye onayı ve
  yeni dekont kabulü hep birlikte durur.
- Sonrasında "reklam verip herkese açmak" bir seçenek değildir: reklam ve genel
  çağrı doğrudan halka arzdır, SPK izni ve izahname gerektirir. Halktan yasal
  yolla para toplamanın yolu **SPK lisanslı paya dayalı kitle fonlaması
  platformlarıdır**; tutar sınırları ve platform şartları avukat/mali müşavirle
  fiyatlandırılmalıdır.
- Üyelik açık değildir — her başvuru yönetim kurulu onayından geçer.
- Platform getiri vaadi içermez; sadece geçmiş dağıtımları gösterir.
- Duyuru ekranında bu sınır yönetime hatırlatılır.

### Madde 7 — İşletme kuralları

- **Doluluk eşiği:** Bekleyen iş yükü ÷ çalışabilir kapasite. Planlanan ve
  bakımdaki makineler paydaya girmez — bugün iş alamayacak bir tezgâh oranı
  yapay olarak düşürmemeli. Eşik (varsayılan %60) geçilmeden yeni makine
  alınmaması gerektiği ilgili ekranlarda yazar.
- **Sıralı makine alımı:** 3D baskı ile başlanır (giriş maliyeti en düşük hat).
  Sıradaki makine türü baştan sabitlenmez — somut iş bağlantısı hangi hatta varsa
  o alınır.
- **Yönetim kurulu:** Üye sayısı ayarlardadır. Tek imza karar limiti sabit tutar
  değil, toplanan sermayenin yüzdesidir (`board_solo_pct`, varsayılan %20) —
  tavan yoktur, sermaye büyüdükçe limit birlikte büyür.
- **Fiyatlama:** `priceQuote()` amortisman (alım bedeli ÷ kapasite × 60 ay) + elektrik
  + işçilik + genel gider payından saat maliyetini, oradan hedef marjla teklif fiyatını
  hesaplar. Yanlış fiyatlama küçük atölyelerin bir numaralı batma sebebidir.

### Belge arşivi ve yedekleme

`documents` tablosu — ortaklar sözleşmesi, esas sözleşme, YK kararları, eksper raporu.
**Bütün ortaklara açıktır**; kişisel veri içeren belge yüklenmemelidir.

Yedekleme sunucu açılışında ve günde bir çalışır (`src/backup.js`), better-sqlite3'ün
`backup()` API'siyle tutarlı kopya alır — WAL açıkken düz dosya kopyası bozuk yedek
üretebilirdi. Son 14 yedek saklanır, elle almak için `npm run backup`.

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
