// Jugar apostando, visto desde los celulares y la TV (las cuentas se prueban en pozo.test.js).
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { io } = require('../server.js');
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

const { until } = h;
const CORNERS = [0, 4, 20, 24];
const find = (room, name) => [...room.players.values()].find((p) => p.name === name);
const account = (room, name) => [...room.pot.accounts.values()].find((a) => a.name === name);
const toast = (page) => (page.$('#toast.show') ? page.text('#toast') : '');
const has = (page, sel, text) => until(`"${text}" en ${sel}`, () => page.$(sel) && page.text(sel).includes(text));
const press = (page, action, scope = '#plataBox') => page.click(`${scope} [data-do="${action}"]`);
const seg = (page, id) => page.$$(`#${id} button`).map((b) => (b.classList.contains('active') ? `[${b.textContent}]` : b.textContent)).join(' ');

// Ana abre la sala en su celular y pone a apostar: $1.000 por cartón, guarda ella la plata.
async function host({ mode = 'linea-completa', cards = 1, play = true, llave = '3001112233' } = {}) {
  const ana = track(await h.openPage('/', { name: 'Ana', store: llave ? { bingoLlave: JSON.stringify(llave) } : {} }));
  ana.click('#btnShowCreate');
  if (!play) ana.click('[data-play="false"]');
  ana.click('#btnCreate');
  await until('Ana ve su sala', () => ana.view() === 'lobby' && ana.inside.state.room);
  const room = h.rooms.get(ana.inside.state.room.id);
  ana.click(`#sharedCount [data-count="${cards}"]`);
  await until('todos con los mismos', () => room.cardsPerPlayer === cards);
  ana.click(`[data-mode="${mode}"]`);
  await until('ese modo', () => room.gameMode === mode);
  return { ana, room };
}
const bet = async (ana) => { ana.click('#potOn [data-value="1"]'); await until('se apuesta', () => ana.visible('#plataBox')); };
async function guest(room, name, store = { bingoLlave: '"3150000000"' }) {
  return track(await h.joinWithPage(room.id, name, { store }));
}
// Con la plata de Freddy (en su página) ya confirmada por Ana.
async function betting(options) {
  const { ana, room } = await host(options);
  await bet(ana);
  const freddy = await guest(room, 'Freddy');
  await has(freddy, '#plataBox', 'Pásale a Ana por Bre-B');
  press(freddy, 'sent');
  await until('a Ana le aparece', () => ana.$('#plataBox [data-do="got"]'));
  press(ana, 'got');
  await has(freddy, '#plataBox', 'Tu saldo');
  return { ana, freddy, room };
}
// Su celular ya guardó la copia de las cuentas, con el saldo al día.
const saved = (page, room, balance = 10000) => until('tiene su copia', () => {
  const mine = JSON.parse(page.window.localStorage.getItem('bingoPozo') || '{}')[room.id];
  return mine && mine.copy === room.copy.text && mine.balance === balance;
});
async function start(ana, room) {
  // que su página ya sepa de la plata de todos: si no, pregunta antes de empezar
  await until('Ana está al día', () => ana.inside.state.room.pot === null || ana.inside.state.room.pot.people.every((p) => !p.plays || p.resting || p.balance));
  ana.click('#btnStart');
  await until('empieza', () => room.state === 'playing');
  await until('Ana ve la partida', () => ana.view() === 'game');
  await h.pausePage(ana);
}
async function call(ana, room, nums) {
  for (const n of nums) {
    if (room.calledNumbers.includes(n)) continue;
    room.remainingBalls = room.remainingBalls.filter((x) => x !== n).concat(n);
    await until('sale la balota', () => { if (!room.calledNumbers.includes(n)) ana.click('#btnDraw'); return room.calledNumbers.includes(n); });
  }
}
async function fill(page, cells) {
  for (const i of cells) {
    const sel = `.cell[data-card="0"][data-cell="${i}"]`;
    await until('ya cayó', () => page.$(sel).classList.contains('called'));
    page.click(sel);
  }
}

// Como si el servidor arrancara de cero: se cortan las conexiones y no queda nada de la sala.
function crash(room) {
  const ids = [...io.sockets.adapter.rooms.get(room.id)];
  [room.autoTimer, room.cleanupTimer, room.hostTimer].forEach(clearTimeout);
  h.rooms.delete(room.id);
  ids.forEach(h.kick);
}

test('sin apostar, la sala queda como siempre; solo quien dirige puede poner a apostar', async () => {
  const { ana, room } = await host();
  const luis = await guest(room, 'Luis');
  assert.equal(seg(ana, 'potOn'), '[Sin apostar] Apostando');
  assert.deepEqual([ana.visible('#potBox'), ana.visible('#potConfig'), ana.visible('#plataBox')], [true, false, false]);
  assert.deepEqual([luis.visible('#potBox'), luis.visible('#plataBox')], [false, false]);
  assert.equal(ana.text('#lobbyReady'), '2 jugadores listos');
  await start(ana, room);
  await until('Luis ve la partida', () => luis.view() === 'game');
  assert.deepEqual([ana.visible('#potStrip'), luis.visible('#potStrip'), room.pot], [false, false, null]);
});

