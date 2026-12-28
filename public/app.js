const $ = (id) => document.getElementById(id);

// Por internet conviene conectar directo por WebSocket (menos latencia).
// Si WebSocket falla, Socket.IO intenta automáticamente con polling.
const socket = io({ transports: ['websocket', 'polling'], tryAllTransports: true });

const state = {
  roomId: null,
  playerKey: null,
  isHost: false,
  directOnly: false, // el creador puede elegir "solo dirigir" (sin cartones)
  spectator: false, // está mirando la partida sin jugar (entró cuando ya había empezado)
  name: '',
  room: null, // último estado de la sala
  cards: [], // mis cartones
  marked: [], // array de Set (índices marcados por cartón)
  cardFocus: 0, // en el celular, con 3 o 4 cartones: cuál se ve en grande
  cardsView: 'one', // 'one' = uno grande y los demás en miniatura; 'all' = todos a la vez
  lastBallSeq: 0,
  winHighlight: null, // { cardIndex, cells: Set } para resaltar el cartón ganador
  spinning: false, // mientras la balota "gira" antes de revelarse
  drawPending: false, // bloquea un segundo "sacar balota" mientras viaja la petición
  cardsCalled: new Set(), // números visibles como "cantados" en el cartón
  revealedSeq: 0, // hasta qué balota ya se reveló y anunció
  markedFlash: new Map(), // celdas recién marcadas (para animarlas)
  announcedStart: false, // para mostrar "¡A jugar!" una sola vez al empezar
  nearGoal: null, // premio al que ya me falta un solo número (para avisarlo una vez)
};

try { if (localStorage.getItem('bingoCardsView') === 'all') state.cardsView = 'all'; } catch (e) { /* nada */ }

let createRole = true; // rol elegido al crear la sala (true = dirigir y jugar)

// Para avisar de conexiones / cambios de cantor comparando con el estado anterior.
let lastRoster = null;
let lastHostPid = null;

// Modos de juego. `on` son las casillas que ganan (0-24), para dibujar el patrón;
// `mid`, las que cuentan para un segundo premio.
const ALL_CELLS = Array.from({ length: 25 }, (_, i) => i);
const MODES = [
  { id: 'linea-completa', name: 'Línea + Cartón lleno', wide: true, desc: 'Dos premios: primero la línea y luego el cartón lleno.', on: [10, 11, 12, 13, 14], mid: ALL_CELLS },
  { id: 'linea', name: 'Línea', desc: 'Gana quien complete una fila, columna o diagonal.', on: [10, 11, 12, 13, 14] },
  { id: 'doble-linea', name: 'Doble línea', desc: 'Gana quien complete dos líneas.', on: [5, 6, 7, 8, 9, 15, 16, 17, 18, 19] },
  { id: 'carton-lleno', name: 'Cartón lleno', desc: 'Gana quien llene todo el cartón.', on: ALL_CELLS },
  { id: 'esquinas', name: 'Cuatro esquinas', desc: 'Gana quien marque las 4 esquinas.', on: [0, 4, 20, 24] },
  { id: 'marco', name: 'Marco', desc: 'Gana quien complete el borde del cartón.', on: [0, 1, 2, 3, 4, 5, 9, 10, 14, 15, 19, 20, 21, 22, 23, 24] },
  { id: 'x', name: 'La X', desc: 'Gana quien complete las dos diagonales.', on: [0, 4, 6, 8, 12, 16, 18, 20, 24] },
];
function modeOf(room) { return MODES.find((m) => m.id === room.gameMode) || MODES[0]; }

// Cartón en miniatura con las casillas que ganan en ese modo.
function patternSvg(mode) {
  const cells = ALL_CELLS.map((i) => {
    const cls = mode.on.includes(i) ? ' class="on"' : (mode.mid ? ' class="mid"' : '');
    return `<rect${cls} x="${(i % 5) * 7}" y="${Math.floor(i / 5) * 7}" width="6" height="6" rx="1.6"/>`;
  }).join('');
  return `<svg class="pattern" viewBox="0 0 34 34" aria-hidden="true">${cells}</svg>`;
}

function icon(name) { return `<svg class="ico" aria-hidden="true"><use href="#i-${name}"/></svg>`; }

// Balota en HTML (historial y últimas balotas).
function ballHtml(num) {
  const l = letterFor(num);
  return `<span class="ball ball-${l}" title="${l} ${num}"><b>${num}</b></span>`;
}

// Voces neurales disponibles para narrar las balotas (carpetas en public/audio/<id>/).
// La primera es la que suena si nadie elige; `npm run voces` las graba (scripts/voces.py).
const VOICES = [
  { id: 'jorge', name: 'Jorge', desc: 'Mexicano · masculina', flag: '🇲🇽' },
  { id: 'gonzalo', name: 'Gonzalo', desc: 'Colombiano · masculina', flag: '🇨🇴' },
  { id: 'tomas', name: 'Tomás', desc: 'Argentino · masculina', flag: '🇦🇷' },
  { id: 'salome', name: 'Salomé', desc: 'Colombiana · femenina', flag: '🇨🇴' },
  { id: 'dalia', name: 'Dalia', desc: 'Mexicana · femenina', flag: '🇲🇽' },
  { id: 'elena', name: 'Elena', desc: 'Argentina · femenina', flag: '🇦🇷' },
  { id: 'alvaro', name: 'Álvaro', desc: 'Español · masculina', flag: '🇪🇸' },
  { id: 'elvira', name: 'Elvira', desc: 'Española · femenina', flag: '🇪🇸' },
];
function voiceMeta(id) { return VOICES.find((v) => v.id === id) || VOICES[0]; }
const voiceIsMale = () => /masculina/.test(voiceMeta(voiceDir()).desc);
function voiceDir() {
  const v = state.room && state.room.voice;
  return VOICES.some((x) => x.id === v) ? v : VOICES[0].id;
}

const GOAL_LABEL = {
  linea: 'Línea',
  'doble-linea': 'Doble línea',
  'carton-lleno': 'Cartón lleno',
  esquinas: '4 esquinas',
  marco: 'Marco',
  x: 'La X',
};

// Objetivos de cada modo (mismo orden que el servidor)
const MODE_GOALS_CLIENT = {
  linea: ['linea'],
  'doble-linea': ['doble-linea'],
  'carton-lleno': ['carton-lleno'],
  'linea-completa': ['linea', 'carton-lleno'],
  esquinas: ['esquinas'],
  marco: ['marco'],
  x: ['x'],
};

// Conjuntos de casillas que cumplen cada objetivo (igual que en el servidor).
const LINES = [
  ...[0, 1, 2, 3, 4].map((r) => [0, 1, 2, 3, 4].map((c) => r * 5 + c)),
  ...[0, 1, 2, 3, 4].map((c) => [0, 1, 2, 3, 4].map((r) => r * 5 + c)),
  [0, 6, 12, 18, 24],
  [4, 8, 12, 16, 20],
];
const cellsOf = (id) => MODES.find((m) => m.id === id).on;
const GOAL_SETS = {
  linea: LINES,
  'doble-linea': LINES.flatMap((a, i) => LINES.slice(i + 1).map((b) => [...new Set([...a, ...b])])),
  'carton-lleno': [ALL_CELLS],
  esquinas: [cellsOf('esquinas')],
  marco: [cellsOf('marco')],
  x: [cellsOf('x')],
};

// Título, texto con un ganador, texto con empate y texto para quien ganó
const GOAL_WIN = {
  linea: ['¡LÍNEA!', 'completó una línea', 'completaron una línea', 'Completaste una línea'],
  'doble-linea': ['¡DOBLE LÍNEA!', 'completó dos líneas', 'completaron dos líneas', 'Completaste dos líneas'],
  'carton-lleno': ['¡BINGO!', 'llenó el cartón', 'llenaron el cartón', 'Llenaste el cartón'],
  esquinas: ['¡4 ESQUINAS!', 'completó las cuatro esquinas', 'completaron las cuatro esquinas', 'Completaste las cuatro esquinas'],
  marco: ['¡MARCO!', 'completó el marco del cartón', 'completaron el marco del cartón', 'Completaste el marco del cartón'],
  x: ['¡LA X!', 'completó las dos diagonales', 'completaron las dos diagonales', 'Completaste las dos diagonales'],
};

// ---------------------------------------------------------------------------
// Sesión local: permite volver a la sala tras bloqueo del teléfono o recarga
// ---------------------------------------------------------------------------
const SESSION_KEY = 'bingoSession_v1';

function saveSession() {
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      roomId: state.roomId,
      key: state.playerKey,
      name: state.name,
      directOnly: state.directOnly,
    }));
  } catch (e) { /* almacenamiento no disponible */ }
}

function readSession() {
  try {
    const sess = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
    return sess && sess.roomId && sess.key ? sess : null;
  } catch (e) { return null; }
}

function clearSession() {
  try { localStorage.removeItem(SESSION_KEY); } catch (e) { /* nada */ }
}

// Código del enlace o QR (?room=XXXX) con el que se abrió la página, mientras no se use.
// Manda sobre la sesión guardada: quien escanea un QR quiere entrar a ESA sala.
let invitedRoom = (new URLSearchParams(location.search).get('room') || '').trim().toUpperCase();

// Ya se está en una sala: la invitación está usada. Se quita también de la dirección
// para que al recargar se vuelva a la sala actual y no a la del enlace.
function clearInvite() {
  $('btnResume').classList.add('hidden');
  if (!invitedRoom) return;
  invitedRoom = '';
  try { history.replaceState(null, '', location.pathname); } catch (e) { /* nada */ }
}

function resetLocal() {
  state.roomId = null;
  state.playerKey = null;
  state.isHost = false;
  state.directOnly = false;
  state.spectator = false;
  state.room = null;
  state.cards = [];
  state.marked = [];
  state.winHighlight = null;
  state.spinning = false;
  state.drawPending = false;
  state.cardsCalled = new Set();
  state.revealedSeq = 0;
  state.lastBallSeq = 0;
  state.markedFlash = new Map();
  state.announcedStart = false;
  if (spinTimer) { clearInterval(spinTimer); spinTimer = null; }
  pendingMarks.clear();
  lastRoster = null;
  lastHostPid = null;
  resetChat();
}

// ---------------------------------------------------------------------------
// Navegación entre pantallas
// ---------------------------------------------------------------------------
// Mantener la pantalla encendida durante la partida, en todos los celulares: si se
// bloquea, al cantor se le corta la voz y al jugador se le cae la conexión.
const inGame = () => $('view-game').classList.contains('active');
let wakeLock = null;
let wakeLockPending = false;
async function requestWakeLock() {
  if (document.visibilityState !== 'visible') return;
  if (!navigator.wakeLock) return playAwakeVideo();
  if (wakeLock || wakeLockPending) return;
  wakeLockPending = true;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
  } catch (e) { playAwakeVideo(); /* lo negó, p. ej. por ahorro de batería */ }
  wakeLockPending = false;
}
function releaseWakeLock() {
  try { if (wakeLock) wakeLock.release(); } catch (e) { /* nada */ }
  wakeLock = null;
  if (awakeVideo) awakeVideo.pause();
}

