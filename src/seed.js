'use strict';

/**
 * Demo verisi. `npm run seed` ile çalışır.
 * Gerçek kişi/IBAN içermez — hepsi uydurmadır, panelden değiştirilebilir.
 */

const { db, setSetting } = require('./db');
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
}

const PEOPLE = [
  { name: 'Sabri Sementoğlu', email: 'admin@demo.local', role: 'admin', founder: 1, worker: 1, salary: 45000, amount: 50000, joined: 30 },
  { name: 'Ayşe Korkmaz',     email: 'ayse@demo.local',   worker: 1, salary: 38000, amount: 50000, joined: 30 },
  { name: 'Mehmet Aydın',     email: 'mehmet@demo.local', worker: 1, salary: 38000, amount: 50000, joined: 30 },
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

const MACHINES = [
  {
    name: 'CNC Router 1', type: 'CNC Router', model: 'Bora 1325 ATC', status: 'active',
    purchase_price: 285000, fair_value: 310000, purchase_date: monthsAgo(29),
    capacity_hours_month: 200, location: 'Atölye A', note: 'İlk alınan makine. Amortismanını doldurmak üzere.',
  },
  {
    name: 'Fiber Lazer 1', type: 'Fiber Lazer', model: 'FL-1530 / 1.5kW', status: 'active',
    purchase_price: 195000, fair_value: 205000, purchase_date: monthsAgo(11),
    capacity_hours_month: 180, location: 'Atölye A', note: 'Doluluk %60 eşiği geçilince alındı.',
  },
  {
    name: '3D Printer 1', type: 'Endüstriyel 3D Printer', model: 'FDM 400×400×450', status: 'maintenance',
    purchase_price: 62000, fair_value: 55000, purchase_date: monthsAgo(7),
    capacity_hours_month: 300, location: 'Atölye B', note: 'Ekstruder değişimi bekleniyor.',
  },
  {
    name: 'CNC Router 2', type: 'CNC Router', model: '— (planlandı)', status: 'planned',
    purchase_price: 0, fair_value: 0, purchase_date: null,
    capacity_hours_month: 200, location: 'Atölye B', note: 'Doluluk eşiği geçilirse 2026 1. çeyrekte gündeme alınacak.',
  },
];

const JOBS = [
  { machine: 1, title: 'Vitrin paneli kesimi (240 adet)', customer: 'Reklamcı Ltd.',        status: 'running', hours_planned: 90, hours_done: 34, revenue: 74000, cost: 31000, due: daysFromNow(9) },
  { machine: 1, title: 'MDF mobilya gövde kesimi',        customer: 'Mobilyacı A.Ş.',       status: 'running', hours_planned: 60, hours_done: 12, revenue: 48000, cost: 21000, due: daysFromNow(17) },
  { machine: 1, title: 'Maket ve prototip kesim',         customer: 'Mimarlık Ofisi',       status: 'queued',  hours_planned: 32, hours_done: 0,  revenue: 19000, cost: 7000,  due: daysFromNow(26) },
  { machine: 2, title: 'Sac paneli lazer kesim',          customer: 'Makine İmalat Ltd.',   status: 'running', hours_planned: 70, hours_done: 22, revenue: 96000, cost: 38000, due: daysFromNow(6) },
  { machine: 2, title: 'Dekoratif paravan (paslanmaz)',   customer: 'İç Mimarlık Stüdyosu', status: 'queued',  hours_planned: 44, hours_done: 0,  revenue: 41000, cost: 15000, due: daysFromNow(21) },
  { machine: 2, title: 'Seri parça kesimi — Şubat',       customer: 'Makine İmalat Ltd.',   status: 'done',    hours_planned: 80, hours_done: 80, revenue: 112000, cost: 44000, due: monthsAgo(1) },
  { machine: 3, title: 'Kalıp prototipi (ABS)',           customer: 'Otomotiv Yan Sanayi',  status: 'done',    hours_planned: 120, hours_done: 120, revenue: 34000, cost: 12000, due: monthsAgo(2) },
  { machine: 1, title: 'Tabela harf kesimi',              customer: 'Reklamcı Ltd.',        status: 'done',    hours_planned: 40, hours_done: 40, revenue: 27000, cost: 9000,  due: monthsAgo(3) },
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
  const insertUser = db.prepare(
    `INSERT INTO users(name, email, phone, password_hash, role, status, is_working_partner,
        monthly_salary, is_founder, ref_code, joined_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?)`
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
    equity: 548000,                 // kuruluş sermayesi + dağıtılmayan kâr/fonlar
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
  const gross = 720000;
  const salaries = R.workingPartnerCostFor(3);
  const c = R.computeDistribution({ grossProfit: gross, workingPartnerCost: salaries });
  const dist = db.prepare(
    `INSERT INTO distributions(period_label, gross_profit, working_partner_cost, net_profit,
        legal_reserve, reserve_fund, founder_usufruct, distributable, status, note)
     VALUES(?,?,?,?,?,?,?,?,'paid',?)`
  ).run(
    `${new Date().getFullYear()} 1. çeyrek`, c.gross, c.salaries, c.net,
    c.legalReserve, c.reserveFund, c.founderUsufruct, c.toShareholders,
    'Yönetim kurulu kararı ile ödendi.'
  );
  const line = db.prepare(
    'INSERT INTO distribution_lines(distribution_id, user_id, kind, shares, amount) VALUES(?,?,?,?,?)'
  );
  const workers = db.prepare("SELECT * FROM users WHERE is_working_partner=1 AND status='active'").all();
  const founders = db.prepare("SELECT * FROM users WHERE is_founder=1 AND status='active'").all();
  const salaryBase = workers.reduce((a, w) => a + w.monthly_salary, 0);
  for (const w of workers) line.run(dist.lastInsertRowid, w.id, 'salary', 0, c.salaries * (w.monthly_salary / salaryBase));
  for (const f of founders) line.run(dist.lastInsertRowid, f.id, 'usufruct', 0, c.founderUsufruct / founders.length);
  for (const p of R.partners()) line.run(dist.lastInsertRowid, p.id, 'dividend', p.shares, p.shares * c.perShare);

  // --- açık bir çıkış talebi (bağlılık süresini doldurmuş ortak)
  const seller = ids['can@demo.local'];
  db.prepare(
    `INSERT INTO transfers(seller_id, shares, unit_price, status, requested_at, notice_end_at, reason)
     VALUES(?,?,?,'listed',?,?,?)`
  ).run(seller, 20000, unit, monthsAgo(4), monthsAgo(1), 'Kişisel nedenlerle payımın bir kısmını devretmek istiyorum.');

  // --- duyurular
  const ann = db.prepare('INSERT INTO announcements(title, body) VALUES(?,?)');
  ann.run(
    'Ara değerleme yayınlandı',
    `Bağımsız eksper raporu tamamlandı. Yeni birim pay değeri ${R.money(unit)} TL olarak belirlendi.\n\n` +
    'Bir sonraki değerlemeye kadar tüm giriş ve çıkışlar bu fiyattan yapılacaktır (Madde 4).'
  );
  ann.run(
    'Fiber lazer doluluk raporu',
    'Fiber lazer tezgâhında doluluk hedefin üzerinde seyrediyor. CNC Router 2 yatırımı, ' +
    'ortalama doluluk %60 eşiğini kalıcı olarak geçtiğinde yönetim kurulu gündemine alınacaktır (Madde 7).'
  );
  ann.run(
    '3D printer bakımda',
    'Ekstruder değişimi için 3D printer geçici olarak devre dışı. Bekleyen işler CNC hattına kaydırıldı.'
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
