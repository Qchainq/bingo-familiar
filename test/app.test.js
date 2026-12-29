// La página real, en un navegador simulado, contra el servidor real.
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

// Todas las clases por las que pasa un elemento, aunque duren un instante.
function changes(page, el) {
  const list = [];
  new page.window.MutationObserver((all) => list.push(...all.map((m) => m.oldValue || '')))
    .observe(el, { attributes: true, attributeOldValue: true, attributeFilter: ['class'] });
  return list;
}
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

test('quien entra con la ronda ya ganada mira el tablero, y en la siguiente juega', async () => {
  const host = await h.createRoom('Rosa', { cards: 1 });
  await host.send('setGameMode', { mode: 'esquinas' });
  await h.startManual(host);
  const room = h.rooms.get(host.roomId);
  await h.winCorners(host, room, host);
  const balls = room.calledNumbers.slice();
  const page = track(await h.joinWithPage(host.roomId, 'Tía Eva'));
  await h.until('ve la balota', () => page.text('#currentBall').endsWith(String(balls[3])));
  assert.equal(page.view(), 'game');
  assert.equal(page.visible('#boardPanel'), true);
  assert.equal(page.visible('#playerPanel'), false);
  assert.equal(page.visible('#startCard'), false);
  assert.match(page.text('#boardNote'), /En la próxima ronda juegas/);
  assert.deepEqual(page.$$('#recentBalls .ball').map((b) => b.textContent), balls.slice().reverse().map(String));
  assert.deepEqual(page.$$('#board .on').map((b) => Number(b.textContent)), balls.slice().sort((a, b) => a - b));
  await host.send('resetGame', { keepCards: true, start: true });
  await h.until('ya juega', () => page.visible('#playerPanel') && page.$$('.cell').length === 25);
});

test('entrar con la partida empezada: recibe cartones, con lo que ya salió marcado, y juega', async () => {
  const { host, page: mateo, room } = await playing();
  await host.send('setCardsPerPlayer', { count: 1 }); // ya no se puede: sigue en modo Libre
  await h.draw(host, room, [5, 20, 72]);
  const page = track(await h.joinWithPage(host.roomId, 'Tía Eva'));
  await h.until('los demás se enteran', () => mateo.$('#toast') && /Tía Eva entró a la partida/.test(mateo.text('#toast')));
  assert.equal(page.view(), 'game');
  assert.equal(page.visible('#latePick'), true, 'en modo Libre elige cuántos');
  assert.equal(page.visible('#startCard'), false);
  page.click('#lateCardCount [data-count="2"]');
  await h.until('ya tiene sus cartones', () => page.$$('.bingo-card').length === 2);
  assert.equal(page.visible('#startCard') || !page.$('#startCard').classList.contains('hidden'), true, 'se le dice qué se juega');
  assert.equal(page.text('#startGoal'), 'Ahora se juega: Línea');
  assert.match(page.text('#startHint'), /salieron 3 balotas: las que tienes te llegan marcadas/);
  const called = page.$$('.cell.called');
  assert.ok(called.every((c) => c.classList.contains('marked')));
  assert.equal(called.length, page.$$('.cell').filter((c) => ['5', '20', '72'].includes(c.textContent)).length);

  const eva = [...room.players.values()].find((p) => p.name === 'Tía Eva');
  const idx = eva.cards[0].cells.findIndex((c, i) => !c.free && !eva.marked[0].has(i));
  await h.draw(host, room, [eva.cards[0].cells[idx].num]);
  const cell = await h.until('la siguiente se puede marcar', () => page.$$('.cell.called').find((c) => !c.classList.contains('marked')));
  cell.click();
  await h.until('queda marcada', () => eva.marked[0].has(idx));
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
  assert.equal(page.$$('#modeSelect .mode-opt').length, 11);
  assert.equal(page.visible('#btnAllModes'), true);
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
  await h.pausePage(page); // a mano
  page.click('#btnDraw');
  await nextBall(page, 1);
  page.click('#btnReset');
  page.click('#btnConfirmLobby');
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
  const ids = () => player.$('#cardsArea').dataset.cards;
  const old = ids();
  host.click('#btnReset');
  host.click('#btnConfirmOk');
  await h.until('cartones nuevos y sigue el juego', () => ids() && ids() !== old);
  assert.equal(player.view(), 'game', 'sin pasar por la sala de espera');
  assert.equal(player.$$('.cell').length, 75, 'la misma cantidad');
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
  page.inside.loadServerInfo();
  await h.until('ofrece actualizar', () => page.$('.app-version').classList.contains('stale'));
  assert.match(page.text('.app-version'), /versión nueva/i);
});

