// Las formas de ganar: qué casillas cuentan en cada una y cómo se llaman. Es el mismo archivo para el
// servidor, el celular y la TV (por eso va con module.exports). Para agregar una figura basta con
// dibujarla aquí: cinco filas de cinco, con X en las casillas que se llenan.
const ALL_CELLS = Array.from({ length: 25 }, (_, i) => i);
const FREE = 12;
const cellsOf = (rows) => ALL_CELLS.filter((i) => rows[Math.floor(i / 5)][i % 5] === 'X');
const union = (a, b) => [...new Set([...a, ...b])];

const LINES = [
  ...[0, 1, 2, 3, 4].map((r) => [0, 1, 2, 3, 4].map((c) => r * 5 + c)),
  ...[0, 1, 2, 3, 4].map((c) => [0, 1, 2, 3, 4].map((r) => r * 5 + c)),
  [0, 6, 12, 18, 24],
  [4, 8, 12, 16, 20],
];
const TWO_LINES = [];
LINES.forEach((a, i) => LINES.slice(i + 1).forEach((b) => TWO_LINES.push(union(a, b))));

// `sets`: los juegos de casillas con los que se gana (basta completar uno). `on` es lo que se dibuja, y
// `mid` lo que va más suave. `win`: título, texto con un ganador, con empate y para quien ganó.
const LINEAS = [
  { id: 'linea-completa', name: 'Línea + Cartón lleno', wide: true, desc: 'Dos premios: primero la línea y luego el cartón lleno.', goals: ['linea', 'carton-lleno'], on: LINES[2], mid: ALL_CELLS },
  { id: 'linea', name: 'Línea', desc: 'Gana quien complete una fila, columna o diagonal.', on: LINES[2], sets: LINES, win: ['¡LÍNEA!', 'completó una línea', 'completaron una línea', 'Completaste una línea'] },
  { id: 'doble-linea', name: 'Doble línea', desc: 'Gana quien complete dos líneas.', on: union(LINES[1], LINES[3]), sets: TWO_LINES, win: ['¡DOBLE LÍNEA!', 'completó dos líneas', 'completaron dos líneas', 'Completaste dos líneas'] },
  { id: 'carton-lleno', name: 'Cartón lleno', desc: 'Gana quien llene todo el cartón.', on: ALL_CELLS, sets: [ALL_CELLS], win: ['¡BINGO!', 'llenó el cartón', 'llenaron el cartón', 'Llenaste el cartón'] },
];

// Una figura que se gana tal como está dibujada.
function figure(id, name, the, rows, more) {
  const on = cellsOf(rows);
  const count = on.filter((i) => i !== FREE).length;
  return {
    id, name, on, sets: [on],
    desc: `Gana quien llene ${the}, como en el dibujo: ${count} números.`,
    win: [`¡${name.toUpperCase()}!`, `completó ${the}`, `completaron ${the}`, `Completaste ${the}`],
    ...more,
  };
}
const CORNERS = [0, 3, 15, 18].map((i) => [i, i + 1, i + 5, i + 6]);
const CUADROS = [
  figure('esquinas', 'Cuatro esquinas', 'las cuatro esquinas', ['X...X', '.....', '.....', '.....', 'X...X'], { label: '4 esquinas', desc: 'Gana quien marque las 4 esquinas.', win: ['¡4 ESQUINAS!', 'completó las cuatro esquinas', 'completaron las cuatro esquinas', 'Completaste las cuatro esquinas'] }),
  figure('cuadro-pequeno', 'Cuadro pequeño', 'el cuadro pequeño', ['.....', '.XXX.', '.X.X.', '.XXX.', '.....'], { desc: 'Gana quien llene los 8 números que rodean el centro.' }),
  figure('marco', 'Cuadro grande', 'el cuadro grande', ['XXXXX', 'X...X', 'X...X', 'X...X', 'XXXXX'], { desc: 'Gana quien llene todo el borde del cartón: 16 números.' }),
  figure('cuadrito', 'Cuadrito', 'un cuadrito de esquina', ['XX...', 'XX...', '.....', '.....', '.....'], { desc: 'Gana quien llene 4 números juntos en cualquiera de las esquinas.', sets: CORNERS, mid: [].concat(...CORNERS) }),
];