// Por la Wi‑Fi de casa la página va sin HTTPS, y ahí el navegador no ofrece Wake Lock. Un
// video diminuto y sin sonido hace lo mismo: ni Safari ni Chrome apagan la pantalla mientras
// corre. Solo vale si tiene pista de audio y no está en "muted", y Safari lo ignora con "loop"
// o si llega al final. Dura menos de 5 s para que Android no lo muestre como música.
let awakeVideo = null;
let awakePrimed = false; // ya corrió una vez, tras un toque
function playAwakeVideo() {
  if (awakePrimed && !inGame()) return;
  if (!awakeVideo) {
    awakeVideo = document.createElement('video');
    awakeVideo.className = 'awake-video';
    awakeVideo.setAttribute('playsinline', '');
    awakeVideo.setAttribute('aria-hidden', 'true');
    awakeVideo.disableRemotePlayback = true;
    awakeVideo.src = 'audio/despierta.mp4';
    awakeVideo.addEventListener('timeupdate', () => { if (awakeVideo.currentTime > 3) awakeVideo.currentTime = 0; });
    document.body.appendChild(awakeVideo);
  }
  if (!awakeVideo.paused) return;
  // El iPhone solo lo deja correr si la primera vez fue con un toque: se prueba en cuanto
  // tocan algo (al escribir el nombre) y se detiene hasta que empiece la partida.
  awakeVideo.play().then(() => { awakePrimed = true; if (!inGame()) awakeVideo.pause(); }).catch(() => { /* al próximo toque */ });
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (audioCtx) wakeAudio();
  if (inGame()) requestWakeLock();
});

function showView(name) {
  const changed = !$('view-' + name).classList.contains('active');
  ['home', 'lobby', 'game'].forEach((v) => $('view-' + v).classList.toggle('active', v === name));
  if (changed) window.scrollTo(0, 0); // cada pantalla empieza desde arriba
  if (name === 'game') requestWakeLock();
  else releaseWakeLock();
}

function toast(msg, ms = 2600) {
  let t = document.getElementById('toast');
  if (!t) {
    t = document.createElement('div');
    t.id = 'toast';
    document.body.appendChild(t);
  }
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.remove('show'), ms);
}

// Hay Android donde la página queda debajo de la barra de la hora y la de los botones, y el
// navegador dice que no tapan nada. Se nota porque mide lo mismo que la pantalla entera; ahí
// el espacio lo deja la app. Se recuerda por posición: el teclado encoge la página, no la mueve.
const underBars = { tall: false, wide: false };
function fitSystemBars() {
  if (!/Android/i.test(navigator.userAgent)) return;
  const root = document.documentElement;
  const css = getComputedStyle(root);
  const told = ['top', 'right', 'bottom', 'left'].some((side) => parseFloat(css.getPropertyValue(`--safe-${side}`)) > 0);
  const hidden = !!document.fullscreenElement || (window.matchMedia && matchMedia('(display-mode: fullscreen)').matches); // sin barras
  const pos = screen.width > screen.height ? 'wide' : 'tall';
  if (told || hidden) underBars[pos] = false;
  else if (Math.abs((innerHeight * screen.width) / innerWidth - screen.height) <= 2) underBars[pos] = true;
  // Acostado, los botones quedan del lado de abajo del celular y la cámara del otro.
  const buttonsLeft = screen.orientation && screen.orientation.angle === 270;
  const bars = !underBars[pos] ? {} : pos === 'tall' ? { top: 36, bottom: 48 }
    : { top: 28, left: buttonsLeft ? 48 : 32, right: buttonsLeft ? 32 : 48 };
  for (const side of ['top', 'right', 'bottom', 'left']) root.style.setProperty(`--bar-${side}`, `${bars[side] || 0}px`);
}
fitSystemBars();
window.addEventListener('resize', fitSystemBars);
document.addEventListener('fullscreenchange', fitSystemBars);

