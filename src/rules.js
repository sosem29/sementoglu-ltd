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

// ---------------------------------------------------------------- aşamalar

/**
 * Toplanan sermaye = ortaklardan gelen onaylı dekontların toplamı.
 * Bütün aşama eşikleri bu rakamla ölçülür — esas sermaye (ticaret sicilindeki
 * tutar) ile karıştırılmamalı; o ayrı bir işlemle, kademeli olarak artırılır.
 */
function raisedCapital() {
  const r = db.prepare("SELECT COALESCE(SUM(amount),0) AS n FROM deposits WHERE status = 'approved'").get();
  return Number(r.n) || 0;
}

/**
 * Kuralların hangi aşamada olduğunu tek yerden söyler. Ortaklar sözleşmesindeki
 * "şu tutara ulaşana kadar şöyle" maddelerinin karşılığı.
 */
function phase() {
  const raised = raisedCapital();
  const count = partnerCount();

  const gEmergency = getNumber('gate_emergency_fund');
  const gSalary = getNumber('gate_market_salary');
  const gFounder = getNumber('gate_founder');
  const gCircle = getNumber('gate_closed_circle');
  const gDeferred = getNumber('gate_deferred_labor');
  const gDiscount = getNumber('gate_exit_discount');
  const maxPartners = getNumber('max_partners');

  const emergencyFundActive = raised < gEmergency;
  const marketSalaryActive = raised >= gSalary;
  const founderActive = raised >= gFounder;
  const deferredPayable = raised >= gDeferred;
  const exitDiscountActive = raised < gDiscount;
  const closedCircleOpen = raised < gCircle && count < maxPartners;

  const milestones = [
    {
      key: 'emergency',
      amount: gEmergency,
      title: 'Acil durum fonu biter, ücretler piyasaya geçer',
      detail: `Dağıtılabilir kârın %${getNumber('emergency_fund_pct')}'si fonda tutulmaz olur. ` +
              'Çalışan ortaklar asgari ücretten piyasa ücretine geçer. Erken çıkış iskontosu kalkar.',
      done: raised >= gEmergency,
    },
    {
      key: 'founder',
      amount: gFounder,
      title: 'Kurucu payı başlar, kapalı çevre kapanır',
      detail: `Bu tutara kadar kurucu payı hiç doğmaz. Ayrıca ${int(maxPartners)} ortak ya da ` +
              `${money(gCircle)} TL — hangisi önce gelirse — yeni ortak alımı durur.`,
      done: raised >= gFounder,
    },
    {
      key: 'deferred',
      amount: gDeferred,
      title: 'Birikmiş emek alacağı ödenir',
      detail: 'Erken dönemde asgari ücretle çalışan ortakların biriken alacağı, yönetim kurulunun ' +
              'önerisi ve ortakların onayıyla ödenir.',
      done: raised >= gDeferred,
    },
  ];

  const next = milestones.find((m) => !m.done) || null;

  return {
    raised,
    count,
    maxPartners,
    emergencyFundActive,
    emergencyFundPct: getNumber('emergency_fund_pct'),
    marketSalaryActive,
    founderActive,
    deferredPayable,
    exitDiscountActive,
    exitDiscountPct: getNumber('exit_discount_pct'),
    closedCircleOpen,
    closedCircleTarget: gCircle,
    milestones,
    next,
    nextRemaining: next ? Math.max(0, next.amount - raised) : 0,
    nextPct: next ? Math.min(100, (raised / next.amount) * 100) : 100,
  };
}

/**
 * Yönetim kurulu üyesinin tek imzayla karar alabileceği tutar.
 * Toplanan sermayenin yüzdesi — tavan yok, sermaye büyüdükçe birlikte büyür.
 */
function boardSoloLimit() {
  return (raisedCapital() * getNumber('board_solo_pct')) / 100;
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

  const ph = phase();
  if (ph.exitDiscountActive) {
    const unit = unitValue();
    checks.push({
      key: 'discount',
      label: `Erken çıkış iskontosu (%${ph.exitDiscountPct})`,
      ok: true,
      info: true,
      detail:
        `Toplanan sermaye ${money(getNumber('gate_exit_discount'))} TL'ye ulaşmadan yapılan devirlerde ` +
        `alıcı tam fiyatı (${money(unit)} TL/pay) öder, satıcıya %${100 - ph.exitDiscountPct}'i ödenir; ` +
        `aradaki fark şirkette kalır ve kalan ortaklara yazılır. ` +
        (req > 0
          ? `${int(req)} pay için: alıcı ${money(req * unit)} TL öder, size ${money(req * unit * (1 - ph.exitDiscountPct / 100))} TL ödenir.`
          : ''),
    });
  }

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
    phase: ph,
  };
}

