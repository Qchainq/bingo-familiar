// Fallos que salieron al revisar todo el juego: cada prueba cuenta uno, para que no vuelva.
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers.js');

let opened = [];
const track = (p) => { opened.push(p); return p; };
before(h.start);
after(h.stop);
afterEach(() => {
  h.TIMING.away = 120000;
  const errors = opened.flatMap((p) => p.errors);
  opened = [];
  assert.deepEqual(errors, [], 'la página no debe lanzar errores');
});

const { rooms, until, sleep } = h;
const seat = (room, name) => [...room.players.values(), ...room.away.values()].find((p) => p.name === name);
const openSheets = (page) => page.$$('.overlay:not(.hidden)').map((e) => e.id);

// --- La app ---
test('nueva ronda apenas cae una balota: la primera de la otra ronda se puede marcar', async () => {
  const host = await h.createRoom('Ana', { cards: 1 });
  const page = track(await h.joinWithPage(host.roomId, 'Mateo'));
  const room = rooms.get(host.roomId);
  await h.startManual(host);
  await until('empieza', () => page.view() === 'game');
  const mine = seat(room, 'Mateo').cards[0].cells.filter((c) => !c.free).map((c) => c.num);
  const others = Array.from({ length: 75 }, (_, i) => i + 1).filter((n) => !mine.includes(n));
  await h.draw(host, room, others.slice(0, 4));
  await until('cae la balota', () => page.inside.state.lastBallSeq === 4 && !page.inside.state.spinning);
  await host.send('resetGame', { keepCards: true, start: true });
  await host.send('toggleAutoDraw', { on: false });
  await sleep(1900); // lo que tarda en avisar la última balota de la ronda anterior
  await h.draw(host, room, [mine[0]]);
  await until('gira', () => page.inside.state.spinning);
  await sleep(50);
  assert.equal(page.text('#calledCount'), '0', 'no se sabe cuál es hasta que cae');
  const cell = page.$$('.cell').find((c) => c.textContent === String(mine[0]));
  await until('la casilla se puede marcar', () => cell.classList.contains('called'));
});

test('con una sala vieja guardada, escribir otro código antes de que conecte entra a la nueva', async () => {
  const old = await h.createRoom('Ana');
  const other = await h.createRoom('Beto');
  const me = await h.joinRoom(old.roomId, 'Mateo');
  me.socket.disconnect();
  let connectNow;
  const slow = new Promise((r) => { connectNow = r; });
  const page = track(await h.openDom('/', {
    session: { roomId: old.roomId, key: me.key, name: 'Mateo' },
    setup(w) { // internet lento: la conexión se demora
      const Real = w.WebSocket;
      w.WebSocket = function Slow(...args) {
        const s = { readyState: 0, send() {}, close() {} };
        slow.then(() => {
          const real = new Real(...args);
          real.binaryType = 'arraybuffer';
          for (const on of ['onopen', 'onclose', 'onmessage', 'onerror']) real[on] = s[on];
          s.send = (d) => real.send(d);
          s.close = () => real.close();
        });
        return s;
      };
    },
  }));
  page.type('#codeInput', other.roomId);
  page.click('#btnJoin');
  connectNow();
  await until('entra a la que escribió', () => page.view() === 'lobby');
  assert.equal(page.text('#lobbyCode'), other.roomId);
  assert.equal(page.session().roomId, other.roomId);
  assert.equal(page.visible('#btnResume'), false);
});

test('un navegador que no deja guardar nada, o que ya no tiene espacio, también juega', async () => {
  const host = await h.createRoom('Ana', { cards: 1 });
  const full = (w) => { w.Storage.prototype.setItem = () => { throw new w.DOMException('lleno', 'QuotaExceededError'); }; };
  const blocked = (w) => Object.defineProperty(w, 'localStorage', { get() { throw new w.DOMException('no se puede', 'SecurityError'); } });
  for (const [name, setup] of [['Lleno', full], ['Bloqueado', blocked]]) {
    const page = track(await h.openDom('/', { setup }));
    page.type('#nameInput', name);
    page.type('#codeInput', host.roomId);
    page.click('#btnJoin');
    await until(`${name} entra`, () => page.view() === 'lobby');
  }
});

