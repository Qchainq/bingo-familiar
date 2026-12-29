// La TV: muestra la sala en grande y canta las balotas. No juega ni dirige; eso se hace desde
// los celulares. Va aparte de app.js, y se compila para Chrome 63, porque los navegadores de
// TV son viejos: aquí nada de funciones más nuevas (flatMap, Object.fromEntries, matchAll…).
import {
  AVATAR_COLORS, GOAL_LABEL, GOAL_WIN, LETTERS, MODES, MODE_GOALS, SPIN_MS,
  baseUrl, esc, letterFor, modeOf, patternSvg, pesos, roomUrl,
} from './comun/juego.js';
import { draw } from './comun/dibujos.js';
import { followRoom } from './comun/estado.js';
import { keepAwakeWhile, requestWakeLock } from './comun/pantalla.js';
import {
  announceAlmost, announceBall, announceStart, announceWin, audioCtx, chime, fanfare, fetchBall,
  hush, prefetchVoice, setupVoice, singing, sings, wakeAudio, warmVoice,
} from './comun/voz.js';

const $ = (id) => document.getElementById(id);
const socket = io({ transports: ['websocket', 'polling'], tryAllTransports: true, autoConnect: false, auth: { changes: true } });

const state = {
  room: null, // último estado de la sala
  spinning: false,
  lastBallSeq: 0, // última balota que mandó el servidor
  revealedSeq: 0, // hasta cuál ya cayó en el tablero
  fresh: true, // recién conectada: lo que ya pasó se muestra de una vez, sin repetirlo
  announcedStart: false,
  win: null, // premio que se está celebrando: { goal, prize }
};

let started = false; // ya presionaron OK
const voiceOn = () => !!audioCtx && audioCtx.state === 'running';
setupVoice(state, () => (voiceOn() ? 'voz' : 'silencio'));
keepAwakeWhile(() => started);

// ---------------------------------------------------------------------------
// Empezar y conectarse
// ---------------------------------------------------------------------------
function goFullscreen() {
  const page = document.documentElement;
  const ask = page.requestFullscreen || page.webkitRequestFullscreen;
  if (!ask || document.fullscreenElement || document.webkitFullscreenElement) return;
  try {
    const p = ask.call(page);
    if (p && p.catch) p.catch(() => { /* no se dejó: se ve igual, con la barra del navegador */ });
  } catch (e) { /* nada */ }
}

// Cualquier toque sirve (OK del control, clic, mando con puntero): la primera vez empieza y,
// después, vuelve a pantalla completa y reactiva el sonido si la TV lo había callado.
function pressed() {
  goFullscreen();
  wakeAudio();
  requestWakeLock();
  if (started) return;
  started = true;
  document.body.classList.add('started');
  $('go').textContent = 'Abriendo la sala…';
  // Se espera un momento a que arranque el audio, para saber si esta TV puede cantar.
  const limit = Date.now() + 1200;
  const wait = setInterval(() => {
    if (!voiceOn() && Date.now() < limit) return;
    clearInterval(wait);
    socket.connect();
  }, 50);
}
document.addEventListener('click', pressed);
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  e.preventDefault(); // si no, el botón enfocado además haría clic
  pressed();
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !started) return;
  wakeAudio();
  requestWakeLock();
});

const SESSION = 'bingoTV';
function readSession() {
  try { return JSON.parse(localStorage.getItem(SESSION) || 'null') || {}; } catch (e) { return {}; }
}
function saveSession(roomId, key) {
  try { localStorage.setItem(SESSION, JSON.stringify({ roomId, key })); } catch (e) { /* nada */ }
}

let toldVoice = false;
socket.on('connect', () => {
  alertText('');
  state.fresh = true;
  toldVoice = voiceOn();
  // Vuelve a la sala que tenía; si ya no existe, el servidor le abre una nueva.
  const { roomId, key } = readSession();
  socket.emit('openScreen', { roomId, key, voice: toldVoice }, (resp) => {
    if (resp.ok) saveSession(resp.roomId, resp.key);
    else alertText(resp.error);
  });
});
socket.on('screenRoom', (data) => { // el cantor la conectó a su sala (o la quitó de ella)
  state.fresh = true;
  saveSession(data.roomId, data.key);
});
socket.on('disconnect', () => alertText('Se perdió la conexión. Reconectando…'));
socket.on('connect_error', () => alertText('No hay conexión con el juego. Reintentando…'));

