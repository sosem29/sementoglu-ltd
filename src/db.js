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
  max_partners: '100',             // ortak sayısı tavanı — kapalı çevre sınırı
  window_months: '1,4,7,10',       // giriş/çıkış pencerelerinin açıldığı aylar
  window_day_start: '1',
  window_day_end: '15',

  legal_reserve_pct: '5',          // kanuni yedek akçe (TTK 519/1)
  legal_reserve_cap_pct: '20',     // sermayenin %20'sine kadar
  reserve_fund_pct: '35',          // yatırım / yenileme fonu (%30-40 aralığı)
  founder_usufruct_pct: '10',      // kurucu intifa senedi (TTK 348 tavanı = 1/10)
  distribution_period: 'Çeyreklik',

  // --- Aşama eşikleri. Hepsi "toplanan sermaye" üzerinden ölçülür:
  //     ortaklardan gelen onaylı dekontların toplamı (esas sermaye değil).
  gate_emergency_fund: '2500000',  // bu tutara kadar acil durum fonu ayrılır
  emergency_fund_pct: '50',        // dağıtılabilir kârın yarısı fonda tutulur
  gate_market_salary: '2500000',   // bu tutara kadar çalışan ortak asgari ücretle
  gate_founder: '5000000',         // bu tutara kadar kurucu payı DOĞMAZ (feragat)
  gate_closed_circle: '5000000',   // kapalı çevre bu tutarda ya da tavan ortakta biter
  gate_deferred_labor: '7500000',  // birikmiş ertelenmiş emek alacağı bu tutarda ödenir

  exit_discount_pct: '15',         // erken çıkışta satıcıdan kesilen, şirkette kalan pay
  gate_exit_discount: '2500000',   // bu tutarın altında çıkışlarda iskonto uygulanır

  // Erken aşamada çalışan ortağa fiilen ödenen aylık tutar. Asgari ücretin
  // İŞVERENE TOPLAM MALİYETİ (brüt + SGK işveren payı) yazılmalı; güncel
  // rakamı mali müşavirden alıp buradan güncelleyin. Aşağıdaki değer örnektir.
  min_wage_monthly: '30000',

  board_size: '3',
  // YK üyesinin tek imzayla karar limiti: toplanan sermayenin yüzdesi.
  // Tavan yoktur — sermaye büyüdükçe limit de birlikte büyür.
  board_solo_pct: '20',
  target_utilization_pct: '60',    // yeni makine için gereken doluluk eşiği
};

/** Şemaya sonradan eklenen sütunlar — mevcut veritabanını bozmadan tamamla. */
function ensureColumn(table, column, definition) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}
ensureColumn('users', 'monthly_salary_paid', 'REAL NOT NULL DEFAULT 0');
ensureColumn('distributions', 'emergency_fund', 'REAL NOT NULL DEFAULT 0');
ensureColumn('distributions', 'deferred_labor', 'REAL NOT NULL DEFAULT 0');
ensureColumn('transfers', 'discount_pct', 'REAL NOT NULL DEFAULT 0');
ensureColumn('transfers', 'seller_amount', 'REAL');
ensureColumn('transfers', 'company_amount', 'REAL');

// Ertelenmiş emek alacağının kapatılması: nakit ödeme ya da paya çevirme.
db.exec(`CREATE TABLE IF NOT EXISTS deferred_settlements (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id),
  amount      REAL NOT NULL,
  method      TEXT NOT NULL,              -- cash | shares
  shares      INTEGER NOT NULL DEFAULT 0,
  unit_price  REAL,
  approved_by INTEGER REFERENCES users(id),
  settled_at  TEXT NOT NULL DEFAULT (datetime('now')),
  note        TEXT
)`);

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

module.exports = {
  db, DATA_DIR, UPLOAD_DIR,
  getSetting, getNumber, setSetting, allSettings, seedDefaultSettings,
  log, DEFAULT_SETTINGS,
};