test('si lo quitan de la sala con una ventana abierta, la portada queda limpia', async () => {
  const host = await h.createRoom('Ana', { cards: 1 });
  const page = track(await h.joinWithPage(host.roomId, 'Mateo'));
  await h.startManual(host);
  await until('empieza', () => page.view() === 'game');
  for (const id of ['#btnSound', '#btnShareGame', '#btnHistory']) page.click(id);
  assert.equal(openSheets(page).length, 3);
  await host.send('kickPlayer', { pid: page.inside.state.pid });
  await until('queda en la portada', () => page.view() === 'home');
  assert.deepEqual(openSheets(page), []);
  assert.match(page.text('#homeError'), /te quitó de la sala/);
});

const say = (page, event, data = {}) => new Promise((r) => page.inside.socket.emit(event, data, r));
const toast = (page) => (page.$('#toast.show') ? page.text('#toast') : '');
const CORNERS = [0, 4, 20, 24];
const offline = async (page, room, name) => {
  h.kick(seat(room, name).id);
  await until('se corta', () => !page.inside.socket.connected);
};
const online = (page) => until('vuelve', () => page.inside.socket.connected && /de nuevo/.test(toast(page)), 8000);
const write = (page, text) => {
  page.type('#chatInput', text);
  page.$('#chatForm').dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }));
};
// Mateo en su celular y Ana dirigiendo, en 4 esquinas y a mano.
async function playing(options) {
  const host = await h.createRoom('Ana', { cards: 1 });
  await host.send('setGameMode', { mode: 'esquinas' });
  const page = track(await h.joinWithPage(host.roomId, 'Mateo', options));
  const room = rooms.get(host.roomId);
  await h.startManual(host);
  await until('empieza', () => page.view() === 'game');
  return { host, page, room };
}

test('un doble toque en «Comenzar» no deja la partida en pausa', async () => {
  const page = track(await h.openPage('/', { name: 'Ana' }));
  page.click('#btnCreate');
  await until('su sala', () => page.view() === 'lobby');
  const room = rooms.get(page.text('#lobbyCode'));
  page.click('#btnStart');
  await until('empieza', () => page.view() === 'game');
  page.click('#btnAuto'); // sale justo donde estaba «Comenzar»
  await sleep(80);
  assert.equal(room.autoDraw, true);
  await h.canPause(page);
  page.click('#btnAuto');
  await until('en pausa', () => !room.autoDraw);
});

test('quien vuelve cuando ya va otra ronda no ve lo de la anterior', async () => {
  const { host, page, room } = await playing();
  await h.draw(host, room, h.numsOf(seat(room, 'Mateo').cards[0], CORNERS));
  for (const i of CORNERS) {
    await until('sale', () => page.$(`.cell[data-cell="${i}"]`).classList.contains('called'), 6000);
    page.click(`.cell[data-cell="${i}"]`);
  }
  await until('gana', () => page.visible('#winOverlay') && page.$$('.win-cell').length === 4);
  page.click('#winOverlay'); // el cartel sale de golpe: ese toque iba para el cartón
  assert.equal(page.visible('#winOverlay'), true);
  await offline(page, room, 'Mateo');
  await host.send('resetGame', { keepCards: true, start: true });
  await online(page);
  assert.equal(page.visible('#winOverlay'), false);
  assert.equal(page.$$('.win-cell').length, 0);
});

test('sin conexión, lo que se toca o se escribe no se pierde en silencio', async () => {
  const { host, page, room } = await playing();
  page.click('#view-game .chat-toggle');
  write(page, 'Hola a todos');
  await until('llega', () => room.chat.length === 1);
  write(page, 'Y chao'); // muy seguido: no se envía, pero no hay que escribirlo otra vez
  await until('dice por qué', () => /Espera un momento/.test(toast(page)));
  assert.equal(page.$('#chatInput').value, 'Y chao');
  page.click('#btnChatClose');

  await offline(page, room, 'Mateo');
  write(page, 'Ya vuelvo');
  assert.match(toast(page), /Sin conexión: el mensaje no se envió/);
  assert.equal(page.$('#chatInput').value, 'Ya vuelvo');
  await host.send('chatSend', { text: '¿Dónde está Mateo?' });
  await online(page);
  assert.equal(room.chat.length, 2);
  assert.equal(page.text('#view-game .chat-badge'), '1', 'lo que escribieron mientras tanto está sin leer');

  await host.send('leaveRoom'); // ahora dirige Mateo
  await until('dirige', () => page.inside.state.isHost);
  await offline(page, room, 'Mateo');
  page.click('#btnDraw');
  assert.match(toast(page), /Sin conexión: eso no se hizo/);
});

