const path = require('path');
const fs = require('fs');
const http = require('http');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const express = require('express');
const compression = require('compression');
const { Server } = require('socket.io');
const pozo = require('./pozo.js');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  pingInterval: 10000,
  pingTimeout: 30000,
});

const PORT = process.env.PORT || 3000;
// Tiempos del juego (ms). Van juntos para que las pruebas puedan acortarlos.
const TIMING = {
  cleanup: 10 * 60 * 1000, // sala vacía se borra tras 10 min
  firstBall: 2000, // de "Comenzar" a la primera balota: da para la frase de inicio
  drawGap: 1200, // pausa mínima entre dos balotas manuales
  prizePause: 8000, // respiro del sorteo automático tras un premio intermedio
  hostGrace: 20000, // lo que se espera al cantor que se desconecta antes de pasar el mando
};

const PUBLIC_DIR = path.join(__dirname, 'public');

// Versión de los recursos estáticos según su fecha de modificación. Se incrusta en
// las URLs (?v=...) para poder cachearlos y que al cambiar un archivo se tome el nuevo.
function assetVersion() {
  let v = 0;
  for (const f of ['index.html', 'style.min.css', 'app.min.js', 'tv.html', 'tv.min.css', 'tv.min.js', 'vendor/qrcode.min.js', 'vendor/socket.io.min.js', 'fonts/figtree.woff2',
    'favicon.svg', 'favicon-32.png', 'favicon.ico', 'apple-touch-icon.png',
    'manifest.webmanifest', 'icon-192.png', 'icon-512.png']) {
    try { v = Math.max(v, fs.statSync(path.join(PUBLIC_DIR, f)).mtimeMs); } catch (e) { /* ignorar */ }
  }
  return Math.floor(v).toString(36);
}

// Versión que se muestra en la app para comprobar qué está publicado: número de
// package.json, commit (Render lo da en RENDER_GIT_COMMIT; en local se pregunta a git)
// y fecha de ese commit. El "+" indica cambios locales sin confirmar.
function buildInfo() {
  const git = (...args) => {
    try {
      return execFileSync('git', args, { cwd: __dirname, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 }).trim();
    } catch (e) { return ''; }
  };
  const deployed = (process.env.RENDER_GIT_COMMIT || '').slice(0, 7);
  const dirty = !deployed && git('status', '--porcelain', '--untracked-files=no') ? '+' : '';
  const commit = deployed || git('rev-parse', '--short=7', 'HEAD');
  return {
    version: require('./package.json').version,
    commit: commit && commit + dirty,
    date: git('log', '-1', '--format=%cd', '--date=format:%d/%m/%Y'),
  };
}
const BUILD = buildInfo();

// Comprimir respuestas (gzip al máximo) para que cargue más rápido por internet.
app.use(compression({ level: 9 }));

// Los recursos pedidos con ?v=... se pueden cachear para siempre (recargas instantáneas).
app.use((req, res, next) => {
  if (req.query && req.query.v) res.locals.immutableAsset = true;
  next();
});

// Recursos con versión .br precomprimida (Brotli): más pequeños que gzip.
// Se sirven solo si el navegador anuncia que acepta br.
const BR_TYPES = { '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  if (!/\bbr\b/.test(String(req.headers['accept-encoding'] || ''))) return next();
  let rel;
  try { rel = decodeURIComponent(req.path || ''); } catch (e) { return next(); }
  const type = BR_TYPES[path.extname(rel)];
  if (!type) return next();
  const file = path.join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return next();
  fs.stat(file + '.br', (err, st) => {
    if (err || !st.isFile()) return next();
    res.setHeader('Content-Encoding', 'br');
    res.setHeader('Vary', 'Accept-Encoding');
    res.setHeader('Content-Type', type);
    res.setHeader('Content-Length', st.size);
    res.setHeader('Cache-Control', res.locals.immutableAsset ? 'public, max-age=31536000, immutable' : 'no-store');
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file + '.br').pipe(res);
  });
});

// Las dos páginas, la del juego ("/") y la de la TV ("/tv"), se sirven con la versión actual
// incrustada en las URLs de sus recursos. El CSS va incrustado en el HTML para ahorrar la
// petición que bloquea el pintado.
const sendPage = (page, cssFile) => (req, res) => {
  try {
    let raw = fs.readFileSync(path.join(PUBLIC_DIR, page), 'utf8');
    try {
      const css = fs.readFileSync(path.join(PUBLIC_DIR, cssFile), 'utf8');
      raw = raw.replace(`<link rel="stylesheet" href="${cssFile}?v=__V__" />`, () => `<style>${css}</style>`);
    } catch (e) { /* si no hay CSS, queda el <link> */ }
    // "viewport-fit=cover" es para el notch del iPhone. En Android haría que la página pasara por
    // debajo de la barra de la hora y la de los botones, y hay navegadores que no avisan cuánto tapan.
    if (/Android/i.test(req.get('user-agent') || '')) raw = raw.replace(', viewport-fit=cover', '');
    res.vary('User-Agent');
    const html = raw.replace(/__V__/g, assetVersion());
    // no-cache + ETag: el navegador revalida y recibe 304 si no cambió (recargas rápidas).
    res.setHeader('Cache-Control', 'no-cache');
    res.type('html').send(html);
  } catch (e) {
    res.status(500).send('Error al cargar el juego');
  }
};
app.get('/', sendPage('index.html', 'style.min.css'));
const sendTv = sendPage('tv.html', 'tv.min.css');
app.get('/tv', (req, res) => (req.path.endsWith('/') ? res.redirect('/tv') : sendTv(req, res))); // sin "/" al final, por las rutas relativas

// Sirve la interfaz (public/). Sin ?v= no se cachea (siempre lo último).
app.use(express.static(PUBLIC_DIR, {
  etag: false,
  setHeaders: (res) => {
    if (res.locals.immutableAsset) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    } else {
      res.setHeader('Cache-Control', 'no-store');
    }
  },
}));

// Información de conexión para la interfaz (direcciones y nombre .local).
app.get('/info', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const hostname = os.hostname().replace(/\.local$/i, '');
  res.json({
    hostname,
    localName: `${hostname}.local`,
    port: PORT,
    urls: localAddresses().map((ip) => `http://${ip}:${PORT}`),
    ...BUILD,
    assets: assetVersion(),
  });
});

// Salud del servicio (para plataformas de despliegue como Render).
app.get('/healthz', (req, res) => res.type('text').send('ok'));

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------
// Barajado Fisher-Yates con aleatoriedad criptográfica (sin sesgo posible).
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function letterFor(n) {
  if (n <= 15) return 'B';
  if (n <= 30) return 'I';
  if (n <= 45) return 'N';
  if (n <= 60) return 'G';
  return 'O';
}

// Genera un cartón 5x5 clásico B-I-N-G-O. Centro = GRATIS.
function generateCard() {
  const cols = [
    shuffle(Array.from({ length: 15 }, (_, k) => k + 1)), // B 1-15
    shuffle(Array.from({ length: 15 }, (_, k) => k + 16)), // I 16-30
    shuffle(Array.from({ length: 15 }, (_, k) => k + 31)), // N 31-45
    shuffle(Array.from({ length: 15 }, (_, k) => k + 46)), // G 46-60
    shuffle(Array.from({ length: 15 }, (_, k) => k + 61)), // O 61-75
  ];
  const cells = [];
  for (let r = 0; r < 5; r++) {
    for (let c = 0; c < 5; c++) {
      if (c === 2 && r === 2) {
        cells.push({ num: null, letter: 'N', free: true });
      } else {
        const num = cols[c][r];
        cells.push({ num, letter: letterFor(num), free: false });
      }
    }
  }
  return { id: Math.random().toString(36).slice(2, 10), cells };
}

// Firma de un cartón (sus 24 números en orden) para detectar cartones repetidos.
function cardSignature(card) {
  return card.cells.map((c) => (c.free ? 0 : c.num)).join(',');
}

// Reparte cartones al azar a un jugador, sin repetir ninguno dentro de la sala (la
// probabilidad es ínfima, pero se garantiza). `fits(cartón)`: si dice que no, se cambia por otro.
function dealCards(room, player, count, fits = () => true) {
  const used = new Set();
  for (const other of room.players.values()) {
    if (other === player) continue;
    for (const c of other.cards) used.add(cardSignature(c));
  }
  const cards = [];
  for (let i = 0; i < count; i++) {
    let card = generateCard();
    let tries = 0;
    while ((used.has(cardSignature(card)) || !fits(card)) && tries++ < 400) card = generateCard();
    used.add(cardSignature(card));
    cards.push(card);
  }
  player.cards = cards;
  player.marked = cards.map(() => new Set());
  player.spectator = false;
  player.keptCards = false;
}

// ¿Todavía se puede ganar algo en esta ronda?
const roundIsOn = (room) => room.state === 'playing' && !gameFinished(room) && room.remainingBalls.length > 0;

// Cartones para quien entra con la partida empezada. Lo que ya salió le llega marcado, y nunca
// un cartón con el premio ya completo: igual que a los demás, le tiene que faltar al menos una
// balota. Devuelve false si ya no hay cómo (la ronda está por terminar): entra mirando.
function dealLate(room, player, count) {
  const open = MODE_GOALS[room.gameMode].filter((g) => !room.winners[g] || room.winners[g].ballSeq === room.ballSeq);
  const called = new Set(room.calledNumbers);
  const marks = (card) => new Set(card.cells.flatMap((c, i) => (called.has(c.num) ? [i] : [])));
  const fits = (card) => { const done = evaluateCard(card, marks(card)); return !open.some((g) => done[g]); };
  dealCards(room, player, count, fits);
  if (player.cards.every(fits)) {
    player.marked = player.cards.map(marks);
    return true;
  }
  Object.assign(player, { cards: [], marked: [], spectator: true });
  return false;
}

