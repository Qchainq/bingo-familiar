// Encuentra el código QR dentro de una foto o una captura de pantalla, para recortar solo eso:
// las capturas del banco traen también el nombre, los botones y a veces el saldo.
// No lo lee: busca los tres cuadros de las esquinas, que son iguales en cualquier QR
// (negro, blanco, negro, blanco, negro, con anchos 1-1-3-1-1).

// Imagen en grises (0 a 255), sumando transparencia sobre blanco.
function toGray({ data, width, height }) {
  const out = new Uint8Array(width * height);
  for (let i = 0, j = 0; i < out.length; i += 1, j += 4) {
    const a = data[j + 3] / 255;
    out[i] = (0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2]) * a + 255 * (1 - a);
  }
  return out;
}

// 1 = tinta. Cada punto se compara con lo que tiene alrededor: así aguanta sombras y fondos de color.
function inkAround(gray, width, height, reach, share) {
  const w = width + 1;
  const sums = new Float64Array(w * (height + 1));
  for (let y = 0; y < height; y += 1) {
    let row = 0;
    for (let x = 0; x < width; x += 1) {
      row += gray[y * width + x];
      sums[(y + 1) * w + x + 1] = sums[y * w + x + 1] + row;
    }
  }
  const ink = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    const [y0, y1] = [Math.max(0, y - reach), Math.min(height, y + reach + 1)];
    for (let x = 0; x < width; x += 1) {
      const [x0, x1] = [Math.max(0, x - reach), Math.min(width, x + reach + 1)];
      const mean = (sums[y1 * w + x1] - sums[y0 * w + x1] - sums[y1 * w + x0] + sums[y0 * w + x0]) / ((y1 - y0) * (x1 - x0));
      ink[y * width + x] = gray[y * width + x] < mean * share ? 1 : 0;
    }
  }
  return ink;
}
function inkUnder(gray, limit) {
  const ink = new Uint8Array(gray.length);
  for (let i = 0; i < gray.length; i += 1) ink[i] = gray[i] < limit ? 1 : 0;
  return ink;
}

// ¿Cinco franjas seguidas con anchos 1-1-3-1-1? Devuelve el ancho de un cuadrito, o 0.
function moduleOf(runs) {
  const total = runs[0] + runs[1] + runs[2] + runs[3] + runs[4];
  if (total < 7) return 0;
  const m = total / 7;
  const slack = m * 0.62;
  const ok = Math.abs(runs[0] - m) < slack && Math.abs(runs[1] - m) < slack && Math.abs(runs[3] - m) < slack && Math.abs(runs[4] - m) < slack
    && Math.abs(runs[2] - 3 * m) < 3 * slack;
  return ok ? m : 0;
}
// Desde el centro de un cuadro, mide las cinco franjas hacia los dos lados en una dirección.
function crossCheck(ink, width, height, cx, cy, dx, dy, most) {
  const at = (n) => {
    const [x, y] = [cx + dx * n, cy + dy * n];
    return x < 0 || y < 0 || x >= width || y >= height ? -1 : ink[y * width + x];
  };
  const runs = [0, 0, 0, 0, 0];
  let n = 0;
  while (at(n) === 1) { runs[2] += 1; n -= 1; }
  while (at(n) === 0 && runs[1] <= most) { runs[1] += 1; n -= 1; }
  while (at(n) === 1 && runs[0] <= most) { runs[0] += 1; n -= 1; }
  const back = n;
  n = 1;
  while (at(n) === 1) { runs[2] += 1; n += 1; }
  const end = n;
  while (at(n) === 0 && runs[3] <= most) { runs[3] += 1; n += 1; }
  while (at(n) === 1 && runs[4] <= most) { runs[4] += 1; n += 1; }
  const m = moduleOf(runs);
  return m ? { m, center: (back + 1 + runs[0] + runs[1] + end - 1) / 2 } : null;
}

