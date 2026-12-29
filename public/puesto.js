// Una persona, un puesto: que nadie salga repetido en la lista de la sala.
// Cada navegador guarda sus cosas aparte, y una página no puede saber que otro es el mismo celular.
// Por eso, a quien escribe un nombre que ya está en la sala se le pregunta si es esa persona. Si hay
// plata de por medio, o si alguien está usando ese puesto, además se lo confirman (reglas en server.js).
import { esc, pesos } from './comun/juego.js';

const $ = (id) => document.getElementById(id);
const list = (names) => names.join(', ').replace(/, ([^,]*)$/, ' y $1');
const OTHER = 'otro celular o navegador';
let app; // lo que presta app.js: socket, state, toast, ask, icon, myself, avatarColor, notice

// ---------------------------------------------------------------------------
// Quien está entrando
// ---------------------------------------------------------------------------
// `again`: vuelve a pedir la entrada, ya diciendo que sí es esa persona.
export function askIfMe({ name, money }, again) {
  app.ask(`${name} ya está en esta sala`,
    `¿Eres tú? Si antes entraste desde ${OTHER}, sigues en tu puesto, con tus mismos cartones${money ? ' y tu saldo' : ''}.`,
    'Sí, soy yo', again, { no: 'No, soy otra persona', orElse: () => otherName(name) });
}

// Dos personas con el mismo nombre: la que llega le agrega algo al suyo.
export function otherName(name, error = '') {
  $('homeError').textContent = error || `Para que no se confundan, agrega tu apellido o una letra. Por ejemplo: ${name} M.`;
  const input = $('nameInput');
  if (input.value.trim().length < 19) input.value = `${input.value.trim()} `;
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

// Mientras le dicen que sí: a quién se le preguntó.
function showWait({ name, by, busy, money }) {
  const asks = by.length ? `, o pídele a ${list(by)} que te deje entrar` : '';
  $('waitText').textContent = busy ? `${name} está jugando ahora mismo en ${OTHER}. Si eres tú, acepta allá${asks}.`
    : by.length ? `${money ? 'Como hay plata de por medio, ' : ''}${list(by)} ${by.length > 1 ? 'tienen' : 'tiene'} que confirmar que eres tú. Ya le${by.length > 1 ? 's' : ''} avisamos.`
      : 'Como hay plata de por medio, alguien de la sala tiene que confirmar que eres tú. Apenas haya alguien conectado, le preguntamos.';
  $('waitModal').classList.remove('hidden');
}
export function hideWait() { $('waitModal').classList.add('hidden'); }

export function helloAgain(resp) {
  if (resp.isHost) return app.toast('✅ Estás de nuevo en tu puesto: tú diriges.', 4000);
  app.toast(resp.spectator ? '✅ Estás de nuevo en tu puesto.' : '✅ Estás de nuevo en tu puesto, con tus mismos cartones.', 4000);
}

// ---------------------------------------------------------------------------
// Quien lo puede confirmar: el cantor, quien guarda la plata o el otro celular de esa persona
// ---------------------------------------------------------------------------
const heard = new Set(); // los avisos que ya sonaron
let shown = null;

export function renderClaims() {
  const r = app.state.room;
  const me = app.myself();
  const mine = !r || !me ? [] : (r.claims || []).filter((c) => me.isHost || c.pid === me.pid || (r.pot && r.pot.keeper === me.pid));
  [shown] = mine;
  const ask = $('askModal');
  if (ask.dataset.claim && !mine.some((c) => c.id === ask.dataset.claim)) ask.classList.add('hidden'); // ya contestó otro, o se cansó de esperar
  $('claimBar').classList.toggle('hidden', !shown);
  if (!shown) return;
  const own = shown.pid === me.pid;
  const player = r.players.find((p) => p.pid === shown.pid);
  const html = `<span class="avatar" style="background:${player ? app.avatarColor(player) : 'var(--night-3)'}">${esc((shown.name[0] || '?').toUpperCase())}</span>`
    + `<span class="claim-text"><b>${own ? '¿Eres tú?' : esc(shown.name)}</b><small>${own ? 'Alguien entra con tu nombre' : 'Quiere volver a su puesto'}</small></span><span class="claim-go">Ver</span>`;
  if ($('claimBar').dataset.html !== html) $('claimBar').innerHTML = html;
  $('claimBar').dataset.html = html;
  for (const { id } of mine) {
    if (heard.has(id)) continue;
    heard.add(id);
    app.notice();
  }
}

function answer() {
  if (!shown) return;
  const { id, pid, name } = shown;
  const r = app.state.room;
  const own = pid === app.state.pid;
  const reply = (ok) => app.socket.emit('claimAnswer', { id, ok }, (resp) => {
    if (!resp.ok) return app.toast(resp.error, 4000);
    if (!own) app.toast(ok ? `👋 ${name} volvió a su puesto.` : 'Listo: no entró.', 3000);
  });
  const account = r.pot && r.pot.people.find((p) => p.pid === pid);
  const player = r.players.find((p) => p.pid === pid);
  const extra = { claim: id, orElse: () => reply(false) };
  if (own) {
    app.ask('¿Eres tú quien está entrando?', `Alguien quiere seguir en tu puesto desde ${OTHER}. Si eres tú, acepta: allá sigues con tus mismos cartones y aquí se cierra.`, 'Sí, soy yo', () => reply(true), { ...extra, no: 'No soy yo' });
    return;
  }
  const money = account && account.balance ? ` Tiene ${pesos(account.balance)} de saldo: pregúntale antes de aceptar.` : ' Si no estás seguro, pregúntale antes de aceptar.';
  const busy = player && player.online !== false ? ' Ese puesto se está usando ahora mismo: al aceptar, allá se cierra.' : '';
  app.ask(`¿Es ${name}?`, `Alguien dice que es ${name} y quiere volver a su puesto desde ${OTHER}.${busy}${money}`, `Sí, es ${name}`, () => reply(true), { ...extra, no: `No es ${name}` });
}

export function setupSeat(shared) {
  app = shared;
  app.socket.on('claimWait', showWait);
  // El servidor pregunta si alguien está mirando esta página o si quedó atrás, debajo de otra app.
  app.socket.on('here', (reply) => reply(document.visibilityState === 'visible'));
  $('claimBar').addEventListener('click', answer);
  $('btnWaitNo').addEventListener('click', () => {
    app.socket.emit('claimCancel');
    hideWait();
    app.joining(false);
  });
}
