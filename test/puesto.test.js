// Una persona, un puesto: entrar desde otro navegador no debe dejar dos Eduardos en la lista.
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

const { rooms, until, client, createRoom } = h;
const seat = (room, name) => [...room.players.values()].find((p) => p.name === name);
const names = (room) => [...room.players.values()].map((p) => p.name).sort().join(', ');
const ids = (p) => p.cards.map((c) => c.id).join();

// Entra a la sala desde el navegador `device`. `watching`: alguien tiene esa página a la vista.
async function enter(roomId, name, device, { watching, ...data } = {}) {
  const c = await client();
  c.watching = watching;
  if (watching !== undefined) c.socket.on('here', (reply) => reply(c.watching));
  c.socket.on('youWereRemoved', (d) => { c.removed = d; });
  c.socket.on('claimWait', (d) => { c.wait = d; });
  c.answer = null;
  const sent = c.send('joinRoom', { roomId, name, device, ...data }).then((r) => { Object.assign(c, r); c.answer = r; return r; }, () => {});
  c.done = sent;
  if (!data.mine) await sent;
  return c;
}
async function party(...guests) {
  const ana = await createRoom('Ana', { cards: 1, device: 'cel-ana' });
  const all = [];
  for (const name of guests) all.push(await enter(ana.roomId, name, `cel-${name}`));
  return { ana, room: rooms.get(ana.roomId), all };
}
async function gone(room, name, c) {
  c.socket.disconnect();
  await until(`${name} se desconecta`, () => !seat(room, name).online);
}
const claimSeen = (c) => until('le preguntan', () => c.room.claims.length && c.room.claims[0].id);
// Todos con $10.000, ya confirmados por Ana.
async function betting(...guests) {
  const p = await party(...guests);
  await p.ana.send('setPot', { on: true, price: 1000, buyIn: 10000, llave: '3000000000' });
  for (const c of p.all) {
    await c.send('potSent', {});
    assert.equal((await p.ana.send('potConfirm', { pid: c.pid, amount: 10000 })).ok, true);
  }
  return p;
}

test('un nombre que ya está en la sala no entra dos veces: se pregunta si es esa persona', async () => {
  const { room, all: [edu] } = await party('Eduardo');
  await gone(room, 'Eduardo', edu);
  for (const name of ['Eduardo', 'EDUARDO', '  eduardo ', 'Éduardo']) {
    const c = await enter(room.id, name, 'otro');
    assert.deepEqual([c.ok, c.answer.taken], [false, { name: 'Eduardo', money: false }], name);
    assert.match(c.answer.error, /ya hay alguien que se llama Eduardo/, 'una versión vieja de la app también lo entiende');
  }
  assert.equal(names(room), 'Ana, Eduardo');
  const other = await enter(room.id, 'Eduardo M', 'otro');
  assert.equal(other.ok, true, 'con otro nombre sí entra');
  assert.notEqual(other.pid, edu.pid);
});

test('si dice que sí, vuelve a su puesto con sus cartones, y desde ahí ese navegador ya es conocido', async () => {
  const { room, all: [edu] } = await party('Eduardo');
  const before = ids(seat(room, 'Eduardo'));
  await gone(room, 'Eduardo', edu);
  const back = await enter(room.id, 'eduardo', 'safari', { mine: true });
  await back.done;
  assert.deepEqual([back.ok, back.pid, back.key, back.returned, back.name], [true, edu.pid, edu.key, true, 'Eduardo']);
  assert.equal(ids(seat(room, 'Eduardo')), before);
  assert.equal(names(room), 'Ana, Eduardo');
  await gone(room, 'Eduardo', back);
  for (const device of ['cel-Eduardo', 'safari']) {
    const again = await enter(room.id, 'Eduardo', device);
    assert.deepEqual([again.ok, again.pid], [true, edu.pid], `${device} entra sin preguntas`);
  }
});