// ---------------------------------------------------------------------------
// Sonido y voz (funcionan sin internet)
// ---------------------------------------------------------------------------
let audioCtx;
let audioClock = null; // la última hora que se le vio al audio, desde cuándo y cuándo se miró
function ensureAudio() {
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

// Qué suena en este dispositivo: 'voz' canta las balotas, 'efectos' deja solo los avisos y
// 'silencio' nada. Lo normal es que cante uno solo, el del cantor; quien juega desde otra casa
// la prende en el suyo. Se recuerda aparte para cuando se dirige y para cuando se juega.
const SOUNDS = {
  voz: { icon: 'sound', name: 'Voz', host: 'Aquí se cantan las balotas.', player: 'Este dispositivo también canta las balotas. Si están juntos, mejor que cante uno solo.' },
  efectos: { icon: 'low', name: 'Solo efectos', host: 'Aquí no se cantan las balotas: solo suenan los avisos.', player: 'Suenan los avisos. La voz la pone el cantor; si estás en otra casa, préndela aquí.' },
  silencio: { icon: 'mute', name: 'Silencio', host: 'Aquí no suena nada.', player: 'Aquí no suena nada.' },
};
const sound = { host: 'voz', player: 'efectos' };
try {
  const saved = JSON.parse(localStorage.getItem('bingoSonido') || '{}');
  for (const role of ['host', 'player']) if (SOUNDS[saved[role]]) sound[role] = saved[role];
} catch (e) { /* nada */ }
const soundRole = () => (state.isHost ? 'host' : 'player');
const soundMode = () => sound[soundRole()];
const sings = () => soundMode() === 'voz';

function setSound(mode) {
  if (!SOUNDS[mode]) return;
  sound[soundRole()] = mode;
  try { localStorage.setItem('bingoSonido', JSON.stringify(sound)); } catch (e) { /* nada */ }
  voiceTurn++; // lo que estuviera cargando ya no se dice
  stopCurrentVoice();
  Object.assign(singing, { number: false, next: null, almost: false });
  renderSound();
  // Se apaga y se prende justo cuando algo dejó de sonar: el audio empieza de cero. Tiene que
  // ser aquí, con el toque, porque sin toque el iPhone no lo deja arrancar.
  dropAudio();
  if (mode !== 'silencio') wakeAudio();
  if (mode === 'efectos') chime();
  if (mode !== 'voz') return;
  // Que se oiga cómo quedó: la balota que está en juego o, en la sala, una cualquiera.
  const ball = state.room && state.room.currentBall;
  if (inGame()) prefetchVoice();
  if (!inGame()) previewVoice();
  else if (ball && !state.spinning) announceBall(ball);
}

function renderSound() {
  const mode = SOUNDS[soundMode()];
  document.querySelectorAll('.sound-select button').forEach((b) => {
    const on = b.dataset.sound === soundMode();
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
  document.querySelectorAll('.sound-note').forEach((el) => { if (el.textContent !== mode[soundRole()]) el.textContent = mode[soundRole()]; });
  const btn = $('btnSound');
  if (btn.dataset.icon === mode.icon) return;
  btn.dataset.icon = mode.icon;
  btn.innerHTML = icon(mode.icon);
  btn.setAttribute('aria-label', `Sonido: ${mode.name}`);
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
const chime = () => tones([660, 880]); // sale una balota
const fanfare = () => tones([523.25, 659.25, 783.99, 1046.5], { type: 'triangle', gain: 0.3, step: 0.14, length: 0.6 });
const popSound = () => tones([520, 780], { gain: 0.16, step: 0.05, length: 0.12 }); // marqué un número
const almostSound = () => tones([440, 554, 659], { type: 'triangle', gain: 0.18, step: 0.09, length: 0.25 }); // me falta 1

// Vibración corta (Android; el iPhone no la permite en páginas web).
function buzz(pattern) {
  try { if (navigator.vibrate) navigator.vibrate(pattern); } catch (e) { /* nada */ }
}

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
function pickVoice() {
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
  } catch (e) { /* sin síntesis de voz */ }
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
function wakeAudio() {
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
  const src = `audio/${voiceDir()}/${key}.mp3`;
  playVoiceViaCtx(src, { ...opts, onFail: () => playVoiceViaElement(src, opts) });
}

// --- Qué se dice y cuándo ---
// Cada balota es solo su letra y su número ("Ene, treinta"). Lo único que se dice
// entre balotas es que alguien está por ganar (casi-1, casi-2: scripts/voces.py).
const singing = {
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

function announceBall(ball, onStart) {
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
function announceAlmost() {
  singing.almost = true;
  if (!singing.number && !singing.until && !state.spinning && !currentVoiceSource) afterNumber();
}

// --- "¡Bingo, bingo! ¡Felicidades! ¡Ganó Freddy!" ---
// Hay cientos de nombres grabados con cada voz (lista en scripts/voces.py).
const recorded = { names: new Set(), kin: new Set() };

// Fredy, Freddy y Fredi son la misma grabación. Igual que como_suena() en scripts/voces.py.
function comoSuena(name) {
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
function winnerClip(name) {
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
    speak(step.text, null, () => { if (turn === voiceTurn) next(); });
  };
  if (step.clip) playVoiceFile(step.clip, { onFail: device, onEnd: next });
  else device();
}

// El premio se canta apenas termina el número, sin cortarlo.
function announceWin(goal, winners) {
  singing.almost = false;
  const goals = MODE_GOALS_CLIENT[modeOf(state.room).id];
  const opening = winners.length > 1 ? { clip: 'gana-empate', text: '¡Hubo empate! ¡Felicidades!' }
    : goal === goals[goals.length - 1] ? { clip: 'gana-bingo', text: '¡Bingo, bingo! ¡Felicidades!' }
      : { clip: 'gana-linea', text: '¡Línea, línea! ¡Felicidades!' };
  const say = () => sayInOrder([opening, ...winners.map((n) => ({ clip: winnerClip(n), text: `¡Ganó ${n}!` }))]);
  if (!singing.number) return void setTimeout(say, 500); // que se oiga primero la fanfarria
  singing.next = say;
  setTimeout(() => { if (singing.next === say) afterNumber(); }, 3000); // por si el audio nunca avisa que terminó
}

// Al empezar: la frase de apertura, y se van bajando las grabaciones para que nada se demore.
function announceStart() {
  Object.assign(singing, { number: false, next: null, almost: false, until: 0 });
  const early = () => !state.lastBallSeq; // si ya salió la primera balota, no se le atraviesa
  setTimeout(() => { if (early()) playVoiceFile('intro', { fits: early }); }, 400);
  prefetchVoice();
}

async function prefetchVoice() {
  const dir = voiceDir();
  try {
    const list = await (await fetch('audio/nombres.json')).json();
    recorded.names = new Set(list.nombres);
    recorded.kin = new Set(list.parientes);
  } catch (e) { /* sin la lista, los nombres los dice el dispositivo */ }
  const winners = state.room.players.map((p) => winnerClip(p.name)).filter(Boolean);
  const balls = Array.from({ length: 75 }, (_, i) => `ball-${i + 1}`);
  for (const key of ['casi-1', 'casi-2', 'gana-bingo', 'gana-linea', 'gana-empate', ...winners, ...balls]) {
    if (voiceDir() !== dir || !sings()) return;
    try { await fetchVoice(`audio/${dir}/${key}.mp3`); } catch (e) { return; }
  }
}

// Escuchar la voz elegida (al seleccionarla en la sala o con "Probar"): una balota cualquiera.
function previewVoice() {
  singing.until = 0;
  playVoiceFile(`ball-${1 + Math.floor(Math.random() * 75)}`, { onFail: () => toast('No se pudo reproducir la voz.') });
}

// Animación de "tómbola": la balota gira mostrando números al azar y luego se revela.
let spinTimer = null;
const SPIN_MS = 1600;
const SPIN_LETTERS = ['B', 'I', 'N', 'G', 'O'];

// La balota grande de arriba es la misma para cantor, jugadores y espectadores.
function paintBall(letter, num, spinning) {
  const el = $('currentBall');
  el.className = `ball ball-now ball-${letter}${spinning ? ' spinning' : ''}`;
  el.innerHTML = `<i>${letter}</i><b>${num}</b>`;
}

function paintEmptyBall() {
  const el = $('currentBall');
  el.className = 'ball ball-now ball-empty';
  el.innerHTML = '<b>?</b>';
}

function startBallSpin(ball, seq) {
  state.spinning = true;
  clearInterval(spinTimer);
  const duration = SPIN_MS;
  const started = Date.now();
  spinTimer = setInterval(() => {
    const rl = SPIN_LETTERS[Math.floor(Math.random() * SPIN_LETTERS.length)];
    const rn = 1 + Math.floor(Math.random() * 75);
    paintBall(rl, rn, true);
    if (Date.now() - started >= duration) {
      clearInterval(spinTimer);
      spinTimer = null;
      state.spinning = false;
      paintBall(ball.letter, ball.num, false);
      $('currentBall').classList.add('landed');
      chime();
      // Primero la voz dice el número; el cartón se habilita después de que el sonido arranca.
      const revealedAt = Date.now();
      const tryReveal = () => {
        const wait = Math.max(0, 600 - (Date.now() - revealedAt));
        setTimeout(() => revealBall(seq), wait);
      };
      // La voz solo suena donde está prendida (de entrada, en el dispositivo del cantor).
      if (sings()) {
        announceBall(ball, tryReveal);
      } else {
        tryReveal(); // en los demás: se revela al mismo tiempo, pero sin voz
      }
      // Respaldo absoluto por si el dispositivo nunca avisa que empezó la voz.
      setTimeout(() => revealBall(seq), 1800);
    }
  }, 75);
}

// Habilita en el cartón los números ya anunciados por la voz.
function revealBall(seq) {
  if (seq <= state.revealedSeq) return;
  state.revealedSeq = seq;
  syncCardsCalled();
  render();
}

function celebrate() {
  const colors = ['#dc2f45', '#ffc531', '#0a8055', '#2160dd', '#9a2cae', '#ef8a17'];
  for (let i = 0; i < 40; i++) {
    const p = document.createElement('div');
    p.className = 'confetti-piece';
    p.style.left = Math.random() * 100 + 'vw';
    p.style.background = colors[Math.floor(Math.random() * colors.length)];
    p.style.animationDelay = Math.random() * 0.6 + 's';
    p.style.animationDuration = 2 + Math.random() * 2 + 's';
    document.body.appendChild(p);
    setTimeout(() => p.remove(), 4200);
  }
  // Y unas cuantas balotas
  for (let i = 0; i < 10; i++) {
    const s = document.createElement('div');
    s.className = 'confetti-piece dot';
    s.style.background = colors[i % colors.length];
    s.style.left = Math.random() * 100 + 'vw';
    s.style.animationDelay = Math.random() * 0.8 + 's';
    s.style.animationDuration = 2.5 + Math.random() * 2 + 's';
    document.body.appendChild(s);
    setTimeout(() => s.remove(), 5000);
  }
}

// ---------------------------------------------------------------------------
// Render
// ---------------------------------------------------------------------------
function letterFor(n) {
  return n <= 15 ? 'B' : n <= 30 ? 'I' : n <= 45 ? 'N' : n <= 60 ? 'G' : 'O';
}

// Escapar texto para insertarlo con innerHTML de forma segura.
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

// Un color distinto por jugador, según su puesto en la sala (igual en todos los celulares).
const AVATAR_COLORS = ['#c4164a', '#2160dd', '#0a8055', '#b95b00', '#9a2cae', '#0b7285', '#5f3dc4', '#7a4b12', '#4a5568'];
function avatarColor(player) {
  return AVATAR_COLORS[Math.max(0, state.room.players.indexOf(player)) % AVATAR_COLORS.length];
}

// Información del servidor (direcciones) y código QR para unirse sin escribir
let serverInfo = null;
const qrCache = {};

// ¿La página se abrió desde la red local (o localhost)?
function isLocalHost() {
  const h = location.hostname;
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]'
    || h.endsWith('.local')
    || /^192\.168\./.test(h) || /^10\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h);
}

// Dirección para compartir: la pública si entramos por internet; en la red local, la
// numérica, porque muchos Android no entienden el nombre "Bingo.local".
function baseUrl() {
  if (!isLocalHost()) return location.origin;
  if (/^[\d.]+$/.test(location.hostname) && location.hostname !== '127.0.0.1') return location.origin;
  if (!serverInfo) return '';
  return (serverInfo.urls && serverInfo.urls[0]) || localNameUrl();
}
function localNameUrl() {
  return serverInfo && serverInfo.localName ? `http://${serverInfo.localName}:${serverInfo.port}` : '';
}

// El generador de QR se carga solo cuando hace falta (no frena la carga inicial).
let qrLibLoading = false;
let qrLibCallbacks = [];
function ensureQrLib(cb) {
  if (typeof qrcode !== 'undefined') { cb(); return; }
  qrLibCallbacks.push(cb);
  if (qrLibLoading) return;
  qrLibLoading = true;
  const s = document.createElement('script');
  s.src = 'vendor/qrcode.min.js?v=' + encodeURIComponent(window.__BINGO_V__ || '0');
  s.onload = () => {
    const cbs = qrLibCallbacks; qrLibCallbacks = [];
    cbs.forEach((f) => { try { f(); } catch (e) { /* nada */ } });
  };
  s.onerror = () => { qrLibLoading = false; qrLibCallbacks = []; };
  // Cargar en tiempo libre: no compite con los recursos esenciales de la página.
  const inject = () => document.head.appendChild(s);
  if (window.requestIdleCallback) window.requestIdleCallback(inject, { timeout: 1200 });
  else setTimeout(inject, 200);
}

function renderQR(url, targetId, cell) {
  const box = $(targetId);
  if (!box) return;
  if (qrCache[targetId] === url) return;
  if (typeof qrcode === 'undefined') {
    ensureQrLib(() => renderQR(url, targetId, cell));
    return;
  }
  qrCache[targetId] = url;
  try {
    const qr = qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    box.innerHTML = qr.createImgTag(cell || 8, 2, 'Código QR para entrar');
  } catch (e) {
    box.innerHTML = '';
  }
}

// Al entrar a una sala en juego, las balotas ya cantadas se dan por reveladas.
function catchUpBalls() {
  const seq = state.room ? state.room.ballSeq : 0;
  state.revealedSeq = seq;
  state.lastBallSeq = seq;
  syncCardsCalled();
}

function syncCardsCalled() {
  const called = state.room ? state.room.calledNumbers || [] : [];
  // Solo se "ven" como cantados los números ya revelados y anunciados.
  state.cardsCalled = new Set(called.slice(0, state.revealedSeq));
}

// Quienes juegan. El cantor se nombra aparte, pero también cuenta si lleva cartones
// ("dirigir y jugar"); si solo dirige, no.
function playersInGame(room) {
  return room.players.filter((p) => !(p.isHost && p.directOnly));
}

function refreshMyRole() {
  if (!state.room || !socket.id) return;
  const me = state.room.players.find((p) => p.id === socket.id);
  if (me) { state.isHost = !!me.isHost; state.spectator = !!me.spectator; }
}

function render() {
  if (!state.room) return;
  if ($('view-lobby').classList.contains('active')) renderLobby();
  if ($('view-game').classList.contains('active')) renderGame();
}

function setText(id, text) { $(id).textContent = text; }

// Marca el botón elegido en un selector de cartones (0 = ninguno).
function paintCount(id, count) {
  document.querySelectorAll(`#${id} button`).forEach((b) => {
    const on = Number(b.dataset.count) === count;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
}

function renderLobby() {
  const r = state.room;
  $('view-lobby').classList.toggle('is-host', state.isHost);
  setText('lobbyCode', r.id);
  const hostPlayer = r.players.find((p) => p.isHost);
  const roster = playersInGame(r);
  setText('playerCount', roster.length);
  setText('lobbyCantorName', hostPlayer ? hostPlayer.name : '—');

  // Código QR para unirse sin escribir nada (solo lo ve el anfitrión)
  const base = baseUrl();
  const showQr = !!base && state.isHost;
  $('qrWrap').classList.toggle('hidden', !showQr);
  if (showQr) renderQR(`${base}/?room=${r.id}`, 'qrBox');
  setText('qrCaption', !showQr ? `Comparte el enlace o dicta el código ${r.id}.`
    : isLocalHost() ? `Que escaneen el código, o escriban: ${base.replace('http://', '')}`
      : 'Que escaneen el código con la cámara, o envíales el enlace.');

  // Modo de juego: el cantor lo elige, los demás lo ven
  const mode = modeOf(r);
  $('modeSelect').innerHTML = state.isHost
    ? MODES.map((m) => `<button type="button" class="mode-opt${m.wide ? ' wide' : ''}${m === mode ? ' active' : ''}" data-mode="${m.id}" aria-pressed="${m === mode}">${patternSvg(m)}<span>${m.name}</span></button>`).join('')
    : `<div class="mode-current">${patternSvg(mode)}<span>${mode.name}</span></div>`;
  setText('modeInfo', mode.desc);

  // Sonido de este dispositivo y, para el cantor, qué voz canta en la sala.
  renderSound();
  $('voiceBox').classList.toggle('hidden', !state.isHost);
  if (state.isHost) {
    const vId = voiceDir();
    const box = $('voiceSelect');
    if (!box.children.length) {
      box.innerHTML = VOICES.map((v) => `<button type="button" class="voice-opt" data-voice="${v.id}"><strong>${v.flag} ${v.name}</strong><small>${v.desc}</small></button>`).join('');
    }
    [...box.children].forEach((b) => {
      const on = b.dataset.voice === vId;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }

  renderPlayerList(r, roster);

  // Mis cartones: la confirmación sale del estado de la sala, así no se borra
  // cuando entra alguien o cambia el modo.
  const me = r.players.find((p) => p.id === socket.id);
  const mine = me ? me.cardCount : 0;
  const hostOnly = state.isHost && state.directOnly;
  const shared = r.cardsPerPlayer || 0; // cantidad fijada para todos; 0 = cada quien elige
  const canShare = state.isHost && r.cardsPerPlayer !== undefined;
  $('cardsBox').classList.toggle('hidden', hostOnly && !canShare);
  $('hostOnlyNote').classList.toggle('hidden', !hostOnly);
  setText('cardsTitle', canShare ? 'Cartones por persona' : 'Tus cartones');
  $('sharedBox').classList.toggle('hidden', !canShare);
  paintCount('sharedCount', shared);
  $('ownBox').classList.toggle('hidden', hostOnly || shared > 0);
  setText('ownNote', canShare ? 'Cada quien elige los suyos. ¿Cuántos quieres tú?' : 'Toca cuántos quieres jugar.');
  paintCount('cardCount', mine);
  $('btnSwapCards').classList.toggle('hidden', hostOnly || !shared || !mine);
  renderMyCards(hostOnly);
  $('cardsSaved').classList.toggle('pending', !mine && !shared);
  setText('cardsSaved', cardsMessage(shared, mine, hostOnly, me));

  // Barra de abajo: cuántos están listos y, para el cantor, empezar
  const waiting = r.players.filter((p) => p.online && !p.directOnly && !p.spectator && !p.cardCount);
  const ready = roster.filter((p) => p.cardCount > 0 && p.online !== false).length;
  $('btnStart').classList.toggle('hidden', !state.isHost);
  setText('lobbyReady', state.isHost
    ? (waiting.length ? `Faltan cartones: ${waiting.map((p) => p.name).join(', ')}` : ready ? `${ready} ${ready === 1 ? 'jugador listo' : 'jugadores listos'}` : 'Esperando jugadores')
    : (mine ? 'Esperando a que el cantor comience…' : 'Elige tus cartones para poder comenzar.'));
}

// Mis cartones en pequeño, para verlos (y cambiarlos) antes de empezar.
function renderMyCards(hostOnly) {
  const box = $('myCardsBox');
  const cards = hostOnly ? [] : state.cards;
  const ids = cards.map((c) => c.id).join(',');
  box.classList.toggle('hidden', !cards.length);
  if (box.dataset.cards === ids) return;
  // Al jugador se le abren solos; al cantor no, que tiene más cosas que preparar.
  if (!box.dataset.cards) box.open = !state.isHost;
  box.dataset.cards = ids;
  $('myCards').innerHTML = cards.map((card, i) =>
    miniCard(card.cells.map((c) => (c.free ? 0 : c.num)), `Cartón ${i + 1}`)).join('');
}

// Cartón en pequeño: sus 25 números (0 = GRATIS) y, si ganó, las casillas del premio.
function miniCard(nums, label, win = []) {
  const head = CARD_COLS.map((l) => `<b class="${l.toLowerCase()}">${l}</b>`).join('');
  const cells = nums.map((n, i) => `<span${win.includes(i) ? ' class="win"' : ''}>${n || '★'}</span>`).join('');
  return `<div class="mini-card" role="img" aria-label="${esc(label)}">${head}${cells}</div>`;
}

function winsBadge(p) { return p.wins ? `<b class="wins" title="Premios ganados">🏆${p.wins}</b>` : ''; }

function cardsText(n) { return `${n} ${n === 1 ? 'cartón' : 'cartones'}`; }

// Qué pasa con los cartones, en una frase. Sale siempre del estado de la sala.
function cardsMessage(shared, mine, hostOnly, me) {
  if (me && me.keptCards) return 'Se conservan los cartones de la ronda anterior.';
  if (shared) {
    return state.isHost ? `Todos llevan ${cardsText(shared)}, cada quien con números distintos.`
      : `Juegas con ${cardsText(shared)}, igual que todos.`;
  }
  if (hostOnly) return 'Cada quien elige cuántos lleva.';
  return mine ? `Listo: juegas con ${cardsText(mine)}.` : 'Todavía no has elegido.';
}

let seenPids = new Set(); // para animar solo a quien acaba de llegar
function renderPlayerList(r, roster) {
  const list = $('playerList');
  const seen = seenPids;
  seenPids = new Set(roster.map((p) => p.pid));
  list.innerHTML = roster.map((p) => {
    const [cls, status] = p.online === false ? ['off', 'Desconectado']
      : p.cardCount > 0 ? ['ok', cardsText(p.cardCount)]
        : p.spectator ? ['', 'Mirando'] : ['wait', 'Sin cartón'];
    // Solo el cantor: quitar a un jugador (p. ej. quien se fue sin elegir cartones
    // y está bloqueando el inicio).
    const kick = state.isHost && !p.isHost
      ? `<button type="button" class="kick-btn" data-pid="${esc(p.pid)}" data-name="${esc(p.name)}" aria-label="Quitar a ${esc(p.name)} de la sala">${icon('close')}</button>` : '';
    const mic = p.isHost ? `<b class="mic" title="Cantor">${icon('mic')}</b>` : '';
    return `<li class="${cls}${seen.has(p.pid) ? '' : ' new'}"><span class="avatar" style="background:${avatarColor(p)}">${esc((p.name[0] || '?').toUpperCase())}${mic}${winsBadge(p)}</span><span class="p-name">${esc(p.name)}</span><small>${status}</small>${kick}</li>`;
  }).join('');
  if (!r.players.some((p) => !p.isHost)) {
    list.insertAdjacentHTML('beforeend', '<li class="empty-note">Aún no ha entrado nadie más. Comparte el código o el enlace.</li>');
  }
}

function renderGame() {
  const r = state.room;
  const view = $('view-game');
  const mode = modeOf(r);
  const goals = MODE_GOALS_CLIENT[mode.id];
  const finished = !!(r.winners && r.winners[goals[goals.length - 1]]);
  const called = (r.calledNumbers || []).slice(0, state.revealedSeq); // solo las ya reveladas
  const isSpectator = !!state.spectator;
  const boardOnly = isSpectator || state.directOnly; // sin cartones: ve el tablero

  view.classList.toggle('is-host', state.isHost);
  view.classList.toggle('no-cards-mode', boardOnly || !state.cards.length);
  setText('gameCode', r.id);

  // Barra fija: balota actual, últimas balotas, modo y tiempo
  if (!state.spinning) {
    if (r.currentBall) {
      if ($('currentBall').textContent !== `${r.currentBall.letter}${r.currentBall.num}` || $('currentBall').classList.contains('spinning')) {
        paintBall(r.currentBall.letter, r.currentBall.num, false);
      }
    } else paintEmptyBall();
  }
  setText('calledCount', called.length);
  setText('roundStats', roundTime());
  setText('winStats', roundStatsLine());
  const board = r.players.filter((p) => p.wins).sort((x, y) => y.wins - x.wins);
  $('winBoard').classList.toggle('hidden', board.reduce((n, p) => n + p.wins, 0) < 2);
  setText('winBoard', `🏆 ${board.slice(0, 4).map((p) => `${p.name} ${p.wins}`).join(' · ')}`);
  $('infoProgressFill').style.width = `${(called.length / 75) * 100}%`;
  $('recentBalls').innerHTML = called.length
    ? called.slice(-5).reverse().map(ballHtml).join('')
    : `<span class="recent-empty">${state.isHost && !r.autoDraw ? 'Toca «Sacar balota»' : 'Ya sale la primera…'}</span>`;

  renderWinnerStrip();

  // Acciones del cantor
  $('gameActions').classList.toggle('finished', finished);
  $('gameActions').classList.toggle('auto', !!r.autoDraw && !finished); // salen solas: sobra "Sacar balota"
  $('btnReset').innerHTML = finished ? 'Opciones' : `${icon('again')} Nueva ronda`;
  renderSound();
  // Se acabó la ronda: el cantor empieza otra desde el mismo cartel.
  const again = finished && state.isHost;
  $('winOverlay').classList.toggle('is-host-win', again);
  $('winWait').classList.toggle('hidden', !finished || again);
  const leader = r.players.find((p) => p.isHost);
  setText('winWait', leader ? `${leader.name} empieza la próxima ronda.` : '');
  $('btnAgain').classList.toggle('hidden', !again);
  $('btnAgainNew').classList.toggle('hidden', !again);
  $('btnWinClose').textContent = finished ? 'Cerrar' : 'Seguir';
  $('btnWinClose').className = `btn ${again ? 'btn-soft' : 'btn-primary'}`;
  $('btnAuto').innerHTML = r.autoDraw
    ? `${icon('pause')} <span class="short">Pausa</span><span class="long">Pausar y sacar a mano</span>`
    : `${icon('play')} <span class="short">Auto</span><span class="long">Sorteo automático</span>`;
  $('btnAuto').disabled = finished;
  $('btnDraw').disabled = !!r.autoDraw || finished;
  document.querySelectorAll('.speed-btn').forEach((b) => {
    const on = b.dataset.speed === (r.autoSpeed || 'normal');
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });

  renderGamePlayers(r);

  $('playerPanel').classList.toggle('hidden', boardOnly);
  $('boardPanel').classList.toggle('hidden', !boardOnly);
  // Jugador sin cartones (se reincorporó tarde): puede elegirlos aquí mismo.
  const latePick = !boardOnly && state.cards.length === 0;
  $('latePick').classList.toggle('hidden', !latePick);
  const near = boardOnly ? null : closeness(r);
  if (boardOnly) renderBoard(called);
  else renderCards(near);
  renderGoal(r, mode, near);
}

// Premio que se está jugando ahora (en "Línea + Cartón lleno", primero la línea).
function currentGoal(r) {
  return MODE_GOALS_CLIENT[modeOf(r).id].find((g) => !(r.winners && r.winners[g])) || null;
}

// Cuánto me falta para el premio en juego, en mi mejor cartón. `cells` son las casillas
// que, si sale su número, me hacen ganar ("cartón:casilla").
function closeness(r) {
  const goal = currentGoal(r);
  if (!goal || !state.cards.length) return null;
  let missing = 25;
  const cells = new Set();
  const nums = new Set();
  state.cards.forEach((card, ci) => {
    const has = (i) => card.cells[i].free || !!(state.marked[ci] && state.marked[ci].has(i));
    for (const set of GOAL_SETS[goal]) {
      const left = set.filter((i) => !has(i));
      missing = Math.min(missing, left.length);
      if (left.length === 1 && !state.cardsCalled.has(card.cells[left[0]].num)) {
        cells.add(`${ci}:${left[0]}`);
        nums.add(card.cells[left[0]].num);
      }
    }
  });
  return { goal, missing, cells, nums };
}

// Primera línea de la barra: qué se está jugando y qué tan cerca estoy.
function renderGoal(r, mode, near) {
  const goal = currentGoal(r);
  const label = GOAL_LABEL[goal];
  const hot = !!(near && near.missing === 1);
  $('gameModeIcon').innerHTML = patternSvg(MODES.find((m) => m.id === goal) || mode);
  setText('gameModeName', !goal ? '¡Terminó la ronda!'
    : !near ? `Se juega: ${label}`
      : hot && near.nums.size === 1 ? `¡Solo te falta el ${[...near.nums][0]}!`
        : hot ? `${label}: ¡te falta 1!`
          : near.missing ? `${label}: te faltan ${near.missing}` : `¡${label}!`); // 0: recién completado, mientras llega el premio
  document.querySelector('.dock-mode').classList.toggle('hot', hot);
  if (hot && near.cells.size && state.nearGoal !== goal) {
    state.nearGoal = goal;
    almostSound();
    buzz([30, 60, 30]);
  }
}

// "¡A jugar!": qué hay que completar, mientras sale la primera balota.
let startTimer = null;
function showStartCard() {
  const mode = modeOf(state.room);
  $('startPattern').innerHTML = patternSvg(mode);
  setText('startGoal', mode.desc);
  setText('startHint', state.directOnly ? 'Las balotas salen solas. Con «Pausa» las sacas tú.' : 'Cuando salga un número tuyo, tócalo.');
  $('startCard').classList.remove('hidden');
  clearTimeout(startTimer);
  startTimer = setTimeout(hideStartCard, 3500);
}
function hideStartCard() {
  clearTimeout(startTimer);
  $('startCard').classList.add('hidden');
}

// Jugadores durante la partida (columna en el computador, hoja de balotas en el celular).
function renderGamePlayers(r) {
  const host = r.players.find((p) => p.isHost);
  document.querySelectorAll('.cantor-name').forEach((el) => { el.textContent = host ? host.name : '—'; });
  const html = playersInGame(r).map((p) => {
    const cards = p.cardCount ? cardsText(p.cardCount) : (p.spectator ? 'mirando' : '');
    return `<li${p.online === false ? ' class="off"' : ''}><span class="dot" style="background:${avatarColor(p)}"></span>${esc(p.name)}${winsBadge(p)}<span class="ip-cards">${cards}</span></li>`;
  }).join('') || '<li class="ip-empty">Sin jugadores</li>';
  document.querySelectorAll('.info-players').forEach((el) => { el.innerHTML = html; });
}

// Tablero con los 75 números para quien no tiene cartones.
function renderBoard(called) {
  setText('boardNote', state.spectator
    ? 'Estás mirando. En la próxima ronda juegas.'
    : 'Tú diriges: todos marcan en su celular.');
  const box = $('board');
  if (!box.children.length) {
    box.innerHTML = SPIN_LETTERS.map((l, c) => `<span class="bh">${l}</span>`
      + Array.from({ length: 15 }, (_, k) => c * 15 + k + 1).map((n) => `<span data-n="${n}">${n}</span>`).join('')).join('');
  }
  const set = new Set(called);
  const last = called[called.length - 1];
  box.querySelectorAll('[data-n]').forEach((el) => {
    const n = Number(el.dataset.n);
    el.className = set.has(n) ? `on col-${letterFor(n)}${n === last ? ' last' : ''}` : '';
  });
}

function renderWinnerStrip() {
  const strip = $('winnerStrip');
  const entries = Object.entries(state.room.winners || {}).filter(([, v]) => v && v.name);
  strip.classList.toggle('hidden', !entries.length);
  const html = entries.map(([goal, v]) =>
    `<button type="button" class="win-chip ${goal}" data-goal="${goal}" title="Ver el cartón ganador">${icon('cup')} ${GOAL_LABEL[goal] || goal}: <strong>${esc(v.name)}</strong></button>`).join('');
  if (strip.dataset.html !== html) { // rehacerla en cada aviso perdería el toque en curso
    strip.dataset.html = html;
    strip.innerHTML = html;
  }
}

const CARD_COLS = ['B', 'I', 'N', 'G', 'O'];

// Las casillas se crean una sola vez por juego de cartones y luego solo se actualizan:
// si se rehicieran en cada novedad de la sala, se perdería el toque que esté en curso.
function buildCards(area) {
  const ids = state.cards.map((c) => c.id).join(',');
  if (area.dataset.cards === ids) return;
  area.dataset.cards = ids;
  area.dataset.n = state.cards.length; // la hoja de estilos reparte la pantalla según cuántos hay
  state.cardFocus = 0;
  $('cardThumbs').innerHTML = state.cards.map((card, ci) =>
    `<button type="button" class="thumb" data-thumb="${ci}"><span class="thumb-map" aria-hidden="true">${'<i></i>'.repeat(25)}</span><span>Cartón ${ci + 1}</span><b class="thumb-count" aria-hidden="true"></b></button>`).join('');
  const header = CARD_COLS.map((l) => `<span class="${l.toLowerCase()}">${l}</span>`).join('');
  area.innerHTML = state.cards.map((card, ci) => {
    const cells = card.cells.map((cell, idx) =>
      `<button type="button" class="cell" data-card="${ci}" data-cell="${idx}"${cell.free ? ' aria-label="Gratis" tabindex="-1"' : ''}>${cell.free ? '★' : cell.num}</button>`).join('');
    return `<div class="bingo-card"><div class="bingo-card-header">${header}</div><div class="bingo-grid">${cells}</div></div>`;
  }).join('');
}

function renderCards(near = closeness(state.room)) {
  const area = $('cardsArea');
  const now = Date.now();
  for (const [k, t] of state.markedFlash) if (now - t > 800) state.markedFlash.delete(k);
  if (!state.cards.length) {
    delete area.dataset.cards;
    area.dataset.n = 0;
    area.innerHTML = '';
    $('cardTabs').classList.add('hidden');
    return;
  }
  buildCards(area);
  const hl = state.winHighlight;
  area.querySelectorAll('.cell').forEach((el) => {
    const ci = Number(el.dataset.card);
    const idx = Number(el.dataset.cell);
    const cell = state.cards[ci].cells[idx];
    const isMarked = !!(state.marked[ci] && state.marked[ci].has(idx));
    const classes = ['cell'];
    if (cell.free) classes.push('free');
    else if (state.cardsCalled.has(cell.num)) classes.push('called');
    else if (near && near.cells.has(`${ci}:${idx}`)) classes.push('need');
    if (isMarked) {
      classes.push('marked');
      const t = state.markedFlash.get(ci + ':' + idx);
      if (t && now - t < 700) classes.push('mark-pop');
    }
    if (hl && hl.cardIndex === ci && hl.cells.has(idx)) classes.push('win-cell');
    const cls = classes.join(' ');
    if (el.className !== cls) el.className = cls;
    if (!cell.free) el.setAttribute('aria-pressed', String(isMarked));
  });
  renderCardTabs(area, near);
}

// Con 3 o 4 cartones en un celular se ve uno en grande y todos en miniatura. La miniatura
// se ilumina si a ese cartón le falta marcar un número que ya salió. Nunca se cambia de
// cartón solo al salir una balota: alguien podría tocar justo la casilla que no era.
function renderCardTabs(area, near) {
  const all = state.cardsView === 'all';
  area.dataset.view = state.cardsView;
  $('cardTabs').classList.toggle('hidden', state.cards.length < 3);
  $('cardTabs').classList.toggle('all', all);
  const label = all ? 'Ver uno grande' : 'Ver todos';
  if ($('btnCardsView').textContent !== label) $('btnCardsView').innerHTML = `${icon(all ? 'card' : 'grid')}<span>${label}</span>`;
  [...area.children].forEach((el, ci) => el.classList.toggle('current', ci === state.cardFocus));
  document.querySelectorAll('#cardThumbs .thumb').forEach((btn, ci) => {
    let pending = 0;
    const dots = btn.querySelectorAll('i');
    state.cards[ci].cells.forEach((cell, idx) => {
      const isMarked = cell.free || !!(state.marked[ci] && state.marked[ci].has(idx));
      const isPending = !isMarked && state.cardsCalled.has(cell.num);
      if (isPending) pending++;
      dots[idx].className = isMarked ? 'on' : isPending ? 'due' : '';
    });
    const almost = !!near && [...near.cells].some((k) => k.startsWith(`${ci}:`));
    btn.classList.toggle('almost', almost);
    const current = ci === state.cardFocus;
    btn.classList.toggle('active', current);
    btn.classList.toggle('pending', pending > 0);
    btn.setAttribute('aria-pressed', String(current));
    btn.setAttribute('aria-label', `Cartón ${ci + 1}${pending ? `, ${pending} por marcar` : ''}${almost ? ', le falta 1' : ''}`);
    btn.querySelector('.thumb-count').textContent = pending || '';
  });
}

// ---------------------------------------------------------------------------
// Eventos del servidor
// ---------------------------------------------------------------------------
// Volver a la sala de la sesión guardada.
function rejoin(sess) {
  socket.emit('rejoinRoom', { roomId: sess.roomId, key: sess.key }, (resp) => {
    if (!resp.ok) {
      const lostRoom = resp.error === 'room-gone';
      const lostPlayer = resp.error === 'player-gone';
      clearSession();
      resetLocal();
      showView('home');
      if (lostRoom) {
        $('homeError').textContent = 'La sala se perdió porque el servidor se reinició. Crea una sala nueva para volver a jugar.';
      } else if (lostPlayer) {
        $('homeError').textContent = 'Tu lugar en esa sala ya no existe. Vuelve a entrar con el código.';
      } else {
        $('homeError').textContent = resp.error || '';
      }
      return;
    }
    state.roomId = resp.roomId;
    state.playerKey = resp.key;
    state.isHost = !!resp.isHost;
    state.directOnly = !!resp.directOnly;
    state.spectator = !!resp.spectator;
    state.name = resp.name || '';
    state.spinning = false;
    if (spinTimer) { clearInterval(spinTimer); spinTimer = null; }
    state.announcedStart = true; // al reingresar no se repite el anuncio de inicio
    catchUpBalls();
    saveSession();
    clearInvite();
    if (state.room) showView(state.room.state === 'lobby' ? 'lobby' : 'game');
    toast('✅ Estás de nuevo en tu sala.');
    render();
    [...pendingMarks.keys()].forEach(sendMark); // lo que marcó mientras no había conexión
    if (inGame() && sings()) prefetchVoice();
  });
}

let connectedBefore = false;
socket.on('connect', () => {
  // Tras un corte puede haber una versión nueva publicada: se vuelve a consultar.
  if (connectedBefore) loadServerInfo();
  connectedBefore = true;
  if ($('toast')) $('toast').classList.remove('show'); // ya no aplica el "Conexión perdida"
  const sess = readSession();
  if (!sess) return;
  // Se abrió el enlace de OTRA sala: no arrastrar a la anterior. Si esa partida sigue
  // viva, se ofrece un botón para volver.
  if (invitedRoom && invitedRoom !== sess.roomId) {
    socket.emit('checkSession', { roomId: sess.roomId, key: sess.key }, (resp) => {
      if (!invitedRoom) return; // ya entró a otra sala mientras tanto
      if (!resp.ok) return clearSession();
      $('btnResume').textContent = `Volver a mi sala ${sess.roomId}`;
      $('btnResume').classList.remove('hidden');
    });
    return;
  }
  rejoin(sess);
});

$('btnResume').addEventListener('click', () => {
  const sess = readSession();
  if (sess) rejoin(sess);
  else clearInvite();
});

socket.on('disconnect', () => {
  toast('⚠️ Conexión perdida. Reconectando…', 60000); // se queda hasta que vuelva
});

socket.on('connect_error', () => {
  toast('⚠️ No se puede conectar al servidor. Reintentando…', 60000);
});

// Avisos: alguien se desconecta/vuelve/sale, o cambia el cantor.
function notifyRoster(data) {
  const players = data.players || [];
  const cur = new Map(players.map((p) => [p.pid, p]));
  if (lastRoster) {
    for (const [pid, p] of cur) {
      const old = lastRoster.get(pid);
      if (!old) continue;
      if (old.online && !p.online) toast(`⚠️ ${p.name} se desconectó`);
      if (!old.online && p.online && p.id !== socket.id) toast(`↩️ ${p.name} volvió`);
    }
    for (const [pid, old] of lastRoster) {
      if (!cur.has(pid)) toast(`👋 ${old.name} salió de la sala`);
    }
  }
  lastRoster = cur;
  const host = players.find((p) => p.isHost);
  const hostPid = host ? host.pid : null;
  if (lastHostPid !== null && hostPid !== lastHostPid && host) {
    toast(`🎤 Ahora dirige: ${host.name}`);
  }
  lastHostPid = hostPid;
}

socket.on('roomUpdate', (data) => {
  notifyRoster(data);
  state.room = data;
  refreshMyRole();
  if (state.roomId) {
    if (data.state === 'lobby') {
      state.winHighlight = null;
      state.revealedSeq = 0;
      state.spinning = false;
      state.announcedStart = false;
      if (spinTimer) { clearInterval(spinTimer); spinTimer = null; }
      // Al volver al lobby (p. ej. tras "Reiniciar"), limpiar restos de la ronda anterior.
      const me = (data.players || []).find((p) => p.id === socket.id);
      if (me && me.cardCount === 0) { state.cards = []; state.marked = []; }
      $('lobbyError').textContent = '';
      $('winOverlay').classList.add('hidden');
      $('historyModal').classList.add('hidden');
      $('confirmModal').classList.add('hidden');
      hideStartCard();
      state.nearGoal = null;
      pendingMarks.clear();
      // "Otra ronda" pasa por aquí solo para limpiar la anterior: la partida sigue enseguida.
      if (!data.restarting) showView('lobby');
    } else {
      if (!state.announcedStart && data.ballSeq === 0) {
        state.announcedStart = true;
        showStartCard();
        if (sings()) announceStart();
      }
      showView('game');
    }
  }
  // Si empezó una ronda nueva, los contadores de balotas se reinician.
  if (data.ballSeq < state.revealedSeq) state.revealedSeq = data.ballSeq;
  if (data.ballSeq < state.lastBallSeq) state.lastBallSeq = data.ballSeq;
  // En pausa ya no viene otra balota: el aviso que esperaba turno se puede decir.
  if (data.state === 'playing' && !data.autoDraw && singing.until) {
    singing.until = 0;
    if (singing.almost && sings()) announceAlmost();
  }
  if (!state.spinning) syncCardsCalled();
  render();
});

socket.on('yourCards', (data) => {
  state.cards = data.cards || [];
  state.marked = (data.marked || []).map((arr) => new Set(arr));
  // Lo que se acaba de tocar y el servidor aún no confirma se sigue viendo como quedó.
  pendingMarks.forEach((marked, key) => setMark(key, marked));
  if (state.room) state.room.calledNumbers = data.calledNumbers || [];
  // El resaltado del cartón ganador se conserva durante toda la ronda.
  if (!state.spinning) syncCardsCalled();
  render();
});

socket.on('ballDrawn', (data) => {
  if (data.ballSeq <= state.lastBallSeq) return;
  state.lastBallSeq = data.ballSeq;
  // Sigue el juego: el cartel del premio anterior no debe tapar los cartones.
  $('winOverlay').classList.add('hidden');
  hideStartCard();
  // La voz suena cuando la balota deja de girar, y lo mismo hará la siguiente.
  singing.until = data.nextIn ? Date.now() + data.nextIn + SPIN_MS : 0;
  if (sings()) fetchVoice(`audio/${voiceDir()}/ball-${data.ball.num}.mp3`); // lista para cuando deje de girar
  startBallSpin(data.ball, data.ballSeq);
});

socket.on('winHighlight', (data) => {
  state.winHighlight = { cardIndex: data.cardIndex, cells: new Set(data.cells) };
  state.cardFocus = data.cardIndex; // que se vea el cartón con el que ganó
  render();
});

// Cartel del premio, con el cartón ganador. Con empate, `name` es "Ana y Luis".
let prizeShownAt = 0;
function showPrize(goal, prize) {
  const { name, pids = [], cards = [] } = prize;
  const tie = (prize.names || []).length > 1;
  const win = GOAL_WIN[goal] || ['¡FELICIDADES!', 'ha ganado', 'han ganado'];
  // A quien gana se le dice a él; a los demás, quién ganó.
  const me = state.room && state.room.players.find((p) => p.id === socket.id);
  const mine = !!me && pids.includes(me.pid);
  $('winTitle').textContent = tie ? `${win[0]} ¡EMPATE!` : win[0];
  $('winName').textContent = mine ? '¡Ganaste!' : `¡${name}!`;
  $('winText').textContent = !mine ? win[tie ? 2 : 1] : tie ? `Premio compartido: ${name}` : win[3];
  $('winCards').innerHTML = cards.map((c) => {
    const nums = c.cells.map((i) => c.nums[i]).filter(Boolean).join(', ');
    return `<figure>${miniCard(c.nums, `Cartón de ${c.name}. Ganó con ${nums}`, c.cells)}${tie ? `<figcaption>${esc(c.name)}</figcaption>` : ''}</figure>`;
  }).join('');
  $('winOverlay').classList.toggle('mine', mine);
  $('winOverlay').classList.toggle('with-card', cards.length > 0);
  prizeShownAt = Date.now();
  $('winOverlay').classList.remove('hidden');
  return mine;
}
$('winnerStrip').addEventListener('click', (e) => {
  const chip = e.target.closest('[data-goal]');
  const prize = chip && state.room && state.room.winners[chip.dataset.goal];
  if (prize) showPrize(chip.dataset.goal, prize);
});

socket.on('winner', (data) => {
  const mine = showPrize(data.goal, data);
  hideStartCard();
  if ($('toast')) $('toast').classList.remove('show');
  fanfare();
  buzz(mine ? [80, 60, 80, 60, 200] : 60);
  if (sings()) announceWin(data.goal, data.names || [data.name]);
  celebrate();
});

// A alguien le falta un solo número: que toda la mesa lo sepa.
socket.on('almost', (data) => {
  if (sings()) announceAlmost();
  const me = state.room && state.room.players.find((p) => p.id === socket.id);
  if (!me || me.pid === data.pid) return; // lo mío ya se ve en la barra y en el cartón
  toast(`🔥 ¡A ${data.name} le falta 1! (${GOAL_LABEL[data.goal]})`);
});

// Reacciones que vuelan por la pantalla.
socket.on('reaction', (data) => {
  if (document.querySelectorAll('.fly').length > 14) return;
  const el = document.createElement('div');
  el.className = 'fly';
  // Por los lados, para no tapar los números del cartón.
  el.style.left = `${(Math.random() < 0.5 ? 3 : 68) + Math.random() * 12}vw`;
  el.innerHTML = `<b>${esc(data.emoji)}</b><span>${esc(data.name)}</span>`;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 2600);
});

socket.on('youWereRemoved', () => {
  clearSession();
  resetLocal();
  showView('home');
  $('homeError').textContent = 'El cantor te quitó de la sala.';
  toast('Te quitaron de la sala.');
});

// ---------------------------------------------------------------------------
// Acciones del usuario
// ---------------------------------------------------------------------------
function readName() {
  return $('nameInput').value.trim() || 'Jugador';
}

// Selector de rol al crear la sala
$('roleSelect').addEventListener('click', (e) => {
  const opt = e.target.closest('.role-opt');
  if (!opt) return;
  createRole = opt.dataset.play === 'true';
  document.querySelectorAll('.role-opt').forEach((b) => b.classList.toggle('active', b === opt));
});

// Mostrar la sección de "crear sala" solo si alguien quiere ser anfitrión
$('btnShowCreate').addEventListener('click', () => {
  $('btnShowCreate').classList.add('hidden');
  $('btnJoin').classList.replace('btn-primary', 'btn-soft'); // el botón principal ahora es "Crear sala"
  $('createSection').classList.remove('hidden');
  $('createSection').scrollIntoView({ behavior: 'smooth', block: 'center' });
});

$('btnCreate').addEventListener('click', () => {
  const name = readName();
  localStorage.setItem('bingoName', name);
  clearSession();
  let savedVoice = VOICES[0].id;
  let savedCards = 1; // cartones por persona: los de la última sala que creó
  try {
    savedVoice = localStorage.getItem('bingoCantor') || savedVoice;
    savedCards = Number(localStorage.getItem('bingoCards') || 1);
  } catch (e) { /* nada */ }
  socket.emit('createRoom', { name, play: createRole, voice: savedVoice, cards: savedCards }, (resp) => {
    if (!resp.ok) return ($('homeError').textContent = resp.error);
    $('homeError').textContent = '';
    state.roomId = resp.roomId;
    state.playerKey = resp.key;
    state.isHost = true;
    state.directOnly = !createRole;
    state.spectator = false;
    state.name = name;
    saveSession();
    clearInvite();
    showView('lobby');
    render();
  });
});

$('btnJoin').addEventListener('click', () => {
  const code = $('codeInput').value.trim().toUpperCase();
  const name = readName();
  localStorage.setItem('bingoName', name);
  if (!code) return ($('homeError').textContent = 'Escribe el código de la sala.');
  socket.emit('joinRoom', { roomId: code, name }, (resp) => {
    if (!resp.ok) return ($('homeError').textContent = resp.error);
    $('homeError').textContent = '';
    state.roomId = resp.roomId;
    state.playerKey = resp.key;
    state.isHost = !!resp.isHost; // si el cantor se había caído, el rol es de quien llega
    state.directOnly = false;
    state.spectator = !!resp.spectator;
    state.name = name;
    catchUpBalls();
    saveSession();
    clearInvite();
    // Si la partida ya estaba en curso (espectador), ir directo a la vista de juego.
    showView(state.room && state.room.state === 'playing' ? 'game' : 'lobby');
    render();
  });
});

function copyRoomCode() {
  const code = state.room ? state.room.id : '';
  if (!code) return;
  const done = () => toast(`Código ${code} copiado.`);
  const fallback = () => {
    const ta = document.createElement('textarea');
    ta.value = code;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); done(); } catch (e) { toast('Código: ' + code); }
    ta.remove();
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(code).then(done).catch(fallback);
  } else {
    fallback();
  }
}

$('btnCopyCode').addEventListener('click', copyRoomCode);
$('btnCopyCodeGame').addEventListener('click', copyRoomCode);

// Pantalla completa: oculta las barras del navegador.
document.querySelectorAll('.fullscreen-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    try {
      if (document.fullscreenElement) {
        document.exitFullscreen();
      } else {
        const p = document.documentElement.requestFullscreen();
        if (p && p.catch) {
          p.catch(() => toast('Este navegador no permite pantalla completa. En iPhone: Compartir → "Añadir a pantalla de inicio".'));
        }
      }
    } catch (e) {
      toast('Este navegador no permite pantalla completa. En iPhone: Compartir → "Añadir a pantalla de inicio".');
    }
  });
});

document.addEventListener('fullscreenchange', () => {
  const isFs = !!document.fullscreenElement;
  document.querySelectorAll('.fullscreen-btn').forEach((b) => {
    b.classList.toggle('fs-active', isFs);
    b.title = isFs ? 'Salir de pantalla completa' : 'Pantalla completa';
  });
});

function leaveRoomNow() {
  socket.emit('leaveRoom', {});
  clearSession();
  resetLocal();
  $('homeError').textContent = '';
  showView('home');
}
// Siempre se pregunta: el botón queda junto al chat y es fácil tocarlo sin querer.
function askLeave() {
  const alone = !state.room || !state.room.players.some((p) => p.online !== false && p.id !== socket.id);
  const what = !state.isHost ? '' : alone ? ' No hay nadie más conectado: la sala se cerrará.' : ' El mando pasará a otro jugador.';
  if (window.confirm(`¿Salir de la sala?${what}`)) leaveRoomNow();
}
$('btnLeave').addEventListener('click', askLeave);
$('btnLeaveGame').addEventListener('click', askLeave);

// Quitar jugadores del lobby (solo el cantor).
$('playerList').addEventListener('click', (e) => {
  const btn = e.target.closest('.kick-btn');
  if (!btn) return;
  const name = btn.dataset.name || 'este jugador';
  if (!window.confirm(`¿Quitar a ${name} de la sala?`)) return;
  socket.emit('kickPlayer', { pid: btn.dataset.pid || '' }, (resp) => {
    if (!resp.ok) toast(resp.error);
    else toast(`👋 ${name} fue quitado de la sala.`);
  });
});

// Elegir cartones: tocar un número ya los guarda (en la sala o al entrar tarde).
function chooseCards(count, onError, onDone) {
  socket.emit('setCards', { count }, (resp) => {
    if (!resp.ok) return onError(resp.error);
    setText('lobbyError', '');
    if (onDone) onDone();
  });
}
$('cardCount').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-count]');
  if (btn) chooseCards(Number(btn.dataset.count), (error) => setText('lobbyError', error));
});
// El cantor fija cuántos lleva cada persona (0 = libre). Se recuerda para la próxima sala.
$('sharedCount').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-count]');
  if (!btn) return;
  const count = Number(btn.dataset.count);
  socket.emit('setCardsPerPlayer', { count }, (resp) => {
    setText('lobbyError', resp.ok ? '' : resp.error);
    if (resp.ok) try { localStorage.setItem('bingoCards', String(count)); } catch (err) { /* nada */ }
  });
});
$('btnSwapCards').addEventListener('click', () => {
  chooseCards(0, (error) => setText('lobbyError', error), () => toast('Listo: recibiste cartones con otros números.'));
});
$('lateCardCount').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-count]');
  if (btn) chooseCards(Number(btn.dataset.count), toast);
});

