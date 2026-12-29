// El pozo: que la plata siempre cuadre, pase lo que pase en la sala.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const pozo = require('../pozo.js');
const { io, sealer, closedPots } = require('../server.js');
const h = require('./helpers');

const { rooms, until, client, createRoom, joinRoom, draw, mark, numsOf } = h;
before(h.start);
after(h.stop);

const ALL = Array.from({ length: 25 }, (_, i) => i);
const ROW = [0, 1, 2, 3, 4];
const potOf = (c) => rooms.get(c.roomId).pot;
const accountOf = (c) => potOf(c).accounts.get(c.pid);
const balance = (c) => accountOf(c)?.balance || 0;
const playerOf = (c) => rooms.get(c.roomId).players.get(c.key);
const ok = async (c, event, data) => { const r = await c.send(event, data); assert.equal(r.ok, true, `${event}: ${r.error}`); return r; };
const no = async (c, event, data, why) => { const r = await c.send(event, data); assert.equal(r.ok, false, `${event} debía fallar`); assert.match(r.error, why); return r; };

// Lo que entró es exactamente lo que hay repartido entre saldos, ronda y lo ya devuelto o pagado.
function squares(room) {
  const accounts = [...room.pot.accounts.values()];
  const total = (field) => accounts.reduce((n, a) => n + a[field], 0);
  assert.equal(total('put') - total('took') - total('sent'), total('balance') + pozo.inPlay(room.pot), 'las cuentas cuadran');
  accounts.forEach((a) => ['put', 'took', 'sent', 'balance', 'pending'].forEach((f) => assert.ok(Number.isInteger(a[f]) && a[f] >= 0, `${a.name} ${f}: ${a[f]}`)));
  if (room.pot.round) assert.equal(pozo.sum(room.pot.round.stakes), pozo.sum(room.pot.round.prizes), 'todo lo apostado está en los premios');
}

// Guarda lo que le llega a cada quien, para mirar quién ve qué.
function listen(c) {
  c.money = [];
  c.copies = [];
  c.socket.on('money', (d) => c.money.push(d));
  c.socket.on('potCopy', (d) => c.copies.push(d));
  c.socket.on('potLlaves', (d) => { c.llaves = d; });
  return c;
}

// Sala apostando, con la plata de todos ya confirmada. Ana dirige, juega y guarda la plata.
async function betting(names = ['Ana', 'Freddy', 'Luis'], { cards = 1, mode = 'linea-completa', ...pot } = {}) {
  const [first, ...rest] = names;
  const ana = listen(await createRoom(first, { cards, device: `cel-${first}` }));
  const all = [ana];
  for (const name of rest) {
    const c = listen(await client());
    Object.assign(c, await c.send('joinRoom', { roomId: ana.roomId, name, device: `cel-${name}` }));
    all.push(c);
  }
  await ok(ana, 'setGameMode', { mode });
  await ok(ana, 'setPot', { on: true, price: 1000, buyIn: 10000, first: 30, llave: '3000000000', ...pot });
  for (const [i, c] of all.slice(1).entries()) {
    await ok(c, 'potSent', { llave: `300000000${i + 1}` });
    await ok(ana, 'potConfirm', { pid: c.pid, amount: 10000 });
  }
  return { ana, all, room: rooms.get(ana.roomId) };
}
// Entra desde ese navegador (sin decir cuál, es como si fuera uno nuevo).
async function joinFrom(roomId, name, device) {
  const c = await client();
  Object.assign(c, { roomId }, await c.send('joinRoom', { roomId, name, device }));
  return c;
}
async function play(host) {
  await ok(host, 'startGame');
  await host.send('toggleAutoDraw', { on: false });
}
// Completa las casillas de su primer cartón.
async function wins(host, c, cells) {
  const room = rooms.get(host.roomId);
  const card = playerOf(c).cards[0];
  await draw(host, room, numsOf(card, cells).filter((n) => n && !room.calledNumbers.includes(n)));
  for (const i of cells) if (!card.cells[i].free) await mark(c, i);
}

test('de entrada no se apuesta: la sala queda igual que siempre', async () => {
  const ana = listen(await createRoom('Ana', { cards: 1 }));
  const luis = await joinRoom(ana.roomId, 'Luis');
  await until('Luis ve la sala', () => luis.room?.players.length === 2);
  assert.equal(luis.room.pot, null);
  await play(ana);
  assert.equal(rooms.get(ana.roomId).pot, null);
  assert.deepEqual(ana.copies, []);
  await no(luis, 'potSent', { amount: 10000 }, /no se está apostando/);
});

