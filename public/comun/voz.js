// El sonido del juego y la voz que canta (funcionan sin internet). Los usan el celular
// (app.js) y la TV (tv.js), así que se dice lo mismo y en el mismo momento en los dos.
import { modeOf, MODE_GOALS } from './juego.js';

let state = { room: null, spinning: false, lastBallSeq: 0 }; // la partida de quien usa este archivo
let soundMode = () => 'silencio'; // qué suena aquí: 'voz', 'efectos' o 'silencio'
export function setupVoice(game, mode) { state = game; soundMode = mode; }
export const sings = () => soundMode() === 'voz';

export let audioCtx;
let audioClock = null; // la última hora que se le vio al audio, desde cuándo y cuándo se miró
export function ensureAudio() {
  if (audioStuck()) dropAudio();
  audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state !== 'running') audioCtx.resume().catch(() => { /* hará falta un toque */ });
  return audioCtx;
}

// Una llamada, un audio de WhatsApp o unos audífonos que se conectan pueden dejar el audio
// trabado: dice que está sonando, pero su reloj no avanza y ya no se oye nada más.
function audioStuck() {
  if (!audioCtx || audioCtx.state !== 'running') { audioClock = null; return false; }
  const time = audioCtx.currentTime;
  const now = performance.now();
  // Si hace rato que no se mira (celular dormido), no se puede saber: se empieza de nuevo.
  if (!audioClock || audioClock.time !== time || now - audioClock.seen > 2500) {
    audioClock = { time, since: now, seen: now };
    return false;
  }
  audioClock.seen = now;
  return now - audioClock.since > 500;
}
setInterval(audioStuck, 1000);

function dropAudio() {
  const old = audioCtx;
  audioCtx = null;
  audioClock = null;
  currentVoiceSource = null;
  if (old) setTimeout(() => { try { old.close().catch(() => {}); } catch (e) { /* ya estaba cerrado */ } }, 200);
}

// Voces neurales disponibles para narrar las balotas (carpetas en public/audio/<id>/).
// La primera es la que suena si nadie elige; `npm run voces` las graba (scripts/voces.py).
export const VOICES = [
  { id: 'jorge', name: 'Jorge', desc: 'Mexicano · masculina', flag: '🇲🇽' },
  { id: 'gonzalo', name: 'Gonzalo', desc: 'Colombiano · masculina', flag: '🇨🇴' },
  { id: 'tomas', name: 'Tomás', desc: 'Argentino · masculina', flag: '🇦🇷' },
  { id: 'salome', name: 'Salomé', desc: 'Colombiana · femenina', flag: '🇨🇴' },
  { id: 'dalia', name: 'Dalia', desc: 'Mexicana · femenina', flag: '🇲🇽' },
  { id: 'elena', name: 'Elena', desc: 'Argentina · femenina', flag: '🇦🇷' },
  { id: 'alvaro', name: 'Álvaro', desc: 'Español · masculina', flag: '🇪🇸' },
  { id: 'elvira', name: 'Elvira', desc: 'Española · femenina', flag: '🇪🇸' },
];
export function voiceMeta(id) { return VOICES.find((v) => v.id === id) || VOICES[0]; }
const voiceIsMale = () => /masculina/.test(voiceMeta(voiceDir()).desc);
export function voiceDir() {
  const v = state.room && state.room.voice;
  return VOICES.some((x) => x.id === v) ? v : VOICES[0].id;
}

// Notas seguidas: todos los sonidos del juego salen de aquí.
function tones(freqs, { type = 'sine', gain = 0.25, step = 0.12, length = 0.5 } = {}) {
  if (soundMode() === 'silencio') return;
  try {
    const ctx = ensureAudio();
    freqs.forEach((f, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      const t = ctx.currentTime + i * step;
      o.type = type;
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(gain, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + length);
      o.connect(g).connect(ctx.destination);
      o.start(t);
      o.stop(t + length + 0.05);
    });
  } catch (e) { /* sin audio disponible */ }
}
export const chime = () => tones([660, 880]); // sale una balota
export const fanfare = () => tones([523.25, 659.25, 783.99, 1046.5], { type: 'triangle', gain: 0.3, step: 0.14, length: 0.6 });
export const popSound = () => tones([520, 780], { gain: 0.16, step: 0.05, length: 0.12 }); // marqué un número
export const almostSound = () => tones([440, 554, 659], { type: 'triangle', gain: 0.18, step: 0.09, length: 0.25 }); // me falta 1