test('la partida empezada: vuelve con sus marcas y puede ganar', async () => {
  const { ana, room, all: [edu] } = await party('Eduardo');
  await ana.send('setGameMode', { mode: 'esquinas' });
  await h.startManual(ana);
  const card = seat(room, 'Eduardo').cards[0];
  await h.draw(ana, room, h.numsOf(card, [0, 4, 20, 24]));
  for (const i of [0, 4, 20]) await h.mark(edu, i);
  await gone(room, 'Eduardo', edu);
  const back = await enter(room.id, 'Eduardo', 'safari', { mine: true });
  await back.done;
  assert.equal(seat(room, 'Eduardo').marked[0].size, 3);
  await h.mark(back, 24);
  await until('gana', () => ana.winners.length === 1);
  assert.equal(ana.winners[0].name, 'Eduardo');
});

test('la página de antes quedó detrás de otra app: entra de una vez y la de antes se cierra', async () => {
  const { room } = await party();
  for (const [i, watching] of [false, undefined].entries()) { // contesta que no la miran, o no contesta (dormida)
    const name = `Eduardo ${i}`;
    const old = await enter(room.id, name, 'safari', { watching });
    const now = await enter(room.id, name, 'whatsapp', { mine: true });
    await now.done;
    assert.deepEqual([now.ok, now.pid], [true, old.pid]);
    await until('la de antes se entera', () => old.removed);
    assert.deepEqual(old.removed, { moved: true, roomId: room.id });
    assert.equal(seat(room, name).online, true);
    assert.equal(seat(room, name).id, now.socket.id);
  }
});

test('si alguien está jugando ahí en ese momento, decide él o el cantor, y nadie más', async () => {
  const { ana, room, all: [luis] } = await party('Luis');
  const edu = await enter(room.id, 'Eduardo', 'safari', { watching: true });
  const one = await enter(room.id, 'Eduardo', 'otro', { mine: true });
  const id = await claimSeen(ana);
  await until('sabe a quién se le preguntó', () => one.wait);
  assert.deepEqual(one.wait, { name: 'Eduardo', by: ['Ana'], busy: true, money: false });
  assert.equal(one.answer, null, 'todavía no entra');
  const no = await luis.send('claimAnswer', { id, ok: true });
  assert.match(no.error, /quien dirige/);
  await edu.send('claimAnswer', { id, ok: false });
  await one.done;
  assert.deepEqual([one.ok, one.answer.denied, one.answer.taken.name], [false, true, 'Eduardo']);
  await until('se quita el aviso', () => !ana.room.claims.length);
  assert.equal(edu.removed, undefined, 'sigue jugando');

  const two = await enter(room.id, 'Eduardo', 'compu', { mine: true });
  await ana.send('claimAnswer', { id: await claimSeen(ana), ok: true });
  await two.done;
  assert.deepEqual([two.ok, two.pid], [true, edu.pid]);
  await until('la de antes se cierra', () => edu.removed);
  assert.equal(names(room), 'Ana, Eduardo, Luis');
});

test('mientras espera, el otro celular se guarda: entra solo, sin que nadie conteste', async () => {
  const { ana, room } = await party();
  const edu = await enter(room.id, 'Eduardo', 'safari', { watching: true });
  const now = await enter(room.id, 'Eduardo', 'whatsapp', { mine: true });
  await claimSeen(ana);
  await h.sleep(260);
  assert.equal(now.answer, null, 'mientras lo mira, no');
  edu.watching = false; // un iPhone tarda unos segundos en decirlo
  await now.done;
  assert.deepEqual([now.ok, now.pid], [true, edu.pid]);
  await until('la de antes se cierra', () => edu.removed);
  assert.equal(names(room), 'Ana, Eduardo');
});

