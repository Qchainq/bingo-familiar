# 🎱 Bingo Familiar

Un bingo para jugar en familia, **cada quien desde su propio celular, tablet o computador**, conectados por la misma red Wi-Fi. Sin internet, sin cuentas y sin instalar nada en los celulares.

## Cómo funciona

- Una **computadora** (normalmente esta) hace de *servidor*: ejecuta el juego.
- Los demás abren una dirección en el navegador de su celular y juegan desde ahí.
- Todo se sincroniza en **tiempo real**: cuando sale una bola, todos la ven y la escuchan al instante.

## Requisitos (solo en la computadora servidor)

- Tener **Node.js** instalado (ya está en esta computadora).
- Todos los dispositivos conectados a la **misma red Wi-Fi**.

## Arrancar el juego (2 pasos)

### 1. Instalar dependencias (solo la primera vez)

```bash
npm install
```

### 2. Iniciar el servidor

```bash
npm start
```

Al arrancar, la pantalla muestra algo como:

```
🎱  BINGO FAMILIAR  🎱
================================
Abre ESTE dispositivo (el cantor) en:
  http://localhost:3000

Y los demás dispositivos (misma Wi-Fi) en:
  http://192.168.18.214:3000
O con el nombre fácil (iPhone y Mac):
  http://MacBook-Pro-de-Eduardo.local:3000
================================
```

- En la **computadora cantor**, abre `http://localhost:3000`.
- En **cada celular/tablet** hay tres formas de entrar (sin escribir la IP):
  1. **Escaneando el código QR** — En la sala (lobby) aparece un código QR: ábrelo con la cámara del celular y entrarás directo a la sala, sin escribir nada.
  2. **Con el nombre fácil** — En iPhone o Mac puedes abrir `http://<nombre-de-la-computadora>.local:3000` (aparece en la pantalla al arrancar). Funciona por Bonjour, sin internet.
  3. **Con la IP** — `http://192.168.18.214:3000` (la dirección que aparezca en tu pantalla, no necesariamente esa).

## Cómo jugar

1. **Crear la sala (solo uno)** — La persona que dirigirá toca **"Crear la sala (ser anfitrión)"**, escribe su nombre, elige su rol y toca **"Crear sala"**. Tiene dos opciones:
   - **Dirigir y jugar** 🎫: sacas las bolas y además juegas con tus propios cartones.
   - **Solo dirigir** 🎤: solo sacas las bolas y presentas el juego, sin cartones.
   Aparece un código de 4 letras/números, por ejemplo `F4K7`.
2. **Unirse** — Los demás escriben su nombre y el mismo código, y tocan **"Unirme a la sala"**. (Esta es la opción principal que ven al abrir la página.)
3. **Elegir cartones** — Cada jugador elige cuántos cartones quiere (1 a 4) y toca **"Guardar cartones"**.
4. **Elegir el modo (el cantor)** — En el lobby, el cantor toca el modo de juego: Línea, Doble línea, Cartón lleno, Línea + Cartón lleno, Cuatro esquinas, Marco o La X.
5. **Comenzar** — El cantor toca **"¡Comenzar el juego!"**.
   > ⚠️ El juego **no empieza si algún jugador aún no eligió sus cartones**: el cantor verá un aviso con los nombres que faltan. Al comenzar, la voz anuncia *"¡Suerte para todos! ¡Sale la primera balota!"*.
6. **Sacar bolas** — El cantor puede hacerlo de dos formas:
   - **Manual:** tocando **"Sacar bola"** cada vez.
   - **Automático:** tocando **"Sorteo automático"**, para que las balotas salgan solas a intervalos aleatorios (como una tómbola real). El cantor elige el ritmo: **🐢 Lento**, **⚖️ Normal** o **⚡ Rápido**. Se detiene solo cuando alguien completa el objetivo final del modo, o cuando el cantor toca **"Detener sorteo"**.
   El panel del cantor muestra las **últimas balotas** y el progreso (cuántas quedan). Todos ven cada bola **girar** en pantalla (como una tómbola) antes de revelarse, y escuchan la voz que la dice.
