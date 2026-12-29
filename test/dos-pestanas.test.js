// La misma persona con la sala abierta en dos pestañas: cada QR que se escanea abre otra.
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

const CORNERS = [0, 4, 20, 24];
const online = (room, name) => [...room.players.values()].find((p) => p.name === name).online;

// Ana dirige; Mateo juega con la sala abierta en dos pestañas (la segunda se abrió después).
async function twoTabs() {
  const host = await h.createRoom('Ana', { cards: 1 });
  await host.send('setGameMode', { mode: 'esquinas' });
  const first = track(await h.joinWithPage(host.roomId, 'Mateo'));
  const second = track(await h.openPage(`/?room=${host.roomId}`, { session: first.session() }));
  await h.until('la segunda pestaña entra sola', () => second.view() === 'lobby');
  const room = h.rooms.get(host.roomId);
  const mateo = [...room.players.values()].find((p) => p.name === 'Mateo');
  assert.equal(room.players.size, 2, 'es la misma persona, no otra');
  return { host, room, mateo, first, second };
}

test('en las dos pestañas soy yo: mis marcas, "¡Ganaste!" y mi premio', async () => {
  const { host, room, mateo, first, second } = await twoTabs();
  await h.startManual(host);
  await h.draw(host, room, h.numsOf(mateo.cards[0], CORNERS));
  const cell = (page, i) => page.$(`.cell[data-card="0"][data-cell="${i}"]`);
  for (const page of [first, second]) await h.until('se ven las cuatro cantadas', () => CORNERS.every((i) => cell(page, i) && cell(page, i).classList.contains('called')));
  for (const i of CORNERS) {
    cell(first, i).dispatchEvent(new first.window.MouseEvent('click', { bubbles: true }));
    await h.until('se marca en las dos', () => [first, second].every((p) => cell(p, i).classList.contains('marked')));
  }
  for (const page of [first, second]) {
    await h.until('sale el cartel', () => page.visible('#winOverlay'));
    assert.equal(page.text('#winName'), '¡Ganaste!');
  }
  assert.equal(mateo.wins, 1, 'un solo premio');
});

test('cerrar una pestaña no lo desconecta; cerrar la última, sí', async () => {
  const { room, first, second } = await twoTabs();
  second.window.close();
  await h.sleep(150);
  assert.equal(online(room, 'Mateo'), true);
  const shown = () => [...first.$('.mini-card').querySelectorAll('span')].map((x) => x.textContent).join();
  const before = shown();
  first.click('#btnSwapCards');
  await h.until('sigue recibiendo lo suyo', () => shown() !== before);
  first.window.close();
  await h.until('ahora sí queda desconectado', () => !online(room, 'Mateo'));
});

test('el cantor con dos pestañas no pierde el mando al cerrar una', async () => {
  const host = track(await h.openPage('/', { name: 'Ana' }));
  host.click('#btnShowCreate');
  host.click('#btnCreate');
  await h.until('crea la sala', () => host.view() === 'lobby');
  const room = h.rooms.get(host.text('#lobbyCode'));
  const luis = await h.joinRoom(room.id, 'Luis');
  const other = track(await h.openPage('/', { session: host.session() }));
  await h.until('la otra pestaña entra', () => other.view() === 'lobby');
  other.window.close();
  await h.sleep(150);
  assert.equal(luis.room.players.find((p) => p.isHost).name, 'Ana');
  assert.equal(host.visible('#btnStart'), true);
  host.click('#btnStart');
  await h.until('y puede empezar', () => room.state === 'playing');
});

test('salir en una pestaña saca a las dos, y quitar a alguien también', async () => {
  const a = await twoTabs();
  a.second.click('#btnLeave');
  a.second.click('#btnAskYes');
  await h.until('la otra vuelve al inicio', () => a.first.view() === 'home');
  assert.equal(a.first.text('#homeError'), 'Saliste de la sala desde otra pestaña u otro celular.');
  assert.equal(a.room.players.size, 1);

  const b = await twoTabs();
  await b.host.send('kickPlayer', { pid: b.mateo.pid });
  await h.until('salen las dos', () => b.first.view() === 'home' && b.second.view() === 'home');
  assert.equal(b.first.text('#homeError'), 'El cantor te quitó de la sala.');
});
