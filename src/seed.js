'use strict';

/**
 * Demo verisi. `npm run seed` ile çalışır.
 * Gerçek kişi/IBAN içermez — hepsi uydurmadır, panelden değiştirilebilir.
 */

const { db, setSetting, getNumber, seedDefaultSettings } = require('./db');
const { hashPassword, makeRefCode } = require('./auth');
const R = require('./rules');

const iso = (d) => d.toISOString().slice(0, 10);
const monthsAgo = (n) => {
  const d = new Date();
  d.setUTCMonth(d.getUTCMonth() - n);
  return iso(d);
};
const daysFromNow = (n) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + n);
  return iso(d);
};

function reset() {
  for (const t of [
    'distribution_lines', 'distributions', 'transfers', 'share_ledger', 'deposits',
    'jobs', 'machines', 'valuations', 'announcements', 'audit_log', 'users', 'windows',
  ]) {
    db.prepare(`DELETE FROM ${t}`).run();
  }
  try { db.prepare('DELETE FROM sqlite_sequence').run(); } catch { /* henüz oluşmamış */ }
  // Ayarları da sıfırla ki güncel varsayılanlar yüklensin.
  db.prepare('DELETE FROM settings').run();
  seedDefaultSettings();
}

const PEOPLE = [
  { name: 'Sabri Sementoğlu', email: 'admin@demo.local', role: 'admin', founder: 1, worker: 1, salary: 45000, amount: 50000, joined: 30 },
  { name: 'Ayşe Korkmaz',     email: 'ayse@demo.local',   worker: 1, salary: 38000, amount: 50000, joined: 30 },
  { name: 'Mehmet Aydın',     email: 'mehmet@demo.local', amount: 50000, joined: 30 },
  { name: 'Elif Şahin',       email: 'elif@demo.local',   amount: 50000, joined: 29 },
  { name: 'Burak Demir',      email: 'burak@demo.local',  amount: 50000, joined: 29 },
  { name: 'Zeynep Yıldız',    email: 'zeynep@demo.local', amount: 50000, joined: 28 },
  { name: 'Can Öztürk',       email: 'can@demo.local',    amount: 50000, joined: 26 },
  { name: 'Deniz Arslan',     email: 'deniz@demo.local',  amount: 50000, joined: 18 },
  { name: 'Merve Kaya',       email: 'merve@demo.local',  amount: 50000, joined: 12 },
  { name: 'Onur Çelik',       email: 'onur@demo.local',   amount: 50000, joined: 6 },
  // Onay bekleyen aday — admin ekranında "onayla" akışını göstermek için
  { name: 'Selin Ateş',       email: 'selin@demo.local',  pending: true },
];

// Başlangıç: 3D baskı. Sonraki makine türü fırsata göre seçilir —
// CNC, fiber lazer, nakış makinesi ya da o gün önümüze çıkan başka bir hat.
const MACHINES = [
  {
    name: '3D Printer 1', type: 'Endüstriyel 3D Printer', model: 'FDM 400×400×450', status: 'active',
    purchase_price: 68000, fair_value: 72000, purchase_date: monthsAgo(29),
    capacity_hours_month: 320, location: 'Atölye A', note: 'İlk makine. Nakit akışı buradan oturdu.',
  },
  {
    name: '3D Printer 2', type: 'Endüstriyel 3D Printer', model: 'FDM 400×400×450', status: 'active',
    purchase_price: 68000, fair_value: 71000, purchase_date: monthsAgo(14),
    capacity_hours_month: 320, location: 'Atölye A', note: 'Doluluk %60 eşiği geçilince alındı.',
  },
  {
    name: '3D Printer 3 (reçine)', type: 'Reçine 3D Printer', model: 'SLA 300×300', status: 'maintenance',
    purchase_price: 41000, fair_value: 36000, purchase_date: monthsAgo(6),
    capacity_hours_month: 200, location: 'Atölye A', note: 'Yüksek çözünürlük işleri için. Tank değişimi bekleniyor.',
  },
  {
    name: 'Sıradaki makine (belirlenmedi)', type: 'Fırsata göre seçilecek', model: '—', status: 'planned',
    purchase_price: 0, fair_value: 0, purchase_date: null,
    capacity_hours_month: 200, location: '—',
    note: 'CNC, fiber lazer, nakış ya da başka bir hat olabilir. Somut iş bağlantısı ve doluluk eşiği sağlanınca yönetim kurulu karar verir.',
  },
];

