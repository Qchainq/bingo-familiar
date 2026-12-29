// El enlace de una sala (/F4K7), la tarjeta que sale en WhatsApp y los iconos de la app instalada.
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const h = require('./helpers');

const PUBLIC = path.join(__dirname, '../public');
const pages = [];
const track = (page) => { pages.push(page); return page; };
before(h.start);
after(h.stop);
afterEach(() => { for (const page of pages.splice(0)) { assert.deepEqual(page.errors, []); page.window.close(); } });

const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1';
const get = (url, agent, headers = {}) => fetch(h.baseUrl() + url, { headers: { 'user-agent': agent, ...headers } });
// Lo que lee quien arma la tarjeta.
async function card(url, agent = 'WhatsApp/2.24.25.78 A', headers) {
  const { document } = new JSDOM(await (await get(url, agent, headers)).text()).window;
  const tag = (name) => document.querySelector(`meta[property="${name}"], meta[name="${name}"]`)?.content;
  return { title: tag('og:title'), text: tag('og:description'), url: tag('og:url'), image: tag('og:image'), width: tag('og:image:width'), height: tag('og:image:height'), about: tag('description'), bold: document.querySelectorAll('b').length };
}
// Ancho y alto escritos en el propio archivo.
function sizeOf(file) {
  const b = fs.readFileSync(path.join(PUBLIC, file));
  if (b.readUInt32BE(0) === 0x89504e47) return `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`;
  for (let i = 2; i < b.length; i += 2 + b.readUInt16BE(i + 2)) if (b[i + 1] >= 0xc0 && b[i + 1] <= 0xc2) return `${b.readUInt16BE(i + 7)}x${b.readUInt16BE(i + 5)}`;
  return '';
}

test('la tarjeta de WhatsApp dice quién invita, la sala y trae una imagen que sí muestra', async () => {
  const host = await h.createRoom('Rosa');
  const c = await card(`/${host.roomId}`);
  assert.equal(c.title, 'Únete al bingo de Rosa');
  assert.match(c.text, new RegExp(`Sala ${host.roomId} `));
  assert.equal(c.about, c.text);
  assert.equal(c.url, `${h.baseUrl()}/${host.roomId}`);
  assert.match(c.image, /^http:\/\/.+\/compartir\.jpg\?v=\w+$/, 'con la dirección completa');
  const image = await fetch(c.image);
  assert.equal(image.headers.get('content-type'), 'image/jpeg');
  assert.ok((await image.arrayBuffer()).byteLength < 300 * 1024, 'más pesada no sale');
  assert.equal(sizeOf('compartir.jpg'), `${c.width}x${c.height}`);

  assert.deepEqual(await card(`/${host.roomId.toLowerCase()}`), c, 'en minúsculas también');
  assert.deepEqual(await card(`/?room=${host.roomId}`), c, 'y con el enlace de antes');
  assert.deepEqual(await card(`/${host.roomId}`, 'facebookexternalhit/1.1 Facebot Twitterbot/1.0'), c, 'y en los mensajes del iPhone');
  const secure = await card(`/${host.roomId}`, undefined, { 'x-forwarded-proto': 'https' });
  assert.match(secure.image, /^https:/, 'detrás de Render');
  assert.match(secure.url, /^https:/);
});

test('un nombre con signos raros no daña la tarjeta', async () => {
  const host = await h.createRoom('"><b>$&');
  const c = await card(`/${host.roomId}`);
  assert.equal(c.title, 'Únete al bingo de "><b>$&');
  assert.equal(c.bold, (await card('/ZZZZ')).bold, 'no se cuela nada en la página');
});

test('sin sala, o si ya se cerró, la tarjeta sigue sirviendo', async () => {
  const home = await card('/');
  assert.equal(home.title, 'Bingo Familiar');
  assert.equal(home.url, `${h.baseUrl()}/`);
  const gone = await card('/ZZZZ');
  assert.equal(gone.title, 'Te invitaron a jugar bingo');
  assert.equal(gone.text, home.text);
  assert.equal(gone.image, home.image);
  assert.equal((await card('/?room=<b>')).title, 'Bingo Familiar');
});

test('las personas reciben la misma página con o sin código, y lo demás no se confunde con una sala', async () => {
  const [home, room] = await Promise.all(['/', '/ABCD'].map((url) => get(url, PHONE)));
  assert.equal(room.status, 200);
  assert.equal(room.headers.get('x-bingo'), home.headers.get('x-bingo'));
  assert.equal(await room.text(), await home.text());
  assert.ok((await (await get('/info', PHONE)).json()).version);
  for (const url of ['/AB0D', '/ABCDE', '/ABC']) { // no son salas: a la portada, no a un error
    const resp = await get(url, PHONE);
    assert.equal(resp.status, 200, url);
    assert.equal(new URL(resp.url).pathname, '/', url);
  }
});

test('el enlace corto llena el código y, al entrar, se quita de la dirección', async () => {
  const host = await h.createRoom('Rosa');
  const page = track(await h.openPage(`/${host.roomId.toLowerCase()}`, { name: 'Ana' }));
  assert.equal(page.$('#codeInput').value, host.roomId);
  page.click('#btnJoin');
  await h.until('entra', () => page.view() === 'lobby');
  assert.equal(page.text('#lobbyCode'), host.roomId);
  assert.equal(page.window.location.pathname, '/', 'al recargar no vuelve a la invitación');
  assert.equal(track(await h.openPage('/')).$('#codeInput').value, '');
});

test('se comparte el enlace corto: con el menú del celular y, si no hay, por WhatsApp', async () => {
  const host = await h.createRoom('Rosa');
  const page = track(await h.joinWithPage(host.roomId, 'Ana'));
  let shared;
  page.window.navigator.share = (d) => { shared = d; return Promise.resolve(); };
  page.click('#btnShareLobby');
  assert.equal(new URL(shared.url).pathname + new URL(shared.url).search, `/${host.roomId}`);
  assert.match(shared.text, new RegExp(host.roomId));
  assert.doesNotMatch(shared.text, /http/, 'el enlace va una sola vez');

  delete page.window.navigator.share;
  let opened;
  page.window.open = (url) => { opened = url; return {}; };
  page.click('#btnShareLobby');
  const text = new URL(opened).searchParams.get('text');
  assert.equal(text.split('\n').at(-1), shared.url, 'solo en su renglón');
});

test('los iconos y las capturas de instalar son los que dice el manifiesto', () => {
  const app = JSON.parse(fs.readFileSync(path.join(PUBLIC, 'manifest.webmanifest'), 'utf8'));
  for (const { src, sizes } of [...app.icons, ...app.screenshots]) assert.equal(sizeOf(src.split('?')[0]), sizes, src);
  assert.deepEqual(app.icons.map((i) => `${i.sizes} ${i.purpose}`), ['192x192 any', '512x512 any', '512x512 maskable']);
  assert.equal(sizeOf('apple-touch-icon.png'), '180x180');
  // El iPhone pinta de negro lo transparente, y Android recorta el suyo: estos dos van rellenos.
  for (const file of ['apple-touch-icon.png', 'icon-maskable-512.png']) assert.equal(fs.readFileSync(path.join(PUBLIC, file)).includes('tRNS'), false, file);
});
