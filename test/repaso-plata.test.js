// Fallos de la plata, la TV y la voz que salieron al revisar todo el juego: cada prueba cuenta uno.
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { closedPots } = require('../server.js');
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
const CORNERS = [0, 4, 20, 24];
const seat = (room, name) => [...room.players.values()].find((p) => p.name === name);
const account = (room, name) => [...room.pot.accounts.values()].find((a) => a.name === name);
const has = (page, sel, text) => until(`"${text}" en ${sel}`, () => page.$(sel) && page.text(sel).includes(text));
const press = (page, action, scope = '#plataBox') => page.click(`${scope} [data-do="${action}"]`);
const row = (page, name) => page.$$('#plataBox .cuentas li').find((li) => li.textContent.includes(name));
const submit = (page) => page.$('#moneyForm').dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }));
const saved = (page, room) => (JSON.parse(page.window.localStorage.getItem('bingoPozo') || '{}')[room.id] || {}).balance;
const memory = (page) => Object.fromEntries(['bingoPozo', 'bingoSession_v1', 'bingoDevice'].map((k) => [k, page.window.localStorage.getItem(k)]).filter(([, v]) => v));
const offline = async (page, room, name) => {
  h.kick(seat(room, name).id);
  await until('se corta', () => !page.inside.socket.connected);
};

// Ana dirige y guarda la plata (sin página) y Luis juega desde su celular: 4 esquinas, $1.000 el cartón.
async function betting({ paid = true, ...options } = {}) {
  const ana = await h.createRoom('Ana', { cards: 1, ...options });
  const room = rooms.get(ana.roomId);
  await ana.send('setGameMode', { mode: 'esquinas' });
  const luis = track(await h.joinWithPage(room.id, 'Luis', { store: { bingoLlave: '"3150000000"' } }));
  await ana.send('setPot', { on: true, price: 1000, buyIn: 10000, llave: '3001112233' });
  if (paid) for (const name of ['Ana', 'Luis']) await ana.send('potCash', { pid: account(room, name).pid, amount: 10000 });
  await has(luis, '#plataBox', paid ? 'Tu saldo$10.000' : 'Pásale a Ana');
  return { ana, luis, room };
}
// La página de quien guarda la plata, con Luis sin página.
async function keeping() {
  const ana = track(await h.openPage('/', { name: 'Ana', store: { bingoLlave: '"3001112233"' } }));
  ana.click('#btnCreate');
  await until('su sala', () => ana.view() === 'lobby');
  const room = rooms.get(ana.text('#lobbyCode'));
  const luis = await h.joinRoom(room.id, 'Luis');
  ana.click('#potOn [data-value="1"]');
  await until('se apuesta', () => ana.visible('#plataBox') && row(ana, 'Luis'));
  return { ana, luis, room };
}

test('al salir, la portada dice el saldo exacto: ni lo apostado de más ni lo ganado dos veces', async () => {
  const { ana, luis, room } = await betting();
  await h.startManual(ana);
  await until('juega', () => luis.view() === 'game');
  await until('en plena ronda, lo que tendría si se devuelve', () => saved(luis, room) === 10000);
  await h.winCorners(ana, room, ana);
  await until('perdió: lo que puso ya no es suyo', () => saved(luis, room) === 9000);

  // Otra, y esta vez se va a la mitad: lo que puso se queda en el pozo.
  await ana.send('resetGame', { keepCards: true, start: true });
  await until('otra vez', () => luis.$('#potStrip .s').textContent.includes('$8.000'));
  assert.equal(saved(luis, room), 9000);
  luis.click('#btnLeaveGame');
  assert.match(luis.text('#askText'), /Lo que pusiste en esta ronda se queda en el pozo\. Tu saldo de \$8\.000 te espera/);
  luis.click('#btnAskYes');
  await until('la portada', () => luis.visible('#btnMoneyRoom'));
  assert.equal(luis.text('#btnMoneyRoom'), `Volver a la sala ${room.id}: tienes $8.000`);
});

test('si apostó todo y se va, no le dice que su saldo de $0 lo espera', async () => {
  const { ana, luis, room } = await betting({ paid: false });
  await ana.send('potCash', { pid: account(room, 'Ana').pid, amount: 1000 });
  await ana.send('potCash', { pid: account(room, 'Luis').pid, amount: 1000 });
  await h.startManual(ana);
  await until('juega', () => luis.view() === 'game' && luis.$('#potStrip').textContent.includes('Saldo'));
  luis.click('#btnLeaveGame');
  assert.equal(luis.text('#askText'), 'Lo que pusiste en esta ronda se queda en el pozo. Puedes volver a entrar con el mismo código.');
});

