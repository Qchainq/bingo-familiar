// La página real, en un navegador simulado, contra el servidor real.
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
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

const calledCell = (page) => page.$('.cell.called');
const nextBall = (page, n) => h.until(`se revela la balota ${n}`, () => page.text('#calledCount') === String(n));

// Partida en marcha con un cantor sin pantalla y un jugador con la página abierta.
async function playing(name = 'Mateo', cards = 1) {
  const host = await h.createRoom('Rosa');
  await host.send('setCards', { count: 1 });
  const page = track(await h.joinWithPage(host.roomId, name));
  page.click(`#cardCount [data-count="${cards}"]`);
  await h.until('cartones guardados', () => /Listo/.test(page.text('#cardsSaved')));
  await h.startManual(host);
  await h.until('empieza la partida', () => page.view() === 'game' && page.$$('.cell').length === 25 * cards);
  const room = h.rooms.get(host.roomId);
  const me = [...room.players.values()].find((p) => p.name === name);
  return { host, page, room, me };
}

test('doble toque: la casilla queda marcada', async () => {
  const { host, page, room, me } = await playing();
  await h.draw(host, room, [me.cards[0].cells[7].num]);
  const cell = await h.until('la casilla se habilita', () => calledCell(page));
  cell.click();
  cell.click();
  await h.until('queda marcada', () => cell.classList.contains('marked'));
  await h.sleep(150);
  assert.equal(me.marked[0].has(7), true);
  assert.equal(cell.classList.contains('marked'), true);
  assert.equal(cell.getAttribute('aria-pressed'), 'true');
});

test('un aviso de la sala en pleno toque no cambia las casillas de sitio ni pierde el toque', async () => {
  const { host, page, room, me } = await playing('Mateo', 4);
  await h.draw(host, room, [me.cards[0].cells[3].num]);
  const cell = await h.until('la casilla se habilita', () => calledCell(page));
  const before = page.$$('.cell');
  await h.joinRoom(host.roomId, 'Tía Eva');
  await h.until('la página se entera', () => /Tía Eva/.test(page.text('.info-players')));
  assert.ok(page.$$('.cell').every((c, i) => c === before[i]), 'son los mismos elementos');
  cell.click();
  await h.until('el toque llega', () => me.marked[0].has(3));
});

test('el enlace nuevo gana a la sala guardada, y se puede volver a la anterior', async () => {
  const old = await h.createRoom('Rosa');
  const mine = await h.joinRoom(old.roomId, 'Mateo');
  mine.socket.disconnect();
  const invite = await h.createRoom('Hernán');
  const session = { roomId: old.roomId, key: mine.key, name: 'Mateo', directOnly: false };

  const page = track(await h.openPage(`/?room=${invite.roomId}`, { session }));
  await h.until('ofrece volver', () => page.visible('#btnResume'));
  assert.equal(page.view(), 'home');
  assert.equal(page.$('#codeInput').value, invite.roomId);
  assert.match(page.text('#btnResume'), new RegExp(old.roomId));
  page.click('#btnJoin');
  await h.until('entra a la sala del enlace', () => page.view() === 'lobby');
  assert.equal(page.text('#lobbyCode'), invite.roomId);
  assert.equal(page.window.location.search, '', 'al recargar no vuelve a la invitación');

  const back = track(await h.openPage(`/?room=${invite.roomId}`, { session }));
  await h.until('ofrece volver', () => back.visible('#btnResume'));
  back.click('#btnResume');
  await h.until('vuelve a la sala anterior', () => back.view() === 'lobby');
  assert.equal(back.text('#lobbyCode'), old.roomId);
});

test('al recargar se vuelve solo a la sala', async () => {
  const { page, room, me } = await playing();
  const session = page.session();
  page.window.close();
  await h.until('queda desconectado', () => !me.online);
  const again = track(await h.openPage('/', { session }));
  await h.until('vuelve a la partida', () => again.view() === 'game' && again.$$('.cell').length === 25);
  assert.equal(again.text('#gameCode'), room.id);
});

test('el espectador ve la balota actual, las anteriores y el tablero', async () => {
  const { host, room } = await playing();
  await h.draw(host, room, [5, 20, 72]);
  const page = track(await h.joinWithPage(host.roomId, 'Tía Eva'));
  await h.until('ve la balota', () => page.text('#currentBall') === 'O72');
  assert.equal(page.view(), 'game');
  assert.equal(page.visible('#boardPanel'), true);
  assert.equal(page.visible('#playerPanel'), false);
  assert.deepEqual(page.$$('#recentBalls .ball').map((b) => b.textContent), ['72', '20', '5']);
  assert.deepEqual(page.$$('#board .on').map((b) => b.textContent), ['5', '20', '72']);
  await h.draw(host, room, [33]);
  await h.until('ve la siguiente', () => page.text('#currentBall') === 'N33' && page.$$('#board .on').length === 4);
});