const LETTER_SPOKEN = { B: 'bé', I: 'i', N: 'ene', G: 'ge', O: 'o' };

// Números del 1 al 99 en palabras (para que la voz diga "ene, treinta" y no fechas).
const UNITS = ['', 'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve',
  'diez', 'once', 'doce', 'trece', 'catorce', 'quince', 'dieciséis', 'diecisiete', 'dieciocho', 'diecinueve', 'veinte'];
const TENS = ['', '', '', 'treinta', 'cuarenta', 'cincuenta', 'sesenta', 'setenta'];

function numToWords(n) {
  if (n <= 20) return UNITS[n];
  if (n < 30) return 'veinti' + UNITS[n - 20];
  const t = Math.floor(n / 10);
  const u = n % 10;
  return u === 0 ? TENS[t] : `${TENS[t]} y ${UNITS[u]}`;
}

// La voz del dispositivo es el respaldo: dice los nombres que no están grabados.
let cachedVoices = [];
try {
  cachedVoices = speechSynthesis.getVoices() || [];
  speechSynthesis.onvoiceschanged = () => {
    cachedVoices = speechSynthesis.getVoices() || [];
  };
} catch (e) { /* sin síntesis de voz */ }

// Nombres de las voces en español de iPhone, Mac, Windows y Android. Al final, las que
// suenan más artificiales.
const DEVICE_VOICES = {
  masculina: ['juan', 'carlos', 'diego', 'jorge', 'andres', 'raul', 'pablo', 'alvaro', 'gonzalo', 'tomas', 'enrique', 'miguel', 'eddy', 'reed', 'rocko', 'grandpa'],
  femenina: ['paulina', 'soledad', 'francisca', 'angelica', 'isabela', 'marisol', 'jimena', 'ximena', 'sabina', 'dalia', 'salome', 'elena', 'monica', 'laura', 'helena', 'elvira', 'lucia', 'shelley', 'flo', 'sandy'],
};

// La que más se parezca a la que canta: mismo género y, si se puede, latina. `sure` dice si
// se sabe el género; Android, por ejemplo, no lo informa.
export function pickVoice() {
  const none = { voice: null, sure: false };
  try {
    const voices = cachedVoices.length ? cachedVoices : (speechSynthesis.getVoices() || []);
    const spanish = voices.filter((v) => /^es/i.test(v.lang));
    const latin = (v) => !/^es([-_]ES)?$/i.test(v.lang);
    const pool = [...spanish.filter(latin), ...spanish.filter((v) => !latin(v))];
    const words = (v) => String(v.name).toLowerCase().normalize('NFD').replace(/[^a-z ]/g, '').split(' ');
    const names = DEVICE_VOICES[voiceIsMale() ? 'masculina' : 'femenina'];
    const natural = names.slice(0, names.indexOf(voiceIsMale() ? 'eddy' : 'shelley'));
    const voice = pool.find((v) => words(v).some((w) => natural.includes(w)))
      || pool.find((v) => words(v).some((w) => names.includes(w)));
    if (voice) return { voice, sure: true };
    return pool.length ? { voice: pool[0], sure: false } : none;
  } catch (e) {
    return none;
  }
}

function speak(text, onStart, onEnd) {
  try {
    const u = new SpeechSynthesisUtterance(text);
    const { voice, sure } = pickVoice();
    u.lang = (voice && voice.lang) || 'es-MX';
    if (voice) u.voice = voice;
    u.pitch = !voiceIsMale() ? 1.05 : sure ? 0.95 : 0.7; // si no se sabe cuál es, que al menos suene grave
    u.rate = 0.92; // un poco más pausado y claro
    if (onStart) u.onstart = onStart;
    if (onEnd) u.onend = onEnd;
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
    return true;
  } catch (e) { return false; } // sin síntesis de voz
}

function speakBall(letter, num, onStart) {
  // "ene, treinta" (números en palabras evita que el lector lea "31 de enero").
  speak(`${LETTER_SPOKEN[letter] || letter}, ${numToWords(num)}`, onStart);
}

// Voz neuronal pregrabada (mucho más humana).
// Se reproduce por Web Audio (el mismo AudioContext del pitido): en iPhone suena
// aunque no haya toques recientes, porque el AudioContext ya está desbloqueado.
// Si eso falla, se intenta con un <audio> reutilizable y, por último, la voz del sistema.
let voiceAudioEl = null;
let voiceUnlocked = false;
let currentVoiceAudio = null; // <audio> en uso
let currentVoiceSource = null; // { node, gain } en uso
let voiceTurn = 0; // lo último que se pidió decir: si algo tarda en cargar, ya no pisa a lo nuevo
const voiceFiles = new Map(); // src -> Promise<ArrayBuffer>