test('al marcar "Apostando" se abre la configuración, y el resumen dice cuánto es', async () => {
  const { ana, room } = await host({ cards: 2, llave: '' });
  for (const n of ['Freddy', 'Luis', 'Marta']) await h.joinRoom(room.id, n);
  await bet(ana);
  await has(ana, '#potSum', '4 jugadores con 2 cartones: cada ronda pone $2.000 cada uno y el pozo es de $8.000. Con $10.000 alcanza para 5 rondas.');
  assert.equal(seg(ana, 'potPrice'), '$500 [$1.000] $2.000 Otro');
  assert.equal(seg(ana, 'potBuyIn'), '$5.000 [$10.000] $20.000 Libre');
  assert.equal(seg(ana, 'potFirst'), '20 y 80 [30 y 70] 50 y 50 Otro');
  assert.equal(ana.text('#potBar'), 'Línea$2.400Cartón lleno$5.600');
  assert.match(ana.text('#potKeeper'), /Ana \(tú\)Falta su llave de Bre-B/);

  ana.click('#potPrice [data-value="2000"]');
  await until('la entrada sube con el precio', () => seg(ana, 'potBuyIn') === '$10.000 [$20.000] $40.000 Libre');
  ana.click('#potFirst [data-value="50"]');
  await has(ana, '#potBar', 'Línea$8.000Cartón lleno$8.000');

  // "Otro": primero uno que no se puede, y después $1.500.
  ana.click('#potPrice [data-value="otro"]');
  ana.type('#formAmount', '1550');
  ana.$('#formAmount').dispatchEvent(new ana.window.Event('input', { bubbles: true }));
  assert.equal(ana.$('#formAmount').value, '$1.550', 'se escribe con el punto de los miles');
  ana.click('#btnFormYes');
  assert.match(ana.text('#formError'), /de \$100 en \$100/);
  ana.type('#formAmount', '$1.500');
  ana.click('#btnFormYes');
  await until('queda el suyo', () => seg(ana, 'potPrice') === '$500 $1.000 $2.000 [$1.500]');
  assert.equal(room.pot.price, 1500);
  ana.click('#potBuyIn [data-value="0"]');
  await until('entrada libre', () => room.pot.buyIn === 0);

  // Con un solo premio no hay nada que repartir.
  ana.click('[data-mode="carton-lleno"]');
  await until('sin reparto', () => !ana.visible('#potSplitBox'));

  // La llave de quien guarda la plata: mal escrita no pasa.
  ana.click('#potKeeper');
  ana.type('#formLlave', '12345');
  ana.click('#btnFormYes');
  assert.match(ana.text('#formError'), /no está bien escrita/);
  ana.type('#formLlave', '+57 300 111 2233');
  ana.click('#btnFormYes');
  await has(ana, '#potKeeper', 'Llave 300 111 2233');
  assert.equal(ana.window.localStorage.getItem('bingoLlave'), '"3001112233"', 'la próxima vez ya lo sabe');

  // Volver a jugar sin apostar cierra todo.
  ana.click('#potOn [data-value="0"]');
  await until('se esconde', () => !ana.visible('#plataBox') && !ana.visible('#potConfig'));
});

test('cada quien pasa su plata, y entra cuando quien la guarda la confirma', async () => {
  const { ana, room } = await host();
  await bet(ana);
  await has(ana, '#lobbyReady', ''); // Ana sola: aún no hay a quién esperar
  const freddy = await guest(room, 'Freddy', {});
  const luis = await guest(room, 'Luis');
  await has(freddy, '#plataBox', 'Aquí se juega apostando');
  assert.match(freddy.text('#plataBox .nq'), /Pásale a Ana por Bre-B300 111 2233\$10\.000/);
  assert.equal(freddy.text('#lobbyReady'), 'Pon tu plata para jugar');
  await has(ana, '#lobbyReady', '1 de 3 ya pusieron su plata');
  assert.equal(freddy.$('#playerList').textContent.includes('Sin plata'), true);

  // La primera vez se le pregunta a dónde le pasan lo suyo. Sin número no sigue, salvo que no tenga.
  press(freddy, 'sent');
  assert.equal(freddy.text('#formTitle'), '¿A dónde te pasamos lo tuyo?');
  freddy.click('#btnFormYes');
  assert.match(freddy.text('#formError'), /No tengo llave/);
  freddy.type('#formLlave', '300 222 3344');
  freddy.click('#btnFormYes');
  await has(freddy, '#plataBox', 'Falta que Ana confirme tus $10.000');
  assert.equal(freddy.text('#lobbyReady'), 'Falta que Ana confirme tu plata');
  press(luis, 'sent'); // Luis ya lo tenía guardado: no le pregunta nada
  await until('Ana ve los dos', () => ana.$$('#plataBox [data-do="got"]').length === 2);
  assert.match(toast(ana), /dice que te pasó \$10\.000/);
  assert.match(ana.text('#plataBox'), /Mira tu banco y confirma a quien ya te pasó\./);

  const row = () => ana.$$('#plataBox .cuentas li').find((li) => li.textContent.includes('Freddy'));
  row().querySelector('[data-do="got"]').dispatchEvent(new ana.window.MouseEvent('click', { bubbles: true }));
  await has(freddy, '#plataBox', 'Te alcanza para 10 rondas de $1.000. La guarda Ana.');
  assert.match(toast(freddy), /Ana confirmó tus \$10\.000/);
  assert.match(row().textContent, /Freddy\$10\.000Listo/);

  // A Luis no le llegó: lo dice tocando su nombre.
  ana.$$('#plataBox .who').find((b) => b.textContent.includes('Luis')).dispatchEvent(new ana.window.MouseEvent('click', { bubbles: true }));
  assert.match(ana.text('#formNote'), /Llave 315 000 0000/);
  assert.equal(ana.text('#btnFormExtra'), 'No me llegaron los $10.000');
  ana.click('#btnFormExtra');
  await until('Luis se entera', () => /no le llegaron tus \$10\.000/.test(toast(luis)));
  await has(luis, '#plataBox', 'Pásale a Ana por Bre-B');
  // Se la da en efectivo.
  ana.$$('#plataBox .who').find((b) => b.textContent.includes('Luis')).dispatchEvent(new ana.window.MouseEvent('click', { bubbles: true }));
  assert.equal(ana.text('#btnFormYes'), 'Me dio esta plata');
  ana.click('#btnFormYes');
  await has(luis, '#plataBox', 'Tu saldo');
  await has(ana, '#plataBox .tot', 'Confirmado$30.000');
  await has(ana, '#lobbyReady', '3 jugadores listos');
  // El número de los demás solo lo tiene quien guarda la plata.
  const seen = JSON.stringify(luis.inside.state.room) + luis.window.document.body.textContent;
  assert.equal(/3002223344|300 222 3344/.test(seen), false);
  luis.$('#plataBox details').open = true;
  assert.match(luis.text('#plataBox details'), /Freddy\$10\.000/, 'pero la plata de todos sí se puede ver');
});