// Si la TV se queda sin sonido, el celular del cantor vuelve a cantar; y al revés.
setInterval(() => {
  if (!started) return;
  if (!voiceOn()) wakeAudio();
  requestWakeLock();
  if (voiceOn() === toldVoice || !socket.connected) return;
  toldVoice = voiceOn();
  socket.emit('screenVoice', { voice: toldVoice });
}, 4000);

function alertText(text) {
  $('alert').textContent = text;
  $('alert').className = text ? 'alert on' : 'alert';
}

// ---------------------------------------------------------------------------
// Lo que pasa en la sala
// ---------------------------------------------------------------------------
const goalsOf = (r) => MODE_GOALS[modeOf(r).id];
const currentGoal = (r) => goalsOf(r).find((g) => !r.winners[g]) || null;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// Recién conectada o cambiada de sala: se pone al día sin repetir balotas, premios ni frases.
function catchUp(r) {
  stopSpin();
  hush();
  state.lastBallSeq = r.ballSeq;
  state.revealedSeq = r.ballSeq;
  state.announcedStart = r.ballSeq > 0;
  const last = goalsOf(r)[goalsOf(r).length - 1];
  state.win = r.winners[last] ? { goal: last, prize: r.winners[last] } : null;
  state.fresh = false;
  if (r.ballSeq > 0 && sings()) prefetchVoice();
}

followRoom(socket, (r) => {
  const other = !state.room || state.room.id !== r.id;
  state.room = r;
  if (state.fresh || other) catchUp(r);
  warmVoice();
  if (r.state === 'lobby') {
    stopSpin();
    Object.assign(state, { lastBallSeq: 0, revealedSeq: 0, announcedStart: false, win: null });
    if (r.restarting) return; // "Otra ronda": la partida sigue enseguida
  } else if (!state.announcedStart) {
    state.announcedStart = true;
    if (sings()) announceStart();
  }
  // En pausa ya no viene otra balota: el aviso que esperaba turno se puede decir.
  if (r.state === 'playing' && !r.autoDraw && singing.until) {
    singing.until = 0;
    if (singing.almost && sings()) announceAlmost();
  }
  render();
});

socket.on('ballDrawn', (data) => {
  if (data.ballSeq <= state.lastBallSeq) return;
  state.lastBallSeq = data.ballSeq;
  state.win = null; // sigue el juego
  render();
  singing.until = data.nextIn ? Date.now() + data.nextIn + SPIN_MS : 0;
  if (sings()) fetchBall(data.ball.num).catch(() => { /* se intenta al cantarla */ });
  spin(data.ball, data.ballSeq);
});

socket.on('almost', (data) => {
  if (!state.room) return;
  if (state.room.near.indexOf(data.pid) < 0) state.room.near.push(data.pid);
  if (sings()) announceAlmost();
  render();
});

socket.on('winner', function celebrate(data) {
  if (state.spinning) return void setTimeout(() => celebrate(data), 200); // que primero caiga la balota
  const { goal } = data;
  state.win = { goal, prize: data };
  fanfare();
  if (sings()) announceWin(goal, data.names);
  render();
  // El premio intermedio se quita con la próxima balota; si las sacan a mano, al rato.
  clearTimeout(celebrate.timer);
  celebrate.timer = setTimeout(() => {
    if (!state.win || state.win.goal !== goal || !state.room || !currentGoal(state.room)) return;
    state.win = null;
    render();
  }, 12000);
});

// --- La balota gira y cae, al mismo tiempo que en los celulares ---
let spinTimer = null;
function stopSpin() {
  clearInterval(spinTimer);
  state.spinning = false;
}
function spin(ball, seq) {
  stopSpin();
  state.spinning = true;
  const until = Date.now() + SPIN_MS;
  spinTimer = setInterval(() => {
    if (Date.now() < until) {
      const n = 1 + Math.floor(Math.random() * 75);
      return paintNow(letterFor(n), n, 'spin');
    }
    stopSpin();
    state.revealedSeq = seq;
    paintNow(ball.letter, ball.num, 'land');
    renderGame(true);
    chime();
    if (sings()) announceBall(ball);
  }, 75);
}

