// La TV (/tv): muestra la sala y canta, sin contar como jugador. Se maneja desde los celulares.
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers.js');

let opened = [];
const track = (p) => { opened.push(p); return p; };
before(h.start);
after(h.stop);
afterEach(() => {
  const errors = opened.flatMap((p) => p.errors);
  opened = [];
  assert.deepEqual(errors, [], 'la página no debe lanzar errores');
});

const find = (room, name) => [...room.players.values()].find((p) => p.name === name);
const CORNERS = [0, 4, 20, 24];

// TV con sonido, y la familia ya adentro de su sala. Dirige el primero.
async function family(names, { mode = 'esquinas', cards = 1, start = true, seconds = () => 0.05 } = {}) {
  const log = [];
  const tv = track(await h.openTv({ sound: { log, seconds } }));
  const room = tv.room();
  const all = [];
  for (const name of names) {
    const c = await h.client();
    all.push(Object.assign(c, await c.send('joinRoom', { roomId: room.id, name, cards })));
  }
  const [host] = all;
  await host.send('setGameMode', { mode });
  if (start) {
    await h.startManual(host);
    await h.until('la TV pasa a la partida', () => tv.scene() === 's3');
  }
  const spoken = () => log.filter((x) => !/^(fin|corte) /.test(x));
  // Sale una balota y se espera a que caiga en la TV.
  const next = async (...nums) => {
    await h.draw(host, room, nums);
    await h.until('cae en la TV', () => tv.text('#cnt') === String(room.calledNumbers.length));
  };
  return { tv, room, all, host, log, spoken, next };
}
const winWith = async ({ host, room, next }, c) => {
  const card = [...room.players.values()].find((p) => p.key === c.key).cards[0];
  await next(...h.numsOf(card, CORNERS));
  for (const i of CORNERS) await h.mark(c, i);
  await h.until('gana', () => host.winners.length > 0);
};

// ---------------------------------------------------------------------------
// Servidor
// ---------------------------------------------------------------------------
test('la TV abre su sala, no cuenta como jugador y dirige el primero que entra', async () => {
  const tv = await h.screen();
  await h.until('le llega su sala', () => tv.room);
  assert.deepEqual([tv.room.id, tv.room.players.length, tv.room.screens, tv.room.tvVoice], [tv.roomId, 0, 1, true]);
  assert.equal((await tv.send('startGame')).ok, false, 'la TV no dirige');
  assert.equal((await tv.send('kickPlayer', {})).ok, false);

  const ana = await h.client();
  const resp = await ana.send('joinRoom', { roomId: tv.roomId, name: 'Ana', voice: 'dalia', cards: 2 });
  assert.equal(resp.isHost, true);
  const room = h.rooms.get(tv.roomId);
  assert.deepEqual([room.voice, room.cardsPerPlayer], ['dalia', 2], 'con lo que ese celular recuerda');
  const luis = await h.client();
  assert.equal((await luis.send('joinRoom', { roomId: tv.roomId, name: 'Luis', voice: 'elena', cards: 4 })).isHost, false);
  assert.deepEqual([room.voice, room.cardsPerPlayer], ['dalia', 2], 'los demás no lo cambian');
  await h.until('la TV los ve', () => tv.room.players.length === 2);
  assert.equal((await ana.send('startGame')).ok, true, 'a la TV no le faltan cartones');
});

test('si se van todos, la TV queda esperando con el mismo código; sin TV, la sala se borra', async () => {
  const tv = await h.screen();
  const ana = await h.joinRoom(tv.roomId, 'Ana');
  await ana.send('setGameMode', { mode: 'x' });
  await ana.send('setCards', { count: 1 });
  await ana.send('startGame');
  await ana.send('leaveRoom');
  const room = h.rooms.get(tv.roomId);
  await h.until('queda vacía', () => tv.room.players.length === 0 && tv.room.state === 'lobby');
  assert.deepEqual([room.autoDraw, room.gameMode, room.hostKey, room.calledNumbers.length], [false, 'linea-completa', null, 0]);
  assert.equal((await h.joinRoom(tv.roomId, 'Luis')).isHost, true, 'dirige el siguiente que entre');

  const sola = await h.createRoom('Rosa');
  await sola.send('leaveRoom');
  assert.equal(h.rooms.has(sola.roomId), false);
});