const DIBUJOS = [
  figure('cruz', 'Cruz', 'la cruz', ['..X..', '..X..', 'XXXXX', '..X..', '..X..']),
  figure('rombo', 'Rombo', 'el rombo', ['..X..', '.X.X.', 'X...X', '.X.X.', '..X..']),
  figure('corazon', 'Corazón', 'el corazón', ['.X.X.', 'X.X.X', 'X...X', '.X.X.', '..X..']),
  figure('flecha', 'Flecha', 'la flecha', ['..X..', '.XXX.', 'X.X.X', '..X..', '..X..']),
  figure('piramide', 'Pirámide', 'la pirámide', ['.....', '.....', '..X..', '.XXX.', 'XXXXX']),
  figure('escalera', 'Escalera', 'la escalera', ['X....', 'XX...', 'XXX..', 'XXXX.', 'XXXXX']),
  figure('arbol', 'Árbol', 'el árbol', ['..X..', '.XXX.', 'XXXXX', '..X..', '..X..']),
  figure('casa', 'Casa', 'la casa', ['..X..', '.X.X.', 'XXXXX', 'X...X', 'XXXXX']),
  figure('copa', 'Copa', 'la copa', ['XXXXX', '.XXX.', '..X..', '..X..', '.XXX.']),
  figure('cometa', 'Cometa', 'la cometa', ['..XXX', '..XXX', '..XXX', '.X...', 'X....']),
  figure('avion', 'Avión', 'el avión', ['..X..', '..X..', 'XXXXX', '..X..', '.XXX.']),
  figure('reloj', 'Reloj de arena', 'el reloj de arena', ['XXXXX', '.X.X.', '..X..', '.X.X.', 'XXXXX']),
  figure('barco', 'Barco', 'el barco', ['..X..', '..XX.', '..X..', 'XXXXX', '.XXX.']),
  figure('martillo', 'Martillo', 'el martillo', ['.XXX.', '.XXX.', '..X..', '..X..', '..X..']),
  figure('mariposa', 'Mariposa', 'la mariposa', ['X...X', 'XX.XX', 'XXXXX', 'XX.XX', 'X...X']),
  figure('ajedrez', 'Ajedrez', 'el ajedrez', ['X.X.X', '.X.X.', 'X.X.X', '.X.X.', 'X.X.X']),
];

const ABC = {
  A: ['..X..', '.X.X.', 'XXXXX', 'X...X', 'X...X'],
  B: ['XXXX.', 'X...X', 'XXXX.', 'X...X', 'XXXX.'],
  C: ['XXXXX', 'X....', 'X....', 'X....', 'XXXXX'],
  D: ['XXXX.', 'X...X', 'X...X', 'X...X', 'XXXX.'],
  E: ['XXXXX', 'X....', 'XXXX.', 'X....', 'XXXXX'],
  F: ['XXXXX', 'X....', 'XXXX.', 'X....', 'X....'],
  G: ['XXXXX', 'X....', 'X.XXX', 'X...X', 'XXXXX'],
  H: ['X...X', 'X...X', 'XXXXX', 'X...X', 'X...X'],
  I: ['XXXXX', '..X..', '..X..', '..X..', 'XXXXX'],
  J: ['..XXX', '...X.', '...X.', 'X..X.', '.XX..'],
  K: ['X...X', 'X..X.', 'XXX..', 'X..X.', 'X...X'],
  L: ['X....', 'X....', 'X....', 'X....', 'XXXXX'],
  M: ['X...X', 'XX.XX', 'X.X.X', 'X...X', 'X...X'],
  N: ['X...X', 'XX..X', 'X.X.X', 'X..XX', 'X...X'],
  O: ['.XXX.', 'X...X', 'X...X', 'X...X', '.XXX.'],
  P: ['XXXX.', 'X...X', 'XXXX.', 'X....', 'X....'],
  Q: ['.XXX.', 'X...X', 'X.X.X', 'X..X.', '.XX.X'],
  R: ['XXXX.', 'X...X', 'XXXX.', 'X..X.', 'X...X'],
  S: ['XXXXX', 'X....', 'XXXXX', '....X', 'XXXXX'],
  T: ['XXXXX', '..X..', '..X..', '..X..', '..X..'],
  U: ['X...X', 'X...X', 'X...X', 'X...X', 'XXXXX'],
  V: ['X...X', 'X...X', '.X.X.', '.X.X.', '..X..'],
  W: ['X...X', 'X...X', 'X.X.X', 'XX.XX', 'X...X'],
  X: ['X...X', '.X.X.', '..X..', '.X.X.', 'X...X'],
  Y: ['X...X', '.X.X.', '..X..', '..X..', '..X..'],
  Z: ['XXXXX', '...X.', '..X..', '.X...', 'XXXXX'],
};
const LETRAS = Object.keys(ABC).map((k) => figure(k.toLowerCase(), `La ${k}`, `la ${k}`, ABC[k], { letter: k }));

const GROUPS = [
  { name: 'Líneas y cartón lleno', modes: LINEAS },
  { name: 'Cuadros', modes: CUADROS },
  { name: 'Dibujos', modes: DIBUJOS },
  { name: 'Letras', modes: LETRAS },
];
const MODES = [].concat(...GROUPS.map((g) => g.modes));
const byId = (id) => MODES.find((m) => m.id === id);
// Las que salen de una vez en la sala; las demás, en «Ver todas las figuras».
const FAVORITES = ['linea-completa', 'linea', 'doble-linea', 'carton-lleno', 'esquinas', 'marco', 'cuadro-pequeno', 'l', 't', 'x', 'cruz'].map(byId);

// Premios de cada forma, en orden: se ganan uno tras otro.
const MODE_GOALS = {};
const GOAL_SETS = {};
const GOAL_LABEL = {};
const GOAL_WIN = {};
MODES.forEach((m) => {
  MODE_GOALS[m.id] = m.goals || [m.id];
  if (m.goals) return;
  GOAL_SETS[m.id] = m.sets;
  GOAL_LABEL[m.id] = m.label || m.name;
  GOAL_WIN[m.id] = m.win;
});

// Las casillas con las que ya se ganó ese premio, o null. `hit(i)` dice si la casilla i está marcada.
const completed = (goal, hit) => GOAL_SETS[goal].find((set) => set.every(hit)) || null;

module.exports = { ALL_CELLS, FAVORITES, GOAL_LABEL, GOAL_SETS, GOAL_WIN, GROUPS, LINES, MODES, MODE_GOALS, completed };