// ---------------------------------------------------------------------------
// Pantallas
// ---------------------------------------------------------------------------
function show(id) {
  ['s1', 's2', 's3', 's4'].forEach((s) => $(s).classList.toggle('on', s === id));
}
function setHtml(id, html) { // rehacer lo que no cambió reiniciaría sus animaciones
  const el = $(id);
  if (el.lastHtml === html) return;
  el.lastHtml = html;
  el.innerHTML = html;
}
function setText(id, text) { if ($(id).textContent !== text) $(id).textContent = text; }

function render() {
  const r = state.room;
  if (!r) return;
  clearInterval(cardTimer);
  if (r.state === 'lobby') {
    renderLobby(r);
    show('s2');
  } else if (state.win) {
    renderWin(r);
    show('s4');
  } else {
    renderGame();
    show('s3');
  }
}

const ballHtml = (n, cls = '') => `<span class="ball c-${letterFor(n)} ${cls}"><b>${n}</b></span>`;
const faceHtml = (r, p, cup = true) => {
  const color = AVATAR_COLORS[r.players.indexOf(p) % AVATAR_COLORS.length];
  return `<span class="avatar" style="background:${color}">${esc((p.name[0] || '?').toUpperCase())}`
    + `${cup && p.wins ? `<i class="cup">${draw('🏆')}${p.wins}</i>` : ''}</span>`;
};
const hostOf = (r) => r.players.find((p) => p.isHost);
// Apostando: la cuenta de alguien, y si le alcanza para la próxima ronda.
const moneyOf = (r, pid) => (r.pot ? r.pot.people.find((x) => x.pid === pid) : null);
const payNote = (r, p, x) => {
  if (r.pot.closing) return ['con', pesos(x.balance + x.sent)];
  if (x.resting) return ['', 'Descansa'];
  return x.balance >= r.pot.price * (r.cardsPerPlayer || p.cardCount || 1) ? ['', pesos(x.balance)] : ['wait', 'Falta su plata'];
};
const patternOf = (r, goal) => patternSvg(MODES.find((m) => m.id === goal) || modeOf(r));

