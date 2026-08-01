'use strict';

const path = require('node:path');
const express = require('express');
const session = require('express-session');
const SQLiteStore = require('./src/session-store')(session);

const { allSettings } = require('./src/db');
const R = require('./src/rules');
const { currentUser } = require('./src/auth');

const app = express();
const PORT = process.env.PORT || 3000;

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.use(
  session({
    store: new SQLiteStore(),
    secret: process.env.SESSION_SECRET || 'demo-gizli-anahtar-degistirin',
    resave: false,
    saveUninitialized: false,
    cookie: { maxAge: 1000 * 60 * 60 * 24 * 7, httpOnly: true, sameSite: 'lax' },
  })
);

// Tüm şablonlarda hazır duran değişkenler
app.use((req, res, next) => {
  const user = currentUser(req);
  req.user = user;
  res.locals.user = user;
  res.locals.settings = allSettings();
  res.locals.path = req.path;
  res.locals.money = R.money;
  res.locals.int = R.int;
  res.locals.fmtDate = R.fmtDate;
  res.locals.label = R.label;
  res.locals.phase = R.phase();
  res.locals.boardSolo = R.boardSoloLimit();
  res.locals.title = 'Ortaklık Takip';
  res.locals.flash = req.session ? req.session.flash : null;
  if (req.session) req.session.flash = null;
  next();
});

app.use('/', require('./src/routes/public'));
app.use('/panel', require('./src/routes/member'));
app.use('/admin', require('./src/routes/admin'));

app.use((req, res) => res.status(404).render('404', { title: 'Sayfa bulunamadı' }));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).render('error', { title: 'Hata', message: err.message || 'Beklenmeyen bir hata oluştu.' });
});

if (require.main === module) {
  // Veritabanı tek dosya — açılışta ve günde bir yedek al.
  if (process.env.BACKUP !== 'off') require('./src/backup').schedule(24);
  app.listen(PORT, () => {
    console.log(`\n  Ortaklık Takip Platformu → http://localhost:${PORT}\n`);
  });
}

module.exports = app;
