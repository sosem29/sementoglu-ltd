'use strict';

const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const express = require('express');
const multer = require('multer');

const { db, UPLOAD_DIR, allSettings, getNumber, log } = require('../db');
const R = require('../rules');
const { requireActive, requireLogin } = require('../auth');

const router = express.Router();

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) => {
    const ext = (path.extname(file.originalname) || '').toLowerCase().slice(0, 8);
    cb(null, `dekont-${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`);
  },
});
const ALLOWED = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf']);
const upload = multer({
  storage,
  limits: { fileSize: 8 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) =>
    ALLOWED.has(file.mimetype) ? cb(null, true) : cb(new Error('Sadece JPG, PNG, WEBP veya PDF yükleyebilirsiniz.')),
});

// ---------------------------------------------------------------- panel özeti

router.get('/', requireActive, (req, res) => {
  const shares = R.userShares(req.user.id);
  const unit = R.unitValue();
  const total = R.totalShares();
  const invested = R.userInvested(req.user.id);
  const m = R.machineStats();
  const lock = R.lockStatus(req.user);

  const dividends = db
    .prepare(
      `SELECT d.period_label, d.status, dl.kind, dl.amount
         FROM distribution_lines dl JOIN distributions d ON d.id = dl.distribution_id
        WHERE dl.user_id = ? AND d.status IN ('approved','paid')
        ORDER BY d.id DESC LIMIT 6`
    )
    .all(req.user.id);
  const dividendTotal = db
    .prepare(
      `SELECT COALESCE(SUM(dl.amount),0) AS n
         FROM distribution_lines dl JOIN distributions d ON d.id = dl.distribution_id
        WHERE dl.user_id = ? AND d.status IN ('approved','paid')`
    )
    .get(req.user.id).n;

  res.render('panel/index', {
    title: 'Panel',
    shares,
    unit,
    total,
    invested,
    stake: total > 0 ? (shares / total) * 100 : 0,
    value: shares * unit,
    lock,
    machines: m,
    dividends,
    dividendTotal: Number(dividendTotal) || 0,
    pendingDeposits: db
      .prepare("SELECT COUNT(*) AS n FROM deposits WHERE user_id = ? AND status='pending'")
      .get(req.user.id).n,
    valuation: R.activeValuation(),
    windows: R.upcomingWindows(R.today(), 2),
    announcements: db.prepare('SELECT * FROM announcements ORDER BY id DESC LIMIT 3').all(),
    myTransfers: db
      .prepare("SELECT * FROM transfers WHERE seller_id = ? AND status NOT IN ('cancelled','rejected') ORDER BY id DESC")
      .all(req.user.id),
  });
});

// ---------------------------------------------------------------- para gönderme + dekont

router.get('/yatirim', requireActive, (req, res) => {
  const s = allSettings();
  res.render('panel/yatirim', {
    title: 'Para Gönder',
    s,
    unit: R.unitValue(),
    min: getNumber('min_investment'),
    valuation: R.activeValuation(),
    entry: R.checkEntryEligibility(),
    window: R.currentWindow(),
    windows: R.upcomingWindows(R.today(), 3),
    deposits: db.prepare('SELECT * FROM deposits WHERE user_id = ? ORDER BY id DESC').all(req.user.id),
    error: null,
  });
});

