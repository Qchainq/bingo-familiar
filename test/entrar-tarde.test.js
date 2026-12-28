// Entrar con la partida empezada: se juega de una vez, sin ventaja ni desventaja.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers.js');

before(h.start);
after(h.stop);

const find = (room, name) => [...room.players.values()].find((p) => p.name === name);
const LINES = [0, 1, 2, 3, 4].flatMap((k) => [[0, 1, 2, 3, 4].map((c) => k * 5 + c), [0, 1, 2, 3, 4].map((r) => r * 5 + k)])
  .concat([[0, 6, 12, 18, 24], [4, 8, 12, 16, 20]]);
const hasLine = (card, marked) => LINES.some((l) => l.every((i) => card.cells[i].free || marked.has(i)));

async function game({ mode = 'linea-completa', cards = 2 } = {}) {
  const host = await h.createRoom('Ana', { cards });
  await host.send('setGameMode', { mode });
  await h.startManual(host);
  return { host, room: h.rooms.get(host.roomId) };
}

test('recibe tantos cartones como los demás, con lo que ya salió marcado, y puede marcar y ganar', async () => {
  const { host, room } = await game({ mode: 'esquinas' });
  await h.draw(host, room, [3, 18, 33, 48, 63]);
  const eva = await h.client();
  let mine = null;
  eva.socket.on('yourCards', (d) => { mine = d; });
  const resp = await eva.send('joinRoom', { roomId: host.roomId, name: 'Eva' });
  assert.deepEqual([resp.spectator, resp.late, resp.isHost], [false, true, false]);
  const p = find(room, 'Eva');
  assert.equal(p.cards.length, 2);
  p.cards.forEach((card, i) => {
    const out = card.cells.flatMap((c, k) => ([3, 18, 33, 48, 63].includes(c.num) ? [k] : []));
    assert.deepEqual([...p.marked[i]].sort((a, b) => a - b), out, 'marcado justo lo que ya salió');
  });
  await h.until('le llegan a su celular', () => mine && mine.cards.length === 2);
  assert.deepEqual(mine.marked.map((m) => m.length), p.marked.map((m) => m.size));

  const left = [0, 4, 20, 24].filter((i) => !p.marked[0].has(i));
  assert.ok(left.length > 0);
  await h.draw(host, room, h.numsOf(p.cards[0], left));
  for (const i of left) assert.equal((await h.mark(eva, i)).ok, true);
  await h.until('gana', () => host.winners.length === 1);
  assert.equal(host.winners[0].name, 'Eva');
});

test('nadie entra con el premio ya hecho: siempre le falta al menos una balota', async () => {
  const { host, room } = await game({ mode: 'linea', cards: 4 });
  await h.draw(host, room, Array.from({ length: 45 }, (_, i) => i + (i % 3) * 10).filter((n, i, all) => n > 0 && n <= 75 && all.indexOf(n) === i));
  for (let i = 0; i < 25; i++) {
    const p = await h.joinRoom(host.roomId, `Tarde ${i}`);
    const { cards, marked } = find(room, `Tarde ${i}`);
    assert.equal(p.spectator, false);
    assert.equal(cards.length, 4);
    cards.forEach((c, k) => assert.equal(hasLine(c, marked[k]), false));
    assert.equal((await p.send('claimBingo')).ok, false);
  }
  assert.equal(host.winners.length, 0);
});

test('si la línea ya se ganó, puede entrar con una hecha: se juega el cartón lleno', async () => {
  const { host, room } = await game({ cards: 1 });
  const ana = find(room, 'Ana').cards[0];
  await h.draw(host, room, h.numsOf(ana, [0, 1, 2, 3, 4]));
  for (const i of [0, 1, 2, 3, 4]) await h.mark(host, i);
  await h.until('gana la línea', () => host.winners.length === 1);
  await h.draw(host, room, room.remainingBalls.slice(0, 68)); // quedan 2
  const eva = await h.joinRoom(host.roomId, 'Eva');
  assert.equal(eva.spectator, false);
  const p = find(room, 'Eva');
  assert.ok(p.marked[0].size < 24, 'le falta alguna');
  assert.equal(hasLine(p.cards[0], p.marked[0]), true, 'con 73 balotas afuera, alguna línea ya está');
  assert.equal(host.winners.length, 1, 'esa línea no vale: ya tenía ganador');
});

