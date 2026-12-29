// Que el bingo sea liviano: lo que viaja en cada balota, la voz, la portada y abrir con el servidor dormido.
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');
const h = require('./helpers.js');

const PUBLIC = path.join(__dirname, '../public');
const read = (file) => fs.readFileSync(path.join(PUBLIC, file), 'utf8');
const followRoom = new Function(`${read('comun/estado.js').replace('export function', 'return function')}`)();

let base;
let opened = [];
before(async () => { await h.start(); base = h.baseUrl(); });
after(h.stop);
afterEach(() => {
  const errors = opened.flatMap((p) => p.errors);
  opened = [];
  assert.deepEqual(errors, [], 'la página no debe lanzar errores');
});
const track = (page) => { opened.push(page); return page; };

// Dos aparatos de la misma sala: uno recibe todo cada vez y el otro solo los cambios.
async function pair(roomId, name) {
  const whole = await h.joinRoom(roomId, `${name} 1`);
  const light = await h.client({ auth: { changes: true } });
  light.got = [];
  light.socket.onAny((event) => { if (/^room/.test(event)) light.got.push(event); });
  followRoom(light.socket, (room) => { light.now = room; });
  Object.assign(light, await light.send('joinRoom', { roomId, name: `${name} 2` }));
  return { whole, light };
}
const same = async ({ whole, light }, when) => {
  await h.sleep(40);
  assert.deepEqual(light.now, whole.room, when);
};

test('juntando solo los cambios, la sala queda idéntica a la que se manda entera', async () => {
  const ana = await h.createRoom('Ana', { cards: 1 });
  const room = h.rooms.get(ana.roomId);
  const two = await pair(ana.roomId, 'Beto');
  await same(two, 'en la sala de espera');
  await ana.send('setPot', { on: true, llave: '3000000000' });
  for (const c of [two.whole, two.light]) {
    await c.send('potSent', {});
    await ana.send('potConfirm', { pid: c.pid, amount: 10000 });
  }
  await same(two, 'con saldo');
  await ana.send('setGameMode', { mode: 'esquinas' });
  await h.startManual(ana);
  await same(two, 'empezando');
  const card = [...room.players.values()].find((p) => p.pid === two.light.pid).cards[0];
  const corners = [0, 4, 20, 24];
  for (const n of h.numsOf(card, corners)) {
    await h.draw(ana, room, [n]);
    await same(two, `tras el ${n}`);
  }
  for (const i of corners) await h.mark(two.light, i);
  await h.until('hay ganador', () => two.light.now.winners.esquinas);
  await same(two, 'con ganador');
  const luis = await h.joinRoom(ana.roomId, 'Luis');
  await same(two, 'entra otro');
  luis.socket.disconnect();
  await h.until('se cae', () => two.whole.room.players.some((p) => !p.online));
  await same(two, 'se cae otro');
  await ana.send('resetGame');
  await same(two, 'otra vez en la sala');
  assert.equal(two.light.got.filter((e) => e === 'roomUpdate').length, 1, 'entera, solo una vez');
  assert.ok(two.light.got.length > 10);
});

test('apostando entre 13, cada balota le pesa a un celular menos de medio KB', async () => {
  const ana = await h.createRoom('Ana', { cards: 1 });
  const room = h.rooms.get(ana.roomId);
  const { light } = await pair(ana.roomId, 'Beto');
  for (let i = 0; i < 10; i++) await h.joinRoom(ana.roomId, `Persona ${i}`);
  await ana.send('setGameMode', { mode: 'carton-lleno' });
  await ana.send('setPot', { on: true, llave: '3000000000' });
  for (const p of room.players.values()) await ana.send('potCash', { pid: p.pid, amount: 10000 });
  await h.startManual(ana);
  await h.sleep(60);
  let bytes = 0;
  light.socket.io.engine.on('packet', (p) => { bytes += Buffer.byteLength(String(p.data || '')); });
  await h.draw(ana, room, room.remainingBalls.slice(0, 30));
  await h.sleep(60);
  assert.ok(bytes / 30 < 512, `${Math.round(bytes / 30)} bytes por balota`);
  assert.equal(light.now.calledNumbers.length, 30);
});

