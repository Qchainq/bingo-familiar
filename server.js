const path = require('path');
const fs = require('fs');
const http = require('http');
const os = require('os');
const crypto = require('crypto');
const zlib = require('zlib');
const { execFileSync } = require('child_process');
const express = require('express');
const compression = require('compression');
const { Server } = require('socket.io');
const pozo = require('./pozo.js');
const { GOAL_SETS, MODES, MODE_GOALS, completed } = require('./public/comun/figuras.js');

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
  away: 2 * 60 * 1000, // en la sala de espera, quien lleva este rato desconectado sale de la lista
  here: 1200, // lo que se espera a que un celular diga si alguien lo está mirando
  look: 2000, // mientras alguien espera ese puesto, cada cuánto se vuelve a mirar
};

const PUBLIC_DIR = path.join(__dirname, 'public');

// Versión de los recursos estáticos según su fecha de modificación. Se incrusta en
// las URLs (?v=...) para poder cachearlos y que al cambiar un archivo se tome el nuevo.
function assetVersion() {
  let v = 0;
  for (const f of ['index.html', 'style.min.css', 'app.min.js', 'tv.html', 'tv.min.css', 'tv.min.js', 'vendor/qrcode.min.js', 'vendor/socket.io.min.js', 'fonts/figtree.woff2',
    'favicon.svg', 'favicon-32.png', 'favicon.ico', 'apple-touch-icon.png',
    'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'compartir.jpg']) {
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

// Las grabaciones casi nunca cambian: llevan su propia versión, para que cada aparato las baje una sola
// vez aunque se publique otra del juego. La calcula scripts/build-br.js.
function voiceVersion() {
  try { return fs.readFileSync(path.join(PUBLIC_DIR, 'audio/version.txt'), 'utf8').trim(); } catch (e) { return assetVersion(); }
}

// Las dos páginas, la del juego ("/") y la de la TV ("/tv"), se sirven con la versión actual
// incrustada en las URLs de sus recursos. El CSS va incrustado en el HTML para ahorrar la
// petición que bloquea el pintado. Se arman (y se comprimen al máximo) una vez por versión.
const built = new Map();
function buildPage(page, cssFile, android) {
  const version = assetVersion();
  const key = `${page} ${android}`;
  if (built.get(key)?.version !== version) {
    let raw = fs.readFileSync(path.join(PUBLIC_DIR, page), 'utf8');
    try {
      const css = fs.readFileSync(path.join(PUBLIC_DIR, cssFile), 'utf8');
      raw = raw.replace(`<link rel="stylesheet" href="${cssFile}?v=__V__" />`, () => `<style>${css}</style>`);
    } catch (e) { /* si no hay CSS, queda el <link> */ }
    // "viewport-fit=cover" es para el notch del iPhone. En Android haría que la página pasara por
    // debajo de la barra de la hora y la de los botones, y hay navegadores que no avisan cuánto tapan.
    if (android) raw = raw.replace(', viewport-fit=cover', '');
    const html = raw.replace('<!-- vista previa -->', () => preview(PUBLIC_URL)).replace(/__V__/g, version).replace(/__VOZ__/g, voiceVersion());
    built.set(key, { version, html, br: zlib.brotliCompressSync(html) });
  }
  return built.get(key);
}

// Lo que se ve al mandar el enlace por WhatsApp: imagen, título y texto. Con el código de una sala abierta
// dice de quién es. La imagen (compartir.jpg) va con la dirección completa y pesa menos de 300 KB, porque si no
// WhatsApp no la muestra: https://developers.facebook.com/documentation/business-messaging/whatsapp/link-previews/
const PUBLIC_URL = (process.env.RENDER_EXTERNAL_URL || '').replace(/\/$/, ''); // la dirección de internet, que Render da sola
const htmlSafe = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function preview(origin, code = '') {
  const room = code && rooms.get(code);
  const host = room && (room.players.get(room.ownerKey) || room.players.get(room.hostKey));
  const title = host ? `Únete al bingo de ${host.name}` : code ? 'Te invitaron a jugar bingo' : 'Bingo Familiar';
  const text = room ? `Sala ${code} · Toca para recibir tu cartón y jugar desde tu celular. No hay que instalar nada.`
    : 'Cada quien con su cartón, desde su celular. Entra, escribe tu nombre y a jugar en familia.';
  return Object.entries({
    'og:type': 'website', 'og:site_name': 'Bingo Familiar', 'og:locale': 'es_CO', 'og:title': title, 'og:description': text, 'og:url': `${origin}/${code}`,
    'og:image': `${origin}/compartir.jpg?v=__V__`, 'og:image:type': 'image/jpeg', 'og:image:width': 1200, 'og:image:height': 630, 'og:image:alt': 'Bingo Familiar: balotas y cartones',
  }).map(([property, content]) => `<meta property="${property}" content="${htmlSafe(content)}" />`).concat(
    `<meta name="description" content="${htmlSafe(text)}" />`, '<meta name="twitter:card" content="summary_large_image" />').join('\n  ');
}
// Los que arman la vista previa. Solo a ellos se les personaliza con la sala y la dirección por la que
// entraron; las personas reciben la página ya comprimida, igual para todas.
const PREVIEWERS = /WhatsApp|facebookexternalhit|Twitterbot|TelegramBot|Slackbot|Discordbot|LinkedInBot/i;
const ROOM_PATH = /^\/([A-HJ-NP-Z2-9]{4})$/i; // con las letras de los códigos (CODE_CHARS): /info no es una sala

const sendPage = (page, cssFile) => (req, res) => {
  try {
    const agent = req.get('user-agent') || '';
    const { version, html, br } = buildPage(page, cssFile, /Android/i.test(agent));
    if (PREVIEWERS.test(agent)) {
      const https = /^https/.test(req.get('x-forwarded-proto') || req.protocol); // Render atiende el https por delante
      const origin = PUBLIC_URL || `http${https ? 's' : ''}://${req.get('host')}`;
      const code = ROOM_PATH.exec(req.path)?.[1] || ROOM_PATH.exec(`/${req.query.room}`)?.[1] || '';
      const fill = (tags) => tags.replace(/__V__/g, version);
      return res.set('Cache-Control', 'no-store').type('html').send(html.replace(fill(preview(PUBLIC_URL)), () => fill(preview(origin, code.toUpperCase()))));
    }
    const small = /\bbr\b/.test(req.get('accept-encoding') || '');
    res.vary('User-Agent');
    res.vary('Accept-Encoding');
    if (small) res.setHeader('Content-Encoding', 'br');
    res.setHeader('X-Bingo', version); // sw.js: así sabe que contestó el bingo y no la página de espera de Render
    // no-cache + ETag: el navegador revalida y recibe 304 si no cambió (recargas rápidas).
    res.setHeader('Cache-Control', 'no-cache');
    res.type('html').send(small ? br : html);
  } catch (e) {
    res.status(500).send('Error al cargar el juego');
  }
};
const sendHome = sendPage('index.html', 'style.min.css');
app.get('/', sendHome);
app.get(ROOM_PATH, sendHome); // el enlace de una sala: /F4K7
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

// Un enlace copiado con algo de más («/F4K7/», «/F4K7).») o con el código mal escrito: a su sala o a la portada,
// y no a un error en inglés. Lo que pide la propia página (una imagen, una grabación) sí contesta que no existe.
app.use((req, res, next) => {
  if (!/^(GET|HEAD)$/.test(req.method) || path.extname(req.path).length > 1 || !req.accepts('html')) return next();
  const code = /^\/([A-HJ-NP-Z2-9]{4})(?:%[0-9A-F]{2}|\W)*$/i.exec(req.path)?.[1];
  res.redirect(code ? `/${code}` : '/');
});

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
  for (const other of everyone(room)) { // también los de quien lleva rato sin estar: los conserva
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
  const fits = (card) => { const hit = hitIn(card, marks(card)); return !open.some((g) => completed(g, hit)); };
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
const cleanName = (value) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, 20).trim();
// Cada navegador guarda su propia marca (`device`). Los que ya usó una persona la reconocen sin preguntar.
const knows = (who, device) => !!device && (who.devices || []).includes(device);
const cleanDevice = (value) => String(value || '').slice(0, 40);
function takeLeft(room, device, name) {
  const i = room.left.findIndex((p) => knows(p, device) || sameName(p.name, name));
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
//   away: Map(playerKey -> player) (llevan rato desconectados: no salen en la lista, pero su puesto los espera),
//   claims: Map(socket -> { id, pid, name, … }) (quienes dicen ser alguien de la sala y esperan que les digan que sí),
//   pot: null o las cuentas de cuando se juega apostando (ver pozo.js)
// }
// player = { key, id (socket actual o null), name, devices (los navegadores que ha usado), online, offAt, cards, marked,
//   sitOut (mira esta ronda porque no la pagó), resting (pidió no jugar la próxima) }

// Sala nueva. La que abre una TV nace sin nadie: la dirige el primero que entre.
function newRoom(prefs, id = makeRoomId()) {
  const room = {
    id,
    hostKey: null,
    ownerKey: null, // creador de la sala: recupera el rol de cantor si vuelve
    players: new Map(),
    away: new Map(),
    claims: new Map(),
    screens: new Map(),
    autoTimer: null,
    sweepTimer: null,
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
  room.away.clear();
  endClaims(room);
  Object.assign(room, {
    hostKey: null, ownerKey: null, hostTimer: null, gameMode: 'linea-completa', autoSpeed: 'normal', restarting: false, chat: [],
    pot: null, qr: null, copy: null, recovered: null, // las cuentas no se pierden: cada celular tiene su copia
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
  clearTimeout(room.sweepTimer);
  rooms.delete(room.id);
  endClaims(room);
}

function newPlayer(socket, name, extra) {
  return { key: makeKey(), pid: makeKey(), id: socket.id, name, directOnly: false, spectator: false, sitOut: false, resting: false, online: true, devices: [], cards: [], marked: [], ...extra };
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
    claims: [...room.claims.values()].map(({ id, pid, name }) => ({ id, pid, name })), // quieren volver a su puesto
    pot: potState(room), // null: aquí nunca se ha jugado apostando
  };
}

// A cada aparato la sala le llega entera una sola vez; después, solo lo que cambió (comun/estado.js).
// Con 13 personas apostando, eran 5,6 KB por balota en cada celular. Comprimir los mensajes daría algo
// parecido, pero a los iPhone con iOS 15 se les cae la conexión: https://bugs.webkit.org/show_bug.cgi?id=228296
// `rev` cuenta las novedades: a quien se haya perdido una (estaba en otra sala, acaba de entrar) le va entera.
function sendRoom(room) {
  const now = roomState(room);
  const { rev, parts: before } = room.sent || { rev: 0, parts: {} };
  const parts = {};
  const changed = { id: room.id };
  for (const [key, value] of Object.entries(now)) {
    parts[key] = JSON.stringify(value);
    if (parts[key] !== before[key]) changed[key] = value;
  }
  room.sent = { rev: rev + 1, parts };
  for (const id of io.sockets.adapter.rooms.get(room.id) || []) {
    const s = io.sockets.sockets.get(id);
    if (!s) continue;
    const { seen } = s.data;
    if (s.handshake.auth?.changes && seen?.room === room && seen.rev === rev) s.emit('roomChange', changed);
    else s.emit('roomUpdate', now);
    s.data.seen = { room, rev: rev + 1 };
  }
}

function emitRoom(room) {
  sweep(room);
  sendRoom(room);
  reviewClaims(room);
  saveCopy(room);
}

// ---------------------------------------------------------------------------
// Una persona, un puesto: que nadie salga repetido en la lista
// ---------------------------------------------------------------------------
// Una página no puede saber que otro navegador es el mismo celular. Lo que sí se ve es el nombre: en
// una sala no hay dos iguales. A quien escribe uno que ya está se le pregunta si es esa persona.
const everyone = (room) => [...room.players.values(), ...room.away.values()];

// De quién es ese nombre: de alguien que está o estuvo hace un rato, o de quien se fue y dejó plata.
function whoHas(room, name, device) {
  const same = everyone(room).filter((p) => sameName(p.name, name));
  const player = same.find((p) => knows(p, device)) || same[0];
  if (player) return { pid: player.pid, name: player.name, devices: player.devices, player };
  const acc = accountFor(room, name);
  return acc && guarded(room, acc.pid) ? { pid: acc.pid, name: acc.name, devices: acc.devices } : null;
}

// ¿Hay plata de otros de por medio? Entonces no basta con decir «soy yo»: alguien de la sala lo confirma.
function guarded(room, pid) {
  const { pot } = room;
  const acc = pot?.accounts.get(pid);
  if (!acc) return false;
  if (pozo.hasMoves(acc) && !acc.auto) return true;
  return pid === pot.keeper && [...pot.accounts.values()].some((a) => a.pid !== pid && (pozo.hasMoves(a) || a.llave));
}

// ¿Alguien está mirando ese puesto ahora mismo? Un celular guardado, o con otra app encima, sigue
// «conectado» un rato: se le pregunta y, si no contesta que sí, es que ya no hay nadie ahí.
const watched = (key) => new Promise((done) => {
  if (!key || !openTabs(key).length) return done(false);
  io.to(tabsOf(key)).timeout(TIMING.here).emit('here', (err, answers) => done((answers || []).includes(true)));
});

// Quién puede decir que sí: el cantor y quien guarda la plata (y, si ese puesto se está usando, quien lo usa).
const canVouch = (room, player, claim) => player.key === room.hostKey || player.pid === room.pot?.keeper || player.pid === claim.pid;

function dropClaim(socket) {
  const { room } = socket.data.claiming || {};
  socket.data.claiming = null;
  if (room?.claims.delete(socket)) emitRoom(room);
}
function endClaims(room) {
  const claims = [...room.claims.entries()];
  room.claims.clear();
  for (const [socket, claim] of claims) {
    socket.data.claiming = null;
    claim.cb?.({ ok: false, gone: true, error: 'Esa sala se cerró.' });
  }
}
// Se llama con cada cambio de la sala: si ya no hace falta preguntar, entra; si no, se le dice a quién se le preguntó.
function reviewClaims(room) {
  for (const claim of [...room.claims.values()]) {
    const who = whoHas(room, claim.name);
    if (!who || (!who.player?.online && !guarded(room, who.pid))) {
      claim.enter();
      continue;
    }
    claim.pid = who.pid;
    const by = [...room.players.values()].filter((p) => p.online && p.pid !== claim.pid && canVouch(room, p, claim)).map((p) => p.name);
    const news = JSON.stringify({ name: claim.name, by, busy: !!who.player?.online && claim.busy, money: guarded(room, who.pid) });
    if (claim.told !== news) claim.socket.emit('claimWait', JSON.parse(news));
    claim.told = news;
  }
}

// En la sala de espera, quien lleva rato desconectado deja de salir en la lista. No pierde nada: al
// volver desde el mismo navegador recupera su puesto. Con saldo sin entregar se queda a la vista.
function sweep(room) {
  clearTimeout(room.sweepTimer);
  room.sweepTimer = null;
  if (room.state !== 'lobby' || ![...room.players.values()].some((p) => p.online)) return;
  let next = Infinity;
  for (const p of [...room.players.values()]) {
    const acc = room.pot?.accounts.get(p.pid);
    if (p.online || p.key === room.hostKey || acc?.balance || acc?.pending || p.pid === room.pot?.keeper) continue;
    const wait = (p.offAt || 0) + TIMING.away - Date.now();
    if (wait > 0) {
      next = Math.min(next, wait);
      continue;
    }
    room.players.delete(p.key);
    room.away.set(p.key, p);
  }
  if (next < Infinity) room.sweepTimer = setTimeout(() => { if (rooms.get(room.id) === room) emitRoom(room); }, next + 20).unref();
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

// Lo que ve toda la sala. Las llaves de cada quien no van aquí: solo las recibe quien guarda la plata.
function potState(room) {
  const { pot } = room;
  if (!pot) return null;
  for (const p of room.players.values()) if (!p.directOnly || p.pid === pot.keeper) Object.assign(pozo.accountOf(pot, p), { name: p.name, devices: p.devices });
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
    llave: pot.accounts.get(pot.keeper)?.llave || '',
    qr: pot.qr ? { id: pot.qr, ready: room.qr?.id === pot.qr } : null, // la imagen se pide aparte (getPotQr)
    rounds: pot.rounds,
    closing: pot.closing,
    held: pozo.held(pot),
    safe: potSecret.safe, // las cuentas sobreviven a un reinicio del servidor
    round: round && { total: pozo.sum(round.stakes), prizes: round.prizes, paid: round.paid },
    people: [...pot.accounts.values()].map((a) => {
      const p = playerByPid(room, a.pid);
      return {
        pid: a.pid, name: a.name, balance: a.balance, pending: a.pending, put: a.put, took: a.took, sent: a.sent,
        stake: round?.stakes[a.pid] || 0, hasLlave: !!a.llave, here: !!p, plays: !p?.directOnly, resting: !!p?.resting,
      };
    }),
  };
}

// El QR es de quien guarda la plata: si cambia la persona, ya no sirve.
function changeKeeper(room, pid) {
  if (room.pot.keeper === pid) return;
  room.pot.keeper = pid;
  room.pot.qr = '';
  room.qr = null;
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
    players: everyone(room).map((p) => ({
      key: p.key, pid: p.pid, name: p.name, devices: p.devices, directOnly: p.directOnly, wins: p.wins || 0, resting: p.resting, count: p.cards.length,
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
  sendLlaves(room);
}
const sendCopy = (room, to, copy) => to.emit('potCopy', { roomId: room.id, copy });
function sendLlaves(room) {
  const keeper = room.pot && keeperOf(room);
  if (!keeper) return;
  io.to(tabsOf(keeper.key)).emit('potLlaves', Object.fromEntries([...room.pot.accounts.values()].filter((a) => a.llave).map((a) => [a.pid, a.llave])));
}
// ¿Esa copia es de unas cuentas que ya se pagaron?
const isSettled = (copyText) => !!copyText && closedPots.has(sealer.open(copyText)?.id);
// Quien entra o vuelve recibe la copia que haya, aunque no haya cambiado nada. Si la suya es de unas cuentas
// que se pagaron mientras no estaba, la borra: si no, su celular le seguiría diciendo que tiene plata.
function greetWithPot(room, socket, copyText) {
  if (room.copy) sendCopy(room, socket, room.copy.text);
  else if (isSettled(copyText)) sendCopy(room, socket, null);
  sendLlaves(room);
}

// Lo que tiene cada quien, para saber si se ha movido plata desde que se recuperó la sala.
const moneyNow = (pot) => JSON.stringify([pot.id, pot.rounds, [...pot.accounts.values()].filter(pozo.hasMoves).map((a) => [a.pid, a.put, a.took, a.balance, a.pending, a.sent])]);

// La sala con ese código, recuperándola de la copia si ya no está. Si llega una copia más nueva que
// la que se usó y todavía no se ha movido plata, vale la más nueva.
function findRoom(roomId, copyText) {
  const room = rooms.get(roomId);
  const fresh = room && !room.pot && !everyone(room).length; // la dejaron todos y solo queda la TV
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
  for (const { count, device, devices = [device], ...saved } of copy.players) {
    // A quien ya había traído una copia más vieja, o salió y volvió a entrar, no se le repite: si está
    // conectado, sigue en el puesto que tiene; si no, vale el de esta copia.
    const same = everyone(room).filter((p) => p.key === saved.key || p.pid === saved.pid || sameName(p.name, saved.name));
    const here = same.find((p) => p.online) || same.find((p) => p.key === saved.key && room.players.has(p.key));
    for (const p of same) if (p !== here) for (const list of [room.players, room.away]) list.delete(p.key);
    if (here) {
      for (const role of ['hostKey', 'ownerKey']) if (room[role] === saved.key) room[role] = here.key;
      continue;
    }
    const player = newPlayer({ id: null }, saved.name, { ...saved, devices: devices.filter(Boolean), online: false, offAt: Date.now() });
    room.players.set(player.key, player);
    if (count && !player.directOnly) dealCards(room, player, room.cardsPerPlayer || count);
  }
  dealShared(room); // y a los que ya habían vuelto con una copia más vieja, los cartones que se fijaron después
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
function dropTabs(room, key, keep) {
  const tabs = openTabs(key).filter((s) => s !== keep);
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
// Entonces la dirige quien llega, si juega. Quien solo mira, únicamente si no hay nadie más: si no, no habría quien empezara otra.
const takesLead = (room, player) => hostIsGone(room)
  && (!player.spectator || ![...room.players.values()].some((p) => p.online && p !== player));

// Voces de narración disponibles (cada una en public/audio/<id>/).
const VOICE_IDS = ['jorge', 'gonzalo', 'tomas', 'salome', 'dalia', 'elena', 'alvaro', 'elvira'];
const REACTIONS = ['👏', '🎉', '😂', '😱', '❤️'];
// Premio que se está jugando ahora: el primero del modo que nadie ha ganado.
const hitIn = (card, marked) => (i) => card.cells[i].free || marked.has(i);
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
    // Quien no alcanzó a elegir cartones (modo Libre) ya no juega esta: con balotas de sobra ganaría sin jugar.
    for (const p of room.players.values()) if (!p.directOnly && !p.cards.length) p.spectator = true;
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
  // La app solo manda textos, números y sí/no. Un objeto donde va un texto no lo mandó ella: se quita, y no hay error.
  socket.use(([, data], next) => {
    if (data && typeof data === 'object') for (const k of Object.keys(data)) if (data[k] && typeof data[k] === 'object') delete data[k];
    next();
  });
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

  // Con la ronda empezada también se juega: recibe sus cartones ya mismo (en modo Libre, los elige).
  // Apostando no se cobra sin preguntar: entra mirando y, si quiere jugar esta ronda, la paga.
  // Si ya hay ganador, entra como ESPECTADOR: mira y juega en la próxima.
  const joinRound = (room, player) => {
    if (room.state === 'lobby' || player.directOnly) return false;
    const late = roundIsOn(room);
    const unpaid = room.pot?.round && !room.pot.round.stakes[player.pid];
    if (unpaid) Object.assign(player, { cards: [], marked: [], spectator: true, sitOut: true });
    else if (!late && !player.cards.length) player.spectator = true;
    else if (late && room.cardsPerPlayer && !player.cards.length) dealLate(room, player, room.cardsPerPlayer);
    return late;
  };

  // Llevaba rato sin estar: los cartones que tenía son de otra ronda, así que a esta llega tarde.
  const missedRound = (room, player) => {
    if (room.state !== 'lobby') Object.assign(player, { cards: [], marked: [], almost: null, keptCards: false, spectator: false, sitOut: false });
    else player.marked = player.cards.map(() => new Set());
  };

  // Vuelve a su puesto, con lo que tenía. `moved`: viene de otro navegador, y el de antes lo suelta.
  const comeBack = (room, player, cb, { device, moved, copy } = {}) => {
    const { key } = player;
    player.id = socket.id;
    player.online = true;
    if (device && !knows(player, device)) player.devices = [...(player.devices || []), device].slice(-6);
    const wasAway = room.away.delete(key);
    if (wasAway) missedRound(room, player);
    enter(room, player);
    if (moved) for (const s of dropTabs(room, key, socket)) s.emit('youWereRemoved', { moved: true, roomId: room.id });
    const late = wasAway && joinRound(room, player);
    if (wasAway) dealShared(room);
    cancelCleanup(room);
    // El creador de la sala recupera el rol de cantor al volver (p. ej. tras
    // bloquear el móvil): el traspaso por desconexión es solo temporal.
    if (room.ownerKey === key) {
      room.hostKey = key;
    } else if (takesLead(room, player)) {
      room.hostKey = key; // si el cantor no está, el primero que vuelve toma el rol
    }
    if (room.hostKey === key) { // volvió a tiempo: ya no hay que buscarle reemplazo
      clearTimeout(room.hostTimer);
      room.hostTimer = null;
    }
    if (!player.spectator) resumeAutoDraw(room);

    // Enviar estado actual y sus cartones/marcas tal como estaban.
    emitRoom(room);
    sendYourCards(room, player);
    socket.emit('chatLog', room.chat || []);
    greetWithPot(room, socket, copy);
    if (late) announceLate(room, player);
    cb?.({
      ok: true, roomId: room.id, key, pid: player.pid, isHost: key === room.hostKey, directOnly: !!player.directOnly,
      spectator: !!player.spectator, name: player.name, clock: Date.now(), returned: true, late: late && !player.spectator, recovered: room.recovered && { refunded: room.recovered.refunded },
    });
  };

  // Dice que es alguien que ya está en la sala. Si nadie usa ese puesto y no hay plata de por medio, entra
  // de una vez; si no, espera a que le digan que sí. `cb` se contesta cuando se sepa.
  const claimSeat = async (room, who, data, cb) => {
    const enterNow = () => join(data, cb, true);
    const turn = { room };
    let claim = null;
    socket.data.claiming = turn;
    for (;;) {
      const busy = await watched(whoHas(room, who.name)?.player?.key);
      if (!socket.connected || socket.data.claiming !== turn) return; // ya entró, se fue o no quiere esperar
      if (rooms.get(room.id) !== room) return enterNow(); // se cerró mientras tanto: que se lo diga
      if (!busy && !guarded(room, who.pid)) return enterNow();
      if (!claim) {
        claim = { id: makeKey(), pid: who.pid, name: who.name, busy, socket, cb, enter: enterNow };
        room.claims.set(socket, claim);
        emitRoom(room);
      } else if (claim.busy !== busy) {
        claim.busy = busy;
        reviewClaims(room);
      }
      // Un iPhone tarda unos segundos en saber que quedó detrás de otra app: se vuelve a mirar, y apenas
      // guarden el otro celular entra sin que nadie tenga que contestar.
      await new Promise((r) => { setTimeout(r, TIMING.look); });
    }
  };

  socket.on('createRoom', (data, cb) => {
    try {
      if (socket.data.roomId && rooms.has(socket.data.roomId)) {
        return cb?.({ ok: false, error: 'Ya estás en una sala. Sal de ella primero.' });
      }
      dropClaim(socket);
      const name = cleanName(data?.name) || 'Anfitrión';
      // Por defecto dirige y juega; con play: false solo dirige.
      const player = newPlayer(socket, name, { directOnly: data?.play === false, devices: [cleanDevice(data?.device)].filter(Boolean) });
      const room = newRoom(data);
      room.hostKey = player.key;
      room.ownerKey = player.key;
      enter(room, player);
      dealShared(room);
      emitRoom(room);
      cb?.({ ok: true, roomId: room.id, clock: Date.now(), key: player.key, pid: player.pid });
    } catch (e) {
      cb?.({ ok: false, error: 'No se pudo crear la sala' });
    }
  });

  // Entrar a una sala. `allowed`: ya se sabe que es la persona que dice ser.
  const join = (data, cb, allowed) => {
    try {
      dropClaim(socket);
      if (socket.data.roomId && rooms.has(socket.data.roomId)) {
        return cb?.({ ok: false, error: 'Ya estás en una sala. Sal de ella primero.' });
      }
      const roomId = String(data?.roomId || '').trim().toUpperCase();
      const name = cleanName(data?.name) || 'Jugador';
      const room = findRoom(roomId, data?.copy);
      if (!room) return cb?.({ ok: false, gone: true, settled: isSettled(data?.copy), error: 'No existe esa sala. Revisa el código.' });
      const device = cleanDevice(data?.device);
      const who = whoHas(room, name, device);
      const known = !!who && knows(who, device);
      if (who && !known && !allowed) {
        if (data?.mine === true) return void claimSeat(room, who, data, cb);
        return cb?.({
          ok: false, taken: { name: who.name, money: guarded(room, who.pid) },
          error: `En esta sala ya hay alguien que se llama ${who.name}. Escribe otro nombre o agrega tu apellido.`,
        });
      }
      if (who?.player) return comeBack(room, who.player, cb, { device, moved: !known, copy: data?.copy });
      const back = takeLeft(room, device, name);
      const player = newPlayer(socket, name, { ...back, key: makeKey(), id: socket.id, name, online: true });
      const account = !back && accountFor(room, name);
      if (account) player.pid = account.pid;
      player.devices = [...new Set([...player.devices, ...(account?.devices || []), device])].filter(Boolean).slice(-6);
      const late = joinRound(room, player);
      if (!room.ownerKey) { // la sala la abrió una TV: el primero que entra la dirige
        room.ownerKey = player.key;
        usePrefs(room, data);
      }
      enter(room, player);
      cancelCleanup(room);
      // Si la sala se quedó sin cantor, el recién llegado toma el rol.
      if (takesLead(room, player)) room.hostKey = player.key;
      if (!player.spectator) resumeAutoDraw(room);
      socket.emit('chatLog', room.chat || []);
      dealShared(room);
      emitRoom(room);
      greetWithPot(room, socket, data?.copy);
      if (room.state !== 'lobby') sendYourCards(room, player);
      if (late) announceLate(room, player);
      cb?.({
        ok: true, roomId, clock: Date.now(), key: player.key, pid: player.pid, spectator: player.spectator, isHost: player.key === room.hostKey, name,
        late: late && !player.spectator, back: !!back, recovered: room.recovered && { refunded: room.recovered.refunded },
      });
    } catch (e) {
      cb?.({ ok: false, error: 'No se pudo unir a la sala' });
    }
  };
  socket.on('joinRoom', (data, cb) => join(data, cb));

  // Se cansó de esperar, o va a entrar con otro nombre.
  socket.on('claimCancel', () => dropClaim(socket));
  // «Sí, es Eduardo» (o no). La primera respuesta vale.
  socket.on('claimAnswer', (data, cb) => {
    const ctx = getRoomPlayer();
    if (!ctx) return cb?.({ ok: false, error: 'Sala no encontrada' });
    const { room, player } = ctx;
    const claim = [...room.claims.values()].find((c) => c.id === data?.id);
    if (!claim) return cb?.({ ok: false, error: 'Eso ya se resolvió.' });
    if (!canVouch(room, player, claim)) return cb?.({ ok: false, error: 'Eso lo contesta quien dirige o quien guarda la plata.' });
    if (data.ok === true) claim.enter();
    else {
      dropClaim(claim.socket);
      claim.cb?.({ ok: false, denied: true, taken: { name: claim.name }, error: `No te dejaron entrar como ${claim.name}. Si eres otra persona, escribe otro nombre.` });
    }
    cb?.({ ok: true });
  });

  // ¿Sigue vivo mi lugar en esa sala? Solo consulta: no entra ni avisa a nadie.
  socket.on('checkSession', (data, cb) => {
    const room = rooms.get(String(data?.roomId || '').trim().toUpperCase());
    const key = String(data?.key || '');
    cb?.({ ok: !!room && (room.players.has(key) || room.away.has(key)) });
  });

  // Volver a entrar tras perder la conexión (bloqueo del teléfono, red, etc.)
  socket.on('rejoinRoom', (data, cb) => {
    try {
      const roomId = String(data?.roomId || '').trim().toUpperCase();
      const key = String(data?.key || '');
      if (socket.data.roomId && socket.data.roomId !== roomId) {
        return cb?.({ ok: false, error: 'Ya estás en otra sala.' });
      }
      dropClaim(socket);
      const room = findRoom(roomId, data?.copy);
      if (!room) return cb?.({ ok: false, error: 'room-gone', settled: isSettled(data?.copy) });
      const player = room.players.get(key) || room.away.get(key);
      if (!player) return cb?.({ ok: false, error: 'player-gone' });
      comeBack(room, player, cb, { copy: data?.copy });
    } catch (e) {
      cb?.({ ok: false, error: 'No se pudo volver a la sala' });
    }
  });

  socket.on('leaveRoom', (data, cb) => {
    // Quien salió sin conexión: su aviso llega al volver, antes de haber entrado a ninguna sala, y dice cuál era.
    const [id, key] = socket.data.roomId ? [socket.data.roomId, socket.data.playerKey] : [data?.roomId, data?.key];
    const room = rooms.get(id);
    if (!room || !key) return cb?.({ ok: true });
    room.away.delete(key);
    if (!room.players.has(key)) return cb?.({ ok: true });
    rememberLeft(room, room.players.get(key));
    room.players.delete(key);
    // Desuscripción real: ya no debe recibir eventos de esta sala, en ninguna pestaña.
    for (const s of dropTabs(room, key)) if (s !== socket) s.emit('youWereRemoved', { left: true });

    if (!room.players.size && room.away.size) { // los que llevan rato desconectados todavía pueden volver
      room.away.forEach((p, k) => {
        room.players.set(k, p);
        missedRound(room, p);
        joinRound(room, p);
      });
      room.away.clear();
      dealShared(room); // mientras no estaban pudo cambiar cuántos cartones lleva cada persona
    }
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
    if (room.state !== 'lobby' && !late) { // salieron todas las balotas y esta ronda ya no da para más
      player.spectator = true;
      emitRoom(room);
      return cb?.({ ok: false, error: 'Esta ronda ya se acabó. En la próxima juegas.' });
    }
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

    const mode = MODES.some((m) => m.id === data?.mode) ? data.mode : 'linea-completa';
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
    const hit = hitIn(card, set);
    for (const goal of MODE_GOALS[room.gameMode] || []) {
      const cells = completed(goal, hit);
      if (cells) awardPrize(room, goal, player, cardIndex, cells);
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
      const cells = player.cards.map((card, i) => completed(goal, hitIn(card, player.marked[i])));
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
    sweep(room); // a quien lleva rato desconectado no se le reparte otra ronda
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
    // Quien no tiene cartones (miraba, o en modo Libre no alcanzó a elegir) no hace esperar a los demás:
    // los elige con la ronda empezada. Y si se vuelve a la sala de espera, los elige ahí.
    const late = [...room.players.values()].filter((p) => !p.directOnly && !p.cards.length);
    late.forEach((p) => { p.spectator = start; });
    const problem = start ? startProblem(room) : null;
    late.forEach((p) => { p.spectator = false; });
    room.restarting = start && !problem;
    emitRoom(room);
    room.restarting = false;
    if (start && !problem) beginRound(room);
    else if (start) sendAllCards(room);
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
  const BAD_LLAVE = 'Esa llave no está bien escrita. Puede ser el celular, el documento, el correo o la que empieza por @.';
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
    if (!playerByPid(room, pot.keeper) && !pozo.held(pot)) changeKeeper(room, player.pid); // de entrada, el cantor
    for (const p of room.players.values()) pozo.accountOf(pot, p);
    const llave = pozo.cleanLlave(data.llave);
    if (llave && pot.keeper === player.pid) pozo.accountOf(pot, player).llave = llave;
    pozo.seatKeeper(pot, !keeperOf(room)?.directOnly);
    return null;
  });

  // Quién guarda la plata, y su llave. Ella misma también puede escribirla.
  money('setKeeper', ({ room, pot, data, host, keeper }) => {
    const next = playerByPid(room, String(data.pid || ''));
    if (!host && !(keeper && next?.pid === pot.keeper)) return 'Solo el cantor puede cambiar quién guarda la plata.';
    if (!next) return 'Esa persona ya no está en la sala.';
    const llave = pozo.cleanLlave(data.llave);
    if (data.llave && !llave) return BAD_LLAVE;
    const acc = pozo.accountOf(pot, next);
    if (llave) acc.llave = llave;
    else if (data.noLlave === true && next.pid === pot.keeper) acc.llave = ''; // la borró: le pasan con el QR o en la mano
    if (pot.keeper !== next.pid) {
      changeKeeper(room, next.pid);
      pozo.seatKeeper(pot, !next.directOnly);
      tellMoney(room, next.pid, { type: 'keeper', amount: pozo.held(pot) - pozo.balanceOf(pot, next.pid) });
    }
    return null;
  });

  // "Ya los pasé": queda por confirmar hasta que quien guarda la plata la vea en su banco.
  money('potSent', ({ room, player, pot, data, keeper }) => {
    if (!pot.on || pot.closing) return 'Ahora no se está apostando.';
    if (keeper) return 'Tú guardas la plata: anota lo tuyo en la lista.';
    if (player.directOnly) return 'Estás dirigiendo el juego (sin cartones).';
    const amount = data.amount === undefined ? pot.buyIn : data.amount;
    if (!pozo.isMoney(amount)) return 'Escribe cuánto pasaste, de $100 en $100.';
    const llave = pozo.cleanLlave(data.llave);
    if (data.llave && !llave) return BAD_LLAVE;
    const acc = pozo.accountOf(pot, player);
    if (llave) acc.llave = llave;
    acc.pending = amount;
    tellMoney(room, pot.keeper, { type: 'sent', name: player.name, amount });
    return null;
  });
  // Su llave, para que al final le pasen lo suyo. Solo la ve quien guarda la plata.
  money('potLlave', ({ pot, player, data }) => {
    const llave = pozo.cleanLlave(data.llave);
    if (!llave) return BAD_LLAVE;
    pozo.accountOf(pot, player).llave = llave;
    return null;
  });
  // El QR de Bre-B de quien guarda la plata: lo sube esa persona o el cantor, y lo ven todos.
  money('potQr', ({ room, pot, data, host, keeper }) => {
    if (!host && !keeper) return 'El QR lo sube el cantor o quien guarda la plata.';
    const image = pozo.cleanQr(data.image);
    if (data.image && !image) return 'Esa imagen no sirve. Prueba con otra captura del QR.';
    pot.qr = image && pozo.qrId(image);
    room.qr = image ? { id: pot.qr, image } : null;
    return null;
  });
  // El servidor se reinició y ya no tiene la imagen: la devuelve cualquier celular que la guarde.
  // Tiene que ser la misma (se compara la huella), así que nadie la puede cambiar por otra.
  money('potQrBack', ({ room, pot, data }) => {
    const image = pozo.cleanQr(data.image);
    if (!image || !pot.qr || pozo.qrId(image) !== pot.qr) return 'Ese no es el QR de esta sala.';
    room.qr = { id: pot.qr, image };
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
    acc.pending = 0;
    if (data.ok !== false) pozo.deposit(acc, pending);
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
    } else {
      pozo.deposit(acc, data.amount);
      if (acc.pending === data.amount) acc.pending = 0; // es la que dijo que había pasado; si es otra, sigue por confirmar
    }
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
      // Lo que ya se alcanzó a pagar queda entregado: «Enviado», al volver a cerrar, es solo lo de esa vez.
      for (const acc of pot.accounts.values()) [acc.took, acc.sent] = [acc.took + acc.sent, 0];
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
    const { llave } = pot.accounts.get(pot.keeper) || {};
    room.pot = pozo.newPot(pot);
    const next = keeperOf(room);
    if (next) pozo.accountOf(room.pot, next).llave = llave;
    return null;
  });

  // La imagen del QR para pasar la plata: la piden una vez los celulares y la TV de la sala.
  socket.on('getPotQr', (data, cb) => {
    const room = rooms.get(socket.data.roomId || socket.data.screen?.roomId);
    if (!room?.pot?.qr || room.qr?.id !== room.pot.qr) return cb?.({ ok: false });
    cb?.({ ok: true, ...room.qr });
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
    dropClaim(socket);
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
    player.offAt = Date.now();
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