router.post('/yatirim', requireActive, (req, res, next) => {
  upload.single('receipt')(req, res, (err) => {
    if (err) {
      req.session.flash = { type: 'err', text: err.message };
      return res.redirect('/panel/yatirim');
    }
    const amount = Number(String(req.body.amount || '').replace(/\./g, '').replace(',', '.'));
    const min = getNumber('min_investment');

    const bail = (text) => {
      if (req.file) fs.unlink(req.file.path, () => {});
      req.session.flash = { type: 'err', text };
      return res.redirect('/panel/yatirim');
    };

    if (!Number.isFinite(amount) || amount <= 0) return bail('Geçerli bir tutar girin.');
    if (amount < min) return bail(`Asgari yatırım tutarı ${R.money(min)} TL.`);
    if (!req.file) return bail('Dekont dosyası zorunlu.');

    // Kapalı çevre hedefe ulaştıysa yeni sermaye alınmaz (Madde 6).
    const entry = R.checkEntryEligibility();
    if (!entry.ok) return bail(entry.detail);

    const info = db
      .prepare(
        `INSERT INTO deposits(user_id, amount, sender_name, sent_at, receipt_path, receipt_mime, status)
         VALUES(?,?,?,?,?,?, 'pending')`
      )
      .run(
        req.user.id,
        amount,
        req.body.sender_name ? String(req.body.sender_name).trim() : req.user.name,
        req.body.sent_at || R.today(),
        path.basename(req.file.path),
        req.file.mimetype
      );

    log(req.user.id, 'deposit_created', `#${info.lastInsertRowid} ${R.money(amount)} TL`);
    req.session.flash = {
      type: 'ok',
      text: 'Dekontunuz alındı. Yönetim onayladığında paylarınız pay defterine işlenecek.',
    };
    res.redirect('/panel/yatirimlarim');
  });
});

router.get('/yatirimlarim', requireActive, (req, res) => {
  res.render('panel/yatirimlarim', {
    title: 'Yatırımlarım',
    deposits: db.prepare('SELECT * FROM deposits WHERE user_id = ? ORDER BY id DESC').all(req.user.id),
    invested: R.userInvested(req.user.id),
  });
});

/** Dekont dosyası — sadece sahibi veya admin görebilir. */
router.get('/dekont/:id', requireLogin, (req, res) => {
  const dep = db.prepare('SELECT * FROM deposits WHERE id = ?').get(req.params.id);
  if (!dep || !dep.receipt_path) return res.status(404).render('404', { title: 'Bulunamadı' });
  if (dep.user_id !== req.user.id && req.user.role !== 'admin')
    return res.status(403).render('403', { title: 'Yetkisiz' });
  const file = path.join(UPLOAD_DIR, path.basename(dep.receipt_path));
  if (!fs.existsSync(file)) return res.status(404).render('404', { title: 'Dosya bulunamadı' });
  res.type(dep.receipt_mime || 'application/octet-stream').sendFile(file);
});

// ---------------------------------------------------------------- makineler & işler

router.get('/makineler', requireActive, (req, res) => {
  res.render('panel/makineler', { title: 'Makineler', m: R.machineStats() });
});

router.get('/isler', requireActive, (req, res) => {
  const jobs = db
    .prepare(
      `SELECT j.*, m.name AS machine_name, m.type AS machine_type
         FROM jobs j LEFT JOIN machines m ON m.id = j.machine_id
        ORDER BY CASE j.status WHEN 'running' THEN 0 WHEN 'queued' THEN 1 WHEN 'done' THEN 2 ELSE 3 END, j.id DESC`
    )
    .all();
  res.render('panel/isler', { title: 'İş Emirleri', jobs, m: R.machineStats() });
});

// ---------------------------------------------------------------- pay defteri & kâr payları

router.get('/pay-defteri', requireActive, (req, res) => {
  res.render('panel/pay_defteri', {
    title: 'Pay Defteri',
    partners: R.partners(),
    total: R.totalShares(),
    unit: R.unitValue(),
    valuation: R.activeValuation(),
    valuations: db.prepare('SELECT * FROM valuations ORDER BY effective_from DESC').all(),
    myLedger: db
      .prepare(
        `SELECT l.*, u.name AS counterparty
           FROM share_ledger l LEFT JOIN users u ON u.id = l.counterparty_id
          WHERE l.user_id = ? ORDER BY l.id DESC`
      )
      .all(req.user.id),
    cap: R.annualCapUsage(),
  });
});

router.get('/kar-paylari', requireActive, (req, res) => {
  const dists = db.prepare("SELECT * FROM distributions WHERE status IN ('approved','paid') ORDER BY id DESC").all();
  const mine = db
    .prepare(
      `SELECT dl.*, d.period_label, d.status
         FROM distribution_lines dl JOIN distributions d ON d.id = dl.distribution_id
        WHERE dl.user_id = ? AND d.status IN ('approved','paid')
        ORDER BY d.id DESC`
    )
    .all(req.user.id);
  res.render('panel/kar_paylari', { title: 'Kâr Payları', dists, mine });
});

