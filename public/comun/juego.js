// Lo que saben del juego tanto el celular (app.js) como la TV (tv.js).

export { ALL_CELLS, FAVORITES, GOAL_LABEL, GOAL_SETS, GOAL_WIN, GROUPS, MODES, MODE_GOALS } from './figuras.js';
import { ALL_CELLS, MODES } from './figuras.js';

export function modeOf(room) { return MODES.find((m) => m.id === room.gameMode) || MODES[0]; }

// Cartón en miniatura con las casillas que ganan en ese modo.
export function patternSvg(mode) {
  const cells = ALL_CELLS.map((i) => {
    const cls = mode.on.includes(i) ? ' class="on"' : (mode.mid && mode.mid.includes(i) ? ' class="mid"' : '');
    return `<rect${cls} x="${(i % 5) * 7}" y="${Math.floor(i / 5) * 7}" width="6" height="6" rx="1.6"/>`;
  }).join('');
  return `<svg class="pattern" viewBox="0 0 34 34" aria-hidden="true">${cells}</svg>`;
}

// $12.000
export function pesos(n) { return `$${String(n).replace(/\B(?=(\d{3})+$)/g, '.')}`; }

// Lo que gira la balota antes de caer, igual en todas las pantallas.
export const SPIN_MS = 1600;
export const LETTERS = ['B', 'I', 'N', 'G', 'O'];

export function letterFor(n) {
  return n <= 15 ? 'B' : n <= 30 ? 'I' : n <= 45 ? 'N' : n <= 60 ? 'G' : 'O';
}

// Escapar texto para insertarlo con innerHTML de forma segura.
export function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

// La letra del círculo de cada quien. Un nombre puede empezar con un emoji, y partido se ve «�».
export const initial = (name) => (Array.from(name)[0] || '?').toUpperCase();

// Un color por jugador, según su puesto en la sala (igual en todas las pantallas).
export const AVATAR_COLORS = ['#c4164a', '#2160dd', '#0a8055', '#b95b00', '#9a2cae', '#0b7285', '#5f3dc4', '#7a4b12', '#4a5568'];

// ¿La página se abrió desde la red local (o localhost)?
export function isLocalHost(at = location) {
  const h = at.hostname;
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]'
    || h.endsWith('.local')
    || /^192\.168\./.test(h) || /^10\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h);
}

// Dirección para compartir: la pública si entramos por internet; en la red local, la
// numérica, porque muchos Android no entienden el nombre "Bingo.local".
export function baseUrl(serverInfo, at = location) {
  if (!isLocalHost(at)) return at.origin;
  if (/^[\d.]+$/.test(at.hostname) && at.hostname !== '127.0.0.1') return at.origin;
  if (!serverInfo) return '';
  return (serverInfo.urls && serverInfo.urls[0]) || localNameUrl(serverInfo);
}
// El enlace de una sala: corto, para que se vea bien al compartirlo y el QR sea más fácil de leer.
export const roomUrl = (base, id) => `${base}/${id}`;
export function localNameUrl(serverInfo) {
  return serverInfo && serverInfo.localName ? `http://${serverInfo.localName}:${serverInfo.port}` : '';
}