test('a quien ya le pagaron mientras no estaba, su celular no le sigue diciendo que tiene plata', async () => {
  for (const gone of [false, true]) {
    const { ana, luis, room } = await betting();
    await until('tiene su copia', () => saved(luis, room) === 10000);
    const store = memory(luis);
    luis.window.close();
    await until('no está', () => !seat(room, 'Luis').online);
    await ana.send('potClose', {});
    await ana.send('potPaid', { pid: account(room, 'Luis').pid });
    assert.equal((await ana.send('potEnd')).ok, true);
    if (gone) rooms.delete(room.id);
    const again = track(await h.openPage('/', { name: 'Luis', store }));
    if (gone) await until('lo dice', () => again.text('#homeError').includes('ya se cerró'));
    else await until('entra', () => again.view() === 'lobby');
    await until('sin la copia', () => saved(again, room) === undefined);
    assert.doesNotMatch(again.text('#homeError'), /saldo/);
    assert.equal(again.visible('#btnMoneyRoom'), false);
  }
  // También si escribe el código en vez de volver solo, esté o no esté la sala.
  for (const how of ['salió', 'se le cerró', 'ya no hay sala']) {
    const gone = how === 'ya no hay sala';
    const { ana, luis, room } = await betting();
    const { bingoPozo, bingoDevice } = memory(luis);
    if (how === 'se le cerró') luis.window.close();
    else {
      luis.click('#btnLeave');
      luis.click('#btnAskYes');
    }
    await until('no está', () => !seat(room, 'Luis')?.online);
    await ana.send('potClose', {});
    await ana.send('potPaid', { pid: account(room, 'Luis').pid });
    assert.equal((await ana.send('potEnd')).ok, true);
    if (gone) rooms.delete(room.id);
    const again = track(await h.openPage('/', { name: 'Luis', store: { bingoPozo, bingoDevice } }));
    again.type('#codeInput', room.id);
    again.click('#btnJoin');
    if (gone) await until('lo dice', () => again.text('#homeError').includes('No existe esa sala'));
    else await until('entra', () => again.view() === 'lobby');
    await until('sin la copia', () => saved(again, room) === undefined);
    assert.doesNotMatch(again.text('#homeError'), /saldo/);
  }
  // De otro día y sin cómo saberlo (el servidor se reinició), al menos dice de cuándo es.
  closedPots.clear();
  const at = Date.now() - 86400000 * 2;
  const day = new Date(at);
  const old = track(await h.openPage('/', { name: 'Luis', store: { bingoPozo: JSON.stringify({ ABCD: { copy: 'x', at, name: 'Luis', balance: 9000 } }) } }));
  assert.equal(old.text('#btnMoneyRoom'), `Volver a la sala ABCD: el ${day.getDate()}/${day.getMonth() + 1} tenías $9.000`);
});

test('sin conexión, nada de la plata queda a medias: ni una casilla marcada ni efectivo sin anotar', async () => {
  const one = await betting();
  await offline(one.luis, one.room, 'Luis');
  const box = one.luis.$('#plataBox [data-do="rest"]');
  box.checked = true;
  box.dispatchEvent(new one.luis.window.Event('change', { bubbles: true }));
  assert.match(one.luis.text('#toast'), /Sin conexión: eso no se anotó/);
  assert.equal(one.luis.$('#plataBox [data-do="rest"]').checked, false);

  const two = await keeping();
  row(two.ana, 'Luis').querySelector('.who').click();
  await offline(two.ana, two.room, 'Ana');
  submit(two.ana);
  assert.equal(two.ana.visible('#formModal'), true, 'lo escrito sigue ahí');
  assert.match(two.ana.text('#formError'), /todavía no se ha anotado/);
  await until('vuelve', () => two.ana.inside.socket.connected && seat(two.room, 'Ana').online, 8000);
  await sleep(100);
  submit(two.ana);
  await until('ahora sí', () => account(two.room, 'Luis').balance === 10000);
});

