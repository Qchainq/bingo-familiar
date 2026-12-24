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
  lastBallSeq: 0,
  winHighlight: null, // { cardIndex, cells: Set } para resaltar el cartón ganador
  spinning: false, // mientras la balota "gira" antes de revelarse
  drawPending: false, // bloquea un segundo "sacar balota" mientras viaja la petición
  cardsCalled: new Set(), // números visibles como "cantados" en el cartón
  revealedSeq: 0, // hasta qué balota ya se reveló y anunció
  markedFlash: new Map(), // celdas recién marcadas (para animarlas)
  announcedStart: false, // para decir "¡suerte para todos!" una sola vez al empezar
};

let myCardCount = 1;
let createRole = true; // rol elegido al crear la sala (true = dirigir y jugar)

// Para avisar de conexiones / cambios de cantor comparando con el estado anterior.
let lastRoster = null;
let lastHostPid = null;

// Modos de juego disponibles
const MODES = [
  { id: 'linea', emoji: '➖', name: 'Línea', desc: 'Gana quien complete una línea.' },
  { id: 'doble-linea', emoji: '✌️', name: 'Doble línea', desc: 'Gana quien complete dos líneas.' },
  { id: 'carton-lleno', emoji: '🎯', name: 'Cartón lleno', desc: 'Gana quien llene todo el cartón.' },
  { id: 'linea-completa', emoji: '🏆', name: 'Línea + Cartón lleno', desc: 'Dos premios: primero la línea y luego el cartón lleno.' },
  { id: 'esquinas', emoji: '⬜', name: 'Cuatro esquinas', desc: 'Gana quien marque las 4 esquinas.' },
  { id: 'marco', emoji: '🖼️', name: 'Marco', desc: 'Gana quien complete el borde del cartón.' },
  { id: 'x', emoji: '❌', name: 'La X', desc: 'Gana quien complete las dos diagonales.' },
];

// Voces neurales disponibles para narrar las balotas (carpetas en public/audio/<id>/).
const VOICES = [
  { id: 'salome', name: 'Salomé', desc: 'Colombiana · femenina', flag: '🇨🇴' },
  { id: 'gonzalo', name: 'Gonzalo', desc: 'Colombiano · masculina', flag: '🇨🇴' },
  { id: 'dalia', name: 'Dalia', desc: 'Mexicana · femenina', flag: '🇲🇽' },
  { id: 'jorge', name: 'Jorge', desc: 'Mexicano · masculina', flag: '🇲🇽' },
  { id: 'elvira', name: 'Elvira', desc: 'Española · femenina', flag: '🇪🇸' },
  { id: 'alvaro', name: 'Álvaro', desc: 'Español · masculina', flag: '🇪🇸' },
  { id: 'elena', name: 'Elena', desc: 'Argentina · femenina', flag: '🇦🇷' },
  { id: 'tomas', name: 'Tomás', desc: 'Argentino · masculina', flag: '🇦🇷' },
];
function voiceMeta(id) { return VOICES.find((v) => v.id === id) || VOICES[0]; }
function voiceDir() {
  const v = state.room && state.room.voice;
  return VOICES.some((x) => x.id === v) ? v : 'salome';
}

const GOAL_META = {
  linea: { emoji: '➖', label: 'Línea' },
  'doble-linea': { emoji: '✌️', label: 'Doble línea' },
  'carton-lleno': { emoji: '🎯', label: 'Cartón lleno' },
  esquinas: { emoji: '⬜', label: '4 Esquinas' },
  marco: { emoji: '🖼️', label: 'Marco' },
  x: { emoji: '❌', label: 'La X' },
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

const GOAL_WIN = {
  linea: ['¡LÍNEA!', 'completó una línea 🎉'],
  'doble-linea': ['¡DOBLE LÍNEA!', 'completó dos líneas 🎉'],
  'carton-lleno': ['¡BINGO!', 'llenó el cartón 🎉'],
  esquinas: ['¡4 ESQUINAS!', 'completó las cuatro esquinas 🎉'],
  marco: ['¡MARCO!', 'completó el marco del cartón 🎉'],
  x: ['¡LA X!', 'completó las dos diagonales 🎉'],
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

function clearSession() {
  try { localStorage.removeItem(SESSION_KEY); } catch (e) { /* nada */ }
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
  lastRoster = null;
  lastHostPid = null;
  resetChat();
}

// ---------------------------------------------------------------------------
// Navegación entre pantallas
// ---------------------------------------------------------------------------
// Mantener la pantalla encendida mientras el cantor está en la partida:
// si el móvil se bloquea, el navegador suspende la página y se corta la voz.
let wakeLock = null;
let wakeLockPending = false;
async function requestWakeLock() {
  try {
    if (!navigator.wakeLock || document.visibilityState !== 'visible') return;
    if (wakeLock || wakeLockPending) return;
    wakeLockPending = true;
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
  } catch (e) { /* no soportado o denegado */ }
  wakeLockPending = false;
}
function releaseWakeLock() {
  try { if (wakeLock) wakeLock.release(); } catch (e) { /* nada */ }
  wakeLock = null;
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.isHost && $('view-game').classList.contains('active')) {
    requestWakeLock();
  }
});

function showView(name) {
  ['home', 'lobby', 'game'].forEach((v) => $('view-' + v).classList.toggle('active', v === name));
  if (name === 'game' && state.isHost) requestWakeLock();
  else releaseWakeLock();
  const chatFab = document.getElementById('btnChat');
  if (chatFab) chatFab.classList.toggle('hidden', name === 'home');
}

function toast(msg) {
  let t = document.getElementById('toast');
  if (!t) {
    t = document.createElement('div');
    t.id = 'toast';
    document.body.appendChild(t);
  }
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.remove('show'), 2600);
}

