// Mantener la pantalla encendida: en el celular durante la partida, y en la TV siempre.
let needed = () => true;
export function keepAwakeWhile(check) { needed = check; }

let wakeLock = null;
let wakeLockPending = false;
export async function requestWakeLock() {
  if (document.visibilityState !== 'visible') return;
  if (!navigator.wakeLock) return playAwakeVideo();
  if (wakeLock || wakeLockPending) return;
  wakeLockPending = true;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
  } catch (e) { playAwakeVideo(); /* lo negó, p. ej. por ahorro de batería */ }
  wakeLockPending = false;
}
export function releaseWakeLock() {
  try { if (wakeLock) wakeLock.release(); } catch (e) { /* nada */ }
  wakeLock = null;
  if (awakeVideo) awakeVideo.pause();
}

// Por la Wi‑Fi de casa la página va sin HTTPS, y ahí el navegador no ofrece Wake Lock. Un
// video diminuto y sin sonido hace lo mismo: ni Safari ni Chrome apagan la pantalla mientras
// corre. Solo vale si tiene pista de audio y no está en "muted", y Safari lo ignora con "loop"
// o si llega al final. Dura menos de 5 s para que Android no lo muestre como música.
let awakeVideo = null;
let awakePrimed = false; // ya corrió una vez, tras un toque
export function playAwakeVideo() {
  if (awakePrimed && !needed()) return;
  if (!awakeVideo) {
    awakeVideo = document.createElement('video');
    awakeVideo.className = 'awake-video';
    awakeVideo.setAttribute('playsinline', '');
    awakeVideo.setAttribute('aria-hidden', 'true');
    awakeVideo.disableRemotePlayback = true;
    awakeVideo.src = 'audio/despierta.mp4';
    awakeVideo.addEventListener('timeupdate', () => { if (awakeVideo.currentTime > 3) awakeVideo.currentTime = 0; });
    document.body.appendChild(awakeVideo);
  }
  if (!awakeVideo.paused) return;
  // El iPhone solo lo deja correr si la primera vez fue con un toque: se prueba en cuanto
  // tocan algo (al escribir el nombre) y se detiene hasta que empiece la partida.
  awakeVideo.play().then(() => { awakePrimed = true; if (!needed()) awakeVideo.pause(); }).catch(() => { /* al próximo toque */ });
}