// Cantor en la página, con Ana conectada sin pantalla, jugando a cuatro esquinas.
async function hosting({ setup } = {}) {
  const page = track(await h.openPage('/', { name: 'Lucía', setup }));
  page.click('#btnShowCreate');
  page.click('#btnCreate');
  await h.until('entra a su sala', () => page.view() === 'lobby');
  const room = h.rooms.get(page.text('#lobbyCode'));
  page.click('#modeSelect [data-mode="esquinas"]');
  await h.until('cambia el modo', () => room.gameMode === 'esquinas');
  const ana = await h.joinRoom(room.id, 'Ana');
  page.click('#btnStart');
  await h.until('empieza', () => page.view() === 'game');
  return { page, room, ana, card: () => [...room.players.values()].find((p) => p.name === 'Ana').cards[0] };
}
const CORNERS = [0, 4, 20, 24];
const win = async ({ page, room, ana, card }) => {
  await h.until('la página terminó de girar', () => !page.inside.state.spinning);
  for (const n of h.numsOf(card(), CORNERS)) room.calledNumbers.push(n);
  for (const i of CORNERS) await h.mark(ana, i);
  await h.until('sale el cartel', () => page.visible('#winOverlay') && page.visible('#btnAgain'));
};

test('en automático la barra deja solo "Pausa"; en manual vuelve "Sacar balota"', async () => {
  const { page, room } = await hosting();
  assert.equal(page.$('#gameActions').classList.contains('auto'), true);
  page.click('#btnAuto');
  await h.until('queda en manual', () => !page.$('#btnDraw').disabled);
  assert.equal(page.$('#gameActions').classList.contains('auto'), false);
  page.click('#btnDraw'); // el segundo toque de un doble toque cae en "Sacar balota", que aparece ahí
  await h.sleep(720);
  assert.equal(room.calledNumbers.length, 0, 'no saca una balota sin querer');
  page.click('#btnDraw');
  await h.until('después sí', () => room.calledNumbers.length === 1);
});

test('todos ven el cartón ganador, y se puede volver a abrir', async () => {
  const game = await hosting();
  const { page, card } = game;
  await win(game);
  const nums = card().cells.map((c) => (c.free ? '★' : String(c.num)));
  assert.deepEqual(page.$$('#winCards .mini-card span').map((x) => x.textContent), nums);
  assert.deepEqual(page.$$('#winCards .win').map((x) => x.textContent), CORNERS.map((i) => nums[i]));
  assert.equal(page.$('#winCards .mini-card').getAttribute('aria-label'), `Cartón de Ana. Ganó con ${CORNERS.map((i) => nums[i]).join(', ')}`);
  page.click('#btnWinClose');
  assert.equal(page.visible('#winOverlay'), false);
  page.click('#winnerStrip [data-goal="esquinas"]');
  assert.equal(page.visible('#winOverlay'), true);
  assert.equal(page.$$('#winCards .win').length, 4);
});

test('"Otra ronda" empieza de una vez, para todos, y no por un toque sin querer', async () => {
  const game = await hosting();
  const { page, room, ana, card } = game;
  const guest = track(await h.joinWithPage(room.id, 'Tía Eva')); // llegó tarde: mira
  const states = [];
  ana.socket.on('roomUpdate', (d) => states.push(d.state));
  const lobby = changes(page, page.$('#view-lobby'));
  await win(game);
  await h.until('al jugador le sale el cartel', () => guest.visible('#winOverlay') && guest.visible('#winWait'));
  assert.equal(guest.visible('#btnAgain'), false, 'solo la empieza el cantor');
  assert.equal(guest.text('#winWait'), 'Lucía empieza la próxima ronda.');
  assert.equal(page.visible('#winWait'), false);
  const same = card();
  page.click('#btnAgain');
  await h.sleep(100);
  assert.ok(room.winners.esquinas, 'recién salido el cartel no hace caso');
  await h.sleep(1200);
  page.click('#btnAgain');
  page.click('#btnAgain');
  await h.until('empieza otra', () => room.state === 'playing' && !room.winners.esquinas && room.autoDraw);
  assert.equal(card(), same, 'con los mismos cartones');
  await h.until('se quita el cartel', () => !page.visible('#winOverlay') && !guest.visible('#winOverlay'));
  await h.until('explica cómo se gana', () => !page.$('#startCard').classList.contains('hidden'));
  assert.equal(page.$$('.cell.marked').length, 0);
  await h.until('quien miraba ya juega', () => guest.visible('#playerPanel') && guest.$$('.cell').length === 25);
  assert.equal(states.filter((x) => x === 'lobby').length, 1, 'un doble toque no la empieza dos veces');
  assert.equal(lobby.some((x) => x.includes('active')), false, 'no se ve pasar la sala de espera');
});

