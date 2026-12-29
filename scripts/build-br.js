// Genera versiones Brotli (.br) de los recursos estáticos para servirlas más rápido, y la versión de
// las grabaciones: cambia solo si cambia alguna, y mientras tanto nadie las vuelve a bajar.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const root = path.join(__dirname, '..');
const files = [
  'public/app.min.js',
  'public/style.min.css',
  'public/tv.min.js',
  'public/tv.min.css',
  'public/vendor/socket.io.min.js',
  'public/vendor/qrcode.min.js',
  'public/favicon.svg',
];

for (const rel of files) {
  const src = path.join(root, rel);
  if (!fs.existsSync(src)) continue;
  const out = src + '.br';
  fs.writeFileSync(out, zlib.brotliCompressSync(fs.readFileSync(src), {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
  }));
  console.log('br →', rel, fs.statSync(out).size, 'B');
}

const audio = path.join(root, 'public/audio');
const hash = crypto.createHash('sha1');
const inside = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? inside(path.join(dir, f.name)) : path.join(dir, f.name)));
for (const file of inside(audio).filter((f) => /\.(mp3|json)$/.test(f)).sort()) hash.update(path.relative(audio, file).split(path.sep).join('/')).update(fs.readFileSync(file));
const version = hash.digest('hex').slice(0, 8);
fs.writeFileSync(path.join(audio, 'version.txt'), version + '\n');
console.log('voces →', version);