test('salir sin conexión, o justo al volver, sí lo saca de la sala', async () => {
  for (const late of [false, true]) {
    const { page, room } = await playing();
    page.click('#btnLeaveGame');
    if (late) page.inside.socket.once('connect', () => page.click('#btnAskYes'));
    await offline(page, room, 'Mateo');
    if (!late) page.click('#btnAskYes');
    await until('sale', () => !seat(room, 'Mateo'), 8000);
    await sleep(150);
    assert.equal(page.view(), 'home');
    assert.equal(page.inside.state.room, null);
    assert.equal(page.session(), null);
  }
});

test('si se corta mientras le confirman que es esa persona, al volver se pide otra vez', async () => {
  const host = await h.createRoom('Ana', { cards: 1 });
  const before = await h.joinRoom(host.roomId, 'Mateo');
  const room = rooms.get(host.roomId);
  await host.send('setPot', { on: true, price: 1000, buyIn: 5000 });
  await host.send('potCash', { pid: before.pid, amount: 5000 });
  before.socket.disconnect();
  const page = track(await h.openPage('/', { name: 'Mateo' }));
  page.type('#codeInput', host.roomId);
  page.click('#btnJoin');
  await until('le pregunta', () => page.visible('#askModal'));
  page.click('#btnAskYes');
  await until('espera', () => page.visible('#waitModal') && room.claims.size === 1);
  page.inside.socket.io.engine.close();
  await until('se corta', () => !page.visible('#waitModal'));
  await until('sigue esperando', () => page.visible('#waitModal') && room.claims.size === 1, 8000);
  await host.send('claimAnswer', { id: [...room.claims.values()][0].id, ok: true });
  await until('entra', () => page.view() === 'lobby');
});

test('si se pierde la sesión guardada, un corte no lo deja con la partida congelada', async () => {
  const { page, room } = await playing();
  page.window.localStorage.removeItem('bingoSession_v1');
  await offline(page, room, 'Mateo');
  await online(page);
  assert.equal(seat(room, 'Mateo').online, true);
});

test('«Volver a mi sala» se quita si esa sala ya no existe, y el mensaje no se borra solo', async () => {
  const old = await h.createRoom('Ana');
  const other = await h.createRoom('Luis');
  const me = await h.joinRoom(old.roomId, 'Mateo');
  me.socket.disconnect();
  let renewed = false; // publicaron una versión nueva
  const page = track(await h.openPage(`/${other.roomId}`, { session: { roomId: old.roomId, key: me.key }, setup(w) {
    const get = w.fetch;
    w.fetch = async (url, opt) => {
      const resp = await get(url, opt);
      return url === '/info' && renewed ? { json: async () => ({ ...(await resp.json()), assets: 'otra' }) } : resp;
    };
  } }));
  await until('ofrece volver', () => page.visible('#btnResume'));
  rooms.delete(old.roomId);
  page.click('#btnResume');
  await until('lo dice', () => page.text('#homeError').includes(`La sala ${old.roomId} ya se cerró`));
  assert.equal(page.visible('#btnResume'), false);
  renewed = true;
  page.inside.socket.io.engine.close();
  await until('se entera de la versión nueva', () => page.$('.app-version').classList.contains('stale'), 8000);
  assert.equal(page.window.sessionStorage.getItem('bingoRenovada'), null, 'no se recarga sola: borraría ese mensaje');
});

test('las balotas cantadas se van sumando con la hoja abierta, y compartir dos veces no abre WhatsApp', async () => {
  const opens = [];
  const { host, page, room } = await playing({ setup(w) {
    let busy = false;
    w.open = (url) => { opens.push(url); };
    w.navigator.share = () => {
      if (busy) return Promise.reject(new w.DOMException('ya hay un menú abierto', 'InvalidStateError'));
      busy = true;
      return new Promise(() => {});
    };
  } });
  page.click('#btnHistory');
  assert.equal(page.$$('#historyList .ball').length, 0);
  await h.draw(host, room, [1, 2]);
  await until('se suman', () => page.$$('#historyList .ball').length === 2, 6000);
  page.click('#btnShareGame');
  page.click('#btnShareInvite');
  page.click('#btnShareInvite');
  await sleep(30);
  assert.deepEqual(opens, []);
});

test('con la hora del celular corrida, el cronómetro marca bien', async () => {
  const { page } = await playing({ setup(w) { const real = w.Date.now; w.Date.now = () => real() + 600000; } });
  await until('marca', () => /^0:0\d$/.test(page.text('#roundStats')));
});