// ---------------------------------------------------------------------------
// Sonido y voz (funcionan sin internet)
// ---------------------------------------------------------------------------
let audioCtx;
function ensureAudio() {
  audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}

function chime() {
  try {
    const ctx = ensureAudio();
    const now = ctx.currentTime;
    [660, 880].forEach((f, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'sine';
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, now + i * 0.12);
      g.gain.exponentialRampToValueAtTime(0.25, now + i * 0.12 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.12 + 0.5);
      o.connect(g).connect(ctx.destination);
      o.start(now + i * 0.12);
      o.stop(now + i * 0.12 + 0.55);
    });
  } catch (e) { /* sin audio disponible */ }
}

function fanfare() {
  try {
    const ctx = ensureAudio();
    const now = ctx.currentTime;
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'triangle';
      o.frequency.value = f;
      const t = now + i * 0.14;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.3, t + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.6);
      o.connect(g).connect(ctx.destination);
      o.start(t);
      o.stop(t + 0.65);
    });
  } catch (e) { /* sin audio disponible */ }
}

const LETTER_SPOKEN = { B: 'be', I: 'i', N: 'ene', G: 'ge', O: 'o' };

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

// Voces: preferir una voz femenina natural en español.
let cachedVoices = [];
try {
  cachedVoices = speechSynthesis.getVoices() || [];
  speechSynthesis.onvoiceschanged = () => {
    cachedVoices = speechSynthesis.getVoices() || [];
  };
} catch (e) { /* sin síntesis de voz */ }

const FEMALE_NAMES = ['Paulina', 'Mónica', 'Monica', 'Laura', 'Helena', 'Elvira', 'María', 'Maria',
  'Marta', 'Carmen', 'Elena', 'Lucía', 'Lucia', 'Sara', 'Rosa', 'Juana', 'Isabela', 'Camila',
  'Valentina', 'Ximena', 'Luciana', 'Fernanda', 'Milena', 'Penelope', 'Angélica', 'Angelica',
  'Abril', 'Alma', 'Dulce', 'Sofía', 'Sofia', 'Emma', 'Victoria', 'Ana', 'Beatriz', 'Diana',
  'Gloria', 'Inés', 'Irene', 'Natalia', 'Paola', 'Raquel', 'Silvia', 'Teresa', 'Verónica'];

function pickVoice() {
  try {
    const voices = cachedVoices.length ? cachedVoices : (speechSynthesis.getVoices() || []);
    if (!voices.length) return null;
    const clean = (name) => String(name || '').replace(/\s*\(.*?\)\s*/g, '').trim().toLowerCase();
    const es = voices.filter((v) => /^es/i.test(v.lang));
    // Preferir español de Latinoamérica; si no, cualquier español.
    const latam = es.filter((v) => /es-(MX|US|419|CO|AR|CL|PE|EC|GT|CR|BO|PY|UY|VE|DO|SV|HN|NI|PA)/i.test(v.lang));
    const pool = (latam.length ? latam : es).length ? (latam.length ? latam : es) : voices;
    // 1) Nombre femenino conocido
    for (const n of FEMALE_NAMES) {
      const nl = n.toLowerCase();
      const found = pool.find((v) => clean(v.name) === nl) || pool.find((v) => clean(v.name).includes(nl));
      if (found) return found;
    }
    // 2) Cualquier voz marcada como femenina
    const fem = pool.find((v) => /female|mujer|fem/i.test(v.name));
    if (fem) return fem;
    // 3) La primera voz en español que quede
    return es[0] || voices[0] || null;
  } catch (e) {
    return null;
  }
}