test('quien no ha puesto mira la ronda, y puede pagar y entrar cuando ya va', async () => {
  const { ana, freddy, room } = await betting();
  const luis = await guest(room, 'Luis');
  await until('Ana ve a los tres', () => ana.inside.state.room.players.length === 3 && ana.inside.state.room.pot.people.length === 3);
  ana.click('#btnStart');
  assert.equal(ana.text('#askTitle'), 'Luis no tiene plata para esta ronda');
  assert.equal(room.state, 'lobby', 'primero pregunta');
  ana.click('#btnAskYes');
  await until('Luis mira', () => luis.visible('#lateBuy'));
  assert.equal(luis.text('#boardNote'), 'Estás mirando esta ronda.');
  assert.match(luis.text('#lateBuy'), /Entrar a esta ronda cuesta \$1\.000/);
  assert.equal(freddy.visible('#lateBuy'), false);
  assert.match(freddy.text('#potStrip'), /Línea\$600Cartón lleno\$1\.400Saldo\$9\.000/);

  luis.click('#lateBuy [data-do="open"]');
  assert.equal(luis.visible('#plataModal'), true);
  press(luis, 'sent', '#plataSheet');
  await has(luis, '#lateBuy', 'Falta que Ana confirme tu plata');
  await until('a Ana le sale el aviso', () => ana.$('#potStrip .badge'));
  ana.click('#potStrip .s');
  press(ana, 'got', '#plataSheet');
  await has(luis, '#lateBuy', 'Entrar a esta ronda por $1.000');
  luis.click('#btnPlataClose');
  luis.click('#lateBuy [data-do="enter"]');
  await until('ya juega', () => luis.$$('.bingo-card').length === 1 && !luis.visible('#lateBuy'));
  await has(freddy, '#potStrip', 'Línea$900Cartón lleno$2.100');
  await has(luis, '#potStrip', 'Saldo$9.000');
});

test('si solo una persona puso plata, no empieza y dice por qué', async () => {
  const { ana, room } = await host();
  await bet(ana);
  await guest(room, 'Freddy');
  await until('están los dos', () => ana.inside.state.room.pot.people.length === 2);
  ana.click('#btnStart');
  await has(ana, '#lobbyError', 'hacen falta al menos dos');
  assert.equal(room.state, 'lobby');
});

