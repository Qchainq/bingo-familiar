# 🎱 Bingo Familiar

Bingo multijugador para jugar en familia: **cada quien desde su celular, tablet o computador**, con narración por voz, 7 modos de juego, chat y estadísticas.

La interfaz está pensada primero para jugar **desde el móvil (Android e iPhone)**: la balota actual siempre a la vista, los cartones en grande, cuánto te falta para ganar y los botones al alcance del pulgar. También funciona en tablet y computador.

Hay **dos formas de usarlo**:

| | 🌍 En línea (Render) | 🏠 En red local (esta Mac) |
|---|---|---|
| Dirección | **https://bingo-familiar-co.onrender.com** | http://localhost:3000 · http://Bingo.local:3000 |
| Depende de | la nube (siempre disponible) | que esta Mac esté encendida |
| Requisitos | internet | misma red Wi‑Fi |
| Nota | plan gratuito: se duerme tras 15 min sin uso (despierta en ≈1 min) | autoarranque al iniciar sesión |

Repositorio: **https://github.com/Qchainq/bingo-familiar**

---

## 🌍 En línea (recomendado para la familia)

Abre **https://bingo-familiar-co.onrender.com** en el PC del cantor y en los celulares. No hace falta tener la Mac encendida.

- Está desplegado en **Render** (plan gratuito), con HTTPS y WebSocket.
- El plan gratuito **duerme el servicio tras 15 minutos sin uso**: la primera visita después de un rato tarda **≈1 minuto** en despertar (el enlace no cambia y Render muestra una pantalla de espera). **Durante la partida no se duerme**, porque la actividad WebSocket cuenta como tráfico.
- Al cambiar el código hay que pulsar **Manual Deploy → Deploy latest commit** en el panel de Render (el repo se conectó como *Public Git repository*, así que no despliega solo con `git push`).

### 🏷️ ¿Qué versión está publicada?

En la portada y en la sala, abajo, aparece por ejemplo **Versión 1.3.0 · 94b5c94 · 28/12/2026**: número de versión, commit publicado y fecha de ese commit.

- **Comprobar un despliegue:** el código del commit debe ser el mismo del último commit en GitHub (`git log -1 --format=%h`). Si no coincide, falta el *Manual Deploy* o todavía no termina.
- Si un dispositivo tiene abierta una versión anterior, ahí mismo dice **"Hay una versión nueva. Toca para actualizar."**
- Un **+** tras el commit (solo en local) indica cambios sin confirmar en esta Mac.
- El número se cambia en `package.json` (`version`); el commit y la fecha salen solos.
- También en `GET /info` (`version`, `commit`, `date`).

## 🏠 En red local (sin internet)

- La **Mac servidor** (esta computadora) ejecuta el juego; los demás se conectan por la misma Wi‑Fi.
- Direcciones al arrancar: `http://localhost:3000`, `http://Bingo.local:3000` (Bonjour, iPhone/Mac) y `http://<IP-LAN>:3000`.
- En la pantalla del anfitrión hay un **código QR** para entrar sin escribir nada.
- **Autoarranque** (`~/Library/LaunchAgents/`):
  - `com.bingofamiliar.server.plist` → lanza `node server.js` al iniciar sesión y lo reinicia si se cae.
  - `com.bingofamiliar.awake.plist` → ejecuta `caffeinate -i` para que la Mac no se duerma.
- **Túnel de Tailscale** (respaldo, mientras la Mac esté encendida): **https://bingo.tail8f72db.ts.net** (Funnel activo).
- Ver estado: `launchctl print gui/$(id -u)/com.bingofamiliar.server` · logs en `/tmp/bingo-server.log` · reiniciar: `launchctl kickstart -k gui/$(id -u)/com.bingofamiliar.server`.

### Arrancar en local desde cero

```bash
npm install      # dependencias
npm run build    # minifica (esbuild) y genera los .br de Brotli
npm start        # servidor en el puerto 3000 (o el de la variable PORT)
npm test         # compila y corre las pruebas automáticas
```