function speak(text, onStart) {
  try {
    const u = new SpeechSynthesisUtterance(text);
    const v = pickVoice();
    u.lang = (v && v.lang) || 'es-ES';
    if (v) u.voice = v;
    u.pitch = 1.05; // tono ligeramente más alto (natural femenino)
    u.rate = 0.92; // un poco más pausado y claro
    if (onStart) u.onstart = onStart;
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
let currentVoiceSource = null; // AudioBufferSourceNode en uso
const voiceBuffers = new Map(); // src -> AudioBuffer decodificado

function getVoiceAudioEl() {
  if (!voiceAudioEl) {
    voiceAudioEl = new Audio();
    voiceAudioEl.preload = 'auto';
  }
  return voiceAudioEl;
}

// "Desbloquear" el <audio> con el primer toque (respaldo; en iOS lo exige).
function unlockVoiceAudio() {
  if (voiceUnlocked) return;
  voiceUnlocked = true;
  try {
    const audio = getVoiceAudioEl();
    audio.src = 'audio/silence.wav';
    audio.play().then(() => { try { audio.pause(); } catch (e) { /* nada */ } }).catch(() => { /* nada */ });
  } catch (e) { /* nada */ }
}

function stopCurrentVoice() {
  if (currentVoiceAudio && !currentVoiceAudio.ended && !currentVoiceAudio.paused) {
    try { currentVoiceAudio.pause(); } catch (e) { /* nada */ }
  }
  if (currentVoiceSource) {
    try { currentVoiceSource.stop(); } catch (e) { /* nada */ }
    currentVoiceSource = null;
  }
}

async function loadVoiceBuffer(src) {
  if (voiceBuffers.has(src)) return voiceBuffers.get(src);
  const ctx = ensureAudio();
  const res = await fetch(src);
  if (!res.ok) throw new Error('audio ' + res.status);
  const data = await res.arrayBuffer();
  const buf = await ctx.decodeAudioData(data);
  voiceBuffers.set(src, buf);
  return buf;
}

async function playVoiceViaCtx(src, onStart, onFail) {
  try {
    const ctx = ensureAudio();
    if (ctx.state === 'suspended') await ctx.resume();
    const buf = await loadVoiceBuffer(src);
    stopCurrentVoice();
    const node = ctx.createBufferSource();
    node.buffer = buf;
    node.connect(ctx.destination);
    node.onended = () => { if (currentVoiceSource === node) currentVoiceSource = null; };
    currentVoiceSource = node;
    node.start();
    if (onStart) onStart();
    return true;
  } catch (e) {
    if (onFail) onFail();
    return false;
  }
}

// Respaldo con el elemento <audio> reutilizable.
function playVoiceViaElement(src, onStart, onFail) {
  try {
    stopCurrentVoice();
    const audio = getVoiceAudioEl();
    currentVoiceAudio = audio;
    audio.onplaying = onStart || null;
    audio.onerror = onFail || null;
    audio.src = src;
    audio.play().catch(() => { if (onFail) onFail(); });
  } catch (e) {
    if (onFail) onFail();
  }
}

function playVoiceFile(src, onStart, onFail) {
  // 1) Web Audio (fiable en iPhone sin toques recientes) → 2) <audio> → 3) voz del sistema
  playVoiceViaCtx(src, onStart, () => playVoiceViaElement(src, onStart, onFail));
}

function announceBall(ball, onStart) {
  let startCalled = false;
  const start = () => { if (!startCalled) { startCalled = true; if (onStart) onStart(); } };
  let fellBack = false;
  const fallback = () => {
    if (fellBack) return;
    fellBack = true;
    speakBall(ball.letter, ball.num, start);
  };
  playVoiceFile(`audio/${voiceDir()}/ball-${ball.num}.mp3`, start, fallback);
  setTimeout(start, 1600);
}

function playIntroVoice() {
  playVoiceFile(`audio/${voiceDir()}/intro.mp3`, null, () => speak('¡Suerte para todos! ¡Primera balota!'));
}

// Escuchar la voz elegida (al seleccionarla en el lobby o con "Probar voz").
function previewVoice() {
  playVoiceFile(`audio/${voiceDir()}/intro.mp3`, null, () => toast('No se pudo reproducir la voz.'));
}

// Animación de "tómbola": la balota gira mostrando números al azar y luego se revela.
let spinTimer = null;
const SPIN_LETTERS = ['B', 'I', 'N', 'G', 'O'];

function paintBall(letter, num, spinning) {
  const big = $('currentBallBig');
  if (big) {
    big.innerHTML = `<div class="cb-letter ${letterClass(letter)}">${letter}</div><div class="cb-num">${num}</div>`;
    big.classList.toggle('spinning', !!spinning);
  }
  if (!state.isHost) {
    const banner = $('ballBanner');
    if (banner) {
      banner.classList.remove('hidden');
      banner.classList.toggle('spinning', !!spinning);
      $('ballBannerLetter').textContent = letter;
      $('ballBannerNum').textContent = num;
    }
  }
}

function startBallSpin(ball, seq) {
  state.spinning = true;
  clearInterval(spinTimer);
  const duration = 1600;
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
      chime();
      // Primero la voz dice el número; el cartón se habilita después de que el sonido arranca.
      const revealedAt = Date.now();
      const tryReveal = () => {
        const wait = Math.max(0, 600 - (Date.now() - revealedAt));
        setTimeout(() => revealBall(seq), wait);
      };
      // La voz de la balota solo suena en el dispositivo del cantor (el PC que dirige).
      if (state.isHost) {
        announceBall(ball, tryReveal);
      } else {
        tryReveal(); // en los demás: mismo tiempo de revelado, pero sin voz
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
  const colors = ['#ff2d78', '#ffb800', '#19b376', '#2f7bff', '#7a3cff', '#ff5f3d'];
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
  // Lluvia discreta de emojis de fiesta
  const emojis = ['🎉', '🎊', '⭐', '🏆'];
  for (let i = 0; i < 8; i++) {
    const s = document.createElement('span');
    s.className = 'confetti-piece emoji';
    s.textContent = emojis[Math.floor(Math.random() * emojis.length)];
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

function letterClass(l) {
  return 'col-' + l;
}

// Escapar texto para insertarlo con innerHTML de forma segura.
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function avatarColor(name) {
  const colors = ['#ff2d78', '#2f7bff', '#19b376', '#ff9e00', '#7a3cff', '#0ea5e9'];
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 997;
  return colors[h % colors.length];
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

// Dirección principal para compartir: el dominio público si entramos por internet,
// o el nombre fácil (.local) en la red local.
function baseUrl() {
  if (!isLocalHost()) return location.origin;
  if (serverInfo && serverInfo.localName && serverInfo.port) {
    return `http://${serverInfo.localName}:${serverInfo.port}`;
  }
  return (serverInfo && serverInfo.urls && serverInfo.urls[0]) || '';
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
    box.innerHTML = qr.createImgTag(cell || 4, 4);
  } catch (e) {
    box.innerHTML = '';
  }
}

function syncCardsCalled() {
  const called = state.room ? state.room.calledNumbers || [] : [];
  // Solo se "ven" como cantados los números ya revelados y anunciados.
  state.cardsCalled = new Set(called.slice(0, state.revealedSeq));
}

function refreshMyRole() {
  if (!state.room || !socket.id) return;
  const me = state.room.players.find((p) => p.id === socket.id);
  if (me) { state.isHost = !!me.isHost; state.spectator = !!me.spectator; }
}

function render() {
  const r = state.room;
  if (!r) return;

  // Lobby
  if ($('view-lobby').classList.contains('active')) {
    $('lobbyCode').textContent = r.id;

    // Datos del panel de información (marca)
    $('lobbyInfoSala').textContent = r.id;
    const hostPlayer = r.players.find((p) => p.isHost);
    // El cantor no es un jugador: se muestra aparte.
    const roster = r.players.filter((p) => !p.isHost);
    $('lobbyInfoJugadores').textContent = roster.length;
    $('lobbyInfoDirige').textContent = hostPlayer ? hostPlayer.name : '—';
    $('lobbyCantorName').textContent = hostPlayer ? hostPlayer.name : '—';

    // Código QR para unirse sin escribir nada (solo lo ve el anfitrión)
    const base = baseUrl();
    if (base && state.isHost) {
      $('qrWrap').classList.remove('hidden');
      renderQR(`${base}/?room=${r.id}`, 'qrBox', 4);
      $('qrCodeText').textContent = r.id;
      // En red local ofrecemos la IP como alternativa; en la nube no tiene sentido.
      const alt = isLocalHost() ? ((serverInfo && serverInfo.urls && serverInfo.urls[0]) || '') : '';
      $('qrCaption').textContent = alt && alt !== base
        ? `Apunta con la cámara y entrarás directo · Si no carga: ${alt}`
        : 'Apunta con la cámara del celular y entrarás directo a la sala';
    } else {
      $('qrWrap').classList.add('hidden');
    }

    // Modo de juego: el cantor lo elige, los demás lo ven
    const mode = r.gameMode || 'linea-completa';
    const currentMode = MODES.find((m) => m.id === mode);
    $('modeInfo').textContent = currentMode ? `${currentMode.emoji} ${currentMode.name} — ${currentMode.desc}` : '';
    const sel = $('modeSelect');
    if (state.isHost) {
      sel.innerHTML = MODES.map((m) =>
        `<button type="button" class="mode-opt${m.id === mode ? ' active' : ''}" data-mode="${m.id}">
           <span class="mode-emoji">${m.emoji}</span>
           <span class="mode-name">${m.name}</span>
         </button>`).join('');
    } else {
      sel.innerHTML = `<div class="mode-current">${currentMode ? `${currentMode.emoji} ${currentMode.name}` : '—'}</div>`;
    }

    // Voz de la narración: la elige el cantor; solo suena en su dispositivo.
    const vId = voiceDir();
    const cv = voiceMeta(vId);
    const vsel = $('voiceSelect');
    if (state.isHost) {
      vsel.innerHTML = VOICES.map((v) =>
        `<button type="button" class="voice-opt${v.id === vId ? ' active' : ''}" data-voice="${v.id}">
           <span class="voice-top"><span class="voice-flag">${v.flag}</span><span class="voice-name">${v.name}</span></span>
           <span class="voice-desc">${v.desc}</span>
         </button>`).join('');
      $('btnVoiceTest').classList.remove('hidden');
      $('voiceInfo').textContent = `Elegida: ${cv.flag} ${cv.name} · ${cv.desc}`;
    } else {
      vsel.innerHTML = `<div class="mode-current">${cv.flag} ${cv.name} — ${cv.desc}</div>`;
      $('btnVoiceTest').classList.add('hidden');
      $('voiceInfo').textContent = 'La voz la elige el cantor.';
    }

    const list = $('playerList');
    list.innerHTML = '';
    if (!roster.length) {
      const empty = document.createElement('li');
      empty.className = 'empty-note';
      empty.textContent = 'Aún no hay jugadores. Comparte el código o el QR.';
      list.appendChild(empty);
    }
    roster.forEach((p) => {
      const li = document.createElement('li');
      const av = document.createElement('span');
      av.className = 'avatar';
      av.style.background = avatarColor(p.name);
      av.textContent = (p.name[0] || '?').toUpperCase();
      li.appendChild(av);
      const tag = document.createElement('span');
      tag.className = 'role-tag' + (p.isHost ? ' host' : '');
      tag.textContent = p.isHost ? 'CANTOR' : (p.spectator ? 'ESPECTADOR' : 'JUGADOR');
      li.appendChild(document.createTextNode(p.name + ' '));
      li.appendChild(tag);
      if (p.online === false) {
        const off = document.createElement('span');
        off.className = 'off-tag';
        off.textContent = 'desconectado';
        li.appendChild(off);
      }
      if (p.cardCount > 0) {
        const ct = document.createElement('span');
        ct.className = 'card-tag';
        ct.textContent = p.cardCount + ' cartón(es)';
        li.appendChild(ct);
      } else if (!p.spectator && (!p.isHost || !state.directOnly)) {
        const nt = document.createElement('span');
        nt.className = 'no-card-tag';
        nt.textContent = 'sin cartón';
        li.appendChild(nt);
      }
      // Solo el cantor: quitar de la sala a un jugador (p. ej. quien se fue sin
      // elegir cartones y está bloqueando el inicio).
      if (state.isHost && !p.isHost) {
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'kick-btn';
        rm.dataset.pid = p.pid || '';
        rm.dataset.name = p.name;
        rm.title = 'Quitar de la sala';
        rm.setAttribute('aria-label', 'Quitar a ' + p.name + ' de la sala');
        rm.textContent = '✕';
        li.appendChild(rm);
      }
      list.appendChild(li);
    });
    $('hostControls').classList.toggle('hidden', !state.isHost);
    $('waitingNote').classList.toggle('hidden', state.isHost);

    // El anfitrión puede jugar o solo dirigir
    const hostOnly = state.isHost && state.directOnly;
    $('cardsBox').classList.toggle('hidden', hostOnly);
    $('hostOnlyNote').classList.toggle('hidden', !hostOnly);
  }

  // Juego
  if ($('view-game').classList.contains('active')) {
    $('gameCode').textContent = r.id;
    const currentMode = MODES.find((m) => m.id === (r.gameMode || 'linea-completa'));
    const modeLabel = (currentMode || {}).name || '';
    const goals = MODE_GOALS_CLIENT[r.gameMode || 'linea-completa'] || [];
    const finalGoal = goals[goals.length - 1];
    const finished = !!(finalGoal && r.winners && r.winners[finalGoal]);
    $('gameStatus').textContent = finished
      ? '🏆 ¡Hay ganador!'
      : (r.state === 'playing' ? 'Partida en curso' : 'En pausa');

    // Cartel del modo de juego visible para el jugador
    if (currentMode) {
      $('gameModeEmoji').textContent = currentMode.emoji;
      $('gameModeName').textContent = currentMode.name;
      $('gameModeDesc').textContent = currentMode.desc;
    }
    $('calledCount').textContent = r.calledNumbers.length;

    renderWinnerStrip();

    // Panel del cantor
    const isCaller = state.isHost;
    $('gameLayout').classList.toggle('is-host', isCaller);
    $('callerPanel').classList.toggle('hidden', !isCaller);
    $('infoProgressText').textContent = `${r.calledNumbers.length} / 75`;
    $('infoProgressFill').style.width = `${(r.calledNumbers.length / 75) * 100}%`;
    $('infoRemainingCount').textContent = r.remaining;

    // Mini lista de jugadores en el panel de información (el cantor va aparte)
    const gameCantor = r.players.find((p) => p.isHost);
    $('infoCantorName').textContent = gameCantor ? gameCantor.name : '—';
    $('infoPlayers').innerHTML = r.players.filter((p) => !p.isHost).map((p) => {
      const off = p.online === false ? ' class="off"' : '';
      const cards = p.cardCount ? `<span class="ip-cards">${p.cardCount} 🎫</span>`
        : (p.spectator ? '<span class="ip-cards">👀</span>' : '');
      return `<li${off}><span class="dot" style="background:${avatarColor(p.name)}"></span>${esc(p.name)}${cards}</li>`;
    }).join('') || '<li class="ip-empty">Sin jugadores</li>';

    $('btnAuto').textContent = finished ? '🏆 ¡Hay ganador!' : (r.autoDraw ? '⏸ Detener sorteo' : '▶️ Sorteo automático');
    $('btnAuto').classList.toggle('auto-active', !!r.autoDraw && !finished);
    $('btnDraw').disabled = !!r.autoDraw || finished;
    $('btnAuto').disabled = finished;

    // Ritmo del sorteo
    document.querySelectorAll('.speed-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.speed === (r.autoSpeed || 'normal'));
    });

    // Últimas balotas (solo las ya reveladas)
    const recent = (r.calledNumbers || []).slice(0, state.revealedSeq).slice(-6);
    $('recentBalls').innerHTML = recent.length
      ? recent.map((n) => `<span class="recent-ball ${letterClass(letterFor(n))}">${letterFor(n)}${n}</span>`).join('')
      : '<span class="recent-empty">Aún no han salido balotas</span>';

    // Anfitrión que solo dirige: oculta sus cartones y muestra el panel de dirección
    const hostOnly = isCaller && state.directOnly;
    const isSpectator = !!state.spectator;
    $('playerPanel').classList.toggle('hidden', hostOnly || isSpectator);
    $('directingPanel').classList.toggle('hidden', !hostOnly);
    $('spectatorPanel').classList.toggle('hidden', !isSpectator);

    // Jugador sin cartones (se reincorporó tarde): puede elegirlos aquí mismo.
    const latePick = !state.directOnly && !isSpectator && state.cards.length === 0;
    $('latePick').classList.toggle('hidden', !latePick);

    // Estadísticas de la ronda (tiempo y balotas hasta ganar)
    $('roundStats').textContent = roundStatsLine();
    $('winStats').textContent = roundStatsLine();

    if (isCaller) {
      if (!state.spinning) {
        if (r.currentBall) {
          $('currentBallBig').innerHTML =
            `<div class="cb-letter ${letterClass(r.currentBall.letter)}">${r.currentBall.letter}</div>` +
            `<div class="cb-num">${r.currentBall.num}</div>`;
        } else {
          $('currentBallBig').innerHTML = `<div class="cb-letter">–</div>`;
        }
      }
    }

    // Banner del jugador
    if (!isCaller) {
      if (!state.spinning) {
        if (r.currentBall) {
          $('ballBanner').classList.remove('hidden');
          $('ballBannerLetter').textContent = r.currentBall.letter;
          $('ballBannerNum').textContent = r.currentBall.num;
        } else {
          $('ballBanner').classList.add('hidden');
        }
      }
    } else {
      $('ballBanner').classList.add('hidden');
    }

    renderCards();
  }
}

function renderWinnerStrip() {
  const r = state.room;
  const strip = $('winnerStrip');
  const w = r.winners || {};
  const entries = Object.entries(w).filter(([, v]) => v && v.name);
  if (!entries.length) {
    strip.classList.add('hidden');
    strip.innerHTML = '';
    return;
  }
  strip.classList.remove('hidden');
  let html = '';
  for (const [goal, v] of entries) {
    const meta = GOAL_META[goal] || { emoji: '🏆', label: goal };
    html += `<span class="win-chip ${goal}">${meta.emoji} ${meta.label}: <strong>${esc(v.name)}</strong></span>`;
  }
  strip.innerHTML = html;
}

function renderCards() {
  const area = $('cardsArea');
  area.innerHTML = '';
  const now = Date.now();
  for (const [k, t] of state.markedFlash) if (now - t > 800) state.markedFlash.delete(k);
  if (!state.cards.length) {
    if (state.directOnly && !state.isHost) {
      area.innerHTML =
        '<p style="opacity:.8;text-align:center;width:100%">Elegiste "solo dirigir": no tienes cartones en esta sala.</p>';
    } else {
      area.innerHTML =
        '<p style="opacity:.8;text-align:center;width:100%">Sin cartones. El cantor te los asignará al comenzar.</p>';
    }
    return;
  }
  const hl = state.winHighlight;
  const COLS = ['B', 'I', 'N', 'G', 'O'];
  state.cards.forEach((card, ci) => {
    const markedSet = state.marked[ci] || new Set();
    const el = document.createElement('div');
    el.className = 'bingo-card';
    let html = '<div class="bingo-card-header">';
    html += ['B', 'I', 'N', 'G', 'O']
      .map((l) => `<span class="b-letter ${l.toLowerCase()}">${l}</span>`)
      .join('');
    html += '</div><div class="bingo-grid">';
    card.cells.forEach((cell, idx) => {
      const classes = ['cell', 'c-' + COLS[idx % 5]];
      let txt;
      let extra = '';
      if (cell.free) {
        classes.push('free');
        txt = 'GRATIS';
        extra = ' style="font-size:11px"';
      } else {
        txt = cell.num;
        if (!state.cardsCalled.has(cell.num)) classes.push('uncalled');
      }
      if (markedSet.has(idx)) {
        classes.push('marked');
        const fk = ci + ':' + idx;
        const t = state.markedFlash.get(fk);
        if (t && now - t < 700) classes.push('mark-pop');
      }
      if (hl && hl.cardIndex === ci && hl.cells.has(idx)) classes.push('win-cell');
      html += `<div class="${classes.join(' ')}" data-card="${ci}" data-cell="${idx}"${extra}>${txt}</div>`;
    });
    html += '</div>';
    el.innerHTML = html;
    area.appendChild(el);
  });
}

// ---------------------------------------------------------------------------
// Eventos del servidor
// ---------------------------------------------------------------------------
socket.on('connect', () => {
  // Si hay una sesión guardada, volver a entrar automáticamente.
  let sess = null;
  try { sess = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); } catch (e) { /* nada */ }
  if (sess && sess.roomId && sess.key) {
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
      // Al reingresar, todas las balotas ya cantadas se consideran reveladas.
      state.revealedSeq = state.room ? state.room.ballSeq : 0;
      syncCardsCalled();
      saveSession();
      if (state.room) showView(state.room.state === 'lobby' ? 'lobby' : 'game');
      toast('✅ Estás de nuevo en tu sala.');
      render();
    });
  }
});

socket.on('disconnect', () => {
  toast('⚠️ Conexión perdida. Reconectando…');
});

socket.on('connect_error', () => {
  toast('⚠️ No se puede conectar al servidor. Reintentando…');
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
  const prevState = state.room ? state.room.state : null;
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
      $('cardsSaved').textContent = '';
      // Si venimos de una partida y conservamos los cartones ("otra ronda"),
      // avisamos de que no hace falta volver a elegirlos.
      if (prevState === 'playing' && state.cards.length > 0) {
        $('cardsSaved').textContent = '↺ Se conservan tus cartones para esta ronda.';
      }
      $('lobbyError').textContent = '';
      $('winOverlay').classList.add('hidden');
      $('historyModal').classList.add('hidden');
      $('confirmModal').classList.add('hidden');
      showView('lobby');
    } else {
      // Anuncio de bienvenida al empezar una partida nueva (solo en el dispositivo del cantor).
      if (!state.announcedStart && data.ballSeq === 0) {
        state.announcedStart = true;
        if (state.isHost) setTimeout(() => playIntroVoice(), 400);
      }
      showView('game');
    }
  }
  // Si empezó una ronda nueva, los contadores de balotas se reinician.
  if (data.ballSeq < state.revealedSeq) state.revealedSeq = data.ballSeq;
  if (data.ballSeq < state.lastBallSeq) state.lastBallSeq = data.ballSeq;
  if (!state.spinning) syncCardsCalled();
  render();
});