test('quien gana ve cuánto se lleva y su saldo; con empate se reparte', async () => {
  const { ana, freddy, room } = await betting();
  const luis = await h.joinRoom(room.id, 'Luis');
  await luis.send('potSent', {});
  await until('Ana lo ve', () => ana.$('#plataBox [data-do="got"]'));
  press(ana, 'got');
  await until('los tres', () => account(room, 'Luis').balance === 10000);
  await start(ana, room);
  await until('Freddy juega', () => freddy.$$('.bingo-card').length === 1);
  const [f, l] = [find(room, 'Freddy'), find(room, 'Luis')];
  l.cards = [f.cards[0]]; // el mismo cartón, para empatar
  await call(ana, room, h.numsOf(f.cards[0], [0, 1, 2, 3, 4]));
  for (const i of [0, 1, 2, 3]) await h.mark(luis, i);
  await fill(freddy, [0, 1, 2, 3]);
  await until('marcados', () => f.marked[0].size === 4);
  await Promise.all([fill(freddy, [4]), h.mark(luis, 4)]);
  await has(freddy, '#winMoney', '+$450');
  assert.equal(freddy.text('#winMoneyNote'), 'La línea era de $900: mitad y mitad');
  await has(ana, '#winMoney', 'Se llevan $450 cada uno');
  freddy.click('#btnWinClose');
  ana.click('#btnWinClose');
  await has(freddy, '#potStrip', 'Saldo$9.450');
  assert.match(freddy.text('#potStrip .won'), /Línea: (Freddy y Luis|Luis y Freddy)\$900/);
  freddy.click('#potStrip .won');
  assert.equal(freddy.visible('#winOverlay'), true, 'tocándola se ve el cartón que ganó');
  freddy.click('#btnWinClose');

  const rest = f.cards[0].cells.map((c, i) => i).filter((i) => i > 4 && !f.cards[0].cells[i].free);
  await call(ana, room, h.numsOf(f.cards[0], rest));
  await fill(freddy, rest);
  await has(freddy, '#winMoney', '+$2.100');
  assert.equal(freddy.text('#winMoneyNote'), 'Tu saldo ahora: $11.550');
  await has(ana, '#winMoney', 'Se lleva $2.100');
  assert.equal(ana.visible('#winMoneyNote'), false);
});

test('empezar otra a mitad de ronda avisa que la plata se devuelve', async () => {
  const { ana, freddy, room } = await betting();
  await start(ana, room);
  await has(freddy, '#potStrip', 'Saldo$9.000');
  ana.click('#btnReset');
  assert.equal(ana.text('#confirmNote'), 'Esta ronda no ha terminado: a cada quien se le devuelve lo que puso.');
  assert.equal(ana.visible('#btnConfirmClose'), false, 'las cuentas se cierran al terminar la ronda');
  ana.click('#btnConfirmLobby');
  await until('a Freddy le avisan', () => /La ronda no terminó: te devolvieron \$1\.000/.test(toast(freddy)));
  assert.equal(account(room, 'Freddy').balance, 10000);
});

test('salir apostando dice qué pasa con la plata, y la portada ofrece volver', async () => {
  const { ana, freddy, room } = await betting();
  ana.click('#btnLeave');
  assert.match(ana.text('#askText'), /Tú guardas la plata \(\$20\.000\)/);
  ana.click('#btnAskNo');
  await saved(freddy, room);
  freddy.click('#btnLeave');
  assert.match(freddy.text('#askText'), /Tu saldo de \$10\.000 te espera: vuelve con el mismo nombre/);
  freddy.click('#btnAskYes');
  await until('en la portada', () => freddy.view() === 'home');
  assert.equal(freddy.text('#btnMoneyRoom'), `Volver a la sala ${room.id}: tienes $10.000`);
  freddy.click('#btnMoneyRoom');
  await until('de nuevo adentro', () => freddy.view() === 'lobby');
  await has(freddy, '#plataBox', 'Tu saldo$10.000');
  assert.equal([...room.pot.accounts.values()].filter((a) => a.name === 'Freddy').length, 1);
});

test('al final cada quien ve cuánto le toca, y quien guarda la plata va marcando', async () => {
  const { ana, freddy, room } = await betting({ mode: 'esquinas' });
  await start(ana, room);
  await until('Freddy juega', () => freddy.$$('.bingo-card').length === 1);
  const card = find(room, 'Freddy').cards[0];
  await call(ana, room, h.numsOf(card, CORNERS));
  await fill(freddy, CORNERS);
  await has(freddy, '#winMoney', '+$2.000');
  await until('Ana lo ve', () => ana.visible('#winOverlay'));
  ana.click('#btnWinClose');
  ana.click('#btnReset');
  assert.deepEqual([ana.visible('#confirmNote'), ana.visible('#btnConfirmClose')], [false, true]);
  ana.click('#btnConfirmClose');
  await has(ana, '#plataBox', 'Cuentas claras');
  assert.match(ana.text('#plataBox'), /1 ronda\. Pásale a cada quien lo suyo por Bre-B\..*Freddy\$11\.000Copiar llave.*Tú te quedas con\$9\.000 Entraron \$20\.000 y salen \$20\.000\./);
  assert.deepEqual([ana.visible('#btnStart'), ana.visible('#btnSummary'), ana.visible('#potBox')], [false, true, false]);
  await has(freddy, '#plataBox', '1 ronda. Ana te pasa $11.000.');

  let copied = '';
  ana.window.navigator.clipboard = { writeText: (t) => { copied = t; return Promise.resolve(); } };
  press(ana, 'copy-llave');
  assert.equal(copied, '3150000000');
  await until('y ahora se marca', () => ana.$('#plataBox [data-do="paid"]'));
  press(ana, 'paid'); // un doble toque en «Copiar llave» cae en «Ya le pasé», y no se ha pasado nada
  await h.sleep(1050);
  assert.equal(account(room, 'Freddy').balance, 11000, 'sigue por pagar');
  press(ana, 'paid');
  await has(freddy, '#plataBox', 'Ana ya te pasó $11.000');
  await has(ana, '#plataBox', 'Ya le pasaste a todos');

  // El resumen para el grupo: cuentas, sin teléfonos.
  let shared;
  ana.window.navigator.share = (d) => { shared = d; return Promise.resolve(); };
  ana.click('#btnSummary');
  assert.equal(shared.text, '💰 Cuentas del bingo (1 ronda)\n\nFreddy: $11.000\nAna: $9.000 (guarda la plata)\n\nEntraron $20.000 y salen $20.000.');

  // Se equivocó: lo desmarca, y lo vuelve a marcar.
  press(ana, 'unpaid');
  ana.click('#btnAskYes');
  await until('pendiente otra vez', () => ana.$('#plataBox [data-do="copy-llave"]'));
  await h.sleep(1050);
  press(ana, 'copy-llave');
  await until('por marcar', () => ana.$('#plataBox [data-do="paid"]'));
  await h.sleep(1050);
  press(ana, 'paid');
  await until('puede terminar', () => ana.$('#plataBox [data-do="end"]'));
  press(ana, 'end');
  ana.click('#btnAskYes');
  await until('queda sin apostar', () => !ana.visible('#plataBox') && !freddy.visible('#plataBox') && ana.visible('#btnStart'));
  await until('y sin copias', () => freddy.window.localStorage.getItem('bingoPozo') === '{}');
});

