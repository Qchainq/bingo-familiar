// El buscador del QR dentro de una captura del banco (public/comun/foto-qr.js).
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (f) => fs.readFileSync(path.join(__dirname, '../public', f), 'utf8');
const box = vm.createContext({});
vm.runInContext(`${read('vendor/qrcode.js')};this.make = qrcode;`, box);
const TEXT = `00020101021126490014CO.COM.RBM.LLA0127@${'ANAPRUEBA'.repeat(3)}5204000053031705802CO5910ANA PRUEBA6006BOGOTA6304${'A'.repeat(40)}`;
let findQr;
before(async () => { ({ findQr } = await import(`data:text/javascript;base64,${Buffer.from(read('comun/foto-qr.js')).toString('base64')}`)); });

// Una captura inventada: fondo, renglones de letras y el QR en algún lado.
function shot({ width = 540, height = 1100, x = 90, y = 380, mod = 6, bg = 255, paper = 255, ink = 0, quiet = 4, logo = 0, angle = 0, shade = 0, noise = 0, qr = true }) {
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const code = box.make(0, 'M');
  code.addData(TEXT);
  code.make();
  const count = code.getModuleCount();
  const size = count * mod;
  const gray = new Float64Array(width * height).fill(bg);
  for (let line = 0; line < 30; line += 1) {
    const top = Math.floor(rnd() * height);
    if (top > y - 40 && top < y + size + 40) continue;
    for (let letter = 0; letter < 26; letter += 1) for (let b = 0; b < 13; b += 1) for (let a = 0; a < 2 + rnd() * 4; a += 1) gray[Math.min(height - 1, top + b) * width + 40 + letter * 9 + Math.floor(a)] = bg > 128 ? 20 : 235;
  }
  const [cx, cy, reach] = [x + size / 2, y + size / 2, size / 2 + quiet * mod];
  for (let Y = 0; qr && Y < height; Y += 1) {
    for (let X = 0; X < width; X += 1) {
      const u = (X - cx) * Math.cos(angle) + (Y - cy) * Math.sin(angle);
      const v = -(X - cx) * Math.sin(angle) + (Y - cy) * Math.cos(angle);
      if (Math.abs(u) > reach || Math.abs(v) > reach) continue;
      const [c, r] = [Math.floor((u + size / 2) / mod), Math.floor((v + size / 2) / mod)];
      let on = c >= 0 && r >= 0 && c < count && r < count && code.isDark(r, c);
      if (Math.max(Math.abs(u), Math.abs(v)) < size * logo) on = false;
      gray[Y * width + X] = (on ? ink : paper) * (1 - shade * (X / width)) + (rnd() - 0.5) * noise;
    }
  }
  const data = new Uint8ClampedArray(width * height * 4);
  gray.forEach((g, i) => data.set([g, g, g, 255], i * 4));
  return { image: { data, width, height }, want: { x, y, size, mod } };
}
// Cuánto se corre el recorte, en cuadritos del QR.
const off = (at, { x, y, size, mod }) => Math.max(Math.abs(at.x - x), Math.abs(at.y - y), Math.abs(at.x + at.w - x - size), Math.abs(at.y + at.h - y - size)) / mod;

test('encuentra el QR y lo recorta justo, en cualquier captura', () => {
  const cases = {
    'fondo blanco': {},
    'fondo de color con tarjeta blanca': { bg: 60 },
    'modo oscuro, casi sin borde': { bg: 15, quiet: 1 },
    'con el logo del banco en el centro': { logo: 0.11, ink: 70 },
    'pequeño en la captura': { mod: 3, x: 180, y: 500 },
    'solo el QR, sin nada alrededor': { width: 342, height: 342, x: 0, y: 0, quiet: 0 },
  };
  for (const [name, options] of Object.entries(cases)) {
    const { image, want } = shot(options);
    const at = findQr(image);
    assert.ok(at, `${name}: no lo vio`);
    assert.ok(off(at, want) < 1.5, `${name}: el recorte se corre ${off(at, want).toFixed(1)} cuadritos`);
    assert.equal(at.negative, false, name);
  }
});

test('claro sobre oscuro lo avisa, para volverlo a poner negro sobre blanco', () => {
  const { image, want } = shot({ bg: 20, paper: 20, ink: 240 });
  const at = findQr(image);
  assert.ok(at && off(at, want) < 1.5);
  assert.equal(at.negative, true);
});

test('una foto torcida, con sombra y con ruido', () => {
  const { image, want } = shot({ angle: 0.1, shade: 0.55, noise: 50 });
  const at = findQr(image);
  assert.ok(at);
  const [cx, cy] = [at.x + at.w / 2, at.y + at.h / 2];
  assert.ok(Math.hypot(cx - want.x - want.size / 2, cy - want.y - want.size / 2) < 2 * want.mod, 'centrado');
  assert.ok(at.w >= want.size && at.h >= want.size, 'cabe completo');
  assert.ok(at.w < want.size * 1.25, 'sin medio pantallazo alrededor');
});

test('si no hay QR no se inventa uno', () => {
  assert.equal(findQr(shot({ qr: false }).image), null);
  assert.equal(findQr({ data: new Uint8ClampedArray(40 * 40 * 4).fill(255), width: 40, height: 40 }), null);
});
