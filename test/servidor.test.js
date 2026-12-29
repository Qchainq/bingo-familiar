// Reglas del juego y vida de las salas, contra el servidor real.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers.js');

before(h.start);
after(h.stop);

const ROW = [0, 1, 2, 3, 4];

test('empate en la línea: ganan los dos y no se le niega al segundo', async () => {
  const { host, all: [ana, luis], room, card } = await h.tiedGame(['Ana', 'Luis']);
  await h.draw(host, room, h.numsOf(card, ROW));
  for (const i of ROW) await h.mark(ana, i);
  for (const i of ROW) await h.mark(luis, i);
  await h.until('llega el aviso del empate', () => ana.winners.length === 2);
  assert.deepEqual(ana.winners.at(-1).names, ['Ana', 'Luis']);
  assert.equal(ana.winners.at(-1).name, 'Ana y Luis');
  assert.equal(luis.room.winners.linea.name, 'Ana y Luis');
});

test('empate en cartón lleno: también se comparte, aunque ya terminó la ronda', async () => {
  const { host, all, room, card } = await h.tiedGame(['Ana', 'Luis', 'Eva'], 'carton-lleno');
  const cells = card.cells.map((_, i) => i).filter((i) => i !== 12);
  await h.draw(host, room, h.numsOf(card, cells));
  for (const c of all) for (const i of cells) await h.mark(c, i);
  await h.until('ganan los tres', () => host.room.winners['carton-lleno']?.names.length === 3);
  assert.equal(host.room.winners['carton-lleno'].name, 'Ana, Luis y Eva');
  assert.equal((await host.send('drawBall')).ok, false, 'la ronda ya terminó');
});

test('quien completa la jugada después de otra balota ya no empata, y se le explica', async () => {
  const { host, all: [ana, luis], room, card } = await h.tiedGame(['Ana', 'Luis']);
  await h.draw(host, room, h.numsOf(card, ROW));
  for (const i of ROW) await h.mark(ana, i);
  await h.draw(host, room, [card.cells[5].num]);
  for (const i of ROW) await h.mark(luis, i);
  assert.equal(room.winners.linea.players.length, 1);
  const claim = await luis.send('claimBingo');
  assert.equal(claim.ok, false);
  assert.match(claim.error, /ya la ganó Ana.*siguiente premio/);
  assert.match((await ana.send('claimBingo')).error, /ya es tuyo/);
});

test('repetir el toque de una casilla no la desmarca', async () => {
  const { host, all: [ana], room, card } = await h.tiedGame(['Ana']);
  await h.draw(host, room, [card.cells[0].num]);
  await h.mark(ana, 0, true);
  await h.mark(ana, 0, true);
  const set = [...room.players.values()][0].marked[0];
  assert.equal(set.has(0), true);
  await h.mark(ana, 0, false);
  assert.equal(set.has(0), false, 'desmarcar a propósito sí funciona');
  await ana.send('markCell', { cardIndex: 0, cellIndex: 0 });
  assert.equal(set.has(0), true, 'la versión anterior de la app sigue alternando');
});

test('no se puede marcar un número que no ha salido', async () => {
  const { host, all: [ana], room, card } = await h.tiedGame(['Ana']);
  await h.draw(host, room, [card.cells[1].num]);
  assert.equal((await h.mark(ana, 0)).ok, false);
});

test('cada ronda arranca en automático, aunque la anterior terminara a mano', async () => {
  h.TIMING.firstBall = 60;
  h.AUTO_SPEEDS.normal = [40, 50];
  const { host, room } = await h.tiedGame(['Ana', 'Luis']); // queda en pausa
  await h.sleep(150);
  assert.equal(room.calledNumbers.length, 0, 'pausada antes de la primera balota');
  await host.send('resetGame', { keepCards: true });
  assert.equal(room.autoDraw, false, 'en la sala no sale nada');
  await host.send('startGame');
  assert.equal(host.room.autoDraw, true);
  await h.until('salen solas', () => room.calledNumbers.length >= 3);
  await host.send('toggleAutoDraw', { on: false });
  await host.send('toggleAutoDraw', { on: false });
  assert.equal(room.autoDraw, false, 'pedir pausa dos veces no la quita');
  await host.send('toggleAutoDraw');
  assert.equal(room.autoDraw, true, 'la versión anterior de la app sigue alternando');
  h.TIMING.firstBall = 60000;
});

