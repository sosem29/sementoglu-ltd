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
 * Çalışan ortakların dönemlik ücreti — prim usulü. İki yapı desteklenir:
 *
 *   additive (garanti + prim) : Ödenen = taban + min( prim payı , tavan )
 *   offset   (mahsuplu)       : Ödenen = max( taban , min( prim payı , tavan ) )
 *
 * Taban kanunen zorunludur: İş Kanunu m.39 gereği işçi statüsündeki kişiye
 * asgari ücretin altında ödeme yapılamaz ve peşin feragat geçersizdir.
 *
 * Prim havuzu CİRODAN DEĞİL BRÜT KÂRDAN hesaplanır — yüksek cirolu ama düşük
 * marjlı bir işte prim, şirketin kazanmadığı paradan ödenmesin diye.
 *
 * Tavan kanuni bir zorunluluk değil, tasarım tercihidir: prim kâr şelalesinden
 * ÖNCE düşen bir giderdir, sınırsız olursa iyi bir çeyrekte yatıran ortağın
 * kâr payını eritir. Tavan katsayısı kişi bazında ayarlanabilir (kalifiye farkı).
 */
function workingPartnerLabor(months = 3, grossProfit = 0) {
  const model = getSetting('compensation_model') || 'prim';
  const workers = db
    .prepare("SELECT * FROM users WHERE status='active' AND is_working_partner=1")
    .all();

  if (model !== 'prim') return legacySalaryLabor(months, workers);

  const additive = (getSetting('prim_mode') || 'additive') === 'additive';
  const poolPct = getNumber('prim_pool_pct');
  const defaultCapMult = getNumber('prim_cap_multiplier') || 3;
  const gross = Math.max(0, Number(grossProfit) || 0);
  const pool = (gross * poolPct) / 100;
  const share = workers.length > 0 ? pool / workers.length : 0;

  let paid = 0;
  let primPaid = 0;
  let topUp = 0;
  let cappedAway = 0;

  const lines = workers.map((w) => {
    const floor = (Number(w.monthly_salary_paid) || getNumber('min_wage_monthly')) * months;
    const capMult = Number(w.prim_cap_multiplier) > 0 ? Number(w.prim_cap_multiplier) : defaultCapMult;
    const cap = floor * capMult;
    const primRaw = share;
    const prim = Math.min(primRaw, cap);
    const total = additive ? floor + prim : Math.max(floor, prim);
    const thisPrim = total - floor;                       // fiilen prim olarak ödenen
    const thisTopUp = additive ? 0 : Math.max(0, floor - prim);

    paid += total;
    primPaid += Math.max(0, thisPrim);
    topUp += thisTopUp;
    cappedAway += Math.max(0, primRaw - cap);

    return {
      user: w,
      floor,
      capMult,
      cap,
      primRaw,
      prim,
      primPaid: Math.max(0, thisPrim),
      total,
      topUp: thisTopUp,
      capped: primRaw > cap,
      // Prim usulünde "hak edilen piyasa ücreti" diye bir karşılaştırma yok,
      // dolayısıyla ertelenmiş alacak da doğmaz.
      deferred: 0,
    };
  });

  const floorTotal = lines.reduce((a, l) => a + l.floor, 0);
  // Mahsuplu yapıda prim, tabanı ancak brüt kâr bu seviyeyi aştığında geçer.
  // Garanti + prim yapısında böyle bir eşik yoktur — prim her dönem ödenir.
  const highestFloor = lines.length ? Math.max(...lines.map((l) => l.floor)) : 0;
  const primBreakeven = !additive && poolPct > 0 && workers.length > 0
    ? (highestFloor * workers.length * 100) / poolPct
    : null;

  return {
    model: 'prim',
    additive,
    months,
    paid,
    deferred: 0,
    lines,
    pool,
    poolPct,
    share,
    primPaid,
    topUp,
    cappedAway,
    floorTotal,
    primBreakeven,
    primActive: primPaid > 0,
    workerCount: workers.length,
    // Taban ücret kanunen ödenmek zorundadır; brüt kârı aşıyorsa şirket
    // bordrodan zarar ediyor demektir. Yönetim bunu görmeli.
    floorExceedsProfit: floorTotal > gross,
    coverageRatio: floorTotal > 0 ? gross / floorTotal : null,
  };
}

