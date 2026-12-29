# 🎱 Bingo Familiar

Bingo multijugador para jugar en familia: **cada quien desde su celular, tablet o computador**, con narración por voz, 50 formas de ganar, chat y estadísticas. Y, si están juntos, **el tablero en grande en la TV**.

La interfaz está pensada primero para jugar **desde el móvil (Android e iPhone)**: la balota actual siempre a la vista, los cartones en grande, cuánto te falta para ganar y los botones al alcance del pulgar. También funciona en tablet y computador.

Hay **dos formas de usarlo**:

| | 🌍 En línea (Render) | 🏠 En red local (esta Mac) |
|---|---|---|
| Dirección | **https://bingo-familiar-co.onrender.com** | http://localhost:3000 en la Mac · http://<IP de la Mac>:3000 en los demás |
| Depende de | la nube (siempre disponible) | que esta Mac esté encendida |
| Requisitos | internet | misma red Wi‑Fi |
| Nota | plan gratuito: se duerme tras 15 min sin uso (despierta en ≈1 min) | autoarranque al iniciar sesión |

Repositorio: **https://github.com/Qchainq/bingo-familiar**

---

## 🌍 En línea (recomendado para la familia)

Abre **https://bingo-familiar-co.onrender.com** en el PC del cantor y en los celulares. No hace falta tener la Mac encendida.

- Está desplegado en **Render** (plan gratuito), con HTTPS y WebSocket.
- El plan gratuito **duerme el servicio tras 15 minutos sin uso**: la primera visita después de un rato tarda **≈1 minuto** en despertar (el enlace no cambia). Quien ya haya entrado antes desde ese navegador ve de una vez la portada, con el aviso de que está despertando, y se conecta sola; a quien entra por primera vez Render le muestra su propia pantalla de espera. **Durante la partida no se duerme**, porque la actividad WebSocket cuenta como tráfico.
- Al cambiar el código hay que pulsar **Manual Deploy → Deploy latest commit** en el panel de Render (el repo se conectó como *Public Git repository*, así que no despliega solo con `git push`).

### 🏷️ ¿Qué versión está publicada?

En la portada y en la sala, abajo, aparece por ejemplo **Versión 1.7.1 · 94b5c94 · 28/12/2026**: número de versión, commit publicado y fecha de ese commit.

- **Comprobar un despliegue:** el código del commit debe ser el mismo del último commit en GitHub (`git log -1 --format=%h`). Si no coincide, falta el *Manual Deploy* o todavía no termina.
- Si un dispositivo tiene abierta una versión anterior, ahí mismo dice **"Hay una versión nueva. Toca para actualizar."**
- Un **+** tras el commit (solo en local) indica cambios sin confirmar en esta Mac.
- El número se cambia en `package.json` (`version`); el commit y la fecha salen solos.
- También en `GET /info` (`version`, `commit`, `date`).

## 🏠 En red local (sin internet)

- La **Mac servidor** (esta computadora) ejecuta el juego; los demás se conectan por la misma Wi‑Fi.
- Direcciones al arrancar: `http://localhost:3000`, `http://<IP-LAN>:3000` (sirve en todos) y `http://Bingo.local:3000` (Bonjour: iPhone y Mac; muchos Android no la entienden).
- En la pantalla del cantor hay un **código QR** para entrar sin escribir nada. Lleva la dirección con números, la que entienden todos los celulares.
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
- `npm run build` = esbuild → `app.min.js`, `style.min.css`, `tv.min.js`, `tv.min.css`, `vendor/qrcode.min.js` + `scripts/build-br.js` (versión .br, y `audio/version.txt`: la huella de las grabaciones; **si cambia una voz hay que volver a compilar**). `app.js` y `tv.js` comparten los archivos de `public/comun/`, y esbuild los junta. Los de la TV se compilan para navegadores de 2018 en adelante (`chrome63`).
- Endpoint de salud: `GET /healthz` → `ok`.

---

## 🎮 Cómo se juega

1. **Crear la sala (solo uno, el cantor)** — Escribe tu nombre, toca *Crear una sala*, elige el rol y **Crear sala**:
   - **Dirigir y jugar**: saca las balotas y además juega con sus cartones.
   - **Solo dirigir**: saca las balotas y ve el tablero con los 75 números.
   Aparece un **código de 4 caracteres** (ej. `F4K7`).
