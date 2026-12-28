// Jugar desde el celular: cartones grandes, cuánto falta, reacciones y premios.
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

// Jugador en la página, con `count` cartones y la partida empezada.
async function playingWith(count, mode = 'carton-lleno') {
  const host = await h.createRoom('Lucía', { cards: count, play: false });
  await host.send('setGameMode', { mode });
  const page = track(await h.joinWithPage(host.roomId, 'Mateo'));
  const room = h.rooms.get(host.roomId);
  const me = [...room.players.values()].find((p) => p.name === 'Mateo');
  await host.send('startGame');
  await h.until('ve sus cartones', () => page.view() === 'game' && page.$$('.bingo-card').length === count);
  return { host, page, room, me };
}
const current = (page) => page.$$('.bingo-card').findIndex((c) => c.classList.contains('current'));

test('con 4 cartones: uno grande, y la miniatura avisa sin cambiar de cartón sola', async () => {
  const { host, page, room, me } = await playingWith(4);
  assert.equal(page.visible('#cardTabs'), true);
  assert.equal(page.$$('.thumb').length, 4);
  assert.equal(current(page), 0);

  // Un número que está en el cartón 3 y no en el 1.
  const first = new Set(me.cards[0].cells.map((c) => c.num));
  const idx = me.cards[2].cells.findIndex((c) => !c.free && !first.has(c.num));
  await h.draw(host, room, [me.cards[2].cells[idx].num]);
  const thumb = page.$$('.thumb')[2];
  await h.until('se ilumina la miniatura 3', () => thumb.classList.contains('pending'));
  assert.equal(thumb.getAttribute('aria-label'), 'Cartón 3, 1 por marcar');
  assert.equal(thumb.querySelector('.thumb-count').textContent, '1');
  assert.equal(page.$$('.thumb')[0].classList.contains('pending'), false);
  assert.equal(current(page), 0, 'no cambia de cartón por su cuenta');

  page.click('[data-thumb="2"]');
  assert.equal(current(page), 2);
  assert.equal(thumb.getAttribute('aria-pressed'), 'true');
  page.click('.bingo-card.current .cell.called');
  await h.until('queda marcado en el cartón 3', () => me.marked[2].has(idx));
  await h.until('la miniatura se apaga', () => !thumb.classList.contains('pending'));
  assert.equal(current(page), 2, 'sigue en el cartón que eligió');
});

test('"Ver todos" muestra los cartones juntos y se recuerda; con 2 no hace falta', async () => {
  const { page } = await playingWith(3);
  assert.equal(page.$('#cardsArea').dataset.view, 'one');
  assert.equal(page.text('#btnCardsView'), 'Ver todos');
  page.click('#btnCardsView');
  assert.equal(page.$('#cardsArea').dataset.view, 'all');
  assert.equal(page.text('#btnCardsView'), 'Ver uno grande');
  assert.equal(page.window.localStorage.getItem('bingoCardsView'), 'all');
  page.click('#btnCardsView');
  assert.equal(page.$('#cardsArea').dataset.view, 'one');

  const two = await playingWith(2);
  assert.equal(two.page.visible('#cardTabs'), false);
});

test('al ganar se ve el cartón ganador, aunque estuviera en miniatura', async () => {
  const { host, page, room, me } = await playingWith(3, 'esquinas');
  const corners = [0, 4, 20, 24];
  await h.draw(host, room, corners.map((i) => me.cards[1].cells[i].num));
  await h.until('salieron las 4', () => page.$$('.bingo-card')[1].querySelectorAll('.called').length >= 4);
  assert.equal(current(page), 0);
  // Marca desde "Ver todos": el elegido sigue siendo el cartón 1.
  page.click('#btnCardsView');
  for (const i of corners) page.click(`.cell[data-card="1"][data-cell="${i}"]`);
  await h.until('se resalta el cartón ganador', () => page.$$('.bingo-card')[1].querySelectorAll('.win-cell').length > 0);
  assert.equal(current(page), 1);
});

const CORNERS = [0, 4, 20, 24];
const numOf = (me, card, i) => me.cards[card].cells[i].num;

test('al empezar se explica cómo se gana, sin tapar la primera balota', async () => {
  const { host, page, room, me } = await playingWith(1, 'marco');
  assert.equal(page.$('#startCard').classList.contains('hidden'), false);
  assert.equal(page.text('#startGoal'), 'Gana quien complete el borde del cartón.');
  await h.draw(host, room, [numOf(me, 0, 0)]);
  await h.until('se quita al salir la balota', () => page.$('#startCard').classList.contains('hidden'));
});

test('la voz ya no dice "suerte para todos, primera balota"', () => {
  const code = fs.readFileSync(path.join(__dirname, '../public/app.min.js'), 'utf8');
  assert.doesNotMatch(code, /intro\.mp3|[Ss]uerte para todos|[Pp]rimera balota!/);
});