/** Eski maaş modeli — ayarlardan seçilirse kullanılır (ertelenmiş alacak doğurur). */
function legacySalaryLabor(months, workers) {
  const ph = phase();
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
      total: monthlyPaid * months,
      deferred: monthlyDeferred * months,
    };
  });
  return { model: 'salary', months, paid, deferred, lines, marketSalaryActive: ph.marketSalaryActive };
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

// ---------------------------------------------------------------- gelir, gider, kasa

/** Dönem aralığı: verilmezse tüm zamanlar. */
function periodClause(from, to) {
  const f = from || '0000-01-01';
  const t = to || '9999-12-31';
  return { f, t };
}

/**
 * Dönem geliri = tamamlanan ve devam eden işlerin cirosu.
 * Tahsil edilip edilmediğinden bağımsızdır — kâr tahakkuk esasına göre hesaplanır.
 */
function revenueFor(from, to) {
  const { f, t } = periodClause(from, to);
  const r = db
    .prepare(
      `SELECT COALESCE(SUM(revenue),0) AS n FROM jobs
        WHERE status IN ('running','done')
          AND COALESCE(finished_at, started_at, created_at) BETWEEN ? AND ?`
    )
    .get(f, t);
  return Number(r.n) || 0;
}

/** Dönem gideri: iş maliyetleri + kayıtlı şirket giderleri (KDV hariç). */
function expensesFor(from, to) {
  const { f, t } = periodClause(from, to);
  const jobCost = db
    .prepare(
      `SELECT COALESCE(SUM(cost),0) AS n FROM jobs
        WHERE status IN ('running','done')
          AND COALESCE(finished_at, started_at, created_at) BETWEEN ? AND ?`
    )
    .get(f, t);
  const overhead = db
    .prepare('SELECT COALESCE(SUM(amount),0) AS n FROM expenses WHERE spent_at BETWEEN ? AND ?')
    .get(f, t);
  const byCategory = db
    .prepare(
      `SELECT category, COALESCE(SUM(amount),0) AS total, COUNT(*) AS adet
         FROM expenses WHERE spent_at BETWEEN ? AND ?
        GROUP BY category ORDER BY total DESC`
    )
    .all(f, t);
  return {
    jobCost: Number(jobCost.n) || 0,
    overhead: Number(overhead.n) || 0,
    total: (Number(jobCost.n) || 0) + (Number(overhead.n) || 0),
    byCategory,
  };
}

/**
 * Brüt kâr = dönem geliri − dönem gideri.
 * Artık elle yazılmıyor, kayıtlardan hesaplanıyor — sistemin tek kör noktası buydu.
 * Çalışan ortak ücreti bu rakamın İÇİNDE DEĞİLDİR; şelalede ayrıca düşülür.
 */
function grossProfitFor(from, to, defaultMonths = 0) {
  // Tarih verilmezse son `defaultMonths` ay alınır. Aksi hâlde tüm zamanların
  // kârı dönemlik ücretle karşılaştırılır ve sonuç yanıltıcı olur.
  let f = from;
  let t = to;
  if (!f && !t && defaultMonths > 0) {
    t = today();
    f = iso(addMonths(t, -defaultMonths));
  }
  const revenue = revenueFor(f, t);
  const exp = expensesFor(f, t);
  return {
    revenue,
    expenses: exp,
    gross: revenue - exp.total,
    from: f || null,
    to: t || null,
    autoRange: !from && !to && defaultMonths > 0,
  };
}