test('quien sale y vuelve la recibe entera, con lo que pasó mientras no estaba', async () => {
  const ana = await h.createRoom('Ana', { cards: 1 });
  const two = await pair(ana.roomId, 'Beto');
  await two.light.send('leaveRoom');
  await ana.send('setGameMode', { mode: 'l' });
  await two.light.send('joinRoom', { roomId: ana.roomId, name: 'Beto 2' });
  await h.until('ve lo nuevo', () => two.light.now.gameMode === 'l');
  await same(two, 'igual que quien no salió');
});

test('quien cambia de sala no mezcla una con otra', async () => {
  const ana = await h.createRoom('Ana', { cards: 1 });
  const eva = await h.createRoom('Eva', { cards: 2 });
  await eva.send('setGameMode', { mode: 'l' });
  const { light } = await pair(ana.roomId, 'Beto');
  h.rooms.get(eva.roomId).sent.rev = h.rooms.get(ana.roomId).sent.rev; // aunque las dos vayan por la misma novedad
  await light.send('leaveRoom');
  await light.send('joinRoom', { roomId: eva.roomId, name: 'Beto' });
  await h.until('entra a la otra', () => light.now.id === eva.roomId && eva.room.players.length === 2);
  assert.deepEqual(light.now, eva.room);
});

test('la voz se baja desde la sala de espera, y solo donde se va a cantar', async () => {
  const sound = { log: [], seconds: () => 0.05 };
  const page = track(await h.openPage('/', { name: 'Lucía', sound }));
  page.click('#btnShowCreate');
  page.click('#btnCreate');
  await h.until('entra', () => page.view() === 'lobby');
  const guest = track(await h.openPage(`/?room=${page.text('#lobbyCode')}`, { name: 'Ana', sound }));
  guest.click('#btnJoin');
  await h.until('entra Ana', () => guest.view() === 'lobby');
  await h.until('están todas las balotas', () => (page.window.downloaded || []).filter((f) => /\/ball-\d+$/.test(f)).length === 75);
  assert.ok(page.window.downloaded.some((f) => f.endsWith('/intro')));
  assert.equal(new Set(page.window.downloaded).size, page.window.downloaded.length, 'cada una, una vez');
  assert.equal(guest.window.downloaded, undefined, 'a quien no canta no se le gastan los datos');
});

test('salir de la sala antes de que empiece a bajar la voz no rompe nada', async () => {
  const page = track(await h.openPage('/', { name: 'Lucía', sound: { log: [], seconds: () => 0.05 } }));
  const enter = async () => {
    page.click('#btnCreate');
    await h.until('entra', () => page.view() === 'lobby');
  };
  page.click('#btnShowCreate');
  await enter();
  page.click('#btnLeave');
  page.click('#btnAskYes');
  await h.until('sale', () => page.view() === 'home');
  await h.sleep(2600);
  assert.equal(page.window.downloaded, undefined);
  await enter();
  await h.until('en la próxima sala sí', () => (page.window.downloaded || []).length > 75);
});

test('las grabaciones quedan guardadas en el aparato, con la versión al día', async () => {
  const audio = path.join(PUBLIC, 'audio');
  const inside = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? inside(path.join(dir, f.name)) : path.join(dir, f.name)));
  const hash = crypto.createHash('sha1');
  for (const f of inside(audio).filter((x) => /\.(mp3|json)$/.test(x)).sort()) hash.update(path.relative(audio, f)).update(fs.readFileSync(f));
  const version = read('audio/version.txt').trim();
  assert.equal(version, hash.digest('hex').slice(0, 8), 'si cambia una voz hay que correr «npm run build»');
  for (const page of ['/', '/tv']) assert.match(await (await fetch(base + page)).text(), new RegExp(`__BINGO_VOZ__="${version}"`));
  const res = await fetch(`${base}/audio/jorge/ball-1.mp3?v=${version}`);
  assert.match(res.headers.get('cache-control'), /immutable/);
});

