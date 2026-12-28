// La voz del cantor: que estén todas las grabaciones y que suenen en su momento.
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers.js');

const AUDIO = path.join(__dirname, '../public/audio');
const code = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
let opened = [];
before(h.start);
after(h.stop);
afterEach(() => {
  const errors = opened.flatMap((p) => p.errors);
  opened = [];
  assert.deepEqual(errors, [], 'la página no debe lanzar errores');
});

// Cantor en la página, con la partida empezada. `random`: 0 = siempre hay chiste; 0.99 = nunca.
async function singer({ guest = 'Ana', mode = 'esquinas', seconds = () => 0.05, random = 0.99, store, play = true } = {}) {
  const log = [];
  const page = await h.openPage('/', { name: 'Lucía', sound: { log, seconds }, store });
  opened.push(page);
  page.window.Math.random = () => random;
  page.click('#btnShowCreate');
  if (!play) page.click('#roleSelect [data-play="false"]');
  page.click('#btnCreate');
  await h.until('entra a su sala', () => page.view() === 'lobby');
  const room = h.rooms.get(page.text('#lobbyCode'));
  page.click(`#modeSelect [data-mode="${mode}"]`);
  await h.until('cambia el modo', () => room.gameMode === mode);
  const ana = await h.joinRoom(room.id, guest);
  const card = [...room.players.values()].find((p) => p.name === guest).cards[0];
  page.click('#btnStart');
  await h.until('empieza', () => page.view() === 'game');
  const next = async (num) => { // hace salir este número tocando el botón
    room.remainingBalls = room.remainingBalls.filter((x) => x !== num).concat(num);
    await h.until('se puede sacar', () => !page.$('#btnDraw').disabled);
    page.click('#btnDraw');
    await h.until(`dice el ${num}`, () => log.includes(`ball-${num}`));
  };
  const spoken = () => log.filter((x) => !/^(fin|corte) /.test(x));
  return { page, room, ana, card, log, next, spoken };
}

test('todas las voces tienen todas sus grabaciones, y los números son cortos', () => {
  const server = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
  const ids = [...code.slice(code.indexOf('const VOICES = ['), code.indexOf('function voiceMeta')).matchAll(/id: '(\w+)'/g)].map((m) => m[1]);
  assert.deepEqual(eval(server.match(/const VOICE_IDS = (\[.*?\]);/)[1]), ids, 'servidor y página ofrecen las mismas');
  const range = (kind, n) => Array.from({ length: n }, (_, i) => `${kind}-${i + 1}`);
  const phrases = code.match(/const PHRASES = \{ animo: (\d+), casi: (\d+) \}/);
  const list = JSON.parse(fs.readFileSync(path.join(AUDIO, 'nombres.json'), 'utf8'));
  const keys = ['intro', 'gana-bingo', 'gana-linea', 'gana-empate', ...range('ball', 75), ...range('animo', +phrases[1]), ...range('casi', +phrases[2]),
    ...[...list.nombres, ...list.parientes].map((n) => `gano-${n}`),
    ...eval(code.match(/const DICHOS = new Set\((\[.*?\])\)/)[1]).map((n) => `dicho-${n}`)];
  for (const id of ids) {
    for (const k of keys) {
      const file = path.join(AUDIO, id, `${k}.mp3`);
      assert.ok(fs.existsSync(file), `falta ${id}/${k}.mp3`);
      const secs = fs.statSync(file).size / (k.startsWith('gano') ? 4000 : 6000); // 32 y 48 kbps
      assert.ok(secs > 0.4 && secs < (/^(casi|gana)/.test(k) ? 4 : 3), `${id}/${k}.mp3 dura ${secs.toFixed(1)} s`);
    }
  }
});

test('abre con la frase nueva y no con la de antes', async () => {
  assert.doesNotMatch(code, /[Ss]uerte para todos|[Pp]rimera balota!/);
  const { spoken } = await singer();
  await h.until('dice la frase de inicio', () => spoken()[0] === 'intro');
});

test('tras el número puede venir su chiste, pero no en dos balotas seguidas', async () => {
  const { next, spoken, log } = await singer({ random: 0 });
  await next(22);
  await h.until('dice el chiste', () => log.includes('fin dicho-22'));
  await next(7);
  await h.until('termina el número', () => log.includes('fin ball-7'));
  await next(33);
  await h.until('otro chiste', () => log.includes('fin dicho-33'));
  assert.deepEqual(spoken().filter((x) => x !== 'intro'), ['ball-22', 'dicho-22', 'ball-7', 'ball-33', 'dicho-33']);
  assert.ok(log.indexOf('fin ball-22') < log.indexOf('dicho-22'), 'espera a que termine el número');
});