// Una imagen de verdad, chiquita: el navegador de las pruebas no tiene cómo recortar fotos.
const QR = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const upload = (page, image = QR) => new Promise((done) => page.inside.socket.emit('potQr', { image }, done));

test('el QR de quien guarda la plata lo ven todos, y se puede ampliar, guardar y quitar', async () => {
  const { ana, room } = await host({ llave: '@ana1234' });
  await bet(ana);
  assert.match(ana.text('#potQr'), /Subir tu QR de Bre-B/);
  let asked = 0;
  ana.$('#qrFile').click = () => { asked += 1; };
  ana.click('#potQr');
  assert.equal(asked, 1, 'abre las fotos del celular');
  const freddy = await guest(room, 'Freddy');
  await has(freddy, '#plataBox .nq', 'Pásale a Ana por Bre-B@ana1234$10.000');
  assert.equal(freddy.$('.qr-mini'), null);

  assert.equal((await upload(ana)).ok, true);
  await until('le sale a Freddy', () => freddy.$('.qr-mini img'));
  await has(ana, '#potQr', 'QR de Bre-BYa lo ven todos');
  press(freddy, 'qr');
  assert.equal(freddy.visible('#qrModal'), true);
  assert.equal(freddy.$('#qrBig').getAttribute('src'), QR);
  assert.equal(freddy.text('#qrLlave'), '@ana1234');
  assert.deepEqual(['btnQrSave', 'btnQrCopy', 'btnQrChange', 'btnQrRemove'].map((id) => freddy.visible(`#${id}`)), [true, true, false, false]);
  let copied = '';
  freddy.window.navigator.clipboard = { writeText: (x) => { copied = x; return Promise.resolve(); } };
  freddy.click('#btnQrCopy');
  assert.equal(copied, '@ana1234');

  ana.click('#potQr');
  assert.deepEqual(['btnQrSave', 'btnQrCopy', 'btnQrChange', 'btnQrRemove'].map((id) => ana.visible(`#${id}`)), [false, false, true, true]);
  ana.click('#btnQrRemove');
  ana.click('#btnAskYes');
  await until('se quita en todos', () => !freddy.$('.qr-mini') && !freddy.visible('#qrModal') && !ana.visible('#qrModal'));
  assert.match(ana.text('#potQr'), /Subir tu QR/);
});

test('sin llave basta con el QR; quien guarda la plata sin dirigir también lo puede subir', async () => {
  const { ana, room } = await host({ llave: '' });
  await bet(ana);
  const marta = await guest(room, 'Marta', {});
  const freddy = await guest(room, 'Freddy');
  await until('están todos', () => ana.inside.state.room.players.length === 3);
  assert.ok(ana.$('#plataBox [data-do="keeper"]'), 'a Ana le pide la llave');
  await upload(ana);
  await has(ana, '#potKeeper', 'Le pasan con el QR');
  assert.equal(ana.$('#plataBox [data-do="keeper"]'), null, 'con el QR ya no hace falta');
  await has(freddy, '#plataBox .nq', 'Pásale a Ana con este QR');
  assert.ok(freddy.$('#plataBox .btn-primary[data-do="qr"]'));
  assert.equal(freddy.$('#plataBox [data-do="copy-keeper"]'), null);

  // Ahora la guarda Marta: el QR de Ana ya no sirve, y Marta sube el suyo.
  ana.click('#potKeeper');
  ana.$$('#formPeople button').find((b) => /Marta/.test(b.textContent)).click();
  ana.click('#btnFormYes');
  await until('ya no está el de Ana', () => !freddy.$('.qr-mini'));
  await until('Marta la guarda', () => marta.$('#plataBox [data-do="qr-row"]'));
  assert.match(ana.text('#potQr'), /Subir el QR de Marta/);
  assert.equal(freddy.$('#plataBox [data-do="qr-row"]'), null);
  assert.equal((await upload(marta)).ok, true);
  await has(freddy, '#plataBox .nq', 'Pásale a Marta con este QR');
  assert.equal((await upload(freddy)).ok, false, 'los demás no lo pueden cambiar');
});