- Requiere **Node.js** (probado con v20+).
- `PORT` es opcional (por defecto 3000); en la nube la plataforma lo inyecta.
- `npm run build` = esbuild → `app.min.js`, `style.min.css`, `vendor/qrcode.min.js` + `scripts/build-br.js` (version .br).
- Endpoint de salud: `GET /healthz` → `ok`.

---

## 🎮 Cómo se juega

1. **Crear la sala (solo uno, el cantor)** — Escribe tu nombre, toca *Crear una sala*, elige el rol y **Crear sala**:
   - **Dirigir y jugar**: saca las balotas y además juega con sus cartones.
   - **Solo dirigir**: saca las balotas y ve el tablero con los 75 números.
   Aparece un **código de 4 caracteres** (ej. `F4K7`).
2. **Unirse** — Los demás escriben su nombre y el código (o entran por el **QR** / enlace `?room=CODIGO`). Si el celular tenía guardada otra sala, manda la del enlace y aparece un botón para volver a la anterior.
3. **Cartones por persona** — El cantor toca **1, 2, 3 o 4** y a todos les llega esa misma cantidad, cada quien con números distintos; quien entra después también la recibe. Así todos tienen la misma posibilidad de ganar. Con **Libre**, cada jugador elige cuántos lleva. Cada quien ve los suyos en la sala (**"Ver mis cartones"**) y puede **cambiarlos por otros**.
4. **Elegir modo y voz (el cantor)** — En la sala.
5. **Comenzar** — *"Comenzar el juego"*. A todos les sale un momento la tarjeta **¡A jugar!** con el dibujo de lo que hay que completar. Abajo se ve cuántos están listos (y, en modo Libre, quién falta por elegir); el cantor puede **quitar** a quien ya no esté con la **✕** de su nombre.
6. **Sacar balotas** — El cantor:
   - **Manual:** *"Sacar balota"* (o barra espaciadora).
   - **Automático:** *"Auto"*, con ritmo Lento / Normal / Rápido (en el celular, en el botón de ajustes). Hace una pausa de 8 segundos tras un premio intermedio, y se detiene solo al completar el objetivo final o si no queda nadie conectado.
   - Todos ven la balota girar y luego revelarse; **la voz solo suena en el dispositivo del cantor**.
7. **Marcar** — Toca los números que ya salieron: se resaltan en amarillo hasta que los marcas. Un doble toque sin querer no borra la marca; para quitarla, vuelve a tocar.
   - **Con 2 cartones** en el celular se ven los dos. **Con 3 o 4** se ve uno en grande y todos en miniatura arriba: la miniatura se ilumina si a ese cartón le falta marcar un número, y se toca para cambiar (nunca cambia sola al salir una balota). **"Ver todos"** los pone juntos, y se recuerda en ese celular.
   - Arriba dice cuánto falta para el premio (*"Línea: te faltan 2"*). Cuando falta uno, avisa cuál (*"¡Solo te falta el 33!"*), lo señala en el cartón y a los demás les sale *"🔥 ¡A Ana le falta 1!"*.
8. **¡Premio!** — Se detecta solo al marcar: tarjeta con el premio y el ganador, fanfarria, confeti y la voz. A quien gana le dice **¡Ganaste!** y a los demás, quién ganó. La tarjeta se quita sola con la siguiente balota. Los premios se suman en un **marcador** (🏆) que sigue en la sala de una ronda a otra.
9. **Nueva ronda** — Con los **mismos cartones** o con **cartones nuevos** (en modo Libre, cada quien vuelve a elegir).

### Empates

Si varias personas completan la jugada **con la misma balota, comparten el premio**, sin importar quién toque primero la pantalla. Se puede empatar hasta que salga la siguiente balota.

### Roles y estados

| Rol | Qué hace |
|---|---|
| 🎤 **Cantor** | Crea la sala, elige modo y voz, saca las balotas, reinicia la ronda. Puede **dirigir y jugar** o **solo dirigir**. |
| 🎫 **Jugador** | Recibe sus cartones (o los elige, en modo Libre) y marca los números. |
| 👀 **Espectador** | Entra con el código cuando la partida ya empezó. Ve la partida en vivo (balota actual, tablero con los 75 números, chat, ganador) pero no marca ni reclama. En la siguiente ronda (al volver al lobby) recibe la misma cantidad de cartones que los demás (o los elige, en modo Libre) y pasa a jugar. |

