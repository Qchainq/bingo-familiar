// El QR de Bre-B de quien guarda la plata: lo sube el cantor o esa persona desde una foto o una
// captura de la app de su banco, y desde ahí lo ven todos los de la sala y la TV.
import { findQr } from './comun/foto-qr.js';
import { esc } from './comun/juego.js';

const $ = (id) => document.getElementById(id);
const MINE = 'bingoQr'; // el mío, para no volver a buscarlo la próxima vez
const ROOM = 'bingoQrSala'; // { id, image } de la sala: si el servidor se reinicia, se le devuelve
const SIDE = 720;
const HEAVY = 280000; // letras que caben en un mensaje al servidor (pozo.js: QR_MAX)

let app; // lo que presta app.js
let ask; // lo que presta pozo.js: { pot, keeper, isKeeper, openForm, renderPot, showLlave, pesos }
let shown = { id: '', image: '', url: '' };
let askedAt = 0;
let offered = '';

const read = (key, empty) => { try { return JSON.parse(localStorage.getItem(key)) || empty; } catch (e) { return empty; } };
const write = (key, value) => { try { if (value) localStorage.setItem(key, JSON.stringify(value)); else localStorage.removeItem(key); } catch (e) { /* sin espacio: se pide otra vez */ } };

function toBlob(image) {
  const [head, data] = image.split(',');
  const bytes = atob(data);
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i += 1) out[i] = bytes.charCodeAt(i);
  return new Blob([out], { type: head.slice(5, head.indexOf(';')) });
}
function keep(next) {
  if (shown.url && shown.url !== next.url && shown.url.startsWith('blob:')) URL.revokeObjectURL(shown.url);
  shown = next;
}
function setImage(id, image) {
  let url = image;
  try { url = image ? URL.createObjectURL(toBlob(image)) : ''; } catch (e) { /* se usa la imagen entera */ }
  keep({ id, image, url });
}

// Al día con el de la sala: lo pide una vez, o se lo devuelve al servidor si lo perdió.
export function syncQr() {
  const now = ask.pot() && ask.pot().qr;
  if (!now) {
    if (shown.id) { keep({ id: '', image: '', url: '' }); $('qrModal').classList.add('hidden'); }
    return;
  }
  if (shown.id !== now.id) {
    const saved = read(ROOM, {});
    setImage(now.id, saved.id === now.id && typeof saved.image === 'string' ? saved.image : '');
    askedAt = 0;
    if (!$('qrModal').classList.contains('hidden')) paintSheet();
  }
  if (now.ready) {
    offered = '';
    if (shown.image || Date.now() - askedAt < 5000) return;
    askedAt = Date.now();
    app.socket.emit('getPotQr', {}, (resp) => {
      if (!resp || !resp.ok || resp.id !== shown.id) return;
      setImage(resp.id, resp.image);
      write(ROOM, { id: resp.id, image: resp.image });
      ask.renderPot();
      if (!$('qrModal').classList.contains('hidden')) paintSheet();
    });
  } else if (shown.image && offered !== now.id) {
    offered = now.id;
    app.socket.emit('potQrBack', { image: shown.image });
  }
}
export const hasQr = () => !!shown.image;
export const qrThumb = (alt) => `<img src="${esc(shown.url)}" alt="${esc(alt)}" />`;

// ---------------------------------------------------------------------------
// Subirlo
// ---------------------------------------------------------------------------
const canvas = (w, h) => { const c = document.createElement('canvas'); c.width = Math.round(w); c.height = Math.round(h); return c; };
const loadPhoto = (file) => new Promise((done, fail) => {
  const img = new Image();
  const url = URL.createObjectURL(file);
  img.onload = () => done({ img, free: () => URL.revokeObjectURL(url) });
  img.onerror = () => { URL.revokeObjectURL(url); fail(new Error('foto')); };
  img.src = url;
});
function pack(c) {
  const png = c.toDataURL('image/png');
  if (png.length < HEAVY * 0.6) return png;
  const jpg = c.toDataURL('image/jpeg', 0.88);
  return jpg.length < HEAVY ? jpg : c.toDataURL('image/jpeg', 0.6);
}
// Solo el QR, grande y con su borde blanco. null si no se ve ninguno en la foto.
function cutQr(img) {
  const [w, h] = [img.naturalWidth, img.naturalHeight];
  const small = Math.min(1, 1500 / Math.max(w, h));
  const look = canvas(w * small, h * small);
  const pen = look.getContext('2d');
  pen.fillStyle = '#fff';
  pen.fillRect(0, 0, look.width, look.height);
  pen.drawImage(img, 0, 0, look.width, look.height);
  const at = findQr(pen.getImageData(0, 0, look.width, look.height));
  if (!at) return null;
  const long = Math.max(at.w, at.h);
  const scale = SIDE / (long + 8 * at.m); // cuatro cuadritos de borde a cada lado
  const out = canvas(SIDE, SIDE);
  const ink = out.getContext('2d');
  ink.fillStyle = '#fff';
  ink.fillRect(0, 0, SIDE, SIDE);
  ink.imageSmoothingQuality = 'high';
  const [dw, dh] = [at.w * scale, at.h * scale];
  const box = [Math.round((SIDE - dw) / 2), Math.round((SIDE - dh) / 2), Math.round(dw), Math.round(dh)];
  ink.drawImage(img, at.x / small, at.y / small, at.w / small, at.h / small, ...box);
  if (at.negative) { // claro sobre oscuro: muchos bancos no lo leen así
    const part = ink.getImageData(...box);
    for (let i = 0; i < part.data.length; i += 4) for (let k = 0; k < 3; k += 1) part.data[i + k] = 255 - part.data[i + k];
    ink.putImageData(part, box[0], box[1]);
  }
  return pack(out);
}
function wholePhoto(img) {
  const scale = Math.min(1, 900 / Math.max(img.naturalWidth, img.naturalHeight));
  const out = canvas(img.naturalWidth * scale, img.naturalHeight * scale);
  const pen = out.getContext('2d');
  pen.fillStyle = '#fff';
  pen.fillRect(0, 0, out.width, out.height);
  pen.drawImage(img, 0, 0, out.width, out.height);
  return pack(out);
}