test('mientras espera: si el otro celular se cierra, entra solo; si se cansa, se quita el aviso', async () => {
  const { ana, room } = await party();
  const edu = await enter(room.id, 'Eduardo', 'safari', { watching: true });
  const tired = await enter(room.id, 'Eduardo', 'b', { mine: true });
  await claimSeen(ana);
  tired.socket.emit('claimCancel');
  await until('se quita', () => !ana.room.claims.length);
  const cut = await enter(room.id, 'Eduardo', 'c', { mine: true });
  await claimSeen(ana);
  cut.socket.disconnect();
  await until('se quita también', () => !ana.room.claims.length);
  const now = await enter(room.id, 'Eduardo', 'd', { mine: true });
  await claimSeen(ana);
  edu.socket.disconnect();
  await now.done;
  assert.deepEqual([now.ok, now.pid, ana.room.claims.length], [true, edu.pid, 0]);
  assert.equal(names(room), 'Ana, Eduardo');
});

test('con saldo, no basta con decir que sí: lo confirma el cantor, y la plata queda igual', async () => {
  const { ana, room, all: [edu, luis] } = await betting('Eduardo', 'Luis');
  const total = () => [...room.pot.accounts.values()].reduce((n, a) => n + a.balance, 0);
  const had = total();
  await gone(room, 'Eduardo', edu);
  const ask = await enter(room.id, 'Eduardo', 'otro');
  assert.deepEqual(ask.answer.taken, { name: 'Eduardo', money: true });
  const fake = await enter(room.id, 'Eduardo', 'otro', { mine: true });
  const id = await claimSeen(ana);
  await until('sabe a quién se le preguntó', () => fake.wait);
  assert.deepEqual(fake.wait, { name: 'Eduardo', by: ['Ana'], busy: false, money: true });
  assert.equal((await luis.send('claimAnswer', { id, ok: true })).ok, false);
  await ana.send('claimAnswer', { id, ok: false });
  await fake.done;
  assert.deepEqual([fake.ok, seat(room, 'Eduardo').online], [false, false]);

  const real = await enter(room.id, 'Eduardo', 'safari', { mine: true });
  await ana.send('claimAnswer', { id: await claimSeen(ana), ok: true });
  await real.done;
  assert.deepEqual([real.ok, real.pid], [true, edu.pid]);
  assert.equal(room.pot.accounts.get(edu.pid).balance, 10000);
  assert.equal(room.pot.accounts.size, 3);
  assert.equal(total(), had);
});

test('quien se salió dejando saldo: su navegador entra directo; desde otro, se confirma', async () => {
  const { ana, room, all: [edu] } = await betting('Eduardo');
  await edu.send('leaveRoom');
  const other = await enter(room.id, 'Eduardo', 'otro');
  assert.deepEqual(other.answer.taken, { name: 'Eduardo', money: true });
  const mine = await enter(room.id, 'Eduardo', 'cel-Eduardo');
  assert.deepEqual([mine.ok, mine.pid], [true, edu.pid]);
  await mine.send('leaveRoom');
  const wait = await enter(room.id, 'Eduardo', 'otro', { mine: true });
  await ana.send('claimAnswer', { id: await claimSeen(ana), ok: true });
  await wait.done;
  assert.deepEqual([wait.ok, wait.pid, room.pot.accounts.get(edu.pid).balance], [true, edu.pid, 10000]);
});

test('el puesto de quien guarda la plata de todos también se confirma; el suyo solo, no', async () => {
  const alone = await party();
  await alone.ana.send('setPot', { on: true, llave: '3000000000' });
  await gone(alone.room, 'Ana', alone.ana);
  const back = await enter(alone.room.id, 'Ana', 'safari', { mine: true });
  await back.done;
  assert.deepEqual([back.ok, back.isHost], [true, true], 'nadie más ha puesto plata: entra de una vez');

  const { ana, room, all: [luis] } = await betting('Luis');
  await gone(room, 'Ana', ana);
  await until('Luis queda dirigiendo', () => room.hostKey === luis.key);
  const again = await enter(room.id, 'Ana', 'safari', { mine: true });
  const id = await claimSeen(luis);
  assert.equal(again.answer, null);
  await luis.send('claimAnswer', { id, ok: true });
  await again.done;
  assert.deepEqual([again.ok, again.pid, again.isHost, room.pot.keeper], [true, ana.pid, true, ana.pid]);
});