test('el cartel de ¡LÍNEA! se quita solo al salir la siguiente balota', async () => {
  const { host, page, room, me } = await playing();
  const row = [0, 1, 2, 3, 4];
  await h.draw(host, room, h.numsOf(me.cards[0], row));
  await h.until('se habilitan las cinco', () => page.$$('.cell.called').length === 5);
  page.$$('.cell.called').forEach((c) => c.click());
  await h.until('sale el cartel', () => page.visible('#winOverlay'));
  assert.equal(page.text('#winTitle'), '¡LÍNEA!');
  await h.until('queda en la franja', () => /Línea: Mateo/.test(page.text('#winnerStrip')));
  await h.draw(host, room, [me.cards[0].cells[5].num]);
  await h.until('se quita el cartel', () => !page.visible('#winOverlay'));
});

test('el empate se anuncia con los dos nombres', async () => {
  const { host, page, room, me } = await playing();
  const hostPlayer = [...room.players.values()][0];
  hostPlayer.cards = me.cards;
  const row = [0, 1, 2, 3, 4];
  await h.draw(host, room, h.numsOf(me.cards[0], row));
  for (const i of row) await h.mark(host, i);
  await h.until('se habilitan las cinco', () => page.$$('.cell.called').length === 5);
  page.$$('.cell.called').forEach((c) => c.click());
  await h.until('se anuncia', () => page.text('#winText') === 'Premio compartido: Rosa y Mateo');
  assert.equal(page.text('#winTitle'), '¡LÍNEA! ¡EMPATE!');
  assert.equal(page.text('#winName'), '¡Ganaste!');
});

test('la confirmación de cartones no se borra cuando entra alguien', async () => {
  const host = await h.createRoom('Rosa');
  await host.send('setCards', { count: 1 });
  const page = track(await h.joinWithPage(host.roomId, 'Mateo'));
  page.click('#cardCount [data-count="3"]');
  await h.until('se confirma', () => page.text('#cardsSaved') === 'Listo: juegas con 3 cartones.');
  await h.joinRoom(host.roomId, 'Tía Eva');
  await h.until('aparece en la lista', () => /Tía Eva/.test(page.text('#playerList')));
  assert.equal(page.text('#cardsSaved'), 'Listo: juegas con 3 cartones.');
  assert.equal(page.$('#cardCount .active').dataset.count, '3');
  // El cantor que también juega sale en la lista y en la cuenta.
  assert.match(page.text('#playerList'), /Rosa/);
  assert.equal(page.text('#playerCount'), '3');
});

test('quien llega con el cantor caído ve los controles de cantor', async () => {
  const host = await h.createRoom('Rosa');
  host.socket.disconnect();
  await h.until('Rosa queda desconectada', () => ![...h.rooms.get(host.roomId).players.values()][0].online);
  const page = track(await h.joinWithPage(host.roomId, 'Mateo'));
  await h.until('puede comenzar', () => page.visible('#btnStart'));
  assert.equal(page.$$('#modeSelect .mode-opt').length, 7);
  assert.doesNotMatch(page.text('#lobbyReady'), /Esperando a que el cantor/);
});

test('ronda completa desde la página del cantor: crear, jugar y otra ronda', async () => {
  const page = track(await h.openPage('/', { name: 'Lucía' }));
  page.click('#btnShowCreate');
  page.click('#btnCreate');
  await h.until('entra a su sala', () => page.view() === 'lobby');
  const code = page.text('#lobbyCode');
  page.click('#sharedCount [data-count="0"]'); // libre: cada quien elige los suyos
  await h.until('puede elegir los suyos', () => page.visible('#cardCount'));
  const ana = await h.joinRoom(code, 'Ana');
  page.click('#cardCount [data-count="2"]');
  await h.until('avisa quién falta', () => page.text('#lobbyReady') === 'Faltan cartones: Ana');
  await ana.send('setCards', { count: 1 });
  await h.until('todos listos', () => page.text('#lobbyReady') === '2 jugadores listos');
  page.click('#modeSelect [data-mode="esquinas"]');
  await h.until('cambia el modo', () => page.$('#modeSelect .active').dataset.mode === 'esquinas');
  page.click('#btnStart');
  await h.until('empieza', () => page.view() === 'game' && page.$$('.cell').length === 50);
  page.click('#btnAuto'); // a mano
  await h.until('puede sacarlas', () => !page.$('#btnDraw').disabled);
  page.click('#btnDraw');
  await nextBall(page, 1);
  page.click('#btnReset');
  page.click('#btnConfirmKeep');
  await h.until('vuelve a la sala', () => page.view() === 'lobby');
  await h.until('conserva los cartones', () => /Se conservan/.test(page.text('#cardsSaved')));
  assert.equal(page.$('#cardCount .active').dataset.count, '2');
});

