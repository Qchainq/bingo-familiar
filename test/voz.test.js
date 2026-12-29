// La voz del cantor: que estén todas las grabaciones y que suenen en su momento.
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./helpers.js');

const AUDIO = path.join(__dirname, '../public/audio');
const code = fs.readFileSync(path.join(__dirname, '../public/comun/voz.js'), 'utf8');
let opened = [];
before(h.start);
after(h.stop);
afterEach(() => {
  const errors = opened.flatMap((p) => p.errors);
  opened = [];
  assert.deepEqual(errors, [], 'la página no debe lanzar errores');
});

// Cantor en la página, con la partida empezada.
async function singer({ guest = 'Ana', mode = 'esquinas', seconds = () => 0.05, store, play = true, auto = false, setup } = {}) {
  const log = [];
  const page = await h.openPage('/', { name: 'Lucía', sound: { log, seconds }, store, setup });
  opened.push(page);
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
  if (!auto) await h.pausePage(page); // a mano, para decidir qué balotas salen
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
  const list = JSON.parse(fs.readFileSync(path.join(AUDIO, 'nombres.json'), 'utf8'));
  const keys = ['intro', 'gana-bingo', 'gana-linea', 'gana-empate', ...range('ball', 75), ...range('casi', 2),
    ...[...list.nombres, ...list.parientes].map((n) => `gano-${n}`)];
  assert.equal(ids[0], 'jorge', 'de entrada canta la voz masculina latina');
  for (const id of ids) {
    assert.deepEqual(fs.readdirSync(path.join(AUDIO, id)).filter((f) => !keys.includes(f.replace('.mp3', ''))), [], 'sin grabaciones que ya no se usan');
    for (const k of keys) {
      const file = path.join(AUDIO, id, `${k}.mp3`);
      assert.ok(fs.existsSync(file), `falta ${id}/${k}.mp3`);
      const secs = fs.statSync(file).size / (k.startsWith('gano') ? 4000 : 6000); // 32 y 48 kbps
      assert.ok(secs > 0.4 && secs < (k.startsWith('gana') ? 4 : 2.6), `${id}/${k}.mp3 dura ${secs.toFixed(1)} s`);
    }
  }
});

test('abre con la frase nueva y no con la de antes', async () => {
  assert.doesNotMatch(code, /[Ss]uerte para todos|[Pp]rimera balota!/);
  const { spoken } = await singer();
  await h.until('dice la frase de inicio', () => spoken()[0] === 'intro');
});

test('en automático la frase de inicio se oye entera y luego sale la primera balota', async () => {
  h.TIMING.firstBall = 1500; // menos que la frase, pero con tiempo para que la página arranque
  const { log, spoken } = await singer({ auto: true, seconds: (k) => (k === 'intro' ? 1.7 : 0.05) });
  await h.until('canta sola la primera', () => spoken().some((x) => x.startsWith('ball')));
  assert.equal(log[0], 'intro');
  assert.equal(log[1], 'fin intro', 'el número no la corta');
  h.TIMING.firstBall = 60000;
});

test('cada balota dice solo su letra y su número', async () => {
  const script = fs.readFileSync(path.join(__dirname, '../scripts/voces.py'), 'utf8');
  assert.match(script, /LETRAS = \['B', 'I', 'Ene', 'Ge', 'O'\]/, 'escrita "Be", la voz dice "bi"');
  assert.match(script, /f'\{LETRAS\[\(n - 1\) \/\/ 15\]\}, \{en_palabras\(n\)\}\.'/, 'sin "con la"');
  const { next, spoken, log } = await singer();
  for (const n of [22, 13, 30, 7, 75]) {
    await next(n);
    await h.until('termina el número', () => log.includes(`fin ball-${n}`));
  }
  await new Promise((ok) => setTimeout(ok, 300));
  assert.deepEqual(spoken().filter((x) => x !== 'intro'), ['ball-22', 'ball-13', 'ball-30', 'ball-7', 'ball-75']);
});

test('quien tenía guardada una voz que ya no está oye la de entrada', async () => {
  const { room } = await singer({ store: { bingoCantor: 'ximena' } });
  assert.equal(room.voice, 'jorge');
});

