// Service worker mínimo: permite que el navegador ofrezca "Instalar app".
// No cachea nada: todo va siempre a la red (la app necesita datos en vivo).
self.addEventListener('install', () => { self.skipWaiting(); });
self.addEventListener('activate', (event) => { event.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', () => { /* sin caché: siempre red */ });