test('lo que se dice al empezar o al entrar es verdad', async () => {
  // Volvió después de mucho rato: le dieron otros cartones, no «los que tenía».
  h.TIMING.away = 60;
  const host = await h.createRoom('Ana', { cards: 1 });
  const room = rooms.get(host.roomId);
  (await h.joinRoom(host.roomId, 'Mateo')).socket.disconnect();
  await until('sale de la lista', () => room.away.size === 1);
  await h.startManual(host);
  await h.draw(host, room, [1, 2, 3]);
  const back = track(await h.openPage('/', { name: 'Mateo' }));
  back.type('#codeInput', host.roomId);
  back.click('#btnJoin');
  await until('le pregunta', () => back.visible('#askModal'));
  back.click('#btnAskYes');
  await until('entra', () => back.view() === 'game' && back.visible('#startCard') !== null && !back.$('#startCard').classList.contains('hidden'));
  assert.match(back.text('#startHint'), /Ya salieron 3 balotas/);

  // Apostando y sin plata, la ronda se mira: no hay número «tuyo» que tocar.
  const other = await h.createRoom('Eva', { cards: 1 });
  const luis = await h.joinRoom(other.roomId, 'Luis');
  const page = track(await h.joinWithPage(other.roomId, '🦄Sofi'));
  assert.equal(page.$$('#playerList .avatar').at(-1).firstChild.textContent, '🦄', 'la letra del círculo no sale partida');
  await other.send('setPot', { on: true, price: 1000, buyIn: 5000 });
  for (const pid of [other.pid, luis.pid]) await other.send('potCash', { pid, amount: 5000 });
  await other.send('startGame');
  await until('la ve', () => page.view() === 'game');
  assert.equal(page.text('#startHint'), 'Esta ronda la miras.');
});

// --- El servidor ---
test('en modo Libre, quien no eligió cartones antes de que ganaran ya no se lleva parte del premio', async () => {
  const host = await h.createRoom('Ana', { cards: 0 });
  const room = rooms.get(host.roomId);
  await host.send('setCards', { count: 1 });
  await host.send('setGameMode', { mode: 'esquinas' });
  await h.startManual(host);
  const page = track(await h.joinWithPage(host.roomId, 'Mateo'));
  await until('le piden cartones', () => page.visible('#latePick'));
  await h.winCorners(host, room, host);
  await until('ya no se los piden', () => !page.visible('#latePick') && page.visible('#boardPanel'));
  assert.match((await say(page, 'setCards', { count: 4 })).error, /próxima ronda/);
  assert.deepEqual(room.winners.esquinas.players.map((p) => p.name), ['Ana']);

  // «Otra ronda» empieza de una vez, y ahí sí los elige.
  assert.equal((await host.send('resetGame', { keepCards: true, start: true })).started, true);
  await until('otra vez se los piden', () => page.visible('#latePick'));
  page.click('#lateCardCount [data-count="2"]');
  await until('juega', () => page.$$('.bingo-card').length === 2);

  // Se acabaron las balotas sin que nadie ganara: tampoco se entra a esa.
  seat(room, 'Mateo').cards = [];
  room.remainingBalls = [];
  assert.match((await say(page, 'setCards', { count: 1 })).error, /ya se acabó/);
  assert.equal(seat(room, 'Mateo').cards.length, 0);
});

test('quien llevaba rato sin estar vuelve con los cartones que se fijaron, aunque los demás ya se fueran', async () => {
  h.TIMING.away = 60;
  const host = await h.createRoom('Ana', { cards: 2 });
  const beto = await h.joinRoom(host.roomId, 'Beto');
  const room = rooms.get(host.roomId);
  beto.socket.disconnect();
  await until('sale de la lista', () => room.away.size === 1);
  await host.send('setCardsPerPlayer', { count: 4 });
  await host.send('leaveRoom');
  const back = await h.client();
  assert.equal((await back.send('rejoinRoom', { roomId: host.roomId, key: beto.key })).ok, true);
  assert.equal(seat(room, 'Beto').cards.length, 4);
});