test('en automático, el aviso de que alguien va a ganar no pisa ningún número y al final se dice', async () => {
  h.AUTO_SPEEDS.normal = [2400, 2400];
  let long = true; // al principio el aviso no cabe entre dos balotas
  const { page, room, ana, card, next, log, spoken } = await singer({ seconds: (k) => (k.startsWith('casi') && long ? 5 : 0.05) });
  const corners = h.numsOf(card, [0, 4, 20, 24]);
  room.remainingBalls = [corners[3], ...room.remainingBalls.filter((x) => x !== corners[3])]; // la que falta, de última
  for (const n of corners.slice(0, 3)) await next(n);
  page.click('#btnAuto');
  await h.until('sale otra', () => spoken().filter((x) => x.startsWith('ball')).length >= 4, 9000);
  for (const i of [0, 4, 20]) await h.mark(ana, i);
  const balls = () => spoken().filter((x) => x.startsWith('ball')).length;
  const seen = balls();
  await h.until('salen dos más', () => balls() >= seen + 2, 9000);
  assert.equal(spoken().some((x) => x.startsWith('casi')), false, 'no cabía');
  long = false;
  await h.until('ahora sí avisa', () => spoken().some((x) => x.startsWith('casi')), 9000);
  page.click('#btnAuto');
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

test('dice el nombre de quien gana, esté como esté escrito', async () => {
  const { page } = await singer({ guest: 'Tío Fredy' });
  const { winnerClip, comoSuena } = page.inside.voz;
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
  await h.until('están los nombres', () => page.inside.voz.winnerClip('Ana'));
  for (const n of h.numsOf(card, [0, 4, 20, 24])) await next(n);
  host.marked = [new Set([0, 4, 20])];
  for (const i of [0, 4, 20, 24]) await h.mark(ana, i);
  page.inside.socket.emit('markCell', { cardIndex: 0, cellIndex: 24, marked: true });
  await h.until('los nombra', () => log.includes('fin gano-lusia'));
  assert.deepEqual(spoken().slice(-3), ['gana-empate', 'gano-ana', 'gano-lusia']);
});

// Jugador en la página, con el sonido anotado, en una sala que dirige otra persona.
async function listener({ store, name = 'Mateo' } = {}) {
  const log = [];
  const host = await h.createRoom('Lucía', { cards: 1 });
  await host.send('setGameMode', { mode: 'esquinas' });
  const page = await h.joinWithPage(host.roomId, name, { sound: { log, seconds: () => 0.05 }, store });
  opened.push(page);
  const room = h.rooms.get(host.roomId);
  await h.startManual(host);
  await h.until('empieza', () => page.view() === 'game');
  return { page, host, room, log, card: [...room.players.values()].find((p) => p.name === name).cards[0] };
}

test('al jugador no le canta nadie hasta que prende la voz, y se recuerda', async () => {
  const { page, host, room, log } = await listener();
  await h.draw(host, room, [30]);
  await h.until('ve la balota', () => page.text('#calledCount') === '1');
  assert.deepEqual(log, [], 'de entrada solo canta el dispositivo del cantor');
  page.click('#btnSound');
  assert.equal(page.visible('#soundModal'), true);
  assert.equal(page.$('#soundModal .active').dataset.sound, 'efectos');
  page.click('#soundModal [data-sound="voz"]');
  await h.until('se oye la que está en juego', () => log.includes('ball-30'));
  assert.equal(page.$('#btnSound').getAttribute('aria-label'), 'Sonido: Voz');
  await h.draw(host, room, [7]);
  await h.until('canta la siguiente', () => log.includes('ball-7'));
  assert.deepEqual(JSON.parse(page.window.localStorage.getItem('bingoSonido')), { host: 'voz', tv: 'efectos', player: 'voz' });
});

test('con la voz prendida, el jugador oye la frase de inicio, el aviso y el nombre de quien gana', async () => {
  const { page, host, room, log, card } = await listener({ store: { bingoSonido: '{"player":"voz"}' } });
  await h.until('abre', () => log.includes('intro'));
  const corners = [0, 4, 20, 24];
  await h.draw(host, room, h.numsOf(card, corners));
  await h.until('se habilitan', () => page.$$('.cell.called').length === 4);
  for (const i of corners.slice(0, 3)) page.click(`.cell[data-cell="${i}"]`);
  page.click('.cell[data-cell="24"]');
  await h.until('lo nombra', () => log.includes('gano-mateo'));
});

test('si el celular traba el audio, la voz vuelve al apagarla y prenderla', async () => {
  const { page, host, room, log } = await listener({ store: { bingoSonido: '{"player":"voz"}' } });
  await h.draw(host, room, [7]);
  await h.until('canta', () => log.includes('ball-7'));
  const { audios } = page.window;
  audios.at(-1).stick();
  page.click('#soundModal [data-sound="silencio"]');
  page.click('#soundModal [data-sound="voz"]');
  await h.until('repite la balota', () => log.filter((x) => x === 'ball-7').length === 2);
  await h.draw(host, room, [22]);
  await h.until('canta la siguiente', () => log.includes('ball-22'));
  await h.until('cierra los que ya no usa', () => audios.filter((a) => a.state !== 'closed').length === 1);
});

test('si el celular traba el audio, la voz también vuelve sola', async () => {
  const { page, host, room, log } = await listener({ store: { bingoSonido: '{"player":"voz"}' } });
  await h.draw(host, room, [7]);
  await h.until('canta', () => log.includes('ball-7'));
  const { audios } = page.window;
  const healthy = audios.at(-1);
  await h.sleep(2200);
  assert.equal(audios.at(-1), healthy, 'si el audio está bien, no se toca');
  healthy.stick();
  page.inside.voz.ensureAudio(); page.inside.voz.ensureAudio();
  assert.equal(audios.at(-1), healthy, 'el reloj del audio avanza a saltos: un instante quieto no es un fallo');
  await h.sleep(2200); // se da cuenta solo, sin que nadie toque nada
  await h.draw(host, room, [22]);
  await h.until('canta la siguiente', () => log.includes('ball-22'));
  assert.notEqual(audios.at(-1), healthy);
});

test('en silencio no suena nada, tampoco los avisos', async () => {
  let notes = 0;
  const { page, next, log } = await singer({ setup: (w) => {
    const Real = w.AudioContext;
    w.AudioContext = class extends Real { createOscillator() { notes++; return super.createOscillator(); } };
  } });
  await next(22);
  assert.ok(notes > 0, 'con sonido, la balota trae su campanada');
  page.click('#soundModal [data-sound="silencio"]');
  const before = notes;
  const said = log.filter((x) => !/^(fin|corte)/.test(x)).length;
  page.click('#btnDraw');
  await h.until('sale otra', () => page.text('#calledCount') === '2');
  await h.sleep(300);
  assert.equal(notes, before);
  assert.equal(log.filter((x) => !/^(fin|corte)/.test(x)).length, said);
});

test('lo que no está grabado lo dice una voz masculina latina, como la que canta', async () => {
  const list = [['Mónica', 'es-ES'], ['Paulina', 'es-MX'], ['Eddy (español (México))', 'es-MX'], ['Jorge', 'es-ES'], ['Juan', 'es-MX'], ['Thomas', 'fr-FR']]
    .map(([name, lang]) => ({ name, lang }));
  const { page } = await singer();
  const w = page.window;
  const pick = (voices) => { w.speechSynthesis.getVoices = () => voices; const r = page.inside.voz.pickVoice(); return [r.voice && r.voice.name, r.sure]; };
  assert.deepEqual(pick(list), ['Juan', true]);
  assert.deepEqual(pick(list.slice(0, 4)), ['Jorge', true], 'antes una de España que una robótica');
  assert.deepEqual(pick(list.slice(0, 3)), ['Eddy (español (México))', true], 'nunca la femenina si hay otra');
  assert.deepEqual(pick([{ name: 'español Estados Unidos', lang: 'es_US' }]), ['español Estados Unidos', false]);
  assert.deepEqual(pick([]), [null, false]);
  page.click('#btnReset');
  page.click('#btnConfirmLobby');
  await h.until('vuelve a la sala', () => page.view() === 'lobby');
  page.click('[data-voice="dalia"]');
  await h.until('cambia la voz', () => page.inside.voz.voiceDir() === 'dalia');
  assert.deepEqual(pick(list), ['Paulina', true], 'si canta una mujer, el respaldo también');
});
