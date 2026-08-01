'use strict';

/**
 * Otomatik yedekleme. Veritabanı tek bir dosya — bozulursa ya da yanlışlıkla
 * silinirse her şey gider. Sunucu açılırken bir yedek alınır, sonra günde bir.
 *
 * Yedekler data/backups/ altında tutulur; en yenisi hariç eskiler budanır.
 * Elle çalıştırmak için: npm run backup
 */

const fs = require('node:fs');
const path = require('node:path');
const { db, DATA_DIR } = require('./db');

const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const KEEP = Number(process.env.BACKUP_KEEP || 14);

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
}

async function runBackup() {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const target = path.join(BACKUP_DIR, `app-${stamp()}.db`);
  // better-sqlite3'ün backup API'si tutarlı bir kopya alır — WAL açıkken
  // dosyayı düz kopyalamak bozuk yedek üretebilirdi.
  await db.backup(target);
  prune();
  return target;
}

function prune() {
  const files = fs
    .readdirSync(BACKUP_DIR)
    .filter((f) => f.startsWith('app-') && f.endsWith('.db'))
    .sort()
    .reverse();
  for (const old of files.slice(KEEP)) {
    fs.unlink(path.join(BACKUP_DIR, old), () => {});
  }
  return files.length;
}

/** Sunucu ile birlikte çalışan zamanlayıcı. */
function schedule(intervalHours = 24) {
  const tick = () =>
    runBackup()
      .then((f) => console.log(`  Yedek alındı: ${path.basename(f)}`))
      .catch((e) => console.error('  Yedekleme hatası:', e.message));
  tick();
  const timer = setInterval(tick, intervalHours * 60 * 60 * 1000);
  if (timer.unref) timer.unref();
  return timer;
}

if (require.main === module) {
  runBackup()
    .then((f) => {
      console.log(`\n  Yedek alındı: ${f}`);
      console.log(`  Klasörde tutulan yedek sayısı: ${prune()}\n`);
    })
    .catch((e) => {
      console.error('Yedekleme başarısız:', e.message);
      process.exit(1);
    });
}

module.exports = { runBackup, schedule, prune, BACKUP_DIR };
