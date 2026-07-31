-- Ortaklık Takip Platformu - şema
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  name               TEXT NOT NULL,
  email              TEXT NOT NULL UNIQUE,
  phone              TEXT,
  password_hash      TEXT NOT NULL,
  role               TEXT NOT NULL DEFAULT 'member',   -- member | admin
  status             TEXT NOT NULL DEFAULT 'pending',  -- pending | active | rejected | suspended
  is_working_partner INTEGER NOT NULL DEFAULT 0,       -- tezgâh başında çalışan ortak mı
  monthly_salary     REAL NOT NULL DEFAULT 0,          -- piyasa karşılığı aylık ücret
  monthly_salary_paid REAL NOT NULL DEFAULT 0,         -- erken aşamada fiilen ödenen (asgari ücret)
  is_founder         INTEGER NOT NULL DEFAULT 0,       -- kurucu intifa senedi sahibi
  ref_code           TEXT UNIQUE,                      -- havale açıklamasına yazılacak kod
  joined_at          TEXT,                             -- ilk onaylı yatırım tarihi (bağlılık sayacı buradan başlar)
  created_at         TEXT NOT NULL DEFAULT (datetime('now')),
  note               TEXT
);

-- Değerleme dönemleri: birim pay değeri burada belirlenir
CREATE TABLE IF NOT EXISTS valuations (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  period_label         TEXT NOT NULL,
  equity               REAL NOT NULL DEFAULT 0,  -- özsermaye (defter)
  equipment_fair_value REAL NOT NULL DEFAULT 0,  -- ekipmanın eksper rayiç değeri
  equipment_book_value REAL NOT NULL DEFAULT 0,  -- ekipmanın defter değeri
  total_shares         INTEGER NOT NULL DEFAULT 0,
  unit_value           REAL NOT NULL DEFAULT 1,
  appraiser            TEXT,
  effective_from       TEXT NOT NULL,
  is_active            INTEGER NOT NULL DEFAULT 0,
  note                 TEXT,
  created_at           TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Pay defteri (TTK 499). Her hareket bir satır; bakiye = SUM(qty)
CREATE TABLE IF NOT EXISTS share_ledger (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id         INTEGER NOT NULL REFERENCES users(id),
  qty             INTEGER NOT NULL,               -- + giriş, - çıkış
  unit_price      REAL NOT NULL,
  kind            TEXT NOT NULL,                  -- issue | transfer_in | transfer_out
  counterparty_id INTEGER REFERENCES users(id),
  deposit_id      INTEGER,
  transfer_id     INTEGER,
  valuation_id    INTEGER REFERENCES valuations(id),
  occurred_at     TEXT NOT NULL DEFAULT (datetime('now')),
  note            TEXT
);
CREATE INDEX IF NOT EXISTS idx_ledger_user ON share_ledger(user_id);

-- Para yatırma + dekont
CREATE TABLE IF NOT EXISTS deposits (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id        INTEGER NOT NULL REFERENCES users(id),
  amount         REAL NOT NULL,
  sender_name    TEXT,
  sent_at        TEXT,
  receipt_path   TEXT,
  receipt_mime   TEXT,
  status         TEXT NOT NULL DEFAULT 'pending',  -- pending | approved | rejected
  admin_note     TEXT,
  shares_issued  INTEGER NOT NULL DEFAULT 0,
  unit_price     REAL,
  valuation_id   INTEGER REFERENCES valuations(id),
  reviewed_by    INTEGER REFERENCES users(id),
  reviewed_at    TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS machines (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  name                TEXT NOT NULL,
  type                TEXT NOT NULL,             -- CNC Router | Fiber Lazer | 3D Printer ...
  model               TEXT,
  status              TEXT NOT NULL DEFAULT 'idle', -- active | idle | maintenance | planned
  purchase_price      REAL NOT NULL DEFAULT 0,
  fair_value          REAL NOT NULL DEFAULT 0,
  purchase_date       TEXT,
  capacity_hours_month REAL NOT NULL DEFAULT 200,
  location            TEXT,
  note                TEXT
);

CREATE TABLE IF NOT EXISTS jobs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  machine_id    INTEGER REFERENCES machines(id),
  title         TEXT NOT NULL,
  customer      TEXT,
  status        TEXT NOT NULL DEFAULT 'queued',  -- queued | running | done | cancelled
  hours_planned REAL NOT NULL DEFAULT 0,
  hours_done    REAL NOT NULL DEFAULT 0,
  revenue       REAL NOT NULL DEFAULT 0,
  cost          REAL NOT NULL DEFAULT 0,
  started_at    TEXT,
  due_at        TEXT,
  finished_at   TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_jobs_machine ON jobs(machine_id);

-- Giriş/çıkış pencereleri (3 ayda bir)
CREATE TABLE IF NOT EXISTS windows (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  label     TEXT NOT NULL,
  opens_at  TEXT NOT NULL,
  closes_at TEXT NOT NULL
);

-- Çıkış / pay devri talepleri (ikincil pazar)
CREATE TABLE IF NOT EXISTS transfers (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  seller_id      INTEGER NOT NULL REFERENCES users(id),
  buyer_id       INTEGER REFERENCES users(id),
  shares         INTEGER NOT NULL,
  unit_price     REAL,
  status         TEXT NOT NULL DEFAULT 'notice',
  -- notice (ihbar süresi işliyor) | listed (pazarda) | matched (alıcı bulundu)
  -- | board_approved | completed | rejected | cancelled
  requested_at   TEXT NOT NULL DEFAULT (datetime('now')),
  notice_end_at  TEXT NOT NULL,
  window_id      INTEGER REFERENCES windows(id),
  board_note     TEXT,
  reason         TEXT,
  completed_at   TEXT
);

-- Kâr dağıtımı dönemleri
CREATE TABLE IF NOT EXISTS distributions (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  period_label         TEXT NOT NULL,
  gross_profit         REAL NOT NULL DEFAULT 0,  -- ortak maaşları düşülmeden önce
  working_partner_cost REAL NOT NULL DEFAULT 0,  -- çalışan ortak ücretleri (gider)
  net_profit           REAL NOT NULL DEFAULT 0,
  legal_reserve        REAL NOT NULL DEFAULT 0,  -- kanuni yedek akçe
  reserve_fund         REAL NOT NULL DEFAULT 0,  -- yatırım / yenileme fonu
  founder_usufruct     REAL NOT NULL DEFAULT 0,  -- kurucu intifa payı
  distributable        REAL NOT NULL DEFAULT 0,  -- paylara dağıtılan
  status               TEXT NOT NULL DEFAULT 'draft', -- draft | approved | paid
  created_at           TEXT NOT NULL DEFAULT (datetime('now')),
  note                 TEXT
);

CREATE TABLE IF NOT EXISTS distribution_lines (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  distribution_id INTEGER NOT NULL REFERENCES distributions(id) ON DELETE CASCADE,
  user_id         INTEGER NOT NULL REFERENCES users(id),
  kind            TEXT NOT NULL,   -- dividend | usufruct | salary
  shares          INTEGER NOT NULL DEFAULT 0,
  amount          REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_dist_lines ON distribution_lines(distribution_id);

CREATE TABLE IF NOT EXISTS announcements (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  title      TEXT NOT NULL,
  body       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS audit_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER REFERENCES users(id),
  action     TEXT NOT NULL,
  detail     TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