test('el QR que ya subió vuelve solo en la próxima sala', async () => {
  const ana = track(await h.openPage('/', { name: 'Ana', store: { bingoQr: JSON.stringify(QR) } }));
  ana.click('#btnShowCreate');
  ana.click('#btnCreate');
  await until('su sala', () => ana.view() === 'lobby' && ana.inside.state.room);
  await bet(ana);
  await has(ana, '#potQr', 'Ya lo ven todos');
  assert.equal(h.rooms.get(ana.inside.state.room.id).qr.image, QR);
});

test('si el servidor se reinicia, un celular le devuelve el QR', async () => {
  const { ana, freddy, room } = await betting();
  await upload(ana);
  await until('Freddy lo guardó', () => /iVBOR/.test(freddy.window.localStorage.getItem('bingoQrSala') || ''));
  await until('las copias están al día', () => [ana, freddy].every((p) => JSON.parse(p.window.localStorage.getItem('bingoPozo') || '{}')[room.id]?.copy === room.copy.text));
  crash(room);
  await until('la sala vuelve con su QR', () => h.rooms.get(room.id)?.qr?.image === QR);
  await until('y se ve', () => freddy.view() === 'lobby' && freddy.$('#plataBox [data-do="qr"]'));
});

test('si el servidor se reinicia, las páginas vuelven solas con los saldos', async () => {
  const { ana, freddy, room } = await betting();
  await start(ana, room);
  await until('las copias están al día', () => [ana, freddy].every((p) => JSON.parse(p.window.localStorage.getItem('bingoPozo') || '{}')[room.id]?.copy === room.copy.text));
  crash(room); // cada celular se reconecta solo
  await until('volvió la sala', () => h.rooms.get(room.id) && ana.view() === 'lobby' && freddy.view() === 'lobby');
  await has(freddy, '#plataBox', 'Tu saldo$10.000');
  await has(ana, '#plataBox', 'Plata de la sala');
  assert.match([toast(ana), toast(freddy)].join(' '), /El servidor se reinició, pero la sala volvió con el saldo de todos/);
  assert.notEqual(h.rooms.get(room.id), room);
});

test('sin conexión con esa sala, la portada no olvida que tenía plata ahí', async () => {
  const { freddy, room } = await betting();
  await saved(freddy, room);
  const store = {};
  for (const key of ['bingoPozo', 'bingoDevice']) store[key] = freddy.window.localStorage.getItem(key);
  freddy.window.close();
  crash(room);
  const again = track(await h.openPage('/', { name: 'Freddy', store }));
  assert.equal(again.text('#btnMoneyRoom'), `Volver a la sala ${room.id}: tienes $10.000`);
  again.click('#btnMoneyRoom');
  await until('la recupera', () => again.view() === 'lobby');
  await has(again, '#plataBox', 'Tu saldo$10.000');
});

test('al cerrar, solo le pide la llave a quien no la ha dado, y quien paga la recibe', async () => {
  const { ana, freddy, room } = await betting();
  const luis = await guest(room, 'Luis', {});
  await until('Ana ve a Luis', () => /Luis/.test(ana.text('#plataBox')));
  const cash = room.pot.accounts.get(find(room, 'Luis').pid) || {};
  assert.equal(cash.llave || '', '');
  [...ana.$$('#plataBox .who')].find((e) => /Luis/.test(e.textContent)).click();
  await until('la hoja de Luis', () => ana.visible('#formModal'));
  ana.click('#btnFormYes');
  await has(luis, '#plataBox', 'Tu saldo');
  press(ana, 'close');
  if (ana.visible('#askModal')) ana.click('#btnAskYes');
  await has(luis, '#plataBox', 'Escribir mi llave para que me pasen');
  await has(freddy, '#plataBox', 'Cuentas claras');
  assert.doesNotMatch(freddy.text('#plataBox'), /Escribir mi llave/, 'Freddy ya la dio');
  press(luis, 'llave');
  luis.$('#formLlave').value = '320 111 2233';
  luis.click('#btnFormYes');
  await until('ya no se lo pide', () => !/Escribir mi llave/.test(luis.text('#plataBox')));
  let copied = '';
  ana.window.navigator.clipboard = { writeText: (x) => { copied = x; return Promise.resolve(); } };
  await until('Ana puede copiar los dos', () => ana.$$('#plataBox [data-do="copy-llave"]').length === 2);
  [...ana.$$('#plataBox li')].find((e) => /Luis/.test(e.textContent)).querySelector('[data-do="copy-llave"]').click();
  assert.equal(copied, '3201112233');
});

test('con el enlace de otra sala, igual ofrece volver a la que tiene su plata', async () => {
  const { freddy, room } = await betting();
  await saved(freddy, room);
  const store = {};
  for (const key of ['bingoPozo', 'bingoDevice']) store[key] = freddy.window.localStorage.getItem(key);
  const session = freddy.session();
  freddy.window.close();
  crash(room);
  const other = await h.createRoom('Eva', { cards: 1 });
  const again = track(await h.openPage(`/?room=${other.roomId}`, { name: 'Freddy', session, store }));
  await until('se la ofrece', () => again.visible('#btnResume'));
  assert.match(again.text('#btnResume'), new RegExp(room.id));
  again.click('#btnResume');
  await until('la recupera', () => again.view() === 'lobby');
  await has(again, '#plataBox', 'Tu saldo$10.000');
});