test('solo el cantor decide si se apuesta, y con montos que tengan sentido', async () => {
  const ana = await createRoom('Ana', { cards: 1 });
  const luis = await joinRoom(ana.roomId, 'Luis');
  await no(luis, 'setPot', { on: true }, /Solo el cantor/);
  for (const price of [0, -1000, 50, 1050, 1000.5, 200000, '1000', null, NaN]) await no(ana, 'setPot', { on: true, price }, /valor del cartón/);
  for (const buyIn of [-5, 50, 1.5, 1e9, '5000']) await no(ana, 'setPot', { on: true, buyIn }, /monto/);
  for (const first of [0, 4, 96, 33.3, '30']) await no(ana, 'setPot', { on: true, first }, /línea/i);
  assert.equal(potOf(ana)?.on || false, false, 'nada de eso quedó puesto');
  await ok(ana, 'setPot', { on: true, price: 500, buyIn: 5000, first: 20 });
  assert.deepEqual([potOf(ana).price, potOf(ana).buyIn, potOf(ana).first], [500, 5000, 20]);
  assert.equal(balance(ana), 5000, 'quien guarda la plata entra con lo mismo, sin pasársela a nadie');
  await ok(ana, 'setPot', { buyIn: 20000 });
  assert.equal(balance(ana), 20000, 'y si cambia el monto antes de jugar, el suyo también');
  await ok(ana, 'setPot', { on: false });
  assert.equal(balance(ana), 0);
  await play(ana);
  await no(ana, 'setPot', { on: true }, /ya empezó/);
});

test('la plata entra cuando quien la guarda dice que le llegó, y nadie más puede', async () => {
  const { ana, all: [, freddy, luis] } = await betting(['Ana', 'Freddy', 'Luis']);
  assert.deepEqual([balance(ana), balance(freddy), balance(luis)], [10000, 10000, 10000]);
  await ok(freddy, 'potSent', { amount: 5000 });
  assert.equal(balance(freddy), 10000, 'por ahora no suma');
  for (const event of ['potConfirm', 'potCash', 'potPaid']) await no(freddy, event, { pid: freddy.pid, amount: 5000 }, /quien guarda la plata/);
  await no(freddy, 'potClose', {}, /quien guarda la plata/);
  await no(ana, 'potConfirm', { pid: freddy.pid, amount: 10000 }, /acaba de cambiar/);
  await ok(ana, 'potConfirm', { pid: freddy.pid, amount: 5000 });
  assert.equal(balance(freddy), 15000);
  await no(ana, 'potConfirm', { pid: freddy.pid, amount: 5000 }, /acaba de cambiar/);
  assert.equal(balance(freddy), 15000, 'un segundo toque no la cuenta dos veces');
  // No llegó, o se arrepintió: no suma.
  await ok(luis, 'potSent', { amount: 5000 });
  await ok(ana, 'potConfirm', { pid: luis.pid, amount: 5000, ok: false });
  await ok(luis, 'potSent', { amount: 5000 });
  await ok(luis, 'potUnsent');
  await no(ana, 'potConfirm', { pid: luis.pid, amount: 5000 }, /acaba de cambiar/);
  assert.equal(balance(luis), 10000);
  await until('a cada quien le avisan lo suyo', () => luis.money.length === 2 && freddy.money.length === 2);
  assert.deepEqual(luis.money.map((m) => m.type), ['ok', 'no']);
  assert.deepEqual(ana.money.map((m) => [m.type, m.name]), [['sent', 'Freddy'], ['sent', 'Luis'], ['sent', 'Freddy'], ['sent', 'Luis'], ['sent', 'Luis']]);
});

test('en efectivo: quien guarda la plata anota lo que le dan y lo que devuelve', async () => {
  const { ana, all: [, freddy], room } = await betting(['Ana', 'Freddy']);
  await ok(ana, 'potCash', { pid: freddy.pid, amount: 3000 });
  await ok(ana, 'potCash', { pid: freddy.pid, amount: 5000, back: true });
  assert.equal(balance(freddy), 8000);
  await no(ana, 'potCash', { pid: freddy.pid, amount: 8100, back: true }, /tanto saldo/);
  await no(ana, 'potCash', { pid: freddy.pid, amount: 50 }, /cuánto/);
  await no(ana, 'potCash', { pid: 'nadie', amount: 1000 }, /ya no está/);
  await play(ana);
  await no(ana, 'potCash', { pid: freddy.pid, amount: 1000, back: true }, /termine la ronda/);
  await ok(ana, 'potCash', { pid: freddy.pid, amount: 1000 });
  assert.equal(balance(freddy), 8000);
  squares(room);
});

test('las llaves de cada quien solo las ve quien guarda la plata', async () => {
  const { ana, all: [, freddy, luis] } = await betting(['Ana', 'Freddy', 'Luis']);
  await until('Ana los tiene', () => Object.keys(ana.llaves || {}).length === 3);
  assert.equal(ana.llaves[freddy.pid], '3000000001');
  assert.equal(freddy.llaves, undefined);
  assert.equal(JSON.stringify([freddy.room, luis.room, ana.room]).includes('3000000001'), false, 'no viaja con el estado de la sala');
  assert.equal(freddy.room.pot.llave, '3000000000', 'el de Ana sí: ahí se pasa la plata');
  await no(luis, 'potSent', { amount: 1000, llave: '12345' }, /no está bien escrita/);
  // Si ahora la guarda Luis, los números pasan a ser cosa de él.
  await ok(ana, 'setKeeper', { pid: luis.pid });
  await until('Luis los recibe', () => luis.llaves?.[freddy.pid]);
  await no(ana, 'potCash', { pid: freddy.pid, amount: 1000 }, /quien guarda la plata/);
  await no(freddy, 'setKeeper', { pid: freddy.pid }, /Solo el cantor/);
  await ok(luis, 'setKeeper', { pid: luis.pid, llave: '+57 300 000 0009' });
  await until('todos ven a quién pasarle', () => freddy.room.pot.llave === '3000000009' && freddy.room.pot.keeper === luis.pid);
});