test('si se fueron todos al terminar la ronda, quien llega solo puede empezar otra', async () => {
  const grace = h.TIMING.hostGrace;
  h.TIMING.hostGrace = 20;
  try {
    const host = await h.createRoom('Ana', { cards: 1 });
    await host.send('setGameMode', { mode: 'esquinas' });
    const room = rooms.get(host.roomId);
    await h.startManual(host);
    await h.winCorners(host, room, host);
    host.socket.disconnect();
    await until('se le deja de esperar', () => !seat(room, 'Ana').online && !room.hostTimer);
    const page = track(await h.joinWithPage(room.id, 'Luis'));
    assert.equal(seat(room, 'Luis').spectator, true, 'esa ronda ya se ganó');
    await until('le toca dirigir', () => page.inside.state.isHost && page.visible('#btnNext'));
    page.click('#btnNext');
    await until('juega', () => room.state === 'playing' && seat(room, 'Luis').cards.length === 1 && !seat(room, 'Luis').spectator);
    const again = await h.client();
    assert.equal((await again.send('rejoinRoom', { roomId: room.id, key: host.key })).isHost, true, 'Ana, que la creó, lo recupera');
  } finally { h.TIMING.hostGrace = grace; }
});

test('quien vuelve a la sala de espera no trae marcas de una ronda que ya pasó', async () => {
  const host = await h.createRoom('Ana', { cards: 1 });
  const luis = await h.joinRoom(host.roomId, 'Luis');
  const room = rooms.get(host.roomId);
  await h.startManual(host);
  await h.draw(host, room, h.numsOf(seat(room, 'Luis').cards[0], [0]));
  await h.mark(luis, 0);
  luis.socket.disconnect();
  await until('no está', () => !seat(room, 'Luis').online);
  h.TIMING.away = 20;
  await sleep(40);
  await host.send('resetGame', { keepCards: true });
  assert.equal(room.away.size, 1);
  const back = await h.client();
  assert.equal((await back.send('rejoinRoom', { roomId: room.id, key: luis.key })).ok, true);
  assert.deepEqual(seat(room, 'Luis').marked.map((m) => m.size), [0]);
});

test('y si los demás se fueron en plena ronda, llega tarde a ella: no juega con los de antes', async () => {
  h.TIMING.away = 60;
  for (const betting of [false, true]) {
    const host = await h.createRoom('Ana', { cards: 1 });
    const beto = await h.joinRoom(host.roomId, 'Beto');
    const luis = await h.joinRoom(host.roomId, 'Luis');
    const room = rooms.get(host.roomId);
    const [before] = seat(room, 'Beto').cards;
    beto.socket.disconnect();
    await until('sale de la lista', () => room.away.size === 1);
    if (betting) {
      await host.send('setPot', { on: true, price: 1000, buyIn: 5000 });
      await luis.send('potSent');
      await host.send('potConfirm', { pid: luis.pid, amount: 5000 });
    }
    await h.startManual(host);
    assert.equal(room.state, 'playing');
    await h.draw(host, room, before.cells.filter((c) => !c.free).slice(0, 3).map((c) => c.num));
    await luis.send('leaveRoom');
    await host.send('leaveRoom');
    const back = await h.client();
    assert.equal((await back.send('rejoinRoom', { roomId: host.roomId, key: beto.key })).ok, true);
    const now = seat(room, 'Beto');
    if (betting) {
      assert.deepEqual([now.spectator, now.cards.length], [true, 0], 'sin pagar, mira');
      continue;
    }
    assert.notEqual(now.cards[0].id, before.id);
    now.cards[0].cells.forEach((c, i) => assert.equal(now.marked[0].has(i), room.calledNumbers.includes(c.num), 'lo que ya salió le llega marcado'));
  }
});

test('un pago ya hecho no vuelve a salir si se sigue jugando y se cierran otra vez las cuentas', async () => {
  const host = await h.createRoom('Ana', { cards: 1 });
  const beto = await h.joinRoom(host.roomId, 'Beto');
  const { pid } = beto;
  const pass = async (amount) => { await beto.send('potSent', { amount }); await host.send('potConfirm', { pid, amount }); };
  const account = () => { const a = rooms.get(host.roomId).pot.accounts.get(pid); return [a.balance, a.sent, a.took]; };
  await host.send('setPot', { on: true, price: 1000, buyIn: 10000 });
  await pass(10000);
  await host.send('potClose', {});
  await host.send('potPaid', { pid });
  assert.deepEqual(account(), [0, 10000, 0]);
  await host.send('potClose', { on: false }); // «Seguir jugando»
  await pass(5000);
  await host.send('potClose', {});
  await host.send('potPaid', { pid });
  assert.deepEqual(account(), [0, 5000, 10000], 'ahora solo se le pasó lo nuevo');
  await host.send('potPaid', { pid, on: false }); // «Enviado», para deshacerlo
  assert.deepEqual(account(), [5000, 0, 10000], 'y solo eso se deshace');
});