// Entró tarde y ya le falta uno: también se avisa.
function announceLate(room, player) {
  player.cards.forEach((card, i) => announceAlmost(room, player, card, player.marked[i]));
}

// Quien sale y vuelve a entrar en la misma ronda recibe los cartones que tenía. Si no, saliendo
// y entrando se podrían cambiar hasta que tocara uno bueno.
function rememberLeft(room, player) {
  if (room.state === 'playing' && player.cards.length) room.left.push(player);
}
const sameName = (a, b) => a.localeCompare(b, 'es', { sensitivity: 'base' }) === 0;
function takeLeft(room, device, name) {
  const i = room.left.findIndex((p) => (device && p.device === device) || sameName(p.name, name));
  return i < 0 ? null : room.left.splice(i, 1)[0];
}

// Misma cantidad para todos: en la sala de espera, da cartones a quien no tenga justo
// los que fijó el cantor (quien ya los tiene, los conserva).
function dealShared(room) {
  if (!room.cardsPerPlayer || room.state !== 'lobby') return;
  for (const p of room.players.values()) {
    if (p.directOnly || p.cards.length === room.cardsPerPlayer) continue;
    dealCards(room, p, room.cardsPerPlayer);
    sendYourCards(room, p);
  }
}

function makeBalls() {
  return shuffle(Array.from({ length: 75 }, (_, k) => k + 1));
}

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function makeRoomId() {
  let id;
  do {
    id = '';
    for (let i = 0; i < 4; i++) id += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  } while (rooms.has(id));
  return id;
}

// Clave única de jugador: permite volver a entrar tras perder la conexión.
function makeKey() {
  return crypto.randomBytes(16).toString('hex');
}

// ---------------------------------------------------------------------------
// Estado de salas
// ---------------------------------------------------------------------------
const rooms = new Map();
// room = {
//   id, hostKey, players: Map(playerKey -> player),
//   state: 'lobby' | 'playing',
//   calledNumbers: [], remainingBalls: [], currentBall: null, ballSeq: 0,
//   winners: { objetivo: { ballSeq, players: [{ pid, name, nums, cells }] } }, autoDraw, autoTimer,
//   autoHeld (se detuvo porque no quedó nadie conectado), hostTimer, cleanupTimer,
//   screens: Map(clave -> { id, online, voice }) (las TV: muestran la sala, pero no juegan),
//   left: [player] (quienes se fueron en esta ronda, por si vuelven),
//   pot: null o las cuentas de cuando se juega apostando (ver pozo.js)
// }
// player = { key, id (socket actual o null), name, device, online, cards, marked,
//   sitOut (mira esta ronda porque no la pagó), resting (pidió no jugar la próxima) }

// Sala nueva. La que abre una TV nace sin nadie: la dirige el primero que entre.
function newRoom(prefs, id = makeRoomId()) {
  const room = {
    id,
    hostKey: null,
    ownerKey: null, // creador de la sala: recupera el rol de cantor si vuelve
    players: new Map(),
    screens: new Map(),
    autoTimer: null,
    hostTimer: null,
    cleanupTimer: null,
    pot: null,
  };
  resetRoom(room, prefs);
  rooms.set(room.id, room);
  return room;
}

// Deja la sala como recién abierta, sin nadie y con lo que se elige por defecto.
function resetRoom(room, prefs) {
  stopAutoDraw(room);
  clearTimeout(room.hostTimer);
  room.players.clear();
  Object.assign(room, {
    hostKey: null, ownerKey: null, hostTimer: null, gameMode: 'linea-completa', autoSpeed: 'normal', restarting: false, chat: [],
    pot: null, copy: null, recovered: null, // las cuentas no se pierden: cada celular tiene su copia
    run: makeKey(), // para reconocer las copias que salieron de aquí mismo
  });
  usePrefs(room, prefs);
  clearRound(room);
}

// Lo que prefiere quien la dirige, recordado en su celular de la última vez.
function usePrefs(room, prefs) {
  room.voice = VOICE_IDS.includes(prefs?.voice) ? prefs.voice : VOICE_IDS[0];
  room.cardsPerPlayer = [1, 2, 3, 4].includes(prefs?.cards) ? prefs.cards : 0;
}

// Sin ronda: a la sala de espera. Si se jugaba con plata y faltó algún ganador, se devuelve.
function clearRound(room) {
  stopAutoDraw(room);
  const back = room.pot && pozo.endRound(room.pot);
  if (back) for (const [pid, amount] of Object.entries(back)) tellMoney(room, pid, { type: 'refund', amount });
  for (const p of room.players.values()) {
    if (p.sitOut && p.cards.length) p.spectator = false;
    p.sitOut = false;
  }
  Object.assign(room, {
    state: 'lobby', calledNumbers: [], remainingBalls: [], currentBall: null, ballSeq: 0, winners: {},
    lastDrawAt: 0, roundStartedAt: 0, roundEndedAt: 0, left: [],
  });
}

function closeRoom(room) {
  stopAutoDraw(room);
  cancelCleanup(room);
  clearTimeout(room.hostTimer);
  rooms.delete(room.id);
}

function newPlayer(socket, name, extra) {
  return { key: makeKey(), pid: makeKey(), id: socket.id, name, directOnly: false, spectator: false, sitOut: false, resting: false, online: true, cards: [], marked: [], ...extra };
}

const screensOn = (room) => [...room.screens.values()].filter((s) => s.online);

// "Ana", "Ana y Luis", "Ana, Luis y Marta"
function joinNames(names) {
  if (names.length < 2) return names[0] || '';
  return `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}`;
}

// Lo que se publica de un premio: puede tener varios ganadores si hubo empate. Va el cartón
// con el que ganó cada uno (0 = GRATIS) y sus casillas, para que todos lo puedan revisar.
function prizeSummary(prize) {
  const names = prize.players.map((p) => p.name);
  return {
    name: joinNames(names),
    names,
    pids: prize.players.map((p) => p.pid),
    cards: prize.players.map(({ name, nums, cells }) => ({ name, nums, cells })),
  };
}

function roomState(room) {
  const goal = currentGoal(room);
  const screens = screensOn(room);
  return {
    id: room.id,
    state: room.state,
    restarting: !!room.restarting, // "Otra ronda": pasa por la sala de espera solo un instante
    calledNumbers: room.calledNumbers.slice(),
    currentBall: room.currentBall,
    ballSeq: room.ballSeq,
    remaining: room.remainingBalls.length,
    roundStartedAt: room.roundStartedAt || 0,
    roundEndedAt: room.roundEndedAt || 0,
    autoDraw: !!room.autoDraw,
    autoSpeed: room.autoSpeed || 'normal',
    gameMode: room.gameMode || 'linea-completa',
    voice: room.voice || VOICE_IDS[0],
    cardsPerPlayer: room.cardsPerPlayer, // 0 = cada quien elige
    screens: screens.length, // las TV que muestran esta sala
    tvVoice: screens.some((s) => s.voice), // alguna canta: el celular del cantor se calla
    near: [...room.players.values()].filter((p) => goal && p.almost?.has(goal)).map((p) => p.pid), // a quiénes les falta 1
    winners: Object.fromEntries(
      Object.entries(room.winners || {}).map(([goal, prize]) => [goal, prizeSummary(prize)])
    ),
    players: [...room.players.values()].map((p) => ({
      id: p.id,
      pid: p.pid,
      name: p.name,
      isHost: p.key === room.hostKey,
      spectator: !!p.spectator,
      directOnly: !!p.directOnly,
      cardCount: p.cards.length,
      wins: p.wins || 0, // premios ganados en esta sala, sumando todas las rondas
      keptCards: !!p.keptCards, // siguen siendo los de la ronda anterior
      online: p.online !== false,
    })),
    pot: potState(room), // null: aquí nunca se ha jugado apostando
  };
}

function emitRoom(room) {
  io.to(room.id).emit('roomUpdate', roomState(room));
  saveCopy(room);
}

// ---------------------------------------------------------------------------
// Jugar apostando: las cuentas de la sala (pozo.js)
// ---------------------------------------------------------------------------
const playerByPid = (room, pid) => [...room.players.values()].find((p) => p.pid === pid);
const keeperOf = (room) => playerByPid(room, room.pot.keeper);
// Lo que le cuesta una ronda a cada quien.
const roundCost = (room, player) => room.pot.price * player.cards.length;
const paysRound = (room, p) => p.online && !p.directOnly && !p.resting && p.cards.length > 0
  && pozo.balanceOf(room.pot, p.pid) >= roundCost(room, p);

// Lo que ve toda la sala. Los Nequi de cada quien no van aquí: solo los recibe quien guarda la plata.
function potState(room) {
  const { pot } = room;
  if (!pot) return null;
  for (const p of room.players.values()) if (!p.directOnly || p.pid === pot.keeper) pozo.accountOf(pot, p).name = p.name;
  for (const acc of pot.accounts.values()) { // se fue sin haber puesto nada
    if (!pozo.hasMoves(acc) && acc.pid !== pot.keeper && !playerByPid(room, acc.pid)) pot.accounts.delete(acc.pid);
  }
  const { round } = pot;
  return {
    on: pot.on,
    price: pot.price,
    buyIn: pot.buyIn,
    first: pot.first,
    keeper: pot.keeper,
    phone: pot.accounts.get(pot.keeper)?.phone || '',
    rounds: pot.rounds,
    closing: pot.closing,
    held: pozo.held(pot),
    safe: potSecret.safe, // las cuentas sobreviven a un reinicio del servidor
    round: round && { total: pozo.sum(round.stakes), prizes: round.prizes, paid: round.paid },
    people: [...pot.accounts.values()].map((a) => {
      const p = playerByPid(room, a.pid);
      return {
        pid: a.pid, name: a.name, balance: a.balance, pending: a.pending, put: a.put, took: a.took, sent: a.sent,
        stake: round?.stakes[a.pid] || 0, hasPhone: !!a.phone, here: !!p, plays: !p?.directOnly, resting: !!p?.resting,
      };
    }),
  };
}