export function pickQr() {
  $('qrFile').value = ''; // la misma foto se puede volver a elegir
  $('qrFile').click();
}
function upload(image, quiet) {
  if (quiet && !app.socket.connected) return;
  app.act('potQr', { image }, (resp) => {
    if (!resp.ok) { if (!quiet) app.toast(resp.error, 4000); return; }
    if (ask.isKeeper()) write(MINE, image);
    if (!quiet) { openQr(); app.toast('✅ QR listo: ya lo ven todos. Revisa que sea el tuyo.', 4000); }
  });
}
async function photoChosen(file) {
  if (!file) return;
  let photo;
  try { photo = await loadPhoto(file); } catch (e) { return app.toast('No se pudo abrir esa imagen. Prueba con una captura de pantalla.', 4000); }
  let image = null;
  try { image = cutQr(photo.img); } catch (e) { /* no se vio */ }
  if (image) { photo.free(); return upload(image); }
  ask.openForm({
    title: 'No encontré un código QR',
    note: 'Elige una captura de pantalla donde el QR se vea completo y derecho.',
    yes: 'Elegir otra foto',
    then: () => { setTimeout(pickQr, 0); },
    alt: { label: 'Usarla así', then: () => { upload(wholePhoto(photo.img)); photo.free(); } },
  });
}
// Quien ya lo subió en otra sala no tiene que buscarlo otra vez.
export function sendSavedQr() {
  const image = read(MINE, '');
  if (typeof image === 'string' && image && ask.isKeeper() && !ask.pot().qr) upload(image, true);
}

// ---------------------------------------------------------------------------
// Verlo en grande
// ---------------------------------------------------------------------------
const setText = (id, text) => { if ($(id).textContent !== text) $(id).textContent = text; };
const onIPhone = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
function paintSheet() {
  const pot = ask.pot();
  const boss = ask.isKeeper();
  const name = (ask.keeper() || {}).name || '';
  const mayChange = boss || app.state.isHost;
  setText('qrTitle', boss ? 'Tu QR de Bre-B' : `QR de ${name}`);
  if ($('qrBig').getAttribute('src') !== shown.image) $('qrBig').src = shown.image;
  $('qrBig').alt = `QR de Bre-B de ${name}`;
  setText('qrLlave', pot.llave ? ask.showLlave(pot.llave) : '');
  $('qrLlave').classList.toggle('hidden', !pot.llave);
  setText('qrNote', boss ? 'Que lo escaneen con la app de su banco. También lo ven en su celular.'
    : `Escanéalo con la app de tu banco. Si es en este mismo celular, guárdalo${onIPhone() ? ' (o deja el dedo encima)' : ''} y búscalo desde tu banco, en tus fotos.`);
  $('btnQrSave').classList.toggle('hidden', boss);
  $('btnQrCopy').classList.toggle('hidden', boss || !pot.llave);
  $('btnQrChange').classList.toggle('hidden', !mayChange);
  $('btnQrRemove').classList.toggle('hidden', !mayChange);
}
export function openQr() {
  if (!ask.pot() || !ask.pot().qr) return;
  paintSheet();
  $('qrModal').classList.remove('hidden');
}
export const closeQr = () => $('qrModal').classList.add('hidden');

async function saveQr() {
  if (!shown.image) return;
  const blob = toBlob(shown.image);
  const name = `qr-breb-${((ask.keeper() || {}).name || 'bingo').normalize('NFD').replace(/[^a-z0-9]+/gi, '').toLowerCase() || 'bingo'}.${blob.type === 'image/png' ? 'png' : 'jpg'}`;
  // En el iPhone lo que se descarga no llega a las fotos: por «Compartir» sí («Guardar imagen»).
  if (onIPhone() && navigator.canShare) {
    const file = new File([blob], name, { type: blob.type });
    if (navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file] }); return; } catch (e) { if (e && e.name === 'AbortError') return; }
    }
  }
  const a = document.createElement('a');
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  app.toast('QR guardado. Búscalo en tus descargas o en tus fotos.', 4000);
}

export function setupQr(shared, tools) {
  app = shared;
  ask = tools;
  $('qrFile').addEventListener('change', (e) => photoChosen(e.target.files && e.target.files[0]));
  $('btnQrClose').addEventListener('click', closeQr);
  $('btnQrSave').addEventListener('click', saveQr);
  $('btnQrCopy').addEventListener('click', () => app.copyText(ask.pot().llave, 'Llave copiada. Pásale la plata y vuelve aquí.'));
  $('btnQrChange').addEventListener('click', pickQr);
  $('btnQrRemove').addEventListener('click', () => app.ask('¿Quitar el QR?', 'Los demás ya no lo van a ver.', 'Quitarlo', () => {
    if (ask.isKeeper()) write(MINE, '');
    app.act('potQr', { image: '' }, (resp) => { if (!resp.ok) app.toast(resp.error, 4000); });
  }));
}
export function forgetQr() { keep({ id: '', image: '', url: '' }); askedAt = 0; offered = ''; closeQr(); }