7. **Marcar** — Cada jugador toca los números de su cartón que van saliendo. Los números que aún no salen aparecen apagados y no se pueden marcar. Si te reincorporas a una partida ya empezada y no tenías cartones, la app te deja elegirlos en el momento.
8. **¡Premio!** — Al completar el objetivo del modo (línea, doble línea, esquinas, marco, la X o cartón lleno), el juego lo detecta solo: muestra una tarjeta con el **premio** y el **nombre del ganador** (ej. *"¡Eduardo!"*), suena una fanfarria, cae confeti y una **voz anuncia quién ganó**. El jugador también puede tocar el botón **"¡Cantar mi jugada!"**.
9. **Nueva ronda** — El cantor toca **"Reiniciar / nueva ronda"**.

## Modos de juego

Antes de empezar, el cantor elige el modo en el lobby. Todos los ven:

| Modo | En qué consiste |
|---|---|
| ➖ **Línea** | Gana quien complete una línea (fila, columna o diagonal). |
| ✌️ **Doble línea** | Gana quien complete dos líneas. |
| 🎯 **Cartón lleno** | Gana quien llene todo el cartón. |
| 🏆 **Línea + Cartón lleno** | Dos premios: primero la línea y luego el cartón lleno. |
| ⬜ **Cuatro esquinas** | Gana quien marque las 4 esquinas del cartón. |
| 🖼️ **Marco** | Gana quien complete el borde del cartón. |
| ❌ **La X** | Gana quien complete las dos diagonales. |

## Los dos roles

| Rol | Qué hace |
|---|---|
| 🎤 **Cantor (creador)** | Crea la sala y puede elegir **dirigir y jugar**, o **solo dirigir**. Saca las bolas (manual o con sorteo automático), ve el historial y reinicia la partida. |
| 🎫 **Jugador** | Elige sus cartones y marca los números. |

## El cartón

Cartón clásico **5×5** con las letras **B · I · N · G · O**:

- **B** → 1 a 15
- **I** → 16 a 30
- **N** → 31 a 45 (centro **GRATIS** ★)
- **G** → 46 a 60
- **O** → 61 a 75

Son **75 bolas** en total.

## Preguntas frecuentes

**No veo la dirección `http://192.168...`** — Reinicia el servidor; al arrancar siempre lista las direcciones disponibles. Si no aparece ninguna, revisa que la computadora esté conectada a la Wi-Fi.

**Desde el celular no carga la página** — Asegúrate de que el celular esté en la **misma red Wi-Fi** que la computadora. Si el router tiene "aislamiento de clientes / AP isolation" activado, desactívalo o usa la red de invitados.

**La voz no suena en un celular** — Activa el volumen y, si es iPhone, desactiva el modo silencio. La voz usa el idioma español del dispositivo.

**Se me bloqueó el teléfono y me sacó del juego** — Ya no pasa: al bloquearse, quedas en la sala como *"desconectado"* y al desbloquear **te reincorporas automáticamente** con tus cartones y marcas intactas. Si se cerró la página, solo vuelve a abrir la dirección y entrarás de nuevo a tu sala.

**Se cayó el cantor** — Si el que dirige se desconecta, el rol de cantor **pasa automáticamente** a otro jugador conectado, y si nadie queda conectado, el primero que regrese toma el rol. El juego nunca queda "atorado".

**Quiero salir de la sala** — En el lobby toca **"Salir de la sala"** para que no te vuelva a conectar automáticamente.

**Quiero jugar con gente de otra casa** — Esta versión funciona en red local. Para jugar por internet haría falta publicarla en línea (otra configuración).

## Archivos

- `server.js` — servidor y lógica del juego (salas, cartones, bolas, premios).
- `public/` — interfaz web (HTML, estilos y lógica del cliente).
- `package.json` — configuración y comando de arranque.