test('si no hay nadie que lo confirme, se le pregunta al primero que vuelva', async () => {
  const { ana, room, all: [edu] } = await betting('Eduardo');
  await gone(room, 'Eduardo', edu);
  await gone(room, 'Ana', ana);
  const wait = await enter(room.id, 'Eduardo', 'otro', { mine: true });
  await until('sabe que no hay nadie', () => wait.wait);
  assert.deepEqual([wait.wait.by, wait.answer], [[], null]);
  const back = await client();
  await back.send('rejoinRoom', { roomId: room.id, key: ana.key });
  await until('ahora sí', () => wait.wait.by.join() === 'Ana');
  await back.send('claimAnswer', { id: await claimSeen(back), ok: true });
  await wait.done;
  assert.equal(wait.ok, true);
});

test('la sala se cierra mientras espera: se le dice, y no queda nada colgado', async () => {
  const { ana, room } = await party();
  const edu = await enter(room.id, 'Eduardo', 'safari', { watching: true });
  const wait = await enter(room.id, 'Eduardo', 'otro', { mine: true });
  await claimSeen(ana);
  await edu.send('leaveRoom'); // ese nombre queda libre
  await wait.done;
  assert.deepEqual([wait.ok, wait.returned], [true, undefined], 'entra como alguien nuevo');
  const last = await enter(room.id, 'Ana', 'otro', { mine: true });
  await last.done;
  assert.equal(last.ok, true);
  const luis = await enter(room.id, 'Luis', 'x', { watching: true });
  const late = await enter(room.id, 'Luis', 'y', { mine: true });
  await until('espera', () => room.claims.size === 1);
  for (const c of [last, wait]) await c.send('leaveRoom');
  room.claims.forEach((c) => { c.enter = () => {}; }); // que no entre él: se cierra la sala
  await luis.send('leaveRoom');
  await late.done;
  assert.deepEqual([late.ok, late.answer.gone, rooms.has(room.id)], [false, true, false]);
});

test('en la sala de espera, quien lleva rato desconectado sale de la lista y al volver recupera su puesto', async () => {
  h.TIMING.away = 250;
  const { ana, room, all: [edu, luis] } = await party('Eduardo', 'Luis');
  const cards = ids(seat(room, 'Eduardo'));
  await gone(room, 'Eduardo', edu);
  await h.sleep(60);
  assert.equal(names(room), 'Ana, Eduardo, Luis', 'un corte corto no lo saca');
  await until('sale de la lista de todos', () => luis.room.players.length === 2);
  const back = await client();
  assert.equal((await back.send('checkSession', { roomId: room.id, key: edu.key })).ok, true);
  const r = await back.send('rejoinRoom', { roomId: room.id, key: edu.key });
  assert.deepEqual([r.ok, r.pid, ids(seat(room, 'Eduardo'))], [true, edu.pid, cards]);
  assert.equal(room.away.size, 0);

  back.socket.disconnect();
  await until('sale otra vez', () => ana.room.players.length === 2);
  assert.deepEqual((await enter(room.id, 'Eduardo', 'otro')).answer.taken, { name: 'Eduardo', money: false }, 'su nombre lo sigue esperando');
  const other = await enter(room.id, 'Eduardo', 'otro', { mine: true });
  await other.done;
  assert.deepEqual([other.pid, ids(seat(room, 'Eduardo'))], [edu.pid, cards]);
});