$('btnStart').addEventListener('click', () => {
  socket.emit('startGame', {}, (resp) => {
    if (!resp.ok) {
      let msg = resp.error || '';
      if (Array.isArray(resp.missing) && resp.missing.length) {
        if (state.name && resp.missing.includes(state.name)) {
          msg = 'Te falta elegir tus cartones: toca cuántos quieres.';
        } else {
          msg += ' Si alguien ya no está, quítalo con la ✕ junto a su nombre.';
        }
      }
      $('lobbyError').textContent = msg;
    } else {
      $('lobbyError').textContent = '';
    }
  });
});

$('modeSelect').addEventListener('click', (e) => {
  const btn = e.target.closest('.mode-opt');
  if (!btn) return;
  socket.emit('setGameMode', { mode: btn.dataset.mode }, (resp) => {
    if (!resp.ok) toast(resp.error);
  });
});

$('voiceSelect').addEventListener('click', (e) => {
  const btn = e.target.closest('.voice-opt');
  if (!btn) return;
  socket.emit('setVoice', { voice: btn.dataset.voice }, (resp) => {
    if (!resp.ok) return toast(resp.error);
    try { localStorage.setItem('bingoCantor', btn.dataset.voice); } catch (err) { /* nada */ }
    previewVoice(); // que el cantor escuche cómo suena la voz elegida
  });
});