test('un enlace con algo de más lleva a su sala, y uno que no existe, a la portada', async () => {
  const go = async (path, headers) => {
    const r = await fetch(h.baseUrl() + path, { redirect: 'manual', headers });
    return r.status === 302 ? r.headers.get('location') : r.status;
  };
  assert.equal(await go('/F4K7'), 200);
  for (const path of ['/F4K7/', '/F4K7.', '/F4K7)', '/F4K7%20', '/F4K7%E2%80%9D']) assert.equal(await go(path), '/F4K7', path);
  for (const path of ['/F4K0', '/F4K', '/hola', '/%E0%A4%A']) assert.equal(await go(path), '/', path);
  assert.equal(await go('/audio/jorge/ball-99.mp3'), 404);
  assert.equal(await go('/server.js'), 404);
  assert.equal(await go('/hola', { accept: 'application/json' }), 404);
});

test('un mensaje mal formado no deja errores en el servidor: contesta que no', async () => {
  const errors = [];
  const listen = (e) => errors.push(e.message);
  process.on('uncaughtException', listen);
  const host = await h.createRoom('Ana', { cards: 1 });
  const odd = { toString: 1 };
  assert.equal((await host.send('checkSession', { roomId: host.roomId, key: odd })).ok, false);
  assert.equal((await host.send('chatSend', { text: odd })).ok, false);
  await h.startManual(host);
  assert.equal((await host.send('markCell', { cardIndex: odd, cellIndex: [odd] })).ok, false);
  assert.equal((await host.send('checkSession', { roomId: host.roomId, key: host.key })).ok, true);
  process.off('uncaughtException', listen);
  assert.deepEqual(errors, []);
});

test('quien vuelve solo y estaba mirando también puede dirigir, y salir después de mucho rato es salir', async () => {
  const host = await h.createRoom('Ana', { cards: 1 });
  await host.send('setGameMode', { mode: 'esquinas' });
  const room = rooms.get(host.roomId);
  await h.startManual(host);
  await h.winCorners(host, room, host);
  const luis = await h.joinRoom(room.id, 'Luis'); // la ronda ya se ganó: mira
  assert.equal(luis.spectator, true);
  luis.socket.disconnect();
  await until('Luis no está', () => !seat(room, 'Luis').online);
  host.socket.disconnect();
  await until('no queda nadie', () => !seat(room, 'Ana').online && !room.hostTimer);
  await sleep(30);
  const back = await h.client();
  const r = await back.send('rejoinRoom', { roomId: room.id, key: luis.key });
  assert.deepEqual([r.ok, r.isHost], [true, true]);

  // Las tres formas de entrar dicen qué hora es en el servidor: con eso se corrige el reloj del celular.
  for (const answer of [host, luis, r]) assert.ok(Math.abs(answer.clock - Date.now()) < 20000);

  // Ana lleva rato sin estar y dice «Salir» desde su celular, que apenas recupera la señal.
  h.TIMING.away = 20;
  room.ownerKey = luis.key; // (a quien dirige se le guarda el puesto)
  await back.send('resetGame', { keepCards: true });
  await until('Ana sale de la lista', () => room.away.has(host.key));
  const gone = await h.client();
  assert.equal((await gone.send('leaveRoom', { roomId: room.id, key: host.key })).ok, true);
  assert.equal(room.away.size, 0);
  assert.equal((await gone.send('checkSession', { roomId: room.id, key: host.key })).ok, false);
});

test('ningún botón de la sala se salta el aviso de «sin conexión»', () => {
  const { readFileSync } = require('node:fs');
  // Los que se pueden mandar sin pasar por `act`: entrar, volver y salir, los que ya avisan por su cuenta
  // (chat, marcas) y los que da igual que se pierdan (una reacción, pedir una imagen).
  const free = ['rejoinRoom', 'checkSession', 'createRoom', 'joinRoom', 'leaveRoom', 'react', 'markCell', 'chatSend', 'claimCancel', 'getPotQr', 'potQrBack'];
  const direct = ['app.js', 'pozo.js', 'pozo-qr.js', 'puesto.js'].flatMap((f) => [...readFileSync(`${__dirname}/../public/${f}`, 'utf8').matchAll(/\.emit\('(\w+)'/g)].map((m) => m[1]));
  assert.ok(direct.length > 8);
  assert.deepEqual(direct.filter((e) => !free.includes(e)), []);
});
