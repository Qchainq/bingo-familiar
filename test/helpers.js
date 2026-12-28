// Utilidades de las pruebas: arranca el servidor real en un puerto libre, crea jugadores
// de verdad (Socket.IO) y abre la página real en un navegador simulado (jsdom).
process.env.RENDER_GIT_COMMIT = 'abc1234def5678'; // como lo entrega Render
const { io: connect } = require('socket.io-client');
const { JSDOM, VirtualConsole } = require('jsdom');
const { server, io, rooms, TIMING, AUTO_SPEEDS } = require('../server.js');

TIMING.drawGap = 0; // las pruebas no esperan entre balotas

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
  rooms.forEach((room) => { clearTimeout(room.autoTimer); clearTimeout(room.cleanupTimer); });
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
async function client() {
  const socket = connect(base, { forceNew: true, transports: ['websocket'], reconnection: false });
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
  await host.send('startGame');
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
async function openPage(path = '/', { session, name = 'Mateo' } = {}) {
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
      w.Element.prototype.scrollIntoView = () => {};
      w.HTMLMediaElement.prototype.play = function play() {
        if (this.onplaying) this.onplaying();
        return Promise.resolve();
      };
      w.HTMLMediaElement.prototype.pause = () => {};
      w.localStorage.setItem('bingoName', name);
      if (session) w.localStorage.setItem('bingoSession_v1', JSON.stringify(session));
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
  pages.push(page);
  await until('la página se conecta', () => $('.app-version') && window.document.readyState === 'complete');
  await until('la página muestra la versión', () => !$('.app-version').classList.contains('hidden'));
  return page;
}

async function joinWithPage(roomId, name) {
  const page = await openPage('/', { name });
  page.type('#codeInput', roomId);
  page.click('#btnJoin');
  await until(`${name} entra a la sala`, () => page.view() !== 'home');
  return page;
}

module.exports = {
  TIMING, AUTO_SPEEDS, rooms, sleep, until, start, stop, client, createRoom, joinRoom,
  tiedGame, draw, mark, numsOf, openPage, joinWithPage, baseUrl: () => base,
};