$('btnVoiceTest').addEventListener('click', previewVoice);

$('btnDraw').addEventListener('click', () => {
  // Evita que un doble clic sortee dos balotas y se pierda la voz/animación de la primera.
  if (state.spinning || state.drawPending) return;
  if (Date.now() - lastAutoTap < 700) return; // doble toque en "Pausa": este botón sale justo ahí
  state.drawPending = true;
  socket.emit('drawBall', {}, (resp) => {
    state.drawPending = false;
    if (!resp.ok) toast(resp.error);
  });
  // Si la respuesta se pierde (corte de red), no dejar el botón bloqueado.
  setTimeout(() => { state.drawPending = false; }, 3000);
});

let lastAutoTap = 0;
$('btnAuto').addEventListener('click', () => {
  if (Date.now() - lastAutoTap < 700) return; // un doble toque en "Pausa" no la quita
  lastAutoTap = Date.now();
  const on = !(state.room && state.room.autoDraw);
  socket.emit('toggleAutoDraw', { on }, (resp) => {
    if (!resp.ok) toast(resp.error);
    else if (!on) toast('En pausa: saca tú las balotas, o toca «Auto» para seguir.');
  });
});

$('speedSelect').addEventListener('click', (e) => {
  const btn = e.target.closest('.speed-btn');
  if (!btn) return;
  socket.emit('setAutoSpeed', { speed: btn.dataset.speed }, (resp) => {
    if (!resp.ok) toast(resp.error);
  });
});