// ---------------------------------------------------------------- çıkış / pay devri

router.get('/cikis', requireActive, (req, res) => {
  const held = R.userShares(req.user.id);
  const check = R.checkExitEligibility(req.user, held);
  res.render('panel/cikis', {
    title: 'Çıkış / Pay Devri',
    held,
    unit: R.unitValue(),
    check,
    cap: R.annualCapUsage(),
    windows: R.upcomingWindows(R.today(), 4),
    myTransfers: db.prepare('SELECT * FROM transfers WHERE seller_id = ? ORDER BY id DESC').all(req.user.id),
  });
});

router.post('/cikis', requireActive, (req, res) => {
  const shares = parseInt(String(req.body.shares || '').replace(/\D/g, ''), 10) || 0;
  const check = R.checkExitEligibility(req.user, shares);
  if (!check.ok) {
    const first = check.checks.find((c) => !c.info && !c.ok);
    req.session.flash = { type: 'err', text: `Talep açılamadı — ${first ? first.label + ': ' + first.detail : 'kural ihlali'}` };
    return res.redirect('/panel/cikis');
  }
  const open = db
    .prepare("SELECT COUNT(*) AS n FROM transfers WHERE seller_id = ? AND status IN ('notice','listed','matched','board_approved')")
    .get(req.user.id).n;
  if (open > 0) {
    req.session.flash = { type: 'err', text: 'Zaten devam eden bir çıkış talebiniz var.' };
    return res.redirect('/panel/cikis');
  }

  const info = db
    .prepare(
      `INSERT INTO transfers(seller_id, shares, unit_price, status, notice_end_at, reason)
       VALUES(?,?,?,'notice',?,?)`
    )
    .run(req.user.id, shares, R.unitValue(), check.noticeEnd, req.body.reason ? String(req.body.reason).trim() : null);

  log(req.user.id, 'exit_requested', `#${info.lastInsertRowid} ${shares} pay`);
  req.session.flash = {
    type: 'ok',
    text: `Çıkış talebiniz kaydedildi. İhbar süresi ${R.fmtDate(check.noticeEnd)} tarihinde dolacak, devir ${check.window ? check.window.label : 'ilk pencerede'} yapılabilir.`,
  };
  res.redirect('/panel/cikis');
});

router.post('/cikis/:id/iptal', requireActive, (req, res) => {
  const t = db.prepare('SELECT * FROM transfers WHERE id = ?').get(req.params.id);
  if (!t || t.seller_id !== req.user.id) return res.status(403).render('403', { title: 'Yetkisiz' });
  if (t.status === 'completed') {
    req.session.flash = { type: 'err', text: 'Tamamlanmış devir iptal edilemez.' };
  } else {
    db.prepare("UPDATE transfers SET status='cancelled' WHERE id = ?").run(t.id);
    log(req.user.id, 'exit_cancelled', `#${t.id}`);
    req.session.flash = { type: 'ok', text: 'Talep iptal edildi.' };
  }
  res.redirect('/panel/cikis');
});

// ---------------------------------------------------------------- ikincil pazar

router.get('/pazar', requireActive, (req, res) => {
  const listings = db
    .prepare(
      `SELECT t.*, s.name AS seller_name, b.name AS buyer_name
         FROM transfers t
         JOIN users s ON s.id = t.seller_id
    LEFT JOIN users b ON b.id = t.buyer_id
        WHERE t.status IN ('notice','listed','matched','board_approved')
        ORDER BY t.id DESC`
    )
    .all();
  res.render('panel/pazar', {
    title: 'Pay Pazarı',
    listings,
    unit: R.unitValue(),
    cap: R.annualCapUsage(),
    windows: R.upcomingWindows(R.today(), 2),
  });
});

