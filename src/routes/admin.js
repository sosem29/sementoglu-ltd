'use strict';

const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { db, allSettings, setSetting, getNumber, log, DEFAULT_SETTINGS, UPLOAD_DIR } = require('../db');
const R = require('../rules');
const { requireAdmin } = require('../auth');
const { receiptUpload, documentUpload } = require('../uploads');

const router = express.Router();
router.use(requireAdmin);

const num = (v) => {
  const n = Number(String(v ?? '').replace(/\./g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
};
const back = (req, res, to, type, text) => {
  req.session.flash = { type, text };
  res.redirect(to);
};

// ---------------------------------------------------------------- özet

router.get('/', (req, res) => {
  const m = R.machineStats();
  res.render('admin/index', {
    title: 'Yönetim',
    m,
    pendingUsers: db.prepare("SELECT COUNT(*) AS n FROM users WHERE status='pending'").get().n,
    pendingDeposits: db.prepare("SELECT COUNT(*) AS n FROM deposits WHERE status='pending'").get().n,
    pendingDepositSum: db.prepare("SELECT COALESCE(SUM(amount),0) AS n FROM deposits WHERE status='pending'").get().n,
    openTransfers: db
      .prepare("SELECT COUNT(*) AS n FROM transfers WHERE status IN ('notice','listed','matched','board_approved')")
      .get().n,
    partners: R.partners(),
    total: R.totalShares(),
    unit: R.unitValue(),
    valuation: R.activeValuation(),
    cap: R.annualCapUsage(),
    entry: R.checkEntryEligibility(),
    capitalRaised: db.prepare("SELECT COALESCE(SUM(amount),0) AS n FROM deposits WHERE status='approved'").get().n,
    windows: R.upcomingWindows(R.today(), 3),
    audit: db
      .prepare('SELECT a.*, u.name FROM audit_log a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 12')
      .all(),
  });
});

// ---------------------------------------------------------------- üyeler

router.get('/uyeler', (req, res) => {
  const users = db
    .prepare(
      `SELECT u.*, COALESCE(SUM(l.qty),0) AS shares,
              (SELECT COALESCE(SUM(amount),0) FROM deposits d WHERE d.user_id=u.id AND d.status='approved') AS invested
         FROM users u LEFT JOIN share_ledger l ON l.user_id = u.id
        GROUP BY u.id ORDER BY u.status='pending' DESC, u.id`
    )
    .all();
  res.render('admin/uyeler', { title: 'Üyeler', users, entry: R.checkEntryEligibility(), unit: R.unitValue() });
});

router.post('/uyeler/:id', (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!u) return back(req, res, '/admin/uyeler', 'err', 'Üye bulunamadı.');
  const action = req.body.action;

  if (action === 'approve') {
    const entry = R.checkEntryEligibility();
    if (!entry.ok && u.status !== 'active') return back(req, res, '/admin/uyeler', 'err', entry.detail);
    db.prepare("UPDATE users SET status='active' WHERE id=?").run(u.id);
    log(req.user.id, 'user_approved', u.email);
  } else if (action === 'reject') {
    db.prepare("UPDATE users SET status='rejected' WHERE id=?").run(u.id);
  } else if (action === 'suspend') {
    db.prepare("UPDATE users SET status='suspended' WHERE id=?").run(u.id);
  } else if (action === 'save') {
    const isWorker = req.body.is_working_partner ? 1 : 0;
    const paid = req.body.monthly_salary_paid !== undefined && req.body.monthly_salary_paid !== ''
      ? num(req.body.monthly_salary_paid)
      : (isWorker ? getNumber('min_wage_monthly') : 0);
    const capMult = String(req.body.prim_cap_multiplier || '').trim();
    db.prepare(
      `UPDATE users SET is_working_partner=?, monthly_salary=?, monthly_salary_paid=?,
              prim_cap_multiplier=?, is_founder=?, role=?, note=? WHERE id=?`
    ).run(
      isWorker,
      num(req.body.monthly_salary),
      isWorker ? paid : 0,
      capMult === '' ? null : num(capMult),
      req.body.is_founder ? 1 : 0,
      req.body.role === 'admin' ? 'admin' : 'member',
      req.body.note ? String(req.body.note).trim() : null,
      u.id
    );
    log(req.user.id, 'user_updated', u.email);
  }
  back(req, res, '/admin/uyeler', 'ok', 'Kaydedildi.');
});

// ---------------------------------------------------------------- dekontlar

router.get('/dekontlar', (req, res) => {
  const deposits = db
    .prepare(
      `SELECT d.*, u.name, u.email, u.ref_code
         FROM deposits d JOIN users u ON u.id = d.user_id
        ORDER BY d.status='pending' DESC, d.id DESC`
    )
    .all();
  res.render('admin/dekontlar', { title: 'Dekont Onayı', deposits, unit: R.unitValue(), valuation: R.activeValuation() });
});

router.post('/dekontlar/:id', (req, res) => {
  const dep = db.prepare('SELECT * FROM deposits WHERE id = ?').get(req.params.id);
  if (!dep) return back(req, res, '/admin/dekontlar', 'err', 'Kayıt bulunamadı.');
  if (dep.status !== 'pending') return back(req, res, '/admin/dekontlar', 'err', 'Bu dekont zaten sonuçlandırılmış.');

  if (req.body.action === 'reject') {
    db.prepare("UPDATE deposits SET status='rejected', admin_note=?, reviewed_by=?, reviewed_at=datetime('now') WHERE id=?")
      .run(req.body.admin_note || null, req.user.id, dep.id);
    log(req.user.id, 'deposit_rejected', `#${dep.id}`);
    return back(req, res, '/admin/dekontlar', 'ok', 'Dekont reddedildi.');
  }

  // Onay → pay tahsisi. Fiyat aktif değerlemenin birim pay değeri.
  const val = R.activeValuation();
  const unit = R.unitValue();
  if (!(unit > 0)) return back(req, res, '/admin/dekontlar', 'err', 'Birim pay değeri tanımsız. Önce değerleme girin.');

  const shares = Math.floor(dep.amount / unit);
  if (shares <= 0)
    return back(req, res, '/admin/dekontlar', 'err', `Tutar bir paydan küçük (birim pay ${R.money(unit)} TL).`);

  db.transaction(() => {
    db.prepare(
      `UPDATE deposits SET status='approved', shares_issued=?, unit_price=?, valuation_id=?,
                           admin_note=?, reviewed_by=?, reviewed_at=datetime('now') WHERE id=?`
    ).run(shares, unit, val ? val.id : null, req.body.admin_note || null, req.user.id, dep.id);

    db.prepare(
      `INSERT INTO share_ledger(user_id, qty, unit_price, kind, deposit_id, valuation_id, occurred_at, note)
       VALUES(?,?,?,'issue',?,?,?,?)`
    ).run(dep.user_id, shares, unit, dep.id, val ? val.id : null, dep.sent_at || R.today(), `Dekont #${dep.id}`);

    // Bağlılık sayacı ilk onaylı yatırımla başlar.
    db.prepare("UPDATE users SET joined_at = COALESCE(joined_at, ?), status='active' WHERE id=?")
      .run(dep.sent_at || R.today(), dep.user_id);

    // Yeni sermaye girdi: özsermaye ve toplam pay güncellenir, birim fiyat
    // bir sonraki değerlemeye kadar sabit kalır.
    if (val) {
      db.prepare('UPDATE valuations SET equity = equity + ?, total_shares = total_shares + ? WHERE id = ?')
        .run(dep.amount, shares, val.id);
    }
  })();

  log(req.user.id, 'deposit_approved', `#${dep.id} → ${shares} pay`);
  back(req, res, '/admin/dekontlar', 'ok', `Onaylandı. ${R.int(shares)} pay tahsis edildi.`);
});

// ---------------------------------------------------------------- makineler

router.get('/makineler', (req, res) => {
  res.render('admin/makineler', { title: 'Makine Yönetimi', m: R.machineStats() });
});

router.post('/makineler', (req, res) => {
  const b = req.body;
  if (b.action === 'delete') {
    db.prepare('UPDATE jobs SET machine_id=NULL WHERE machine_id=?').run(b.id);
    db.prepare('DELETE FROM machines WHERE id=?').run(b.id);
    return back(req, res, '/admin/makineler', 'ok', 'Makine silindi.');
  }
  const fields = [
    String(b.name || '').trim(),
    String(b.type || '').trim(),
    b.model || null,
    ['active', 'idle', 'maintenance', 'planned'].includes(b.status) ? b.status : 'idle',
    num(b.purchase_price),
    num(b.fair_value),
    b.purchase_date || null,
    num(b.capacity_hours_month) || 200,
    b.location || null,
    b.note || null,
  ];
  if (!fields[0] || !fields[1]) return back(req, res, '/admin/makineler', 'err', 'Ad ve tip zorunlu.');

  if (b.id) {
    db.prepare(
      `UPDATE machines SET name=?, type=?, model=?, status=?, purchase_price=?, fair_value=?,
              purchase_date=?, capacity_hours_month=?, location=?, note=? WHERE id=?`
    ).run(...fields, b.id);
  } else {
    db.prepare(
      `INSERT INTO machines(name, type, model, status, purchase_price, fair_value,
              purchase_date, capacity_hours_month, location, note) VALUES(?,?,?,?,?,?,?,?,?,?)`
    ).run(...fields);
  }
  log(req.user.id, 'machine_saved', fields[0]);
  back(req, res, '/admin/makineler', 'ok', 'Makine kaydedildi.');
});

// ---------------------------------------------------------------- işler

router.get('/isler', (req, res) => {
  const jobs = db
    .prepare('SELECT j.*, m.name AS machine_name FROM jobs j LEFT JOIN machines m ON m.id=j.machine_id ORDER BY j.id DESC')
    .all();
  res.render('admin/isler', { title: 'İş Emirleri', jobs, machines: db.prepare('SELECT * FROM machines ORDER BY name').all() });
});

router.post('/isler', (req, res) => {
  const b = req.body;
  if (b.action === 'delete') {
    db.prepare('DELETE FROM jobs WHERE id=?').run(b.id);
    return back(req, res, '/admin/isler', 'ok', 'İş silindi.');
  }
  const status = ['queued', 'running', 'done', 'cancelled'].includes(b.status) ? b.status : 'queued';
  const fields = [
    b.machine_id || null,
    String(b.title || '').trim(),
    b.customer || null,
    status,
    num(b.hours_planned),
    num(b.hours_done),
    num(b.revenue),
    num(b.cost),
    b.started_at || (status === 'running' ? R.today() : null),
    b.due_at || null,
    status === 'done' ? b.finished_at || R.today() : null,
  ];
  if (!fields[1]) return back(req, res, '/admin/isler', 'err', 'İş başlığı zorunlu.');

  if (b.id) {
    db.prepare(
      `UPDATE jobs SET machine_id=?, title=?, customer=?, status=?, hours_planned=?, hours_done=?,
              revenue=?, cost=?, started_at=?, due_at=?, finished_at=? WHERE id=?`
    ).run(...fields, b.id);
  } else {
    db.prepare(
      `INSERT INTO jobs(machine_id, title, customer, status, hours_planned, hours_done,
              revenue, cost, started_at, due_at, finished_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)`
    ).run(...fields);
  }
  back(req, res, '/admin/isler', 'ok', 'İş kaydedildi.');
});

// ---------------------------------------------------------------- değerleme

router.get('/degerleme', (req, res) => {
  const machinesFair = db.prepare('SELECT COALESCE(SUM(fair_value),0) AS n FROM machines').get().n;
  const machinesBook = db.prepare('SELECT COALESCE(SUM(purchase_price),0) AS n FROM machines').get().n;
  res.render('admin/degerleme', {
    title: 'Değerleme',
    valuations: db.prepare('SELECT * FROM valuations ORDER BY effective_from DESC').all(),
    active: R.activeValuation(),
    total: R.totalShares(),
    suggest: { machinesFair, machinesBook },
  });
});

router.post('/degerleme', (req, res) => {
  const b = req.body;
  if (b.action === 'activate') {
    db.prepare('UPDATE valuations SET is_active=0').run();
    db.prepare('UPDATE valuations SET is_active=1 WHERE id=?').run(b.id);
    return back(req, res, '/admin/degerleme', 'ok', 'Değerleme aktifleştirildi.');
  }
  const total = parseInt(b.total_shares, 10) || R.totalShares();
  const payload = {
    period_label: String(b.period_label || '').trim() || `${new Date().getFullYear()} değerlemesi`,
    equity: num(b.equity),
    equipment_fair_value: num(b.equipment_fair_value),
    equipment_book_value: num(b.equipment_book_value),
    total_shares: total,
    appraiser: b.appraiser || null,
    effective_from: b.effective_from || R.today(),
    note: b.note || null,
  };
  const unit = R.computeUnitValue(payload);

  db.transaction(() => {
    db.prepare('UPDATE valuations SET is_active=0').run();
    db.prepare(
      `INSERT INTO valuations(period_label, equity, equipment_fair_value, equipment_book_value,
              total_shares, unit_value, appraiser, effective_from, is_active, note)
       VALUES(?,?,?,?,?,?,?,?,1,?)`
    ).run(
      payload.period_label,
      payload.equity,
      payload.equipment_fair_value,
      payload.equipment_book_value,
      payload.total_shares,
      unit,
      payload.appraiser,
      payload.effective_from,
      payload.note
    );
  })();

  log(req.user.id, 'valuation_created', `${payload.period_label} → ${R.money(unit)} TL/pay`);
  back(req, res, '/admin/degerleme', 'ok', `Yeni birim pay değeri: ${R.money(unit)} TL`);
});

// ---------------------------------------------------------------- kâr dağıtımı

router.get('/dagitim', (req, res) => {
  const months = parseInt(req.query.months, 10) || 3;
  const from = req.query.from || '';
  const to = req.query.to || '';

  // Brüt kâr artık elle yazılmıyor: gelir − gider olarak kayıtlardan geliyor.
  // Yine de yönetim gerekçesini yazarak elle geçersiz kılabilir (denetim izine düşer).
  const gp = R.grossProfitFor(from || null, to || null, months);
  const gross = req.query.gross !== undefined && req.query.gross !== '' ? num(req.query.gross) : gp.gross;
  const manualOverride = req.query.gross !== undefined && req.query.gross !== '' &&
    Math.abs(num(req.query.gross) - gp.gross) > 0.5;

  const labor = R.workingPartnerLabor(months, gross);
  const salaries = req.query.salaries !== undefined && req.query.salaries !== ''
    ? num(req.query.salaries) : labor.paid;
  const preview = gross > 0 ? R.computeDistribution({ grossProfit: gross, workingPartnerCost: salaries }) : null;

  res.render('admin/dagitim', {
    title: 'Kâr Dağıtımı',
    dists: db.prepare('SELECT * FROM distributions ORDER BY id DESC').all(),
    preview,
    gp,
    manualOverride,
    withholdingPct: getNumber('withholding_tax_pct'),
    q: { gross, months, salaries, from, to, period_label: req.query.period_label || '' },
    partners: R.partners(),
    founders: db.prepare("SELECT * FROM users WHERE is_founder=1 AND status='active'").all(),
    workers: db.prepare("SELECT * FROM users WHERE is_working_partner=1 AND status='active'").all(),
    total: R.totalShares(),
    labor,
    phase: R.phase(),
    accumulatedDeferred: R.accumulatedDeferredLabor(),
  });
});

router.post('/dagitim', (req, res) => {
  const b = req.body;

  if (b.action === 'approve' || b.action === 'pay') {
    const status = b.action === 'approve' ? 'approved' : 'paid';
    db.prepare('UPDATE distributions SET status=? WHERE id=?').run(status, b.id);
    log(req.user.id, 'distribution_' + status, `#${b.id}`);
    return back(req, res, '/admin/dagitim', 'ok', b.action === 'approve' ? 'Dağıtım onaylandı.' : 'Ödendi olarak işaretlendi.');
  }
  if (b.action === 'delete') {
    db.prepare('DELETE FROM distribution_lines WHERE distribution_id=?').run(b.id);
    db.prepare('DELETE FROM distributions WHERE id=?').run(b.id);
    return back(req, res, '/admin/dagitim', 'ok', 'Taslak silindi.');
  }

  const months = parseInt(b.months, 10) || 3;
  const gp = R.grossProfitFor(b.from || null, b.to || null, months);
  const gross = b.gross !== undefined && b.gross !== '' ? num(b.gross) : gp.gross;
  const labor = R.workingPartnerLabor(months, gross);
  const salaries = b.salaries !== undefined && b.salaries !== '' ? num(b.salaries) : labor.paid;
  if (gross <= 0) return back(req, res, '/admin/dagitim', 'err', 'Dönemde dağıtılacak kâr yok.');

  const c = R.computeDistribution({ grossProfit: gross, workingPartnerCost: salaries });
  const label = String(b.period_label || '').trim() || `${new Date().getFullYear()} dönemi`;
  const partnerList = R.partners();
  const founders = db.prepare("SELECT * FROM users WHERE is_founder=1 AND status='active'").all();
  const whPct = getNumber('withholding_tax_pct');

  db.transaction(() => {
    // Stopaj yalnız kâr payı ve intifa payından kesilir; ücret bordro tarafıdır.
    const taxable = c.toShareholders + c.founderUsufruct;
    const whTotal = (taxable * whPct) / 100;

    const info = db
      .prepare(
        `INSERT INTO distributions(period_label, gross_profit, working_partner_cost, net_profit,
                legal_reserve, reserve_fund, emergency_fund, founder_usufruct, deferred_labor,
                distributable, withholding_tax, withholding_pct, status, note)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'draft',?)`
      )
      .run(label, c.gross, c.salaries, c.net, c.legalReserve, c.reserveFund, c.emergencyFund,
        c.founderUsufruct, labor.deferred, c.toShareholders, whTotal, whPct, b.note || null);
    const did = info.lastInsertRowid;
    const line = db.prepare(
      `INSERT INTO distribution_lines(distribution_id, user_id, kind, shares, amount, withholding, net_amount)
       VALUES(?,?,?,?,?,?,?)`
    );
    const taxed = (amt) => {
      const t = (amt * whPct) / 100;
      return [t, amt - t];
    };

    // 1) Çalışan ortak ücretleri — kâr payından önce, gider olarak. Stopaj kesilmez.
    for (const l of labor.lines) {
      const amt = l.total !== undefined ? l.total : l.paid;
      if (amt > 0) line.run(did, l.user.id, 'salary', 0, amt, 0, amt);
      if (l.deferred > 0) line.run(did, l.user.id, 'deferred', 0, l.deferred, 0, l.deferred);
    }
    // 2) Kurucu intifa payı — eşik altında hiç doğmaz.
    if (c.founderUsufruct > 0 && founders.length) {
      for (const f of founders) {
        const amt = c.founderUsufruct / founders.length;
        line.run(did, f.id, 'usufruct', 0, amt, ...taxed(amt));
      }
    }
    // 3) Kalan → paylara oranla, stopaj düşülerek.
    for (const p of partnerList) {
      const amt = p.shares * c.perShare;
      line.run(did, p.id, 'dividend', p.shares, amt, ...taxed(amt));
    }
  })();

  log(req.user.id, 'distribution_created', label);
  back(req, res, '/admin/dagitim', 'ok', 'Dağıtım taslağı oluşturuldu.');
});

router.get('/dagitim/:id', (req, res) => {
  const d = db.prepare('SELECT * FROM distributions WHERE id=?').get(req.params.id);
  if (!d) return res.status(404).render('404', { title: 'Bulunamadı' });
  const lines = db
    .prepare('SELECT dl.*, u.name FROM distribution_lines dl JOIN users u ON u.id=dl.user_id WHERE dl.distribution_id=? ORDER BY dl.kind, u.name')
    .all(d.id);
  res.render('admin/dagitim_detay', { title: d.period_label, d, lines });
});

// ---------------------------------------------------------------- giderler

const EXPENSE_CATEGORIES = [
  'Kira', 'Elektrik', 'Su / Doğalgaz', 'İnternet / Telefon', 'Malzeme / Sarf',
  'Bakım / Onarım', 'Yedek parça', 'Nakliye / Kargo', 'Muhasebe / Mali müşavir',
  'Sigorta', 'Yazılım / Lisans', 'Vergi / Harç', 'Banka masrafı', 'Diğer',
];

router.get('/giderler', (req, res) => {
  const from = req.query.from || '';
  const to = req.query.to || '';
  const where = from || to ? 'WHERE spent_at BETWEEN ? AND ?' : '';
  const args = from || to ? [from || '0000-01-01', to || '9999-12-31'] : [];
  res.render('admin/giderler', {
    title: 'Şirket Giderleri',
    categories: EXPENSE_CATEGORIES,
    machines: db.prepare('SELECT * FROM machines ORDER BY name').all(),
    expenses: db
      .prepare(`SELECT e.*, m.name AS machine_name FROM expenses e
                LEFT JOIN machines m ON m.id = e.machine_id ${where}
                ORDER BY e.spent_at DESC, e.id DESC`)
      .all(...args),
    summary: R.expensesFor(from || null, to || null),
    gp: R.grossProfitFor(from || null, to || null),
    q: { from, to },
  });
});

router.post('/giderler', (req, res) => {
  receiptUpload.single('receipt')(req, res, (err) => {
    if (err) return back(req, res, '/admin/giderler', 'err', err.message);
    const b = req.body;

    if (b.action === 'delete') {
      const e = db.prepare('SELECT * FROM expenses WHERE id=?').get(b.id);
      if (e && e.receipt_path) fs.unlink(path.join(UPLOAD_DIR, path.basename(e.receipt_path)), () => {});
      db.prepare('DELETE FROM expenses WHERE id=?').run(b.id);
      return back(req, res, '/admin/giderler', 'ok', 'Gider silindi.');
    }
    if (b.action === 'toggle_paid') {
      db.prepare('UPDATE expenses SET paid = 1 - paid WHERE id=?').run(b.id);
      return back(req, res, '/admin/giderler', 'ok', 'Ödeme durumu güncellendi.');
    }

    const amount = num(b.amount);
    if (!String(b.description || '').trim()) return back(req, res, '/admin/giderler', 'err', 'Açıklama zorunlu.');
    if (amount <= 0) return back(req, res, '/admin/giderler', 'err', 'Tutar girin.');

    db.prepare(
      `INSERT INTO expenses(category, description, amount, vat, supplier, spent_at, paid,
              machine_id, receipt_path, receipt_mime, created_by, note)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(
      b.category || 'Diğer',
      String(b.description).trim(),
      amount,
      num(b.vat),
      b.supplier ? String(b.supplier).trim() : null,
      b.spent_at || R.today(),
      b.paid ? 1 : 0,
      b.machine_id || null,
      req.file ? path.basename(req.file.path) : null,
      req.file ? req.file.mimetype : null,
      req.user.id,
      b.note || null
    );
    log(req.user.id, 'expense_added', `${b.category} · ${R.money(amount)} TL`);
    back(req, res, '/admin/giderler', 'ok', 'Gider kaydedildi.');
  });
});

/** Gider faturası — yalnız yönetim görür. */
router.get('/gider-fatura/:id', (req, res) => {
  const e = db.prepare('SELECT * FROM expenses WHERE id = ?').get(req.params.id);
  if (!e || !e.receipt_path) return res.status(404).render('404', { title: 'Bulunamadı' });
  const file = path.join(UPLOAD_DIR, path.basename(e.receipt_path));
  if (!fs.existsSync(file)) return res.status(404).render('404', { title: 'Dosya bulunamadı' });
  res.type(e.receipt_mime || 'application/octet-stream').sendFile(file);
});

// ---------------------------------------------------------------- tahsilat

router.get('/tahsilat', (req, res) => {
  res.render('admin/tahsilat', {
    title: 'Tahsilat ve Alacaklar',
    rec: R.receivables(),
    cash: R.cashPosition(),
    jobs: db
      .prepare("SELECT * FROM jobs WHERE status IN ('running','done') AND revenue > 0 ORDER BY id DESC")
      .all(),
    payments: db
      .prepare('SELECT p.*, j.title, j.customer FROM payments p JOIN jobs j ON j.id = p.job_id ORDER BY p.id DESC LIMIT 30')
      .all(),
  });
});

router.post('/tahsilat', (req, res) => {
  const b = req.body;
  if (b.action === 'delete') {
    db.prepare('DELETE FROM payments WHERE id=?').run(b.id);
    return back(req, res, '/admin/tahsilat', 'ok', 'Tahsilat kaydı silindi.');
  }
  if (b.action === 'invoice') {
    db.prepare('UPDATE jobs SET invoice_no=?, invoiced_at=?, due_days=? WHERE id=?')
      .run(b.invoice_no || null, b.invoiced_at || R.today(), parseInt(b.due_days, 10) || 30, b.job_id);
    return back(req, res, '/admin/tahsilat', 'ok', 'Fatura bilgisi kaydedildi.');
  }

  const job = db.prepare('SELECT * FROM jobs WHERE id=?').get(b.job_id);
  if (!job) return back(req, res, '/admin/tahsilat', 'err', 'İş bulunamadı.');
  const amount = num(b.amount);
  if (amount <= 0) return back(req, res, '/admin/tahsilat', 'err', 'Tutar girin.');

  const c = R.jobCollection(job.id);
  if (amount > c.outstanding + 0.01)
    return back(req, res, '/admin/tahsilat', 'err',
      `Kalan alacak ${R.money(c.outstanding)} TL. Bundan fazla tahsilat girilemez.`);

  db.prepare('INSERT INTO payments(job_id, amount, paid_at, method, note, created_by) VALUES(?,?,?,?,?,?)')
    .run(job.id, amount, b.paid_at || R.today(), b.method || null, b.note || null, req.user.id);
  log(req.user.id, 'payment_added', `#${job.id} ${R.money(amount)} TL`);
  back(req, res, '/admin/tahsilat', 'ok', `${R.money(amount)} TL tahsilat işlendi.`);
});

// ---------------------------------------------------------------- oylama

router.get('/oylama', (req, res) => {
  const votes = db.prepare('SELECT * FROM votes ORDER BY id DESC').all();
  res.render('admin/oylama', {
    title: 'Ortak Oylaması',
    votes: votes.map((v) => R.voteResult(v.id)),
  });
});

router.post('/oylama', (req, res) => {
  const b = req.body;
  if (b.action === 'open') {
    db.prepare("UPDATE votes SET status='open', opens_at=COALESCE(opens_at, ?) WHERE id=?").run(R.today(), b.id);
    return back(req, res, '/admin/oylama', 'ok', 'Oylama ortaklara açıldı.');
  }
  if (b.action === 'close') {
    const r = R.voteResult(b.id);
    const result = !r.quorumMet ? 'Nisap sağlanmadı' : r.passed ? 'KABUL' : 'RED';
    db.prepare("UPDATE votes SET status='closed', closes_at=?, result=? WHERE id=?").run(R.today(), result, b.id);
    log(req.user.id, 'vote_closed', `#${b.id} → ${result}`);
    return back(req, res, '/admin/oylama', 'ok', `Oylama kapatıldı: ${result}`);
  }
  if (b.action === 'delete') {
    db.prepare('DELETE FROM vote_ballots WHERE vote_id=?').run(b.id);
    db.prepare('DELETE FROM votes WHERE id=?').run(b.id);
    return back(req, res, '/admin/oylama', 'ok', 'Oylama silindi.');
  }

  const title = String(b.title || '').trim();
  const body = String(b.body || '').trim();
  if (!title || !body) return back(req, res, '/admin/oylama', 'err', 'Başlık ve gündem metni zorunlu.');
  db.prepare(
    'INSERT INTO votes(title, body, quorum_pct, pass_pct, closes_at, created_by) VALUES(?,?,?,?,?,?)'
  ).run(title, body, num(b.quorum_pct) || 50, num(b.pass_pct) || 50, b.closes_at || null, req.user.id);
  log(req.user.id, 'vote_created', title);
  back(req, res, '/admin/oylama', 'ok', 'Gündem oluşturuldu. "Aç" dediğinizde ortaklar oy kullanabilir.');
});

// ---------------------------------------------------------------- fiyatlama

router.get('/fiyatlama', (req, res) => {
  const q = req.query;
  const has = q.hours !== undefined && q.hours !== '';
  res.render('admin/fiyatlama', {
    title: 'Fiyatlama Yardımcısı',
    machines: db.prepare("SELECT * FROM machines WHERE status IN ('active','idle') ORDER BY name").all(),
    quote: has
      ? R.priceQuote({
          hours: num(q.hours),
          machineId: q.machine_id || null,
          materialCost: num(q.material),
          powerKw: num(q.power),
          marginPct: q.margin,
        })
      : null,
    q: {
      hours: q.hours || '', machine_id: q.machine_id || '',
      material: q.material || '', power: q.power || '', margin: q.margin || '',
    },
  });
});

// ---------------------------------------------------------------- belge arşivi

const DOC_CATEGORIES = [
  'Ortaklar sözleşmesi', 'Esas sözleşme', 'Yönetim kurulu kararı', 'Genel kurul tutanağı',
  'Eksper / değerleme raporu', 'Sigorta poliçesi', 'Kira sözleşmesi', 'Mali tablo', 'Diğer',
];

router.get('/belgeler', (req, res) => {
  res.render('admin/belgeler', {
    title: 'Belge Arşivi',
    categories: DOC_CATEGORIES,
    docs: db
      .prepare('SELECT d.*, u.name AS uploader FROM documents d LEFT JOIN users u ON u.id = d.uploaded_by ORDER BY d.id DESC')
      .all(),
  });
});

router.post('/belgeler', (req, res) => {
  documentUpload.single('file')(req, res, (err) => {
    if (err) return back(req, res, '/admin/belgeler', 'err', err.message);
    if (req.body.action === 'delete') {
      const d = db.prepare('SELECT * FROM documents WHERE id=?').get(req.body.id);
      if (d) fs.unlink(path.join(UPLOAD_DIR, path.basename(d.file_path)), () => {});
      db.prepare('DELETE FROM documents WHERE id=?').run(req.body.id);
      return back(req, res, '/admin/belgeler', 'ok', 'Belge silindi.');
    }
    const title = String(req.body.title || '').trim();
    if (!title) return back(req, res, '/admin/belgeler', 'err', 'Belge adı zorunlu.');
    if (!req.file) return back(req, res, '/admin/belgeler', 'err', 'Dosya seçin.');
    db.prepare(
      'INSERT INTO documents(title, category, file_path, file_mime, file_size, uploaded_by, note) VALUES(?,?,?,?,?,?,?)'
    ).run(title, req.body.category || 'Diğer', path.basename(req.file.path),
      req.file.mimetype, req.file.size, req.user.id, req.body.note || null);
    log(req.user.id, 'document_added', title);
    back(req, res, '/admin/belgeler', 'ok', 'Belge arşive eklendi ve ortaklara açıldı.');
  });
});

// ---------------------------------------------------------------- ertelenmiş emek alacağı

router.get('/emek-alacagi', (req, res) => {
  const ledger = R.deferredLaborLedger();
  const unit = R.unitValue();
  res.render('admin/emek_alacagi', {
    title: 'Ertelenmiş Emek Alacağı',
    ledger,
    unit,
    preview: R.deferredToSharesPreview(ledger.totalOutstanding, unit),
    previews: Object.fromEntries(
      ledger.rows.map((r) => [r.user_id, R.deferredToSharesPreview(r.outstanding, unit)])
    ),
    history: db
      .prepare(
        `SELECT s.*, u.name FROM deferred_settlements s JOIN users u ON u.id = s.user_id
          ORDER BY s.id DESC`
      )
      .all(),
    gate: getNumber('gate_deferred_labor'),
    workers: db.prepare("SELECT * FROM users WHERE status='active' AND is_working_partner=1 ORDER BY name").all(),
  });
});

router.post('/emek-alacagi', (req, res) => {
  const b = req.body;
  const u = db.prepare("SELECT * FROM users WHERE id = ? AND status='active'").get(b.user_id);
  if (!u) return back(req, res, '/admin/emek-alacagi', 'err', 'Ortak bulunamadı.');

  const row = R.deferredLaborLedger().rows.find((r) => r.user_id === u.id);
  const outstanding = row ? row.outstanding : 0;

  // İki kaynak var:
  //  a) Eski maaş modelinden birikmiş alacak → girilen tutar bakiyeyi aşamaz.
  //  b) Prim usulünde birikmiş bakiye olmaz; 7,5M eşiğindeki geçmiş emek primi
  //     ortaklar oylamasıyla belirlenir, tutarı buraya elle yazılır ve
  //     hangi karara dayandığı nota işlenir.
  let amount;
  if (outstanding > 0) {
    amount = Math.min(num(b.amount) || outstanding, outstanding);
  } else {
    amount = num(b.amount);
    if (amount <= 0)
      return back(req, res, '/admin/emek-alacagi', 'err',
        'Birikmiş bakiye yok. Ortaklar oylamasıyla belirlenen prim tutarını yazın.');
    if (!String(b.note || '').trim())
      return back(req, res, '/admin/emek-alacagi', 'err',
        'Birikmiş bakiye dışı ödemede karar/oylama referansı zorunlu — Not alanını doldurun.');
  }
  if (amount <= 0) return back(req, res, '/admin/emek-alacagi', 'err', 'Geçerli bir tutar girin.');

  if (b.method === 'shares') {
    // Paya çevirme: şirketten nakit çıkmaz, yeni pay ihraç edilir.
    // Toplam pay arttığı için diğer ortakların oranı seyrelir — bu bilinçli bir sonuçtur.
    const unit = R.unitValue();
    const p = R.deferredToSharesPreview(amount, unit);
    if (p.shares <= 0)
      return back(req, res, '/admin/emek-alacagi', 'err', `Tutar bir paydan küçük (birim pay ${R.money(unit)} TL).`);

    const val = R.activeValuation();
    const used = p.shares * unit; // küsurat bakiyede kalır
    db.transaction(() => {
      db.prepare(
        `INSERT INTO share_ledger(user_id, qty, unit_price, kind, valuation_id, occurred_at, note)
         VALUES(?,?,?,'issue',?,?,?)`
      ).run(u.id, p.shares, unit, val ? val.id : null, R.today(), 'Ertelenmiş emek alacağının paya çevrilmesi');
      db.prepare(
        `INSERT INTO deferred_settlements(user_id, amount, method, shares, unit_price, approved_by, note)
         VALUES(?,?,'shares',?,?,?,?)`
      ).run(u.id, used, p.shares, unit, req.user.id, b.note || null);
      // Emek karşılığı sermayeye eklenir; pay sayısı da artar, birim fiyat sabit kalır.
      if (val) {
        db.prepare('UPDATE valuations SET equity = equity + ?, total_shares = total_shares + ? WHERE id = ?')
          .run(used, p.shares, val.id);
      }
    })();

    log(req.user.id, 'deferred_to_shares', `${u.name} · ${R.money(used)} TL → ${R.int(p.shares)} pay`);
    return back(req, res, '/admin/emek-alacagi', 'ok',
      `${u.name} için ${R.money(used)} TL, ${R.int(p.shares)} paya çevrildi. Toplam pay ${R.int(p.sharesAfter)} oldu.`);
  }

  db.prepare(
    `INSERT INTO deferred_settlements(user_id, amount, method, approved_by, note)
     VALUES(?,?,'cash',?,?)`
  ).run(u.id, amount, req.user.id, b.note || null);
  log(req.user.id, 'deferred_paid_cash', `${u.name} · ${R.money(amount)} TL`);
  back(req, res, '/admin/emek-alacagi', 'ok', `${u.name} için ${R.money(amount)} TL nakit ödendi olarak işlendi.`);
});

// ---------------------------------------------------------------- çıkışlar / devirler

router.get('/cikislar', (req, res) => {
  const transfers = db
    .prepare(
      `SELECT t.*, s.name AS seller_name, s.joined_at AS seller_joined, b.name AS buyer_name
         FROM transfers t JOIN users s ON s.id=t.seller_id LEFT JOIN users b ON b.id=t.buyer_id
        ORDER BY t.id DESC`
    )
    .all();
  res.render('admin/cikislar', {
    title: 'Çıkış Talepleri',
    transfers,
    cap: R.annualCapUsage(),
    unit: R.unitValue(),
    today: R.today(),
    currentWindow: R.currentWindow(),
    windows: R.upcomingWindows(R.today(), 3),
    partners: R.partners(),
  });
});

router.post('/cikislar/:id', (req, res) => {
  const t = db.prepare('SELECT * FROM transfers WHERE id=?').get(req.params.id);
  if (!t) return back(req, res, '/admin/cikislar', 'err', 'Talep bulunamadı.');
  const a = req.body.action;

  if (a === 'list') {
    if (R.today() < t.notice_end_at)
      return back(req, res, '/admin/cikislar', 'err', `İhbar süresi ${R.fmtDate(t.notice_end_at)} tarihinde doluyor, öncesinde pazara açılamaz.`);
    db.prepare("UPDATE transfers SET status='listed' WHERE id=?").run(t.id);
    return back(req, res, '/admin/cikislar', 'ok', 'İlan pay pazarına açıldı.');
  }

  if (a === 'match') {
    const buyer = db.prepare("SELECT * FROM users WHERE id=? AND status='active'").get(req.body.buyer_id);
    if (!buyer) return back(req, res, '/admin/cikislar', 'err', 'Alıcı bulunamadı.');
    if (buyer.id === t.seller_id) return back(req, res, '/admin/cikislar', 'err', 'Alıcı ile satıcı aynı olamaz.');
    db.prepare("UPDATE transfers SET buyer_id=?, status='matched' WHERE id=?").run(buyer.id, t.id);
    return back(req, res, '/admin/cikislar', 'ok', 'Alıcı eşleştirildi.');
  }

  if (a === 'board_approve') {
    if (!t.buyer_id) return back(req, res, '/admin/cikislar', 'err', 'Önce alıcı eşleştirin.');
    db.prepare("UPDATE transfers SET status='board_approved', board_note=? WHERE id=?").run(req.body.board_note || null, t.id);
    log(req.user.id, 'transfer_board_approved', `#${t.id}`);
    return back(req, res, '/admin/cikislar', 'ok', 'Yönetim kurulu onayı verildi (bağlam hükmü).');
  }

  if (a === 'reject') {
    db.prepare("UPDATE transfers SET status='rejected', board_note=? WHERE id=?").run(req.body.board_note || null, t.id);
    return back(req, res, '/admin/cikislar', 'ok', 'Devir reddedildi.');
  }

  if (a === 'complete') {
    // Devir ancak tüm kurallar sağlanınca tamamlanır.
    if (t.status !== 'board_approved') return back(req, res, '/admin/cikislar', 'err', 'Önce yönetim kurulu onayı gerekli.');
    const seller = db.prepare('SELECT * FROM users WHERE id=?').get(t.seller_id);
    const lock = R.lockStatus(seller);
    if (lock.locked)
      return back(req, res, '/admin/cikislar', 'err', `Bağlılık süresi dolmadı (${R.fmtDate(lock.unlockAt)}).`);
    if (R.today() < t.notice_end_at)
      return back(req, res, '/admin/cikislar', 'err', `İhbar süresi ${R.fmtDate(t.notice_end_at)} tarihinde doluyor.`);
    if (!R.currentWindow())
      return back(req, res, '/admin/cikislar', 'err', 'Bugün devir penceresi kapalı. Devir ancak pencere tarihlerinde tamamlanabilir.');
    if (R.userShares(t.seller_id) < t.shares)
      return back(req, res, '/admin/cikislar', 'err', 'Satıcının payı yetersiz.');
    const cap = R.annualCapUsage();
    if (t.shares > cap.capShares - cap.usedShares)
      return back(req, res, '/admin/cikislar', 'err', `Yıllık %${cap.capPct} tavanı aşılıyor. Kalan: ${R.int(cap.capShares - cap.usedShares)} pay.`);

    const price = num(req.body.unit_price) || t.unit_price || R.unitValue();
    // Erken aşamada iskonto: alıcı tam fiyatı öder, satıcı iskontolu tutarı alır,
    // aradaki fark şirkette kalır (özsermayeye eklenir, kalan ortaklara yazılır).
    const pr = R.transferPricing(t.shares, price);

    db.transaction(() => {
      const note = pr.companyKeeps > 0
        ? `Devir #${t.id} · %${pr.discountPct} erken çıkış iskontosu`
        : `Devir #${t.id}`;
      db.prepare(
        `INSERT INTO share_ledger(user_id, qty, unit_price, kind, counterparty_id, transfer_id, occurred_at, note)
         VALUES(?,?,?,'transfer_out',?,?,?,?)`
      ).run(t.seller_id, -t.shares, price, t.buyer_id, t.id, R.today(), note);
      db.prepare(
        `INSERT INTO share_ledger(user_id, qty, unit_price, kind, counterparty_id, transfer_id, occurred_at, note)
         VALUES(?,?,?,'transfer_in',?,?,?,?)`
      ).run(t.buyer_id, t.shares, price, t.seller_id, t.id, R.today(), note);
      db.prepare(
        `UPDATE transfers SET status='completed', unit_price=?, discount_pct=?,
                seller_amount=?, company_amount=?, completed_at=? WHERE id=?`
      ).run(price, pr.discountPct, pr.sellerGets, pr.companyKeeps, R.today(), t.id);
      db.prepare('UPDATE users SET joined_at = COALESCE(joined_at, ?) WHERE id=?').run(R.today(), t.buyer_id);

      // Şirkette kalan kısım özsermayeyi yükseltir — pay sayısı değişmez,
      // dolayısıyla bir sonraki değerlemede birim pay değeri artar.
      const val = R.activeValuation();
      if (val && pr.companyKeeps > 0) {
        db.prepare('UPDATE valuations SET equity = equity + ? WHERE id = ?').run(pr.companyKeeps, val.id);
      }
    })();

    log(req.user.id, 'transfer_completed',
      `#${t.id} ${t.shares} pay · satıcı ${R.money(pr.sellerGets)} · şirket ${R.money(pr.companyKeeps)}`);
    return back(req, res, '/admin/cikislar', 'ok',
      pr.companyKeeps > 0
        ? `Devir tamamlandı. Alıcı ${R.money(pr.buyerPays)} TL ödedi, satıcıya ${R.money(pr.sellerGets)} TL, şirkete ${R.money(pr.companyKeeps)} TL.`
        : 'Devir tamamlandı, pay defteri güncellendi.');
  }

  back(req, res, '/admin/cikislar', 'err', 'Bilinmeyen işlem.');
});

// ---------------------------------------------------------------- duyurular

router.get('/duyurular', (req, res) => {
  res.render('admin/duyurular', {
    title: 'Duyurular',
    items: db.prepare('SELECT * FROM announcements ORDER BY id DESC').all(),
  });
});

router.post('/duyurular', (req, res) => {
  if (req.body.action === 'delete') {
    db.prepare('DELETE FROM announcements WHERE id=?').run(req.body.id);
    return back(req, res, '/admin/duyurular', 'ok', 'Silindi.');
  }
  const title = String(req.body.title || '').trim();
  const body = String(req.body.body || '').trim();
  if (!title || !body) return back(req, res, '/admin/duyurular', 'err', 'Başlık ve metin zorunlu.');
  db.prepare('INSERT INTO announcements(title, body) VALUES(?,?)').run(title, body);
  back(req, res, '/admin/duyurular', 'ok', 'Duyuru yayınlandı.');
});

// ---------------------------------------------------------------- ayarlar

router.get('/ayarlar', (req, res) => {
  res.render('admin/ayarlar', { title: 'Ayarlar', s: allSettings(), keys: Object.keys(DEFAULT_SETTINGS) });
});

router.post('/ayarlar', (req, res) => {
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (Object.prototype.hasOwnProperty.call(req.body, key)) setSetting(key, String(req.body[key]).trim());
  }
  log(req.user.id, 'settings_updated', null);
  back(req, res, '/admin/ayarlar', 'ok', 'Ayarlar kaydedildi.');
});

module.exports = router;