// En el celular, el ritmo y "nueva ronda" se abren con el botón de ajustes.
$('btnMore').addEventListener('click', () => {
  const open = $('gameActions').classList.toggle('more-open');
  $('btnMore').setAttribute('aria-expanded', String(open));
});

// --- Otra ronda ---
// Empieza de una vez, sin volver a la sala de espera.
let lastRoundTap = 0;
function nextRound(keepCards) {
  if (Date.now() - lastRoundTap < 1500) return; // doble toque
  lastRoundTap = Date.now();
  $('confirmModal').classList.add('hidden');
  socket.emit('resetGame', { keepCards, start: true }, (resp) => {
    if (!resp || !resp.ok || resp.error) toast((resp && resp.error) || 'No se pudo empezar otra ronda');
  });
}
// El cartel sale de golpe: un toque que iba para el cartón no debe empezar otra ronda.
const prizeSettled = () => Date.now() - prizeShownAt > 1200;
$('btnAgain').addEventListener('click', () => { if (prizeSettled()) nextRound(true); });
$('btnAgainNew').addEventListener('click', () => { if (prizeSettled()) nextRound(false); });
$('btnNext').addEventListener('click', () => nextRound(true));

$('btnReset').addEventListener('click', () => $('confirmModal').classList.remove('hidden'));
$('btnConfirmCancel').addEventListener('click', () => $('confirmModal').classList.add('hidden'));
$('btnConfirmKeep').addEventListener('click', () => nextRound(true));
$('btnConfirmOk').addEventListener('click', () => nextRound(false));
// Volver a la sala de espera, para cambiar el modo, la voz o cuántos cartones.
$('btnConfirmLobby').addEventListener('click', () => {
  $('confirmModal').classList.add('hidden');
  socket.emit('resetGame', { keepCards: true }, (resp) => {
    if (!resp || !resp.ok) toast((resp && resp.error) || 'No se pudo volver a la sala');
  });
});