test('una sala abandonada se limpia: con TV vuelve a empezar, sin TV se borra', async (t) => {
  const keep = h.TIMING.cleanup;
  h.TIMING.cleanup = 80;
  t.after(() => { h.TIMING.cleanup = keep; });
  const tv = await h.screen();
  const ana = await h.joinRoom(tv.roomId, 'Ana');
  await ana.send('setCards', { count: 1 });
  await ana.send('startGame');
  ana.socket.disconnect(); // apagó el celular: la partida no sigue sola para la TV
  const room = h.rooms.get(tv.roomId);
  await h.until('se detiene', () => !room.autoDraw);
  await h.until('vuelve a empezar', () => tv.room.players.length === 0 && tv.room.state === 'lobby');
  await h.sleep(150);
  assert.equal(h.rooms.has(tv.roomId), true, 'mientras la TV siga ahí');
  tv.socket.disconnect();
  await h.until('se borra', () => !h.rooms.has(tv.roomId));
});

test('la TV vuelve a su sala tras un corte; si ya no existe, abre otra', async () => {
  const tv = await h.screen();
  const ana = await h.joinRoom(tv.roomId, 'Ana');
  await h.until('hay TV', () => ana.room.tvVoice);
  tv.socket.disconnect();
  await h.until('se sabe que no está', () => ana.room.screens === 0 && !ana.room.tvVoice);
  const again = await h.screen({ roomId: tv.roomId, key: tv.key, voice: false });
  assert.deepEqual([again.roomId, again.key], [tv.roomId, tv.key]);
  await h.until('volvió, sin sonido', () => ana.room.screens === 1 && !ana.room.tvVoice);
  again.socket.emit('screenVoice', { voice: true });
  await h.until('le volvió el sonido', () => ana.room.tvVoice);
  assert.equal(h.rooms.get(tv.roomId).screens.size, 1, 'es la misma TV, no otra');

  const lost = await h.screen({ roomId: 'ZZZZ', key: 'x' });
  assert.equal(h.rooms.has(lost.roomId), true);
  const sneaky = await h.screen({ roomId: tv.roomId, key: 'otra' });
  assert.notEqual(sneaky.roomId, tv.roomId, 'sin la clave no se mete en una sala ajena');
});

test('el cantor pasa su sala a la TV con el código, y la puede quitar', async () => {
  const ana = await h.createRoom('Ana', { cards: 1 });
  const luis = await h.joinRoom(ana.roomId, 'Luis');
  const tv = await h.screen();
  const own = tv.roomId;
  const attach = (c, code) => c.send('attachScreen', { code });
  assert.match((await attach(luis, own)).error, /Solo el cantor/);
  assert.match((await attach(ana, 'ZZZZ')).error, /No encontramos esa TV/);
  assert.match((await attach(ana, ana.roomId)).error, /código de tu sala/);
  assert.equal((await attach(ana, ` ${own.toLowerCase()} `)).ok, true, 'sirve en minúsculas');
  assert.equal(h.rooms.has(own), false, 'la que tenía ya no hace falta');
  await h.until('la TV muestra la de Ana', () => tv.room.id === ana.roomId && tv.moved.roomId === ana.roomId);
  assert.match((await attach(ana, ana.roomId)).error, /ya muestra esta sala/);
  await ana.send('startGame');
  await h.until('y la sigue', () => tv.room.state === 'playing');

  assert.match((await luis.send('detachScreens')).error, /Solo el cantor/);
  assert.equal((await ana.send('detachScreens')).ok, true);
  await h.until('vuelve a tener una propia', () => tv.room.id !== ana.roomId && tv.room.players.length === 0);
  assert.equal(ana.room.screens, 0);

  await h.joinRoom(tv.room.id, 'Eva');
  assert.match((await attach(ana, tv.room.id)).error, /ya hay gente/);
});