function getVoiceAudioEl() {
  if (!voiceAudioEl) {
    voiceAudioEl = new Audio();
    voiceAudioEl.preload = 'auto';
  }
  return voiceAudioEl;
}

// "Desbloquear" el <audio> con un toque (respaldo; en iOS lo exige).
function unlockVoiceAudio() {
  if (voiceUnlocked) return;
  try {
    const audio = getVoiceAudioEl();
    if (audio.src && !/silence/.test(audio.src)) return; // ya está diciendo algo
    audio.src = 'audio/silence.wav';
    audio.play().then(() => {
      voiceUnlocked = true;
      if (/silence/.test(audio.src)) audio.pause();
    }).catch(() => { /* al próximo toque */ });
  } catch (e) { /* nada */ }
}

// El navegador solo deja sonar tras un toque, y el iPhone vuelve a callar la página después
// de una llamada o de cambiar de app: se reactiva con cualquier toque y al volver.
export function wakeAudio() {
  try {
    ensureAudio();
    unlockVoiceAudio();
  } catch (e) { /* nada */ }
}

function stopCurrentVoice() {
  try { speechSynthesis.cancel(); } catch (e) { /* sin síntesis de voz */ }
  if (currentVoiceAudio && !currentVoiceAudio.ended && !currentVoiceAudio.paused) {
    try { currentVoiceAudio.pause(); } catch (e) { /* nada */ }
  }
  if (currentVoiceSource) {
    const { node, gain } = currentVoiceSource;
    currentVoiceSource = null;
    try { // se apaga en un instante, sin chasquido
      const t = audioCtx.currentTime;
      gain.gain.setValueAtTime(1, t);
      gain.gain.linearRampToValueAtTime(0, t + 0.06);
      node.stop(t + 0.07);
    } catch (e) { /* nada */ }
  }
}

// Dónde está cada grabación, con su versión: así queda guardada en el aparato y no se vuelve a bajar.
const clipSrc = (key) => `audio/${key}?v=${window.__BINGO_VOZ__ || 0}`;
const voiceSrc = (key) => clipSrc(`${voiceDir()}/${key}.mp3`);
export const fetchBall = (num) => fetchVoice(voiceSrc(`ball-${num}`));

function fetchVoice(src) {
  if (!voiceFiles.has(src)) {
    const file = fetch(src).then((res) => {
      if (!res.ok) throw new Error('audio ' + res.status);
      return res.arrayBuffer();
    });
    file.catch(() => voiceFiles.delete(src)); // que se pueda reintentar
    voiceFiles.set(src, file);
  }
  return voiceFiles.get(src);
}

async function loadVoiceBuffer(src) {
  const data = await fetchVoice(src);
  return ensureAudio().decodeAudioData(data.slice(0)); // decodificar vacía el original
}

// `fits(segundos)`: si devuelve false, no se dice (no cabe antes de la próxima balota).
async function playVoiceViaCtx(src, { onStart, onFail, onEnd, fits }) {
  const turn = ++voiceTurn;
  try {
    let ctx = ensureAudio();
    // Si no se deja reactivar, no se queda esperando: pasa al respaldo.
    if (ctx.state !== 'running') await Promise.race([ctx.resume(), new Promise((ok, no) => { setTimeout(no, 600); })]);
    const buf = await loadVoiceBuffer(src);
    if (turn !== voiceTurn || (fits && !fits(buf.duration))) return;
    stopCurrentVoice();
    ctx = ensureAudio(); // pudo cambiar mientras cargaba
    const node = ctx.createBufferSource();
    const gain = ctx.createGain();
    node.buffer = buf;
    node.connect(gain).connect(ctx.destination);
    const mine = { node, gain };
    node.onended = () => {
      if (currentVoiceSource !== mine) return; // la interrumpió otra
      currentVoiceSource = null;
      if (onEnd) onEnd();
    };
    currentVoiceSource = mine;
    node.start();
    if (onStart) onStart();
  } catch (e) {
    if (onFail && turn === voiceTurn) onFail();
  }
}

