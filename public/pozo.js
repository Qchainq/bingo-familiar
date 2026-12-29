// Jugar apostando, visto desde un celular. La app no mueve plata: una persona de la familia la
// guarda, y aquí se ve cuánto ha puesto cada quien, cuánto se juega y cuánto le toca.
// Las cuentas las lleva el servidor (pozo.js, en la carpeta principal); aquí solo se muestran.
import { GOAL_LABEL, MODE_GOALS, esc, initial, modeOf, pesos } from './comun/juego.js';
import { draw } from './comun/dibujos.js';
import { forgetQr, hasQr, openQr, pickQr, qrThumb, sendSavedQr, setupQr, syncQr } from './pozo-qr.js';

const $ = (id) => document.getElementById(id);
let app; // lo que presta app.js: socket, state, toast, ask…
let llaves = {}; // la llave de Bre-B de cada quien: solo le llega a quien guarda la plata
const copied = new Set(); // al cerrar, a quién ya se le copió la llave
const myPid = () => app.state.pid; // quien solo dirige puede no tener cuenta: me() no siempre está

// ---------------------------------------------------------------------------
// Lo que recuerda este celular
// ---------------------------------------------------------------------------
const read = (key, empty) => { try { return JSON.parse(localStorage.getItem(key)) || empty; } catch (e) { return empty; } };
const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* nada */ } };
const LLAVE = 'bingoLlave';
const CONFIG = 'bingoApuesta'; // con cuánto se jugó la última vez
const COPIES = 'bingoPozo'; // { sala: { copy, at, name, balance } }
const COPY_MS = 3 * 86400000;

