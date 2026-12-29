// Utilidades de las pruebas: arranca el servidor real en un puerto libre, crea jugadores
// de verdad (Socket.IO) y abre la página real en un navegador simulado (jsdom).
process.env.RENDER_GIT_COMMIT = 'abc1234def5678'; // como lo entrega Render
const { io: connect } = require('socket.io-client');
const { JSDOM, VirtualConsole } = require('jsdom');
const { server, io, rooms, TIMING, AUTO_SPEEDS } = require('../server.js');

TIMING.drawGap = 0; // las pruebas no esperan entre balotas
TIMING.firstBall = 60000; // ni les sale una sola, salvo a las que prueban el automático
TIMING.here = 150; // lo que se espera a que un celular diga si lo están mirando
TIMING.look = 100; // y cada cuánto se le vuelve a preguntar
TIMING.hostGrace = 0; // ni esperan al cantor que se desconecta, salvo la que prueba eso

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sockets = [];
const pages = [];
let base = '';

async function start() {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
}

async function stop() {
  pages.forEach((p) => p.window.close());
  sockets.forEach((s) => s.disconnect());
  rooms.forEach((room) => { clearTimeout(room.autoTimer); clearTimeout(room.cleanupTimer); clearTimeout(room.hostTimer); clearTimeout(room.sweepTimer); });
  rooms.clear();
  await new Promise((r) => io.close(r));
}

// Espera a que algo se cumpla; si no pasa, falla explicando qué se esperaba.
async function until(what, check, ms = 5000) {
  const limit = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > limit) throw new Error(`No ocurrió: ${what}`);
    await sleep(15);
  }
}

// --- Jugadores por Socket.IO (sin pantalla) ---
// `auth: { changes: true }`: recibe solo lo que cambia en la sala, como la página.
async function client({ auth } = {}) {
  const socket = connect(base, { auth, forceNew: true, transports: ['websocket'], reconnection: false });
  sockets.push(socket);
  const c = { socket, winners: [], room: null };
  socket.on('roomUpdate', (d) => { c.room = d; });
  socket.on('winner', (d) => c.winners.push(d));
  c.send = (event, data = {}) => socket.timeout(3000).emitWithAck(event, data);
  await new Promise((r) => socket.on('connect', r));
  return c;
}

async function createRoom(name = 'Cantor', data = {}) {
  const c = await client();
  Object.assign(c, await c.send('createRoom', { name, ...data }));
  return c;
}

async function joinRoom(roomId, name) {
  const c = await client();
  Object.assign(c, await c.send('joinRoom', { roomId, name }));
  return c;
}

// Empieza la partida y pasa a manual, para que la prueba decida qué balotas salen.
async function startManual(host) {
  await host.send('startGame');
  await host.send('toggleAutoDraw', { on: false });
}

// Sala con la partida empezada y el mismo cartón para todos, para provocar empates.
async function tiedGame(names, mode = 'linea-completa') {
  const host = await createRoom(names[0]);
  await host.send('setGameMode', { mode });
  const all = [host];
  for (const n of names.slice(1)) all.push(await joinRoom(host.roomId, n));
  for (const c of all) await c.send('setCards', { count: 1 });
  const room = rooms.get(host.roomId);
  const players = [...room.players.values()];
  const card = players[0].cards[0];
  players.forEach((p) => { p.cards = [card]; });
  await startManual(host);
  return { host, all, room, card };
}

// Hace salir justo estos números, en este orden.
async function draw(host, room, nums) {
  for (const n of nums) {
    room.remainingBalls = room.remainingBalls.filter((x) => x !== n).concat(n);
    const r = await host.send('drawBall');
    if (!r.ok) throw new Error(r.error);
  }
}

const mark = (c, cellIndex, marked = true, cardIndex = 0) => c.send('markCell', { cardIndex, cellIndex, marked });
const numsOf = (card, cells) => cells.map((i) => card.cells[i].num);

// --- La página real en un navegador simulado ---
// `sound`: lista donde se anota qué grabaciones suenan; `seconds(archivo)` dice cuánto duran.
function fakeAudio(w, { log, seconds }) {
  const get = w.fetch;
  w.fetch = (url, opt) => {
    const clip = /^audio\/(.*)\.mp3\?v=\w+$/.exec(url);
    if (!clip) return get(url, opt);
    w.downloaded = [...(w.downloaded || []), clip[1]];
    const file = { name: clip[1].split('/').pop(), slice: () => file };
    return Promise.resolve({ ok: true, arrayBuffer: () => Promise.resolve(file) });
  };
  const param = () => ({ value: 0, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} });
  const wire = (o) => Object.assign(o, { connect: (to) => to });
  w.speechSynthesis = { cancel() {}, getVoices: () => [], speak(u) { log.push(u.text); setTimeout(() => u.onend && u.onend(), 20); } };
  w.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
  w.AudioContext = class {
    constructor() { this.born = w.performance.now(); this.state = 'running'; this.destination = {}; (w.audios = w.audios || []).push(this); }
    get currentTime() { return this.stuckAt ?? (w.performance.now() - this.born) / 1000; }
    stick() { this.stuckAt = this.currentTime; } // el sistema lo calla: dice "running", pero su reloj no avanza
    close() { this.state = 'closed'; return Promise.resolve(); }
    createGain() { return wire({ gain: param() }); }
    createOscillator() { return wire({ frequency: param(), start() {}, stop() {} }); }
    decodeAudioData(file) { return Promise.resolve({ name: file.name, duration: seconds(file.name) }); }
    createBufferSource() {
      const ctx = this;
      const node = wire({
        start() {
          if (ctx.stuckAt !== undefined || ctx.state === 'closed') return; // no se oye
          log.push(node.buffer.name); node.timer = setTimeout(() => { log.push(`fin ${node.buffer.name}`); node.onended(); }, node.buffer.duration * 1000);
        },
        stop() { clearTimeout(node.timer); log.push(`corte ${node.buffer.name}`); },
      });
      return node;
    }
  };
}

