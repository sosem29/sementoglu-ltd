'use strict';

const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(DATA_DIR, 'uploads');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const db = new Database(path.join(DATA_DIR, 'app.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));

/**
 * Varsayılan ayarlar. Hepsi admin panelinden değiştirilebilir; buradaki
 * değerler ortaklar sözleşmesi taslağındaki kurallarla birebir aynıdır.
 */
const DEFAULT_SETTINGS = {
  company_name: 'Örnek Üretim A.Ş. (demo)',
  company_type: 'Anonim Şirket',
  bank_name: 'Demo Bankası',
  account_holder: 'Örnek Üretim A.Ş.',
  iban: 'TR00 0000 0000 0000 0000 0000 00',
  currency: 'TL',

  nominal_share_value: '1',        // 1 TL nominal → 500.000 TL = 500.000 pay
  initial_capital: '500000',
  min_investment: '10000',

  lock_months: '24',               // bağlılık süresi
  notice_months: '3',              // çıkış ihbar süresi
  annual_transfer_cap_pct: '20',   // yıllık el değiştirme tavanı (özsermayenin %'si)
  max_partners: '50',              // ortak sayısı tavanı
  window_months: '1,4,7,10',       // giriş/çıkış pencerelerinin açıldığı aylar
  window_day_start: '1',
  window_day_end: '15',

  legal_reserve_pct: '5',          // kanuni yedek akçe (TTK 519/1)
  legal_reserve_cap_pct: '20',     // sermayenin %20'sine kadar
  reserve_fund_pct: '35',          // yatırım / yenileme fonu (%30-40 aralığı)
  founder_usufruct_pct: '10',      // kurucu intifa senedi (TTK 348 tavanı = 1/10)
  distribution_period: 'Çeyreklik',

  board_size: '3',
  board_solo_limit: '100000',      // YK üyesinin tek başına karar alabileceği tutar
  target_utilization_pct: '60',    // 2. makine için gereken doluluk eşiği
};

function getSetting(key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : DEFAULT_SETTINGS[key];
}

function getNumber(key) {
  const v = getSetting(key);
  const n = Number(String(v ?? '').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
}

function setSetting(key, value) {
  db.prepare(
    'INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, String(value));
}

function allSettings() {
  const out = { ...DEFAULT_SETTINGS };
  for (const r of db.prepare('SELECT key, value FROM settings').all()) out[r.key] = r.value;
  return out;
}

function seedDefaultSettings() {
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    const exists = db.prepare('SELECT 1 FROM settings WHERE key = ?').get(k);
    if (!exists) setSetting(k, v);
  }
}
seedDefaultSettings();

function log(userId, action, detail) {
  db.prepare('INSERT INTO audit_log(user_id, action, detail) VALUES(?,?,?)').run(
    userId ?? null,
    action,
    detail ?? null
  );
}

module.exports = { db, DATA_DIR, UPLOAD_DIR, getSetting, getNumber, setSetting, allSettings, log, DEFAULT_SETTINGS };