// --- Sala de espera ---
const LOBBY_MAX = 21; // 3 filas de 7
let seen = {}; // para animar solo a quien acaba de llegar
function renderLobby(r) {
  const base = baseUrl(info);
  setText('code', r.id);
  if (base) {
    setText('url', base.replace(/^https?:\/\//, ''));
    renderQr(roomUrl(base, r.id));
  }
  renderPay(r);
  const all = r.players;
  $('s2').classList.toggle('vacia', !all.length);
  setHtml('famT', all.length ? `Ya están aquí<span>${plural(all.length, 'jugador', 'jugadores')}</span>` : 'Todavía no ha entrado nadie');
  const extra = all.length > LOBBY_MAX ? all.length - LOBBY_MAX + 1 : 0;
  const before = seen;
  seen = {};
  $('fam').className = `fam${all.length > 14 ? ' muchos lleno' : all.length > 10 ? ' muchos' : ''}`;
  setHtml('fam', all.slice(0, extra ? LOBBY_MAX - 1 : LOBBY_MAX).map((p) => {
    seen[p.pid] = true;
    const money = r.pot && (r.pot.on || r.pot.closing) && !p.directOnly && moneyOf(r, p.pid);
    const [cls, note] = !p.online ? ['off', 'Sin conexión']
      : money ? payNote(r, p, money) : p.directOnly ? ['', 'Dirige'] : p.cardCount ? ['', plural(p.cardCount, 'cartón', 'cartones')] : ['wait', 'Eligiendo…'];
    return `<li data-pid="${esc(p.pid)}" class="${cls}${before[p.pid] ? '' : ' in'}">${faceHtml(r, p)}<b>${esc(p.name)}</b><small>${note}</small></li>`;
  }).join('') + (extra ? `<li><span class="avatar mas">+${extra}</span><b>más</b></li>` : ''));
  const host = hostOf(r);
  const closing = r.pot && r.pot.closing;
  const bet = r.pot && r.pot.on ? `Cada cartón vale ${pesos(r.pot.price)}. ` : '';
  setHtml('foot', all.length
    ? `${patternSvg(modeOf(r))}<div>${closing ? 'Cuentas claras' : `Se juega: ${modeOf(r).name}`}<em>${closing ? 'Cada quien ve en su celular cuánto le toca.' : host ? `${bet}${esc(host.name)} ${bet ? 'comienza' : 'dirige y comienza el juego'} desde su celular.` : bet}</em></div>`
    : `<div>¿Ya tienen una sala en el celular?<em>Quien dirige toca «Mostrar en una TV» y escribe ${r.id}.</em></div>`);
}

// Apostando: el QR de Bre-B para pasarle la plata a quien la guarda, si lo subió.
let pay = { id: '', image: '', at: 0 };
function renderPay(r) {
  const qr = r.pot && r.pot.on && !r.pot.closing ? r.pot.qr : null;
  if (!qr) pay = { id: '', image: '', at: 0 };
  else if (qr.id !== pay.id) pay = { id: qr.id, image: '', at: 0 };
  if (qr && qr.ready && !pay.image && Date.now() - pay.at > 5000) {
    pay.at = Date.now();
    socket.emit('getPotQr', {}, (resp) => {
      if (!resp || !resp.ok || resp.id !== pay.id) return;
      pay.image = resp.image;
      if (state.room) renderPay(state.room);
    });
  }
  $('s2').classList.toggle('con-pay', !!pay.image);
  if (!pay.image) return;
  const keeper = r.pot.people.find((x) => x.pid === r.pot.keeper);
  setHtml('payTo', `Para apostar<b>Pásale a ${esc(keeper ? keeper.name : '')}</b><small>Con la app de tu banco</small>`);
  if ($('payQr').getAttribute('src') !== pay.image) $('payQr').src = pay.image;
}

let qrUrl = '';
function renderQr(url) {
  if (url === qrUrl || typeof qrcode === 'undefined') return;
  const qr = qrcode(0, 'M');
  qr.addData(url);
  qr.make();
  $('qr').innerHTML = qr.createImgTag(8, 0, 'Código QR para entrar');
  qrUrl = url;
}

// --- Partida ---
function paintNow(letter, num, cls = '') {
  setHtml('now', '<span class="ball"><i></i><b></b></span>');
  const el = $('now').firstChild;
  el.className = `ball c-${letter} ${cls}`;
  el.firstChild.textContent = letter;
  el.lastChild.textContent = num;
}

function renderGame(dropped) {
  const r = state.room;
  const called = r.calledNumbers.slice(0, state.revealedSeq);
  const last = called[called.length - 1];
  if (!state.spinning && !dropped) {
    if (last) paintNow(letterFor(last), last);
    else setHtml('now', '<span class="ball empty"><b>?</b></span>');
  }
  setText('cnt', String(called.length));
  setText('gameRoom', `Sala ${r.id}`);
  const prev = called.slice(-8, -1).reverse();
  setHtml('prev', called.length < 2 ? `<em>${called.length ? 'Antes no hay ninguna: esta es la primera.' : r.autoDraw ? 'Ya sale la primera balota…' : 'Aún no sale la primera balota.'}</em>`
    : `<em>Antes</em>${prev.map((n) => ballHtml(n)).join('')}`);
  renderGoal(r);
  renderTable(r);
  // El tablero: cada balota cantada cae en su hueco.
  setHtml('tray', LETTERS.map((l, c) => `<span class="l c-${l}">${l}</span>${ALL_15.map((k) => {
    const n = c * 15 + k;
    if (called.indexOf(n) < 0) return `<span class="hole">${n}</span>`;
    return ballHtml(n, n === last ? (dropped ? 'last drop' : 'last') : '');
  }).join('')}`).join(''));
}
const ALL_15 = Array.from({ length: 15 }, (_, k) => k + 1);

// Qué se está jugando o, si a alguien le falta uno, a quién.
function renderGoal(r) {
  const goals = goalsOf(r);
  const goal = currentGoal(r) || goals[goals.length - 1];
  const names = r.players.filter((p) => r.near.indexOf(p.pid) >= 0).map((p) => p.name);
  const label = GOAL_LABEL[goal];
  let hot = '';
  if (names.length === 1) hot = `¡A ${names[0]} le falta 1!`;
  else if (names.length === 2) hot = `¡A ${names[0]} y a ${names[1]} les falta 1!`;
  if (names.length > 2 || hot.length > 36) hot = `¡A ${names.length} les falta 1!`;
  const won = r.winners[goals[0]];
  const wonText = goals.length > 1 && won && `La ${GOAL_LABEL[goals[0]].toLowerCase()} la ${won.names.length > 1 ? 'ganaron' : 'ganó'} ${won.name}.`;
  const prize = r.pot && r.pot.round && r.pot.round.prizes ? r.pot.round.prizes[goal] : 0; // apostando, cuánto se lleva
  setText('g1', hot ? `Se juega: ${label}${prize ? ` por ${pesos(prize)}` : ''}`
    : wonText ? `${wonText.length > 34 ? 'La línea ya tiene ganador.' : wonText} Ahora se juega:`
      : goals.length > 1 ? 'Primero se juega:' : 'Se juega:');
  setHtml('g2', hot ? esc(hot) : `${label}${prize ? ` <span class="plata">${pesos(prize)}</span>` : ''}`);
  $('g2').className = hot.length > 29 ? 'chico' : hot.length > 22 || (prize && !hot) ? 'medio' : '';
  for (const size of ['medio', 'chico']) if ($('g2').scrollWidth > $('g2').clientWidth) $('g2').className = size; // un nombre ancho no se monta sobre la cuenta
  $('game').classList.toggle('hot', !!hot);
  setHtml('pat', patternOf(r, goal));
}

// Quiénes juegan. Caben 8; si hay más, van primero los que están por ganar y al final "+6".
function renderTable(r) {
  const near = (p) => r.near.indexOf(p.pid) >= 0;
  let who = r.players.filter((p) => !p.directOnly && !p.spectator);
  const extra = who.length > 8 ? who.length - 7 : 0;
  if (extra) who = who.filter(near).concat(who.filter((p) => !near(p))).slice(0, 7);
  setHtml('table', who.map((p) => `<li data-pid="${esc(p.pid)}" class="${near(p) ? 'near' : ''}${p.online ? '' : ' off'}">`
    + `${faceHtml(r, p)}<b>${near(p) ? '¡Falta 1!' : esc(p.name)}</b></li>`).join('')
    + (extra ? `<li><span class="avatar mas">+${extra}</span><b>más</b></li>` : ''));
}

// --- Ganador ---
let cardTimer = null;
function renderWin(r) {
  const { goal, prize } = state.win;
  const tie = prize.names.length > 1;
  const who = `${tie ? '¡Ganaron' : '¡Ganó'} ${prize.name}!`;
  setText('who', who);
  $('who').className = who.length > 45 ? 'enorme' : who.length > 24 ? 'muy-largo' : who.length > 15 ? 'largo' : '';
  // Apostando: cuánto se lleva. Es lo más importante, y toma el sitio de las balotas de adorno.
  const round = r.pot && r.pot.round;
  const paid = round && round.paid[goal] ? Math.floor(round.prizes[goal] / Object.keys(round.paid[goal]).length) : 0;
  $('s4').classList.toggle('paid', !!paid);
  setHtml('more', paid ? `+${pesos(paid)}${tie ? '<small>cada uno</small>' : ''}` : '');
  // Con qué número lo completó: el último que salió de los de su jugada.
  const hitOf = (card) => {
    const nums = card.cells.map((i) => card.nums[i]);
    return r.calledNumbers.filter((n) => nums.indexOf(n) >= 0).pop();
  };
  const verb = GOAL_WIN[goal][tie ? 2 : 1];
  const hit = hitOf(prize.cards[0]);
  setText('how', `${verb[0].toUpperCase()}${verb.slice(1)} ${tie ? `en la balota ${r.ballSeq}` : `con ${letterFor(hit)} ${hit}, en la balota ${r.calledNumbers.indexOf(hit) + 1}`}.`);

  // Con empate se van turnando los cartones de los ganadores.
  let turn = 0;
  const paintCard = () => {
    const card = prize.cards[turn % prize.cards.length];
    turn++;
    setHtml('card', cardHtml(card, hitOf(card)));
    setText('whose', tie ? `Cartón de ${card.name}` : '');
  };
  paintCard();
  if (tie) cardTimer = setInterval(paintCard, 3500);

  const board = r.players.filter((p) => p.wins).sort((a, b) => b.wins - a.wins);
  const prizes = board.reduce((n, p) => n + p.wins, 0);
  setHtml('rank', prizes < 2 && !paid ? '' : board.slice(0, 3).map((p) => {
    const money = paid && moneyOf(r, p.pid);
    return `<li data-pid="${esc(p.pid)}">${faceHtml(r, p, false)}<div><b>${esc(p.name)}</b><small>${money ? `Saldo ${pesos(money.balance)}` : plural(p.wins, 'premio', 'premios')}</small></div></li>`;
  }).join(''));
  const following = currentGoal(r);
  const host = hostOf(r);
  setText('next', following ? `Ya sigue el otro premio: ${GOAL_LABEL[following]}.` : host ? `${host.name} empieza la otra ronda desde su celular.` : '');
  confetti();
}

function cardHtml(card, hit) {
  return `<div class="h">${LETTERS.map((l) => `<b class="c-${l}">${l}</b>`).join('')}</div><div class="g">${card.nums.map((n, i) => {
    if (!n) return `<span class="f">${draw('★')}</span>`;
    return `<span class="${card.cells.indexOf(i) >= 0 ? 'm' : ''}${n === hit ? ' hit' : ''}">${n}</span>`;
  }).join('')}</div>`;
}

function confetti() {
  if (document.querySelector('.conf')) return;
  const colors = ['#dc2f45', '#0a8055', '#2160dd', '#9a2cae', '#fff', '#e2255a'];
  for (let i = 0; i < 34; i++) {
    const el = document.createElement('i');
    el.className = 'conf';
    el.style.left = `${(i * 37) % 100}%`;
    el.style.background = colors[i % 6];
    el.style.animationDuration = `${4 + ((i * 7) % 30) / 10}s`;
    el.style.animationDelay = `${-((i * 13) % 60) / 10}s`;
    $('s4').insertBefore(el, $('s4').firstChild);
  }
}

// --- Reacciones: salen de quien las mandó ---
socket.on('reaction', (data) => {
  const scene = document.querySelector('.scene.on .safe');
  if (!state.room || document.querySelectorAll('.fly').length > 9) return;
  const box = scene.getBoundingClientRect();
  const from = [].filter.call(scene.querySelectorAll('[data-pid]'), (li) => li.dataset.pid === data.pid)[0];
  const el = document.createElement('div');
  el.className = 'fly';
  el.innerHTML = `<b>${draw(esc(data.emoji))}</b><span>${esc(data.name)}</span>`;
  scene.appendChild(el);
  const at = from ? from.getBoundingClientRect() : { left: box.left + box.width * (0.55 + Math.random() * 0.3), width: 0, top: box.top + box.height * 0.6 };
  // Centrada sobre la persona, sin salirse por los lados.
  const left = Math.min(box.width - el.offsetWidth, Math.max(0, at.left - box.left + (at.width - el.offsetWidth) / 2));
  el.style.left = `${left}px`;
  el.style.top = `${Math.max(0, at.top - box.top - el.offsetHeight * 0.4)}px`;
  setTimeout(() => el.remove(), 3400);
});

// ---------------------------------------------------------------------------
// Inicial
// ---------------------------------------------------------------------------
let info = null; // direcciones para el QR y versión publicada
function loadInfo() {
  fetch('/info').then((res) => res.json()).then((data) => {
    info = data;
    setText('version', [`Versión ${data.version}`, data.commit, data.date].filter(Boolean).join(' · '));
    render();
  }).catch(() => setTimeout(loadInfo, 5000));
}
loadInfo();
$('tooOld').remove();
$('go').focus();
