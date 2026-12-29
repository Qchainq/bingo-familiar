// Lo que saben del juego tanto el celular (app.js) como la TV (tv.js).

// Modos de juego. `on` son las casillas que ganan (0-24), para dibujar el patrón;
// `mid`, las que cuentan para un segundo premio.
export const ALL_CELLS = Array.from({ length: 25 }, (_, i) => i);
export const MODES = [
  { id: 'linea-completa', name: 'Línea + Cartón lleno', wide: true, desc: 'Dos premios: primero la línea y luego el cartón lleno.', on: [10, 11, 12, 13, 14], mid: ALL_CELLS },
  { id: 'linea', name: 'Línea', desc: 'Gana quien complete una fila, columna o diagonal.', on: [10, 11, 12, 13, 14] },
  { id: 'doble-linea', name: 'Doble línea', desc: 'Gana quien complete dos líneas.', on: [5, 6, 7, 8, 9, 15, 16, 17, 18, 19] },
  { id: 'carton-lleno', name: 'Cartón lleno', desc: 'Gana quien llene todo el cartón.', on: ALL_CELLS },
  { id: 'esquinas', name: 'Cuatro esquinas', desc: 'Gana quien marque las 4 esquinas.', on: [0, 4, 20, 24] },
  { id: 'marco', name: 'Marco', desc: 'Gana quien complete el borde del cartón.', on: [0, 1, 2, 3, 4, 5, 9, 10, 14, 15, 19, 20, 21, 22, 23, 24] },
  { id: 'x', name: 'La X', desc: 'Gana quien complete las dos diagonales.', on: [0, 4, 6, 8, 12, 16, 18, 20, 24] },
];
export function modeOf(room) { return MODES.find((m) => m.id === room.gameMode) || MODES[0]; }

// Cartón en miniatura con las casillas que ganan en ese modo.
export function patternSvg(mode) {
  const cells = ALL_CELLS.map((i) => {
    const cls = mode.on.includes(i) ? ' class="on"' : (mode.mid ? ' class="mid"' : '');
    return `<rect${cls} x="${(i % 5) * 7}" y="${Math.floor(i / 5) * 7}" width="6" height="6" rx="1.6"/>`;
  }).join('');
  return `<svg class="pattern" viewBox="0 0 34 34" aria-hidden="true">${cells}</svg>`;
}

export const GOAL_LABEL = {
  linea: 'Línea',
  'doble-linea': 'Doble línea',
  'carton-lleno': 'Cartón lleno',
  esquinas: '4 esquinas',
  marco: 'Marco',
  x: 'La X',
};

// Objetivos de cada modo (mismo orden que el servidor)
export const MODE_GOALS_CLIENT = {
  linea: ['linea'],
  'doble-linea': ['doble-linea'],
  'carton-lleno': ['carton-lleno'],
  'linea-completa': ['linea', 'carton-lleno'],
  esquinas: ['esquinas'],
  marco: ['marco'],
  x: ['x'],
};

// $12.000
export function pesos(n) { return `$${String(n).replace(/\B(?=(\d{3})+$)/g, '.')}`; }

// Lo que gira la balota antes de caer, igual en todas las pantallas.
export const SPIN_MS = 1600;
export const LETTERS = ['B', 'I', 'N', 'G', 'O'];

// Título, texto con un ganador, texto con empate y texto para quien ganó
export const GOAL_WIN = {
  linea: ['¡LÍNEA!', 'completó una línea', 'completaron una línea', 'Completaste una línea'],
  'doble-linea': ['¡DOBLE LÍNEA!', 'completó dos líneas', 'completaron dos líneas', 'Completaste dos líneas'],
  'carton-lleno': ['¡BINGO!', 'llenó el cartón', 'llenaron el cartón', 'Llenaste el cartón'],
  esquinas: ['¡4 ESQUINAS!', 'completó las cuatro esquinas', 'completaron las cuatro esquinas', 'Completaste las cuatro esquinas'],
  marco: ['¡MARCO!', 'completó el marco del cartón', 'completaron el marco del cartón', 'Completaste el marco del cartón'],
  x: ['¡LA X!', 'completó las dos diagonales', 'completaron las dos diagonales', 'Completaste las dos diagonales'],
};

export function letterFor(n) {
  return n <= 15 ? 'B' : n <= 30 ? 'I' : n <= 45 ? 'N' : n <= 60 ? 'G' : 'O';
}

// Escapar texto para insertarlo con innerHTML de forma segura.
export function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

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
export function localNameUrl(serverInfo) {
  return serverInfo && serverInfo.localName ? `http://${serverInfo.localName}:${serverInfo.port}` : '';
}