socket.on('yourCards', (data) => {
  const newMarked = (data.marked || []).map((arr) => new Set(arr));
  // Registrar las celdas recién marcadas para animarlas con un "pop".
  if (state.cards.length === newMarked.length) {
    newMarked.forEach((set, ci) => {
      const old = state.marked[ci] || new Set();
      set.forEach((idx) => {
        if (!old.has(idx)) state.markedFlash.set(ci + ':' + idx, Date.now());
      });
    });
  }
  state.cards = data.cards || [];
  state.marked = newMarked;
  if (state.room) state.room.calledNumbers = data.calledNumbers || [];
  // El resaltado del cartón ganador se conserva durante toda la ronda.
  if (!state.spinning) syncCardsCalled();
  render();
});

socket.on('ballDrawn', (data) => {
  if (data.ballSeq <= state.lastBallSeq) return;
  state.lastBallSeq = data.ballSeq;
  startBallSpin(data.ball, data.ballSeq);
});

socket.on('winHighlight', (data) => {
  state.winHighlight = { cardIndex: data.cardIndex, cells: new Set(data.cells) };
  render();
});

socket.on('winner', (data) => {
  const name = data.name;
  const win = GOAL_WIN[data.goal] || ['¡FELICIDADES!', 'ha ganado 🎉'];
  $('winTitle').textContent = win[0];
  $('winName').textContent = `¡${name}!`;
  $('winText').textContent = win[1];
  $('winOverlay').classList.remove('hidden');
  fanfare();
  // La voz también suena solo en el dispositivo del cantor.
  if (state.isHost) speak(`¡Felicitaciones! ¡Ganó ${name}!`);
  celebrate();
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
  $('createSection').classList.remove('hidden');
  $('createSection').scrollIntoView({ behavior: 'smooth', block: 'center' });
});

