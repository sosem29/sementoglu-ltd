'use strict';

/**
 * Kural motoru.
 *
 * Buradaki her fonksiyon, ortaklar sözleşmesi taslağındaki bir maddenin
 * koda dökülmüş hâlidir. Sayısal değerler `settings` tablosundan gelir,
 * yani madde değişirse kod değil ayar değişir.
 */

const { db, getNumber, getSetting } = require('./db');

// ---------------------------------------------------------------- tarih yardımcıları

function today() {
  return new Date().toISOString().slice(0, 10);
}

function toDate(v) {
  if (!v) return null;
  const d = new Date(String(v).slice(0, 10) + 'T00:00:00Z');
  return Number.isNaN(d.getTime()) ? null : d;
}

function iso(d) {
  return d.toISOString().slice(0, 10);
}

function addMonths(dateLike, months) {
  const d = toDate(dateLike);
  if (!d) return null;
  const target = new Date(d.getTime());
  const day = target.getUTCDate();
  target.setUTCDate(1);
  target.setUTCMonth(target.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return target;
}

function monthsBetween(from, to) {
  const a = toDate(from);
  const b = toDate(to);
  if (!a || !b) return 0;
  let m = (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + (b.getUTCMonth() - a.getUTCMonth());
  if (b.getUTCDate() < a.getUTCDate()) m -= 1;
  return m;
}

function fmtDate(v) {
  const d = toDate(v);
  if (!d) return '—';
  return `${String(d.getUTCDate()).padStart(2, '0')}.${String(d.getUTCMonth() + 1).padStart(2, '0')}.${d.getUTCFullYear()}`;
}

function money(n) {
  const v = Number(n) || 0;
  return v.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function int(n) {
  return (Number(n) || 0).toLocaleString('tr-TR', { maximumFractionDigits: 0 });
}

// ---------------------------------------------------------------- pay & değerleme

function activeValuation() {
  return (
    db.prepare('SELECT * FROM valuations WHERE is_active = 1 ORDER BY effective_from DESC LIMIT 1').get() ||
    db.prepare('SELECT * FROM valuations ORDER BY effective_from DESC LIMIT 1').get() ||
    null
  );
}

/**
 * Madde 4 — birim pay değeri:
 *   (Özsermaye + Ekipmanın rayiç değeri − Ekipmanın defter değeri) ÷ Toplam pay
 * Bir sonraki değerlemeye kadar tüm giriş ve çıkışlar bu fiyattan yapılır.
 */
function computeUnitValue({ equity, equipment_fair_value, equipment_book_value, total_shares }) {
  const shares = Number(total_shares) || 0;
  if (shares <= 0) return Number(getNumber('nominal_share_value')) || 1;
  const adjusted =
    (Number(equity) || 0) + (Number(equipment_fair_value) || 0) - (Number(equipment_book_value) || 0);
  return adjusted / shares;
}

function unitValue() {
  const v = activeValuation();
  return v ? Number(v.unit_value) : getNumber('nominal_share_value') || 1;
}

function totalShares() {
  const r = db.prepare('SELECT COALESCE(SUM(qty),0) AS n FROM share_ledger').get();
  return Number(r.n) || 0;
}

function userShares(userId) {
  const r = db.prepare('SELECT COALESCE(SUM(qty),0) AS n FROM share_ledger WHERE user_id = ?').get(userId);
  return Number(r.n) || 0;
}

function userInvested(userId) {
  const r = db
    .prepare("SELECT COALESCE(SUM(amount),0) AS n FROM deposits WHERE user_id = ? AND status = 'approved'")
    .get(userId);
  return Number(r.n) || 0;
}

function partners() {
  return db
    .prepare(
      `SELECT u.*, COALESCE(SUM(l.qty),0) AS shares
         FROM users u LEFT JOIN share_ledger l ON l.user_id = u.id
        WHERE u.status = 'active'
        GROUP BY u.id
        HAVING shares > 0
        ORDER BY shares DESC, u.name`
    )
    .all();
}

function partnerCount() {
  return partners().length;
}

// ---------------------------------------------------------------- pencereler (Madde 1.4)

function windowMonths() {
  return String(getSetting('window_months') || '1,4,7,10')
    .split(',')
    .map((s) => parseInt(s.trim(), 10))
    .filter((n) => n >= 1 && n <= 12)
    .sort((a, b) => a - b);
}

const MONTH_NAMES = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran',
  'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];

function windowsForYear(year) {
  const dayStart = Math.min(31, Math.max(1, getNumber('window_day_start') || 1));
  const dayEnd = Math.min(31, Math.max(dayStart, getNumber('window_day_end') || 15));
  return windowMonths().map((m) => {
    // Ay sonu taşmasını engelle: Nisan'da 31 diye bir gün yok.
    const lastDay = new Date(Date.UTC(year, m, 0)).getUTCDate();
    const pad = (d) => String(Math.min(d, lastDay)).padStart(2, '0');
    return {
      label: `${year} / ${MONTH_NAMES[m - 1]} penceresi`,
      opens_at: `${year}-${String(m).padStart(2, '0')}-${pad(dayStart)}`,
      closes_at: `${year}-${String(m).padStart(2, '0')}-${pad(dayEnd)}`,
    };
  });
}

function upcomingWindows(fromDate = today(), count = 4) {
  const from = toDate(fromDate);
  const year = from.getUTCFullYear();
  const list = [...windowsForYear(year), ...windowsForYear(year + 1), ...windowsForYear(year + 2)];
  return list.filter((w) => toDate(w.closes_at) >= from).slice(0, count);
}

function currentWindow(atDate = today()) {
  const d = toDate(atDate);
  return (
    windowsForYear(d.getUTCFullYear()).find((w) => toDate(w.opens_at) <= d && d <= toDate(w.closes_at)) || null
  );
}

/** İhbar süresi dolduktan sonraki ilk pencere. */
function firstWindowAfter(dateLike) {
  return upcomingWindows(iso(toDate(dateLike)), 1)[0] || null;
}

// ---------------------------------------------------------------- bağlılık süresi (Madde 1.1)

function lockStatus(user, atDate = today()) {
  const lockMonths = getNumber('lock_months');
  if (!user || !user.joined_at) {
    return { locked: true, unlockAt: null, monthsLeft: lockMonths, monthsIn: 0, lockMonths, noJoin: true };
  }
  const unlock = addMonths(user.joined_at, lockMonths);
  const monthsIn = monthsBetween(user.joined_at, atDate);
  const locked = toDate(atDate) < unlock;
  return {
    locked,
    unlockAt: iso(unlock),
    monthsIn,
    monthsLeft: Math.max(0, lockMonths - monthsIn),
    lockMonths,
    noJoin: false,
  };
}

// ---------------------------------------------------------------- yıllık tavan (Madde 1.3)

function annualCapUsage(year = new Date().getUTCFullYear()) {
  const capPct = getNumber('annual_transfer_cap_pct');
  const total = totalShares();
  const capShares = Math.floor((total * capPct) / 100);
  const used = db
    .prepare(
      `SELECT COALESCE(SUM(shares),0) AS n FROM transfers
        WHERE status = 'completed' AND strftime('%Y', completed_at) = ?`
    )
    .get(String(year));
  const reserved = db
    .prepare(
      `SELECT COALESCE(SUM(shares),0) AS n FROM transfers
        WHERE status IN ('notice','listed','matched','board_approved')`
    )
    .get();
  const usedShares = Number(used.n) || 0;
  const reservedShares = Number(reserved.n) || 0;
  return {
    year,
    capPct,
    totalShares: total,
    capShares,
    usedShares,
    reservedShares,
    remaining: Math.max(0, capShares - usedShares - reservedShares),
    usedPct: capShares > 0 ? ((usedShares + reservedShares) / capShares) * 100 : 0,
  };
}

// ---------------------------------------------------------------- çıkış uygunluk kontrolü

/**
 * Madde 1 — çıkış kuralları. Bir talebin geçerli olması için hepsinin
 * yeşil olması gerekir. Şirket payı geri satın almaz; çıkış ancak
 * payın başka birine devriyle olur (TTK 379 sınırı da bu yüzden var).
 */
function checkExitEligibility(user, sharesRequested, atDate = today()) {
  const checks = [];
  const lock = lockStatus(user, atDate);
  const noticeMonths = getNumber('notice_months');
  const noticeEnd = addMonths(atDate, noticeMonths);
  const win = firstWindowAfter(iso(noticeEnd));
  const cap = annualCapUsage(toDate(atDate).getUTCFullYear());
  const held = userShares(user.id);
  const req = Number(sharesRequested) || 0;

  checks.push({
    key: 'lock',
    label: `Bağlılık süresi (${lock.lockMonths} ay)`,
    ok: !lock.locked,
    detail: lock.noJoin
      ? 'Henüz onaylanmış bir yatırımınız yok, sayaç başlamadı.'
      : lock.locked
        ? `${lock.monthsIn} ay doldu. ${fmtDate(lock.unlockAt)} tarihinden önce çıkış yapılamaz (${lock.monthsLeft} ay kaldı).`
        : `${lock.monthsIn} ay doldu, ${fmtDate(lock.unlockAt)} itibarıyla serbest.`,
  });

  checks.push({
    key: 'shares',
    label: 'Pay bakiyesi yeterli',
    ok: req > 0 && req <= held,
    detail:
      req <= 0
        ? 'Devretmek istediğiniz pay adedini girin.'
        : req > held
          ? `Elinizde ${int(held)} pay var, ${int(req)} pay devredemezsiniz.`
          : `${int(req)} / ${int(held)} pay devre konu.`,
  });

  checks.push({
    key: 'notice',
    label: `İhbar süresi (${noticeMonths} ay)`,
    ok: true,
    info: true,
    detail: `Talep bugün açılırsa ihbar süresi ${fmtDate(iso(noticeEnd))} tarihinde dolar.`,
  });

  checks.push({
    key: 'window',
    label: 'Devir penceresi',
    ok: !!win,
    detail: win
      ? `İhbar sonrası ilk pencere: ${win.label} (${fmtDate(win.opens_at)} – ${fmtDate(win.closes_at)}). Devir bu tarihler arasında tamamlanır.`
      : 'Uygun bir devir penceresi bulunamadı, ayarları kontrol edin.',
  });

  checks.push({
    key: 'cap',
    label: `Yıllık el değiştirme tavanı (%${cap.capPct})`,
    ok: req > 0 && req <= cap.remaining,
    detail: `${cap.year} yılı tavanı ${int(cap.capShares)} pay. Tamamlanan ${int(cap.usedShares)}, bekleyen ${int(cap.reservedShares)}, kalan ${int(cap.remaining)} pay.`,
  });

  checks.push({
    key: 'buyer',
    label: 'Alıcı gerekliliği',
    ok: true,
    info: true,
    detail:
      'Şirket kendi payını satın almaz (TTK 379: sermayenin %10 sınırı). Payınızı mevcut bir ortak ya da yönetim kurulunun onayladığı yeni bir ortak devralır.',
  });

  checks.push({
    key: 'board',
    label: 'Bağlam hükmü — yönetim kurulu onayı',
    ok: true,
    info: true,
    detail: 'Esas sözleşmedeki bağlam hükmü gereği alıcıyı yönetim kurulu onaylar.',
  });

  const blocking = checks.filter((c) => !c.info);
  return {
    ok: blocking.every((c) => c.ok),
    checks,
    noticeEnd: iso(noticeEnd),
    window: win,
    cap,
    lock,
  };
}

/** Yeni ortak girişi: ortak sayısı tavanı + halka arz sınırı (Madde 6). */
function checkEntryEligibility() {
  const max = getNumber('max_partners');
  const count = partnerCount();
  return {
    ok: count < max,
    count,
    max,
    remaining: Math.max(0, max - count),
    detail:
      count < max
        ? `${count}/${max} ortak. ${max - count} kişilik yer var.`
        : `Ortak sayısı tavanına (${max}) ulaşıldı. Esas sözleşme gereği yeni ortak alınamaz.`,
  };
}

// ---------------------------------------------------------------- kâr dağıtımı (Madde 5)

function accumulatedLegalReserve() {
  const r = db
    .prepare("SELECT COALESCE(SUM(legal_reserve),0) AS n FROM distributions WHERE status IN ('approved','paid')")
    .get();
  return Number(r.n) || 0;
}

/**
 * Kâr şelalesi:
 *   Brüt kâr
 *   − Çalışan ortak ücretleri (gider; kâr payından ÖNCE gelir)
 *   = Net kâr
 *   − Kanuni yedek akçe (%5, sermayenin %20'sine kadar)
 *   − Yatırım / yenileme fonu (%30–40)
 *   = Dağıtılabilir kâr
 *   − Kurucu intifa payı (%10 — TTK 348 tavanı)
 *   = Paylara oranla dağıtılacak tutar
 */
function computeDistribution({ grossProfit, workingPartnerCost, overrides = {} }) {
  const gross = Number(grossProfit) || 0;
  const salaries = Number(workingPartnerCost) || 0;
  const net = gross - salaries;

  const capital = getNumber('initial_capital') || totalShares() * (getNumber('nominal_share_value') || 1);
  const legalPct = overrides.legal_reserve_pct ?? getNumber('legal_reserve_pct');
  const legalCap = (capital * (overrides.legal_reserve_cap_pct ?? getNumber('legal_reserve_cap_pct'))) / 100;
  const alreadyReserved = accumulatedLegalReserve();
  const legalRoom = Math.max(0, legalCap - alreadyReserved);
  const legalReserve = net > 0 ? Math.min((net * legalPct) / 100, legalRoom) : 0;

  const afterLegal = Math.max(0, net - legalReserve);
  const reservePct = overrides.reserve_fund_pct ?? getNumber('reserve_fund_pct');
  const reserveFund = (afterLegal * reservePct) / 100;

  const distributableBase = Math.max(0, afterLegal - reserveFund);
  const usufructPct = Math.min(10, overrides.founder_usufruct_pct ?? getNumber('founder_usufruct_pct'));
  const founderUsufruct = (distributableBase * usufructPct) / 100;

  const toShareholders = Math.max(0, distributableBase - founderUsufruct);
  const shares = totalShares();
  const perShare = shares > 0 ? toShareholders / shares : 0;

  return {
    gross,
    salaries,
    net,
    capital,
    legalPct,
    legalCap,
    alreadyReserved,
    legalRoom,
    legalReserve,
    afterLegal,
    reservePct,
    reserveFund,
    distributableBase,
    usufructPct,
    founderUsufruct,
    toShareholders,
    shares,
    perShare,
  };
}

/** Çalışan ortakların dönemlik ücret toplamı (varsayılan gider kalemi). */
function workingPartnerCostFor(months = 3) {
  const rows = db
    .prepare("SELECT COALESCE(SUM(monthly_salary),0) AS n FROM users WHERE status='active' AND is_working_partner=1")
    .get();
  return (Number(rows.n) || 0) * months;
}

// ---------------------------------------------------------------- makine & iş

function machineStats() {
  const machines = db.prepare('SELECT * FROM machines ORDER BY id').all();
  const rows = machines.map((m) => {
    const j = db
      .prepare(
        `SELECT
            COALESCE(SUM(CASE WHEN status='running' THEN 1 ELSE 0 END),0) AS running,
            COALESCE(SUM(CASE WHEN status='queued'  THEN 1 ELSE 0 END),0) AS queued,
            COALESCE(SUM(CASE WHEN status='done'    THEN 1 ELSE 0 END),0) AS done,
            COALESCE(SUM(CASE WHEN status IN ('running','queued') THEN hours_planned - hours_done ELSE 0 END),0) AS load_hours,
            COALESCE(SUM(CASE WHEN status IN ('running','done') THEN revenue ELSE 0 END),0) AS revenue
           FROM jobs WHERE machine_id = ?`
      )
      .get(m.id);
    const capacity = Number(m.capacity_hours_month) || 0;
    const utilization = capacity > 0 ? Math.min(100, (Number(j.load_hours) / capacity) * 100) : 0;
    return { ...m, ...j, utilization };
  });

  const total = rows.length;
  const active = rows.filter((m) => m.status === 'active').length;
  const idle = rows.filter((m) => m.status === 'idle').length;
  const maintenance = rows.filter((m) => m.status === 'maintenance').length;
  const planned = rows.filter((m) => m.status === 'planned').length;
  const withRunningJob = rows.filter((m) => m.running > 0).length;

  // Doluluk = bekleyen iş yükü ÷ *çalışabilir* kapasite. Henüz alınmamış
  // (planlanan) ve bakımdaki makineler bugün iş alamaz, paydayı şişirmesin.
  const usable = rows.filter((m) => m.status === 'active' || m.status === 'idle');
  const capacitySum = usable.reduce((a, m) => a + (Number(m.capacity_hours_month) || 0), 0);
  const loadSum = usable.reduce((a, m) => a + (Number(m.load_hours) || 0), 0);
  const avgUtilization = capacitySum > 0 ? Math.min(100, (loadSum / capacitySum) * 100) : 0;

  const jobs = db
    .prepare(
      `SELECT
          COALESCE(SUM(CASE WHEN status='running' THEN 1 ELSE 0 END),0) AS running,
          COALESCE(SUM(CASE WHEN status='queued'  THEN 1 ELSE 0 END),0) AS queued,
          COALESCE(SUM(CASE WHEN status='done'    THEN 1 ELSE 0 END),0) AS done,
          COALESCE(SUM(CASE WHEN status IN ('running','done') THEN revenue ELSE 0 END),0) AS revenue,
          COALESCE(SUM(CASE WHEN status IN ('running','done') THEN cost ELSE 0 END),0) AS cost
         FROM jobs`
    )
    .get();

  return {
    machines: rows,
    total,
    active,
    idle,
    maintenance,
    planned,
    withRunningJob,
    avgUtilization,
    jobs,
    usableCount: usable.length,
    capacitySum,
    loadSum,
    utilizationTarget: getNumber('target_utilization_pct'),
  };
}

// ---------------------------------------------------------------- etiketler

const LABELS = {
  deposit: {
    pending: ['Onay bekliyor', 'warn'],
    approved: ['Onaylandı', 'ok'],
    rejected: ['Reddedildi', 'err'],
  },
  user: {
    pending: ['Onay bekliyor', 'warn'],
    active: ['Aktif', 'ok'],
    rejected: ['Reddedildi', 'err'],
    suspended: ['Askıda', 'err'],
  },
  machine: {
    active: ['Aktif', 'ok'],
    idle: ['Boşta', 'warn'],
    maintenance: ['Bakımda', 'err'],
    planned: ['Planlanan', 'info'],
  },
  job: {
    queued: ['Sırada', 'info'],
    running: ['Devam ediyor', 'ok'],
    done: ['Tamamlandı', ''],
    cancelled: ['İptal', 'err'],
  },
  transfer: {
    notice: ['İhbar süresi işliyor', 'warn'],
    listed: ['Pazarda', 'info'],
    matched: ['Alıcı bulundu', 'info'],
    board_approved: ['YK onayladı', 'ok'],
    completed: ['Tamamlandı', 'ok'],
    rejected: ['Reddedildi', 'err'],
    cancelled: ['İptal', 'err'],
  },
  distribution: {
    draft: ['Taslak', 'warn'],
    approved: ['Onaylandı', 'info'],
    paid: ['Ödendi', 'ok'],
  },
  ledger: {
    issue: ['Yeni pay ihracı', 'ok'],
    transfer_in: ['Devir alındı', 'info'],
    transfer_out: ['Devredildi', 'warn'],
  },
};

function label(group, key) {
  const found = (LABELS[group] || {})[key];
  return { text: found ? found[0] : key || '—', cls: found ? found[1] : '' };
}

module.exports = {
  label,
  today,
  toDate,
  iso,
  addMonths,
  monthsBetween,
  fmtDate,
  money,
  int,
  activeValuation,
  computeUnitValue,
  unitValue,
  totalShares,
  userShares,
  userInvested,
  partners,
  partnerCount,
  windowsForYear,
  upcomingWindows,
  currentWindow,
  firstWindowAfter,
  lockStatus,
  annualCapUsage,
  checkExitEligibility,
  checkEntryEligibility,
  accumulatedLegalReserve,
  computeDistribution,
  workingPartnerCostFor,
  machineStats,
};