test('con saldo no sale de la lista, y el cantor tampoco', async () => {
  h.TIMING.away = 60;
  const { ana, room, all: [edu, luis] } = await betting('Eduardo', 'Luis');
  const eva = await enter(room.id, 'Eva', 'cel-eva');
  await gone(room, 'Eduardo', edu);
  await gone(room, 'Eva', eva);
  await until('Eva sale', () => ana.room.players.length === 3);
  assert.equal(names(room), 'Ana, Eduardo, Luis');
  h.TIMING.hostGrace = 60000;
  await gone(room, 'Ana', ana);
  h.TIMING.hostGrace = 0;
  await h.sleep(150);
  await luis.send('potRest', { on: true });
  assert.equal(names(room), 'Ana, Eduardo, Luis');
});

test('a mitad de partida no se toca a nadie; en la ronda siguiente ya no recibe cartones, y si vuelve entra tarde', async () => {
  h.TIMING.away = 60;
  const { ana, room, all: [edu] } = await party('Eduardo', 'Luis');
  await ana.send('setGameMode', { mode: 'carton-lleno' });
  await h.startManual(ana);
  await gone(room, 'Eduardo', edu);
  await h.sleep(120);
  await h.draw(ana, room, [1]);
  assert.equal(names(room), 'Ana, Eduardo, Luis');
  await ana.send('resetGame', { keepCards: true, start: true });
  await ana.send('toggleAutoDraw', { on: false });
  assert.deepEqual([room.state, names(room)], ['playing', 'Ana, Luis']);
  await h.draw(ana, room, [3, 18, 33, 48, 63]);
  const back = await client();
  const r = await back.send('rejoinRoom', { roomId: room.id, key: edu.key });
  assert.deepEqual([r.ok, r.pid, r.late, r.spectator], [true, edu.pid, true, false]);
  const p = seat(room, 'Eduardo');
  assert.equal(p.cards.length, 1);
  const out = p.cards[0].cells.flatMap((c, i) => ([3, 18, 33, 48, 63].includes(c.num) ? [i] : []));
  assert.deepEqual([...p.marked[0]].sort((a, b) => a - b), out, 'con lo que ya salió marcado');
});

test('si se van los que estaban, los que salieron de la lista todavía pueden volver', async () => {
  h.TIMING.away = 60;
  const { ana, room, all: [edu] } = await party('Eduardo');
  await gone(room, 'Eduardo', edu);
  await until('sale de la lista', () => ana.room.players.length === 1);
  await ana.send('leaveRoom');
  assert.equal(rooms.has(room.id), true);
  const back = await client();
  const r = await back.send('rejoinRoom', { roomId: room.id, key: edu.key });
  assert.deepEqual([r.ok, r.isHost], [true, true]);
});

test('apostando, si el servidor se reinicia también vuelve quien no salía en la lista', async () => {
  h.TIMING.away = 60;
  const { ana, room, all: [edu] } = await betting('Eduardo');
  let copy = '';
  ana.socket.on('potCopy', (d) => { copy = d.copy; });
  const eva = await enter(room.id, 'Eva', 'cel-eva');
  await gone(room, 'Eva', eva);
  await until('Eva sale', () => ana.room.players.length === 2);
  await until('hay copia', () => copy);
  for (const c of [ana, edu]) c.socket.disconnect();
  clearTimeout(room.cleanupTimer); clearTimeout(room.hostTimer); clearTimeout(room.sweepTimer);
  rooms.delete(room.id);
  const back = await client();
  assert.equal((await back.send('rejoinRoom', { roomId: room.id, key: ana.key, copy })).ok, true);
  const again = await client();
  assert.equal((await again.send('rejoinRoom', { roomId: room.id, key: eva.key })).ok, true);
  const mine = await enter(room.id, 'Eduardo', 'cel-Eduardo');
  assert.deepEqual([mine.ok, mine.pid], [true, edu.pid], 'el servidor recuerda de quién es cada navegador');
});

// --- En los celulares ---
const toast = (page) => (page.$('#toast.show') ? page.text('#toast') : '');
async function tryToJoin(roomId, name, setup) {
  const page = track(await h.openPage(`/?room=${roomId}`, { name, setup }));
  page.click('#btnJoin');
  return page;
}
const hidden = (w) => Object.defineProperty(w.document, 'visibilityState', { get: () => 'hidden' });