test('la portada pesa menos de 19 KB y viene firmada con su versión', async () => {
  const get = (headers) => new Promise((ok) => {
    require('node:http').get(`${base}/`, { headers }, (res) => {
      const parts = [];
      res.on('data', (d) => parts.push(d));
      res.on('end', () => ok({ headers: res.headers, status: res.statusCode, body: Buffer.concat(parts) }));
    });
  });
  const br = await get({ 'accept-encoding': 'gzip, br' });
  assert.equal(br.headers['content-encoding'], 'br');
  assert.ok(br.body.length < 19 * 1024, `${br.body.length} bytes`);
  const html = zlib.brotliDecompressSync(br.body).toString();
  assert.match(html, new RegExp(`__BINGO_V__="${br.headers['x-bingo']}"`));
  assert.doesNotMatch(html, /__V__|__VOZ__/);
  const gz = await get({ 'accept-encoding': 'gzip' });
  assert.equal(zlib.gunzipSync(gz.body).toString(), html, 'por Wi‑Fi (sin https) va en gzip y es la misma');
  const phone = await get({ 'user-agent': 'Android' });
  assert.equal(phone.body.toString(), html.replace(', viewport-fit=cover', ''));
  assert.equal((await get({ 'accept-encoding': 'gzip, br', 'if-none-match': br.headers.etag })).status, 304);
});

// --- El servidor dormido (sw.js) ---
// El service worker con una red y un depósito de mentira.
function worker(net) {
  const boxes = new Map();
  const at = (what) => new URL(typeof what === 'string' ? what : what.url, 'https://bingo.test/').href;
  const box = (name) => {
    if (!boxes.has(name)) boxes.set(name, new Map());
    const m = boxes.get(name);
    return {
      match: async (what) => m.get(at(what))?.clone(),
      put: async (what, res) => { m.set(at(what), res); },
      addAll: async (list) => {
        assert.equal(new Set(list).size, list.length, 'sin repetidos: el navegador no los acepta');
        const all = await Promise.all(list.map(async (f) => [at(f), await sandbox.fetch(f)]));
        if (all.some(([, r]) => !r.ok)) throw new TypeError('no bajó');
        all.forEach(([k, r]) => m.set(k, r));
      },
    };
  };
  const on = {};
  const sandbox = {
    URL, Set, Promise, setTimeout,
    fetch: async (what) => net(new URL(at(what))),
    caches: {
      open: async (name) => box(name),
      keys: async () => [...boxes.keys()],
      delete: async (name) => boxes.delete(name),
      match: async (what) => { for (const name of boxes.keys()) { const r = await box(name).match(what); if (r) return r; } return undefined; },
    },
    self: { location: { origin: 'https://bingo.test' }, addEventListener: (e, f) => { on[e] = f; }, skipWaiting() {}, clients: { claim: async () => {} } },
  };
  vm.runInNewContext(read('sw.js').replace('PATIENCE = 2500', 'PATIENCE = 120'), sandbox);
  const run = async (type, extra = {}) => {
    const waits = [];
    let answer;
    on[type]({ ...extra, waitUntil: (p) => waits.push(p), respondWith: (p) => { answer = p; } });
    const res = answer && await answer;
    return { res, text: res && await res.text(), done: () => Promise.all(waits) };
  };
  return {
    boxes,
    install: async () => (await run('install')).done(),
    open: (url, mode = 'navigate') => run('fetch', { request: { url: at(url), method: 'GET', mode } }),
  };
}
const home = (v) => `<link href="a.css?v=${v}"><link rel="preload" href="app.min.js?v=${v}"><script src="app.min.js?v=${v}"></script>portada ${v}`;
const bingo = (v) => (url) => new Response(url.pathname === '/' ? home(v) : `${url.pathname} ${v}`, { headers: { 'X-Bingo': v } });
const render = () => new Response('Render: despertando');

test('dormido: en vez de la página de espera de Render se abre la portada guardada', async () => {
  let net = bingo('1');
  const sw = worker((url) => net(url));
  await sw.install();
  assert.deepEqual([...sw.boxes.keys()], ['bingo-1']);
  net = render;
  for (const url of ['/ABCD', '/?room=ABCD']) {
    const page = await sw.open(url);
    assert.match(page.text, /portada 1/, url);
    await page.done();
  }
  assert.equal((await sw.open('/app.min.js?v=1', 'no-cors')).text, '/app.min.js 1', 'con sus archivos');
  assert.deepEqual([...sw.boxes.keys()], ['bingo-1'], 'la de Render no se guarda');
  net = () => new Promise(() => {}); // ni siquiera contesta
  const start = Date.now();
  assert.match((await sw.open('/')).text, /portada 1/);
  assert.ok(Date.now() - start >= 110);
  net = () => { throw new TypeError('sin internet'); };
  assert.match((await sw.open('/')).text, /portada 1/);
});