test('el sorteo automático se detiene cuando no queda nadie conectado', async () => {
  h.AUTO_SPEEDS.normal = [40, 50];
  const { host, all: [, luis], room } = await h.tiedGame(['Ana', 'Luis']);
  await host.send('toggleAutoDraw');
  await h.until('salen balotas solas', () => room.calledNumbers.length >= 2);
  luis.socket.disconnect();
  await h.sleep(120);
  assert.equal(room.autoDraw, true, 'con alguien conectado sigue');
  host.socket.disconnect();
  await h.until('se detiene', () => !room.autoDraw, 500);
  const count = room.calledNumbers.length;
  assert.ok(room.remainingBalls.length > 30, 'se detiene por falta de gente, no de balotas');
  await h.sleep(200);
  assert.equal(room.calledNumbers.length, count);
});

test('tras el premio de la línea el sorteo automático hace una pausa', async () => {
  h.AUTO_SPEEDS.normal = [60, 70];
  h.TIMING.prizePause = 400;
  const { host, all: [ana], room, card } = await h.tiedGame(['Ana']);
  await h.draw(host, room, h.numsOf(card, ROW));
  await host.send('toggleAutoDraw');
  for (const i of ROW) await h.mark(ana, i);
  const count = room.calledNumbers.length;
  await h.sleep(250);
  assert.equal(room.calledNumbers.length, count, 'espera para celebrar');
  await h.until('luego sigue solo', () => room.calledNumbers.length > count);
});

test('la sala se borra si el último conectado sale y los demás están caídos', async () => {
  h.TIMING.cleanup = 80;
  const host = await h.createRoom('Ana');
  const luis = await h.joinRoom(host.roomId, 'Luis');
  luis.socket.disconnect();
  await h.until('Luis queda desconectado', () => [...h.rooms.get(host.roomId).players.values()].some((p) => !p.online));
  await host.send('leaveRoom');
  assert.equal(h.rooms.has(host.roomId), true, 'Luis todavía puede volver');
  await h.until('la sala se borra', () => !h.rooms.has(host.roomId), 1500);
  h.TIMING.cleanup = 600000;
});

test('quien llega cuando el cantor está caído sabe que ahora dirige', async () => {
  const host = await h.createRoom('Ana');
  host.socket.disconnect();
  await h.until('Ana queda desconectada', () => ![...h.rooms.get(host.roomId).players.values()][0].online);
  const luis = await h.joinRoom(host.roomId, 'Luis');
  assert.equal(luis.isHost, true);
  assert.equal((await luis.send('setGameMode', { mode: 'x' })).ok, true);
  const eva = await h.joinRoom(host.roomId, 'Eva');
  assert.equal(eva.isHost, false);
});

test('"le falta 1" se avisa una sola vez, y no si el número ya salió', async () => {
  const { host, all: [ana, luis], room, card } = await h.tiedGame(['Ana', 'Luis'], 'esquinas');
  const seen = [];
  luis.socket.on('almost', (d) => seen.push(`${d.name}:${d.goal}`));
  await h.draw(host, room, h.numsOf(card, [0, 4, 20]));
  for (const i of [0, 4]) await h.mark(ana, i);
  await luis.send('markCell', { cardIndex: 0, cellIndex: 0, marked: true });
  assert.deepEqual(seen, [], 'con dos por completar no se avisa');
  await h.mark(ana, 20);
  await h.until('se avisa', () => seen.length === 1);
  await h.mark(ana, 20, false);
  await h.mark(ana, 20);
  await h.draw(host, room, h.numsOf(card, [24]));
  for (const i of [4, 20]) await h.mark(luis, i); // le falta la 24, que ya salió
  await h.mark(luis, 24);
  await h.until('gana', () => luis.winners.length > 0);
  assert.deepEqual(seen, ['Ana:esquinas']);
});

test('los premios se suman entre rondas, también en empate', async () => {
  const { host, all: [ana, luis], room, card } = await h.tiedGame(['Ana', 'Luis'], 'esquinas');
  const corners = [0, 4, 20, 24];
  await h.draw(host, room, h.numsOf(card, corners));
  for (const c of [ana, luis]) for (const i of corners) await h.mark(c, i);
  await h.until('empate', () => host.winners.length === 2);
  assert.equal(host.winners.at(-1).pids.length, 2);
  await host.send('resetGame', { keepCards: true });
  await h.startManual(host);
  await h.draw(host, room, h.numsOf(card, corners));
  for (const i of corners) await h.mark(luis, i);
  await h.until('otro premio', () => host.winners.length === 3);
  assert.deepEqual(host.room.players.map((p) => `${p.name} ${p.wins}`), ['Ana 1', 'Luis 2']);
});