test('en el celular: pregunta «¿Eres tú?» y con un toque vuelve a su puesto', async () => {
  const { room } = await party();
  const safari = track(await h.joinWithPage(room.id, 'Eduardo', { setup: hidden }));
  const cards = ids(seat(room, 'Eduardo'));
  const app = await tryToJoin(room.id, 'eduardo');
  await until('pregunta', () => app.visible('#askModal'));
  assert.equal(app.text('#askTitle'), 'Eduardo ya está en esta sala');
  assert.match(app.text('#askText'), /¿Eres tú\?.*sigues en tu puesto, con tus mismos cartones\./);
  assert.deepEqual([app.text('#btnAskYes'), app.text('#btnAskNo'), app.text('#homeError')], ['Sí, soy yo', 'No, soy otra persona', '']);
  app.click('#btnAskYes');
  assert.deepEqual([app.text('#btnJoin'), app.$('#btnJoin').disabled], ['Entrando…', true]);
  await until('entra', () => app.view() === 'lobby');
  assert.match(toast(app), /Estás de nuevo en tu puesto, con tus mismos cartones/);
  assert.equal(ids({ cards: app.inside.state.cards }), cards);
  assert.equal(app.$$('#playerList li').length, 2);
  await until('la de antes se cierra', () => safari.view() === 'home');
  assert.equal(safari.text('#homeError'), 'Ahora juegas en otro celular o navegador. Para seguir aquí, vuelve a entrar.');
  assert.equal(safari.$('#codeInput').value, room.id);
  safari.click('#btnJoin');
  await until('ese navegador ya es conocido: entra sin preguntas', () => safari.view() === 'lobby');
  assert.equal(room.players.size, 2);
});

test('en el celular: «No, soy otra persona» deja el nombre listo para agregarle el apellido', async () => {
  const { room, all: [edu] } = await party('Eduardo');
  await gone(room, 'Eduardo', edu);
  const app = await tryToJoin(room.id, 'Eduardo');
  await until('pregunta', () => app.visible('#askModal'));
  app.click('#btnAskNo');
  assert.equal(app.visible('#askModal'), false);
  assert.equal(app.text('#homeError'), 'Para que no se confundan, agrega tu apellido o una letra. Por ejemplo: Eduardo M.');
  assert.deepEqual([app.$('#nameInput').value, app.window.document.activeElement.id], ['Eduardo ', 'nameInput']);
  app.type('#nameInput', 'Eduardo M');
  app.click('#btnJoin');
  await until('entra', () => app.view() === 'lobby');
  assert.equal(names(room), 'Ana, Eduardo, Eduardo M');
});