test('sirve cualquier llave de Bre-B, y lo que no lo es no pasa', () => {
  const good = { '300 111 2233': '3001112233', '+57 (300) 111-2233': '3001112233', '1.020.304.050': '1020304050', ' Ana.Perez@Correo.COM ': 'ana.perez@correo.com', '@ana1234': '@ana1234', '@ BBVA 300': '@BBVA300', '0012345678': '0012345678' };
  for (const [typed, llave] of Object.entries(good)) assert.equal(pozo.cleanLlave(typed), llave, typed);
  for (const typed of ['', null, {}, '12345', '300111223', '30011122334', '@a', 'ana@casa', 'Ana', '<b>x</b>@a.co', '@<img>', `@${'a'.repeat(100)}`]) assert.equal(pozo.cleanLlave(typed), '', String(typed));
});

test('el QR: solo imágenes, solo lo sube quien dirige o guarda la plata, y no viaja en las copias', async () => {
  const png = (n = 0) => `data:image/png;base64,${Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(3000, n)]).toString('base64')}`;
  const { ana, all: [, freddy, luis], room } = await betting();
  for (const image of ['hola', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:text/html;base64,PGI+', `data:image/png;base64,${Buffer.from('<script>alert(1)</script>').toString('base64')}`, `${png()}" onerror="x`, `data:image/png;base64,${'iVBORw0KGgo'.padEnd(400000, 'A')}`]) {
    await no(ana, 'potQr', { image }, /no sirve/);
  }
  assert.equal((await ana.send('getPotQr')).ok, false, 'todavía no hay');
  await no(freddy, 'potQr', { image: png() }, /lo sube el cantor/);
  const before = lastCopy(freddy).length;
  await ok(ana, 'potQr', { image: png() });
  await until('todos se enteran', () => freddy.room.pot.qr?.ready);
  assert.equal(JSON.stringify(freddy.room).includes('data:image'), false, 'la imagen no va en cada aviso');
  assert.equal((await freddy.send('getPotQr')).image, png());
  assert.ok(lastCopy(freddy).length < before + 200, 'ni en la copia');
  const outsider = await createRoom('Otro');
  assert.equal((await outsider.send('getPotQr')).ok, false, 'ni sale de la sala');

  // Tras un reinicio: vale la misma imagen, no otra.
  const copy = lastCopy(freddy);
  crash(room);
  const back = await comesBack(freddy, copy);
  await until('sabe que había uno', () => back.room?.pot.qr && !back.room.pot.qr.ready);
  await no(back, 'potQrBack', { image: png(1) }, /no es el QR/);
  await ok(back, 'potQrBack', { image: png() });
  assert.equal((await back.send('getPotQr')).image, png());

  // Si cambia quien guarda la plata, el QR se va con esa persona.
  const ana2 = await comesBack(ana);
  await ok(ana2, 'setKeeper', { pid: luis.pid, llave: '@luis99' });
  await until('sin QR', () => back.room.pot.qr === null && back.room.pot.llave === '@luis99');
});

test('cada ronda cobra los cartones, reparte el pozo y paga sola', async () => {
  const { ana, all: [, freddy, luis], room } = await betting(['Ana', 'Freddy', 'Luis'], { cards: 2 });
  await play(ana);
  assert.deepEqual([balance(ana), balance(freddy), balance(luis)], [8000, 8000, 8000]);
  assert.deepEqual(room.pot.round.prizes, { linea: 1800, 'carton-lleno': 4200 });
  squares(room);
  await wins(ana, freddy, ROW);
  assert.equal(balance(freddy), 9800);
  squares(room);
  await wins(ana, luis, ALL);
  assert.equal(balance(luis), 12200);
  assert.equal(pozo.inPlay(room.pot), 0);
  squares(room);
  // Otra ronda: vuelve a cobrar sin que nadie pase plata.
  await ok(ana, 'resetGame', { keepCards: true, start: true });
  assert.deepEqual([balance(ana), balance(freddy), balance(luis)], [6000, 7800, 10200]);
  assert.equal(room.pot.rounds, 1);
  squares(room);
});

test('con un solo premio, el pozo entero es de quien gana', async () => {
  const { ana, all: [, freddy], room } = await betting(['Ana', 'Freddy'], { mode: 'esquinas' });
  await play(ana);
  assert.deepEqual(room.pot.round.prizes, { esquinas: 2000 });
  await wins(ana, freddy, [0, 4, 20, 24]);
  assert.equal(balance(freddy), 11000);
  squares(room);
});

test('empate: el premio se parte por igual y no se pierde ni un peso', async () => {
  const { ana, all, room } = await betting(['Ana', 'Freddy', 'Luis', 'Marta'], { price: 100, first: 45, mode: 'linea' });
  const { cards } = playerOf(ana);
  for (const c of all.slice(1, 3)) playerOf(c).cards = cards;
  await play(ana);
  assert.equal(room.pot.round.prizes.linea, 400);
  await draw(ana, room, numsOf(cards[0], ROW));
  for (const c of all.slice(0, 3)) {
    for (const i of ROW) await mark(c, i);
    squares(room);
  }
  assert.deepEqual(all.map(balance), [10000 - 100 + 134, 10000 - 100 + 133, 10000 - 100 + 133, 9900]);
});

test('quien no ha puesto plata mira la ronda; al ponerla, juega la próxima o entra a esta', async () => {
  const { ana, all: [, freddy], room } = await betting(['Ana', 'Freddy']);
  const camila = listen(await joinRoom(ana.roomId, 'Camila'));
  await play(ana);
  assert.equal(playerOf(camila).spectator, true);
  assert.deepEqual(room.pot.round.stakes, { [ana.pid]: 1000, [freddy.pid]: 1000 });
  await no(camila, 'setCards', { count: 1 }, /alcanza el saldo/);
  await ok(camila, 'potSent', { amount: 10000 });
  await ok(ana, 'potConfirm', { pid: camila.pid, amount: 10000 });
  assert.equal(balance(camila), 10000, 'tener saldo no la mete a la ronda');
  await ok(camila, 'setCards', { count: 1 }); // "Entrar a esta ronda por $1.000"
  assert.equal(balance(camila), 9000);
  assert.deepEqual(room.pot.round.prizes, { linea: 900, 'carton-lleno': 2100 });
  assert.equal(playerOf(camila).spectator, false);
  await no(camila, 'setCards', { count: 1 }, /ya empezó/);
  assert.equal(balance(camila), 9000, 'un segundo toque no la cobra dos veces');
  squares(room);
});

test('a quien entra tarde no se le cobra sin preguntar, y lo suyo va a lo que falta por ganar', async () => {
  const { ana, all: [, freddy], room } = await betting(['Ana', 'Freddy']);
  await play(ana);
  await wins(ana, freddy, ROW);
  const luis = await joinRoom(ana.roomId, 'Luis');
  assert.deepEqual([luis.spectator, luis.late, playerOf(luis).cards.length], [true, false, 0]);
  await ok(ana, 'potCash', { pid: luis.pid, amount: 5000 });
  await ok(luis, 'setCards', { count: 1 });
  assert.deepEqual(room.pot.round.prizes, { linea: 600, 'carton-lleno': 2400 }, 'la línea ya se ganó: no cambia');
  await wins(ana, luis, ALL);
  assert.equal(balance(luis), 5000 - 1000 + 2400);
  squares(room);
  await no(await joinRoom(ana.roomId, 'Marta'), 'setCards', { count: 1 }, /ya se acabó/);
});

test('hacen falta dos con plata, y quien se queda sin saldo o descansa no paga', async () => {
  const { ana, all: [, freddy, luis], room } = await betting(['Ana', 'Freddy', 'Luis'], { price: 10000, mode: 'linea' });
  await ok(freddy, 'potRest', { on: true });
  await play(ana);
  assert.deepEqual([balance(ana), balance(freddy), balance(luis)], [0, 10000, 0]);
  assert.equal(playerOf(freddy).spectator, true);
  await wins(ana, luis, ROW);
  assert.equal(balance(luis), 20000);
  await ok(freddy, 'potRest', { on: true });
  const again = await ana.send('resetGame', { keepCards: true, start: true });
  assert.match(again.error, /Solo Luis tiene plata/);
  assert.equal(room.state, 'lobby');
  await no(ana, 'startGame', {}, /al menos dos/);
  await ok(freddy, 'potRest', { on: false });
  await play(ana);
  assert.deepEqual([balance(freddy), balance(luis)], [0, 10000]);
  assert.equal(playerOf(freddy).resting, false, 'el descanso es de una sola ronda');
  squares(room);
});

test('ronda sin terminar: a cada quien se le devuelve lo que puso, aunque ya hubiera una línea', async () => {
  const { ana, all, room } = await betting(['Ana', 'Freddy', 'Luis']);
  const [, freddy] = all;
  await play(ana);
  await wins(ana, freddy, ROW);
  assert.equal(balance(freddy), 9900);
  await ok(ana, 'resetGame', { keepCards: true });
  assert.deepEqual(all.map(balance), [10000, 10000, 10000]);
  assert.equal(room.pot.rounds, 0, 'esa ronda no cuenta');
  await until('se les avisa', () => all.every((c) => c.money.some((m) => m.type === 'refund' && m.amount === 1000)));
  squares(room);
});

test('quien se va a mitad de ronda deja su apuesta; si vuelve, sigue con sus cartones y no paga otra vez', async () => {
  const { ana, all: [, freddy], room } = await betting(['Ana', 'Freddy', 'Luis']);
  await play(ana);
  const had = playerOf(freddy).cards;
  await freddy.send('leaveRoom');
  assert.equal(pozo.sum(room.pot.round.prizes), 3000);
  assert.equal(room.pot.accounts.get(freddy.pid).balance, 9000, 'su saldo lo espera');
  squares(room);
  const back = await joinFrom(ana.roomId, 'freddy', 'cel-Freddy');
  assert.deepEqual([back.pid, back.back, back.spectator], [freddy.pid, true, false]);
  assert.deepEqual(playerOf(back).cards, had);
  assert.equal(balance(back), 9000);
});

test('quien salió y vuelve con su nombre recupera su cuenta; otro con el mismo nombre no se la quita', async () => {
  const { ana, all: [, freddy] } = await betting(['Ana', 'Freddy']);
  const impostor = await joinRoom(ana.roomId, 'Freddy');
  assert.deepEqual([impostor.ok, impostor.taken], [false, { name: 'Freddy', money: true }], 'Freddy sigue en la sala');
  await freddy.send('leaveRoom');
  assert.equal((await joinRoom(ana.roomId, 'Freddy')).ok, false, 'salió, pero su saldo lo espera a él');
  const back = await joinFrom(ana.roomId, 'FREDDY', 'cel-Freddy');
  assert.equal(back.pid, freddy.pid);
  assert.equal(balance(back), 10000);
  // Se le apagó el celular: con el mismo aparato vuelve a su puesto, no a uno nuevo.
  back.socket.disconnect();
  await until('se desconecta', () => !playerOf(back).online);
  const c = await client();
  const again = await c.send('joinRoom', { roomId: ana.roomId, name: 'Freddy', device: 'cel-Freddy' });
  assert.deepEqual([again.ok, again.key], [true, back.key]);
  assert.equal(rooms.get(ana.roomId).players.size, 2);
});

test('si quien guarda la plata solo dirige y se sale, al volver sigue guardándola', async () => {
  const ana = await createRoom('Ana', { cards: 1, play: false });
  const luis = await joinRoom(ana.roomId, 'Luis');
  await ok(ana, 'setPot', { on: true, llave: '3000000000' });
  assert.equal(balance(ana), 0, 'no juega: no pone');
  await ana.send('leaveRoom');
  const back = await joinRoom(ana.roomId, 'Ana');
  assert.equal(potOf(luis).keeper, back.pid);
});

test('al cerrar las cuentas todo cuadra, se marca a quién se le pagó y se empieza de cero', async () => {
  const { ana, all: [, freddy, luis], room } = await betting(['Ana', 'Freddy', 'Luis']);
  await play(ana);
  await no(ana, 'potClose', {}, /terminar la ronda/);
  await wins(ana, freddy, ROW);
  await wins(ana, freddy, ALL);
  await ok(ana, 'resetGame', { keepCards: true });
  await ok(luis, 'potSent', { amount: 2000 });
  await no(ana, 'potClose', {}, /Falta confirmar lo que pasó Luis/);
  await ok(ana, 'potConfirm', { pid: luis.pid, amount: 2000, ok: false });
  await no(ana, 'potPaid', { pid: freddy.pid }, /cerrar las cuentas/);
  await ok(ana, 'potClose');
  await no(ana, 'startGame', {}, /cerrando las cuentas/);
  await no(ana, 'setPot', { price: 2000 }, /cerrando/);
  await no(luis, 'potSent', { amount: 2000 }, /no se está apostando/);
  await ok(ana, 'potClose', { on: false }); // "Seguir jugando"
  await ok(ana, 'potClose');
  assert.deepEqual([balance(ana), balance(freddy), balance(luis)], [9000, 12000, 9000]);
  await ok(ana, 'potPaid', { pid: freddy.pid });
  await no(ana, 'potPaid', { pid: freddy.pid }, /no le queda nada/);
  squares(room);
  await no(ana, 'potEnd', {}, /Falta pagarle a Luis/);
  await ok(ana, 'potPaid', { pid: freddy.pid, on: false }); // se equivocó
  assert.equal(balance(freddy), 12000);
  await ok(ana, 'potPaid', { pid: freddy.pid });
  await ok(ana, 'potPaid', { pid: luis.pid });
  assert.equal(pozo.held(room.pot), 9000, 'en la mano le queda justo lo suyo');
  await ok(ana, 'potEnd');
  assert.deepEqual([room.pot.on, room.pot.rounds, balance(freddy), balance(luis)], [false, 0, 0, 0]);
  assert.equal(room.pot.price, 1000, 'recuerda cómo se jugó');
  await until('los celulares borran su copia', () => freddy.copies[freddy.copies.length - 1].copy === null);
});

// --- El servidor se reinicia ---
const lastCopy = (c) => c.copies.filter((x) => x.copy).pop().copy;
const upToDate = (room, c) => until('su copia está al día', () => c.copies.length && lastCopy(c) === room.copy.text);
function crash(room) { // como si el servidor arrancara de cero: no queda nada de la sala
  clearTimeout(room.autoTimer);
  clearTimeout(room.cleanupTimer);
  clearTimeout(room.hostTimer);
  rooms.delete(room.id);
  io.in(room.id).disconnectSockets(true);
}
async function comesBack(c, copy = lastCopy(c)) {
  const n = listen(await client());
  Object.assign(n, await n.send('rejoinRoom', { roomId: c.roomId, key: c.key, copy }));
  return n;
}

test('un saldo que no es redondo se puede devolver completo', async () => {
  const { ana, all: [, freddy] } = await betting(['Ana', 'Freddy'], { price: 500, mode: 'linea-completa' });
  accountOf(freddy).balance = 9233;
  accountOf(ana).balance += 767;
  await no(ana, 'potCash', { pid: freddy.pid, amount: 9200.5, back: true }, /de \$100/);
  await no(ana, 'potCash', { pid: freddy.pid, amount: 9233 }, /de \$100/);
  await ok(ana, 'potCash', { pid: freddy.pid, amount: 9233, back: true });
  assert.equal(balance(freddy), 0);
  squares(rooms.get(ana.roomId));
});

test('si el servidor se reinicia, el primero que vuelve recupera la sala con los saldos de todos', async () => {
  const { ana, all: [, freddy, luis], room } = await betting(['Ana', 'Freddy', 'Luis']);
  await play(ana);
  await wins(ana, freddy, ROW);
  await wins(ana, freddy, ALL);
  await ok(ana, 'resetGame', { keepCards: true, start: true }); // va una segunda ronda
  for (const c of [ana, freddy, luis]) await upToDate(room, c);
  crash(room);
  const luis2 = await comesBack(luis);
  assert.deepEqual([luis2.ok, luis2.recovered.refunded, luis2.pid], [true, true, luis.pid]);
  const now = rooms.get(room.id);
  assert.equal(now.state, 'lobby');
  assert.deepEqual([ana, freddy, luis].map((c) => now.pot.accounts.get(c.pid).balance), [9000, 12000, 9000], 'lo de la ronda que iba, devuelto');
  assert.equal(now.pot.rounds, 1);
  squares(now);
  const ana2 = await comesBack(ana);
  assert.deepEqual([ana2.ok, ana2.isHost], [true, true], 'y Ana sigue dirigiendo');
  assert.equal(ana2.room.pot.llave, '3000000000');
  await until('y guardando la plata', () => ana2.llaves?.[freddy.pid] === '3000000001');
  const freddy2 = await comesBack(freddy);
  await play(ana2);
  assert.equal(balance(freddy2), 11000);
  squares(now);
});

test('sin la copia, o con una cambiada, vieja o de otra sala, no se recupera nada', async () => {
  const { ana, room } = await betting(['Ana', 'Freddy']);
  await upToDate(room, ana);
  const good = lastCopy(ana);
  const data = sealer.open(good);
  crash(room);
  const other = pozo.makeSealer('otra clave').seal(data);
  const flipped = Buffer.from(good, 'base64');
  flipped[40] ^= 1;
  for (const copy of [undefined, '', 'hola', 7, {}, other, flipped.toString('base64'), sealer.seal({ ...data, at: Date.now() - 4 * 86400000 }), sealer.seal({ ...data, room: 'ZZZZ' })]) {
    const c = await comesBack(ana, copy === undefined ? null : copy);
    assert.deepEqual([c.ok, c.error], [false, 'room-gone']);
  }
  assert.equal((await comesBack(ana, good)).ok, true);
});

test('si vuelve primero alguien con una copia vieja, manda la más nueva', async () => {
  const { ana, all: [, freddy], room } = await betting(['Ana', 'Freddy', 'Luis']);
  const old = lastCopy(freddy);
  await ok(ana, 'potCash', { pid: freddy.pid, amount: 7000 });
  await until('Ana tiene la nueva', () => sealer.open(lastCopy(ana)).pot.accounts.some((a) => a.balance === 17000));
  const fresh = lastCopy(ana);
  crash(room);
  const freddy2 = await comesBack(freddy, old);
  assert.equal(balance(freddy2), 10000);
  const ana2 = await comesBack(ana, fresh);
  assert.equal(balance(freddy2), 17000);
  await until('Freddy lo ve', () => freddy2.room.pot.people.find((p) => p.pid === freddy.pid).balance === 17000);
  // Y al revés, una vieja no pisa lo que ya se movió.
  await ok(ana2, 'potCash', { pid: freddy.pid, amount: 1000 });
  freddy2.socket.disconnect();
  const freddy3 = await comesBack(freddy, fresh);
  assert.equal(balance(freddy3), 18000);
});

test('con la copia nueva llegan también los cartones que se fijaron, y nadie queda repetido', async () => {
  const { ana, all: [, freddy, luis], room } = await betting(['Ana', 'Freddy', 'Luis']);
  await ok(ana, 'potCash', { pid: luis.pid, amount: balance(luis), back: true }); // Luis, sin saldo: si tarda, sale de la lista
  await until('Freddy la tiene', () => sealer.open(lastCopy(freddy)).pot.accounts.some((a) => a.pid === luis.pid && a.balance === 0));
  const old = lastCopy(freddy);
  await ok(ana, 'setCardsPerPlayer', { count: 3 });
  await ok(ana, 'potCash', { pid: freddy.pid, amount: 1000 });
  await until('Ana tiene la nueva', () => sealer.open(lastCopy(ana)).game.cardsPerPlayer === 3 && sealer.open(lastCopy(ana)).ver > sealer.open(old).ver);
  const fresh = lastCopy(ana);
  crash(room);
  h.TIMING.away = 60;
  try {
    const freddy2 = await comesBack(freddy, old);
    freddy2.socket.on('yourCards', (d) => { freddy2.dealt = d.cards.length; });
    const now = rooms.get(room.id);
    await until('Luis sale de la lista', () => now.away.has(luis.key));
    await comesBack(ana, fresh);
    assert.deepEqual([...now.players.values()].map((p) => [p.name, p.cards.length]).sort(), [['Ana', 3], ['Freddy', 3], ['Luis', 3]]);
    await until('Freddy ve los tres', () => freddy2.dealt === 3);
    assert.equal(now.away.size, 0);
  } finally { h.TIMING.away = 120000; }
});

test('quien salió y volvió a entrar no queda repetido al recuperar con una copia vieja y después una nueva', async () => {
  const { ana, all: [, freddy, luis], room } = await betting(['Ana', 'Freddy', 'Luis']);
  await upToDate(room, freddy);
  const old = lastCopy(freddy);
  await luis.send('leaveRoom');
  const again = await client();
  const r = await again.send('joinRoom', { roomId: room.id, name: 'Luis', device: 'cel-Luis', copy: null });
  assert.deepEqual([r.ok, r.pid, r.key === luis.key], [true, luis.pid, false], 'su misma cuenta, en otro puesto');
  await ok(ana, 'potCash', { pid: luis.pid, amount: 3000 });
  await until('Ana tiene la nueva', () => sealer.open(lastCopy(ana)).pot.accounts.some((a) => a.pid === luis.pid && a.balance === 13000));
  const fresh = lastCopy(ana);
  const list = () => [...rooms.get(room.id).players.values()].map((p) => p.name).sort();

  crash(room);
  await comesBack(freddy, old);
  await comesBack(ana, fresh);
  assert.deepEqual(list(), ['Ana', 'Freddy', 'Luis']);
  const luis2 = await comesBack({ roomId: room.id, key: r.key }, fresh);
  assert.deepEqual([luis2.ok, luis2.pid, balance(luis2)], [true, luis.pid, 13000]);

  // Si ya está adentro con el puesto de antes, ese es el que vale: no se le saca ni se le duplica.
  crash(rooms.get(room.id));
  await comesBack(freddy, old);
  const luis3 = await comesBack(luis, old);
  assert.equal(luis3.ok, true);
  await comesBack(ana, fresh);
  assert.deepEqual(list(), ['Ana', 'Freddy', 'Luis']);
  assert.equal(balance(luis3), 13000);
  squares(rooms.get(room.id));
});

test('en la sala recuperada, un corte de conexión no cambia nada', async () => {
  const { ana, all: [, freddy, luis], room } = await betting(['Ana', 'Freddy', 'Luis']);
  for (const c of [ana, freddy, luis]) await upToDate(room, c);
  crash(room);
  const luis2 = await comesBack(luis);
  assert.equal(luis2.isHost, true, 'mientras vuelve Ana, dirige quien llegó');
  const now = rooms.get(room.id);
  await upToDate(now, luis2);
  const his = lastCopy(luis2); // de cuando dirigía Luis
  const ana2 = await comesBack(ana);
  assert.equal(ana2.isHost, true);
  luis2.socket.disconnect();
  const { pot } = now;
  const luis3 = await comesBack(luis, his);
  assert.deepEqual([luis3.isHost, now.pot === pot, now.hostKey], [false, true, ana.key]);
});

test('también se recupera entrando con el código, y unas cuentas ya pagadas no reviven', async () => {
  const { ana, all: [, freddy], room } = await betting(['Ana', 'Freddy']);
  await upToDate(room, freddy);
  const copy = lastCopy(freddy);
  crash(room);
  const c = await client();
  const r = await c.send('joinRoom', { roomId: room.id, name: 'Freddy', device: 'cel-Freddy', copy });
  assert.deepEqual([r.ok, r.key, r.pid], [true, freddy.key, freddy.pid]);
  const ana2 = await comesBack(ana, copy);
  await ok(ana2, 'potClose');
  await ok(ana2, 'potPaid', { pid: freddy.pid });
  await ok(ana2, 'potEnd');
  assert.equal(closedPots.has(sealer.open(copy).id), true);
  crash(rooms.get(room.id));
  assert.equal((await comesBack(ana, copy)).error, 'room-gone');
});

test('la TV que volvió antes que los celulares regresa a la sala recuperada', async () => {
  const tv = await h.screen();
  const ana = listen(await joinRoom(tv.roomId, 'Ana'));
  const luis = await joinRoom(tv.roomId, 'Luis');
  await ok(ana, 'setPot', { on: true });
  const room = rooms.get(tv.roomId);
  await upToDate(room, ana);
  crash(room);
  const tv2 = await h.screen({ roomId: tv.roomId, key: tv.key });
  assert.notEqual(tv2.roomId, tv.roomId, 'sola no puede: abre otra');
  await comesBack(ana);
  await until('vuelve a la suya', () => tv2.moved?.roomId === tv.roomId);
  assert.equal(rooms.has(tv2.roomId), false);
  await until('y la muestra', () => tv2.room.id === tv.roomId && tv2.room.screens === 1);
  assert.ok(luis);
});

test('la clave: en Render sale de BINGO_CLAVE; en la casa, de un archivo que solo lee su dueño', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bingo-clave-'));
  assert.deepEqual(pozo.loadSecret(dir, { RENDER: 'true', BINGO_CLAVE: 'abc' }), { secret: 'abc', safe: true });
  const loose = pozo.loadSecret(dir, { RENDER: 'true' });
  assert.equal(loose.safe, false);
  assert.notEqual(loose.secret, pozo.loadSecret(dir, { RENDER: 'true' }).secret);
  assert.equal(fs.existsSync(path.join(dir, '.clave')), false);
  const home = pozo.loadSecret(dir, {});
  assert.deepEqual(pozo.loadSecret(dir, {}), home, 'al reiniciar es la misma');
  assert.equal(home.safe, true);
  assert.equal(fs.statSync(path.join(dir, '.clave')).mode & 0o777, 0o600);
  fs.rmSync(dir, { recursive: true });
});