// Sonido de este dispositivo
$('btnSound').addEventListener('click', () => $('soundModal').classList.remove('hidden'));
$('btnSoundClose').addEventListener('click', () => $('soundModal').classList.add('hidden'));
document.querySelectorAll('.sound-select').forEach((box) => box.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-sound]');
  if (btn) setSound(btn.dataset.sound);
}));

// El cantor abre las reacciones con 😀; los demás las tienen siempre a mano.
function setReactOpen(open) {
  $('gameActions').classList.toggle('react-open', open);
  $('btnReact').setAttribute('aria-expanded', String(open));
}
$('btnReact').addEventListener('click', () => setReactOpen(!$('gameActions').classList.contains('react-open')));
$('reactBar').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-emoji]');
  if (!btn) return;
  // Sin respuesta: no hay conexión o el servidor quedó con una versión anterior.
  socket.timeout(2500).emit('react', { emoji: btn.dataset.emoji }, (err) => {
    if (err) toast('No se pudo enviar la reacción. Revisa la conexión o reinicia el servidor.');
  });
  setReactOpen(false);
});

// Un toque repetido sin querer (doble toque) no debe deshacer la marca recién puesta.
const REPEAT_TAP_MS = 700;
const lastTap = new Map(); // "cartón:casilla" -> momento del último toque aceptado

// La marca se ve al tocar, sin esperar al servidor. Si él no la acepta, se deshace; y si no
// hay conexión, se guarda y se envía al volver. Quién ganó lo sigue decidiendo el servidor.
const pendingMarks = new Map(); // "cartón:casilla" -> cómo debe quedar
function setMark(key, marked) {
  const [ci, idx] = key.split(':').map(Number);
  if (!state.marked[ci]) return;
  if (marked) state.marked[ci].add(idx);
  else state.marked[ci].delete(idx);
}
function sendMark(key) {
  if (!socket.connected) return;
  const marked = pendingMarks.get(key);
  const [cardIndex, cellIndex] = key.split(':').map(Number);
  socket.timeout(8000).emit('markCell', { cardIndex, cellIndex, marked }, (err, resp) => {
    if (err || pendingMarks.get(key) !== marked) return; // se cortó, o la volvió a tocar
    pendingMarks.delete(key);
    if (resp.ok) return;
    setMark(key, !marked);
    render();
    toast(resp.error);
  });
}