test('despierto: siempre la última versión, y la anterior se borra solo cuando la nueva está completa', async () => {
  let net = bingo('1');
  const sw = worker((url) => net(url));
  await sw.install();
  net = (url) => (url.pathname === '/app.min.js' ? new Response('', { status: 500 }) : bingo('2')(url));
  let page = await sw.open('/');
  assert.match(page.text, /portada 2/);
  await page.done();
  assert.ok(sw.boxes.has('bingo-1'), 'la nueva quedó a medias: se conserva la anterior');
  net = bingo('2');
  page = await sw.open('/');
  await page.done();
  assert.deepEqual([...sw.boxes.keys()], ['bingo-2']);
});

test('lo demás va directo a la red: la TV, los datos y la voz', async () => {
  const sw = worker(bingo('1'));
  await sw.install();
  for (const [url, mode] of [['/tv', 'navigate'], ['/info', 'cors'], ['/audio/jorge/ball-1.mp3?v=1', 'cors'], ['https://otra.test/x?v=1', 'cors']]) {
    assert.equal((await sw.open(url, mode)).res, undefined, url);
  }
  const first = await worker(render).open('/');
  assert.match(first.text, /Render/, 'a quien nunca ha entrado no hay qué mostrarle');
});

test('mientras despierta lo explica, y lo que se toque se hace al conectar, una sola vez', async () => {
  let asleep = true;
  const page = track(await h.openDom('/', {
    name: 'Lucía',
    setup: (w) => {
      const Real = w.WebSocket;
      w.WebSocket = function connect(...args) { return asleep ? { close() {}, send() {} } : new Real(...args); };
    },
  }));
  assert.equal(page.visible('#homeWake'), false, 'al abrir no se asusta a nadie');
  await h.until('lo explica', () => page.visible('#homeWake'));
  assert.equal(page.visible('#homeLead'), false);
  assert.match(page.text('#homeWakeText'), /Conectando/);
  const rooms = h.rooms.size;
  page.click('#btnShowCreate');
  page.click('#btnCreate');
  assert.equal(page.text('#btnCreate'), 'Creando…');
  assert.ok(page.$('#btnCreate').disabled);
  asleep = false;
  page.inside.socket.disconnect().connect();
  await h.until('entra', () => page.view() === 'lobby');
  assert.equal(h.rooms.size, rooms + 1);
  assert.equal(page.visible('#homeWake'), false);
  assert.equal(page.text('#btnCreate'), 'Crear sala');
});

test('solo dice que no hay internet si de verdad no contesta nadie', async () => {
  let net = true;
  const page = track(await h.openDom('/', {
    setup: (w) => {
      w.WebSocket = function connect() { return { close() {}, send() {} }; };
      Object.defineProperty(w.navigator, 'onLine', { value: false }); // lo que dice Safari en la portada guardada
      const get = w.fetch;
      w.fetch = (url, opt) => (url === '/healthz' && !net ? Promise.reject(new TypeError('sin red')) : get(url, opt));
    },
  }));
  await h.until('explica', () => page.visible('#homeWake'));
  assert.match(page.text('#homeWakeText'), /Conectando/);
  net = false;
  await h.until('ahora sí', () => /No tienes internet/.test(page.text('#homeWakeText')));
});

test('la portada guardada se renueva sola si ya hay otra versión, sin quitarle lo escrito a nadie', async () => {
  const other = (w) => {
    const get = w.fetch;
    w.fetch = (url, opt) => (url === '/info' ? Promise.resolve({ json: async () => ({ version: '9.9.9', assets: 'nueva', urls: [] }) }) : get(url, opt));
  };
  const renewed = (page) => page.window.sessionStorage.getItem('bingoRenovada');
  const page = track(await h.openPage('/', { setup: other }));
  assert.equal(renewed(page), 'nueva');
  const busy = track(await h.openPage('/', { setup: (w) => { other(w); const get = w.fetch; w.fetch = async (u, o) => { await h.sleep(u === '/info' ? 150 : 0); return get(u, o); }; w.addEventListener('load', () => w.document.querySelector('#nameInput').dispatchEvent(new w.Event('input', { bubbles: true }))); } }));
  assert.equal(renewed(busy), null);
  assert.match(busy.text('.app-version'), /Hay una versión nueva/);
});
