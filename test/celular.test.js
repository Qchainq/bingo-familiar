// Jugar desde el celular: cartones grandes, cuánto falta, reacciones y premios.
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

// Jugador en la página, con `count` cartones y la partida empezada.
async function playingWith(count, mode = 'carton-lleno') {
  const host = await h.createRoom('Lucía', { cards: count, play: false });
  await host.send('setGameMode', { mode });
  const page = track(await h.joinWithPage(host.roomId, 'Mateo'));
  const room = h.rooms.get(host.roomId);
  const me = [...room.players.values()].find((p) => p.name === 'Mateo');
  await h.startManual(host);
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
  assert.equal(page.text('#startGoal'), 'Gana quien llene todo el borde del cartón: 16 números.');
  await h.draw(host, room, [numOf(me, 0, 0)]);
  await h.until('se quita al salir la balota', () => page.$('#startCard').classList.contains('hidden'));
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
  const other = track(await h.joinWithPage(host.roomId, 'Eva')); // entra con la partida empezada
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
      await h.startManual(host);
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

test('cada pantalla empieza desde arriba, también en Safari; si la mueve la persona, no', async () => {
  const page = track(await h.openPage('/', { name: 'Lucía' }));
  const w = page.window;
  let y = 21; // la portada quedó bajada
  const moves = [];
  Object.defineProperty(w, 'scrollY', { get: () => y, configurable: true });
  w.scrollTo = (left, top) => { y = top; moves.push(top); };
  page.click('#btnShowCreate');
  page.click('#btnCreate');
  await h.until('entra a su sala', () => page.view() === 'lobby');
  assert.deepEqual(moves, [0]);
  await h.until('la mueve un píxel y vuelve', () => moves.length === 3);
  assert.deepEqual(moves, [0, 1, 0]);

  y = 300; // bajó a escoger el modo y comienza
  page.click('#btnStart');
  await h.until('empieza', () => page.view() === 'game');
  w.dispatchEvent(new w.Event('touchstart'));
  await h.sleep(450);
  assert.deepEqual(moves, [0, 1, 0, 0], 'si ya la está tocando, no se mueve sola');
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

// --- Android ---
const ANDROID = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/29.0 Chrome/136.0.0.0 Mobile Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

test('la página declara sus colores, y solo el iPhone la dibuja debajo de las barras', async () => {
  const get = async (ua) => { const r = await fetch(h.baseUrl(), { headers: { 'user-agent': ua } }); const html = await r.text(); return { html, view: html.match(/<meta name="viewport".*/)[0], vary: r.headers.get('vary') }; };
  const [android, iphone] = [await get(ANDROID), await get(IPHONE)];
  for (const { html, view, vary } of [android, iphone]) {
    assert.match(html, /<meta name="color-scheme" content="light dark" \/>/, 'sin esto Android le cambia los colores');
    assert.match(html, /:root\{color-scheme:light dark/);
    assert.match(view, /width=device-width, initial-scale=1, .*interactive-widget=resizes-content"/);
    assert.match(vary, /User-Agent/i, 'son dos páginas distintas');
  }
  assert.match(iphone.view, /viewport-fit=cover/);
  assert.doesNotMatch(android.view, /viewport-fit=cover/);
});

test('si Android tapa la página con sus barras y no lo dice, la app deja el espacio', async () => {
  const phone = async (ua, size, told = '0px') => track(await h.openPage('/', { setup: (w) => {
    Object.defineProperty(w.navigator, 'userAgent', { value: ua });
    setSize(w, size);
    const real = w.getComputedStyle.bind(w);
    w.getComputedStyle = (el, ...r) => { const css = real(el, ...r); return el === w.document.documentElement ? { getPropertyValue: (p) => (p === '--safe-top' ? told : p.startsWith('--safe') ? '0px' : css.getPropertyValue(p)) } : css; };
  } }));
  const setSize = (w, { inner, screen, angle = 0 }) => {
    [w.innerWidth, w.innerHeight] = inner;
    Object.defineProperty(w, 'screen', { configurable: true, value: { width: screen[0], height: screen[1], orientation: { angle } } });
  };
  const bars = (p) => ['top', 'right', 'bottom', 'left'].map((s) => p.window.document.documentElement.style.getPropertyValue(`--bar-${s}`) || '0px').join(' ');
  const turn = (p, size) => { setSize(p.window, size); p.window.dispatchEvent(new p.window.Event('resize')); };

  const whole = { inner: [384, 853], screen: [384, 853] };
  const under = await phone(ANDROID, whole);
  assert.equal(bars(under), '36px 0px 48px 0px');
  turn(under, { inner: [384, 520], screen: [384, 853] });
  assert.equal(bars(under), '36px 0px 48px 0px', 'al abrir el teclado la página sigue debajo de la barra de arriba');
  turn(under, { inner: [853, 384], screen: [853, 384], angle: 90 });
  assert.equal(bars(under), '28px 48px 0px 32px');
  turn(under, { inner: [853, 384], screen: [853, 384], angle: 270 });
  assert.equal(bars(under), '28px 32px 0px 48px');
  turn(under, whole);
  Object.defineProperty(under.window.document, 'fullscreenElement', { configurable: true, value: under.window.document.body });
  under.window.document.dispatchEvent(new under.window.Event('fullscreenchange'));
  assert.equal(bars(under), '0px 0px 0px 0px', 'en pantalla completa no hay barras');

  assert.equal(bars(await phone(ANDROID, { inner: [384, 774], screen: [384, 853] })), '0px 0px 0px 0px', 'si la página no llega debajo, no sobra espacio');
  assert.equal(bars(await phone(ANDROID, whole, '32px')), '0px 0px 0px 0px', 'si el celular sí avisa, manda lo que diga');
  assert.equal(bars(await phone(IPHONE, whole)), '0px 0px 0px 0px');
});