const cardsOf = (roomId) => Object.fromEntries([...h.rooms.get(roomId).players.values()].map((p) => [p.name, p.cards]));
const amounts = (roomId) => Object.fromEntries(Object.entries(cardsOf(roomId)).map(([n, c]) => [n, c.length]));

test('misma cantidad para todos: les llega a quienes están, a los caídos y a quien entra después', async () => {
  const host = await h.createRoom('Ana', { cards: 2 });
  const luis = await h.joinRoom(host.roomId, 'Luis');
  const eva = await h.joinRoom(host.roomId, 'Eva');
  assert.deepEqual(amounts(host.roomId), { Ana: 2, Luis: 2, Eva: 2 });
  eva.socket.disconnect();
  await h.until('Eva queda desconectada', () => [...h.rooms.get(host.roomId).players.values()].some((p) => !p.online));

  assert.equal((await luis.send('setCardsPerPlayer', { count: 4 })).ok, false, 'solo el cantor');
  for (const count of [5, -1, 1.5, '3', undefined]) assert.equal((await host.send('setCardsPerPlayer', { count })).ok, false);
  assert.equal((await host.send('setCardsPerPlayer', { count: 3 })).ok, true);
  await h.joinRoom(host.roomId, 'Beto');
  assert.deepEqual(amounts(host.roomId), { Ana: 3, Luis: 3, Eva: 3, Beto: 3 });

  const all = Object.values(cardsOf(host.roomId)).flat().map((c) => c.cells.map((x) => x.num).join());
  assert.equal(new Set(all).size, 12, 'la misma cantidad, pero ningún cartón repetido');
  assert.equal((await host.send('startGame')).ok, true, 'se puede empezar sin que nadie elija');
  assert.equal((await host.send('setCardsPerPlayer', { count: 1 })).ok, false, 'no se cambia a mitad de partida');
});

test('con la cantidad fijada nadie puede llevar más, pero sí cambiar los suyos', async () => {
  const host = await h.createRoom('Ana', { cards: 2 });
  const luis = await h.joinRoom(host.roomId, 'Luis');
  const before = cardsOf(host.roomId);
  assert.equal((await luis.send('setCards', { count: 4 })).ok, true);
  const now = cardsOf(host.roomId);
  assert.equal(now.Luis.length, 2);
  assert.ok(now.Luis.every((c) => !before.Luis.includes(c)), 'son otros');
  assert.equal(now.Ana, before.Ana, 'los de los demás no se tocan');
});

test('el cantor que solo dirige no recibe cartones', async () => {
  const host = await h.createRoom('Ana', { cards: 2, play: false });
  await h.joinRoom(host.roomId, 'Luis');
  assert.deepEqual(amounts(host.roomId), { Ana: 0, Luis: 2 });
});

test('nueva ronda con cantidad fijada: el espectador entra igual que todos', async () => {
  const host = await h.createRoom('Ana', { cards: 2 });
  await h.joinRoom(host.roomId, 'Luis');
  await host.send('setGameMode', { mode: 'esquinas' });
  await h.startManual(host);
  await h.winCorners(host, h.rooms.get(host.roomId), host);
  const eva = await h.joinRoom(host.roomId, 'Eva');
  assert.equal(eva.spectator, true, 'la ronda ya se ganó: entra mirando');
  assert.deepEqual(amounts(host.roomId), { Ana: 2, Luis: 2, Eva: 0 });
  const before = cardsOf(host.roomId);

  await host.send('resetGame', { keepCards: true });
  assert.deepEqual(amounts(host.roomId), { Ana: 2, Luis: 2, Eva: 2 });
  assert.equal(cardsOf(host.roomId).Luis, before.Luis, 'con "mismos cartones" se conservan');
  assert.deepEqual(host.room.players.map((p) => p.keptCards), [true, true, false]);

  await h.startManual(host);
  await host.send('resetGame', { keepCards: false });
  assert.deepEqual(amounts(host.roomId), { Ana: 2, Luis: 2, Eva: 2 });
  assert.notEqual(cardsOf(host.roomId).Luis, before.Luis, 'con "cartones nuevos" cambian');
});