$('btnCreate').addEventListener('click', () => {
  const name = readName();
  localStorage.setItem('bingoName', name);
  clearSession();
  let savedVoice = 'salome';
  try { savedVoice = localStorage.getItem('bingoVoice') || 'salome'; } catch (e) { /* nada */ }
  socket.emit('createRoom', { name, play: createRole, voice: savedVoice }, (resp) => {
    if (!resp.ok) return ($('homeError').textContent = resp.error);
    $('homeError').textContent = '';
    state.roomId = resp.roomId;
    state.playerKey = resp.key;
    state.isHost = true;
    state.directOnly = !createRole;
    state.spectator = false;
    state.name = name;
    saveSession();
    showView('lobby');
    render();
  });
});

$('btnJoin').addEventListener('click', () => {
  const code = $('codeInput').value.trim().toUpperCase();
  const name = readName();
  localStorage.setItem('bingoName', name);
  if (!code) return ($('homeError').textContent = 'Escribe el código de la sala.');
  clearSession();
  socket.emit('joinRoom', { roomId: code, name }, (resp) => {
    if (!resp.ok) return ($('homeError').textContent = resp.error);
    $('homeError').textContent = '';
    state.roomId = resp.roomId;
    state.playerKey = resp.key;
    state.isHost = false;
    state.directOnly = false;
    state.spectator = !!resp.spectator;
    state.name = name;
    saveSession();
    // Si la partida ya estaba en curso (espectador), ir directo a la vista de juego.
    showView(state.room && state.room.state === 'playing' ? 'game' : 'lobby');
    if (state.spectator) toast('👀 Entraste como espectador: la partida ya había empezado.');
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
$('btnLeave').addEventListener('click', leaveRoomNow);
// Salir también desde la partida (si no, un jugador reenganchado a una partida
// en curso quedaba atrapado en la vista de juego sin forma de crear otra sala).
$('btnLeaveGame').addEventListener('click', () => {
  const msg = state.isHost
    ? '¿Salir de la sala? Si eres el cantor, el rol pasará a otro jugador.'
    : '¿Salir de la sala?';
  if (window.confirm(msg)) leaveRoomNow();
});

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

function updateCardCount() {
  $('cardCountValue').textContent = myCardCount;
  $('lateCardCountValue').textContent = myCardCount;
}

function handleCountClick(e) {
  const btn = e.target.closest('.count-btn');
  if (!btn) return;
  myCardCount = Math.min(4, Math.max(1, myCardCount + Number(btn.dataset.delta)));
  updateCardCount();
}
$('cardCount').addEventListener('click', handleCountClick);
$('lateCardCount').addEventListener('click', handleCountClick);

$('btnSetCards').addEventListener('click', () => {
  socket.emit('setCards', { count: myCardCount }, (resp) => {
    if (!resp.ok) return ($('lobbyError').textContent = resp.error);
    $('lobbyError').textContent = '';
    $('cardsSaved').textContent = `✓ Listo: ${myCardCount} cartón(es) guardados.`;
  });
});

$('btnLateSetCards').addEventListener('click', () => {
  socket.emit('setCards', { count: myCardCount }, (resp) => {
    if (!resp.ok) return toast(resp.error);
    toast('✅ ¡Cartones listos! Busca tus números.');
  });
});

$('btnStart').addEventListener('click', () => {
  socket.emit('startGame', {}, (resp) => {
    if (!resp.ok) {
      let msg = resp.error || '';
      if (Array.isArray(resp.missing) && resp.missing.length) {
        if (state.name && resp.missing.includes(state.name)) {
          msg = 'Te falta elegir tus cartones: escoge cuántos quieres y pulsa «Guardar cartones».';
        } else {
          msg += ' Si alguien ya no está jugando, quítalo con la ✕ junto a su nombre.';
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
    try { localStorage.setItem('bingoVoice', btn.dataset.voice); } catch (err) { /* nada */ }
    previewVoice(); // que el cantor escuche cómo suena la voz elegida
  });
});

$('btnVoiceTest').addEventListener('click', previewVoice);

$('btnDraw').addEventListener('click', () => {
  // Evita que un doble clic sortee dos balotas y se pierda la voz/animación de la primera.
  if (state.spinning || state.drawPending) return;
  state.drawPending = true;
  socket.emit('drawBall', {}, (resp) => {
    state.drawPending = false;
    if (!resp.ok) toast(resp.error);
  });
  // Si la respuesta se pierde (corte de red), no dejar el botón bloqueado.
  setTimeout(() => { state.drawPending = false; }, 3000);
});

$('btnAuto').addEventListener('click', () => {
  socket.emit('toggleAutoDraw', {}, (resp) => {
    if (!resp.ok) toast(resp.error);
  });
});

$('speedSelect').addEventListener('click', (e) => {
  const btn = e.target.closest('.speed-btn');
  if (!btn) return;
  socket.emit('setAutoSpeed', { speed: btn.dataset.speed }, (resp) => {
    if (!resp.ok) toast(resp.error);
  });
});

$('btnReset').addEventListener('click', () => {
  $('confirmModal').classList.remove('hidden');
});

$('btnConfirmCancel').addEventListener('click', () => $('confirmModal').classList.add('hidden'));
// "Elegir cartones de nuevo": reinicio completo (como antes).
$('btnConfirmOk').addEventListener('click', () => {
  $('confirmModal').classList.add('hidden');
  socket.emit('resetGame', {}, (resp) => {
    if (resp && !resp.ok) toast(resp.error || 'No se pudo reiniciar la ronda');
  });
});
// "Otra ronda con los mismos cartones": se conservan los cartones de todos.
$('btnConfirmKeep').addEventListener('click', () => {
  $('confirmModal').classList.add('hidden');
  socket.emit('resetGame', { keepCards: true }, (resp) => {
    if (!resp || !resp.ok) return toast((resp && resp.error) || 'No se pudo reiniciar la ronda');
    toast('🔁 Nueva ronda con los mismos cartones');
  });
});

$('btnClaim').addEventListener('click', () => {
  socket.emit('claimBingo', {}, (resp) => {
    if (!resp.ok) toast(resp.error);
  });
});

$('cardsArea').addEventListener('click', (e) => {
  const cell = e.target.closest('.cell');
  if (!cell || !state.room) return;
  const ci = Number(cell.dataset.card);
  const idx = Number(cell.dataset.cell);
  const c = state.cards[ci]?.cells[idx];
  if (!c || c.free) return;
  if (!state.cardsCalled.has(c.num)) return toast('Ese número todavía no ha salido.');
  socket.emit('markCell', { cardIndex: ci, cellIndex: idx }, (resp) => {
    if (!resp.ok) toast(resp.error);
  });
});

// Historial
$('btnHistory').addEventListener('click', () => {
  const r = state.room;
  const list = $('historyList');
  list.innerHTML = '';
  // Solo se muestran las balotas ya reveladas (sin arruinar el sorteo en curso).
  (r?.calledNumbers || []).slice(0, state.revealedSeq).forEach((n) => {
    const chip = document.createElement('div');
    chip.className = 'chip';
    const letter = letterFor(n);
    chip.innerHTML = `<span class="h-letter ${letterClass(letter)}">${letter}</span><span class="h-num">${n}</span>`;
    list.appendChild(chip);
  });
  $('historyModal').classList.remove('hidden');
});
$('btnHistoryClose').addEventListener('click', () => $('historyModal').classList.add('hidden'));
$('btnWinClose').addEventListener('click', () => $('winOverlay').classList.add('hidden'));

// Cerrar overlays tocando fuera de la tarjeta
['winOverlay', 'historyModal', 'confirmModal'].forEach((id) => {
  $(id).addEventListener('click', (e) => {
    if (e.target === $(id)) $(id).classList.add('hidden');
  });
});

// Desbloquear audio/voz con el primer toque (importante en iOS/Android)
document.addEventListener('pointerdown', () => {
  try { ensureAudio(); unlockVoiceAudio(); } catch (e) { /* nada */ }
}, { once: true });

// Inicial
$('nameInput').value = localStorage.getItem('bingoName') || '';
updateCardCount();

// Si se abrió desde un enlace o QR con ?room=XXXX, rellenar el código solo.
const urlParams = new URLSearchParams(location.search);
const roomParam = (urlParams.get('room') || '').trim().toUpperCase();
if (roomParam) $('codeInput').value = roomParam;

// Obtener las direcciones del servidor para mostrar el QR y la sugerencia.
fetch('/info')
  .then((r) => r.json())
  .then((info) => {
    serverInfo = info;
    const base = baseUrl();
    // El texto del QR de portada depende de si estamos en red local o en internet.
    const qrNet = $('qrNetText');
    if (qrNet) {
      qrNet.textContent = isLocalHost()
        ? '📶 Accede desde otros dispositivos en la misma red local.'
        : '🌐 Ábrelo en cualquier dispositivo — funciona por internet.';
    }
    const hint = $('serverHint');
    if (base) {
      if (isLocalHost()) {
        const alt = (info.urls && info.urls[0] && info.urls[0] !== base) ? ` · o ${info.urls[0]}` : '';
        hint.textContent = `📱 Otros dispositivos: ${base}${alt}`;
      } else {
        hint.textContent = `📱 Comparte este enlace: ${base}`;
      }
      hint.classList.remove('hidden');
    }
    // QR en la portada para abrir el bingo en otro dispositivo
    if (base) {
      $('qrHomeWrap').classList.remove('hidden');
      renderQR(`${base}/`, 'qrHomeBox', 3);
    }
    render();
  })
  .catch(() => { /* sin información del servidor */ });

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
  const badge = $('chatBadge'); if (badge) { badge.classList.add('hidden'); badge.textContent = ''; }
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
  const b = $('chatBadge');
  if (!b) return;
  b.textContent = chatUnread > 9 ? '9+' : String(chatUnread);
  b.classList.toggle('hidden', chatUnread === 0);
}

function setChatOpen(open) {
  chatOpen = !!open;
  $('chatPanel').classList.toggle('hidden', !chatOpen);
  if (chatOpen) {
    chatUnread = 0;
    updateChatBadge();
    renderChat();
    setTimeout(() => { try { $('chatInput').focus(); } catch (e) { /* nada */ } }, 50);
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

$('btnChat').addEventListener('click', () => setChatOpen(!chatOpen));
$('btnChatClose').addEventListener('click', () => setChatOpen(false));
$('chatForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const inp = $('chatInput');
  const t = inp.value.trim();
  if (!t) return;
  inp.value = '';
  sendChat(t);
});
document.querySelectorAll('.react-btn').forEach((b) => b.addEventListener('click', () => sendChat(b.dataset.react)));

// ---------------------------------------------------------------------------
// Estadísticas de ronda: duración y balotas hasta ganar
// ---------------------------------------------------------------------------
function fmtDur(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}
function roundStatsLine() {
  const r = state.room;
  if (!r || !r.roundStartedAt) return '';
  const ended = r.roundEndedAt || 0;
  const dur = (ended || Date.now()) - r.roundStartedAt;
  const balls = (r.calledNumbers || []).length;
  return ended ? `🏁 ${fmtDur(dur)} · ${balls} balota${balls === 1 ? '' : 's'}` : `⏱ ${fmtDur(dur)}`;
}
setInterval(() => {
  if (!state.room || !state.room.roundStartedAt || state.room.roundEndedAt) return;
  if (!$('view-game').classList.contains('active')) return;
  const el = $('roundStats');
  if (el) el.textContent = roundStatsLine();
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
// Atajos de teclado (cantor): Espacio = sacar bolota, A = auto, Esc = cerrar
// ---------------------------------------------------------------------------
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    $('winOverlay').classList.add('hidden');
    $('historyModal').classList.add('hidden');
    $('confirmModal').classList.add('hidden');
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