// Avisos de plata: solo le llegan a esa persona.
function tellMoney(room, pid, data) {
  const p = playerByPid(room, pid);
  if (p) io.to(tabsOf(p.key)).emit('money', data);
}

// Paga la ronda todo el que puede; los demás la miran.
function chargeRound(room) {
  const { pot } = room;
  if (!pot?.on) return;
  pozo.openRound(pot, MODE_GOALS[room.gameMode]);
  for (const p of room.players.values()) {
    if (p.directOnly) continue;
    const pays = paysRound(room, p);
    p.spectator = !pays;
    p.sitOut = !pays;
    if (pays) pozo.stake(pot, p.pid, roundCost(room, p));
    p.resting = false; // descansaba solo esta
  }
}

// --- La copia de las cuentas que guarda cada celular ---
// Sale cada vez que cambia algo de plata (no en cada balota). Con ella, si el servidor se reinicia
// o la sala se borra por estar vacía, el primero que vuelve la recupera con los saldos de todos.
const potSecret = pozo.loadSecret(__dirname);
const sealer = pozo.makeSealer(potSecret.secret);
const COPY_DAYS = 3;
const closedPots = new Set(); // cuentas ya pagadas: una copia vieja no las revive

function potSnapshot(room) {
  const { pot } = room;
  return {
    id: pot.id,
    room: room.id,
    run: room.run,
    game: { gameMode: room.gameMode, autoSpeed: room.autoSpeed, voice: room.voice, cardsPerPlayer: room.cardsPerPlayer, hostKey: room.hostKey, ownerKey: room.ownerKey },
    screens: [...room.screens.keys()],
    players: [...room.players.values()].map((p) => ({
      key: p.key, pid: p.pid, name: p.name, device: p.device, directOnly: p.directOnly, wins: p.wins || 0, resting: p.resting, count: p.cards.length,
    })),
    pot: { ...pot, accounts: [...pot.accounts.values()] },
  };
}
const worthKeeping = (room) => !!room.pot && (room.pot.on || pozo.held(room.pot) > 0);

function saveCopy(room) {
  if (!worthKeeping(room)) {
    if (room.copy) sendCopy(room, io.to(room.id), null);
    room.copy = null;
    return;
  }
  const data = potSnapshot(room);
  const same = JSON.stringify(data);
  if (room.copy?.same === same) return;
  const ver = (room.copy?.ver || 0) + 1;
  room.copy = { same, ver, text: sealer.seal({ ...data, ver, at: Date.now() }) };
  for (const p of room.players.values()) sendCopy(room, io.to(tabsOf(p.key)), room.copy.text);
  sendPhones(room);
}
const sendCopy = (room, to, copy) => to.emit('potCopy', { roomId: room.id, copy });
function sendPhones(room) {
  const keeper = room.pot && keeperOf(room);
  if (!keeper) return;
  io.to(tabsOf(keeper.key)).emit('potPhones', Object.fromEntries([...room.pot.accounts.values()].filter((a) => a.phone).map((a) => [a.pid, a.phone])));
}
// Quien entra o vuelve recibe la copia que haya, aunque no haya cambiado nada.
function greetWithPot(room, socket) {
  if (room.copy) sendCopy(room, socket, room.copy.text);
  sendPhones(room);
}

// Lo que tiene cada quien, para saber si se ha movido plata desde que se recuperó la sala.
const moneyNow = (pot) => JSON.stringify([pot.id, pot.rounds, [...pot.accounts.values()].filter(pozo.hasMoves).map((a) => [a.pid, a.put, a.took, a.balance, a.pending, a.sent])]);

// La sala con ese código, recuperándola de la copia si ya no está. Si llega una copia más nueva que
// la que se usó y todavía no se ha movido plata, vale la más nueva.
function findRoom(roomId, copyText) {
  const room = rooms.get(roomId);
  const fresh = room && !room.pot && !room.players.size; // la dejaron todos y solo queda la TV
  if (room && !fresh && !room.recovered) return room;
  const copy = copyText ? sealer.open(copyText) : null;
  if (!copy || copy.room !== roomId || copy.run === room?.run || closedPots.has(copy.id) || Date.now() - copy.at > COPY_DAYS * 86400000) return room;
  if (room && !fresh && !(room.pot?.id === copy.id && copy.ver > room.recovered.ver && room.recovered.money === moneyNow(room.pot))) return room;
  return recoverRoom(copy, room);
}

function recoverRoom(copy, old) {
  const room = old || newRoom(null, copy.room);
  if (room.state !== 'lobby') clearRound(room);
  const leader = room.players.get(room.hostKey);
  Object.assign(room, copy.game);
  if (leader?.online) room.hostKey = leader.key;
  room.pot = { ...copy.pot, accounts: new Map(copy.pot.accounts.map((a) => [a.pid, a])) };
  const refunded = !!pozo.endRound(room.pot); // la ronda que iba no se puede seguir: se devuelve
  for (const { count, ...saved } of copy.players) {
    if (room.players.has(saved.key)) continue;
    const player = newPlayer({ id: null }, saved.name, { ...saved, online: false });
    room.players.set(player.key, player);
    if (count && !player.directOnly) dealCards(room, player, room.cardsPerPlayer || count);
  }
  for (const key of copy.screens) if (!room.screens.has(key)) room.screens.set(key, { id: null, online: false, voice: false });
  room.copy = { ver: copy.ver };
  room.recovered = { ver: copy.ver, money: moneyNow(room.pot), refunded };
  // La TV llegó antes que los celulares y abrió otra sala: vuelve a esta.
  for (const s of io.sockets.sockets.values()) {
    const from = rooms.get(s.data.screen?.roomId);
    const { wanted } = s.data;
    if (!from || from === room || from.players.size || wanted?.roomId !== room.id || !copy.screens.includes(wanted.key)) continue;
    const { key } = s.data.screen;
    room.screens.delete(wanted.key);
    moveScreen(key, from.screens.get(key), from, room);
    if (!screensOn(from).length) closeRoom(from);
  }
  if (![...room.players.values()].some((p) => p.online)) scheduleCleanup(room);
  return room;
}

// Quien vuelve a entrar con su nombre recupera su cuenta, si nadie más en la sala la está usando.
function accountFor(room, name) {
  if (!room.pot) return null;
  const theirs = (a) => (pozo.hasMoves(a) || a.pid === room.pot.keeper) && sameName(a.name, name);
  return [...room.pot.accounts.values()].find((a) => theirs(a) && !playerByPid(room, a.pid)) || null;
}

// La misma persona puede tener la sala abierta en dos pestañas (cada QR que se escanea abre
// otra): lo suyo se manda a todas, y solo queda desconectada cuando se cierra la última.
const tabsOf = (key) => `jugador:${key}`;
const openTabs = (key) => [...(io.sockets.adapter.rooms.get(tabsOf(key)) || [])].map((id) => io.sockets.sockets.get(id)).filter(Boolean);
function dropTabs(room, key) {
  const tabs = openTabs(key);
  for (const s of tabs) {
    s.leave(room.id);
    s.leave(tabsOf(key));
    s.data.roomId = null;
    s.data.playerKey = null;
  }
  return tabs;
}

function sendYourCards(room, player) {
  const marked = player.marked.map((s) => [...s]);
  io.to(tabsOf(player.key)).emit('yourCards', {
    cards: player.cards,
    marked,
    calledNumbers: room.calledNumbers.slice(),
  });
}

function sendAllCards(room) {
  for (const p of room.players.values()) sendYourCards(room, p);
}

function cancelCleanup(room) {
  if (room.cleanupTimer) {
    clearTimeout(room.cleanupTimer);
    room.cleanupTimer = null;
  }
}

function scheduleCleanup(room) {
  if (room.cleanupTimer) return;
  room.cleanupTimer = setTimeout(() => {
    room.cleanupTimer = null;
    if ([...room.players.values()].some((p) => p.online)) return;
    if (!screensOn(room).length) closeRoom(room);
    else if (room.players.size) backToEmpty(room);
  }, TIMING.cleanup);
}

// Se fueron todos, pero la TV sigue prendida: queda esperando a los próximos con el mismo código.
function backToEmpty(room) {
  cancelCleanup(room);
  resetRoom(room);
  emitRoom(room);
}

// Si ya no queda nadie conectado: se detiene el sorteo (nadie lo vería) y se
// programa el borrado de la sala. Se llama siempre que alguien se va o se cae, también una TV.
function handleIfEmpty(room) {
  if ([...room.players.values()].some((p) => p.online)) return;
  const held = room.autoDraw || room.autoHeld;
  stopAutoDraw(room);
  room.autoHeld = held;
  scheduleCleanup(room);
}

// Volvió alguien que juega o dirige: si las balotas salían solas, siguen saliendo.
function resumeAutoDraw(room) {
  if (room.autoHeld && room.state === 'playing' && !gameFinished(room)) startAutoDraw(room, TIMING.firstBall);
  room.autoHeld = false;
}