2. **Unirse** — Los demás escriben su nombre y el código (o entran por el **QR** / enlace `…/F4K7`). Si el celular tenía guardada otra sala, manda la del enlace y aparece un botón para volver a la anterior.
3. **Cartones por persona** — El cantor toca **1, 2, 3 o 4** y a todos les llega esa misma cantidad, cada quien con números distintos; quien entra después también la recibe. Así todos tienen la misma posibilidad de ganar. Con **Libre**, cada jugador elige cuántos lleva. Cada quien ve los suyos en la sala (**"Ver mis cartones"**) y puede **cambiarlos por otros**.
4. **Elegir modo y voz (el cantor)** — En la sala. Ahí mismo cada quien escoge el **sonido de su dispositivo**: voz, solo efectos o silencio.
5. **Comenzar** — *"Comenzar el juego"*. A todos les sale un momento la tarjeta **¡A jugar!** con el dibujo de lo que hay que completar. Abajo se ve cuántos están listos (y, en modo Libre, quién falta por elegir); el cantor puede **quitar** a quien ya no esté con la **✕** de su nombre.
6. **Sacar balotas** — Salen solas: la primera, 2 segundos después de *"Comenzar el juego"*. El cantor no tiene que tocar nada.
   - **Ritmo:** Lento / Normal / Rápido (en el celular, en el botón de ajustes).
   - **Pasar a manual:** *"Pausa"*; entonces aparece *"Sacar balota"* (o barra espaciadora) para cada una. *"Auto"* las vuelve a soltar solas.
   - El automático hace una pausa de 8 segundos tras un premio intermedio, y se detiene solo al completar el objetivo final o si no queda nadie conectado.
   - Todos ven la balota girar y luego revelarse; de entrada, **la voz solo suena en el dispositivo del cantor**. Quien juega desde otra casa la prende en el suyo con el botón del **parlante**.
7. **Marcar** — Toca los números que ya salieron: se resaltan en amarillo hasta que los marcas. La marca se ve al instante; si en ese momento no hay conexión, se guarda y se envía al volver. Un doble toque sin querer no borra la marca; para quitarla, vuelve a tocar.
   - **Con 2 cartones** en el celular se ven los dos. **Con 3 o 4** se ve uno en grande y todos en miniatura arriba: la miniatura se ilumina si a ese cartón le falta marcar un número, y se toca para cambiar (nunca cambia sola al salir una balota). **"Ver todos"** los pone juntos, y se recuerda en ese celular.
   - Arriba dice cuánto falta para el premio (*"Línea: te faltan 2"*). Cuando falta uno, avisa cuál (*"¡Solo te falta el 33!"*), lo señala en el cartón y a los demás les sale *"🔥 ¡A Ana le falta 1!"*.
8. **¡Premio!** — Se detecta solo al marcar: tarjeta con el premio, el ganador y **su cartón, con los números con los que ganó**, para que todos lo revisen; fanfarria, confeti y la voz. A quien gana le dice **¡Ganaste!** y a los demás, quién ganó. La tarjeta se quita sola con la siguiente balota y se vuelve a abrir tocando el nombre del ganador, arriba del cartón. Los premios se suman en un **marcador** (🏆) que sigue en la sala de una ronda a otra.
9. **Otra ronda** — Un toque en *"Otra ronda"* y empieza de una vez, con los mismos cartones. *"Cartones nuevos"* reparte otros números, la misma cantidad que llevaba cada quien. Para cambiar el modo, la voz, la apuesta o cuántos cartones: *"Opciones" → "Volver a la sala"*. A mitad de partida está en el botón de ajustes, *"Nueva ronda"*.

### 📺 En la TV

La TV muestra la balota gigante, el tablero con los 75 números, qué se juega, a quién le falta uno y el cartón de quien gana. También **canta**: mientras tenga sonido, el celular del cantor se calla. Todo se maneja desde los celulares; en la TV solo se presiona **OK una vez**.