test('si la sala no se puede recuperar, el celular dice cuánto saldo tenía', async () => {
  const { ana, freddy, room } = await betting();
  for (const page of [ana, freddy]) {
    await saved(page, room);
    const all = JSON.parse(page.window.localStorage.getItem('bingoPozo'));
    all[room.id].copy = `x${all[room.id].copy}`; // como si la hubiera cerrado otra clave
    page.window.localStorage.setItem('bingoPozo', JSON.stringify(all));
  }
  crash(room);
  await until('Freddy en la portada', () => freddy.view() === 'home');
  assert.match(freddy.text('#homeError'), /La sala \w{4} ya se cerró.*Tu saldo era de \$10\.000: díselo a quien guarda la plata\./);
  assert.equal(freddy.visible('#btnMoneyRoom'), false, 'no ofrece volver a donde no se puede');
  const store = { bingoPozo: JSON.stringify({ [room.id]: { copy: 'x', at: Date.now(), name: 'Luis', balance: 4000 } }) };
  const luis = track(await h.openPage('/', { name: 'Luis', store }));
  luis.click('#btnMoneyRoom');
  await until('le dice', () => /ya no se puede recuperar\. Tu saldo era de \$4\.000/.test(luis.text('#homeError')));
  assert.equal(luis.visible('#btnMoneyRoom'), false);
});

test('otra persona puede guardar la plata: ella confirma y le salen los números', async () => {
  const { ana, room } = await host();
  await bet(ana);
  const marta = await guest(room, 'Marta', { bingoLlave: '"3209998877"' });
  const freddy = await guest(room, 'Freddy');
  await until('están', () => ana.inside.state.room.pot.people.length === 3);
  ana.click('#potKeeper');
  ana.$$('#formPeople button').find((b) => b.textContent.includes('Marta')).dispatchEvent(new ana.window.MouseEvent('click', { bubbles: true }));
  assert.match(ana.text('#formLlaveLabel'), /Llave de Marta/);
  assert.equal(ana.$('#formLlave').value, '', 'no propone el número de Ana para otra persona');
  ana.click('#btnFormYes');
  await until('Marta se entera', () => /Ahora tú guardas la plata/.test(toast(marta)));
  press(marta, 'keeper');
  assert.equal(marta.$('#formLlave').value, '320 999 8877');
  marta.click('#btnFormYes');
  await has(freddy, '#plataBox .nq', 'Pásale a Marta por Bre-B320 999 8877$10.000');
  press(freddy, 'sent');
  await until('le llega a Marta', () => marta.$('#plataBox [data-do="got"]'));
  assert.equal(ana.$('#plataBox [data-do="got"]'), null);
  press(marta, 'got');
  await has(freddy, '#plataBox', 'La guarda Marta');
});

test('quien solo dirige no pone plata, y en modo Libre se paga por cartón', async () => {
  const { ana, room } = await host({ play: false });
  assert.equal(find(room, 'Ana').directOnly, true);
  ana.click('#sharedCount [data-count="0"]');
  await until('modo Libre', () => room.cardsPerPlayer === 0);
  await bet(ana);
  await has(ana, '#potSum', 'Cada quien paga $1.000 por cada cartón que lleve.');
  await has(ana, '#plataBox', 'Plata de la sala');
  assert.doesNotMatch(ana.text('#plataBox .cuentas'), /Ana/);
  const [freddy, luis] = [await guest(room, 'Freddy'), await guest(room, 'Luis')];
  freddy.click('#cardCount [data-count="3"]');
  luis.click('#cardCount [data-count="1"]');
  await until('eligieron', () => find(room, 'Freddy').cards.length === 3 && find(room, 'Luis').cards.length === 1);
  for (const p of [freddy, luis]) press(p, 'sent');
  await until('las dos', () => ana.$$('#plataBox [data-do="got"]').length === 2);
  press(ana, 'got');
  await until('una', () => ana.$$('#plataBox [data-do="got"]').length === 1);
  press(ana, 'got');
  await has(freddy, '#plataBox', 'Te alcanza para 3 rondas de $3.000');
  await start(ana, room);
  await has(ana, '#potStrip', 'Línea$1.200Cartón lleno$2.800La plataVer');
  assert.deepEqual([account(room, 'Freddy').balance, account(room, 'Luis').balance], [7000, 9000]);
});