test('la marca se ve al tocar; si el servidor no la acepta se deshace', async () => {
  const { host, page, room, me } = await playing();
  await h.draw(host, room, [me.cards[0].cells[7].num, me.cards[0].cells[8].num]);
  await h.until('se habilitan', () => page.$$('.cell.called').length === 2);
  const [a, b] = page.$$('.cell.called');
  a.click();
  assert.equal(a.classList.contains('marked'), true, 'sin esperar la respuesta');
  b.click(); // la respuesta de la primera llega sin la segunda: no debe parpadear
  const seen = changes(page, b);
  await h.until('llegan las dos', () => me.marked[0].size === 2);
  await h.sleep(100);
  assert.equal(b.classList.contains('marked'), true);
  assert.equal(seen.some((x) => !x.includes('marked')), false);

  room.calledNumbers = []; // el servidor ya no la acepta
  const c = page.$('.cell[data-cell="9"]');
  page.inside.state.cardsCalled.add(me.cards[0].cells[9].num);
  c.click();
  assert.equal(c.classList.contains('marked'), true);
  await h.until('se deshace', () => !c.classList.contains('marked'));
  assert.match(page.text('#toast'), /todavía no ha salido/);
});

test('lo que se marca sin conexión llega al volver', async () => {
  const { host, page, room, me } = await playing();
  await h.draw(host, room, [me.cards[0].cells[7].num]);
  const cell = await h.until('se habilita', () => calledCell(page));
  page.inside.socket.io.engine.close();
  await h.until('avisa que se cortó', () => /Conexión perdida/.test(page.text('#toast')));
  cell.click();
  assert.equal(cell.classList.contains('marked'), true);
  assert.equal(me.marked[0].has(7), false);
  await h.until('vuelve y la envía', () => me.marked[0].has(7), 9000);
  assert.equal(page.$('.cell[data-cell="7"]').classList.contains('marked'), true);
});

test('salir siempre pregunta, también en la sala de espera', async () => {
  const page = track(await h.openPage('/', { name: 'Lucía' }));
  page.click('#btnShowCreate');
  page.click('#btnCreate');
  await h.until('entra a su sala', () => page.view() === 'lobby');
  page.click('#btnLeave');
  assert.equal(page.visible('#askModal'), true);
  assert.equal(page.window.document.activeElement.id, 'askCard', 'ningún botón sale marcado');
  assert.match(page.text('#askText'), /la sala se cerrará/);
  page.click('#btnAskNo');
  assert.deepEqual([page.view(), page.visible('#askModal')], ['lobby', false], 'si dice que no, se queda');
  await h.joinRoom(page.text('#lobbyCode'), 'Ana');
  await h.until('llega Ana', () => page.text('#playerCount') === '2');
  page.click('#btnLeave');
  assert.match(page.text('#askText'), /El mando pasará a otro jugador/);
  assert.equal(page.view(), 'lobby', 'todavía no se ha ido');
  page.click('#btnAskYes');
  assert.equal(page.view(), 'home');
});

test('quitar a alguien también pregunta con la hoja de la app', async () => {
  const page = track(await h.openPage('/', { name: 'Lucía' }));
  page.click('#btnShowCreate');
  page.click('#btnCreate');
  await h.until('entra a su sala', () => page.view() === 'lobby');
  const ana = await h.joinRoom(page.text('#lobbyCode'), 'Ana <b>');
  await h.until('llega Ana', () => page.$('.kick-btn'));
  page.click('.kick-btn');
  assert.equal(page.text('#askTitle'), '¿Quitar a Ana <b>?');
  await h.sleep(80);
  assert.equal(page.text('#playerCount'), '2', 'sin confirmar no la quita');
  page.click('#btnAskYes');
  await h.until('sale', () => page.text('#playerCount') === '1' && /Ana <b> salió/.test(page.text('#toast')));
  assert.equal(page.$('#toast b'), null, 'el nombre va como texto');
  ana.socket.disconnect();
});