// Respaldo con el elemento <audio> reutilizable.
function playVoiceViaElement(src, { onStart, onFail, onEnd }) {
  try {
    stopCurrentVoice();
    const audio = getVoiceAudioEl();
    currentVoiceAudio = audio;
    audio.onplaying = onStart || null;
    audio.onerror = onFail || null;
    audio.onended = onEnd || null;
    audio.src = src;
    audio.play().catch(() => { if (onFail) onFail(); });
  } catch (e) {
    if (onFail) onFail();
  }
}

function playVoiceFile(key, opts = {}) {
  // 1) Web Audio (fiable en iPhone sin toques recientes) → 2) <audio> → 3) voz del sistema
  const src = voiceSrc(key);
  playVoiceViaCtx(src, { ...opts, onFail: () => playVoiceViaElement(src, opts) });
}

// --- Qué se dice y cuándo ---
// Cada balota es solo su letra y su número ("Ene, treinta"). Lo único que se dice
// entre balotas es que alguien está por ganar (casi-1, casi-2: scripts/voces.py).
export const singing = {
  number: false, // ¿se está diciendo el número?
  next: null, // lo que espera a que termine el número (un premio)
  almost: false, // a alguien le falta 1 y aún no se ha dicho
  almostClip: 1, // cuál de los dos avisos toca
  until: 0, // cuándo suena la próxima balota (0 = se sacan a mano)
};

function sayAlmost() {
  singing.almost = false;
  singing.almostClip = 3 - singing.almostClip;
  playVoiceFile(`casi-${singing.almostClip}`, {
    fits: (secs) => {
      const ok = !singing.until || Date.now() + secs * 1000 + 200 < singing.until;
      if (!ok) singing.almost = true; // no cabe antes de la próxima balota: se dice tras ella
      return ok;
    },
  });
}

// Terminó de decirse el número: sigue el premio o el aviso, si hay.
function afterNumber() {
  singing.number = false;
  if (singing.next) {
    const say = singing.next;
    singing.next = null;
    say();
  } else if (singing.almost) sayAlmost();
}

export function announceBall(ball, onStart) {
  let startCalled = false;
  const start = () => { if (!startCalled) { startCalled = true; if (onStart) onStart(); } };
  let fellBack = false;
  const fallback = () => {
    if (fellBack) return;
    fellBack = true;
    afterNumber();
    speakBall(ball.letter, ball.num, start);
  };
  singing.number = true;
  singing.next = null;
  playVoiceFile(`ball-${ball.num}`, { onStart: start, onFail: fallback, onEnd: afterNumber });
  setTimeout(start, 1600);
}

// A alguien le falta un número: se dice ya si nadie está hablando; si no, tras la próxima balota.
export function announceAlmost() {
  singing.almost = true;
  if (!singing.number && !singing.until && !state.spinning && !currentVoiceSource) afterNumber();
}

// --- "¡Bingo, bingo! ¡Felicidades! ¡Ganó Freddy!" ---
// Hay cientos de nombres grabados con cada voz (lista en scripts/voces.py).
const recorded = { names: new Set(), kin: new Set() };

// Fredy, Freddy y Fredi son la misma grabación. Igual que como_suena() en scripts/voces.py.
export function comoSuena(name) {
  let t = name.toLowerCase().normalize('NFD').replace(/[^a-z]/g, '');
  for (const [from, to] of [['chr', 'kr'], ['ph', 'f'], ['ch', '1'], ['qu', 'k'], ['h', ''], ['ce', 'se'], ['ci', 'si'],
    ['cy', 'si'], ['c', 'k'], ['z', 's'], ['v', 'b'], ['y', 'i']]) t = t.split(from).join(to);
  return t.replace(/(.)\1+/g, '$1');
}

// "Juan Carlos P." → juankarlos · "Tío Hernán" → ernan · "Abuela" → abuela · desconocido → null
function nameClip(name) {
  const words = name.split(/\s+/).map(comoSuena).filter(Boolean);
  return [words.join(''), words.slice(0, 2).join(''), ...words].find((k) => recorded.names.has(k))
    || words.find((k) => recorded.kin.has(k)) || null;
}

// Si dos jugadores sonarían igual (dos "Juan"), mejor que el dispositivo diga el nombre completo.
export function winnerClip(name) {
  const clip = nameClip(name);
  const same = state.room.players.filter((p) => nameClip(p.name) === clip).length;
  return clip && same < 2 ? `gano-${clip}` : null;
}