// --- Al azar: miles de movimientos en cualquier orden ---
test('pase lo que pase y en el orden que sea, las cuentas cuadran', async () => {
  let seed = 20261228;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
  const pick = (list) => list[rnd(list.length)];
  const { ana, all, room } = await betting(['Ana', 'Freddy', 'Luis', 'Marta', 'Sofía'], { price: 700, first: 35 });
  const seen = {};
  for (let step = 0; step < 900; step++) {
    const c = pick(all);
    const { pid } = c;
    const amount = pick([100, 700, 1300, 5000, 9900]);
    const [event, data, by] = pick([
      ['potSent', { amount }, c], ['potUnsent', {}, c], ['potConfirm', { pid, amount: accountOf(c)?.pending }, ana], ['potConfirm', { pid, amount: accountOf(c)?.pending, ok: false }, ana],
      ['potCash', { pid, amount }, ana], ['potCash', { pid, amount, back: true }, ana], ['potRest', { on: rnd(3) === 0 }, c], ['setPot', { price: pick([100, 700, 2500]), first: pick([20, 35, 50]) }, ana],
      ['setCardsPerPlayer', { count: rnd(5) }, ana], ['setCards', { count: 1 + rnd(4) }, c], ['setGameMode', { mode: pick(['linea', 'linea-completa', 'esquinas']) }, ana],
      ['startGame', {}, ana], ['startGame', {}, ana], ['resetGame', { keepCards: rnd(2) === 0, start: rnd(2) === 0 }, ana], ['draw', {}, ana], ['draw', {}, ana], ['draw', {}, ana], ['draw', {}, ana],
    ]);
    if (event === 'draw') {
      if (room.state !== 'playing') continue;
      await ana.send('toggleAutoDraw', { on: false });
      for (let i = 0; i < 12; i++) await ana.send('drawBall');
      for (const who of all) {
        const p = playerOf(who);
        if (p.spectator) continue;
        for (const [ci, card] of p.cards.entries()) for (const [i, cell] of card.cells.entries()) if (room.calledNumbers.includes(cell.num) && !p.marked[ci].has(i)) await mark(who, i, true, ci);
      }
      if (Object.keys(room.winners).length) seen.gano = (seen.gano || 0) + 1;
    } else {
      const r = await by.send(event, data);
      if (r.ok) seen[event] = (seen[event] || 0) + 1;
    }
    squares(room);
  }
  for (const event of ['potSent', 'potConfirm', 'potCash', 'setPot', 'setCards', 'startGame', 'resetGame', 'gano']) assert.ok(seen[event] > 5, `${event}: ${seen[event]}`);
  assert.ok(room.pot.rounds > 3, `${room.pot.rounds} rondas completas`);
});