test('mientras se puede empatar la línea, tampoco entra nadie con una hecha', async () => {
  const { host, room } = await game({ cards: 1 });
  const ana = find(room, 'Ana').cards[0];
  const row = h.numsOf(ana, [0, 1, 2, 3, 4]);
  await h.draw(host, room, room.remainingBalls.filter((n) => !row.includes(n)).slice(0, 40).concat(row));
  for (const i of [0, 1, 2, 3, 4]) await h.mark(host, i);
  await h.until('gana la línea', () => host.winners.length === 1);
  for (let i = 0; i < 20; i++) {
    await h.joinRoom(host.roomId, `Tarde ${i}`);
    const p = find(room, `Tarde ${i}`);
    assert.equal(hasLine(p.cards[0], p.marked[0]), false);
  }
});

test('salir y volver a entrar no cambia los cartones', async () => {
  const { host, room } = await game({ cards: 1 });
  const luis = await h.client();
  Object.assign(luis, await luis.send('joinRoom', { roomId: host.roomId, name: 'Luis', device: 'cel-1' }));
  const first = find(room, 'Luis');
  const { pid } = first;
  const ids = first.cards.map((c) => c.id);
  const num = first.cards[0].cells.findIndex((c, i) => !c.free && !first.marked[0].has(i));
  await h.draw(host, room, [first.cards[0].cells[num].num]);
  await h.mark(luis, num);

  await luis.send('leaveRoom');
  assert.equal(find(room, 'Luis'), undefined);
  const again = await luis.send('joinRoom', { roomId: host.roomId, name: 'Lucho', device: 'cel-1' }); // mismo celular, otro nombre
  assert.equal(again.back, true);
  const back = find(room, 'Lucho');
  assert.deepEqual(back.cards.map((c) => c.id), ids);
  assert.equal(back.marked[0].has(num), true);
  assert.equal(back.pid, pid, 'es la misma persona: no puede cobrar dos veces un premio');

  await luis.send('leaveRoom');
  const other = await h.client();
  const r = await other.send('joinRoom', { roomId: host.roomId, name: 'LUCHO', device: 'cel-2' }); // otro celular, mismo nombre
  assert.equal(r.back, true);
  assert.deepEqual(find(room, 'LUCHO').cards.map((c) => c.id), ids);

  // En otra ronda ya no se guarda nada de esto.
  await other.send('leaveRoom');
  await host.send('resetGame', { keepCards: true, start: true });
  assert.equal((await other.send('joinRoom', { roomId: host.roomId, name: 'Lucho', device: 'cel-2' })).back, false);
  assert.notDeepEqual(find(room, 'Lucho').cards.map((c) => c.id), ids);
});

test('si entra y le falta uno, se avisa como a cualquiera', async () => {
  const { host, room } = await game({ mode: 'carton-lleno', cards: 1 });
  await h.draw(host, room, room.remainingBalls.slice(0, 74)); // queda una: a quien entre le falta esa
  const near = [];
  host.socket.on('almost', (d) => near.push(d.name));
  const eva = await h.joinRoom(host.roomId, 'Eva');
  assert.equal(eva.spectator, false);
  await h.until('se avisa', () => near.includes('Eva'));
  await host.send('setAutoSpeed', { speed: 'lento' }); // cualquier cosa que refresque la sala
  await h.until('queda en el estado de la sala', () => host.room.near.includes(find(room, 'Eva').pid));
});

test('con todas las balotas afuera o la ronda ganada, entra mirando', async () => {
  const { host, room } = await game({ mode: 'carton-lleno', cards: 1 });
  await h.draw(host, room, room.remainingBalls.slice());
  const eva = await h.joinRoom(host.roomId, 'Eva');
  assert.deepEqual([eva.spectator, eva.late], [true, false]);
  assert.equal(find(room, 'Eva').cards.length, 0);
});

test('si no queda nadie dirigiendo, quien entra tarde dirige y las balotas siguen', async () => {
  const host = await h.createRoom('Ana', { cards: 1 });
  await host.send('startGame');
  const room = h.rooms.get(host.roomId);
  host.socket.disconnect();
  await h.until('se detiene', () => !room.autoDraw && room.autoHeld && !room.hostTimer);
  const eva = await h.joinRoom(host.roomId, 'Eva');
  assert.deepEqual([eva.isHost, eva.late], [true, true]);
  assert.equal(room.autoDraw, true);
});