test('"No juego la próxima" es de una sola ronda, y un nombre con símbolos no rompe nada', async () => {
  const { ana, freddy, room } = await betting();
  const odd = '<b>Ñ&"'; // no debe leerse como código de la página
  const luis = await h.joinRoom(room.id, odd);
  await luis.send('potSent', {});
  await until('Ana lo ve', () => ana.$('#plataBox [data-do="got"]'));
  assert.ok(ana.text('#plataBox .cuentas').includes(odd));
  press(ana, 'got');
  const box = () => freddy.$('#plataBox [data-do="rest"]');
  box().checked = true;
  box().dispatchEvent(new freddy.window.Event('change', { bubbles: true }));
  await until('Freddy descansa', () => find(room, 'Freddy').resting);
  await until('confirmado', () => account(room, odd).balance === 10000);
  await start(ana, room);
  assert.equal(ana.visible('#askModal'), false, 'no pregunta por quien quiso descansar');
  await until('mira', () => freddy.text('#boardNote') === 'Estás mirando esta ronda.');
  assert.equal(account(room, 'Freddy').balance, 10000);
  ana.click('#btnReset');
  ana.click('#btnConfirmKeep');
  await until('a la siguiente juega', () => account(room, 'Freddy').balance === 9000);
});

test('la TV muestra el QR para apostar solo en la espera y mientras se apuesta', async () => {
  const tv = track(await h.openTv());
  const room = tv.room();
  const ana = await h.client();
  Object.assign(ana, await ana.send('joinRoom', { roomId: room.id, name: 'Ana', cards: 1 }));
  await ana.send('setPot', { on: true, price: 1000, buyIn: 10000, llave: '@ana1234' });
  const showing = () => tv.$('#s2').classList.contains('con-pay');
  await until('se apuesta', () => /Cada cartón vale/.test(tv.text('#foot')));
  assert.equal(showing(), false);
  await ana.send('potQr', { image: QR });
  await until('lo muestra', showing);
  assert.equal(tv.$('#payQr').getAttribute('src'), QR);
  assert.match(tv.text('#payTo'), /Pásale a Ana/);
  await ana.send('setPot', { on: false });
  await until('sin apostar se quita', () => !showing());
});

test('en la TV, con empate dice cuánto es para cada uno, y quien solo dirige no debe plata', async () => {
  const tv = track(await h.openTv());
  const room = tv.room();
  const all = [];
  for (const name of ['Ana', 'Freddy', 'Luis']) {
    const c = await h.client();
    all.push(Object.assign(c, await c.send('joinRoom', { roomId: room.id, name, cards: 1 })));
  }
  const [ana, freddy, luis] = all;
  find(room, 'Ana').directOnly = true;
  find(room, 'Ana').cards = [];
  await ana.send('setGameMode', { mode: 'esquinas' });
  await ana.send('setPot', { on: true, price: 1000, buyIn: 10000 });
  await has(tv, '#fam', 'Sin plata');
  assert.match(tv.$$('#fam li')[0].textContent, /Ana.*Dirige/);
  for (const c of [freddy, luis]) await ana.send('potCash', { pid: c.pid, amount: 10000 });
  await h.startManual(ana);
  const card = find(room, 'Freddy').cards[0];
  find(room, 'Luis').cards = [card];
  await h.draw(ana, room, h.numsOf(card, CORNERS));
  for (const i of CORNERS) await Promise.all([h.mark(freddy, i), h.mark(luis, i)]);
  await until('celebra', () => tv.scene() === 's4');
  await has(tv, '#more', '+$1.000cada uno');
});

test('la TV muestra cuánto vale cada premio, cuánto se lleva quien gana y los saldos', async () => {
  const tv = track(await h.openTv());
  const room = tv.room();
  const names = ['Ana', 'Freddy', 'Luis'];
  const all = [];
  for (const name of names) {
    const c = await h.client();
    all.push(Object.assign(c, await c.send('joinRoom', { roomId: room.id, name, cards: 1 })));
  }
  await all[0].send('setPot', { on: true, price: 1000, buyIn: 10000, first: 30 });
  await has(tv, '#foot', 'Cada cartón vale $1.000. Ana comienza desde su celular.');
  await until('faltan dos', () => tv.$$('#fam li').filter((li) => li.textContent.includes('Sin plata')).length === 2);
  for (const c of all.slice(1)) { await c.send('potSent', {}); await all[0].send('potConfirm', { pid: c.pid, amount: 10000 }); }
  await until('ya están', () => tv.$$('#fam li').every((li) => li.textContent.includes('$10.000')));
  await h.startManual(all[0]);
  await until('la partida', () => tv.scene() === 's3');
  await has(tv, '#g2', 'Línea $900');
  const card = find(room, 'Freddy').cards[0];
  await h.draw(all[0], room, h.numsOf(card, [0, 1, 2, 3]));
  await until('caen', () => tv.text('#cnt') === '4');
  for (const i of [0, 1, 2, 3]) await h.mark(all[1], i);
  await has(tv, '#g1', 'Se juega: Línea por $900');
  assert.equal(tv.text('#g2'), '¡A Freddy le falta 1!');
  await h.draw(all[0], room, h.numsOf(card, [4]));
  await h.mark(all[1], 4);
  await until('celebra', () => tv.scene() === 's4');
  await has(tv, '#more', '+$900');
  assert.match(tv.text('#rank'), /FreddySaldo \$9\.900/);
  await all[0].send('resetGame', { keepCards: true });
  await all[0].send('potClose', { on: true });
  await has(tv, '#foot', 'Cuentas claras');
  await until('cuánto le toca a cada uno', () => tv.$$('#fam li').every((li) => li.textContent.includes('$10.000')), 5000);
});
