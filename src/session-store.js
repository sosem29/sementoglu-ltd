'use strict';

/**
 * express-session için better-sqlite3 tabanlı oturum deposu.
 * Ayrı bir sqlite sürücüsü kurmamak için elle yazıldı — uygulama zaten
 * better-sqlite3 kullanıyor, ikinci bir native bağımlılık gereksiz.
 */

const { db } = require('./db');

db.exec(`CREATE TABLE IF NOT EXISTS sessions (
  sid     TEXT PRIMARY KEY,
  expires INTEGER NOT NULL,
  data    TEXT NOT NULL
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires)');

const DAY = 1000 * 60 * 60 * 24;

module.exports = function makeStore(session) {
  const Store = session.Store;

  class SqliteStore extends Store {
    constructor(options = {}) {
      super(options);
      this.ttl = options.ttl || DAY * 7;
      this.stmt = {
        get: db.prepare('SELECT data, expires FROM sessions WHERE sid = ?'),
        set: db.prepare(
          `INSERT INTO sessions(sid, expires, data) VALUES(?,?,?)
           ON CONFLICT(sid) DO UPDATE SET expires = excluded.expires, data = excluded.data`
        ),
        destroy: db.prepare('DELETE FROM sessions WHERE sid = ?'),
        touch: db.prepare('UPDATE sessions SET expires = ? WHERE sid = ?'),
        all: db.prepare('SELECT sid, data FROM sessions WHERE expires > ?'),
        clear: db.prepare('DELETE FROM sessions'),
        length: db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE expires > ?'),
        prune: db.prepare('DELETE FROM sessions WHERE expires <= ?'),
      };
      // Süresi dolmuş oturumları saatte bir temizle.
      this.timer = setInterval(() => this.prune(), 1000 * 60 * 60);
      if (this.timer.unref) this.timer.unref();
      this.prune();
    }

    expiryOf(sess) {
      const ms = sess && sess.cookie && sess.cookie.maxAge ? sess.cookie.maxAge : this.ttl;
      return Date.now() + ms;
    }

    prune() {
      try { this.stmt.prune.run(Date.now()); } catch { /* yoksay */ }
    }

    get(sid, cb) {
      try {
        const row = this.stmt.get.get(sid);
        if (!row) return cb(null, null);
        if (row.expires <= Date.now()) {
          this.stmt.destroy.run(sid);
          return cb(null, null);
        }
        cb(null, JSON.parse(row.data));
      } catch (err) {
        cb(err);
      }
    }

    set(sid, sess, cb) {
      try {
        this.stmt.set.run(sid, this.expiryOf(sess), JSON.stringify(sess));
        cb && cb(null);
      } catch (err) {
        cb && cb(err);
      }
    }

    touch(sid, sess, cb) {
      try {
        this.stmt.touch.run(this.expiryOf(sess), sid);
        cb && cb(null);
      } catch (err) {
        cb && cb(err);
      }
    }

    destroy(sid, cb) {
      try {
        this.stmt.destroy.run(sid);
        cb && cb(null);
      } catch (err) {
        cb && cb(err);
      }
    }

    length(cb) {
      try { cb(null, this.stmt.length.get(Date.now()).n); } catch (err) { cb(err); }
    }

    clear(cb) {
      try { this.stmt.clear.run(); cb && cb(null); } catch (err) { cb && cb(err); }
    }

    all(cb) {
      try {
        cb(null, this.stmt.all.all(Date.now()).map((r) => JSON.parse(r.data)));
      } catch (err) {
        cb(err);
      }
    }
  }

  return SqliteStore;
};