test('en el celular: con saldo, al cantor le sale el aviso y decide', async () => {
  const ana = track(await h.openPage('/', { name: 'Ana', store: { bingoLlave: '"3001112233"' } }));
  ana.click('#btnShowCreate');
  ana.click('#btnCreate');
  await until('Ana ve su sala', () => ana.view() === 'lobby' && ana.inside.state.room);
  const room = rooms.get(ana.inside.state.room.id);
  ana.click('#potOn [data-value="1"]');
  await until('se apuesta', () => room.pot && room.pot.on);
  const edu = await enter(room.id, 'Eduardo', 'safari');
  await edu.send('potSent', {});
  await until('a Ana le aparece', () => ana.$('#plataBox [data-do="got"]'));
  ana.click('#plataBox [data-do="got"]');
  await until('queda con saldo', () => room.pot.accounts.get(edu.pid).balance === 10000);
  await gone(room, 'Eduardo', edu);

  const app = await tryToJoin(room.id, 'Eduardo');
  await until('pregunta', () => app.visible('#askModal'));
  assert.match(app.text('#askText'), /con tus mismos cartones y tu saldo\./);
  app.click('#btnAskYes');
  await until('espera', () => app.visible('#waitModal'));
  assert.equal(app.text('#waitText'), 'Como hay plata de por medio, Ana tiene que confirmar que eres tú. Ya le avisamos.');

  await until('a Ana le sale el aviso', () => !ana.$('#claimBar').classList.contains('hidden'));
  assert.match(ana.text('#claimBar'), /^EEduardoQuiere volver a su puestoVer$/);
  ana.click('#claimBar');
  assert.deepEqual([ana.text('#askTitle'), ana.text('#btnAskYes'), ana.text('#btnAskNo')], ['¿Es Eduardo?', 'Sí, es Eduardo', 'No es Eduardo']);
  assert.match(ana.text('#askText'), /Tiene \$10\.000 de saldo: pregúntale antes de aceptar\./);
  ana.click('#btnAskNo');
  await until('no entra', () => /No te dejaron entrar como Eduardo/.test(app.text('#homeError')));
  assert.deepEqual([app.visible('#waitModal'), app.view(), app.text('#btnJoin')], [false, 'home', 'Unirme a la sala']);
  await until('se quita el aviso', () => ana.$('#claimBar').classList.contains('hidden'));

  app.type('#nameInput', 'Eduardo');
  app.click('#btnJoin');
  await until('pregunta otra vez', () => app.visible('#askModal'));
  app.click('#btnAskYes');
  await until('a Ana le sale otra vez', () => !ana.$('#claimBar').classList.contains('hidden'));
  ana.click('#claimBar');
  ana.click('#btnAskYes');
  await until('entra', () => app.view() === 'lobby');
  await until('con su saldo', () => /Tu saldo\$10\.000/.test(app.text('#plataBox')));
  assert.equal(app.visible('#waitModal'), false);
  assert.match(toast(ana), /Eduardo volvió/);
});

test('en el celular: si lo estaban usando, ahí mismo se contesta; y si se cancela, la pregunta se cierra', async () => {
  const { room } = await party();
  const first = track(await h.joinWithPage(room.id, 'Eduardo'));
  const app = await tryToJoin(room.id, 'Eduardo');
  await until('pregunta', () => app.visible('#askModal'));
  app.click('#btnAskYes');
  await until('espera', () => app.visible('#waitModal'));
  assert.equal(app.text('#waitText'), 'Eduardo está jugando ahora mismo en otro celular o navegador. Si eres tú, acepta allá, o pídele a Ana que te deje entrar.');
  await until('el aviso', () => !first.$('#claimBar').classList.contains('hidden'));
  assert.match(first.text('#claimBar'), /¿Eres tú\?Alguien entra con tu nombre/);
  first.click('#claimBar');
  assert.equal(first.text('#askTitle'), '¿Eres tú quien está entrando?');
  app.click('#btnWaitNo');
  assert.deepEqual([app.visible('#waitModal'), app.text('#btnJoin'), app.$('#btnJoin').disabled], [false, 'Unirme a la sala', false]);
  await until('ya no hay nada que contestar', () => !first.visible('#askModal') && first.$('#claimBar').classList.contains('hidden'));

  app.click('#btnJoin');
  await until('pregunta', () => app.visible('#askModal'));
  app.click('#btnAskYes');
  await until('el aviso', () => !first.$('#claimBar').classList.contains('hidden'));
  first.click('#claimBar');
  first.click('#btnAskYes');
  await until('pasa al otro', () => app.view() === 'lobby' && first.view() === 'home');
  assert.equal(first.$('#claimBar').classList.contains('hidden'), true);
  assert.equal(names(room), 'Ana, Eduardo');
});

test('en el celular: sin nombre no se entra ni se crea una sala', async () => {
  const { room } = await party();
  const app = await tryToJoin(room.id, '   ');
  assert.equal(app.text('#homeError'), 'Escribe tu nombre para que sepan quién eres.');
  app.click('#btnShowCreate');
  app.click('#btnCreate');
  await h.sleep(80);
  assert.deepEqual([app.view(), room.players.size], ['home', 1]);
});
