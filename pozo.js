// El pozo: las cuentas de una sala donde se juega apostando.
// La app no mueve plata. La guarda una persona de la familia, y aquí solo se anota cuánto puso
// cada quien, cuánto se juega en la ronda, quién ganó y cuánto le toca a cada uno al final.
// Siempre se cumple: lo que entró = los saldos + lo que está en juego + lo ya devuelto o pagado.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const STEP = 100; // todo va en múltiplos de $100: así cualquier porcentaje da pesos exactos
const LIMITS = { price: 100000, money: 5000000 };

const isMoney = (n, max = LIMITS.money) => Number.isInteger(n) && n >= STEP && n <= max && n % STEP === 0;
// Llave de Bre-B: el celular, el documento, el correo, la que da el banco (empieza por @) o el código
// de un comercio. '' si no se parece a ninguna. (La misma regla está en public/pozo.js.)
function cleanLlave(value) {
  const text = String(value || '').trim();
  if (text.length > 90) return '';
  if (text[0] === '@') return /^@[a-z0-9ñ._-]{3,}$/i.test(text.replace(/\s/g, '')) ? text.replace(/\s/g, '') : '';
  if (text.includes('@')) return /^[^\s@<>"'`&]+@[^\s@<>"'`&]+\.[a-z]{2,}$/i.test(text) ? text.toLowerCase() : '';
  const digits = text.replace(/[\s.()+-]/g, '').replace(/^57(?=3\d{9}$)/, '');
  if (/^3(\d{8}|\d{10,})$/.test(digits)) return ''; // un celular al que le falta o le sobra un número
  return /^\d{6,12}$/.test(digits) ? digits : '';
}
// El QR para recibir la plata: una imagen que la página ya recortó y achicó. '' si no lo es.
const QR_MAX = 300000;
function cleanQr(value) {
  if (typeof value !== 'string' || value.length > QR_MAX) return '';
  const [, type, data] = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value) || [];
  if (!data) return '';
  const start = Buffer.from(data.slice(0, 16), 'base64').toString('hex');
  return start.startsWith(type === 'png' ? '89504e470d0a1a0a' : 'ffd8ff') ? value : '';
}
const qrId = (image) => crypto.createHash('sha256').update(image).digest('hex').slice(0, 32);

function newPot(old = {}) {
  return {
    id: crypto.randomBytes(8).toString('hex'),
    on: false, // sin apostar
    price: old.price || 1000, // lo que vale cada cartón, en cada ronda
    buyIn: old.buyIn === undefined ? 10000 : old.buyIn, // con cuánto entra cada quien; 0 = libre
    first: old.first || 30, // con dos premios, el porcentaje del primero
    keeper: old.keeper || null, // quién guarda la plata (su pid)
    qr: old.qr || '', // la huella de su QR de Bre-B (la imagen va aparte: pesa mucho para la copia)
    rounds: 0, // rondas jugadas con plata
    closing: false, // se están cerrando las cuentas
    accounts: new Map(), // pid -> cuenta
    round: null, // { goals, stakes: { pid: $ }, prizes: { premio: $ }, paid: { premio: { pid: $ } } }
  };
}

// La cuenta es de la persona y no de su conexión: si se sale de la sala, ahí queda su saldo.
function accountOf(pot, player) {
  let acc = pot.accounts.get(player.pid);
  if (!acc) {
    acc = { pid: player.pid, name: player.name, llave: '', put: 0, took: 0, balance: 0, pending: 0, sent: 0, auto: false };
    pot.accounts.set(player.pid, acc);
  }
  return acc;
}
const balanceOf = (pot, pid) => pot.accounts.get(pid)?.balance || 0;
const hasMoves = (acc) => acc.put > 0 || acc.pending > 0;
// Lo que debe tener en la mano quien guarda la plata.
const held = (pot) => [...pot.accounts.values()].reduce((sum, a) => sum + a.put - a.took - a.sent, 0);
const inPlay = (pot) => (pot.round ? sum(pot.round.stakes) - Object.values(pot.round.paid).reduce((n, who) => n + sum(who), 0) : 0);
const sum = (obj) => Object.values(obj).reduce((a, b) => a + b, 0);

// --- Entradas y salidas de plata ---
function deposit(acc, amount) {
  acc.put += amount;
  acc.balance += amount;
  acc.pending = 0;
}
function withdraw(acc, amount) {
  acc.took += amount;
  acc.balance -= amount;
}

// Quien guarda la plata no tiene que pasársela a nadie: entra con lo mismo que los demás.
// Mientras no se haya jugado, si cambia el monto o la persona, eso se rehace.
function seatKeeper(pot, plays) {
  if (pot.rounds || pot.round) return;
  for (const acc of pot.accounts.values()) {
    if (acc.auto) Object.assign(acc, { put: 0, balance: 0, auto: false });
  }
  const acc = pot.accounts.get(pot.keeper);
  if (!acc) return;
  acc.pending = 0;
  if (pot.on && plays && pot.buyIn && !acc.put) {
    deposit(acc, pot.buyIn);
    acc.auto = true;
  }
}