// Llave de Bre-B: el celular, el documento, el correo, la que da el banco (empieza por @) o el código
// de un comercio. '' si no se parece a ninguna. (La misma regla está en el servidor.)
function cleanLlave(value) {
  const text = String(value || '').trim();
  if (text.length > 90) return '';
  if (text[0] === '@') return /^@[a-z0-9ñ._-]{3,}$/i.test(text.replace(/\s/g, '')) ? text.replace(/\s/g, '') : '';
  if (text.includes('@')) return /^[^\s@<>"'`&]+@[^\s@<>"'`&]+\.[a-z]{2,}$/i.test(text) ? text.toLowerCase() : '';
  const digits = text.replace(/[\s.()+-]/g, '').replace(/^57(?=3\d{9}$)/, '');
  if (/^3(\d{8}|\d{10,})$/.test(digits)) return ''; // un celular al que le falta o le sobra un número
  return /^\d{6,12}$/.test(digits) ? digits : '';
}
const BAD_LLAVE = 'Esa llave no está bien escrita. Puede ser el celular, el documento, el correo o la que empieza por @.';
const myLlave = () => cleanLlave(read(LLAVE, ''));
const showLlave = (l) => (/^3\d{9}$/.test(l) ? `${l.slice(0, 3)} ${l.slice(3, 6)} ${l.slice(6)}` : l);

// La copia cerrada de las cuentas: si el servidor se reinicia, con ella vuelve la sala.
export function copyFor(roomId) { return (read(COPIES, {})[roomId] || {}).copy; }
function keepCopy(roomId, copy) {
  const all = read(COPIES, {});
  delete all[roomId];
  if (copy) all[roomId] = { copy, at: Date.now(), name: app.state.name, balance: myMoney() };
  noted = '';
  const kept = Object.entries(all).filter(([, c]) => Date.now() - c.at < COPY_MS).sort((a, b) => b[1].at - a[1].at).slice(0, 3);
  write(COPIES, Object.fromEntries(kept));
}
// La sala ya no se pudo recuperar: esa copia no sirve, pero el saldo que tenía sí hay que decirlo.
// (`settled`: el servidor sabe que esas cuentas ya se pagaron, así que no hay nada que reclamar)
export function lostMoney(roomId, settled) {
  const { balance } = read(COPIES, {})[roomId] || {};
  keepCopy(roomId, null);
  return balance && !settled ? ` Tu saldo era de ${pesos(balance)}: díselo a quien guarda la plata.` : '';
}
// Con la ronda sin terminar, lo que tendría si se devuelve: lo que puso vuelve y lo ganado en ella no cuenta.
function myMoney() {
  const mine = me();
  if (!mine) return 0;
  if (!roundOn() || !goalOpen()) return mine.balance;
  return mine.balance + mine.stake - add(Object.values(pot().round.paid), (who) => who[mine.pid] || 0);
}
// La copia puede llegar un instante antes que el saldo nuevo: se apunta también al recibirlo.
let noted = '';
function noteBalance(balance = myMoney()) {
  const { id } = room();
  if (noted === `${id} ${balance}`) return;
  noted = `${id} ${balance}`;
  const all = read(COPIES, {});
  if (!all[id] || all[id].balance === balance) return;
  all[id].balance = balance;
  write(COPIES, all);
}
// Se va: lo que puso en esta ronda se queda en el pozo, y lo suyo es solo el saldo.
export function noteLeaving() { if (moneyIsOn() && me()) noteBalance(me().balance); }
// Sala donde a esta persona le quedó plata, para volver a ella desde la portada.
export function roomWithMoney() {
  const found = Object.entries(read(COPIES, {})).filter(([, c]) => c.balance > 0 && Date.now() - c.at < COPY_MS).sort((a, b) => b[1].at - a[1].at)[0];
  return found ? { roomId: found[0], ...found[1] } : null;
}

// ---------------------------------------------------------------------------
// Quién es quién y cuánto cuesta
// ---------------------------------------------------------------------------
const room = () => app.state.room;
const pot = () => (room() ? room().pot : null);
const me = () => { const mine = app.myself(); return pot() && mine ? pot().people.find((p) => p.pid === mine.pid) : null; };
const person = (pid) => pot().people.find((p) => p.pid === pid);
const keeper = () => person(pot().keeper);
const isKeeper = () => !!me() && me().pid === pot().keeper;
const playerOf = (pid) => room().players.find((p) => p.pid === pid);
const goals = () => MODE_GOALS[modeOf(room()).id];
const list = (names) => names.join(', ').replace(/, ([^,]*)$/, ' y $1');
const add = (xs, f) => xs.reduce((n, x) => n + f(x), 0);

// ¿Hay algo de plata que mostrar? (apostando, o con cuentas todavía sin cerrar)
export const moneyIsOn = () => !!pot() && (pot().on || pot().closing || pot().held > 0);
const cardsOf = (pid) => { const p = playerOf(pid); return room().cardsPerPlayer || (p && p.cardCount) || 1; };
const costOf = (pid) => pot().price * cardsOf(pid);
const canPay = (p) => p.balance >= costOf(p.pid);
const inTable = () => pot().people.filter((p) => p.here && p.plays);
const lacking = () => inTable().filter((p) => !p.resting && !canPay(p) && (playerOf(p.pid) || {}).online !== false);
const canClose = () => !!pot() && (app.state.isHost || isKeeper()) && (pot().rounds > 0 || pot().people.some((p) => p.pid !== pot().keeper && p.balance > 0));

// Con la plata no puede quedar la duda: si no hay conexión no se manda nada, y si nadie contesta, se dice.
function send(event, data, done) {
  if (!app.socket.connected) return undo('⚠️ Sin conexión: eso no se anotó. Reconectando…', 60000);
  app.socket.timeout(8000).emit(event, data || {}, (err, resp) => {
    if (err) return undo('⚠️ Se cortó la conexión. Mira si quedó anotado y, si no, hazlo otra vez.');
    if (!resp.ok) return undo(resp.error);
    if (done) done();
  });
}
// Lo que se tocó no quedó: la hoja vuelve a mostrar lo que hay de verdad (una casilla marcada, por ejemplo).
function undo(message, ms = 4000) {
  for (const id of ['plataBox', 'plataSheet']) $(id).lastHtml = null;
  renderPot();
  app.toast(message, ms);
}

// ---------------------------------------------------------------------------
// Configurar la apuesta (solo el cantor)
// ---------------------------------------------------------------------------
const PRICES = [500, 1000, 2000];
const SPLITS = [20, 30, 50];
const TIMES = [5, 10, 20]; // con cuánto entra cada quien, en cartones
const segHtml = (opts, now) => opts.map(([value, label]) => {
  const on = String(value) === String(now);
  return `<button type="button" data-value="${value}" class="${on ? 'active' : ''}" aria-pressed="${on}">${label}</button>`;
}).join('');
// Los botones de siempre y «Otro»; si se eligió otro valor, ese botón lo muestra.
const withOther = (values, now, show) => segHtml([...values.map((v) => [v, show(v)]), ['otro', values.includes(now) ? 'Otro' : show(now)]], values.includes(now) ? now : 'otro');
function buyInOptions() {
  const { price, buyIn } = pot();
  const opts = TIMES.map((n) => n * price);
  if (buyIn && !opts.includes(buyIn)) opts[opts.findIndex((x) => x > buyIn) < 0 ? 2 : opts.findIndex((x) => x > buyIn)] = buyIn;
  return opts;
}
const splitName = (first) => `${first} y ${100 - first}`;

function renderConfig() {
  const p = pot();
  const box = $('potBox');
  box.classList.toggle('hidden', !app.state.isHost || !!(p && p.closing));
  if (!app.state.isHost) return;
  const on = !!(p && p.on);
  paint($('potOn'), segHtml([[0, 'Sin apostar'], [1, 'Apostando']], on ? 1 : 0));
  $('potOff').classList.toggle('hidden', on);
  $('potConfig').classList.toggle('hidden', !on);
  if (!on) return;
  paint($('potPrice'), withOther(PRICES, p.price, pesos));
  paint($('potBuyIn'), segHtml([...buyInOptions().map((v) => [v, pesos(v)]), [0, 'Libre']], p.buyIn));
  const two = goals().length > 1;
  $('potSplitBox').classList.toggle('hidden', !two);
  // Cuánto habría en cada premio si jugaran todos los que están.
  const roster = room().players.filter((x) => !x.directOnly);
  const cards = add(roster, (x) => room().cardsPerPlayer || x.cardCount || 1);
  const total = cards * p.price;
  if (two) {
    paint($('potFirst'), withOther(SPLITS, p.first, splitName));
    const line = Math.round((total * p.first) / 100);
    paint($('potBar'), `<div style="flex-grow:${p.first}"><small>${GOAL_LABEL[goals()[0]]}</small>${pesos(line)}</div><div style="flex-grow:${100 - p.first}"><small>${GOAL_LABEL[goals()[1]]}</small>${pesos(total - line)}</div>`);
  }
  const k = keeper();
  paint($('potKeeper'), k ? `${avatar(k.pid, k.name)}<span><b>${esc(k.name)}${k.pid === myPid() ? ' (tú)' : ''}</b><small${p.llave || p.qr ? '' : ' class="need-it"'}>${p.llave ? `Llave ${esc(showLlave(p.llave))}` : p.qr ? 'Le pasan con el QR' : 'Falta su llave de Bre-B'}</small></span><em>Cambiar</em>` : '');
  paint($('potQr'), k ? qrRow() : '');
  const each = room().cardsPerPlayer;
  const who = roster.length === 1 ? 'Por ahora estás tú solo' : `${roster.length} jugadores`;
  setText('potSum', !each ? `Cada quien paga ${pesos(p.price)} por cada cartón que lleve. ${roster.length > 1 ? `Con los que hay ahora, el pozo es de ${pesos(total)}.` : ''}`
    : roster.length === 1 ? `Cada ronda pone ${pesos(p.price * each)} cada persona. El pozo crece con cada una que entre.`
      : `${who} con ${each} ${each === 1 ? 'cartón' : 'cartones'}: cada ronda pone ${pesos(p.price * each)} cada uno y el pozo es de ${pesos(total)}.${p.buyIn ? ` Con ${pesos(p.buyIn)} alcanza para ${rounds(Math.floor(p.buyIn / (p.price * each)))}.` : ''}`);
}
// Subir el QR, o verlo si ya está.
function qrRow() {
  const k = keeper();
  const mine = isKeeper();
  if (!pot().qr) return `<span class="qr-spot">${app.icon('qr')}</span><span><b>${mine ? 'Subir tu QR de Bre-B' : `Subir el QR de ${esc(k.name)}`}</b><small>Opcional: captura del banco</small></span><em>Subir</em>`;
  return `<span class="qr-spot">${hasQr() ? qrThumb('') : app.icon('qr')}</span><span><b>QR de Bre-B</b><small>Ya lo ven todos</small></span><em>Ver</em>`;
}
const touchQr = () => (pot().qr ? openQr() : pickQr());
const rounds = (n) => (n < 1 ? 'menos de una ronda' : n === 1 ? 'una ronda' : `${n} rondas`);

function setPot(data) {
  send('setPot', data, () => {
    const p = { ...pot(), ...data };
    write(CONFIG, { price: p.price, buyIn: p.buyIn, first: p.first });
    if (data.on) sendSavedQr();
  });
}
function setPrice(price) {
  const { price: old, buyIn, people } = pot();
  // Quien entre pone lo mismo en cartones (5, 10 o 20), si todavía nadie ha pasado plata.
  const times = buyIn / old;
  const started = people.some((p) => p.pid !== pot().keeper && (p.put || p.pending));
  setPot({ price, ...(TIMES.includes(times) && !started ? { buyIn: times * price } : {}) });
}

// ---------------------------------------------------------------------------
// La plata: en la sala, arriba de todo; en la partida, en una hoja
// ---------------------------------------------------------------------------
const avatar = (pid, name) => {
  const p = playerOf(pid);
  return `<span class="av" style="background:${p ? app.avatarColor(p) : '#8d86ab'}">${esc(initial(name))}</span>`;
};
const button = (what, label, cls = 'btn-soft', extra = '') => `<button type="button" class="btn ${cls}" data-do="${what}"${extra}>${label}</button>`;
const link = (what, label, extra = '') => `<button type="button" class="btn-link" data-do="${what}"${extra}>${label}</button>`;

function moneyView() {
  if (pot().closing) return closingView();
  return isKeeper() ? keeperView() : playerView();
}

// Quien guarda la plata: a quién le falta, quién dice que ya pasó y cuánto tiene cada uno.
function keeperView() {
  const p = pot();
  const mine = me();
  const people = p.people.filter((x) => (x.here && x.plays) || x.balance || x.pending).sort((a, b) => (b.pid === mine.pid) - (a.pid === mine.pid));
  const rows = people.map((x) => {
    const self = x.pid === mine.pid;
    const state = x.pending ? `<button type="button" class="e va" data-do="got" data-pid="${esc(x.pid)}" data-amount="${x.pending}">Me llegó</button>`
      : `<span class="e${x.balance ? ' ok' : ''}">${x.resting ? 'Descansa' : x.balance ? (canPay(x) || !p.on ? 'Listo' : 'No alcanza') : 'Falta'}</span>`;
    const amount = x.pending ? `${x.balance ? '+' : ''}${pesos(x.pending)}` : x.balance ? pesos(x.balance) : '';
    return `<li><button type="button" class="who" data-do="person" data-pid="${esc(x.pid)}">${avatar(x.pid, x.name)}<b>${esc(x.name)}${self ? ' (tú)' : ''}</b></button><span class="m">${amount}</span>${state}</li>`;
  }).join('');
  const waiting = people.filter((x) => x.pending).length;
  const all = add(people.filter((x) => x.plays), (x) => x.put || p.buyIn);
  const missing = p.on && p.buyIn && !p.rounds && people.some((x) => x.plays && !x.put);
  return {
    title: 'Plata de la sala',
    html: `<p class="note">${!p.on ? 'Ahora se juega sin apostar. Los saldos siguen aquí.' : waiting ? 'Mira tu banco y confirma a quien ya te pasó.' : 'Toca un nombre para anotar plata en efectivo o devolverla.'}</p>
      ${p.on && !p.llave && !p.qr ? button('keeper', 'Escribe tu llave para que te pasen', 'btn-primary') : ''}
      ${p.on && !app.state.isHost ? `<button type="button" class="pot-keeper" data-do="qr-row">${qrRow()}</button>` : ''}
      <ul class="cuentas">${rows}</ul>
      <div class="tot"><span>${p.rounds ? 'En total guardas' : 'Confirmado'}</span><b>${pesos(p.held)}</b></div>
      ${missing ? `<p class="note">De ${pesos(all)} si entran todos. Quien no haya puesto, mira la ronda.</p>` : ''}
      ${p.safe ? '' : '<p class="aviso">Si el servidor se reinicia, estas cuentas se pierden: falta poner la clave en Render. Anótalas en un papel.</p>'}
      ${canClose() && room().state === 'lobby' ? button('close', 'Cerrar las cuentas') : ''}`,
  };
}

function playerView() {
  const p = pot();
  const mine = me() || { balance: 0, pending: 0, stake: 0 };
  const k = keeper();
  const kName = k ? esc(k.name) : 'quien guarda la plata';
  const everyone = everyoneHtml();
  if (!p.on) return { title: 'Tu plata', html: `<p class="note">Ahora se juega sin apostar. ${kName} te guarda ${pesos(mine.balance)}.</p>${everyone}` };
  if (app.state.directOnly) {
    return { title: 'Aquí se juega apostando', html: `<p class="note">Tú diriges y no juegas: no pones plata. La guarda ${kName}.</p>${everyone}${canClose() && room().state === 'lobby' ? button('close', 'Cerrar las cuentas') : ''}` };
  }
  const cost = costOf(mine.pid);
  const pending = mine.pending ? `<div class="espera"><p>Falta que ${kName} confirme tus <b>${pesos(mine.pending)}</b>.</p>${link('unsent', 'No los he pasado')}</div>` : '';
  const qr = hasQr();
  const much = p.buyIn ? pesos(p.buyIn) : 'Lo que quieras poner';
  const how = p.llave ? `Pásale a ${kName} por Bre-B` : qr ? `Pásale a ${kName} con este QR` : `Dale tu plata a ${kName}`;
  const pay = `<div class="nq${qr ? ' con-qr' : ''}">${qr ? `<button type="button" class="qr-mini" data-do="qr">${qrThumb(`QR de Bre-B de ${k ? k.name : ''}`)}<span>Ampliar</span></button>` : ''}
    <div><small>${how}</small>${p.llave ? `<b class="${sizeOf(showLlave(p.llave))}">${esc(showLlave(p.llave))}</b>` : ''}<em>${much}</em></div></div>`;
  if (!mine.balance && !mine.stake) {
    return {
      title: 'Aquí se juega apostando',
      html: `<p class="note">Cada cartón vale ${pesos(p.price)}. ${mine.pending ? '' : 'Pasa tu plata una sola vez y juega varias rondas.'}</p>${pending || `${pay}
        ${p.llave ? button('copy-keeper', `${app.icon('copy')} Copiar la llave`, 'btn-primary') : qr ? button('qr', `${app.icon('qr')} Ver el QR`, 'btn-primary') : ''}
        ${button('sent', p.llave || qr ? 'Ya los pasé' : 'Ya se la di', p.llave || qr ? 'btn-soft' : 'btn-primary')}
        <p class="note centro">${p.buyIn ? `Cuando ${kName} confirme, entras con ${pesos(p.buyIn)} de saldo.` : `Cuando ${kName} confirme, ese es tu saldo.`}</p>`}${everyone}`,
    };
  }
  const enough = mine.balance >= cost;
  return {
    title: 'Tu plata',
    html: `<div class="tot primero"><span>Tu saldo</span><b>${pesos(mine.balance)}</b></div>
      <p class="note">${enough ? `Te alcanza para ${rounds(Math.floor(mine.balance / cost))} de ${pesos(cost)}.` : `No te alcanza para otra ronda: cuesta ${pesos(cost)}.`} La guarda ${kName}.</p>
      ${pending}
      ${mine.pending ? '' : button('more', 'Poner más plata', enough ? 'btn-soft' : 'btn-primary')}
      ${qr && !mine.pending ? link('qr', `Ver el QR de ${kName}`) : ''}
      <label class="descansa"><input type="checkbox" data-do="rest"${mine.resting ? ' checked' : ''} /> No juego la próxima ronda</label>
      ${everyone}${canClose() && room().state === 'lobby' ? button('close', 'Cerrar las cuentas') : ''}`,
  };
}

// Una llave puede ser un correo largo: la letra se achica para que quepa.
const sizeOf = (text) => (text.length > 26 ? 'xs' : text.length > 14 ? 'sm' : '');

// Todos pueden ver la plata de todos: así nadie tiene dudas.
let openAll = false;
function everyoneHtml() {
  const people = pot().people.filter((x) => (x.here && x.plays) || x.balance);
  if (!people.some((x) => x.balance)) return '';
  return `<details class="todos"${openAll ? ' open' : ''}><summary>Ver la plata de todos</summary><ul class="cuentas">${people.map((x) =>
    `<li><span class="who">${avatar(x.pid, x.name)}<b>${esc(x.name)}</b></span><span class="m">${pesos(x.balance)}</span></li>`).join('')}</ul></details>`;
}

// Al final: cuánto le toca a cada quien, y a quién ya se le pasó.
function closingView() {
  const p = pot();
  const mine = me();
  const boss = isKeeper();
  const k = keeper();
  const kName = k ? esc(k.name) : 'Quien guarda la plata';
  const got = (x) => x.balance + x.sent;
  const others = p.people.filter((x) => x.pid !== p.keeper && (got(x) || x.put)).sort((a, b) => got(b) - got(a));
  const left = others.filter((x) => x.balance);
  const played = !p.rounds ? '' : p.rounds === 1 ? '1 ronda. ' : `${p.rounds} rondas. `;
  const rows = others.map((x) => {
    const llave = boss ? llaves[x.pid] : '';
    const pid = `data-pid="${esc(x.pid)}"`;
    const state = !x.balance ? (x.sent && boss ? `<button type="button" class="e ok" data-do="unpaid" ${pid}>Enviado</button>` : `<span class="e ok">${x.sent ? 'Enviado' : 'Nada'}</span>`)
      : !boss ? '<span class="e">Por enviar</span>'
        : llave && !copied.has(x.pid) ? `<button type="button" class="e cp" data-do="copy-llave" ${pid}>Copiar llave</button>`
          : `<button type="button" class="e va" data-do="paid" ${pid}>Ya le pasé</button>`;
    return `<li><span class="who">${avatar(x.pid, x.name)}<b>${esc(x.name)}${mine && x.pid === mine.pid ? ' (tú)' : ''}</b></span><span class="m">${pesos(got(x))}</span>${state}</li>`;
  }).join('');
  const note = boss ? (left.length ? `${played}Pásale a cada quien lo suyo por Bre-B.` : `${played}Ya le pasaste a todos.`)
    : !mine || !got(mine) ? `${played}${kName} le pasa a cada quien lo suyo.`
      : mine.balance ? `${played}${kName} te pasa ${pesos(mine.balance)}.` : `${played}${kName} ya te pasó ${pesos(mine.sent)}.`;
  const put = add(p.people, (x) => x.put);
  const out = add(p.people, (x) => got(x) + x.took);
  return {
    title: 'Cuentas claras',
    html: `<p class="note">${note}</p><ul class="cuentas">${rows}</ul>
      ${k ? `<div class="tot"><span>${boss ? 'Tú te quedas con' : `${kName} se queda con`}</span><b>${pesos(got(k))}</b></div>` : ''}
      <p class="suma">Entraron ${pesos(put)} y salen ${pesos(out)}.</p>
      ${mine && !boss && mine.balance && !mine.hasLlave ? button('llave', 'Escribir mi llave para que me pasen', 'btn-primary') : ''}
      ${(boss || app.state.isHost) ? `${left.length ? '' : button('end', 'Terminar', 'btn-primary')}${link('reopen', 'Seguir jugando')}` : ''}`,
  };
}

// ---------------------------------------------------------------------------
// En la partida
// ---------------------------------------------------------------------------
const roundOn = () => !!(pot() && pot().round);
const goalOpen = () => goals().find((g) => !room().winners[g]);

// La franja amarilla: cuánto hay en cada premio y cuánto tengo.
function renderStrip() {
  const strip = $('potStrip');
  const p = pot();
  const show = roundOn();
  strip.classList.toggle('hidden', !show);
  $('view-game').classList.toggle('betting', show);
  if (show) $('winnerStrip').classList.add('hidden'); // quién ganó cada premio se ve aquí
  if (!show) return;
  const mine = me();
  const pending = isKeeper() ? p.people.filter((x) => x.pending).length : 0;
  paint(strip, p.round.prizes ? Object.entries(p.round.prizes).map(([goal, amount]) => {
    const won = room().winners[goal];
    return `<button type="button" class="${won ? 'won' : ''}" ${won ? `data-goal="${goal}" title="Ver el cartón ganador"` : 'data-do="open"'}><small>${GOAL_LABEL[goal]}${won ? `: ${esc(won.name)}` : ''}</small><b>${pesos(amount)}</b></button>`;
  }).join('') + `<button type="button" class="s" data-do="open"><small>${mine && mine.plays ? 'Saldo' : 'La plata'}</small><b>${mine && mine.plays ? pesos(mine.balance) : 'Ver'}</b>${pending ? `<i class="badge" aria-label="${pending} por confirmar">${pending}</i>` : ''}</button>` : '');
}

// Quien mira puede pagar y entrar a la ronda que ya va.
function renderLateBuy() {
  const box = $('lateBuy');
  const mine = me();
  const show = roundOn() && !!mine && mine.plays && !mine.stake && !!goalOpen() && app.state.spectator;
  box.classList.toggle('hidden', !show);
  if (!show) return;
  const { price } = pot();
  const each = room().cardsPerPlayer;
  const least = price * (each || 1);
  paint(box, mine.balance < least
    ? `<p>${mine.pending ? `Falta que ${esc((keeper() || {}).name || '')} confirme tu plata.` : `Entrar a esta ronda cuesta ${pesos(least)}${each ? '' : ' por cartón'}.`}</p>${mine.pending ? '' : button('open', 'Poner mi plata', 'btn-primary')}`
    : each ? button('enter', `Entrar a esta ronda por ${pesos(least)}`, 'btn-primary', ` data-count="${each}"`)
      : `<p>Entra a esta ronda. ¿Con cuántos cartones?</p><div class="seg">${[1, 2, 3, 4].map((n) => `<button type="button" data-do="enter" data-count="${n}"${mine.balance < n * price ? ' disabled' : ''}>${n}<small>${pesos(n * price)}</small></button>`).join('')}</div>`);
}
// Lo que dice el tablero a quien está mirando.
export function watchingNote() {
  const mine = me();
  if (!roundOn() || !mine || mine.stake) return '';
  return 'Estás mirando esta ronda.';
}

// El cartel de quien gana: cuánto se lleva.
let shown = null;
export function showPrizeMoney(goal) { shown = goal; renderPrizeMoney(); }
function renderPrizeMoney() {
  const paid = shown && roundOn() ? pot().round.paid[shown] : null;
  $('winMoney').classList.toggle('hidden', !paid);
  $('winOverlay').classList.toggle('paid', !!paid);
  if (!paid) return $('winMoneyNote').classList.add('hidden');
  const total = pot().round.prizes[shown];
  const count = Object.keys(paid).length;
  const mine = me();
  const amount = mine && paid[mine.pid] ? paid[mine.pid] : Math.floor(total / count);
  const won = !!(mine && paid[mine.pid]);
  $('winMoneyNote').classList.toggle('hidden', !won && count < 2);
  setText('winMoney', won ? `+${pesos(amount)}` : count > 1 ? `Se llevan ${pesos(amount)} cada uno` : `Se lleva ${pesos(amount)}`);
  setText('winMoneyNote', count > 1 ? `${shown === 'linea' ? 'La línea' : 'El premio'} era de ${pesos(total)}: ${count === 2 ? 'mitad y mitad' : `entre ${count}`}` : `Tu saldo ahora: ${pesos(mine.balance)}`);
}

// Al empezar otra ronda sin terminar esta, o al salir: qué pasa con la plata.
export function cancelNote() {
  if (!roundOn() || !goalOpen()) return '';
  const undone = Object.entries(room().winners).filter(([g]) => pot().round.paid[g]).map(([g, w]) => `${GOAL_LABEL[g][0].toLowerCase()}${GOAL_LABEL[g].slice(1)} de ${w.name}`);
  return `Esta ronda no ha terminado: a cada quien se le devuelve lo que puso${undone.length ? `, y no cuenta la ${undone[0]}` : ''}.`;
}
export function leaveNote() {
  if (!moneyIsOn()) return '';
  if (isKeeper()) return `Tú guardas la plata (${pesos(pot().held)}): vuelve con el mismo nombre para cerrar las cuentas. `;
  const mine = me();
  if (!mine) return '';
  return (mine.stake && goalOpen() ? 'Lo que pusiste en esta ronda se queda en el pozo. ' : '')
    + (mine.balance ? `Tu saldo de ${pesos(mine.balance)} te espera: vuelve con el mismo nombre. ` : '');
}

// ---------------------------------------------------------------------------
// En la sala
// ---------------------------------------------------------------------------
// Lo que dice la barra de abajo. '' = lo de siempre.
export function lobbyStatus() {
  if (!moneyIsOn()) return '';
  if (pot().closing) return 'Todos reciben el mismo resumen';
  if (!pot().on) return '';
  const all = inTable();
  const ready = all.filter(canPay).length;
  if (app.state.isHost) return ready < all.length ? `${ready} de ${all.length} ya pusieron su plata` : '';
  const mine = me();
  if (!mine || canPay(mine) || mine.resting) return '';
  const k = keeper();
  return mine.pending ? `Falta que ${k ? k.name : ''} confirme tu plata` : 'Pon tu plata para jugar';
}
// Antes de empezar, si a alguien le falta poner: qué va a pasar. null = nada que preguntar.
export function startQuestion() {
  if (!pot() || !pot().on || pot().closing) return null;
  const names = lacking().map((p) => p.name);
  if (!names.length || inTable().length - names.length < 2) return null; // si no alcanzan dos, lo dice el servidor
  return { title: `${list(names)} no ${names.length > 1 ? 'tienen' : 'tiene'} plata para esta ronda`, text: `${names.length > 1 ? 'La van a mirar' : 'La va a mirar'}. En cuanto ${names.length > 1 ? 'pongan, pueden' : 'ponga, puede'} entrar.`, yes: 'Comenzar así' };
}
// Para la lista de jugadores: '' si no hay nada especial que decir.
export function playerNote(pid) {
  if (!pot() || !pot().on || pot().closing) return '';
  const p = person(pid);
  if (!p || !p.plays) return '';
  return p.resting ? 'Descansa' : canPay(p) ? '' : p.pending ? 'Por confirmar' : 'Sin plata';
}
export function saldoOf(pid) {
  const p = moneyIsOn() && person(pid);
  return p && p.plays ? pesos(p.balance) : '';
}

// ---------------------------------------------------------------------------
// Pintar
// ---------------------------------------------------------------------------
function setText(id, text) { if ($(id).textContent !== text) $(id).textContent = text; }
function paint(el, html) { // rehacer lo que no cambió perdería el toque en curso
  if (el.lastHtml === html) return;
  el.lastHtml = html;
  el.innerHTML = html;
}
// Si crece algo que quedó más arriba, lo que se está mirando no se corre (Safari no lo hace solo).
const anchors = !!(window.CSS && CSS.supports && CSS.supports('overflow-anchor', 'auto'));
function paintAbove(el, change) {
  const above = !anchors && window.scrollY > 0 && el.getBoundingClientRect().bottom < 60;
  const before = document.documentElement.scrollHeight;
  change();
  if (above) window.scrollBy(0, document.documentElement.scrollHeight - before);
}

export function renderPot() {
  if (!room()) return;
  const lobby = $('view-lobby').classList.contains('active');
  const on = moneyIsOn();
  if (on) noteBalance();
  syncQr();
  if (lobby) {
    const box = $('plataBox');
    paintAbove(box, () => {
      box.classList.toggle('hidden', !on);
      if (on) { const view = moneyView(); paint(box, `<h2>${view.title}</h2>${view.html}`); }
    });
    renderConfig();
    const closing = on && pot().closing;
    $('btnSummary').classList.toggle('hidden', !closing);
    if (closing) $('btnStart').classList.add('hidden');
  }
  if (!on) $('plataModal').classList.add('hidden');
  else if (!$('plataModal').classList.contains('hidden')) paintSheet();
  if ($('view-game').classList.contains('active')) {
    renderStrip();
    renderLateBuy();
    renderPrizeMoney();
  }
}
function paintSheet() {
  const view = moneyView();
  setText('plataTitle', view.title);
  paint($('plataSheet'), view.html);
}
function openSheet() {
  if (!moneyIsOn()) return;
  paintSheet();
  $('plataModal').classList.remove('hidden');
}

// ---------------------------------------------------------------------------
// Hoja para escribir: un monto, una llave o una persona
// ---------------------------------------------------------------------------
let form = null;
const typed = (v) => Number(String(v).replace(/\D/g, '').slice(0, 9));
function openForm(options) {
  form = { unit: '$', picked: null, ...options };
  const { title, note = '', people, amount, label, chips = [], llave, llaveLabel = 'Tu llave de Bre-B', yes = 'Listo', alt, extra } = form;
  setText('formTitle', title);
  setText('formNote', note);
  $('formNote').classList.toggle('hidden', !note);
  $('formPeople').classList.toggle('hidden', !people);
  form.picked = people ? people.now : null;
  paintPeople();
  $('formAmountBox').classList.toggle('hidden', amount === undefined);
  setText('formAmountLabel', label || 'Cuánto');
  $('formChips').innerHTML = chips.map((v) => `<button type="button" data-value="${v}">${amountText(v)}</button>`).join('');
  $('formAmount').value = amount ? amountText(amount) : '';
  $('formLlaveBox').classList.toggle('hidden', llave === undefined);
  setText('formLlaveLabel', llaveLabel);
  $('formLlave').value = llave ? showLlave(llave) : '';
  setText('formError', '');
  setText('btnFormYes', yes);
  $('btnFormAlt').classList.toggle('hidden', !alt);
  setText('btnFormAlt', alt ? alt.label : '');
  $('btnFormExtra').classList.toggle('hidden', !extra);
  setText('btnFormExtra', extra ? extra.label : '');
  paintChips();
  $('formModal').classList.remove('hidden');
  $('moneyForm').scrollTop = 0;
}
const amountText = (v) => (form.unit === '%' ? `${v}%` : pesos(v));
function closeForm() {
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); // que se vaya el teclado
  $('formModal').classList.add('hidden');
  form = null;
}
function paintChips() {
  const now = typed($('formAmount').value);
  [...$('formChips').children].forEach((b) => b.classList.toggle('active', Number(b.dataset.value) === now));
}
function paintPeople() {
  if (!form.people) return;
  $('formPeople').innerHTML = form.people.list.map((p) => `<button type="button" role="radio" aria-checked="${p.pid === form.picked}" class="${p.pid === form.picked ? 'active' : ''}" data-pid="${esc(p.pid)}">${avatar(p.pid, p.name)}<b>${esc(p.name)}</b></button>`).join('');
}
// Sin conexión, la hoja se queda abierta con lo que se escribió.
function offline() {
  if (app.socket.connected) return false;
  setText('formError', 'Sin conexión: todavía no se ha anotado. Espera un momento y vuelve a tocar.');
  return true;
}
function submitForm(action) {
  if (!form) return;
  const raw = $('formLlave').value.trim();
  const llave = cleanLlave(raw);
  if (form.llave !== undefined && raw && !llave) return setText('formError', BAD_LLAVE);
  const amount = typed($('formAmount').value);
  if (form.amount !== undefined && !amount) return setText('formError', 'Escribe cuánto.');
  if (form.amount !== undefined && form.unit === '$' && amount % 100 && amount !== form.exact) return setText('formError', 'Que sea de $100 en $100.');
  if (offline()) return;
  const problem = action({ amount, llave, pid: form.picked });
  if (problem) return setText('formError', problem);
  closeForm();
}