test('el efectivo no borra una transferencia por confirmar, y la llave se puede quitar', async () => {
  const { ana, luis, room } = await keeping();
  await luis.send('potSent', { amount: 10000, llave: '3150000000' });
  await until('por confirmar', () => row(ana, 'Luis').textContent.includes('Me llegó'));
  row(ana, 'Luis').querySelector('.who').click();
  assert.match(ana.text('#formNote'), /Dice que te pasó \$10\.000: eso se confirma aparte/);
  ana.type('#formAmount', '$5.000');
  submit(ana);
  await until('anotado', () => account(room, 'Luis').balance === 5000);
  assert.equal(account(room, 'Luis').pending, 10000);
  await until('sigue ahí', () => row(ana, 'Luis').textContent.includes('Me llegó'));
  const got = row(ana, 'Luis').querySelector('[data-do="got"]');
  got.click();
  got.click(); // doble toque: ni cuenta dos veces ni sale un error
  await until('confirmado', () => account(room, 'Luis').balance === 15000);
  await sleep(60);
  assert.match(ana.text('#toast'), /Anotado: Luis ya tiene su saldo/);
  // Si lo anota a mano por lo mismo que dijo que había pasado, es esa: no queda pendiente.
  await luis.send('potSent', { amount: 2000 });
  await new Promise((r) => ana.inside.socket.emit('potCash', { pid: luis.pid, amount: 2000 }, r));
  assert.deepEqual([account(room, 'Luis').balance, account(room, 'Luis').pending], [17000, 0]);

  ana.click('#potKeeper');
  ana.type('#formLlave', '');
  submit(ana);
  await until('sin llave', () => account(room, 'Ana').llave === '');
  await has(ana, '#potKeeper', 'Falta su llave');
  assert.equal(luis.room.pot.llave, '');
});

test('quien se fue sin que se le deba nada no sale como que «Falta»', async () => {
  const { ana, luis, room } = await keeping();
  const move = (back) => new Promise((r) => ana.inside.socket.emit('potCash', { pid: luis.pid, amount: 5000, back }, r));
  await move(false);
  await move(true);
  ana.click('#potKeeper'); // con esta hoja abierta, alguien se va
  await luis.send('leaveRoom');
  await until('no está en la lista', () => !row(ana, 'Luis'));
  const gone = ana.$$('#formPeople button').find((b) => b.textContent.includes('Luis'));
  gone.click();
  assert.match(ana.text('#formLlaveLabel'), /Llave de Luis/);
  assert.equal(room.players.size, 1);
});

test('quien solo dirige y vuelve después de mucho rato ve quién guarda la plata, y lo puede cambiar', async () => {
  h.TIMING.away = 60;
  const ana = track(await h.openPage('/', { name: 'Ana' }));
  ana.click('#btnShowCreate');
  ana.click('[data-play="false"]');
  ana.click('#btnCreate');
  await until('su sala', () => ana.view() === 'lobby');
  const room = rooms.get(ana.text('#lobbyCode'));
  const marta = await h.joinRoom(room.id, 'Marta');
  await h.joinRoom(room.id, 'Luis');
  ana.click('#potOn [data-value="1"]');
  await until('se apuesta', () => ana.visible('#potKeeper'));
  await new Promise((r) => ana.inside.socket.emit('setKeeper', { pid: marta.pid }, r));
  const store = memory(ana);
  ana.window.close();
  await until('sale de la lista', () => !seat(room, 'Ana'), 5000);
  const back = track(await h.openPage('/', { name: 'Ana', store }));
  await until('vuelve', () => back.view() === 'lobby' && back.inside.state.isHost);
  await has(back, '#potKeeper', 'Marta');
  assert.match(back.text('#potSum'), /el pozo es de \$2\.000/);
  back.click('#potKeeper');
  assert.equal(back.visible('#formModal'), true);
});

test('la TV sin voz propia no se queda a mitad de un empate: dice los nombres que sí tiene', async () => {
  const seconds = () => 0.05;
  const cases = [
    (w) => { delete w.speechSynthesis; delete w.SpeechSynthesisUtterance; },
    (w) => { w.speechSynthesis = { cancel() {}, getVoices: () => [], speak() {} }; }, // la tiene, pero nunca habla
  ];
  await Promise.all(cases.map(async (setup) => {
    const log = [];
    let names = false; // ya bajó la lista de nombres grabados
    const tv = track(await h.openTv({ sound: { log, seconds }, setup(w) {
      setup(w);
      const get = w.fetch;
      w.fetch = async (url, opt) => {
        const resp = await get(url, opt);
        if (!/nombres\.json/.test(url)) return resp;
        const list = await resp.json();
        return { json: async () => { setTimeout(() => { names = true; }, 0); return list; } };
      };
    } }));
    const room = tv.room();
    const [one, two] = [await h.joinRoom(room.id, 'Pitufina'), await h.joinRoom(room.id, 'Freddy')]; // Pitufina no está grabada
    await one.send('setCardsPerPlayer', { count: 1 });
    await one.send('setGameMode', { mode: 'esquinas' });
    seat(room, 'Freddy').cards = [seat(room, 'Pitufina').cards[0]];
    await until('baja la lista de nombres', () => names, 10000);
    await h.startManual(one);
    await h.draw(one, room, h.numsOf(seat(room, 'Freddy').cards[0], CORNERS));
    for (const p of [one, two]) for (const i of CORNERS) await h.mark(p, i);
    await until('dice el segundo', () => log.includes('gano-fredi'), 20000);
    assert.ok(log.includes('gana-empate'));
  }));
});