router.post('/pazar/:id/talep', requireActive, (req, res) => {
  const t = db.prepare('SELECT * FROM transfers WHERE id = ?').get(req.params.id);
  if (!t) return res.status(404).render('404', { title: 'Bulunamadı' });
  if (t.seller_id === req.user.id) {
    req.session.flash = { type: 'err', text: 'Kendi payınızı devralamazsınız.' };
  } else if (t.status !== 'listed') {
    req.session.flash = { type: 'err', text: 'Bu ilan şu anda alıcıya açık değil.' };
  } else {
    db.prepare("UPDATE transfers SET buyer_id = ?, status='matched' WHERE id = ?").run(req.user.id, t.id);
    log(req.user.id, 'transfer_matched', `#${t.id}`);
    req.session.flash = {
      type: 'ok',
      text: 'Talebiniz iletildi. Bağlam hükmü gereği devri yönetim kurulu onaylayacak.',
    };
  }
  res.redirect('/panel/pazar');
});

// ---------------------------------------------------------------- oylama

router.get('/oylama', requireActive, (req, res) => {
  const votes = db.prepare("SELECT * FROM votes WHERE status IN ('open','closed') ORDER BY id DESC").all();
  const myBallots = Object.fromEntries(
    db.prepare('SELECT vote_id, choice FROM vote_ballots WHERE user_id = ?').all(req.user.id)
      .map((b) => [b.vote_id, b.choice])
  );
  res.render('panel/oylama', {
    title: 'Oylamalar',
    results: votes.map((v) => R.voteResult(v.id)),
    myBallots,
    myShares: R.userShares(req.user.id),
    total: R.totalShares(),
  });
});

router.post('/oylama/:id', requireActive, (req, res) => {
  const vote = db.prepare('SELECT * FROM votes WHERE id = ?').get(req.params.id);
  if (!vote) return res.status(404).render('404', { title: 'Bulunamadı' });
  if (vote.status !== 'open') {
    req.session.flash = { type: 'err', text: 'Bu oylama açık değil.' };
    return res.redirect('/panel/oylama');
  }
  if (vote.closes_at && R.today() > vote.closes_at) {
    req.session.flash = { type: 'err', text: 'Oylama süresi doldu.' };
    return res.redirect('/panel/oylama');
  }
  const shares = R.userShares(req.user.id);
  if (shares <= 0) {
    req.session.flash = { type: 'err', text: 'Oy kullanmak için pay sahibi olmalısınız.' };
    return res.redirect('/panel/oylama');
  }
  const choice = ['yes', 'no', 'abstain'].includes(req.body.choice) ? req.body.choice : null;
  if (!choice) {
    req.session.flash = { type: 'err', text: 'Geçerli bir seçenek işaretleyin.' };
    return res.redirect('/panel/oylama');
  }

  // Oy ağırlığı, oyun kullanıldığı andaki pay adedidir.
  db.prepare(
    `INSERT INTO vote_ballots(vote_id, user_id, choice, shares) VALUES(?,?,?,?)
     ON CONFLICT(vote_id, user_id) DO UPDATE SET choice = excluded.choice,
        shares = excluded.shares, cast_at = datetime('now')`
  ).run(vote.id, req.user.id, choice, shares);

  req.session.flash = { type: 'ok', text: `Oyunuz kaydedildi (${R.int(shares)} pay ağırlığında).` };
  res.redirect('/panel/oylama');
});

// ---------------------------------------------------------------- belge arşivi

router.get('/belgeler', requireActive, (req, res) => {
  res.render('panel/belgeler', {
    title: 'Belge Arşivi',
    docs: db.prepare('SELECT * FROM documents ORDER BY category, id DESC').all(),
  });
});

router.get('/belge/:id', requireActive, (req, res) => {
  const d = db.prepare('SELECT * FROM documents WHERE id = ?').get(req.params.id);
  if (!d) return res.status(404).render('404', { title: 'Bulunamadı' });
  const file = path.join(UPLOAD_DIR, path.basename(d.file_path));
  if (!fs.existsSync(file)) return res.status(404).render('404', { title: 'Dosya bulunamadı' });
  res.type(d.file_mime || 'application/octet-stream').sendFile(file);
});

router.get('/duyurular', requireActive, (req, res) => {
  res.render('panel/duyurular', {
    title: 'Duyurular',
    items: db.prepare('SELECT * FROM announcements ORDER BY id DESC').all(),
  });
});

module.exports = router;