/**
 * Devir bedelinin bölüşümü. Erken aşamada alıcı tam fiyatı öder; satıcı
 * iskontolu tutarı alır, fark şirkette kalarak kalan ortaklara yazılır.
 */
function transferPricing(shares, unitPrice = unitValue()) {
  const ph = phase();
  const pct = ph.exitDiscountActive ? ph.exitDiscountPct : 0;
  const gross = (Number(shares) || 0) * (Number(unitPrice) || 0);
  const company = (gross * pct) / 100;
  return {
    discountPct: pct,
    unitPrice: Number(unitPrice) || 0,
    buyerPays: gross,
    sellerGets: gross - company,
    companyKeeps: company,
    active: ph.exitDiscountActive,
  };
}

/**
 * Yeni giriş: kapalı çevre iki eşikten biriyle kapanır — ortak sayısı tavanı
 * ya da hedef sermaye. Hangisi önce gelirse (Madde 6).
 */
function checkEntryEligibility() {
  const max = getNumber('max_partners');
  const target = getNumber('gate_closed_circle');
  const count = partnerCount();
  const raised = raisedCapital();

  const partnerFull = count >= max;
  const capitalFull = raised >= target;

  let detail;
  if (partnerFull) {
    detail = `Ortak sayısı tavanına (${int(max)} kişi) ulaşıldı. Kapalı çevre tamamlandı, yeni ortak alınamaz.`;
  } else if (capitalFull) {
    detail = `Hedef sermayeye (${money(target)} TL) ulaşıldı. Kapalı çevre tamamlandı, yeni ortak alınamaz.`;
  } else {
    detail =
      `${int(count)}/${int(max)} ortak · toplanan sermaye ${money(raised)} / ${money(target)} TL. ` +
      `Hangisi önce dolarsa kapalı çevre orada biter.`;
  }

  return {
    ok: !partnerFull && !capitalFull,
    count,
    max,
    raised,
    target,
    partnerFull,
    capitalFull,
    remaining: Math.max(0, max - count),
    remainingCapital: Math.max(0, target - raised),
    detail,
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
 *   − Acil durum fonu (%50 — yalnız hedef sermayeye ulaşılana kadar)
 *   − Kurucu intifa payı (%10 — TTK 348 tavanı; eşik altında hiç doğmaz)
 *   = Paylara oranla dağıtılacak tutar
 */
function computeDistribution({ grossProfit, workingPartnerCost, overrides = {} }) {
  const gross = Number(grossProfit) || 0;
  const salaries = Number(workingPartnerCost) || 0;
  const net = gross - salaries;
  const ph = phase();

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

  // Acil durum fonu: hedef sermayeye ulaşılana kadar dağıtılabilir kârın yarısı
  // şirkette tutulur. Bu para kaybolmaz — özsermayeyi, dolayısıyla pay değerini yükseltir.
  const emergencyPct = ph.emergencyFundActive ? (overrides.emergency_fund_pct ?? getNumber('emergency_fund_pct')) : 0;
  const emergencyFund = (distributableBase * emergencyPct) / 100;
  const afterEmergency = Math.max(0, distributableBase - emergencyFund);

  // Kurucu payı: hedef sermayeye ulaşılana kadar HİÇ DOĞMAZ (tamamen feragat,
  // sonradan da talep edilmez). Eşik aşılınca TTK 348 tavanı olan 1/10 uygulanır.
  const usufructPct = ph.founderActive
    ? Math.min(10, overrides.founder_usufruct_pct ?? getNumber('founder_usufruct_pct'))
    : 0;
  const founderUsufruct = (afterEmergency * usufructPct) / 100;

  const toShareholders = Math.max(0, afterEmergency - founderUsufruct);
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
    emergencyPct,
    emergencyFund,
    emergencyActive: ph.emergencyFundActive,
    afterEmergency,
    usufructPct,
    founderUsufruct,
    founderActive: ph.founderActive,
    toShareholders,
    shares,
    perShare,
    phase: ph,
  };
}

/**
 * Çalışan ortakların dönemlik ücreti.
 *
 * Hedef sermayeye ulaşılana kadar asgari ücretle ve SİGORTALI çalışırlar;
 * piyasa karşılığı ile fiilen ödenen arasındaki fark "ertelenmiş emek alacağı"
 * olarak her dönem kayda geçer. Tamamen ücretsiz çalıştırma bilinçli olarak
 * tercih edilmedi: iş mahkemesi peşin ücret feragatini geçersiz sayabilir ve
 * sigortasız çalıştırmanın SGK yaptırımı bütün ortaklara yansır.
 */
function workingPartnerLabor(months = 3) {
  const ph = phase();
  const workers = db
    .prepare("SELECT * FROM users WHERE status='active' AND is_working_partner=1")
    .all();

  let paid = 0;
  let deferred = 0;
  const lines = workers.map((w) => {
    const market = Number(w.monthly_salary) || 0;
    const floor = Math.min(Number(w.monthly_salary_paid) || 0, market);
    const monthlyPaid = ph.marketSalaryActive ? market : floor;
    const monthlyDeferred = ph.marketSalaryActive ? 0 : Math.max(0, market - floor);
    paid += monthlyPaid * months;
    deferred += monthlyDeferred * months;
    return {
      user: w,
      market: market * months,
      paid: monthlyPaid * months,
      deferred: monthlyDeferred * months,
    };
  });

  return { paid, deferred, lines, months, marketSalaryActive: ph.marketSalaryActive };
}

/** Geriye dönük tüm dönemlerde biriken, henüz ödenmemiş emek alacağı. */
function accumulatedDeferredLabor() {
  const r = db
    .prepare("SELECT COALESCE(SUM(deferred_labor),0) AS n FROM distributions WHERE status IN ('approved','paid')")
    .get();
  return Number(r.n) || 0;
}

/**
 * Kişi bazında ertelenmiş emek alacağı: birikmiş − kapatılmış.
 * Kapatma ya nakit ödemeyle ya da o günkü birim pay değerinden paya çevirmeyle olur.
 */
function deferredLaborLedger() {
  const accrued = db
    .prepare(
      `SELECT dl.user_id, u.name, COALESCE(SUM(dl.amount),0) AS accrued
         FROM distribution_lines dl
         JOIN distributions d ON d.id = dl.distribution_id
         JOIN users u ON u.id = dl.user_id
        WHERE dl.kind = 'deferred' AND d.status IN ('approved','paid')
        GROUP BY dl.user_id`
    )
    .all();
  const settled = db
    .prepare('SELECT user_id, COALESCE(SUM(amount),0) AS settled FROM deferred_settlements GROUP BY user_id')
    .all();
  const byUser = new Map();
  for (const a of accrued) byUser.set(a.user_id, { ...a, settled: 0 });
  for (const s of settled) {
    const row = byUser.get(s.user_id) || { user_id: s.user_id, name: '—', accrued: 0, settled: 0 };
    row.settled = Number(s.settled) || 0;
    byUser.set(s.user_id, row);
  }
  const rows = [...byUser.values()].map((r) => ({
    ...r,
    accrued: Number(r.accrued) || 0,
    outstanding: Math.max(0, (Number(r.accrued) || 0) - (Number(r.settled) || 0)),
  }));
  return {
    rows: rows.sort((a, b) => b.outstanding - a.outstanding),
    totalAccrued: rows.reduce((a, r) => a + r.accrued, 0),
    totalSettled: rows.reduce((a, r) => a + r.settled, 0),
    totalOutstanding: rows.reduce((a, r) => a + r.outstanding, 0),
  };
}

/**
 * Ertelenmiş alacağın paya çevrilmesi — şirketten nakit çıkmaz, yeni pay ihraç edilir.
 * Dikkat: bu işlem toplam pay sayısını artırır, yani diğer ortakların oranını seyreltir.
 */
function deferredToSharesPreview(amount, unitPrice = unitValue()) {
  const price = Number(unitPrice) || 0;
  const amt = Number(amount) || 0;
  const shares = price > 0 ? Math.floor(amt / price) : 0;
  const before = totalShares();
  const after = before + shares;
  return {
    amount: amt,
    unitPrice: price,
    shares,
    remainder: amt - shares * price,
    sharesBefore: before,
    sharesAfter: after,
    dilutionPct: after > 0 ? (shares / after) * 100 : 0,
  };
}

/** Geriye dönük uyumluluk: nakit çıkan ücret gideri. */
function workingPartnerCostFor(months = 3) {
  return workingPartnerLabor(months).paid;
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
  raisedCapital,
  phase,
  boardSoloLimit,
  transferPricing,
  workingPartnerLabor,
  accumulatedDeferredLabor,
  deferredLaborLedger,
  deferredToSharesPreview,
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