// --- El mando del cantor ---
// Una recarga o un corte corto no se lo quita: solo pasa a otro si no vuelve a tiempo.
function passHostLater(room) {
  clearTimeout(room.hostTimer);
  room.hostTimer = setTimeout(() => {
    room.hostTimer = null;
    if (!rooms.has(room.id) || room.players.get(room.hostKey)?.online) return;
    const online = [...room.players.values()].filter((p) => p.online);
    const next = online.find((p) => !p.spectator) || online[0];
    if (!next) return; // no hay nadie: lo toma el primero que llegue
    room.hostKey = next.key;
    emitRoom(room);
  }, TIMING.hostGrace);
}
// ¿Se quedó la sala sin cantor? (se fue y ya se le esperó)
const hostIsGone = (room) => !room.hostTimer && room.players.get(room.hostKey)?.online !== true;

const LINES = [];
for (let r = 0; r < 5; r++) LINES.push([0, 1, 2, 3, 4].map((c) => r * 5 + c));
for (let c = 0; c < 5; c++) LINES.push([0, 1, 2, 3, 4].map((r) => r * 5 + c));
LINES.push([0, 6, 12, 18, 24]);
LINES.push([4, 8, 12, 16, 20]);

// Modos de juego disponibles
const GAME_MODES = ['linea', 'doble-linea', 'carton-lleno', 'linea-completa', 'esquinas', 'marco', 'x'];
// Voces de narración disponibles (cada una en public/audio/<id>/).
const VOICE_IDS = ['jorge', 'gonzalo', 'tomas', 'salome', 'dalia', 'elena', 'alvaro', 'elvira'];
const REACTIONS = ['👏', '🎉', '😂', '😱', '❤️'];
// Objetivos de cada modo (en orden: se premian uno tras otro)
const MODE_GOALS = {
  linea: ['linea'],
  'doble-linea': ['doble-linea'],
  'carton-lleno': ['carton-lleno'],
  'linea-completa': ['linea', 'carton-lleno'],
  esquinas: ['esquinas'],
  marco: ['marco'],
  x: ['x'],
};

const CORNER_CELLS = [0, 4, 20, 24];
const BORDER_CELLS = [0, 1, 2, 3, 4, 5, 9, 10, 14, 15, 19, 20, 21, 22, 23, 24];

// Evalúa un cartón: qué "jugadas" están completas (línea, doble línea, etc.)
function evaluateCard(card, markedSet) {
  const hit = (idx) => card.cells[idx].free || markedSet.has(idx);
  const completeLines = LINES.filter((l) => l.every(hit));
  return {
    linea: completeLines[0] || null,
    'doble-linea': completeLines.length >= 2
      ? [...new Set([...completeLines[0], ...completeLines[1]])]
      : null,
    'carton-lleno': card.cells.every((_, idx) => hit(idx)) ? card.cells.map((_, i) => i) : null,
    esquinas: CORNER_CELLS.every(hit) ? CORNER_CELLS : null,
    marco: BORDER_CELLS.every(hit) ? BORDER_CELLS : null,
    x: LINES[10].every(hit) && LINES[11].every(hit)
      ? [...new Set([...LINES[10], ...LINES[11]])]
      : null,
  };
}

// Conjuntos de casillas que cumplen cada objetivo (para saber cuánto falta).
const ALL_CELLS = Array.from({ length: 25 }, (_, i) => i);
const union = (a, b) => [...new Set([...a, ...b])];
const GOAL_SETS = {
  linea: LINES,
  'doble-linea': LINES.flatMap((a, i) => LINES.slice(i + 1).map((b) => union(a, b))),
  'carton-lleno': [ALL_CELLS],
  esquinas: [CORNER_CELLS],
  marco: [BORDER_CELLS],
  x: [union(LINES[10], LINES[11])],
};

// Premio que se está jugando ahora: el primero del modo que nadie ha ganado.
const currentGoal = (room) => (MODE_GOALS[room.gameMode] || []).find((g) => !room.winners[g]);

// "¡A Ana le falta 1!": se avisa a la sala una sola vez por jugador y premio, y solo si
// el número que espera todavía no ha salido.
function announceAlmost(room, player, card, markedSet) {
  const goal = currentGoal(room);
  if (!goal || player.almost?.has(goal)) return;
  const near = GOAL_SETS[goal].some((cells) => {
    const missing = cells.filter((i) => !card.cells[i].free && !markedSet.has(i));
    return missing.length === 1 && !room.calledNumbers.includes(card.cells[missing[0]].num);
  });
  if (!near) return;
  player.almost = (player.almost || new Set()).add(goal);
  io.to(room.id).emit('almost', { pid: player.pid, name: player.name, goal });
}

// Entrega el premio de un objetivo y avisa a todos. Devuelve false si no le toca.
// Empates: mientras no salga otra balota, quien también complete la jugada comparte
// el premio (no gana solo el que toca más rápido la pantalla).
function awardPrize(room, goal, player, cardIndex, cells) {
  let prize = room.winners[goal];
  if (prize) {
    if (prize.ballSeq !== room.ballSeq) return false; // ya salió otra balota
    if (prize.players.some((p) => p.pid === player.pid)) return false; // ya lo tiene
  } else {
    prize = { ballSeq: room.ballSeq, players: [] };
    room.winners[goal] = prize;
  }
  const nums = player.cards[cardIndex].cells.map((c) => (c.free ? 0 : c.num));
  prize.players.push({ pid: player.pid, name: player.name, nums, cells });
  if (room.pot) pozo.award(room.pot, goal, prize.players.map((p) => p.pid));
  player.wins = (player.wins || 0) + 1;
  io.to(room.id).emit('winner', { goal, ...prizeSummary(prize) });
  io.to(tabsOf(player.key)).emit('winHighlight', { goal, cardIndex, cells });
  if (gameFinished(room)) { // objetivo final: se detiene el sorteo y termina la ronda
    stopAutoDraw(room);
    if (!room.roundEndedAt) room.roundEndedAt = Date.now();
  } else if (room.autoDraw) {
    // Premio intermedio: un respiro para celebrar y para que canten los empates.
    scheduleAutoStep(room, TIMING.prizePause);
  }
  emitRoom(room);
  return true;
}

// ¿Ya se completó el objetivo final del modo?
function gameFinished(room) {
  const goals = MODE_GOALS[room.gameMode] || [];
  const finalGoal = goals[goals.length - 1];
  return !!(finalGoal && room.winners[finalGoal]);
}

// Saca una balota del bombo y avisa a todos. Devuelve false si no se pudo.
function drawOne(room) {
  if (room.state !== 'playing' || room.remainingBalls.length === 0) {
    if (room.autoDraw) {
      stopAutoDraw(room);
      emitRoom(room);
    }
    return false;
  }
  const num = room.remainingBalls.pop();
  room.calledNumbers.push(num);
  room.currentBall = { num, letter: letterFor(num) };
  room.ballSeq += 1;
  room.lastDrawAt = Date.now();
  // Avisar primero el sorteo (para animar) y luego el estado completo.
  // nextIn: cuánto falta para la próxima (0 = a mano), para que al cantor solo le
  // suene el aviso de "alguien va a ganar" si cabe entero antes de la siguiente balota.
  const nextIn = room.autoDraw ? Math.max(1, Math.round(room.autoNextAt - Date.now())) : 0;
  io.to(room.id).emit('ballDrawn', { ball: room.currentBall, ballSeq: room.ballSeq, nextIn });
  emitRoom(room);
  return true;
}

function stopAutoDraw(room) {
  if (room.autoTimer) {
    clearTimeout(room.autoTimer);
    room.autoTimer = null;
  }
  room.autoDraw = false;
  room.autoHeld = false;
}

// Ritmos del sorteo automático: pausa aleatoria entre balota y balota (ms).
// El ritmo "rápido" debe superar la duración del audio de la balota (hasta 2.5 s)
// para que la voz de una balota no se pise con la siguiente.
const AUTO_SPEEDS = {
  rapido: [3200, 4200],
  normal: [3500, 6000],
  lento: [6000, 9000],
};

function autoInterval(room) {
  const [min, max] = AUTO_SPEEDS[room.autoSpeed] || AUTO_SPEEDS.normal;
  return min + Math.random() * (max - min);
}

// Programa la próxima balota automática (sustituye a la que estuviera pendiente).
function scheduleAutoStep(room, delay) {
  clearTimeout(room.autoTimer);
  room.autoNextAt = Date.now() + delay;
  room.autoTimer = setTimeout(() => {
    room.autoTimer = null;
    const next = autoInterval(room);
    room.autoNextAt = Date.now() + next;
    if (room.autoDraw && drawOne(room)) scheduleAutoStep(room, next);
  }, delay);
}

// Sorteo automático: saca balotas con pausas aleatorias (como una tómbola real).
// Al reanudarlo no se vuelve a esperar todo el turno: solo lo que falte desde la última.
function startAutoDraw(room, delay = Math.max(300, room.lastDrawAt + autoInterval(room) - Date.now())) {
  if (room.autoDraw) return;
  room.autoDraw = true;
  scheduleAutoStep(room, delay);
}

// ¿Qué impide empezar la partida? null = nada.
function startProblem(room) {
  const withCards = [...room.players.values()].filter((p) => p.cards.length > 0);
  if (withCards.length === 0) {
    return { error: 'Nadie ha elegido cartones todavía.' };
  }
  if (!withCards.some((p) => p.online)) {
    return { error: 'Todos los jugadores con cartones están desconectados.' };
  }

  // Todos los jugadores presentes deben tener sus cartones elegidos.
  // (apostando, quien no ha puesto plata no hace esperar a nadie: mira la ronda)
  const { pot } = room;
  const missing = [...room.players.values()]
    .filter((p) => p.online && !p.directOnly && !p.spectator && p.cards.length === 0)
    .filter((p) => !pot?.on || (!p.resting && pozo.balanceOf(pot, p.pid) >= pot.price))
    .map((p) => p.name);
  if (missing.length) {
    return { error: `Faltan cartones por elegir: ${missing.join(', ')}.`, missing };
  }
  if (!pot?.on) return null;
  if (pot.closing) return { error: 'Están cerrando las cuentas. Para jugar, toca «Seguir jugando».' };
  const paying = [...room.players.values()].filter((p) => paysRound(room, p));
  if (paying.length > 1) return null;
  return { error: `${paying.length ? `Solo ${paying[0].name} tiene` : 'Nadie tiene'} plata para esta ronda. Para apostar hacen falta al menos dos.` };
}