// Una cosa tras otra; si algo no está grabado, lo dice la voz del dispositivo.
function sayInOrder([step, ...rest]) {
  if (!step) return;
  const next = () => sayInOrder(rest);
  const device = () => {
    stopCurrentVoice();
    const turn = ++voiceTurn;
    let done = false;
    const ended = () => {
      if (done || turn !== voiceTurn) return;
      done = true;
      next();
    };
    // Hay TV sin voz propia, y otras que nunca avisan que terminaron: que igual se diga lo que sigue.
    if (speak(step.text, null, ended)) setTimeout(ended, 2000 + step.text.length * 90);
    else ended();
  };
  if (step.clip) playVoiceFile(step.clip, { onFail: device, onEnd: next });
  else device();
}

// El premio se canta apenas termina el número, sin cortarlo.
export function announceWin(goal, winners) {
  singing.almost = false;
  const goals = MODE_GOALS[modeOf(state.room).id];
  const opening = winners.length > 1 ? { clip: 'gana-empate', text: '¡Hubo empate! ¡Felicidades!' }
    : goal === goals[goals.length - 1] ? { clip: 'gana-bingo', text: '¡Bingo, bingo! ¡Felicidades!' }
      : { clip: 'gana-linea', text: '¡Línea, línea! ¡Felicidades!' };
  const say = () => sayInOrder([opening, ...winners.map((n) => ({ clip: winnerClip(n), text: `¡Ganó ${n}!` }))]);
  if (!singing.number) return void setTimeout(say, 500); // que se oiga primero la fanfarria
  singing.next = say;
  setTimeout(() => { if (singing.next === say) afterNumber(); }, 3000); // por si el audio nunca avisa que terminó
}

// Al empezar: la frase de apertura, y se van bajando las grabaciones para que nada se demore.
export function announceStart() {
  Object.assign(singing, { number: false, next: null, almost: false, until: 0 });
  const early = () => !state.lastBallSeq; // si ya salió la primera balota, no se le atraviesa
  setTimeout(() => { if (early()) playVoiceFile('intro', { fits: early }); }, 400);
  prefetchVoice();
}

export async function prefetchVoice() {
  const dir = voiceDir();
  try {
    const list = await (await fetch(clipSrc('nombres.json'))).json();
    recorded.names = new Set(list.nombres);
    recorded.kin = new Set(list.parientes);
  } catch (e) { /* sin la lista, los nombres los dice el dispositivo */ }
  if (!state.room) return; // salió mientras tanto
  const winners = state.room.players.map((p) => winnerClip(p.name)).filter(Boolean);
  const balls = Array.from({ length: 75 }, (_, i) => `ball-${i + 1}`);
  const files = ['intro', 'casi-1', 'casi-2', 'gana-bingo', 'gana-linea', 'gana-empate', ...winners, ...balls];
  // De a tres: con mala señal lo que más demora no es bajar cada una, sino pedirla.
  const next = async () => {
    while (files.length && state.room && voiceDir() === dir && sings()) await fetchVoice(voiceSrc(files.shift()));
  };
  await Promise.all([next(), next(), next()]).catch(() => { /* se intenta otra vez al empezar */ });
}

// Donde se va a cantar, las grabaciones se bajan desde la sala de espera: al empezar ya están todas.
// Se llama con cada novedad de la sala. Espera un momento, por si están escogiendo la voz.
const WARM_MS = 2500;
let warm = '';
let warmTimer = null;
export function warmVoice() {
  const dir = sings() ? voiceDir() : '';
  if (dir === warm) return;
  warm = dir;
  clearTimeout(warmTimer);
  if (dir) {
    warmTimer = setTimeout(() => {
      if (state.room) prefetchVoice();
      else warm = ''; // salió antes: en la próxima sala se intenta otra vez
    }, WARM_MS);
  }
}

// Escuchar la voz elegida (al seleccionarla en la sala o con "Probar"): una balota cualquiera.
export function previewVoice(onFail) {
  singing.until = 0;
  playVoiceFile(`ball-${1 + Math.floor(Math.random() * 75)}`, { onFail });
}

// Callarse ya: lo que estuviera sonando o cargando no se dice.
export function hush() {
  voiceTurn++;
  stopCurrentVoice();
  Object.assign(singing, { number: false, next: null, almost: false });
}

// Cambiaron el sonido con un toque, quizá porque algo dejó de oírse: el audio empieza de cero.
// Tiene que ser en el toque mismo, porque sin él el iPhone no lo deja arrancar.
export function restartAudio() {
  dropAudio();
  if (soundMode() !== 'silencio') wakeAudio();
}