const JOBS = [
  { machine: 1, title: 'Kalıp öncesi numune (ABS, 60 adet)', customer: 'Otomotiv Yan Sanayi',  status: 'running', hours_planned: 150, hours_done: 58, revenue: 62000, cost: 24000, due: daysFromNow(9) },
  { machine: 1, title: 'Yedek parça üretimi (naylon)',       customer: 'Makine İmalat Ltd.',   status: 'running', hours_planned: 110, hours_done: 30, revenue: 44000, cost: 17000, due: daysFromNow(17) },
  { machine: 1, title: 'Mimari maket seti',                  customer: 'Mimarlık Ofisi',       status: 'queued',  hours_planned: 70,  hours_done: 0,  revenue: 26000, cost: 9000,  due: daysFromNow(26) },
  { machine: 2, title: 'Aparat ve fikstür üretimi',          customer: 'Beyaz Eşya Tedarikçisi', status: 'running', hours_planned: 140, hours_done: 42, revenue: 58000, cost: 22000, due: daysFromNow(6) },
  { machine: 2, title: 'Tanıtım ürünü (200 adet)',           customer: 'Reklam Ajansı',        status: 'queued',  hours_planned: 95,  hours_done: 0,  revenue: 31000, cost: 11000, due: daysFromNow(21) },
  { machine: 2, title: 'Seri aparat üretimi — Şubat',        customer: 'Beyaz Eşya Tedarikçisi', status: 'done',  hours_planned: 180, hours_done: 180, revenue: 76000, cost: 29000, due: monthsAgo(1) },
  { machine: 3, title: 'Diş modeli / yüksek çözünürlük',     customer: 'Medikal Laboratuvar',  status: 'done',    hours_planned: 90,  hours_done: 90, revenue: 38000, cost: 13000, due: monthsAgo(2) },
  { machine: 1, title: 'Prototip gövde (PETG)',              customer: 'Elektronik Girişim',   status: 'done',    hours_planned: 60,  hours_done: 60, revenue: 21000, cost: 7000,  due: monthsAgo(3) },
];