test('al comenzar las balotas salen solas; "Pausa" pasa a manual y "Auto" las suelta otra vez', async () => {
  h.TIMING.firstBall = 300;
  h.AUTO_SPEEDS.normal = [2000, 2000];
  const page = track(await h.openPage('/', { name: 'Lucía' }));
  page.click('#btnShowCreate');
  page.click('#btnCreate');
  await h.until('entra a su sala', () => page.view() === 'lobby');
  const room = h.rooms.get(page.text('#lobbyCode'));
  page.click('#btnStart');
  await h.until('empieza', () => page.view() === 'game');
  assert.equal(page.text('.recent-empty'), 'Ya sale la primera…');
  assert.equal(page.text('#btnAuto .short'), 'Pausa');
  await nextBall(page, 1);
  await nextBall(page, 2); // sin que nadie toque nada

  page.click('#btnAuto');
  page.click('#btnAuto'); // doble toque sin querer
  await h.until('queda en manual', () => !room.autoDraw && !page.$('#btnDraw').disabled);
  assert.match(page.text('#toast'), /En pausa/);
  assert.equal(page.text('#btnAuto .short'), 'Auto');
  const count = room.calledNumbers.length;
  await h.sleep(2300);
  assert.equal(room.calledNumbers.length, count, 'en pausa no sale ninguna');
  page.click('#btnDraw');
  await h.until('sale la que pidió', () => room.calledNumbers.length === count + 1);
  page.click('#btnAuto');
  await h.until('vuelven a salir solas', () => room.calledNumbers.length === count + 2);
  h.TIMING.firstBall = 60000;
});

test('el cantor fija cuántos cartones lleva cada quien y a todos les llegan', async () => {
  const host = track(await h.openPage('/', { name: 'Lucía' }));
  host.click('#btnShowCreate');
  host.click('#btnCreate');
  await h.until('entra a su sala', () => host.view() === 'lobby');
  const player = track(await h.joinWithPage(host.text('#lobbyCode'), 'Mateo'));
  await h.until('sala nueva: uno para cada quien', () => player.text('#cardsSaved') === 'Juegas con 1 cartón, igual que todos.');

  host.click('#sharedCount [data-count="3"]');
  await h.until('al jugador le llegan 3', () => player.text('#cardsSaved') === 'Juegas con 3 cartones, igual que todos.');
  assert.equal(host.text('#cardsSaved'), 'Todos llevan 3 cartones, cada quien con números distintos.');
  assert.equal(host.$('#sharedCount .active').dataset.count, '3');
  assert.equal(host.visible('#cardCount'), false, 'el cantor tampoco elige aparte');
  assert.equal(player.visible('#cardCount'), false, 'el jugador no elige cantidad');
  assert.equal(player.visible('#sharedCount'), false, 'solo el cantor la cambia');
  assert.equal(host.text('#lobbyReady'), '2 jugadores listos');

  const me = [...h.rooms.get(host.text('#lobbyCode')).players.values()].find((p) => p.name === 'Mateo');
  const before = me.cards;
  player.click('#btnSwapCards');
  await h.until('recibe otros cartones', () => me.cards !== before);
  assert.equal(me.cards.length, 3, 'la misma cantidad');

  host.click('#btnStart');
  await h.until('ve sus 3 cartones', () => player.view() === 'game' && player.$$('.cell').length === 75);
  host.click('#btnReset');
  assert.equal(host.text('#confirmNewText'), 'Todos reciben 3 cartones con otros números.');
  host.click('#btnConfirmOk');
  await h.until('vuelven a la sala', () => player.view() === 'lobby' && host.view() === 'lobby');
  assert.equal(player.text('#cardsSaved'), 'Juegas con 3 cartones, igual que todos.');
});

test('quien solo dirige ve el tablero y no le piden cartones', async () => {
  const page = track(await h.openPage('/', { name: 'Lucía' }));
  page.click('#btnShowCreate');
  page.click('#roleSelect [data-play="false"]');
  page.click('#btnCreate');
  await h.until('entra a su sala', () => page.view() === 'lobby');
  assert.equal(page.visible('#sharedCount'), true, 'pero sí fija los de los demás');
  assert.equal(page.visible('#cardCount'), false);
  assert.equal(page.visible('#btnSwapCards'), false);
  await h.joinRoom(page.text('#lobbyCode'), 'Ana');
  await h.until('Ana lista', () => page.text('#lobbyReady') === '1 jugador listo');
  assert.equal(page.text('#playerCount'), '1');
  page.click('#btnStart');
  await h.until('ve el tablero', () => page.view() === 'game' && page.visible('#boardPanel'));
  assert.equal(page.$$('#board [data-n]').length, 75);
});

test('la versión se ve en la portada y avisa cuando hay una más nueva', async () => {
  const page = track(await h.openPage('/'));
  const version = require('../package.json').version;
  assert.match(page.text('.app-version'), new RegExp(`^Versión ${version.replaceAll('.', '\\.')} · abc1234`));
  page.window.__BINGO_V__ = 'version-vieja';
  page.window.loadServerInfo();
  await h.until('ofrece actualizar', () => page.$('.app-version').classList.contains('stale'));
  assert.match(page.text('.app-version'), /versión nueva/i);
});