const amounts = () => [...new Set([pot().buyIn || pot().price * 10, pot().price * 5, pot().price * 20])].sort((a, b) => a - b);

function askOther(what) {
  if (what === 'price') {
    openForm({ title: 'Cada cartón vale', amount: PRICES.includes(pot().price) ? 0 : pot().price, chips: [200, 3000, 5000, 10000], label: 'Pesos por cartón, en cada ronda',
      then: ({ amount }) => { if (amount > 100000) return 'Hasta $100.000.'; setPrice(amount); } });
  } else {
    openForm({ title: 'Cómo se reparte el pozo', note: 'El resto es para el cartón lleno.', unit: '%', amount: SPLITS.includes(pot().first) ? 0 : pot().first, chips: [10, 25, 40, 60], label: 'Cuánto se lleva la línea',
      then: ({ amount }) => { if (amount < 5 || amount > 95) return 'Entre 5% y 95%.'; setPot({ first: amount }); } });
  }
}
function askKeeper() {
  const here = room().players;
  const label = (pid) => (pid === myPid() ? 'Tu llave de Bre-B' : `Llave de ${here.find((p) => p.pid === pid).name} (o la escribe en su celular)`);
  const now = playerOf(pot().keeper) ? pot().keeper : myPid();
  const others = pot().people.some((p) => p.pid !== pot().keeper && p.balance);
  const had = pot().llave;
  const only = !app.state.isHost; // quien la guarda, sin dirigir, solo cambia su llave
  openForm({
    title: only ? 'Tu llave de Bre-B' : 'Quién guarda la plata',
    note: only ? 'Todos en la sala la ven para pasarte su plata.' : others ? `Ya hay ${pesos(pot().held)} guardados: si cambias de persona, hay que pasárselos.` : 'Todos le pasan a esa persona, y al final ella reparte.',
    people: only ? null : { list: here, now, label },
    llave: (now === pot().keeper && pot().llave) || (now === myPid() ? myLlave() : ''),
    llaveLabel: label(now),
    then: ({ pid, llave }) => {
      const who = pid || myPid();
      if (who === myPid() && llave) write(LLAVE, llave);
      send('setKeeper', { pid: who, llave, noLlave: !!had && !llave && who === pot().keeper }, sendSavedQr); // la que tenía, borrada: que quede sin llave
    },
  });
}
// Le dice a quien guarda la plata que ya se la pasó.
function tellSent(amount) {
  const llave = myLlave();
  const go = (data) => send('potSent', data, () => app.toast(`Listo. Falta que ${(keeper() || {}).name} lo confirme.`));
  if (amount && (llave || me().hasLlave)) return go({ amount, llave });
  openForm({
    title: amount ? '¿A dónde te pasamos lo tuyo?' : 'Poner plata',
    note: `${amount ? '' : `Pásale a ${(keeper() || {}).name}${pot().llave ? ` a la llave ${showLlave(pot().llave)}` : ''} y toca «Ya los pasé». `}Al final te pasan lo que te quede. Tu llave solo la ve quien guarda la plata.`,
    amount: amount ? undefined : (pot().buyIn || pot().price * 10),
    chips: amounts(),
    llave: llave || (me().hasLlave ? undefined : ''),
    yes: amount ? 'Listo' : 'Ya los pasé',
    alt: amount ? { label: 'No tengo llave', then: () => go({ amount }) } : null,
    then: (f) => {
      if (amount && !f.llave) return 'Escribe tu llave, o toca «No tengo llave».';
      if (f.llave) write(LLAVE, f.llave);
      go({ amount: amount || f.amount, llave: f.llave });
    },
  });
}
// Quien guarda la plata toca a alguien: anotar efectivo, devolverle o decir que no llegó.
function openPerson(pid) {
  const p = person(pid);
  const self = pid === me().pid;
  const inLobby = room().state === 'lobby';
  const cash = (back) => ({ amount }) => {
    if (back && amount > p.balance) return `Solo tiene ${pesos(p.balance)}.`;
    const text = self ? `${back ? 'sacaste' : 'pusiste'} ${pesos(amount)}` : back ? `le devolviste ${pesos(amount)} a ${p.name}` : `${p.name} puso ${pesos(amount)}`;
    send('potCash', { pid, amount, back }, () => app.toast(`Anotado: ${text}.`));
  };
  openForm({
    title: self ? 'Tu plata' : p.name,
    note: `${p.balance ? `Saldo ${pesos(p.balance)}.` : 'Todavía sin saldo.'}${p.put ? ` ${self ? 'Has puesto' : 'Ha puesto'} ${pesos(p.put)}.` : ''}${p.pending ? ` Dice que te pasó ${pesos(p.pending)}: eso se confirma aparte, con «Me llegó».` : ''}${llaves[pid] && !self ? ` Llave ${showLlave(llaves[pid])}.` : ''}`,
    amount: pot().buyIn || pot().price * 10,
    chips: p.balance && inLobby ? [...new Set([...amounts(), p.balance])].sort((a, b) => a - b) : amounts(),
    exact: p.balance, // todo su saldo se le puede devolver, aunque no sea redondo
    label: self ? 'Para anotar lo tuyo' : 'Para anotar plata en efectivo',
    yes: self ? 'Poner esta plata' : 'Me dio esta plata',
    alt: p.balance && inLobby ? { label: self ? 'Sacar esta plata' : 'Se la devolví', check: true, then: cash(true) } : null,
    extra: p.pending ? { label: `No me llegaron los ${pesos(p.pending)}`, then: () => send('potConfirm', { pid, amount: p.pending, ok: false }) }
      : self ? { label: p.resting ? 'Sí juego la próxima ronda' : 'No juego la próxima ronda', then: () => send('potRest', { on: !p.resting }) } : null,
    then: cash(false),
  });
}