### Modos

| Modo | En qué consiste |
|---|---|
| ➖ **Línea** | Gana quien complete una línea (fila, columna o diagonal). |
| ✌️ **Doble línea** | Gana quien complete dos líneas. |
| 🎯 **Cartón lleno** | Gana quien llene todo el cartón. |
| 🏆 **Línea + Cartón lleno** | Dos premios: primero la línea y luego el cartón lleno. |
| ⬜ **Cuatro esquinas** | Gana quien marque las 4 esquinas del cartón. |
| 🖼️ **Marco** | Gana quien complete el borde del cartón. |
| ❌ **La X** | Gana quien complete las dos diagonales. |

### El cartón

Cartón clásico **5×5** con **B · I · N · G · O** (75 bolas, centro **GRATIS**):

- **B** → 1–15 · **I** → 16–30 · **N** → 31–45 · **G** → 46–60 · **O** → 61–75

Los cartones se generan con `crypto.randomInt` (Fisher‑Yates). **No se repiten cartones dentro de una sala** y el orden de las balotas es una permutación aleatoria sin sesgo. La app **no favorece a nadie**.

---

## 🎙️ Las 11 voces

El cantor elige la voz en el lobby y puede escucharla con **Probar**. Todas están **grabadas de antemano** (no dependen de ningún servicio al jugar). Las tres primeras son las más expresivas; **Ximena** viene elegida:

| Voz | Acento | Género |
|---|---|---|
| 🇪🇸 Ximena | Española, muy animada | Femenina |
| ✨ Emma | Animada | Femenina |
| ✨ Andrew | Animado | Masculina |
| 🇨🇴 Salomé | Colombiana | Femenina |
| 🇨🇴 Gonzalo | Colombiano | Masculina |
| 🇲🇽 Dalia | Mexicana | Femenina |
| 🇲🇽 Jorge | Mexicano | Masculina |
| 🇪🇸 Elvira | Española | Femenina |
| 🇪🇸 Álvaro | Español | Masculina |
| 🇦🇷 Elena | Argentina | Femenina |
| 🇦🇷 Tomás | Argentino | Masculina |

- **Lo que dicen**, además del número:
  - Al empezar: *"¡Ojo al cartón, que esto se prendió!"*.
  - Después de algunos números, su dicho (*22: "¡Los dos patitos!"*, *13: "¡Toquen madera!"*) o una frase de ánimo. Nunca en dos balotas seguidas.
  - Cuando a alguien le falta uno (*"¡Cuidado, alguien está que gana!"*).
  - Al ganar: *"¡Bingo, bingo! ¡Felicidades! ¡Ganó Freddy!"*, con el nombre de quien ganó. (En *Línea + Cartón lleno*, el primer premio dice *"¡Línea, línea!"*.) Hay unos 400 nombres y parentescos grabados; si el nombre no está, o si dos jugadores se llaman igual, lo dice la voz del dispositivo.
  - Los números mandan: una frase solo suena si cabe entera antes de la próxima balota, y un premio espera a que termine el número.
  - En la sala, el interruptor **"Con frases divertidas"** las apaga; quedan los números y los premios.