$('cardThumbs').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-thumb]');
  if (!btn) return;
  state.cardFocus = Number(btn.dataset.thumb);
  renderCards();
});
$('btnCardsView').addEventListener('click', () => {
  state.cardsView = state.cardsView === 'all' ? 'one' : 'all';
  try { localStorage.setItem('bingoCardsView', state.cardsView); } catch (e) { /* nada */ }
  renderCards();
});
$('cardsArea').addEventListener('click', (e) => {
  const cell = e.target.closest('.cell');
  if (!cell || !state.room) return;
  const ci = Number(cell.dataset.card);
  const idx = Number(cell.dataset.cell);
  const c = state.cards[ci]?.cells[idx];
  if (!c || c.free) return;
  if (!state.cardsCalled.has(c.num)) {
    cell.classList.add('nope');
    setTimeout(() => cell.classList.remove('nope'), 320);
    return toast('Ese número todavía no ha salido.');
  }
  const key = ci + ':' + idx;
  const now = Date.now();
  if (now - (lastTap.get(key) || 0) < REPEAT_TAP_MS) return;
  lastTap.set(key, now);
  const marked = !(state.marked[ci] && state.marked[ci].has(idx));
  pendingMarks.set(key, marked);
  setMark(key, marked);
  if (marked) {
    state.markedFlash.set(key, now);
    popSound();
    buzz(18);
  }
  render();
  sendMark(key);
});

// Historial
$('btnHistory').addEventListener('click', () => {
  // Solo se muestran las balotas ya reveladas (sin arruinar el sorteo en curso).
  const called = ((state.room && state.room.calledNumbers) || []).slice(0, state.revealedSeq);
  $('historyList').innerHTML = called.map(ballHtml).join('') || '<p class="recent-empty">Aún no han salido balotas</p>';
  $('historyModal').classList.remove('hidden');
});
$('btnHistoryClose').addEventListener('click', () => $('historyModal').classList.add('hidden'));
$('btnWinClose').addEventListener('click', () => $('winOverlay').classList.add('hidden'));

// Cerrar overlays tocando fuera de la tarjeta
['winOverlay', 'historyModal', 'confirmModal', 'soundModal'].forEach((id) => {
  $(id).addEventListener('click', (e) => {
    if (e.target === $(id)) $(id).classList.add('hidden');
  });
});

// Audio y pantalla encendida dependen de los toques (iPhone y Android).
['pointerdown', 'touchend', 'click', 'keydown'].forEach((type) => document.addEventListener(type, () => {
  wakeAudio();
  if (inGame()) requestWakeLock();
  else if (!navigator.wakeLock) playAwakeVideo();
}, { capture: true, passive: true }));

// Inicial
$('nameInput').value = localStorage.getItem('bingoName') || '';
// iPhone no permite pantalla completa: el botón no se muestra donde no sirve.
if (!document.fullscreenEnabled) document.body.classList.add('no-fullscreen');

// Si se abrió desde un enlace o QR con ?room=XXXX, rellenar el código solo.
if (invitedRoom) {
  $('codeInput').value = invitedRoom;
  setText('homeLead', `Te invitaron a la sala ${invitedRoom}. Escribe tu nombre y entra.`);
}
$('codeInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('btnJoin').click(); });

// Datos del servidor: direcciones para el QR y versión publicada.
function loadServerInfo() {
  return fetch('/info').then((r) => r.json()).then((info) => {
    serverInfo = info;
    const base = baseUrl();
    if (base) {
      const local = isLocalHost();
      const alt = local && localNameUrl() !== base ? ` · en iPhone o Mac también ${localNameUrl()}` : '';
      setText('qrNetText', local ? 'En otro dispositivo de la misma red Wi‑Fi.' : 'En cualquier dispositivo con internet.');
      setText('serverHint', `${base}${alt}`);
      $('qrHomeWrap').classList.remove('hidden');
      renderQR(`${base}/`, 'qrHomeBox');
    }
    showVersion(info);
    render();
  }).catch(() => { /* sin información del servidor */ });
}

// Versión visible en la portada y en la sala: número, commit publicado y fecha. Si el
// servidor ya tiene una más nueva que la abierta en este dispositivo, ofrece recargar.
function showVersion(info) {
  if (!info.version) return;
  const stale = !!info.assets && info.assets !== window.__BINGO_V__;
  const label = [`Versión ${info.version}`, info.commit, info.date].filter(Boolean).join(' · ');
  document.querySelectorAll('.app-version').forEach((el) => {
    el.textContent = stale ? 'Hay una versión nueva. Toca para actualizar.' : label;
    el.classList.toggle('stale', stale);
    el.classList.remove('hidden');
  });
}
document.querySelectorAll('.app-version').forEach((el) => el.addEventListener('click', () => {
  if (el.classList.contains('stale')) location.reload();
}));

loadServerInfo();
// En el computador hay sitio para dejar abierto el QR de la portada.
if (window.innerWidth >= 900) $('qrHomeWrap').open = true;

showView('home');

// ---------------------------------------------------------------------------
// Chat corto y reacciones
// ---------------------------------------------------------------------------
let chatMessages = [];
let chatOpen = false;
let chatUnread = 0;

function resetChat() {
  chatMessages = [];
  chatUnread = 0;
  chatOpen = false;
  const panel = $('chatPanel'); if (panel) panel.classList.add('hidden');
  const list = $('chatMessages'); if (list) list.innerHTML = '';
  updateChatBadge();
}

function renderChat() {
  const box = $('chatMessages');
  if (!box) return;
  box.innerHTML = chatMessages.map((m) => {
    const d = new Date(m.ts || Date.now());
    const hh = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    return `<div class="chat-msg"><span class="chat-who">${esc(m.name)}</span><span class="chat-text">${esc(m.text)}</span><span class="chat-time">${hh}</span></div>`;
  }).join('') || '<div class="chat-empty">Aún no hay mensajes. ¡Saluda! 👋</div>';
  box.scrollTop = box.scrollHeight;
}

function updateChatBadge() {
  document.querySelectorAll('.chat-badge').forEach((b) => {
    b.textContent = chatUnread > 9 ? '9+' : String(chatUnread);
    b.classList.toggle('hidden', chatUnread === 0);
  });
}

function setChatOpen(open) {
  chatOpen = !!open;
  $('chatPanel').classList.toggle('hidden', !chatOpen);
  if (chatOpen) {
    chatUnread = 0;
    updateChatBadge();
    renderChat();
    // En pantallas táctiles no se enfoca: el teclado taparía las reacciones.
    if (window.matchMedia && matchMedia('(hover: hover)').matches) $('chatInput').focus();
  } else {
    try { $('chatInput').blur(); } catch (e) { /* nada */ }
  }
}

function sendChat(text) {
  const t = String(text || '').trim();
  if (!t) return;
  socket.emit('chatSend', { text: t }, (resp) => {
    if (!resp || !resp.ok) toast((resp && resp.error) || 'No se pudo enviar el mensaje');
  });
}

socket.on('chatLog', (msgs) => {
  chatMessages = Array.isArray(msgs) ? msgs.slice(-60) : [];
  renderChat();
});
socket.on('chatMessage', (m) => {
  chatMessages.push(m);
  if (chatMessages.length > 60) chatMessages = chatMessages.slice(-60);
  renderChat();
  if (!chatOpen) {
    chatUnread++;
    updateChatBadge();
    toast(`💬 ${m.name}: ${m.text}`);
  }
});

document.querySelectorAll('.chat-toggle').forEach((b) => b.addEventListener('click', () => setChatOpen(!chatOpen)));
$('btnChatClose').addEventListener('click', () => setChatOpen(false));
$('chatForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const inp = $('chatInput');
  const t = inp.value.trim();
  if (!t) return;
  inp.value = '';
  sendChat(t);
});
// iPhone: el teclado no encoge la página, así que se sube el chat lo que mida.
if (window.visualViewport) {
  const vv = window.visualViewport;
  const liftChat = () => {
    const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
    document.documentElement.style.setProperty('--kb', `${Math.round(kb)}px`);
    document.documentElement.style.setProperty('--vvh', `${Math.round(vv.height)}px`);
  };
  vv.addEventListener('resize', liftChat);
  vv.addEventListener('scroll', liftChat);
}
document.querySelectorAll('.react-btn').forEach((b) => b.addEventListener('click', () => sendChat(b.dataset.react)));

// ---------------------------------------------------------------------------
// Estadísticas de ronda: duración y balotas hasta ganar
// ---------------------------------------------------------------------------
function fmtDur(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}
function roundTime() {
  const r = state.room;
  if (!r || !r.roundStartedAt) return '';
  return fmtDur((r.roundEndedAt || Date.now()) - r.roundStartedAt);
}
function roundStatsLine() {
  const balls = ((state.room && state.room.calledNumbers) || []).length;
  return `${roundTime()} · ${balls} balota${balls === 1 ? '' : 's'}`;
}
setInterval(() => {
  if (!state.room || !state.room.roundStartedAt || state.room.roundEndedAt) return;
  if (!$('view-game').classList.contains('active')) return;
  setText('roundStats', roundTime());
}, 1000);

// ---------------------------------------------------------------------------
// Compartir enlace (Web Share / WhatsApp)
// ---------------------------------------------------------------------------
function shareRoomLink() {
  if (!state.room) return;
  const base = baseUrl() || location.origin;
  const url = `${base}/?room=${state.room.id}`;
  const text = `🎱 ¡Únete a mi Bingo Familiar! Sala ${state.room.id}`;
  const wa = `https://wa.me/?text=${encodeURIComponent(text + ' ' + url)}`;
  if (navigator.share) {
    navigator.share({ title: 'Bingo Familiar', text, url }).catch((err) => {
      if (err && err.name === 'AbortError') return;
      window.open(wa, '_blank', 'noopener');
    });
    return;
  }
  window.open(wa, '_blank', 'noopener');
}
$('btnShareLobby').addEventListener('click', shareRoomLink);
$('btnShareGame').addEventListener('click', shareRoomLink);

// ---------------------------------------------------------------------------
// Atajos de teclado (cantor): Espacio = sacar balota, A = pausa / automático, Esc = cerrar
// ---------------------------------------------------------------------------
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    $('winOverlay').classList.add('hidden');
    $('historyModal').classList.add('hidden');
    $('confirmModal').classList.add('hidden');
    $('soundModal').classList.add('hidden');
    if (chatOpen) setChatOpen(false);
    return;
  }
  const t = e.target;
  const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
  if (typing) return;
  if (!state.isHost) return;
  if (!$('view-game').classList.contains('active')) return;
  if (document.querySelector('.overlay:not(.hidden)')) return;
  if (e.code === 'Space') {
    e.preventDefault();
    if (!$('btnDraw').disabled) $('btnDraw').click();
  } else if (e.key === 'a' || e.key === 'A') {
    e.preventDefault();
    if (!$('btnAuto').disabled) $('btnAuto').click();
  }
});

// PWA: service worker mínimo (permite "Instalar app" en el navegador)
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(() => { /* sin SW */ });
  });
}