// El resumen para el grupo de la familia. Sin las llaves de nadie.
function summaryText() {
  const p = pot();
  const got = (x) => x.balance + x.sent;
  const k = keeper();
  const people = p.people.filter((x) => x.pid !== p.keeper && (got(x) || x.put)).sort((a, b) => got(b) - got(a));
  return [`💰 Cuentas del bingo${p.rounds ? ` (${p.rounds === 1 ? '1 ronda' : `${p.rounds} rondas`})` : ''}`, '',
    ...people.map((x) => `${x.name}: ${pesos(got(x))}`), ...(k ? [`${k.name}: ${pesos(got(k))} (guarda la plata)`] : []), '',
    `Entraron ${pesos(add(p.people, (x) => x.put))} y salen ${pesos(add(p.people, (x) => got(x) + x.took))}.`].join('\n');
}

// ---------------------------------------------------------------------------
// Toques
// ---------------------------------------------------------------------------
const ACTIONS = {
  open: openSheet,
  keeper: askKeeper,
  sent: () => tellSent(pot().buyIn),
  more: () => tellSent(0),
  unsent: () => send('potUnsent'),
  person: (el) => openPerson(el.dataset.pid),
  got: (el) => send('potConfirm', { pid: el.dataset.pid, amount: Number(el.dataset.amount) }, () => app.toast(`✅ Anotado: ${person(el.dataset.pid).name} ya tiene su saldo.`)),
  'copy-keeper': () => app.copyText(pot().llave, 'Llave copiada. Pásale la plata y vuelve aquí.'),
  qr: openQr,
  'qr-row': touchQr,
  'copy-llave': (el) => {
    const { pid } = el.dataset;
    app.copyText(llaves[pid], `Llave de ${person(pid).name} copiada. Pásale ${pesos(person(pid).balance)}.`);
    copied.add(pid);
    renderPot();
  },
  paid: (el) => send('potPaid', { pid: el.dataset.pid }),
  unpaid: (el) => app.ask(`¿A ${person(el.dataset.pid).name} no le has pasado?`, 'Vuelve a quedar pendiente en la lista.', 'No le he pasado', () => {
    copied.delete(el.dataset.pid);
    send('potPaid', { pid: el.dataset.pid, on: false });
  }),
  llave: () => openForm({ title: 'Tu llave de Bre-B', note: `Solo la ve ${(keeper() || {}).name}, para pasarte lo tuyo.`, llave: myLlave(), llaveLabel: 'Celular, correo, documento o la que empieza por @', then: ({ llave }) => {
    if (!llave) return 'Escribe tu llave.';
    write(LLAVE, llave);
    send('potLlave', { llave });
  } }),
  close: () => closeAccounts(),
  reopen: () => { copied.clear(); send('potClose', { on: false }); },
  end: () => app.ask('¿Terminar?', 'Se borran estas cuentas y la sala queda para jugar sin apostar.', 'Terminar', () => { copied.clear(); send('potEnd'); }),
  enter: (el) => app.chooseCards(Number(el.dataset.count)),
};
// Un doble toque no cuenta dos veces. Con una misma persona, tampoco si el segundo cae en otro botón:
// «Copiar llave» se vuelve «Ya le pasé» ahí mismo, y quedaría como pagado algo que no se ha pasado.
const TWICE_MS = 1000;
const ONCE = ['got', 'copy-llave', 'paid', 'enter'];
let touched = { key: '', at: 0 };
function touchedTwice({ dataset }) {
  if (!ONCE.includes(dataset.do)) return false;
  const now = Date.now();
  const key = dataset.pid || dataset.do;
  if (key === touched.key && now - touched.at < TWICE_MS) return true;
  touched = { key, at: now };
  return false;
}
// Cuentas de cierre: se deja de jugar y se ve cuánto le toca a cada quien.
export function closeAccounts() {
  copied.clear();
  send('potClose', { on: true }, () => { $('plataModal').classList.add('hidden'); window.scrollTo(0, 0); });
}
export const offerToClose = () => canClose();