1. En el navegador de la TV se abre la dirección del juego con **`/tv`** al final: `192.168.x.x:3000/tv` en casa o `bingo-familiar-co.onrender.com/tv` en línea.
2. Se presiona **Empezar en esta TV**. Hace falta ese OK para que el navegador deje sonar la voz.
3. Aparecen un **QR gigante** y un código. Hay dos maneras de seguir:
   - **Empezar desde la TV:** todos escanean el QR. **El primero que entra dirige** el juego desde su celular.
   - **Ya hay una sala en el celular:** el cantor toca **Mostrar en una TV** (en la sala o, durante la partida, en el botón de compartir) y escribe el código de la TV.

- La TV **no es un jugador**: no sale en la lista, no lleva cartones ni puede quedar dirigiendo.
- Si la TV se apaga, se desconecta o se queda sin sonido, **la voz vuelve sola** al celular del cantor. Al volver, la TV se pone al día sin repetir lo que ya pasó.
- Si todos se van, la TV vuelve a la espera con el mismo código. Se quita desde el celular en *TV conectada → Quitarla*.
- Sirve en el navegador de la TV, en un computador conectado por HDMI o en un TV Box. Si el navegador es demasiado antiguo, la página lo dice.

### Entrar con la partida empezada

Quien llega tarde **juega de una vez**: recibe tantos cartones como los demás, con los números que ya salieron **marcados**. Para que sea justo:

- Nunca le toca un cartón que ya tenga hecho el premio que se está jugando: a todos les falta al menos un número.
- Salir y volver a entrar **no cambia los cartones**: recibe los mismos que tenía.
- Si la ronda ya se ganó o ya no quedan balotas, mira y juega en la siguiente.

El código y el QR están en el botón de compartir, arriba, durante toda la partida.

### 💰 Jugar apostando (opcional)

De entrada se juega **sin apostar**, como siempre. En la sala, el cantor puede marcar **Apostando** y se abren las opciones: cuánto vale cada cartón, con cuánto entra cada quien, cómo se reparte el pozo entre la línea y el cartón lleno, y **quién guarda la plata**.

**La app no mueve plata: lleva las cuentas.** Ni los bancos ni Nequi dejan que una página cobre y pague sola entre personas, así que una persona de la familia guarda la plata:

1. **Cada quien le pasa su plata por Bre-B** a quien la guarda, desde el banco que tenga: la app muestra su **llave** (con un botón para copiarla) y, si lo subió, su **QR**. Después toca **Ya los pasé**. También se puede dar en efectivo.
2. **Quien la guarda confirma** con **Me llegó** cuando la ve en su banco. Desde ahí esa persona tiene **saldo**.
3. **Cada ronda se paga sola:** al comenzar, a cada quien se le descuenta lo de sus cartones, y a quien gana se le suma el premio. Con una sola transferencia se juegan varias rondas.
4. **Al final, *Cerrar las cuentas*** dice cuánto pasarle a cada quien, con su llave para copiar. *Mandar el resumen al grupo* lo comparte, sin las llaves de nadie.

La **llave** puede ser el celular, el documento, el correo, la que da el banco (empieza por `@`) o el código de un comercio. Para quitarla se borra y se toca *Listo*: entonces le pasan con el QR o en efectivo.

El **QR** es opcional. Lo sube el cantor, o quien guarda la plata, desde *Subir tu QR de Bre-B*: basta una captura de pantalla de la app del banco, y la página recorta sola el código (así no se ve el saldo ni nada más de la captura). Lo ven todos en su celular —para escanearlo o guardarlo en sus fotos— y sale grande en la TV mientras se espera. Si cambia quien guarda la plata, el QR se quita.

Las tres reglas:

- **Sin plata confirmada, no se juega esa ronda:** se mira. En cuanto quien guarda la plata confirma, se puede pagar y entrar, aunque ya vaya empezada.
- **Si hay empate, el premio se reparte** en partes iguales.
- **Si la ronda no termina** (el cantor empieza otra o vuelve a la sala), **a todos se les devuelve lo que pusieron**, y no cuenta el premio que ya se hubiera ganado en ella.

Además:

