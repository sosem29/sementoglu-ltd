'use strict';

const express = require('express');
const { db, allSettings, log } = require('../db');
const R = require('../rules');
const { hashPassword, verifyPassword, makeRefCode, requireLogin } = require('../auth');

const router = express.Router();

router.get('/', (req, res) => {
  if (req.user) return res.redirect(req.user.role === 'admin' ? '/admin' : '/panel');
  const m = R.machineStats();
  res.render('landing', {
    title: 'Ortaklık Takip Platformu',
    stats: {
      machines: m.total,
      active: m.active,
      running: m.withRunningJob,
      utilization: m.avgUtilization,
      partners: R.partnerCount(),
      unit: R.unitValue(),
    },
    entry: R.checkEntryEligibility(),
  });
});

router.get('/kurallar', (req, res) => {
  res.render('kurallar', {
    title: 'Ortaklık Kuralları',
    s: allSettings(),
    windows: R.upcomingWindows(R.today(), 4),
  });
});

// ---------------------------------------------------------------- kayıt

router.get('/kayit', (req, res) => {
  if (req.user) return res.redirect('/panel');
  res.render('kayit', { title: 'Üye Ol', entry: R.checkEntryEligibility(), form: {}, error: null });
});

router.post('/kayit', (req, res) => {
  const { name, email, phone, password, password2 } = req.body;
  const form = { name, email, phone };
  const fail = (error) =>
    res.status(400).render('kayit', { title: 'Üye Ol', entry: R.checkEntryEligibility(), form, error });

  if (!name || !email || !password) return fail('Ad soyad, e-posta ve parola zorunlu.');
  if (String(password).length < 8) return fail('Parola en az 8 karakter olmalı.');
  if (password !== password2) return fail('Parolalar eşleşmiyor.');
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(String(email).toLowerCase().trim()))
    return fail('Bu e-posta ile zaten bir kayıt var.');

  const entry = R.checkEntryEligibility();
  if (!entry.ok) return fail(entry.detail);

  const info = db
    .prepare(
      `INSERT INTO users(name, email, phone, password_hash, role, status, ref_code)
       VALUES(?,?,?,?,'member','pending',?)`
    )
    .run(
      String(name).trim(),
      String(email).toLowerCase().trim(),
      phone ? String(phone).trim() : null,
      hashPassword(password),
      makeRefCode()
    );

  log(info.lastInsertRowid, 'register', `${name} <${email}> başvurdu`);
  req.session.userId = info.lastInsertRowid;
  req.session.flash = {
    type: 'ok',
    text: 'Başvurunuz alındı. Yönetim kurulu onayından sonra yatırım yapabilirsiniz.',
  };
  res.redirect('/onay-bekleniyor');
});

// ---------------------------------------------------------------- giriş / çıkış

router.get('/giris', (req, res) => {
  if (req.user) return res.redirect('/panel');
  res.render('giris', { title: 'Giriş Yap', error: null, email: '' });
});

router.post('/giris', (req, res) => {
  const email = String(req.body.email || '').toLowerCase().trim();
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (!user || !verifyPassword(req.body.password || '', user.password_hash)) {
    return res.status(401).render('giris', { title: 'Giriş Yap', error: 'E-posta veya parola hatalı.', email });
  }
  if (user.status === 'rejected' || user.status === 'suspended') {
    return res.status(403).render('giris', {
      title: 'Giriş Yap',
      error: 'Bu hesap aktif değil. Yönetimle görüşün.',
      email,
    });
  }
  req.session.userId = user.id;
  log(user.id, 'login', null);
  res.redirect(user.role === 'admin' ? '/admin' : '/panel');
});

router.post('/cikis', (req, res) => {
  req.session.destroy(() => res.redirect('/'));
});

router.get('/onay-bekleniyor', requireLogin, (req, res) => {
  if (req.user.status === 'active') return res.redirect('/panel');
  res.render('onay-bekleniyor', { title: 'Onay Bekleniyor' });
});

module.exports = router;