export function setupPot(shared) {
  app = shared;
  const { socket } = app;
  ['plataBox', 'plataSheet', 'potStrip', 'lateBuy'].forEach((id) => $(id).addEventListener('click', (e) => {
    const goal = e.target.closest('[data-goal]');
    if (goal) return app.showPrize(goal.dataset.goal);
    const el = e.target.closest('[data-do]');
    if (el && ACTIONS[el.dataset.do] && !touchedTwice(el)) ACTIONS[el.dataset.do](el);
  }));
  ['plataBox', 'plataSheet'].forEach((id) => {
    $(id).addEventListener('change', (e) => { if (e.target.dataset.do === 'rest') send('potRest', { on: e.target.checked }); });
    $(id).addEventListener('toggle', (e) => { if (e.target.classList.contains('todos')) openAll = e.target.open; }, true);
  });
  $('btnPlataClose').addEventListener('click', () => $('plataModal').classList.add('hidden'));
  $('btnSummary').addEventListener('click', () => app.share(summaryText()));

  $('potOn').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-value]');
    if (!btn) return;
    const on = btn.dataset.value === '1';
    if (on === !!(pot() && pot().on)) return;
    if (!on) return setPot({ on });
    // La primera vez, como se jugó la última. Después, como estaba.
    const saved = !pot() || !pot().held ? read(CONFIG, {}) : {};
    setPot({ on, llave: myLlave(), ...saved });
  });
  $('potPrice').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-value]');
    if (btn) return btn.dataset.value === 'otro' ? askOther('price') : setPrice(Number(btn.dataset.value));
  });
  $('potBuyIn').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-value]');
    if (btn) setPot({ buyIn: Number(btn.dataset.value) });
  });
  $('potFirst').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-value]');
    if (btn) return btn.dataset.value === 'otro' ? askOther('first') : setPot({ first: Number(btn.dataset.value) });
  });
  $('potKeeper').addEventListener('click', askKeeper);
  $('potQr').addEventListener('click', touchQr);
  setupQr(app, { pot, keeper, isKeeper, openForm, renderPot, showLlave });

  // La hoja para escribir
  $('formAmount').addEventListener('input', () => {
    const el = $('formAmount');
    const n = typed(el.value);
    el.value = n ? (form && form.unit === '%' ? String(n) : pesos(n)) : '';
    paintChips();
  });
  $('formChips').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-value]');
    if (!btn) return;
    $('formAmount').value = amountText(Number(btn.dataset.value));
    paintChips();
  });
  $('formPeople').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-pid]');
    if (!btn) return;
    form.picked = btn.dataset.pid;
    paintPeople();
    setText('formLlaveLabel', form.people.label(form.picked));
    const known = form.picked === pot().keeper ? pot().llave : form.picked === myPid() ? myLlave() : '';
    $('formLlave').value = known ? showLlave(known) : '';
  });
  $('moneyForm').addEventListener('submit', (e) => { e.preventDefault(); if (form) submitForm(form.then); });
  $('btnFormAlt').addEventListener('click', () => {
    if (!form) return;
    if (form.alt.check) return submitForm(form.alt.then);
    if (offline()) return;
    form.alt.then();
    closeForm();
  });
  $('btnFormExtra').addEventListener('click', () => { if (form && !offline()) { form.extra.then(); closeForm(); } });
  $('btnFormClose').addEventListener('click', closeForm);

  socket.on('potCopy', (data) => keepCopy(data.roomId, data.copy));
  socket.on('potLlaves', (data) => { llaves = data || {}; renderPot(); });
  // Avisos que solo le llegan a esta persona.
  socket.on('money', (data) => {
    const amount = pesos(data.amount || 0);
    const k = pot() && keeper() ? keeper().name : '';
    const text = {
      sent: `💰 ${data.name} dice que te pasó ${amount}. Mira tu banco y confírmalo.`,
      ok: `✅ ${k} confirmó tus ${amount}.`,
      no: `⚠️ A ${k} no le llegaron tus ${amount}. Revisa tu banco.`,
      back: `💰 ${k} te devolvió ${amount}.`,
      refund: `💰 La ronda no terminó: te devolvieron ${amount}.`,
      paid: `💰 ${k} ya te pasó ${amount}.`,
      keeper: `💰 Ahora tú guardas la plata.${data.amount ? ` Te tienen que pasar ${amount}.` : ''}`,
    }[data.type];
    if (!text) return;
    app.toast(text, 5000);
    if (data.type === 'sent' || data.type === 'ok') app.pop();
  });
}
export function forgetPot() { llaves = {}; copied.clear(); shown = null; openAll = false; closeForm(); forgetQr(); $('plataModal').classList.add('hidden'); }