/** Bir işin tahsilat durumu. */
function jobCollection(jobId) {
  const job = db.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId);
  if (!job) return null;
  const r = db.prepare('SELECT COALESCE(SUM(amount),0) AS n FROM payments WHERE job_id = ?').get(jobId);
  const collected = Number(r.n) || 0;
  const outstanding = Math.max(0, (Number(job.revenue) || 0) - collected);
  const due = job.invoiced_at ? iso(addMonths(job.invoiced_at, 0)) : null;
  let dueDate = null;
  if (job.invoiced_at) {
    const d = toDate(job.invoiced_at);
    d.setUTCDate(d.getUTCDate() + (Number(job.due_days) || 30));
    dueDate = iso(d);
  }
  const overdueDays = dueDate && outstanding > 0
    ? Math.max(0, Math.floor((toDate(today()) - toDate(dueDate)) / 86400000))
    : 0;
  return { job, collected, outstanding, dueDate, overdueDays, due };
}

/** Alacak yaşlandırma: kim ne kadar geciktirdi. */
function receivables() {
  const jobs = db
    .prepare("SELECT * FROM jobs WHERE status IN ('running','done') AND revenue > 0 ORDER BY invoiced_at, id")
    .all();
  const rows = [];
  const buckets = { current: 0, d30: 0, d60: 0, d90: 0, d90plus: 0 };
  let totalOutstanding = 0;
  let totalCollected = 0;

  for (const j of jobs) {
    const c = jobCollection(j.id);
    totalCollected += c.collected;
    if (c.outstanding <= 0) continue;
    totalOutstanding += c.outstanding;
    const d = c.overdueDays;
    if (d <= 0) buckets.current += c.outstanding;
    else if (d <= 30) buckets.d30 += c.outstanding;
    else if (d <= 60) buckets.d60 += c.outstanding;
    else if (d <= 90) buckets.d90 += c.outstanding;
    else buckets.d90plus += c.outstanding;
    rows.push({ ...c, customer: j.customer, title: j.title, revenue: j.revenue });
  }
  rows.sort((a, b) => b.overdueDays - a.overdueDays || b.outstanding - a.outstanding);
  return { rows, buckets, totalOutstanding, totalCollected };
}

/**
 * Kasa / banka bakiyesi.
 *   Giren  = onaylı sermaye dekontları + iş tahsilatları + devirden şirkete kalan
 *   Çıkan  = ödenmiş giderler + ödenmiş kâr dağıtımları + nakit emek ödemeleri
 * Muhasebe defteri değil, ortağın "şirkette şu an ne kadar para var" sorusunun cevabı.
 */
function cashPosition() {
  const q = (sql, ...args) => Number(db.prepare(sql).get(...args).n) || 0;
  const capital = q("SELECT COALESCE(SUM(amount),0) AS n FROM deposits WHERE status='approved'");
  const collected = q('SELECT COALESCE(SUM(amount),0) AS n FROM payments');
  const transferIn = q('SELECT COALESCE(SUM(company_amount),0) AS n FROM transfers WHERE status=\'completed\'');
  const expensesPaid = q('SELECT COALESCE(SUM(amount + vat),0) AS n FROM expenses WHERE paid=1');
  const jobCosts = q("SELECT COALESCE(SUM(cost),0) AS n FROM jobs WHERE status IN ('running','done')");
  const distributed = q(
    `SELECT COALESCE(SUM(distributable + founder_usufruct),0) AS n FROM distributions WHERE status='paid'`
  );
  const deferredCash = q("SELECT COALESCE(SUM(amount),0) AS n FROM deferred_settlements WHERE method='cash'");
  const salaries = q(
    "SELECT COALESCE(SUM(working_partner_cost),0) AS n FROM distributions WHERE status IN ('approved','paid')"
  );

  const inflow = capital + collected + transferIn;
  const outflow = expensesPaid + jobCosts + distributed + deferredCash + salaries;
  return {
    capital, collected, transferIn, inflow,
    expensesPaid, jobCosts, distributed, deferredCash, salaries, outflow,
    balance: inflow - outflow,
  };
}

// ---------------------------------------------------------------- stopaj

