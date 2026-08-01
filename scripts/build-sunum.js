'use strict';

/**
 * Sunumu kendi başına çalışan tek bir HTML dosyasına dönüştürür.
 *
 *   node scripts/build-sunum.js      →  docs/dist/index.html
 *
 * Kaynak dosya (docs/sunum.html) <html>/<head> etiketleri olmadan yazılmıştır;
 * burada tam bir sayfaya sarılır. Dışarıdan hiçbir şey çekmez — tek dosya,
 * çift tıklayınca açılır, herhangi bir statik sunucuya atılabilir.
 *
 * Arama motorlarına kapalıdır (noindex): sunum kişiye özeldir ve halka açık
 * bir yatırım daveti değildir; Google'da çıkması istenmez.
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'docs', 'sunum.html');
const OUT_DIR = path.join(ROOT, 'docs', 'dist');
const OUT = path.join(OUT_DIR, 'index.html');

const body = fs.readFileSync(SRC, 'utf8');

// Kaynaktaki <title> etiketini çıkarıp head'e taşı
const titleMatch = body.match(/<title>([\s\S]*?)<\/title>/i);
const title = titleMatch ? titleMatch[1].trim() : 'Ortaklık Bilgilendirmesi';
const content = body.replace(/<title>[\s\S]*?<\/title>\s*/i, '');

const html = `<!doctype html>
<html lang="tr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow, noarchive, nosnippet">
<meta name="referrer" content="no-referrer">
<meta name="color-scheme" content="light dark">
<meta name="description" content="Kişiye özel ortaklık bilgilendirmesi. Halka açık bir yatırım daveti değildir.">
<title>${title}</title>
<link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><text y='26' font-size='26'>%F0%9F%94%A7</text></svg>">
<style>*{margin:0}</style>
</head>
<body>
${content}
</body>
</html>
`;

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(OUT, html, 'utf8');

// Statik barındırıcılar için: arama motorlarını tamamen dışarıda tut
fs.writeFileSync(path.join(OUT_DIR, 'robots.txt'), 'User-agent: *\nDisallow: /\n', 'utf8');

const kb = Math.round(Buffer.byteLength(html) / 1024);
console.log(`\n  Bağımsız sunum hazır: docs/dist/index.html  (${kb} KB, tek dosya)`);
console.log('  docs/dist/robots.txt  — arama motorlarına kapalı\n');
console.log('  Bu klasörü olduğu gibi bir statik barındırıcıya sürükleyin.');
console.log('  Ya da index.html dosyasını doğrudan gönderin; çift tıklayınca açılır.\n');
