// Service worker: deja instalar la app y abrirla aunque el servidor esté dormido.
// El servidor gratis se duerme cuando nadie juega y tarda cerca de un minuto en despertar. La portada
// siempre se le pide a él, para tener la última versión; si no contesta pronto (o contesta la página de
// espera de Render), se abre la que se guardó la última vez, que se conecta sola apenas despierte.
// Solo funciona con https (o en localhost): por Wi‑Fi, con la dirección de la Mac, no se activa.
const PATIENCE = 2500; // ms que se espera a la red antes de abrir la guardada
const SIGNED = 'X-Bingo'; // con esto firma el servidor su portada: la versión

const HOME = /^\/([A-HJ-NP-Z2-9]{4})?$/i; // la portada, sola o con el código de una sala (/F4K7)
const saved = (what) => caches.match(what, { ignoreVary: true });

// Guarda la portada con todo lo que necesita, y borra la versión anterior. La portada va de última:
// si algo no alcanza a bajar, se queda la que había.
async function keep(res) {
  const version = res.headers.get(SIGNED);
  if (!res.ok || !version) return;
  const box = await caches.open(`bingo-${version}`);
  if (!await box.match('/', { ignoreVary: true })) {
    const html = await res.clone().text();
    const files = [...html.matchAll(/(?:src|href)="([^"]+\?v=[^"]+)"/g)].map((m) => m[1]);
    await box.addAll([...new Set([...files, `vendor/qrcode.min.js?v=${version}`])]);
    await box.put('/', res);
  }
  for (const old of await caches.keys()) if (old !== `bingo-${version}`) await caches.delete(old);
}

async function openHome(event) {
  const net = fetch(event.request);
  event.waitUntil(net.then((res) => keep(res.clone())).catch(() => { /* sin red o a medias: sigue la que había */ }));
  const home = await saved('/');
  if (!home) return net;
  const tired = new Promise((r) => { setTimeout(r, PATIENCE); });
  const res = await Promise.race([net.catch(() => null), tired]);
  return res && res.headers.get(SIGNED) ? res : home;
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(fetch('/').then(keep).catch(() => { /* se guarda la próxima vez que abra */ }));
});
self.addEventListener('activate', (event) => { event.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (request.mode === 'navigate' && HOME.test(url.pathname)) event.respondWith(openHome(event));
  else if (url.searchParams.has('v') && !url.pathname.startsWith('/audio/')) {
    event.respondWith(saved(request).then((res) => res || fetch(request)));
  }
});