test('se ve igual en iPhone y en Android: letra propia y emojis dibujados', async () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '../public', f), 'utf8');
  for (const page of ['/', '/tv']) {
    const html = await (await fetch(h.baseUrl() + page)).text();
    const font = html.match(/<link rel="preload" href="(fonts\/figtree\.woff2\?v=[a-z0-9]+)"/)[1];
    assert.equal(html.split(font).length, 3, `${page}: la que se adelanta es la misma que usa el estilo`);
    assert.equal((await fetch(`${h.baseUrl()}/${font}`)).status, 200);
    assert.match(html, /body\{font-family:Figtree,/);
  }
  for (const f of ['app.js', 'tv.js']) assert.doesNotMatch(read(f), /window\.(confirm|alert|prompt)\(/, `${f}: sin ventanas del navegador`);

  // Ningún emoji fijo de la app puede quedarse sin dibujo.
  const { draw } = await import(`data:text/javascript;base64,${Buffer.from(read('comun/dibujos.js')).toString('base64')}`);
  const drawn = (text) => draw(text).replace(/<bingo-emo.*?<\/bingo-emo>/gs, '');
  const emoji = /[\u{1F1E6}-\u{1F1FF}\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
  const used = ['app.js', 'tv.js', 'index.html', 'tv.html', 'comun/voz.js'].flatMap((f) => read(f).split('\n').filter((l) => !/^\s*\/\//.test(l) && !l.includes('Únete a mi Bingo')));
  assert.deepEqual(used.filter((l) => emoji.test(drawn(l))), []);

  const page = track(await h.openPage('/', { name: 'Lucía' }));
  for (const b of page.$$('#btnReact, [data-emoji], [data-react]')) if (emoji.test(b.textContent)) assert.ok(b.querySelector('.emo svg'), b.outerHTML);
  page.click('#btnShowCreate');
  page.click('#btnCreate');
  await h.until('entra a su sala', () => page.view() === 'lobby');
  assert.equal(page.$$('.voice-opt .emo svg').length, 8);
});

test('el QR y el enlace llevan la dirección numérica, no "Bingo.local"', async () => {
  const page = track(await h.openPage('/'));
  const url = (host, info) => page.inside.baseUrl(info, { hostname: host, origin: `http://${host}:3000` });
  const info = { localName: 'Bingo.local', port: 3000, urls: ['http://192.168.1.5:3000'] };
  assert.equal(url('localhost', info), 'http://192.168.1.5:3000');
  assert.equal(url('Bingo.local', info), 'http://192.168.1.5:3000');
  assert.equal(url('127.0.0.1', info), 'http://192.168.1.5:3000');
  assert.equal(url('192.168.1.9', info), 'http://192.168.1.9:3000', 'si ya se entró por una, es la que sirve');
  assert.equal(url('localhost', { ...info, urls: [] }), 'http://Bingo.local:3000', 'sin red, la que haya');
  assert.equal(url('bingo.ejemplo.com', info), 'http://bingo.ejemplo.com:3000', 'por internet, la pública');
});

test('sin HTTPS la pantalla se mantiene encendida con un video, solo durante la partida', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  assert.ok(fs.statSync(path.join(__dirname, '../public/audio/despierta.mp4')).size < 5000);
  const calls = [];
  const setup = (w) => {
    w.HTMLMediaElement.prototype.play = function play() { if (this.tagName === 'VIDEO') calls.push('corre'); return Promise.resolve(); };
    w.HTMLMediaElement.prototype.pause = function pause() { if (this.tagName === 'VIDEO') calls.push('para'); };
  };
  const { page } = await hosting({ setup });
  const video = page.$('video.awake-video');
  assert.equal(video.loop, false, 'Safari no cuenta los que se repiten');
  assert.equal(video.muted, false, 'ni Chrome los silenciados');
  await h.sleep(50);
  assert.equal(calls.at(-1), 'corre');
  page.click('#btnReset');
  page.click('#btnConfirmLobby');
  await h.until('vuelve a la sala', () => page.view() === 'lobby');
  await h.sleep(50);
  assert.equal(calls.at(-1), 'para');
});

test('con HTTPS se usa el bloqueo de pantalla del navegador, sin video', async () => {
  let held = 0;
  const wakeLock = { request: async () => { held++; return { addEventListener() {}, release() { held--; } }; } };
  const { page } = await hosting({ setup: (w) => Object.defineProperty(w.navigator, 'wakeLock', { value: wakeLock }) });
  await h.until('la mantiene', () => held === 1);
  assert.equal(page.$('video.awake-video'), null);
});
