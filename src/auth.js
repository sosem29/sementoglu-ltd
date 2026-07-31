'use strict';

const crypto = require('node:crypto');
const { db } = require('./db');

/** Parola hash — Node'un yerleşik scrypt'i, ek bağımlılık yok. */
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

function verifyPassword(password, stored) {
  if (!stored) return false;
  const [algo, salt, hash] = String(stored).split('$');
  if (algo !== 'scrypt' || !salt || !hash) return false;
  const candidate = crypto.scryptSync(String(password), salt, 64);
  const expected = Buffer.from(hash, 'hex');
  if (candidate.length !== expected.length) return false;
  return crypto.timingSafeEqual(candidate, expected);
}

/** Havale açıklamasına yazılacak, kullanıcıya özel referans kodu. */
function makeRefCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code;
  do {
    code = 'ORT-';
    for (let i = 0; i < 6; i++) code += alphabet[crypto.randomInt(alphabet.length)];
  } while (db.prepare('SELECT 1 FROM users WHERE ref_code = ?').get(code));
  return code;
}

function currentUser(req) {
  if (!req.session || !req.session.userId) return null;
  return db.prepare('SELECT * FROM users WHERE id = ?').get(req.session.userId) || null;
}

function requireLogin(req, res, next) {
  const user = currentUser(req);
  if (!user) {
    req.session.flash = { type: 'warn', text: 'Devam etmek için giriş yapın.' };
    return res.redirect('/giris');
  }
  if (user.status === 'suspended' || user.status === 'rejected') {
    req.session.destroy(() => {});
    return res.redirect('/giris');
  }
  req.user = user;
  next();
}

function requireAdmin(req, res, next) {
  requireLogin(req, res, () => {
    if (req.user.role !== 'admin') return res.status(403).render('403', { title: 'Yetkisiz' });
    next();
  });
}

/** Üyelik henüz admin tarafından onaylanmadıysa sadece bekleme ekranı. */
function requireActive(req, res, next) {
  requireLogin(req, res, () => {
    if (req.user.status !== 'active') return res.redirect('/onay-bekleniyor');
    next();
  });
}

module.exports = { hashPassword, verifyPassword, makeRefCode, currentUser, requireLogin, requireAdmin, requireActive };