function run() {
  reset();

  // --- ayarlar
  setSetting('company_name', 'Örnek Üretim A.Ş.');
  setSetting('account_holder', 'Örnek Üretim A.Ş.');
  setSetting('bank_name', 'Demo Bankası A.Ş.');
  setSetting('iban', 'TR12 0006 4000 0011 2345 6789 01');

  // --- kuruluş değerlemesi (nominal 1 TL)
  db.prepare(
    `INSERT INTO valuations(period_label, equity, equipment_fair_value, equipment_book_value,
        total_shares, unit_value, appraiser, effective_from, is_active, note)
     VALUES(?,?,?,?,?,?,?,?,0,?)`
  ).run('Kuruluş değerlemesi', 500000, 0, 0, 500000, 1, 'Kuruluş — nominal', monthsAgo(30), 'Nominal 1 TL/pay.');

  // --- kullanıcılar + ilk sermaye (500.000 TL = 500.000 pay)
  const minWage = getNumber('min_wage_monthly');
  const insertUser = db.prepare(
    `INSERT INTO users(name, email, phone, password_hash, role, status, is_working_partner,
        monthly_salary, monthly_salary_paid, is_founder, ref_code, joined_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`
  );
  const insertDeposit = db.prepare(
    `INSERT INTO deposits(user_id, amount, sender_name, sent_at, receipt_path, receipt_mime,
        status, shares_issued, unit_price, valuation_id, reviewed_at)
     VALUES(?,?,?,?,NULL,NULL,'approved',?,?,1,?)`
  );
  const insertLedger = db.prepare(
    `INSERT INTO share_ledger(user_id, qty, unit_price, kind, deposit_id, valuation_id, occurred_at, note)
     VALUES(?,?,?,'issue',?,1,?,?)`
  );

  const ids = {};
  for (const p of PEOPLE) {
    const joinDate = p.pending ? null : monthsAgo(p.joined);
    const info = insertUser.run(
      p.name,
      p.email,
      null,
      hashPassword('demo1234'),
      p.role || 'member',
      p.pending ? 'pending' : 'active',
      p.worker || 0,
      p.salary || 0,
      p.worker ? minWage : 0,   // erken aşamada fiilen ödenen: asgari ücret maliyeti
      p.founder || 0,
      makeRefCode(),
      joinDate
    );
    ids[p.email] = info.lastInsertRowid;
    if (p.pending) continue;

    const dep = insertDeposit.run(info.lastInsertRowid, p.amount, p.name, joinDate, p.amount, 1, joinDate);
    insertLedger.run(info.lastInsertRowid, p.amount, 1, dep.lastInsertRowid, joinDate, 'Kuruluş sermayesi');
  }

  // --- makineler
  const insertMachine = db.prepare(
    `INSERT INTO machines(name, type, model, status, purchase_price, fair_value,
        purchase_date, capacity_hours_month, location, note) VALUES(?,?,?,?,?,?,?,?,?,?)`
  );
  for (const m of MACHINES) {
    insertMachine.run(m.name, m.type, m.model, m.status, m.purchase_price, m.fair_value,
      m.purchase_date, m.capacity_hours_month, m.location, m.note);
  }

  // --- işler
  const insertJob = db.prepare(
    `INSERT INTO jobs(machine_id, title, customer, status, hours_planned, hours_done,
        revenue, cost, started_at, due_at, finished_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)`
  );
  for (const j of JOBS) {
    insertJob.run(j.machine, j.title, j.customer, j.status, j.hours_planned, j.hours_done,
      j.revenue, j.cost,
      j.status === 'queued' ? null : monthsAgo(j.status === 'done' ? 2 : 0),
      j.due, j.status === 'done' ? j.due : null);
  }

  // --- güncel değerleme (ekipman rayiç farkıyla birim pay değeri 1 TL'nin üzerine çıkar)
  const fair = db.prepare('SELECT COALESCE(SUM(fair_value),0) AS n FROM machines').get().n;
  const book = db.prepare('SELECT COALESCE(SUM(purchase_price),0) AS n FROM machines').get().n;
  const totalShares = R.totalShares();
  const payload = {
    equity: 572000,                 // kuruluş sermayesi + dağıtılmayan kâr, fonlar, acil durum fonu
    equipment_fair_value: fair,
    equipment_book_value: book,
    total_shares: totalShares,
  };
  const unit = R.computeUnitValue(payload);
  db.prepare('UPDATE valuations SET is_active=0').run();
  db.prepare(
    `INSERT INTO valuations(period_label, equity, equipment_fair_value, equipment_book_value,
        total_shares, unit_value, appraiser, effective_from, is_active, note)
     VALUES(?,?,?,?,?,?,?,?,1,?)`
  ).run(
    `${new Date().getFullYear()} ara değerlemesi`,
    payload.equity, fair, book, totalShares, unit,
    'Bağımsız Değerleme A.Ş.', monthsAgo(2),
    'Ekipman rayiç değeri bağımsız eksper raporuna göre güncellendi.'
  );

  // --- geçmiş kâr dağıtımı (şelale motoruyla hesaplanır)
  const gross = 340000;
  const labor = R.workingPartnerLabor(3);
  const c = R.computeDistribution({ grossProfit: gross, workingPartnerCost: labor.paid });
  const dist = db.prepare(
    `INSERT INTO distributions(period_label, gross_profit, working_partner_cost, net_profit,
        legal_reserve, reserve_fund, emergency_fund, founder_usufruct, deferred_labor,
        distributable, status, note)
     VALUES(?,?,?,?,?,?,?,?,?,?,'paid',?)`
  ).run(
    `${new Date().getFullYear()} 1. çeyrek`, c.gross, c.salaries, c.net,
    c.legalReserve, c.reserveFund, c.emergencyFund, c.founderUsufruct, labor.deferred,
    c.toShareholders,
    'Erken aşama: kurucu payı doğmadı, dağıtılabilir kârın yarısı acil durum fonunda tutuldu.'
  );
  const line = db.prepare(
    'INSERT INTO distribution_lines(distribution_id, user_id, kind, shares, amount) VALUES(?,?,?,?,?)'
  );
  for (const l of labor.lines) {
    if (l.paid > 0) line.run(dist.lastInsertRowid, l.user.id, 'salary', 0, l.paid);
    if (l.deferred > 0) line.run(dist.lastInsertRowid, l.user.id, 'deferred', 0, l.deferred);
  }
  const founders = db.prepare("SELECT * FROM users WHERE is_founder=1 AND status='active'").all();
  if (c.founderUsufruct > 0) {
    for (const f of founders) line.run(dist.lastInsertRowid, f.id, 'usufruct', 0, c.founderUsufruct / founders.length);
  }
  for (const p of R.partners()) line.run(dist.lastInsertRowid, p.id, 'dividend', p.shares, p.shares * c.perShare);

  // --- açık bir çıkış talebi (bağlılık süresini doldurmuş ortak)
  const seller = ids['can@demo.local'];
  const pricing = R.transferPricing(20000, unit);
  db.prepare(
    `INSERT INTO transfers(seller_id, shares, unit_price, discount_pct, status,
        requested_at, notice_end_at, reason)
     VALUES(?,?,?,?,'listed',?,?,?)`
  ).run(seller, 20000, unit, pricing.discountPct, monthsAgo(4), monthsAgo(1),
    'Kişisel nedenlerle payımın bir kısmını devretmek istiyorum.');

  // --- duyurular
  const ann = db.prepare('INSERT INTO announcements(title, body) VALUES(?,?)');
  ann.run(
    'Ara değerleme yayınlandı',
    `Bağımsız eksper raporu tamamlandı. Yeni birim pay değeri ${R.money(unit)} TL olarak belirlendi.\n\n` +
    'Bir sonraki değerlemeye kadar tüm giriş ve çıkışlar bu fiyattan yapılacaktır (Madde 4).'
  );
  ann.run(
    'Sıradaki makine için değerlendirme',
    'Baskı hattında doluluk hedefin üzerinde seyrediyor. Sıradaki makinenin hangi hat olacağı ' +
    '(CNC, fiber lazer, nakış veya başka bir hat) somut iş bağlantısına göre belirlenecek. ' +
    'Karar, doluluk %60 eşiğini kalıcı olarak geçtikten sonra yönetim kurulu gündemine alınacaktır (Madde 7).'
  );
  ann.run(
    'Reçine yazıcı bakımda',
    'Tank değişimi için reçine yazıcı geçici olarak devre dışı. Bekleyen işler FDM hattına kaydırıldı.'
  );
  ann.run(
    'Aşama durumu: acil durum fonu devam ediyor',
    `Toplanan sermaye ${R.money(R.raisedCapital())} TL. ` +
    'Bu dönemde dağıtılabilir kârın yarısı acil durum fonunda tutuldu, kurucu payı doğmadı ve ' +
    'çalışan ortaklar asgari ücretle sigortalı çalıştı. Aradaki fark ertelenmiş emek alacağı ' +
    'olarak kayda geçti — tutarı Kâr Payları ekranından görebilirsiniz.'
  );

  console.log('\n  Demo verisi yüklendi.');
  console.log(`  Ortak sayısı : ${R.partnerCount()}`);
  console.log(`  Toplam pay   : ${R.int(R.totalShares())}`);
  console.log(`  Birim pay    : ${R.money(unit)} TL`);
  console.log('\n  Giriş bilgileri (parola hepsinde: demo1234)');
  console.log('    Yönetim : admin@demo.local');
  console.log('    Ortak   : elif@demo.local  (bağlılık süresi dolmuş)');
  console.log('    Ortak   : onur@demo.local  (bağlılık süresi dolmamış)');
  console.log('    Aday    : selin@demo.local (onay bekliyor)\n');
}

if (require.main === module) run();
module.exports = { run };