async function openDom(path, { session, name = 'Mateo', sound, store = {}, setup = () => {} } = {}) {
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (e) => {
    if (!/Not implemented|Could not parse CSS/.test(e.message)) errors.push(e.detail || e);
  });
  const dom = await JSDOM.fromURL(base + path, {
    runScripts: 'dangerously',
    resources: 'usable',
    pretendToBeVisual: true,
    virtualConsole,
    beforeParse(w) {
      w.fetch = (url, opt) => fetch(new URL(url, base + path), opt);
      w.scrollTo = () => {};
      if (sound) fakeAudio(w, sound);
      w.Element.prototype.scrollIntoView = () => {};
      w.HTMLMediaElement.prototype.play = function play() {
        if (this.onplaying) this.onplaying();
        return Promise.resolve();
      };
      w.HTMLMediaElement.prototype.pause = () => {};
      w.localStorage.setItem('bingoName', name);
      Object.entries(store).forEach(([k, v]) => w.localStorage.setItem(k, v));
      if (session) w.localStorage.setItem('bingoSession_v1', JSON.stringify(session));
      setup(w);
    },
  });
  const { window } = dom;
  const $ = (sel) => window.document.querySelector(sel);
  const page = {
    window,
    errors,
    $,
    $$: (sel) => [...window.document.querySelectorAll(sel)],
    text: (sel) => $(sel).textContent.replace(/\s+/g, ' ').trim(),
    visible: (sel) => !!$(sel) && !$(sel).closest('.hidden') && !!$(sel).closest('.view.active, .overlay'),
    view: () => $('.view.active').id.replace('view-', ''),
    click: (sel) => $(sel).dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true })),
    type: (sel, value) => { $(sel).value = value; },
    session: () => JSON.parse(window.localStorage.getItem('bingoSession_v1') || 'null'),
  };
  Object.defineProperty(page, 'inside', { get: () => window.__bingo }); // el estado y la voz, por dentro
  pages.push(page);
  await until('la página carga', () => window.document.readyState === 'complete');
  return page;
}

async function openPage(path = '/', options) {
  const page = await openDom(path, options);
  const { $ } = page;
  await until('la página muestra la versión', () => !$('.app-version').classList.contains('hidden'));
  return page;
}

// La TV: abre /tv, presiona OK en el control y queda mostrando su sala.
async function openTv(options) {
  const page = await openDom('/tv', options);
  page.scene = () => page.$('.scene.on').id;
  page.ok = () => page.$('#go').dispatchEvent(new page.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  page.ok();
  await until('la TV muestra una sala', () => page.scene() !== 's1');
  page.room = () => rooms.get(page.text('#code'));
  return page;
}

// Una TV sin pantalla, para probar el servidor.
async function screen(data = {}) {
  const c = await client();
  c.socket.on('screenRoom', (d) => { c.moved = d; });
  Object.assign(c, await c.send('openScreen', { voice: true, ...data }));
  return c;
}

// Gana la ronda quien lleva este cartón (modo cuatro esquinas), para probar lo que sigue.
async function winCorners(host, room, who) {
  const card = [...room.players.values()].find((p) => p.key === who.key).cards[0];
  await draw(host, room, numsOf(card, [0, 4, 20, 24]));
  for (const i of [0, 4, 20, 24]) await mark(who, i);
  await until('hay ganador', () => host.winners.length > 0);
}

// Un corte de red: se le cierra la conexión, y su página vuelve sola.
const kick = (id) => { const s = io.sockets.sockets.get(id); if (s) s.conn.close(); };

async function joinWithPage(roomId, name, options) {
  const page = await openPage('/', { name, ...options });
  page.type('#codeInput', roomId);
  page.click('#btnJoin');
  await until(`${name} entra a la sala`, () => page.view() !== 'home');
  return page;
}

// "Pausa" no responde en el primer segundo: puede ser el segundo toque de "Comenzar", que estaba ahí.
const canPause = (page) => sleep(Math.max(0, page.inside.state.room.roundStartedAt + 1100 - Date.now()));
// "Pausa" y a sacarlas a mano. Tras tocarla, "Sacar balota" no responde por un momento.
async function pausePage(page) {
  await canPause(page);
  page.click('#btnAuto');
  await until('queda en manual', () => !page.$('#btnDraw').disabled);
  await sleep(720);
}

module.exports = {
  TIMING, AUTO_SPEEDS, rooms, sleep, until, start, stop, client, createRoom, joinRoom,
  startManual, canPause, pausePage, tiedGame, draw, mark, numsOf, openDom, openPage, joinWithPage, openTv, screen, winCorners, kick, baseUrl: () => base,
};