// Empieza una ronda: balotas nuevas, marcas en limpio y a sacarlas solas.
function beginRound(room) {
  clearRound(room);
  room.remainingBalls = makeBalls();
  room.roundStartedAt = Date.now();
  room.state = 'playing';
  for (const p of room.players.values()) {
    p.marked = p.cards.map(() => new Set());
    p.almost = null;
  }
  chargeRound(room);
  room.recovered = null;
  // Arranca solo en automático; el cantor lo pausa si prefiere sacarlas a mano.
  startAutoDraw(room, TIMING.firstBall);

  emitRoom(room);
  sendAllCards(room);
}

// Pasa una TV conectada de una sala a otra. Ella se entera y lo recuerda.
function moveScreen(key, screen, from, to) {
  from.screens.delete(key);
  const s = io.sockets.sockets.get(screen.id);
  if (!s) return;
  to.screens.set(key, screen);
  s.leave(from.id);
  s.join(to.id);
  s.data.screen = { roomId: to.id, key };
  s.emit('screenRoom', { roomId: to.id, key });
}

// ---------------------------------------------------------------------------
// Conexiones
// ---------------------------------------------------------------------------
io.on('connection', (socket) => {
  const getRoomPlayer = () => {
    const room = rooms.get(socket.data.roomId);
    const player = room?.players.get(socket.data.playerKey);
    return room && player ? { room, player } : null;
  };
  const isHostOf = (room) => !!room.hostKey && socket.data.playerKey === room.hostKey;
  const enter = (room, player) => {
    room.players.set(player.key, player);
    socket.data.roomId = room.id;
    socket.data.playerKey = player.key;
    socket.join([room.id, tabsOf(player.key)]);
  };

  // Vuelve a su puesto, con lo que tenía.
  const comeBack = (room, player, cb) => {
    const { key } = player;
    player.id = socket.id;
    player.online = true;
    enter(room, player);
    cancelCleanup(room);
    // El creador de la sala recupera el rol de cantor al volver (p. ej. tras
    // bloquear el móvil): el traspaso por desconexión es solo temporal.
    if (room.ownerKey === key) {
      room.hostKey = key;
    } else if (!player.spectator && hostIsGone(room)) {
      room.hostKey = key; // si el cantor no está, el primero que vuelve toma el rol
    }
    if (room.hostKey === key) { // volvió a tiempo: ya no hay que buscarle reemplazo
      clearTimeout(room.hostTimer);
      room.hostTimer = null;
    }
    if (!player.spectator) resumeAutoDraw(room);

    // Enviar estado actual y sus cartones/marcas tal como estaban.
    socket.emit('roomUpdate', roomState(room));
    sendYourCards(room, player);
    socket.emit('chatLog', room.chat || []);
    emitRoom(room);
    greetWithPot(room, socket);
    cb?.({
      ok: true, roomId: room.id, key, pid: player.pid, isHost: key === room.hostKey, directOnly: !!player.directOnly,
      spectator: !!player.spectator, name: player.name, recovered: room.recovered && { refunded: room.recovered.refunded },
    });
  };

  socket.on('createRoom', (data, cb) => {
    try {
      if (socket.data.roomId && rooms.has(socket.data.roomId)) {
        return cb?.({ ok: false, error: 'Ya estás en una sala. Sal de ella primero.' });
      }
      const name = String(data?.name || 'Anfitrión').trim().slice(0, 20) || 'Anfitrión';
      // Por defecto dirige y juega; con play: false solo dirige.
      const player = newPlayer(socket, name, { directOnly: data?.play === false, device: String(data?.device || '') });
      const room = newRoom(data);
      room.hostKey = player.key;
      room.ownerKey = player.key;
      enter(room, player);
      dealShared(room);
      emitRoom(room);
      cb?.({ ok: true, roomId: room.id, key: player.key, pid: player.pid });
    } catch (e) {
      cb?.({ ok: false, error: 'No se pudo crear la sala' });
    }
  });

  socket.on('joinRoom', (data, cb) => {
    try {
      if (socket.data.roomId && rooms.has(socket.data.roomId)) {
        return cb?.({ ok: false, error: 'Ya estás en una sala. Sal de ella primero.' });
      }
      const roomId = String(data?.roomId || '').trim().toUpperCase();
      const name = String(data?.name || '').trim().slice(0, 20) || 'Jugador';
      const room = findRoom(roomId, data?.copy);
      if (!room) return cb?.({ ok: false, gone: true, error: 'No existe esa sala. Revisa el código.' });
      const device = String(data?.device || '').slice(0, 40);
      // Con plata de por medio, si su puesto sigue ahí sin conexión, vuelve a él y no a otro con el mismo nombre.
      const seat = room.pot && device && [...room.players.values()].find((p) => !p.online && p.device === device && sameName(p.name, name));
      if (seat) return comeBack(room, seat, cb);
      const back = takeLeft(room, device, name);
      const player = newPlayer(socket, name, { ...back, key: makeKey(), id: socket.id, name, device, online: true });
      const account = !back && accountFor(room, name);
      if (account) player.pid = account.pid;
      const late = roundIsOn(room);
      // Apostando no se cobra sin preguntar: entra mirando y, si quiere jugar esta ronda, la paga.
      const unpaid = room.pot?.round && !room.pot.round.stakes[player.pid];
      if (unpaid) Object.assign(player, { cards: [], marked: [], spectator: true, sitOut: true });
      // Con la partida empezada también se juega: recibe sus cartones ya mismo (en modo Libre, los
      // elige). Si ya hay ganador, entra como ESPECTADOR: mira y juega en la próxima ronda.
      if (room.state !== 'lobby' && !late && !player.cards.length) player.spectator = true;
      else if (late && !unpaid && room.cardsPerPlayer && !player.cards.length) dealLate(room, player, room.cardsPerPlayer);
      if (!room.ownerKey) { // la sala la abrió una TV: el primero que entra la dirige
        room.ownerKey = player.key;
        usePrefs(room, data);
      }
      enter(room, player);
      cancelCleanup(room);
      // Si la sala se quedó sin cantor, el recién llegado toma el rol (salvo si es espectador).
      if (!player.spectator && hostIsGone(room)) room.hostKey = player.key;
      if (!player.spectator) resumeAutoDraw(room);
      socket.emit('chatLog', room.chat || []);
      dealShared(room);
      emitRoom(room);
      greetWithPot(room, socket);
      if (room.state !== 'lobby') sendYourCards(room, player);
      if (late) announceLate(room, player);
      cb?.({
        ok: true, roomId, key: player.key, pid: player.pid, spectator: player.spectator, isHost: player.key === room.hostKey,
        late: late && !player.spectator, back: !!back, recovered: room.recovered && { refunded: room.recovered.refunded },
      });
    } catch (e) {
      cb?.({ ok: false, error: 'No se pudo unir a la sala' });
    }
  });

  // ¿Sigue vivo mi lugar en esa sala? Solo consulta: no entra ni avisa a nadie.
  socket.on('checkSession', (data, cb) => {
    const room = rooms.get(String(data?.roomId || '').trim().toUpperCase());
    cb?.({ ok: !!room?.players.has(String(data?.key || '')) });
  });

  // Volver a entrar tras perder la conexión (bloqueo del teléfono, red, etc.)
  socket.on('rejoinRoom', (data, cb) => {
    try {
      const roomId = String(data?.roomId || '').trim().toUpperCase();
      const key = String(data?.key || '');
      if (socket.data.roomId && socket.data.roomId !== roomId) {
        return cb?.({ ok: false, error: 'Ya estás en otra sala.' });
      }
      const room = findRoom(roomId, data?.copy);
      if (!room) return cb?.({ ok: false, error: 'room-gone' });
      const player = room.players.get(key);
      if (!player) return cb?.({ ok: false, error: 'player-gone' });
      comeBack(room, player, cb);
    } catch (e) {
      cb?.({ ok: false, error: 'No se pudo volver a la sala' });
    }
  });

  socket.on('leaveRoom', (data, cb) => {
    const room = rooms.get(socket.data.roomId);
    const key = socket.data.playerKey;
    if (!room || !key) return cb?.({ ok: true });
    if (room.players.has(key)) rememberLeft(room, room.players.get(key));
    room.players.delete(key);
    // Desuscripción real: ya no debe recibir eventos de esta sala, en ninguna pestaña.
    for (const s of dropTabs(room, key)) if (s !== socket) s.emit('youWereRemoved', { left: true });

    if (room.players.size === 0) {
      if (screensOn(room).length) backToEmpty(room);
      else closeRoom(room);
      return cb?.({ ok: true });
    }
    // Si se fue el cantor, cede el rol a un jugador conectado.
    if (room.hostKey === key) {
      const next = [...room.players.values()].find((p) => p.online && !p.spectator)
        || [...room.players.values()].find((p) => p.online)
        || room.players.values().next().value;
      room.hostKey = next.key;
    }
    // Si el creador se va definitivamente, el nuevo cantor pasa a ser el dueño.
    if (room.ownerKey === key) room.ownerKey = room.hostKey;
    handleIfEmpty(room); // los que quedan pueden estar todos desconectados
    emitRoom(room);
    cb?.({ ok: true });
  });

  // El cantor puede quitar de la sala a un jugador (p. ej. quien se fue sin elegir
  // cartones y está bloqueando el inicio de la partida).
  socket.on('kickPlayer', (data, cb) => {
    const room = rooms.get(socket.data.roomId);
    if (!room) return cb?.({ ok: false, error: 'Sala no encontrada' });
    if (!isHostOf(room)) return cb?.({ ok: false, error: 'Solo el cantor puede quitar jugadores.' });
    const pid = String(data?.pid || '');
    const target = [...room.players.values()].find((p) => p.pid === pid);
    if (!target) return cb?.({ ok: false, error: 'Ese jugador ya no está en la sala.' });
    if (target.key === room.hostKey) return cb?.({ ok: false, error: 'No puedes quitarte a ti mismo.' });

    rememberLeft(room, target);
    room.players.delete(target.key);
    if (target.key === room.ownerKey) room.ownerKey = room.hostKey;
    // Avisar a su dispositivo (si sigue conectado) para que salga de la sala.
    for (const s of dropTabs(room, target.key)) s.emit('youWereRemoved', {});
    emitRoom(room);
    cb?.({ ok: true });
  });

  socket.on('setCards', (data, cb) => {
    const ctx = getRoomPlayer();
    if (!ctx) return cb?.({ ok: false, error: 'Sala no encontrada' });
    const { room, player } = ctx;
    // En lobby cualquiera puede elegir; con la partida empezada solo quien no tiene cartones
    // (por ejemplo, quien se reincorporó tarde a la partida).
    // Apostando, quien mira la ronda puede pagar sus cartones y entrar.
    const buying = !!room.pot?.round && !room.pot.round.stakes[player.pid];
    if (room.state !== 'lobby' && player.cards.length > 0 && !buying) {
      return cb?.({ ok: false, error: 'La partida ya empezó.' });
    }
    if (player.directOnly) return cb?.({ ok: false, error: 'Estás dirigiendo el juego (sin cartones).' });
    if (player.spectator && room.state !== 'lobby' && !buying) {
      return cb?.({ ok: false, error: 'Estás de espectador. Podrás jugar en la próxima ronda.' });
    }

    // Si el cantor fijó la cantidad, manda esa; aquí solo se cambian por otros al azar.
    const count = room.cardsPerPlayer || Math.min(4, Math.max(1, Math.floor(Number(data?.count)) || 1));
    const late = roundIsOn(room);
    const cost = buying ? room.pot.price * count : 0;
    if (buying && !late) return cb?.({ ok: false, error: 'Esta ronda ya se acabó. En la próxima juegas.' });
    if (cost > pozo.balanceOf(room.pot || pozo.newPot(), player.pid)) return cb?.({ ok: false, error: 'No te alcanza el saldo. Pon más plata para jugar.' });
    if (late) {
      const dealt = dealLate(room, player, count);
      if (buying) player.sitOut = !dealt;
      if (buying && dealt) {
        player.resting = false;
        pozo.stake(room.pot, player.pid, cost);
      }
    } else dealCards(room, player, count);
    emitRoom(room);
    sendYourCards(room, player);
    if (late) announceLate(room, player);
    if (player.spectator) return cb?.({ ok: false, error: 'Esta ronda ya se está acabando. En la próxima juegas.' });
    cb?.({ ok: true, late });
  });

  // Cuántos cartones lleva cada persona: 1 a 4 (iguales para todos) o 0 (cada quien elige).
  socket.on('setCardsPerPlayer', (data, cb) => {
    const room = rooms.get(socket.data.roomId);
    if (!room) return cb?.({ ok: false, error: 'Sala no encontrada' });
    if (!isHostOf(room)) return cb?.({ ok: false, error: 'Solo el cantor puede elegir los cartones por persona.' });
    if (room.state !== 'lobby') return cb?.({ ok: false, error: 'La partida ya empezó.' });
    if (![0, 1, 2, 3, 4].includes(data?.count)) return cb?.({ ok: false, error: 'Cantidad de cartones no válida.' });
    room.cardsPerPlayer = data.count;
    dealShared(room);
    emitRoom(room);
    cb?.({ ok: true });
  });

  socket.on('setGameMode', (data, cb) => {
    const room = rooms.get(socket.data.roomId);
    if (!room) return cb?.({ ok: false, error: 'Sala no encontrada' });
    if (!isHostOf(room)) return cb?.({ ok: false, error: 'Solo el cantor puede elegir el modo.' });
    if (room.state !== 'lobby') return cb?.({ ok: false, error: 'La partida ya empezó.' });

    const mode = GAME_MODES.includes(data?.mode) ? data.mode : 'linea-completa';
    room.gameMode = mode;
    emitRoom(room);
    cb?.({ ok: true });
  });

  // Voz de la narración: la elige el cantor (solo suena en su dispositivo).
  socket.on('setVoice', (data, cb) => {
    const room = rooms.get(socket.data.roomId);
    if (!room) return cb?.({ ok: false, error: 'Sala no encontrada' });
    if (!isHostOf(room)) return cb?.({ ok: false, error: 'Solo el cantor puede elegir la voz.' });
    if (!VOICE_IDS.includes(data?.voice)) return cb?.({ ok: false, error: 'Esa voz no está disponible.' });
    room.voice = data.voice;
    emitRoom(room);
    cb?.({ ok: true });
  });

  // Chat corto y reacciones (aplaudir, ¡bingo!, etc.).
  socket.on('chatSend', (data, cb) => {
    const ctx = getRoomPlayer();
    if (!ctx) return cb?.({ ok: false, error: 'Sala no encontrada' });
    const { room, player } = ctx;
    const text = String(data?.text || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!text) return cb?.({ ok: false, error: 'Mensaje vacío' });
    const now = Date.now();
    if (player.lastChatAt && now - player.lastChatAt < 600) {
      return cb?.({ ok: false, error: 'Espera un momento antes de escribir de nuevo.' });
    }
    player.lastChatAt = now;
    const msg = { name: player.name, text, ts: now };
    room.chat = room.chat || [];
    room.chat.push(msg);
    if (room.chat.length > 60) room.chat = room.chat.slice(-60);
    io.to(room.id).emit('chatMessage', msg);
    cb?.({ ok: true });
  });

  // Reacción rápida: vuela por la pantalla de todos y no queda en el chat.
  socket.on('react', (data, cb) => {
    const ctx = getRoomPlayer();
    if (!ctx) return cb?.({ ok: false, error: 'Sala no encontrada' });
    const { room, player } = ctx;
    const now = Date.now();
    if (!REACTIONS.includes(data?.emoji) || now - (player.lastReactAt || 0) < 300) return cb?.({ ok: false });
    player.lastReactAt = now;
    io.to(room.id).emit('reaction', { pid: player.pid, name: player.name, emoji: data.emoji });
    cb?.({ ok: true });
  });

  socket.on('startGame', (data, cb) => {
    const room = rooms.get(socket.data.roomId);
    if (!room) return cb?.({ ok: false, error: 'Sala no encontrada' });
    if (!isHostOf(room)) return cb?.({ ok: false, error: 'Solo el cantor puede empezar.' });
    if (room.state !== 'lobby') return cb?.({ ok: false, error: 'La partida ya empezó.' });

    const problem = startProblem(room);
    if (problem) return cb?.({ ok: false, ...problem });
    beginRound(room);
    cb?.({ ok: true });
  });

  socket.on('drawBall', (data, cb) => {
    const room = rooms.get(socket.data.roomId);
    if (!room) return cb?.({ ok: false, error: 'Sala no encontrada' });
    if (!isHostOf(room)) return cb?.({ ok: false, error: 'Solo el cantor saca bolas.' });
    if (room.state !== 'playing') return cb?.({ ok: false, error: 'La partida no está en curso.' });
    if (gameFinished(room)) return cb?.({ ok: false, error: 'Ya hay ganador. Reinicia para una nueva ronda.' });
    if (room.remainingBalls.length === 0) return cb?.({ ok: false, error: 'Ya salieron todas las bolas.' });
    // Evita dobles clics: no se puede sacar otra balota en el mismo instante.
    if (Date.now() - room.lastDrawAt < TIMING.drawGap) {
      return cb?.({ ok: false, error: 'Espera un momento antes de sacar otra balota.' });
    }

    drawOne(room);
    cb?.({ ok: true });
  });

  socket.on('toggleAutoDraw', (data, cb) => {
    const room = rooms.get(socket.data.roomId);
    if (!room) return cb?.({ ok: false, error: 'Sala no encontrada' });
    if (!isHostOf(room)) return cb?.({ ok: false, error: 'Solo el cantor puede hacer esto.' });
    if (room.state !== 'playing') return cb?.({ ok: false, error: 'La partida no está en curso.' });
    if (gameFinished(room)) return cb?.({ ok: false, error: 'Ya hay ganador. Reinicia para una nueva ronda.' });
    if (room.remainingBalls.length === 0) return cb?.({ ok: false, error: 'Ya salieron todas las bolas.' });

    // El cliente dice cómo debe quedar, así un doble toque en "Pausa" no lo reanuda.
    const on = typeof data?.on === 'boolean' ? data.on : !room.autoDraw;
    if (on) startAutoDraw(room);
    else stopAutoDraw(room);
    emitRoom(room);
    cb?.({ ok: true });
  });

  socket.on('setAutoSpeed', (data, cb) => {
    const room = rooms.get(socket.data.roomId);
    if (!room) return cb?.({ ok: false, error: 'Sala no encontrada' });
    if (!isHostOf(room)) return cb?.({ ok: false, error: 'Solo el cantor puede hacer esto.' });

    const speed = ['lento', 'normal', 'rapido'].includes(data?.speed) ? data.speed : 'normal';
    room.autoSpeed = speed;
    emitRoom(room);
    cb?.({ ok: true });
  });

  socket.on('markCell', (data, cb) => {
    const ctx = getRoomPlayer();
    if (!ctx) return cb?.({ ok: false, error: 'Sala no encontrada' });
    const { room, player } = ctx;
    if (room.state !== 'playing') return cb?.({ ok: false, error: 'La partida no está en curso.' });
    if (player.spectator) return cb?.({ ok: false, error: 'Estás de espectador en esta ronda.' });

    const cardIndex = Number(data?.cardIndex);
    const cellIndex = Number(data?.cellIndex);
    const card = player.cards[cardIndex];
    const cell = card?.cells[cellIndex];
    if (!card || !cell) return cb?.({ ok: false, error: 'Celda inválida' });
    if (cell.free) return cb?.({ ok: false, error: 'El centro es GRATIS.' });
    if (!room.calledNumbers.includes(cell.num)) {
      return cb?.({ ok: false, error: 'Ese número todavía no ha salido.' });
    }

    // El cliente dice cómo debe quedar la casilla, así repetir el toque no la desmarca.
    // Sin ese dato (versión anterior de la app abierta en el móvil) se alterna.
    const set = player.marked[cardIndex];
    const mark = typeof data?.marked === 'boolean' ? data.marked : !set.has(cellIndex);
    if (mark) set.add(cellIndex);
    else set.delete(cellIndex);

    sendYourCards(room, player);

    // Detección automática de premios según el modo de juego
    const ach = evaluateCard(card, set);
    for (const goal of MODE_GOALS[room.gameMode] || []) {
      if (ach[goal]) awardPrize(room, goal, player, cardIndex, ach[goal]);
    }
    if (mark) announceAlmost(room, player, card, set);
    cb?.({ ok: true });
  });

  socket.on('claimBingo', (data, cb) => {
    const ctx = getRoomPlayer();
    if (!ctx) return cb?.({ ok: false, error: 'Sala no encontrada' });
    const { room, player } = ctx;
    if (room.state !== 'playing') return cb?.({ ok: false, error: 'La partida no está en curso.' });
    if (player.spectator) return cb?.({ ok: false, error: 'Estás de espectador en esta ronda.' });

    let found = false;
    let taken = null; // premio más alto que tengo completo, pero que ya estaba entregado
    for (const goal of MODE_GOALS[room.gameMode] || []) {
      const cells = player.cards.map((card, i) => evaluateCard(card, player.marked[i])[goal]);
      const cardIndex = cells.findIndex(Boolean);
      if (cardIndex < 0) continue;
      if (awardPrize(room, goal, player, cardIndex, cells[cardIndex])) found = true;
      else taken = room.winners[goal];
    }

    if (found) return cb?.({ ok: true });
    if (!taken) return cb?.({ ok: false, error: 'Aún no completas el objetivo del modo. Revisa tus cartones.' });
    const mine = taken.players.some((p) => p.pid === player.pid);
    const next = gameFinished(room) ? '' : ' ¡Sigue por el siguiente premio!';
    cb?.({ ok: false, error: (mine ? 'Ese premio ya es tuyo. 🎉' : `Esa jugada ya la ganó ${prizeSummary(taken).name}.`) + next });
  });

  socket.on('resetGame', (data, cb) => {
    const room = rooms.get(socket.data.roomId);
    if (!room) return cb?.({ ok: false, error: 'Sala no encontrada' });
    if (!isHostOf(room)) return cb?.({ ok: false, error: 'Solo el cantor puede reiniciar.' });

    // keepCards: se conservan los cartones de todos y solo se limpian las marcas.
    // start: la ronda empieza de una vez, sin quedarse en la sala de espera.
    const keepCards = data?.keepCards === true;
    const start = data?.start === true;
    clearRound(room); // apostando, si faltó algún ganador, aquí se devuelve la plata
    for (const p of room.players.values()) {
      p.keptCards = keepCards && p.cards.length > 0;
      if (keepCards) {
        p.marked = p.cards.map(() => new Set());
      } else if (start && !room.cardsPerPlayer && p.cards.length) {
        dealCards(room, p, p.cards.length); // modo Libre: otros cartones, la misma cantidad que llevaba
      } else {
        p.cards = [];
        p.marked = [];
      }
    }
    dealShared(room);
    // Quien miraba ya puede jugar. En modo Libre elige sus cartones con la ronda empezada.
    const late = start ? [...room.players.values()].filter((p) => p.spectator && !p.directOnly) : [];
    const problem = start ? startProblem(room) : null;
    room.restarting = start && !problem;
    emitRoom(room);
    room.restarting = false;
    if (start && !problem) {
      late.forEach((p) => { p.spectator = false; });
      beginRound(room);
    } else if (start) sendAllCards(room);
    cb?.({ ok: true, kept: keepCards, started: start && !problem, error: problem?.error });
  });

  // --- Jugar apostando ---
  // El cantor decide si se apuesta y cuánto; quien guarda la plata confirma lo que le llega.
  const money = (event, handler) => socket.on(event, (data, cb) => {
    const ctx = getRoomPlayer();
    if (!ctx) return cb?.({ ok: false, error: 'Sala no encontrada' });
    const { room, player } = ctx;
    if (!room.pot && event !== 'setPot') return cb?.({ ok: false, error: 'Aquí no se está apostando.' });
    const error = handler({ room, player, pot: room.pot, data: data || {}, host: isHostOf(room), keeper: room.pot?.keeper === player.pid });
    if (!error) emitRoom(room);
    cb?.(error ? { ok: false, error } : { ok: true });
  });
  const ONLY_KEEPER = 'Eso solo lo puede hacer quien guarda la plata.';
  // La cuenta que se va a tocar (`pid`) y cuánto (`amount`).
  const personIn = (pot, data) => pot.accounts.get(String(data.pid || ''));

  money('setPot', ({ room, player, data, host }) => {
    if (!host) return 'Solo el cantor puede cambiar las apuestas.';
    if (room.state !== 'lobby') return 'La partida ya empezó.';
    const pot = room.pot || (room.pot = pozo.newPot());
    if (pot.closing) return 'Están cerrando las cuentas.';
    if (data.price !== undefined && !pozo.isMoney(data.price, pozo.LIMITS.price)) return 'El valor del cartón va de $100 a $100.000, de $100 en $100.';
    if (data.buyIn !== undefined && data.buyIn !== 0 && !pozo.isMoney(data.buyIn)) return 'Ese monto no es válido.';
    if (data.first !== undefined && !(Number.isInteger(data.first) && data.first >= 5 && data.first <= 95)) return 'La línea se puede llevar entre 5% y 95%.';
    for (const field of ['price', 'buyIn', 'first']) if (data[field] !== undefined) pot[field] = data[field];
    if (typeof data.on === 'boolean') pot.on = data.on;
    if (!playerByPid(room, pot.keeper) && !pozo.held(pot)) pot.keeper = player.pid; // de entrada, el cantor
    for (const p of room.players.values()) pozo.accountOf(pot, p);
    const phone = pozo.cleanPhone(data.phone);
    if (phone && pot.keeper === player.pid) pozo.accountOf(pot, player).phone = phone;
    pozo.seatKeeper(pot, !keeperOf(room)?.directOnly);
    return null;
  });

  // Quién guarda la plata, y su Nequi. Ella misma también puede escribir su número.
  money('setKeeper', ({ room, pot, data, host, keeper }) => {
    const next = playerByPid(room, String(data.pid || ''));
    if (!host && !(keeper && next?.pid === pot.keeper)) return 'Solo el cantor puede cambiar quién guarda la plata.';
    if (!next) return 'Esa persona ya no está en la sala.';
    const phone = pozo.cleanPhone(data.phone);
    if (data.phone && !phone) return 'Ese número no parece un celular: son 10 números y empieza por 3.';
    const acc = pozo.accountOf(pot, next);
    if (phone) acc.phone = phone;
    if (pot.keeper !== next.pid) {
      pot.keeper = next.pid;
      pozo.seatKeeper(pot, !next.directOnly);
      tellMoney(room, next.pid, { type: 'keeper', amount: pozo.held(pot) - pozo.balanceOf(pot, next.pid) });
    }
    return null;
  });

  // "Ya los pasé": queda por confirmar hasta que quien guarda la plata la vea en su Nequi.
  money('potSent', ({ room, player, pot, data, keeper }) => {
    if (!pot.on || pot.closing) return 'Ahora no se está apostando.';
    if (keeper) return 'Tú guardas la plata: anota lo tuyo en la lista.';
    if (player.directOnly) return 'Estás dirigiendo el juego (sin cartones).';
    const amount = data.amount === undefined ? pot.buyIn : data.amount;
    if (!pozo.isMoney(amount)) return 'Escribe cuánto pasaste, de $100 en $100.';
    const phone = pozo.cleanPhone(data.phone);
    if (data.phone && !phone) return 'Ese número no parece un celular: son 10 números y empieza por 3.';
    const acc = pozo.accountOf(pot, player);
    if (phone) acc.phone = phone;
    acc.pending = amount;
    tellMoney(room, pot.keeper, { type: 'sent', name: player.name, amount });
    return null;
  });
  // Su Nequi, para que al final le pasen lo suyo. Solo lo ve quien guarda la plata.
  money('potPhone', ({ pot, player, data }) => {
    const phone = pozo.cleanPhone(data.phone);
    if (!phone) return 'Ese número no parece un celular: son 10 números y empieza por 3.';
    pozo.accountOf(pot, player).phone = phone;
    return null;
  });
  money('potUnsent', ({ pot, player }) => {
    pozo.accountOf(pot, player).pending = 0;
    return null;
  });
  // "Me llegó" (o no). `amount` es lo que se veía al tocar, por si justo cambió.
  money('potConfirm', ({ room, pot, data, keeper }) => {
    if (!keeper) return ONLY_KEEPER;
    const acc = personIn(pot, data);
    if (!acc?.pending || acc.pending !== data.amount) return 'Eso acaba de cambiar. Mira la lista otra vez.';
    const { pending } = acc;
    if (data.ok === false) acc.pending = 0;
    else pozo.deposit(acc, pending);
    tellMoney(room, acc.pid, { type: data.ok === false ? 'no' : 'ok', amount: pending });
    return null;
  });
  // Plata en la mano: quien la guarda anota lo que le dieron o lo que devolvió.
  money('potCash', ({ room, pot, data, keeper }) => {
    if (!keeper) return ONLY_KEEPER;
    const acc = personIn(pot, data);
    if (!acc) return 'Esa persona ya no está en la sala.';
    const all = data.back && acc.balance > 0 && data.amount === acc.balance; // un empate puede dejar saldos como $9.233
    if (!all && !pozo.isMoney(data.amount)) return 'Escribe cuánto, de $100 en $100.';
    if (data.back) {
      if (pot.round) return 'Se puede devolver cuando termine la ronda, desde la sala.';
      if (data.amount > acc.balance) return 'No tiene tanto saldo.';
      pozo.withdraw(acc, data.amount);
    } else pozo.deposit(acc, data.amount);
    acc.auto = false;
    if (acc.pid !== pot.keeper) tellMoney(room, acc.pid, { type: data.back ? 'back' : 'ok', amount: data.amount });
    return null;
  });
  money('potRest', ({ player, data }) => {
    player.resting = data.on === true;
    return null;
  });
  // Cerrar las cuentas: se deja de jugar y se ve cuánto le toca a cada quien. También se puede volver.
  money('potClose', ({ room, pot, data, host, keeper }) => {
    if (!host && !keeper) return ONLY_KEEPER;
    if (data.on === false) {
      pot.closing = false;
      return null;
    }
    if (room.state !== 'lobby') return 'Primero hay que terminar la ronda.';
    const waiting = [...pot.accounts.values()].filter((a) => a.pending).map((a) => a.name);
    if (waiting.length) return `Falta confirmar lo que pasó ${joinNames(waiting)}.`;
    pot.closing = true;
    return null;
  });
  money('potPaid', ({ room, pot, data, keeper }) => {
    if (!keeper) return ONLY_KEEPER;
    const acc = personIn(pot, data);
    if (!pot.closing || !acc || acc.pid === pot.keeper) return 'Primero hay que cerrar las cuentas.';
    if (data.on === false) [acc.balance, acc.sent] = [acc.balance + acc.sent, 0];
    else {
      if (!acc.balance) return 'A esa persona no le queda nada por pagar.';
      tellMoney(room, acc.pid, { type: 'paid', amount: acc.balance });
      [acc.sent, acc.balance] = [acc.sent + acc.balance, 0];
    }
    return null;
  });
  // Ya se le pagó a todos: se borran las cuentas y se vuelve a jugar sin apostar.
  money('potEnd', ({ room, pot, host, keeper }) => {
    if (!host && !keeper) return ONLY_KEEPER;
    const owed = [...pot.accounts.values()].filter((a) => a.balance && a.pid !== pot.keeper).map((a) => a.name);
    if (!pot.closing || owed.length) return `Falta pagarle a ${joinNames(owed) || 'alguien'}.`;
    closedPots.add(pot.id);
    const { phone } = pot.accounts.get(pot.keeper) || {};
    room.pot = pozo.newPot(pot);
    const next = keeperOf(room);
    if (next) pozo.accountOf(room.pot, next).phone = phone;
    return null;
  });

  // --- La TV ---
  // Muestra la sala en grande y canta, pero no juega ni dirige: no va en la lista de jugadores.
  // Abre su propia sala (o vuelve a la que tenía) y la dirige el primero que entre.
  const showOnScreen = (room, key, voice) => {
    socket.data.screen = { roomId: room.id, key };
    room.screens.set(key, { id: socket.id, online: true, voice });
    socket.join(room.id);
  };
  socket.on('openScreen', (data, cb) => {
    try {
      const mine = socket.data.screen;
      if (mine && rooms.has(mine.roomId)) return cb?.({ ok: true, ...mine });
      const old = rooms.get(String(data?.roomId || ''));
      const known = !!old?.screens.has(String(data?.key || ''));
      if (!known) socket.data.wanted = { roomId: String(data?.roomId || ''), key: String(data?.key || '') }; // si un celular la recupera, vuelve a ella
      const room = known ? old : newRoom();
      const key = known ? String(data.key) : makeKey();
      showOnScreen(room, key, data?.voice === true);
      emitRoom(room);
      cb?.({ ok: true, roomId: room.id, key });
    } catch (e) {
      cb?.({ ok: false, error: 'No se pudo abrir la sala' });
    }
  });

  // La TV se quedó sin sonido, o le volvió: así se sabe si canta ella o el celular del cantor.
  socket.on('screenVoice', (data) => {
    const room = rooms.get(socket.data.screen?.roomId);
    const screen = room?.screens.get(socket.data.screen.key);
    if (!screen) return;
    screen.voice = data?.voice === true;
    emitRoom(room);
  });

  // Quien ya tiene una sala en su celular la pasa a la TV con el código que ella muestra.
  socket.on('attachScreen', (data, cb) => {
    const room = rooms.get(socket.data.roomId);
    if (!room) return cb?.({ ok: false, error: 'Sala no encontrada' });
    if (!isHostOf(room)) return cb?.({ ok: false, error: 'Solo el cantor puede conectar la TV.' });
    const from = rooms.get(String(data?.code || '').trim().toUpperCase());
    if (from === room) {
      return cb?.({ ok: false, error: screensOn(room).length ? 'Esa TV ya muestra esta sala.' : 'Ese es el código de tu sala. Escribe el que sale en la TV.' });
    }
    if (!from || !screensOn(from).length) return cb?.({ ok: false, error: 'No encontramos esa TV. Revisa el código que muestra.' });
    if (from.players.size) return cb?.({ ok: false, error: 'En la sala de esa TV ya hay gente. Que salgan de ella y vuelve a intentarlo.' });
    for (const [key, screen] of from.screens) moveScreen(key, screen, from, room);
    closeRoom(from);
    emitRoom(room);
    cb?.({ ok: true });
  });

  // Quitar la TV de la sala: vuelve a quedar con una propia, esperando a quien entre.
  socket.on('detachScreens', (data, cb) => {
    const room = rooms.get(socket.data.roomId);
    if (!room) return cb?.({ ok: false, error: 'Sala no encontrada' });
    if (!isHostOf(room)) return cb?.({ ok: false, error: 'Solo el cantor puede quitar la TV.' });
    for (const [key, screen] of room.screens) {
      if (!screen.online) continue;
      const own = newRoom();
      moveScreen(key, screen, room, own);
      emitRoom(own);
    }
    room.screens.clear();
    emitRoom(room);
    cb?.({ ok: true });
  });

  socket.on('disconnect', () => {
    if (socket.data.screen) {
      const { roomId, key } = socket.data.screen;
      const shown = rooms.get(roomId);
      const screen = shown?.screens.get(key);
      if (!screen || screen.id !== socket.id) return; // ya volvió desde otra conexión
      screen.online = false;
      handleIfEmpty(shown);
      emitRoom(shown);
      return;
    }
    const room = rooms.get(socket.data.roomId);
    const key = socket.data.playerKey;
    if (!room || !key) return;
    const player = room.players.get(key);
    if (!player) return;
    const [other] = openTabs(key).filter((s) => s !== socket);
    if (other) { // la sigue teniendo abierta en otra pestaña, o ya volvió desde otra conexión
      player.id = other.id;
      return;
    }

    // El jugador NO se borra: queda "desconectado" y puede volver a entrar.
    player.online = false;
    player.id = null;

    // Si era el cantor, se le espera un momento antes de pasarle el mando a otro.
    if (room.hostKey === key) passHostLater(room);

    handleIfEmpty(room);
    emitRoom(room);
  });
});

