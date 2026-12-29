// Las formas de ganar (public/comun/figuras.js): dibujos, premios y cómo se escogen.
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers.js');
const { ALL_CELLS, FAVORITES, GOAL_LABEL, GOAL_SETS, GOAL_WIN, GROUPS, MODES, MODE_GOALS, completed } = require('../public/comun/figuras.js');

before(h.start);
after(h.stop);
let opened = [];
const track = (page) => { opened.push(page); return page; };
afterEach(() => {
  const errors = opened.flatMap((p) => p.errors);
  opened = [];
  assert.deepEqual(errors, [], 'la página no debe lanzar errores');
});
const numbers = (set) => set.filter((i) => i !== 12);

test('cada figura es distinta, cabe en el cartón y tiene sus textos', () => {
  const [ids, shapes] = [new Set(), new Map()];
  for (const m of MODES) {
    assert.match(m.id, /^[a-z-]+$/);
    assert.equal(ids.has(m.id), false, `${m.id} repetida`);
    ids.add(m.id);
    assert.ok(m.name && /^(Gana|Dos premios)/.test(m.desc), m.id);
    if (m.goals) continue;
    for (const set of GOAL_SETS[m.id]) {
      assert.equal(new Set(set).size, set.length);
      assert.ok(set.every((i) => ALL_CELLS.includes(i)) && numbers(set).length >= 4, m.id);
    }
    if (GOAL_SETS[m.id].length === 1) {
      const shape = numbers(GOAL_SETS[m.id][0]).sort((a, b) => a - b).join();
      assert.equal(shapes.has(shape), false, `${m.id} es igual a ${shapes.get(shape)}`);
      shapes.set(shape, m.id);
    }
    const said = m.desc.match(/(\d+) números/);
    if (said) assert.equal(Number(said[1]), numbers(GOAL_SETS[m.id][0]).length, `${m.id} dice bien cuántos son`);
    assert.equal(GOAL_WIN[m.id].length, 4);
    assert.ok(GOAL_LABEL[m.id]);
  }
  assert.equal(GROUPS.find((g) => g.name === 'Letras').modes.map((m) => m.letter).join(''), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ');
  for (const id of ['l', 'cuadro-pequeno']) assert.ok(FAVORITES.some((m) => m.id === id), `${id} está a la mano`);
});

test('las más pedidas son las que son, y no al revés', () => {
  const cells = {
    l: [0, 5, 10, 15, 20, 21, 22, 23, 24],
    t: [0, 1, 2, 3, 4, 7, 12, 17, 22],
    x: [0, 4, 6, 8, 12, 16, 18, 20, 24],
    'cuadro-pequeno': [6, 7, 8, 11, 13, 16, 17, 18],
    marco: [0, 1, 2, 3, 4, 5, 9, 10, 14, 15, 19, 20, 21, 22, 23, 24],
    esquinas: [0, 4, 20, 24],
    cruz: [2, 7, 10, 11, 12, 13, 14, 17, 22],
  };
  for (const [goal, on] of Object.entries(cells)) assert.deepEqual(GOAL_SETS[goal], [on], goal);
  assert.equal(GOAL_SETS.linea.length, 12);
  assert.equal(GOAL_SETS['doble-linea'].length, 66);
  assert.deepEqual(GOAL_SETS.cuadrito, [[0, 1, 5, 6], [3, 4, 8, 9], [15, 16, 20, 21], [18, 19, 23, 24]]);
});

test('se gana con todas las casillas de la figura, y con ninguna de menos', () => {
  for (const goal of Object.keys(GOAL_SETS)) {
    for (const set of GOAL_SETS[goal]) {
      const need = numbers(set);
      const hit = (marked) => (i) => i === 12 || marked.includes(i);
      assert.ok(completed(goal, hit(need)), goal);
      if (GOAL_SETS[goal].length === 1) {
        for (const missing of need) assert.equal(completed(goal, hit(ALL_CELLS.filter((i) => i !== missing))), null, `${goal} sin la ${missing}`);
      }
    }
  }
});

test('jugando de verdad: la L, el cuadro pequeño, el cuadrito en otra esquina y el corazón', async () => {
  for (const [mode, cells] of [['l', GOAL_SETS.l[0]], ['cuadro-pequeno', GOAL_SETS['cuadro-pequeno'][0]], ['cuadrito', [18, 19, 23, 24]], ['corazon', GOAL_SETS.corazon[0]]]) {
    const host = await h.createRoom('Ana', { cards: 1 });
    const room = h.rooms.get(host.roomId);
    assert.equal((await host.send('setGameMode', { mode })).ok, true);
    assert.equal(room.gameMode, mode);
    await host.send('startGame');
    await host.send('toggleAutoDraw', { on: false });
    const card = [...room.players.values()][0].cards[0];
    const need = numbers(cells);
    await h.draw(host, room, need.map((i) => card.cells[i].num));
    for (const i of need.slice(0, -1)) await h.mark(host, i);
    assert.equal(host.winners.length, 0, `${mode}: todavía no`);
    await h.mark(host, need.at(-1));
    await h.until(`gana con ${mode}`, () => host.winners.length === 1);
    assert.equal(host.winners[0].goal, mode);
    assert.deepEqual([...room.winners[mode].players[0].cells].sort((a, b) => a - b), [...cells].sort((a, b) => a - b), 'se señalan sus casillas');
  }
});

test('una forma que no existe no se acepta', async () => {
  const host = await h.createRoom('Ana', { cards: 1 });
  for (const mode of ['nada', '__proto__', 'constructor', null, 5]) {
    await host.send('setGameMode', { mode });
    assert.ok(MODE_GOALS[h.rooms.get(host.roomId).gameMode], String(mode));
    assert.equal(h.rooms.get(host.roomId).gameMode, 'linea-completa');
  }
});

test('el cantor escoge entre todas las figuras y los demás ven cuál es', async () => {
  const ana = track(await h.openPage('/', { name: 'Ana' }));
  ana.click('#btnShowCreate');
  ana.click('#btnCreate');
  await h.until('su sala', () => ana.view() === 'lobby');
  const code = ana.text('#lobbyCode');
  const room = h.rooms.get(code);
  const luis = track(await h.joinWithPage(code, 'Luis'));
  assert.equal(luis.visible('#btnAllModes'), false, 'solo el cantor escoge');
  assert.deepEqual(ana.$$('#modeSelect .mode-opt').map((b) => b.dataset.mode), FAVORITES.map((m) => m.id));

  ana.click('#btnAllModes');
  assert.equal(ana.visible('#modeModal'), true);
  assert.equal(ana.$$('#modeAll .mode-opt').length, MODES.length);
  assert.equal(ana.$('#modeAll .active').dataset.mode, 'linea-completa');
  assert.equal(ana.$('#modeAll [data-mode="l"]').getAttribute('aria-label'), 'La L');
  ana.click('#modeAll [data-mode="corazon"]');
  assert.equal(ana.visible('#modeModal'), false);
  await h.until('queda escogido y a la vista', () => ana.$('#modeSelect .active')?.dataset.mode === 'corazon');
  assert.equal(ana.$$('#modeSelect .mode-opt').length, FAVORITES.length);
  assert.equal(ana.text('#modeInfo'), 'Gana quien llene el corazón, como en el dibujo: 10 números.');
  await h.until('Luis lo ve', () => luis.text('#modeSelect') === 'Corazón');

  // En la partida: lo que no es del corazón va apagado.
  ana.click('#btnStart');
  await h.until('empieza', () => luis.view() === 'game' && luis.$$('.cell').length === 25);
  assert.equal(luis.text('#startGoal'), 'Gana quien llene el corazón, como en el dibujo: 10 números.');
  assert.deepEqual(luis.$$('.cell').map((c, i) => (c.classList.contains('aside') ? -1 : i)).filter((i) => i >= 0), GOAL_SETS.corazon[0]);
  assert.match(luis.text('#gameModeName'), /^Corazón: te faltan 10$/);
  assert.equal(room.gameMode, 'corazon');
});

test('con líneas o cartón lleno ninguna casilla va apagada', async () => {
  const host = await h.createRoom('Ana', { cards: 1 });
  const page = track(await h.joinWithPage(host.roomId, 'Luis'));
  await host.send('startGame');
  await h.until('empieza', () => page.view() === 'game' && page.$$('.cell').length === 25);
  assert.equal(page.$$('.cell.aside').length, 0);
});

test('la TV muestra la figura y felicita con su nombre', async () => {
  const tv = track(await h.openTv());
  const room = tv.room();
  const ana = await h.client();
  Object.assign(ana, await ana.send('joinRoom', { roomId: room.id, name: 'Ana', cards: 1 }));
  await ana.send('setGameMode', { mode: 'l' });
  await h.until('la anuncia', () => /Se juega: La L/.test(tv.text('#foot')));
  assert.equal(tv.$$('#foot .pattern .on').length, 9);
});