- Todos ven la plata de todos. La **llave de cada quien solo la ve quien guarda la plata**; la de esa persona, y su QR, los ven todos los de la sala, para poder pasarle.
- *No juego la próxima ronda* sirve para descansar una sin perder el saldo.
- La TV muestra cuánto vale cada premio, cuánto se lleva quien gana y los saldos.
- **Las cuentas se guardan en los celulares**: cada uno tiene una copia cerrada con la clave del servidor, que nadie puede cambiar. Si el servidor se reinicia, el primero que vuelve recupera la sala con el saldo de todos, y la ronda que iba se devuelve. La copia sirve por 3 días.
- En la nube hay que poner una vez esa clave: ver [Despliegue](#-despliegue-render). Si falta, quien guarda la plata ve un aviso.

### Una persona, un puesto

En una sala no hay dos personas con el mismo nombre (da igual con mayúsculas o tildes). Cada navegador guarda sus datos aparte y una página no puede saber que otro es el mismo celular, así que a quien escribe un nombre que ya está se le pregunta: *"Eduardo ya está en esta sala. ¿Eres tú?"*.

- **Sí, soy yo:** vuelve a su puesto, con sus mismos cartones, marcas y premios. Donde estaba abierto antes, se cierra. Desde ahí la sala también conoce ese navegador, y no vuelve a preguntar.
- **No, soy otra persona:** agrega su apellido o una letra.
- **Si hay plata de por medio** (tiene saldo, o es quien guarda la de todos), lo tiene que confirmar el cantor o quien guarda la plata: les sale un aviso arriba, *"Eduardo quiere volver a su puesto"*. Si no hay nadie conectado, se le pregunta al primero que entre.
- **Si alguien está usando ese puesto en ese momento**, decide él mismo, el cantor o quien guarda la plata. Un celular guardado, o con otra app encima, no cuenta: en unos segundos entra solo.

En la sala de espera, y al empezar cada ronda, quien lleva **2 minutos desconectado** sale de la lista. No pierde nada: al abrir otra vez la página vuelve a su puesto. Quien tiene saldo se queda a la vista, y el cantor también.

### Empates

Si varias personas completan la jugada **con la misma balota, comparten el premio**, sin importar quién toque primero la pantalla. Se puede empatar hasta que salga la siguiente balota.

### Roles y estados

| Rol | Qué hace |
|---|---|
| 🎤 **Cantor** | Crea la sala, elige modo y voz, saca las balotas, reinicia la ronda. Puede **dirigir y jugar** o **solo dirigir**. |
| 🎫 **Jugador** | Recibe sus cartones (o los elige, en modo Libre) y marca los números. |
| 👀 **Espectador** | Entra cuando la ronda ya se ganó o se está acabando, o no alcanzó a elegir cartones antes de eso (modo Libre). Ve la partida en vivo (balota actual, tablero con los 75 números, chat, ganador) pero no marca ni reclama. En la siguiente ronda recibe la misma cantidad de cartones que los demás (o los elige, en modo Libre) y pasa a jugar. |
| 📺 **TV** | Muestra la sala en grande y canta. No juega ni dirige. |

### Formas de ganar

Hay **50**. En la sala salen las más pedidas; *Ver todas las figuras* abre el resto, cada una con su dibujo. Mientras se juega, en el cartón van apagadas las casillas que no cuentan.

| Forma | En qué consiste |
|---|---|
| ➖ **Línea** | Gana quien complete una línea (fila, columna o diagonal). |
| ✌️ **Doble línea** | Gana quien complete dos líneas. |
| 🎯 **Cartón lleno** | Gana quien llene todo el cartón. |
| 🏆 **Línea + Cartón lleno** | Dos premios: primero la línea y luego el cartón lleno. |
| ⬜ **Cuatro esquinas** | Gana quien marque las 4 esquinas del cartón. |
| 🔲 **Cuadro pequeño** | Los 8 números que rodean el centro. |
| 🖼️ **Cuadro grande** | Todo el borde del cartón (antes se llamaba *Marco*). |
| ◽ **Cuadrito** | 4 números juntos en cualquiera de las esquinas. |
| ❤️ **Dibujos** | Cruz, rombo, corazón, flecha, pirámide, escalera, árbol, casa, copa, cometa, avión, reloj de arena, barco, martillo, mariposa y ajedrez. |
| 🔤 **Letras** | Todo el abecedario: la L, la T, la X… |

Las figuras se ganan **tal como están dibujadas** (la L no vale al revés). Para agregar otra basta con dibujarla en `public/comun/figuras.js`: es el mismo archivo para el servidor, los celulares y la TV.

### El cartón

Cartón clásico **5×5** con **B · I · N · G · O** (75 bolas, centro **GRATIS**):

- **B** → 1–15 · **I** → 16–30 · **N** → 31–45 · **G** → 46–60 · **O** → 61–75

Los cartones se generan con `crypto.randomInt` (Fisher‑Yates). **No se repiten cartones dentro de una sala** y el orden de las balotas es una permutación aleatoria sin sesgo. La app **no favorece a nadie**.

---

## 🎙️ Las 8 voces

El cantor elige la voz en el lobby y puede escucharla con **Probar**. Todas están **grabadas de antemano** (no dependen de ningún servicio al jugar). De entrada canta **Jorge**:

| Voz | Acento | Género |
|---|---|---|
| 🇲🇽 Jorge | Mexicano | Masculina |
| 🇨🇴 Gonzalo | Colombiano | Masculina |
| 🇦🇷 Tomás | Argentino | Masculina |
| 🇨🇴 Salomé | Colombiana | Femenina |
| 🇲🇽 Dalia | Mexicana | Femenina |
| 🇦🇷 Elena | Argentina | Femenina |
| 🇪🇸 Álvaro | Español | Masculina |
| 🇪🇸 Elvira | Española | Femenina |

- **Lo que dicen:**
  - Cada balota, solo su letra y su número: *"I, dieciséis"*, *"Ene, treinta"*.
  - Al empezar: *"¡Ojo al cartón, que esto se prendió!"*.
  - Cuando a alguien le falta uno: *"¡Cuidado, alguien está que gana!"* o *"¡Ojo, que alguien va a ganar!"*. Es lo único que se dice entre balotas, y espera si no cabe antes de la próxima.
  - Al ganar: *"¡Bingo, bingo! ¡Felicidades! ¡Ganó Freddy!"*, con el nombre de quien ganó. (En *Línea + Cartón lleno*, el primer premio dice *"¡Línea, línea!"*.) Hay unos 400 nombres y parentescos grabados; si el nombre no está, o si dos jugadores se llaman igual, lo dice la voz del dispositivo (se busca una del mismo género y, si hay, latina).
  - Un premio espera a que termine el número.
- Audios en `public/audio/<voz>/`: `intro`, `ball-1…75`, `casi-1`, `casi-2`, `gana-…` y `gano-<nombre>` (488 por voz). `nombres.json` es la lista de nombres.
- **Cambiar frases o agregar nombres de la familia:** se editan en `scripts/voces.py` (`NOMBRES`) y se graban con `npm run voces` (necesita internet, [uv](https://docs.astral.sh/uv/) y ffmpeg). Para rehacer una grabación, borra antes su archivo.
- Se reproducen con **Web Audio API** (el mismo AudioContext del pitido: funciona en iPhone aunque no toques la pantalla) con respaldo `<audio>` y, por último, la voz del sistema (`speechSynthesis`).
- **De entrada solo suena en el dispositivo del cantor.** En cada dispositivo se escoge *Voz*, *Solo efectos* o *Silencio* (en la sala o con el parlante, durante la partida), y se recuerda. Si están juntos conviene que cante uno solo.
- Si el celular **traba el audio** (una llamada, un audio de otra app, unos audífonos que se conectan), la app lo nota y lo abre de nuevo; apagar y prender la voz también lo abre desde cero.
- Durante la partida la app mantiene **la pantalla encendida** en todos los dispositivos: con *Wake Lock* donde hay HTTPS y, por la Wi‑Fi de casa (sin HTTPS, donde el navegador no lo ofrece), con un video diminuto y sin sonido (`public/audio/despierta.mp4`).

---

## 🧩 Extras

- 😂 **Reacciones** durante la partida (👏 🎉 😂 😱 ❤️): vuelan por la pantalla de todos. Los jugadores las tienen abajo; el cantor, en el botón 😀.
- 💬 **Chat corto** (botón arriba a la derecha): mensajes (máx. 120 caracteres, últimos 60).
- 📳 **Sonido y vibración** al marcar un número y cuando te falta uno (el iPhone no permite vibrar desde una página web).
- 📤 **Compartir enlace** (lobby y juego): menú de compartir del móvil o WhatsApp → `…/F4K7` (los de antes, `…/?room=F4K7`, siguen sirviendo). Si llega con algo pegado, como un punto o una barra, igual abre la sala; una dirección que no existe lleva a la portada. En WhatsApp sale una tarjeta con la imagen `compartir.jpg`, quién invita y el código; la arma `preview` en `server.js`, pensada para la dirección de internet: con la de la Wi‑Fi de la casa puede que WhatsApp no la muestre. Durante la partida muestra también el QR y el código, para que entre alguien más.
- 🔔 **Avisos**: *"X se desconectó"*, *"X volvió"*, *"X salió"*, *"🎤 Ahora dirige: X"*.
- ⏱ **Estadísticas de ronda**: cronómetro en vivo y, al ganar, *"2:30 · 38 balotas"*.
- 👀 **Espectadores** (ver arriba).
- 🚪 **Salir** desde cualquier pantalla (botón en el lobby y en la barra del juego); siempre pregunta antes.
- ✕ **Quitar jugadores** desde el lobby (solo el cantor; pide confirmación).
- 🔁 **Reconexión**: si el móvil se bloquea y vuelve, se reincorpora con sus cartones y marcas. Si se cayeron todos (p. ej. la Wi‑Fi), al volver alguien las balotas siguen saliendo solas.
- 👑 **Cantor**: si se desconecta se le esperan 20 segundos (recargar la página no le quita el mando); si no vuelve, el rol pasa temporalmente a otro (si nadie más está conectado, al primero que llegue, aunque esté mirando); **cuando el creador vuelve, recupera el rol**. Si el creador sale con 🚪, el rol queda para el nuevo cantor.
- ⏳ **Si la sala se pierde** (p. ej. reinicio de Render) y se jugaba sin apostar, la app avisa: *"La sala F4K7 ya se cerró. Entra a otra o crea una nueva."*.
- 📴 **Sin conexión**: las marcas del cartón se guardan y se envían al volver. Lo demás (sacar balota, escribir en el chat, anotar plata) no se hace a medias: avisa, y lo escrito queda ahí para enviarlo después.
- ⌨️ **Atajos del cantor**: `Espacio` = sacar balota · `A` = pausa / automático · `Esc` = cerrar modales/chat.
- 📱 **PWA**: `manifest.webmanifest` (iconos, uno aparte con margen para el recorte redondo de Android, y capturas `instalar-*.jpg`) + service worker (`sw.js`) → el navegador ofrece **"Instalar app"** (Android/Chrome).
- 😴 **Abre aunque el servidor duerma** (`sw.js`): la portada siempre se pide a la red, para tener la última versión. Si en 2,5 segundos no contesta el bingo, o contesta la página de espera de Render, se abre la que quedó guardada. El servidor firma la suya con `X-Bingo` y así se distinguen. Lo que se toque mientras tanto (*Unirme*, *Crear sala*) se hace al conectar, una sola vez. Si resulta que ya hay otra versión, la portada se renueva sola, salvo que estén escribiendo. Solo funciona con https o en `localhost`: por Wi‑Fi, con la dirección de la Mac, no se activa.
- 🎨 **Sus colores en cualquier celular**: la página declara que sirve en claro y en oscuro (`color-scheme`), para que el modo oscuro de Android no la recoloree. Si aun así Samsung Internet la oscurece, en sus ajustes, en *Labs*, está la opción de usar el tema oscuro del propio sitio (*Use website dark theme*).
- 🟰 **Se ve igual en iPhone, Android y TV**: la letra va con la app (*Figtree*, `public/fonts/`) y los emojis, las banderas y la estrella del cartón son dibujos propios (`public/comun/dibujos.js`), porque cada celular trae los suyos. Las preguntas ("¿Salir de la sala?") también son de la app y no del navegador. Lo único distinto: el botón de pantalla completa sale en Android, porque el iPhone no lo permite. Un emoji nuevo en la app necesita su dibujo (hay una prueba que lo revisa).
- 🗂️ **La sala en dos pestañas**: cada QR que se escanea abre otra. Son la misma persona en las dos, y solo queda desconectada al cerrar la última.
- 📐 **Barras de Android**: en Android la página no se dibuja debajo de la barra de la hora ni la de los botones; si algún navegador igual la tapa sin avisar, la app deja el espacio (`fitSystemBars`).
- 📋 Historial de balotas, pantalla completa, copiar código, QR, confeti, fanfarria.
- ⚡ Rendimiento: gzip/Brotli, caché inmutable con versión (`?v=`), CSS inline, SVG favicon, qrcode en `requestIdleCallback`, ETag 304.
- 🐢 **Internet lento**: la primera visita baja unos 110 KB. En la partida cada aparato recibe la sala entera una sola vez (`roomUpdate`) y después solo lo que cambió (`roomChange`): unos 0,2 KB por balota, sean 5 personas o 13 apostando. Una página vieja que siga abierta no pide los cambios (`auth.changes`) y la sigue recibiendo entera. Los mensajes no se comprimen a propósito: con iOS 15 se cae la conexión ([WebKit 228296](https://bugs.webkit.org/show_bug.cgi?id=228296)).
- 🔊 **La voz se baja desde la sala de espera** (unos 760 KB), solo en el aparato que va a cantar, y queda guardada: otro día no se vuelve a bajar, aunque haya una versión nueva del juego.

---

## ❓ Preguntas frecuentes

**La primera visita en línea tarda ~1 min** — Es el plan gratuito de Render despertando tras 15 min sin uso. Durante el juego no se duerme. Si ese navegador ya había entrado, la portada abre de una vez y avisa mientras tanto. Si quieres evitarlo: un ping periódico (p. ej. GitHub Actions o cron-job.org cada 10 min) consume casi las 750 h/mes de instancia.

**La voz no suena en el móvil del cantor** — Toca una vez la pantalla (desbloquea el audio); en iPhone desactiva el modo silencio. Revisa también el botón del parlante: debe estar en *Voz*.

**Se me bloqueó el teléfono y me sacó del juego** — Quedas como *"desconectado"*; al volver te reincorporas automáticamente con cartones y marcas. Si eras el creador de la sala, recuperas el rol de cantor.

**Se cayó el cantor** — Se le esperan 20 segundos y, si no vuelve, el rol pasa al siguiente jugador conectado (no a un espectador, salvo que no quede nadie más). El creador lo recupera al reconectar.

**Entré con el código y la partida ya había empezado** — Juegas de una vez: recibes tus cartones (o los eliges, en modo Libre) con los números que ya salieron marcados. Solo si la ronda ya se ganó o se está acabando entras como **espectador**, y juegas en la próxima.

**La TV no suena** — Sube el volumen de la TV y presiona OK otra vez en el control. Mientras la TV no tenga sonido, canta el celular del cantor.

**La TV dice que su navegador es muy antiguo** — Conecta un computador por HDMI o un TV Box y abre ahí la misma dirección, `/tv`.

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
- **Las salas viven en memoria**: si Render reinicia en mitad de una partida, se pierde (la app lo avisa). No hay base de datos. Apostando, la sala se recupera desde los celulares.
- **Clave para jugar apostando** (una sola vez): en Render, *bingo-familiar-co → Environment*, agrega la variable **`BINGO_CLAVE`** con un texto largo cualquiera y guarda. No hay que recordarla ni compartirla; si se cambia, las copias que haya en los celulares dejan de servir. En la Mac se crea sola, en el archivo `.clave` (no se sube a GitHub).

## 📁 Estructura

```
server.js                 Servidor Express + Socket.IO (salas, cartones, bolas, premios, chat)
pozo.js                   Las cuentas de jugar apostando y la copia cerrada que guardan los celulares
public/index.html         Interfaz (HTML; el CSS se incrusta al servirla)
public/style.css          Estilos (+ style.min.css)
public/app.js             Lógica del cliente (+ app.min.js)
public/pozo.js            Las pantallas de jugar apostando (va dentro de app.min.js)
public/pozo-qr.js         Subir, ver y guardar el QR de Bre-B
public/puesto.js          «¿Eres tú?»: volver al puesto de uno desde otro navegador
public/tv.html, tv.css, tv.js  La TV: página aparte y liviana (+ tv.min.css, tv.min.js)
public/comun/             Lo que comparten el celular y la TV: figuras.js (las formas de ganar; también lo usa el servidor), juego.js, estado.js (junta los cambios de la sala), foto-qr.js (busca el QR en la captura), voz.js, pantalla.js, dibujos.js
public/fonts/              La letra de la app (Figtree, licencia libre OFL)
public/audio/<voz>/       488 grabaciones por voz, 8 voces
public/audio/despierta.mp4  Video sin sonido que mantiene la pantalla encendida sin HTTPS
public/vendor/            socket.io.min.js · qrcode.min.js
public/manifest.webmanifest, sw.js, icon-192.png, icon-512.png, icon-maskable-512.png, favicon.svg, favicon-32.png, favicon.ico, apple-touch-icon.png
public/compartir.jpg      La imagen del enlace en WhatsApp (1200×630, menos de 300 KB)
public/instalar-*.jpg     Las capturas que muestra Android al instalar
scripts/build-br.js       Genera los .br (Brotli) y la versión de las grabaciones al hacer npm run build
scripts/voces.py          Libreto y grabación de las voces (npm run voces)
test/servidor.test.js     Pruebas de reglas y salas
test/app.test.js          Pruebas de la página en un navegador simulado (jsdom)
test/celular.test.js      Pruebas de cartones grandes, cuánto falta, reacciones y marcador
test/voz.test.js          Pruebas de las grabaciones y de cuándo suena cada frase
test/entrar-tarde.test.js  Pruebas de entrar con la partida empezada
test/tv.test.js           Pruebas de la TV: servidor, pantalla y celular conectado
test/pozo.test.js         Pruebas de las cuentas: que la plata siempre cuadre, y recuperar la sala
test/pozo-pantallas.test.js  Pruebas de jugar apostando en los celulares y la TV
test/figuras.test.js      Pruebas de las formas de ganar
test/dos-pestanas.test.js  Pruebas de la sala abierta en dos pestañas
test/puesto.test.js       Pruebas de que nadie salga repetido en la lista
test/enlace.test.js       Pruebas del enlace corto, la tarjeta de WhatsApp y los iconos
test/liviano.test.js      Pruebas de lo que pesa cada cosa y de abrir con el servidor dormido
test/foto-qr.test.js      Pruebas de encontrar el QR dentro de una captura
test/repaso.test.js       Fallos que salieron al revisar todo el juego, para que no vuelvan
test/repaso-plata.test.js  Lo mismo, de la plata, la TV y la voz
test/helpers.js           Utilidades de las pruebas
render.yaml               Blueprint de Render
package.json              Versión, dependencias y scripts (start, build, test)
```

### Dependencias

- **Producción:** `express`, `socket.io`, `compression`
- **Desarrollo:** `esbuild` (minificar), `socket.io-client` y `jsdom` (pruebas)

### Pruebas

`npm test` levanta el servidor real en un puerto libre (no toca el de la partida) y comprueba la misma cantidad de cartones para todos, empates, toques repetidos, enlaces e invitaciones, espectadores, cambio de cantor, sorteo sin nadie conectado, limpieza de salas, cartones grandes, aviso de "te falta 1", reacciones, marcador, otra ronda, cartón ganador, sonido por dispositivo, marcas sin conexión, pantalla encendida, voces, audio trabado, colores y barras de Android, entrar con la partida empezada, la sala en dos pestañas, que se vea igual en iPhone y Android, la TV, y la versión. Tarda alrededor de un minuto. Conviene correrlas antes de cada `git push`.

### API de eventos (Socket.IO, resumen)

`createRoom`, `joinRoom`, `claimAnswer`, `claimCancel`, `checkSession`, `rejoinRoom`, `leaveRoom`, `setCards`, `setCardsPerPlayer`, `setGameMode`, `setVoice`, `startGame`, `drawBall`, `toggleAutoDraw`, `setAutoSpeed`, `markCell`, `claimBingo`, `resetGame`, `kickPlayer`, `chatSend`, `react`, `openScreen`, `screenVoice`, `attachScreen`, `detachScreens`
Apostando: `setPot`, `setKeeper`, `potSent`, `potUnsent`, `potLlave`, `potQr`, `potQrBack`, `getPotQr`, `potConfirm`, `potCash`, `potRest`, `potClose`, `potPaid`, `potEnd`
→ Emite: `roomUpdate`, `roomChange`, `yourCards`, `ballDrawn`, `winner`, `winHighlight`, `almost`, `reaction`, `chatLog`, `chatMessage`, `youWereRemoved`, `screenRoom`, `money`, `potCopy`, `potLlaves`.