// ---------------------------------------------------------------------------
// Arranque
// ---------------------------------------------------------------------------
function localAddresses() {
  const out = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) out.push(net.address);
    }
  }
  // Primero la de la Wi‑Fi de casa: es la que va en el código QR.
  const rank = (ip) => (/^192\.168\./.test(ip) ? 0 : /^(10|172\.(1[6-9]|2\d|3[01]))\./.test(ip) ? 1 : 2);
  return out.sort((a, b) => rank(a) - rank(b));
}

function start() {
  server.listen(PORT, '0.0.0.0', () => {
    const hostname = os.hostname().replace(/\.local$/i, '');
    console.log('');
    console.log('  🎱  BINGO FAMILIAR  🎱');
    console.log('  ================================');
    console.log('  Abre ESTE dispositivo (el cantor) en:');
    console.log(`    http://localhost:${PORT}`);
    console.log('');
    console.log('  Y los demás dispositivos (misma Wi-Fi) en:');
    for (const ip of localAddresses()) {
      console.log(`    http://${ip}:${PORT}`);
    }
    console.log('  O con el nombre fácil (iPhone y Mac):');
    console.log(`    http://${hostname}.local:${PORT}`);
    console.log('  ================================');
    console.log('');
  });

  // Red de seguridad: un error inesperado no debe tumbar el juego familiar.
  process.on('uncaughtException', (err) => {
    console.error('[aviso] Error inesperado ignorado:', err && err.message);
  });
  process.on('unhandledRejection', (reason) => {
    console.error('[aviso] Promesa rechazada ignorada:', reason && reason.message);
  });
}

// `node server.js` arranca el juego; las pruebas lo cargan con require() sin arrancarlo.
if (require.main === module) start();

module.exports = { server, io, rooms, TIMING, AUTO_SPEEDS, sealer, closedPots };