/** Kâr payı stopajı. Oran mevzuatla değişir; ayardan gelir. */
function withholding(amount) {
  const pct = getNumber('withholding_tax_pct');
  const gross = Number(amount) || 0;
  const tax = (gross * pct) / 100;
  return { pct, gross, tax, net: gross - tax };
}

// ---------------------------------------------------------------- fiyatlama

/**
 * Saat maliyeti ve teklif fiyatı. Yanlış fiyatlama küçük atölyelerin
 * bir numaralı batma sebebi — göz kararı yerine kalem kalem hesap.
 */
function priceQuote({ hours, machineId, materialCost = 0, powerKw = 0, marginPct }) {
  const h = Math.max(0, Number(hours) || 0);
  const machine = machineId ? db.prepare('SELECT * FROM machines WHERE id = ?').get(machineId) : null;

  // Amortisman: alım bedeli / (kapasite saati × 60 ay) — 5 yıllık faydalı ömür varsayımı
  const monthlyCapacity = machine ? Number(machine.capacity_hours_month) || 0 : 0;
  const lifetimeHours = monthlyCapacity * 60;
  const depreciationPerHour = machine && lifetimeHours > 0
    ? (Number(machine.purchase_price) || 0) / lifetimeHours
    : 0;

  const electricityPerHour = (Number(powerKw) || 0) * getNumber('price_electricity_kwh');
  const laborPerHour = getNumber('price_labor_hour');
  const overheadPerHour = getNumber('price_overhead_hour');

  const perHour = depreciationPerHour + electricityPerHour + laborPerHour + overheadPerHour;
  const timeCost = perHour * h;
  const material = Number(materialCost) || 0;
  const cost = timeCost + material;

  const margin = marginPct !== undefined && marginPct !== '' && marginPct !== null
    ? Number(marginPct)
    : getNumber('price_target_margin_pct');
  // Marj, satış fiyatı üzerinden: fiyat = maliyet / (1 − marj)
  const price = margin < 100 ? cost / (1 - margin / 100) : cost;

  return {
    hours: h,
    machine,
    depreciationPerHour,
    electricityPerHour,
    laborPerHour,
    overheadPerHour,
    perHour,
    timeCost,
    material,
    cost,
    margin,
    price,
    profit: price - cost,
  };
}

// ---------------------------------------------------------------- oylama

/** Bir oylamanın sonucu — oy ağırlığı pay adedine göre. */
function voteResult(voteId) {
  const vote = db.prepare('SELECT * FROM votes WHERE id = ?').get(voteId);
  if (!vote) return null;
  const ballots = db
    .prepare('SELECT b.*, u.name FROM vote_ballots b JOIN users u ON u.id = b.user_id WHERE b.vote_id = ? ORDER BY b.id')
    .all(voteId);
  const total = totalShares();
  const sum = (c) => ballots.filter((b) => b.choice === c).reduce((a, b) => a + (Number(b.shares) || 0), 0);
  const yes = sum('yes');
  const no = sum('no');
  const abstain = sum('abstain');
  const cast = yes + no + abstain;
  const turnoutPct = total > 0 ? (cast / total) * 100 : 0;
  const decisive = yes + no;
  const yesPct = decisive > 0 ? (yes / decisive) * 100 : 0;
  const quorumMet = turnoutPct >= (Number(vote.quorum_pct) || 0);
  const passed = quorumMet && yesPct >= (Number(vote.pass_pct) || 50);
  return {
    vote, ballots, total, yes, no, abstain, cast,
    turnoutPct, yesPct, quorumMet, passed,
    yesPctOfTotal: total > 0 ? (yes / total) * 100 : 0,
    noPctOfTotal: total > 0 ? (no / total) * 100 : 0,
    abstainPctOfTotal: total > 0 ? (abstain / total) * 100 : 0,
  };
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
  revenueFor,
  expensesFor,
  grossProfitFor,
  jobCollection,
  receivables,
  cashPosition,
  withholding,
  priceQuote,
  voteResult,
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