test('la barra dice cuánto falta y señala el número que hace ganar', async () => {
  const { host, page, room, me } = await playingWith(1, 'esquinas');
  assert.equal(page.text('#gameModeName'), '4 esquinas: te faltan 4');
  await h.draw(host, room, CORNERS.slice(0, 3).map((i) => numOf(me, 0, i)));
  await h.until('se habilitan', () => page.$$('.cell.called').length === 3);
  assert.equal(page.$$('.cell.need').length, 0, 'todavía no ha marcado');
  page.$$('.cell.called').forEach((c) => c.click());
  await h.until('avisa', () => page.text('#gameModeName') === `¡Solo te falta el ${numOf(me, 0, 24)}!`);
  assert.deepEqual(page.$$('.cell.need').map((c) => c.textContent), [String(numOf(me, 0, 24))]);
  assert.equal(page.$('.cell.need').classList.contains('called'), false);
});

test('al ganar, cada quien ve su cartel; el marcador y el trofeo siguen en la sala', async () => {
  const { host, page, room, me } = await playingWith(1, 'esquinas');
  const other = track(await h.joinWithPage(host.roomId, 'Eva')); // entra mirando
  for (const round of [1, 2]) {
    await h.draw(host, room, CORNERS.map((i) => numOf(me, 0, i)));
    await h.until('se habilitan', () => page.$$('.cell.called').length === 4);
    page.$$('.cell.called').forEach((c) => c.click());
    await h.until('gana', () => page.text('#winName') === '¡Ganaste!' && page.visible('#winOverlay'));
    assert.equal(page.text('#winText'), 'Completaste las cuatro esquinas');
    await h.until('la otra ve quién ganó', () => other.text('#winName') === '¡Mateo!');
    assert.equal(other.text('#winText'), 'completó las cuatro esquinas');
    assert.doesNotMatch(page.text('#gameModeName'), /te faltan 0/);
    await h.until('se anuncia el final', () => page.text('#gameModeName') === '¡Terminó la ronda!');
    if (round === 2) await h.until('sale el marcador', () => page.text('#winBoard') === '🏆 Mateo 2');
    else assert.equal(page.visible('#winBoard'), false, 'con un solo premio no hay marcador');
    await host.send('resetGame', { keepCards: true });
    await h.until('vuelven a la sala', () => page.view() === 'lobby');
    await h.until('sale el trofeo', () => page.text('#playerList .wins') === `🏆${round}`);
    if (round === 1) {
      await host.send('startGame');
      await h.until('otra ronda', () => page.view() === 'game');
    }
  }
});

test('una reacción vuela en la pantalla de todos y no ensucia el chat', async () => {
  const { host, page, room } = await playingWith(1);
  page.click('#reactBar [data-emoji="😂"]');
  await h.until('vuela', () => page.$('.fly'));
  assert.equal(page.text('.fly'), '😂Mateo');
  assert.equal(room.chat.length, 0);
  assert.equal((await host.send('react', { emoji: '<b>' })).ok, false, 'solo las de la lista');
  assert.equal((await host.send('react', { emoji: '👏' })).ok, true);
  assert.equal((await host.send('react', { emoji: '👏' })).ok, false, 'no se puede inundar la pantalla');
});

test('en la sala cada quien ve sus cartones y puede cambiarlos', async () => {
  const host = await h.createRoom('Lucía', { cards: 2, play: false });
  const page = track(await h.joinWithPage(host.roomId, 'Mateo'));
  const me = [...h.rooms.get(host.roomId).players.values()].find((p) => p.name === 'Mateo');
  const shown = () => page.$$('.mini-card').map((c) => [...c.querySelectorAll('span')].map((x) => x.textContent).join());
  const real = () => me.cards.map((c) => c.cells.map((x) => (x.free ? '★' : x.num)).join());
  await h.until('se ven los suyos', () => shown().length === 2);
  assert.deepEqual(shown(), real());
  const before = shown().join();
  page.click('#btnSwapCards');
  await h.until('se ven los nuevos', () => shown().join() !== before && shown().join() === real().join());
});

test('"listos" no cuenta a quien se desconectó', async () => {
  const page = track(await h.openPage('/', { name: 'Lucía' }));
  page.click('#btnShowCreate');
  page.click('#btnCreate');
  await h.until('entra a su sala', () => page.view() === 'lobby');
  const ana = await h.joinRoom(page.text('#lobbyCode'), 'Ana');
  await h.until('están los dos', () => page.text('#lobbyReady') === '2 jugadores listos');
  ana.socket.disconnect();
  await h.until('queda uno', () => page.text('#lobbyReady') === '1 jugador listo');
});