test('en modo libre cada quien elige, y al volver a fijar todos quedan iguales', async () => {
  const host = await h.createRoom('Ana', { cards: 2 });
  const luis = await h.joinRoom(host.roomId, 'Luis');
  await host.send('setCardsPerPlayer', { count: 0 });
  await luis.send('setCards', { count: 4 });
  const eva = await h.joinRoom(host.roomId, 'Eva');
  assert.deepEqual(amounts(host.roomId), { Ana: 2, Luis: 4, Eva: 0 });
  assert.match((await host.send('startGame')).error, /Eva/);
  await eva.send('setCards', { count: 1 });
  const ana = cardsOf(host.roomId).Ana;
  await host.send('setCardsPerPlayer', { count: 2 });
  assert.deepEqual(amounts(host.roomId), { Ana: 2, Luis: 2, Eva: 2 });
  assert.equal(cardsOf(host.roomId).Ana, ana, 'a quien ya tenía 2 no se le cambian');
});

test('consultar una sesión no entra a la sala ni avisa a nadie', async () => {
  const host = await h.createRoom('Ana');
  const c = await h.client();
  assert.equal((await c.send('checkSession', { roomId: host.roomId, key: host.key })).ok, true);
  assert.equal((await c.send('checkSession', { roomId: host.roomId, key: 'otra' })).ok, false);
  assert.equal(h.rooms.get(host.roomId).players.size, 1);
});

test('/info dice qué versión está publicada', async () => {
  const info = await (await fetch(`${h.baseUrl()}/info`)).json();
  assert.equal(info.version, require('../package.json').version);
  assert.equal(info.commit, 'abc1234');
  const html = await (await fetch(h.baseUrl())).text();
  assert.ok(html.includes(info.assets), 'la página lleva la misma marca que informa el servidor');
});

const hostName = (room) => room.players.get(room.hostKey).name;

test('si el cantor recarga la página, conserva el mando y nadie más canta', async () => {
  h.TIMING.hostGrace = 400;
  const { host, all: [, luis], room } = await h.tiedGame(['Ana', 'Luis']);
  const hosts = new Set();
  luis.socket.on('roomUpdate', (d) => hosts.add(d.players.find((p) => p.isHost).name));
  host.socket.disconnect();
  await h.until('Ana queda desconectada', () => !room.players.get(host.key).online);
  await h.sleep(100);
  const back = await h.client();
  assert.equal((await back.send('rejoinRoom', { roomId: host.roomId, key: host.key })).isHost, true);
  await h.sleep(450);
  assert.deepEqual([...hosts], ['Ana']);

  back.socket.disconnect(); // ahora sí se va
  await h.until('pasa a Luis', () => hostName(room) === 'Luis', 1500);
  const again = await h.client();
  assert.equal((await again.send('rejoinRoom', { roomId: host.roomId, key: host.key })).isHost, true, 'y al volver lo recupera');
  h.TIMING.hostGrace = 0;
});

test('mientras se espera al cantor, quien entra a la sala no le quita el mando', async () => {
  h.TIMING.hostGrace = 300;
  const host = await h.createRoom('Ana');
  const room = h.rooms.get(host.roomId);
  host.socket.disconnect();
  await h.until('Ana queda desconectada', () => !room.players.get(host.key).online);
  const luis = await h.joinRoom(host.roomId, 'Luis');
  assert.equal(luis.isHost, false);
  await h.until('si Ana no vuelve, dirige Luis', () => hostName(room) === 'Luis', 1500);
  h.TIMING.hostGrace = 0;
});

test('si se caen todos, al volver las balotas siguen saliendo solas', async () => {
  h.TIMING.firstBall = 60;
  h.AUTO_SPEEDS.normal = [40, 50];
  const { host, all: [, luis], room } = await h.tiedGame(['Ana', 'Luis']);
  await host.send('toggleAutoDraw', { on: true });
  await h.until('salen solas', () => room.calledNumbers.length >= 2);
  host.socket.disconnect();
  luis.socket.disconnect();
  await h.until('se detiene', () => !room.autoDraw);
  const eva = await h.joinRoom(host.roomId, 'Eva'); // solo mira: no la reanuda
  eva.socket.disconnect();
  await h.until('Eva se fue', () => ![...room.players.values()].some((p) => p.online));
  const count = room.calledNumbers.length;
  const back = await h.client();
  await back.send('rejoinRoom', { roomId: host.roomId, key: host.key });
  await h.until('siguen solas', () => room.calledNumbers.length > count);

  await back.send('toggleAutoDraw', { on: false }); // pero si estaba en pausa, sigue en pausa
  back.socket.disconnect();
  await h.until('Ana se fue', () => !room.players.get(host.key).online);
  const last = await h.client();
  await last.send('rejoinRoom', { roomId: host.roomId, key: host.key });
  await h.sleep(150);
  assert.equal(room.autoDraw, false);
  h.TIMING.firstBall = 60000;
});