// Los cuadros de las esquinas que se vean en la imagen: { x, y, m, hits }.
function findCorners(ink, width, height) {
  const found = [];
  for (let y = 0; y < height; y += 1) {
    const runs = [0, 0, 0, 0, 0];
    let k = 0; // en qué franja va: las pares son tinta
    for (let x = 0; x <= width; x += 1) {
      const dark = x < width ? ink[y * width + x] : -1;
      if (dark === (k % 2 ? 0 : 1)) { runs[k] += 1; continue; }
      if (k === 0 && !runs[0]) continue;
      if (k < 4) { if (dark < 0) break; k += 1; runs[k] = 1; continue; }
      const m = moduleOf(runs);
      if (m) {
        const cx = Math.round(x - runs[4] - runs[3] - runs[2] / 2);
        const v = crossCheck(ink, width, height, cx, y, 0, 1, m * 3);
        const cy = v && Math.round(y + v.center);
        const h = v && cy >= 0 && cy < height && crossCheck(ink, width, height, cx, cy, 1, 0, m * 3);
        // y en diagonal, que es donde se delatan los que se parecen por casualidad
        const d = h && crossCheck(ink, width, height, Math.round(cx + h.center), cy, 1, 1, m * 4);
        if (d && Math.abs(v.m - h.m) < 0.5 * h.m) {
          const [px, py, pm] = [cx + h.center, cy, (v.m + h.m) / 2];
          const same = found.find((f) => Math.abs(f.x - px) < 2 * pm && Math.abs(f.y - py) < 2 * pm && Math.abs(f.m - pm) < 0.5 * pm);
          if (same) {
            const n = same.hits;
            Object.assign(same, { x: (same.x * n + px) / (n + 1), y: (same.y * n + py) / (n + 1), m: (same.m * n + pm) / (n + 1), hits: n + 1 });
          } else found.push({ x: px, y: py, m: pm, hits: 1 });
        }
      }
      // se corren dos franjas y se sigue
      runs[0] = runs[2]; runs[1] = runs[3]; runs[2] = runs[4]; runs[3] = 1; runs[4] = 0;
      k = 3;
      if (dark < 0) break;
    }
  }
  return found.filter((f) => f.hits > Math.max(1, f.m)) // el centro mide tres cuadritos de alto
    .sort((a, b) => b.hits - a.hits).slice(0, 40);
}

// De todos, los tres que forman una escuadra: dos lados iguales y un ángulo recto.
function bestThree(corners) {
  let best = null;
  for (let a = 0; a < corners.length; a += 1) {
    for (let b = 0; b < corners.length; b += 1) {
      for (let c = b + 1; c < corners.length; c += 1) {
        if (a === b || a === c) continue;
        const [A, B, C] = [corners[a], corners[b], corners[c]];
        const [u, v] = [[B.x - A.x, B.y - A.y], [C.x - A.x, C.y - A.y]];
        const [lu, lv] = [Math.hypot(u[0], u[1]), Math.hypot(v[0], v[1])];
        const m = (A.m + B.m + C.m) / 3;
        const odd = Math.max(Math.abs(A.m - m), Math.abs(B.m - m), Math.abs(C.m - m)) / m;
        const sides = Math.abs(lu - lv) / Math.max(lu, lv);
        const angle = Math.abs((u[0] * v[0] + u[1] * v[1]) / (lu * lv));
        const across = (lu + lv) / 2 / m; // un QR tiene de 21 a 177 cuadritos por lado: entre centros, 7 menos
        if (odd > 0.4 || sides > 0.2 || angle > 0.25 || across < 11 || across > 180) continue;
        const cost = odd + sides * 2 + angle * 2;
        if (!best || cost < best.cost) best = { cost, m, points: [A, B, C, { x: B.x + C.x - A.x, y: B.y + C.y - A.y }] };
      }
    }
  }
  return best;
}

// { x, y, w, h, m, negative } del QR en la imagen (m: lo que mide un cuadrito; negative: claro sobre
// oscuro), o null si no se ve ninguno.
export function findQr(image) {
  const { width, height } = image;
  const gray = toGray(image);
  const negative = () => gray.map((v) => 255 - v);
  const reach = Math.max(12, Math.round(Math.min(width, height) / 9));
  const tries = [
    () => inkUnder(gray, 128),
    () => inkAround(gray, width, height, reach, 0.86),
    () => inkAround(gray, width, height, Math.round(reach / 2.5), 0.9),
    () => inkUnder(gray, 80),
    () => inkUnder(gray, 190),
    () => inkUnder(negative(), 128), // claro sobre oscuro
  ];
  let best = null;
  for (const ink of tries) {
    const three = bestThree(findCorners(ink(), width, height));
    if (three && (!best || three.cost < best.cost)) best = { ...three, negative: ink === tries[tries.length - 1] };
    if (best && best.cost < 0.12) break; // tan parejo que no puede ser otra cosa
  }
  if (!best) return null;
  const edge = best.m * 3.5;
  const xs = best.points.map((p) => p.x);
  const ys = best.points.map((p) => p.y);
  const [x0, y0] = [Math.max(0, Math.min(...xs) - edge), Math.max(0, Math.min(...ys) - edge)];
  const [x1, y1] = [Math.min(width, Math.max(...xs) + edge + 1), Math.min(height, Math.max(...ys) + edge + 1)];
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0, m: best.m, negative: best.negative };
}
