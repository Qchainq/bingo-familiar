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