test('en automático, una frase que no cabe antes de la próxima balota no se dice', async () => {
  h.AUTO_SPEEDS.normal = [2400, 2400];
  const { page, log, spoken } = await singer({ random: 0, seconds: (k) => (k.startsWith('ball') ? 0.05 : 5) });
  page.click('#btnAuto');
  await h.until('salen tres balotas', () => spoken().filter((x) => x.startsWith('ball')).length === 3, 12000);
  page.click('#btnAuto');
  assert.deepEqual(spoken().filter((x) => !/^(ball|intro)/.test(x)), []);
  assert.equal(log.some((x) => x.startsWith('corte ball')), false, 'ningún número se corta');
});

test('"a alguien le falta uno" se dice, y el premio espera a que termine el número', async () => {
  const { ana, card, next, log, spoken } = await singer({ seconds: (k) => (k.startsWith('ball') ? 1.2 : 0.05) });
  const corners = h.numsOf(card, [0, 4, 20, 24]);
  for (const n of corners.slice(0, 3)) await next(n);
  await h.until('termina el tercero', () => log.includes(`fin ball-${corners[2]}`));
  for (const i of [0, 4, 20]) await h.mark(ana, i);
  await h.until('avisa', () => spoken().some((x) => x.startsWith('casi-')));
  await next(corners[3]);
  await h.mark(ana, 24);
  await h.until('canta el premio', () => log.includes('fin gano-ana'));
  assert.ok(log.indexOf(`fin ball-${corners[3]}`) < log.indexOf('gana-bingo'), 'no corta el número');
  assert.deepEqual(spoken().slice(-2), ['gana-bingo', 'gano-ana'], '"¡Bingo, bingo! ¡Felicidades!" y "¡Ganó Ana!"');
});

test('con las frases apagadas solo canta números y premios', async () => {
  const { page, ana, card, next, log, spoken } = await singer({ random: 0, store: { bingoFrases: '0' } });
  assert.equal(page.$('#btnPhrases').getAttribute('aria-checked'), 'false');
  const corners = h.numsOf(card, [0, 4, 20, 24]);
  for (const n of corners) await next(n);
  for (const i of [0, 4, 20, 24]) await h.mark(ana, i);
  await h.until('canta el premio', () => log.includes('gano-ana'));
  assert.deepEqual(spoken(), [...corners.map((n) => `ball-${n}`), 'gana-bingo', 'gano-ana']);
});

test('dice el nombre de quien gana, esté como esté escrito', async () => {
  const { page } = await singer({ guest: 'Tío Fredy' });
  const { winnerClip, comoSuena } = page.window;
  await h.until('llega la lista de nombres', () => winnerClip('Fredy'));
  const list = JSON.parse(fs.readFileSync(path.join(AUDIO, 'nombres.json'), 'utf8'));
  const script = fs.readFileSync(path.join(__dirname, '../scripts/voces.py'), 'utf8');
  const names = script.match(/NOMBRES = """([\s\S]*?)"""/)[1].trim().split(/\s+/);
  assert.deepEqual([...new Set(names.map(comoSuena))].filter((k) => !list.nombres.includes(k)), [], 'la página y el libreto escriben igual las claves');
  for (const n of ['Freddy', 'FREDI', 'Tío Fredy', 'Freddy Gómez']) assert.equal(winnerClip(n), 'gano-fredi', n);
  assert.equal(winnerClip('Juan Carlos P'), 'gano-juankarlos');
  assert.equal(winnerClip('Abuela'), 'gano-abuela');
  assert.equal(winnerClip('Xyzw 😎'), null);
});

test('línea primero y bingo después; un nombre sin grabar lo dice el dispositivo', async () => {
  const { ana, card, next, log, spoken } = await singer({ guest: 'Pitufina', mode: 'linea-completa' });
  const nums = h.numsOf(card, [...Array(25).keys()]).filter((n, i) => i !== 12);
  await next(nums[0]);
  const room = [...h.rooms.values()].at(-1);
  room.calledNumbers.push(...nums.slice(1)); // las demás ya salieron
  for (let i = 0; i < 5; i++) await h.mark(ana, i);
  await h.until('canta la línea', () => log.includes('¡Ganó Pitufina!'));
  assert.deepEqual(spoken().slice(-2), ['gana-linea', '¡Ganó Pitufina!']);
  for (let i = 5; i < 25; i++) if (i !== 12) await h.mark(ana, i);
  await h.until('canta el bingo', () => log.includes('gana-bingo'));
});

test('en empate los nombra a los dos', async () => {
  const { page, room, ana, card, next, log, spoken } = await singer({ mode: 'esquinas' });
  const host = [...room.players.values()].find((p) => p.name === 'Lucía');
  host.cards = [card];
  await h.until('están los nombres', () => page.window.winnerClip('Ana'));
  for (const n of h.numsOf(card, [0, 4, 20, 24])) await next(n);
  host.marked = [new Set([0, 4, 20])];
  for (const i of [0, 4, 20, 24]) await h.mark(ana, i);
  page.window.eval('socket').emit('markCell', { cardIndex: 0, cellIndex: 24, marked: true });
  await h.until('los nombra', () => log.includes('fin gano-lusia'));
  assert.deepEqual(spoken().slice(-3), ['gana-empate', 'gano-ana', 'gano-lusia']);
});
