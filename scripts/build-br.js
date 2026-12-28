// Genera versiones Brotli (.br) de los recursos estáticos para servirlas más rápido.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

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