test('/tv lleva el estilo adentro y la versión en sus recursos', async () => {
  const res = await fetch(`${h.baseUrl()}/tv`);
  const html = await res.text();
  assert.equal(res.status, 200);
  assert.match(html, /<style>[^<]*\.tray/);
  assert.match(html, /tv\.min\.js\?v=[a-z0-9]+"/);
  assert.doesNotMatch(html, /__V__|app\.min\.js/);
  assert.equal((await fetch(`${h.baseUrl()}/tv/`)).url, `${h.baseUrl()}/tv`);
  assert.equal((await fetch(`${h.baseUrl()}/tv.min.js`)).status, 200);
});

test('la página de la TV no usa nada que un navegador de 2019 no tenga', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '../public', f), 'utf8');
  for (const f of ['tv.min.js', 'vendor/qrcode.min.js']) {
    const js = read(f).replace(/"(?:[^"\\]|\\.)*"/g, '""');
    assert.doesNotMatch(js, /\?\?|\?\.[a-zA-Z_$([]/, `${f}: sin ?. ni ??`);
    assert.doesNotMatch(js, /\.(flatMap|flat|fromEntries|matchAll|replaceAll|allSettled|replaceChildren|at)\(|globalThis|structuredClone/, f);
  }
  const css = read('tv.min.css');
  assert.doesNotMatch(css, /inset:|clamp\(|[^-a-z]m(in|ax)\(|[^-]gap:|:is\(|:where\(|:has\(|[{;]aspect-ratio|dvh|svh|@layer|@container|color-mix/);
});

// ---------------------------------------------------------------------------
// Pantalla
// ---------------------------------------------------------------------------
test('espera el OK del control; después muestra el código, el QR y quién va llegando', async () => {
  const tv = track(await h.openTv());
  assert.equal(tv.scene(), 's2');
  assert.equal(tv.$('#tooOld'), null, 'el aviso de navegador antiguo solo queda si el programa no corre');
  assert.equal(tv.$('#s2').classList.contains('vacia'), true);
  const code = tv.text('#code');
  assert.match(code, /^[A-Z2-9]{4}$/);
  await h.until('sale el QR', () => tv.$('#qr img'));
  assert.match(tv.text('#foot'), new RegExp(`Mostrar en una TV.*${code}`));

  const ana = await h.joinRoom(code, 'Ana <b>');
  await h.until('aparece', () => tv.$$('#fam li').length === 1);
  assert.equal(tv.$('#s2').classList.contains('vacia'), false);
  assert.match(tv.text('#fam li'), /Ana <b>Eligiendo…/);
  assert.match(tv.text('#foot'), /Ana <b> dirige y comienza el juego desde su celular/);
  await ana.send('setCards', { count: 2 });
  await h.until('ya eligió', () => /2 cartones/.test(tv.text('#fam li')));
  for (let i = 0; i < 24; i++) await h.joinRoom(code, `Primo ${i}`);
  await h.until('no caben todos', () => /\+5más/.test(tv.text('#fam li:last-child')));
  assert.equal(tv.$$('#fam li').length, 21);
  assert.equal(tv.text('#famT'), 'Ya están aquí25 jugadores');
});

test('sin presionar OK no se conecta ni abre salas', async () => {
  const before = h.rooms.size;
  const off = track(await h.openDom('/tv'));
  await h.sleep(200);
  assert.deepEqual([off.$('.scene.on').id, h.rooms.size], ['s1', before]);
  assert.equal(off.window.document.activeElement.id, 'go', 'el botón ya está enfocado para el control');
  const tv = track(await h.openTv());
  assert.equal(h.rooms.size, before + 1);
  tv.ok();
  tv.ok();
  await h.sleep(150);
  assert.equal(h.rooms.size, before + 1, 'más OK no abren más salas');
});

test('la partida: la balota gira, cae en su hueco y se canta solo letra y número', async () => {
  const g = await family(['Ana', 'Luis'], { mode: 'linea-completa' });
  const { tv, spoken, next, host, room } = g;
  await h.until('dice la frase de inicio', () => spoken().includes('intro'));
  assert.deepEqual([tv.text('#cnt'), tv.text('#g1'), tv.text('#g2')], ['0', 'Primero se juega:', 'Línea']);
  assert.equal(tv.$$('#tray .hole').length, 75);
  await h.draw(host, room, [30]);
  await h.until('gira', () => tv.$('#now .spin'));
  assert.equal(tv.text('#cnt'), '0', 'no se adelanta el número');
  await h.until('cae', () => tv.text('#cnt') === '1');
  assert.equal(tv.text('#now'), 'I30');
  assert.equal(tv.text('#tray .last'), '30');
  await next(7);
  await next(61);
  assert.deepEqual(tv.$$('#prev .ball').map((b) => b.textContent), ['7', '30']);
  assert.deepEqual(tv.$$('#tray .ball').map((b) => b.textContent), ['7', '30', '61']);
  await h.until('las cantó', () => spoken().length === 4);
  assert.deepEqual(spoken(), ['intro', 'ball-30', 'ball-7', 'ball-61']);
  assert.equal(tv.text('#gameRoom'), `Sala ${room.id}`);
});

test('a quien le falta uno se ve en grande y la voz avisa; al ganar cambia toda la pantalla', async () => {
  const g = await family(['Ana', 'Freddy']);
  const { tv, room, all, spoken, next, host } = g;
  const card = find(room, 'Freddy').cards[0];
  const nums = h.numsOf(card, CORNERS);
  await next(...nums.slice(0, 3));
  for (const i of CORNERS.slice(0, 3)) await h.mark(all[1], i);
  await h.until('sale el aviso', () => tv.text('#g2') === '¡A Freddy le falta 1!');
  assert.equal(tv.text('#g1'), 'Se juega: 4 esquinas');
  assert.match(tv.text('#table .near'), /¡Falta 1!/);
  await h.until('lo dice', () => spoken().some((x) => /^casi-/.test(x)));

  await h.draw(host, room, [nums[3]]);
  await h.until('gira', () => tv.$('#now .spin'));
  await h.mark(all[1], CORNERS[3]); // marca antes de que caiga: la TV no adelanta el final
  await h.until('ya ganó', () => host.winners.length === 1);
  assert.equal(tv.scene(), 's3');
  await h.until('cae y lo celebra', () => tv.scene() === 's4');
  assert.equal(tv.text('#who'), '¡Ganó Freddy!');
  const letter = 'BINGO'[Math.floor((nums[3] - 1) / 15)];
  assert.equal(tv.text('#how'), `Completó las cuatro esquinas con ${letter} ${nums[3]}, en la balota 4.`);
  assert.deepEqual(tv.$$('#card .m').map((c) => Number(c.textContent)), nums);
  assert.equal(tv.text('#card .hit'), String(nums[3]));
  assert.equal(tv.text('#next'), 'Ana empieza la otra ronda desde su celular.');
  await h.until('lo canta con su nombre', () => spoken().includes('gano-fredi'));
  assert.deepEqual(spoken().slice(-2), ['gana-bingo', 'gano-fredi']);

  let lobby = 0;
  new tv.window.MutationObserver((records) => { lobby += records.filter((x) => /\bon\b/.test(x.oldValue)).length; })
    .observe(tv.$('#s2'), { attributes: true, attributeFilter: ['class'], attributeOldValue: true });
  await host.send('resetGame', { keepCards: true, start: true });
  await h.until('otra ronda', () => tv.scene() === 's3' && tv.text('#cnt') === '0');
  assert.equal(lobby, 0, 'sin pasar un instante por la sala de espera');
  assert.equal(tv.$$('#table .near').length, 0);
  assert.match(tv.text('#table'), /Freddy/);
});

test('el premio intermedio se celebra y la partida sigue con la próxima balota', async () => {
  const g = await family(['Ana', 'Luis'], { mode: 'linea-completa' });
  const { tv, room, all, next } = g;
  const nums = h.numsOf(find(room, 'Luis').cards[0], [0, 1, 2, 3, 4]);
  await next(...nums);
  for (let i = 0; i < 5; i++) await h.mark(all[1], i);
  await h.until('se celebra', () => tv.scene() === 's4');
  assert.match(tv.text('#how'), /^Completó una línea con [BINGO] \d+, en la balota \d\.$/);
  assert.equal(tv.text('#next'), 'Ya sigue el otro premio: Cartón lleno.');
  await next(room.remainingBalls[0]);
  assert.equal(tv.scene(), 's3');
  assert.deepEqual([tv.text('#g1'), tv.text('#g2')], ['La línea la ganó Luis. Ahora se juega:', 'Cartón lleno']);
});

test('con empate los nombra a todos y muestra los cartones por turnos', async () => {
  const g = await family(['Ana', 'Luis']);
  const { tv, room, all, next } = g;
  const card = find(room, 'Ana').cards[0];
  find(room, 'Luis').cards = [card];
  await next(...h.numsOf(card, CORNERS));
  for (const c of all) for (const i of CORNERS) await h.mark(c, i);
  await h.until('los dos', () => tv.text('#who') === '¡Ganaron Ana y Luis!');
  assert.equal(tv.text('#how'), 'Completaron las cuatro esquinas en la balota 4.');
  assert.equal(tv.text('#whose'), 'Cartón de Ana');
  await h.until('sigue el de Luis', () => tv.text('#whose') === 'Cartón de Luis');
});

test('tras un corte se pone al día sin repetir balotas ni volver a cantar', async () => {
  const g = await family(['Ana']);
  const { tv, room, spoken, next, host } = g;
  await next(9);
  await h.until('la cantó', () => spoken().includes('ball-9'));
  const said = spoken().length;
  room.screens.forEach((s) => h.kick(s.id));
  await h.until('avisa', () => tv.$('#alert').classList.contains('on'));
  await h.draw(host, room, [40, 71]);
  await h.until('vuelve', () => !tv.$('#alert').classList.contains('on') && tv.text('#cnt') === '3');
  assert.equal(tv.text('#now'), 'O71');
  assert.equal(tv.text('#code'), room.id);
  await h.sleep(300);
  assert.equal(spoken().length, said);
  await next(22);
  await h.until('sigue cantando', () => spoken().includes('ball-22'));
});

test('una reacción vuela en la TV con el nombre de quien la mandó', async () => {
  const { tv, all } = await family(['Ana', 'Luis']);
  await all[1].send('react', { emoji: '😂' });
  await h.until('vuela', () => tv.$('#s3 .fly'));
  assert.equal(tv.text('.fly'), '😂Luis');
});

// ---------------------------------------------------------------------------
// El celular del cantor con una TV
// ---------------------------------------------------------------------------
test('desde el celular se conecta la TV: canta ella y el celular se calla, hasta que se vaya', async () => {
  const log = [];
  const phone = track(await h.openPage('/', { name: 'Ana', sound: { log, seconds: () => 0.05 } }));
  phone.click('#btnShowCreate');
  phone.click('#btnCreate');
  await h.until('crea su sala', () => phone.view() === 'lobby');
  const tvLog = [];
  const tv = track(await h.openTv({ sound: { log: tvLog, seconds: () => 0.05 } }));
  phone.click('#btnTvLobby');
  assert.equal(phone.visible('#tvModal'), true);
  assert.match(phone.text('#tvUrl'), /^127\.0\.0\.1:\d+\/tv$|\/tv$/);
  const submit = () => phone.$('#tvForm').dispatchEvent(new phone.window.Event('submit', { bubbles: true, cancelable: true }));
  phone.type('#tvCode', 'ZZZZ');
  submit();
  await h.until('dice que no está', () => /No encontramos esa TV/.test(phone.text('#tvError')));
  phone.type('#tvCode', tv.text('#code').toLowerCase());
  submit();
  await h.until('se conecta', () => !phone.visible('#tvModal') && phone.text('#tvLobbyText') === 'TV conectada');
  await h.until('la TV muestra su sala', () => tv.text('#code') === phone.text('#lobbyCode'));
  assert.equal(phone.$('#soundBox .active').dataset.sound, 'efectos');
  assert.match(phone.text('#soundBox .sound-note'), /La voz sale por la TV/);

  const room = tv.room();
  // Si se le va el internet, vuelve a la sala de Ana y no a una nueva.
  room.screens.forEach((s) => h.kick(s.id));
  await h.until('se cae', () => tv.$('#alert').classList.contains('on'));
  await h.until('vuelve', () => !tv.$('#alert').classList.contains('on') && phone.inside.state.room.tvVoice);
  assert.equal(tv.text('#code'), room.id);
  phone.click('#btnStart');
  await h.until('empiezan los dos', () => phone.view() === 'game' && tv.scene() === 's3');
  await h.pausePage(phone);
  const draw = async (n) => { room.remainingBalls = room.remainingBalls.filter((x) => x !== n).concat(n); await h.until('puede', () => !phone.$('#btnDraw').disabled && !phone.inside.state.spinning); phone.click('#btnDraw'); };
  await draw(30);
  await h.until('canta la TV', () => tvLog.includes('ball-30'));
  await h.until('cae en el celular', () => phone.text('#calledCount') === '1');
  await h.sleep(200);
  assert.deepEqual(log.filter((x) => !/^(fin|corte)/.test(x)), [], 'el celular no canta');

  room.screens.forEach((s) => { h.kick(s.id); });
  tv.window.close();
  await h.until('se entera', () => /la voz vuelve a este celular/.test(phone.text('#toast')));
  await draw(7);
  await h.until('ahora canta el celular', () => log.includes('ball-7'));
  assert.equal(phone.window.localStorage.getItem('bingoSonido'), null, 'sin cambiar lo que tenía elegido');
});

test('en plena partida se puede invitar a alguien más y conectar una TV', async () => {
  const host = await h.createRoom('Rosa', { cards: 1 });
  const page = track(await h.joinWithPage(host.roomId, 'Mateo'));
  await h.startManual(host);
  await h.until('empieza', () => page.view() === 'game');
  page.click('#btnShareGame');
  assert.equal(page.visible('#inviteModal'), true);
  assert.equal(page.text('#inviteCode'), host.roomId);
  assert.match(page.text('#inviteNote'), /puede jugar de una vez/);
  await h.until('sale el QR', () => page.$('#qrGameBox img'));
  assert.equal(page.visible('#btnTvGame'), false, 'la TV la conecta quien dirige');
  await host.send('leaveRoom');
  await h.until('ahora dirige Mateo', () => page.inside.state.isHost);
  page.click('#btnShareGame');
  page.click('#btnTvGame');
  assert.deepEqual([page.visible('#inviteModal'), page.visible('#tvModal')], [false, true]);
});