test('otra ronda de una vez: mismos cartones o nuevos, y nadie se queda por fuera', async () => {
  const host = await h.createRoom('Ana', { cards: 2 });
  const luis = await h.joinRoom(host.roomId, 'Luis');
  await h.startManual(host);
  const eva = await h.joinRoom(host.roomId, 'Eva');
  const room = h.rooms.get(host.roomId);
  const before = cardsOf(host.roomId);
  assert.equal((await luis.send('resetGame', { keepCards: true, start: true })).ok, false, 'solo el cantor');
  assert.deepEqual(await host.send('resetGame', { keepCards: true, start: true }), { ok: true, kept: true, started: true });
  assert.equal(room.state, 'playing');
  assert.equal(room.autoDraw, true);
  assert.equal(cardsOf(host.roomId).Luis, before.Luis);
  assert.equal(cardsOf(host.roomId).Eva.length, 2, 'quien miraba recibe los suyos');
  assert.equal(eva.room.players.some((p) => p.spectator), false);
  await host.send('resetGame', { keepCards: false, start: true });
  assert.deepEqual(amounts(host.roomId), { Ana: 2, Luis: 2, Eva: 2 });
  assert.ok(cardsOf(host.roomId).Luis.every((c) => !before.Luis.includes(c)), 'cartones nuevos');
});

test('otra ronda en modo Libre: cada quien conserva su cantidad y quien miraba elige ya jugando', async () => {
  const host = await h.createRoom('Ana', { cards: 0 });
  const luis = await h.joinRoom(host.roomId, 'Luis');
  await host.send('setCards', { count: 1 });
  await luis.send('setCards', { count: 3 });
  await host.send('setGameMode', { mode: 'esquinas' });
  await h.startManual(host);
  await h.winCorners(host, h.rooms.get(host.roomId), host);
  const eva = await h.joinRoom(host.roomId, 'Eva');
  assert.equal(eva.spectator, true);
  const before = cardsOf(host.roomId);
  assert.equal((await host.send('resetGame', { keepCards: false, start: true })).started, true);
  assert.deepEqual(amounts(host.roomId), { Ana: 1, Luis: 3, Eva: 0 });
  assert.ok(cardsOf(host.roomId).Luis.every((c) => !before.Luis.includes(c)));
  assert.equal((await eva.send('setCards', { count: 2 })).ok, true);
  assert.deepEqual(amounts(host.roomId), { Ana: 1, Luis: 3, Eva: 2 });

  // Si alguien no alcanzó a elegir los suyos, los demás no esperan: los elige con la ronda empezada.
  const room = h.rooms.get(host.roomId);
  const named = (name) => [...room.players.values()].find((p) => p.name === name);
  named('Eva').cards = [];
  assert.equal((await host.send('resetGame', { keepCards: true, start: true })).started, true);
  assert.equal(named('Eva').spectator, false, 'puede elegir');
  assert.equal((await eva.send('setCards', { count: 1 })).ok, true);
  // Pero en la sala de espera sí hace falta, y se dice quién falta.
  named('Eva').cards = [];
  await host.send('resetGame', { keepCards: true });
  const r = await host.send('startGame');
  assert.deepEqual([r.ok, r.missing], [false, ['Eva']]);
  // Y si nadie tiene cartones, no hay con qué empezar.
  for (const p of room.players.values()) p.cards = [];
  assert.match((await host.send('resetGame', { keepCards: true, start: true })).error, /Nadie/);
  assert.equal(room.state, 'lobby');
});

test('el premio lleva el cartón ganador de cada uno', async () => {
  const { host, all: [ana, luis], room, card } = await h.tiedGame(['Ana', 'Luis'], 'esquinas');
  const corners = [0, 4, 20, 24];
  await h.draw(host, room, h.numsOf(card, corners));
  for (const c of [ana, luis]) for (const i of corners) await h.mark(c, i);
  await h.until('empate', () => host.winners.length === 2);
  const { cards, pids } = host.winners.at(-1);
  assert.equal(pids.length, 2);
  assert.deepEqual(cards.map((c) => c.name), ['Ana', 'Luis']);
  assert.deepEqual(cards[0].nums, card.cells.map((c) => (c.free ? 0 : c.num)));
  assert.deepEqual(cards[0].cells, corners);
  assert.deepEqual(host.room.winners.esquinas.cards, cards, 'también para quien entre después');
});