// --- La ronda ---
function openRound(pot, goals) {
  pot.round = { goals: goals.slice(), stakes: {}, prizes: Object.fromEntries(goals.map((g) => [g, 0])), paid: {} };
}

// Paga sus cartones. Lo que pone se reparte entre los premios que todavía están en juego.
function stake(pot, pid, amount) {
  const { round } = pot;
  pot.accounts.get(pid).balance -= amount;
  round.stakes[pid] = (round.stakes[pid] || 0) + amount;
  const open = round.goals.filter((g) => !round.paid[g]);
  const weight = (g) => (round.goals.length < 2 ? 100 : g === round.goals[0] ? pot.first : 100 - pot.first);
  const total = open.reduce((n, g) => n + weight(g), 0);
  let left = amount;
  open.forEach((g, i) => {
    const part = i === open.length - 1 ? left : Math.round((amount * weight(g)) / total);
    round.prizes[g] += part;
    left -= part;
  });
}

// Reparte un premio. Con empate se rehace cada vez que se suma otro ganador; si no da exacto,
// los pesos que sobran van a los primeros en completar.
function award(pot, goal, pids) {
  const { round } = pot;
  if (!round || !(goal in round.prizes)) return;
  for (const [pid, amount] of Object.entries(round.paid[goal] || {})) pot.accounts.get(pid).balance -= amount;
  const each = Math.floor(round.prizes[goal] / pids.length);
  const extra = round.prizes[goal] - each * pids.length;
  round.paid[goal] = Object.fromEntries(pids.map((pid, i) => [pid, each + (i < extra ? 1 : 0)]));
  for (const [pid, amount] of Object.entries(round.paid[goal])) pot.accounts.get(pid).balance += amount;
}

// Se acabó la ronda. Si quedó algún premio sin ganar, es como si no se hubiera jugado: cada quien
// recupera lo que puso, y se deshace lo que ya se hubiera ganado. Devuelve { pid: $ } en ese caso.
function endRound(pot) {
  const { round } = pot;
  if (!round) return null;
  pot.round = null;
  if (round.goals.every((g) => round.paid[g])) {
    pot.rounds += 1;
    return null;
  }
  for (const who of Object.values(round.paid)) {
    for (const [pid, amount] of Object.entries(who)) pot.accounts.get(pid).balance -= amount;
  }
  for (const [pid, amount] of Object.entries(round.stakes)) pot.accounts.get(pid).balance += amount;
  return round.stakes;
}

// --- La copia cerrada que guarda cada celular ---
// Si el servidor se reinicia, la primera persona que vuelve le devuelve la sala con sus saldos.
// Va cifrada con una clave que solo conoce el servidor: nadie la puede leer ni cambiar.
function makeSealer(secret) {
  const key = crypto.scryptSync(secret, 'bingo-familiar-pozo', 32);
  return {
    seal(data) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([cipher.update(zlib.deflateRawSync(JSON.stringify(data))), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
    },
    open(text) {
      try {
        if (typeof text !== 'string' || text.length > 200000) return null;
        const raw = Buffer.from(text, 'base64');
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
        decipher.setAuthTag(raw.subarray(12, 28));
        const body = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]);
        return JSON.parse(zlib.inflateRawSync(body, { maxOutputLength: 2000000 }).toString());
      } catch (e) { return null; } // de otro servidor, cambiada o dañada
    },
  };
}

// La clave: en Render se pone en la variable BINGO_CLAVE (su disco se borra al reiniciar); en el
// computador de la casa se crea sola en el archivo .clave. `safe`: sobrevive a un reinicio.
function loadSecret(dir, env = process.env) {
  if (env.BINGO_CLAVE) return { secret: env.BINGO_CLAVE, safe: true };
  const random = crypto.randomBytes(32).toString('hex');
  if (env.RENDER) return { secret: random, safe: false };
  const file = path.join(dir, '.clave');
  try {
    if (!fs.existsSync(file)) fs.writeFileSync(file, random, { mode: 0o600, flag: 'wx' });
    const secret = fs.readFileSync(file, 'utf8').trim();
    return secret ? { secret, safe: true } : { secret: random, safe: false };
  } catch (e) { return { secret: random, safe: false }; }
}

module.exports = {
  LIMITS, STEP, isMoney, cleanLlave, cleanQr, qrId, newPot, accountOf, balanceOf, hasMoves, held, inPlay, sum, deposit, withdraw,
  seatKeeper, openRound, stake, award, endRound, makeSealer, loadSecret,
};