- Audios en `public/audio/<voz>/`: `intro`, `ball-1…75`, `dicho-<número>`, `animo-1…12`, `casi-1…5`, `gana-…` y `gano-<nombre>` (537 por voz). `nombres.json` es la lista de nombres.
- **Cambiar frases o agregar nombres de la familia:** se editan en `scripts/voces.py` (`NOMBRES`) y se graban con `npm run voces` (necesita internet, [uv](https://docs.astral.sh/uv/) y ffmpeg). Para rehacer una grabación, borra antes su archivo.
- Se reproducen con **Web Audio API** (el mismo AudioContext del pitido: funciona en iPhone aunque no toques la pantalla) con respaldo `<audio>` y, por último, la voz del sistema (`speechSynthesis`).
- **Solo suena en el dispositivo del cantor**; los celulares de los jugadores no hablan.
- Durante la partida la app pide **Wake Lock** en todos los dispositivos para que la pantalla no se apague.

---

## 🧩 Extras

- 😂 **Reacciones** durante la partida (👏 🎉 😂 😱 ❤️): vuelan por la pantalla de todos. Los jugadores las tienen abajo; el cantor, en el botón 😀.
- 💬 **Chat corto** (botón arriba a la derecha): mensajes (máx. 120 caracteres, últimos 60).
- 📳 **Sonido y vibración** al marcar un número y cuando te falta uno (el iPhone no permite vibrar desde una página web).
- 📤 **Compartir enlace** (lobby y juego): menú de compartir del móvil o WhatsApp → `…/?room=CODIGO`.
- 🔔 **Avisos**: *"X se desconectó"*, *"X volvió"*, *"X salió"*, *"🎤 Ahora dirige: X"*.
- ⏱ **Estadísticas de ronda**: cronómetro en vivo y, al ganar, *"2:30 · 38 balotas"*.
- 👀 **Espectadores** (ver arriba).
- 🚪 **Salir** desde cualquier pantalla (botón en el lobby y en la barra del juego).
- ✕ **Quitar jugadores** desde el lobby (solo el cantor; pide confirmación).
- 🔁 **Reconexión**: si el móvil se bloquea y vuelve, se reincorpora con sus cartones y marcas.
- 👑 **Cantor**: si se desconecta, el rol pasa temporalmente a otro; **cuando el creador vuelve, recupera el rol**. Si el creador sale con 🚪, el rol queda para el nuevo cantor.
- ⏳ **Si la sala se pierde** (p. ej. reinicio de Render), la app avisa: *"La sala se perdió porque el servidor se reinició. Crea una sala nueva…"*.
- ⌨️ **Atajos del cantor**: `Espacio` = sacar balota · `A` = sorteo automático · `Esc` = cerrar modales/chat.
- 📱 **PWA**: `manifest.webmanifest` + iconos 192/512 + service worker (`sw.js`) → el navegador ofrece **"Instalar app"** (Android/Chrome).
- 📋 Historial de balotas, pantalla completa, copiar código, QR, confeti, fanfarria.
- ⚡ Rendimiento: gzip/Brotli, caché inmutable con versión (`?v=`), CSS inline, SVG favicon, qrcode en `requestIdleCallback`, ETag 304.

---

## ❓ Preguntas frecuentes

**La primera visita en línea tarda ~1 min** — Es el plan gratuito de Render despertando tras 15 min sin uso. Durante el juego no se duerme. Si quieres evitarlo: un ping periódico (p. ej. GitHub Actions o cron-job.org cada 10 min) consume casi las 750 h/mes de instancia.

**La voz no suena en el móvil del cantor** — Toca una vez la pantalla (desbloquea el audio); en iPhone desactiva el modo silencio. La voz ya se reproduce por el AudioContext del pitido. Durante la partida la app pide Wake Lock para que la pantalla no se apague sola.

**Se me bloqueó el teléfono y me sacó del juego** — Quedas como *"desconectado"*; al volver te reincorporas automáticamente con cartones y marcas. Si eras el creador de la sala, recuperas el rol de cantor.

**Se cayó el cantor** — El rol pasa al siguiente jugador conectado (no a un espectador, salvo que no quede nadie más). El creador lo recupera al reconectar.

**Entré con el código y la partida ya había empezado** — Entras como **espectador**. Espera a que el cantor reinicie la ronda: en el lobby recibes tus cartones (o los eliges, en modo Libre) y juegas.

**Quiero jugar con gente de otra casa** — Usa el enlace en línea: **https://bingo-familiar-co.onrender.com** (no hace falta Wi‑Fi común ni Tailscale).

**No veo la dirección `192.168…`** — Reinicia el servidor local; al arrancar lista las IP. Revisa que la Mac esté conectada a la Wi‑Fi.

**Desde el celular no carga la página local** — Debe estar en la **misma Wi‑Fi**. Si el router tiene *AP isolation*, desactívalo.

**¿Se pueden crear varias salas a la vez?** — Sí, cada sala es independiente. Un mismo navegador, eso sí, guarda una sola sesión: si estás en una sala, toca 🚪 salir para crear otra.

**¿Cuántos jugadores?** — Sin límite programado (en la práctica, decenas; lo normal en familia: 5–20). Cada jugador lleva de 1 a 4 cartones, la misma cantidad para todos salvo en modo Libre.

---

## 🚀 Despliegue (Render)

- `render.yaml` (Blueprint): servicio **bingo-familiar-co**, `runtime: node`, **plan free**, región **virginia**; build `npm install --include=dev && npm run build`; start `npm start`; health check `/healthz`.
- URL: **https://bingo-familiar-co.onrender.com** (el nombre `bingo-familiar` ya estaba tomado por otro proyecto).
- Tras un `git push`: **Manual Deploy → Deploy latest commit** (no hay auto‑deploy porque el repo se conectó como público).
- Límites del plan gratis: 750 h de instancia/mes, 512 MB RAM, 0.1 CPU, se duerme a los 15 min sin tráfico, **el sistema de archivos es efímero** y Render puede reiniciar el servicio cuando quiera.
- **Las salas viven en memoria**: si Render reinicia en mitad de una partida, se pierde (la app lo avisa). No hay base de datos.

## 📁 Estructura

```
server.js                 Servidor Express + Socket.IO (salas, cartones, bolas, premios, chat)
public/index.html         Interfaz (HTML; el CSS se incrusta al servirla)
public/style.css          Estilos (+ style.min.css)
public/app.js             Lógica del cliente (+ app.min.js)
public/audio/<voz>/       537 grabaciones por voz, 11 voces
public/vendor/            socket.io.min.js · qrcode.min.js
public/manifest.webmanifest, sw.js, icon-192.png, icon-512.png, favicon.svg, favicon.ico, apple-touch-icon.png
scripts/build-br.js       Genera los .br (Brotli) al hacer npm run build
scripts/voces.py          Libreto y grabación de las voces (npm run voces)
test/servidor.test.js     Pruebas de reglas y salas
test/app.test.js          Pruebas de la página en un navegador simulado (jsdom)
test/celular.test.js      Pruebas de cartones grandes, cuánto falta, reacciones y marcador
test/voz.test.js          Pruebas de las grabaciones y de cuándo suena cada frase
test/helpers.js           Utilidades de las pruebas
render.yaml               Blueprint de Render
package.json              Versión, dependencias y scripts (start, build, test)
```

### Dependencias

- **Producción:** `express`, `socket.io`, `compression`
- **Desarrollo:** `esbuild` (minificar), `socket.io-client` y `jsdom` (pruebas)

### Pruebas

`npm test` levanta el servidor real en un puerto libre (no toca el de la partida) y comprueba la misma cantidad de cartones para todos, empates, toques repetidos, enlaces e invitaciones, espectadores, cambio de cantor, sorteo sin nadie conectado, limpieza de salas, cartones grandes, aviso de "te falta 1", reacciones, marcador, voces y la versión. Tarda unos 20 segundos. Conviene correrlas antes de cada `git push`.

### API de eventos (Socket.IO, resumen)

`createRoom`, `joinRoom`, `checkSession`, `rejoinRoom`, `leaveRoom`, `setCards`, `setCardsPerPlayer`, `setGameMode`, `setVoice`, `startGame`, `drawBall`, `toggleAutoDraw`, `setAutoSpeed`, `markCell`, `claimBingo`, `resetGame`, `kickPlayer`, `chatSend`, `react`
→ Emite: `roomUpdate`, `yourCards`, `ballDrawn`, `winner`, `winHighlight`, `almost`, `reaction`, `chatLog`, `chatMessage`, `youWereRemoved`.
