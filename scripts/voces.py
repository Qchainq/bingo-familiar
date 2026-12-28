"""Graba las voces del bingo (public/audio/<voz>/*.mp3).

    uv run --with edge-tts --with numpy scripts/voces.py            # todo lo que falte
    uv run --with edge-tts --with numpy scripts/voces.py emma jorge # solo esas voces

Necesita internet y ffmpeg. Cada grabación queda sin silencios a los lados y con
el mismo volumen. Para rehacer una, borra su archivo y vuelve a correrlo.
"""
import asyncio
import json
import os
import re
import subprocess
import sys
import unicodedata

import edge_tts
import numpy as np

AQUI = os.path.dirname(os.path.abspath(__file__))
SALIDA = os.environ.get('SALIDA', os.path.join(AQUI, '..', 'public', 'audio'))
HZ = 24000

VOCES = {
    'ximena': 'es-ES-XimenaNeural',
    'emma': 'en-US-EmmaMultilingualNeural',
    'andrew': 'en-US-AndrewMultilingualNeural',
    'salome': 'es-CO-SalomeNeural',
    'gonzalo': 'es-CO-GonzaloNeural',
    'dalia': 'es-MX-DaliaNeural',
    'jorge': 'es-MX-JorgeNeural',
    'elvira': 'es-ES-ElviraNeural',
    'alvaro': 'es-ES-AlvaroNeural',
    'elena': 'es-AR-ElenaNeural',
    'tomas': 'es-AR-TomasNeural',
}

UNIDADES = ['', 'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez', 'once', 'doce',
            'trece', 'catorce', 'quince', 'dieciséis', 'diecisiete', 'dieciocho', 'diecinueve', 'veinte', 'veintiuno',
            'veintidós', 'veintitrés', 'veinticuatro', 'veinticinco', 'veintiséis', 'veintisiete', 'veintiocho',
            'veintinueve']
DECENAS = {3: 'treinta', 4: 'cuarenta', 5: 'cincuenta', 6: 'sesenta', 7: 'setenta'}
LETRAS = ['be', 'i', 'ene', 'ge', 'o']
# El canto cambia un poco de una balota a otra, como lo haría una persona.
CANTOS = [('¡La {l}, {n}!', 6, 4), ('¡Con la {l}, {n}!', 10, 10), ('¡La {l}... {n}!', 4, 0)]
# Más claro todavía: lo usan la voz que viene elegida y las dos que hablan varios idiomas
# (con los cantos de arriba, su "la i, dieciocho" no se entendía).
CLARAS = {'ximena', 'emma', 'andrew'}
CANTOS_CLAROS = [('¡Con la {l}! ¡El {n}!', 6, 6), ('¡Con la {l}! ¡El {n}!', 10, 14), ('¡Con la {l}! ¡El {n}!', 4, 0)]

# Lo que se dice después de algunos números.
DICHOS = {
    1: '¡El solitario!', 2: '¡La parejita!', 3: '¡Los tres mosqueteros!', 4: '¡Las patas de la mesa!',
    5: '¡Choca esos cinco!', 6: '¡La media docena!', 7: '¡Las vidas del gato!', 8: '¡El muñeco de nieve!',
    9: '¡Y nació el bebé!', 10: '¡Un diez en conducta!', 11: '¡El equipo completo!', 12: '¡Una docena de huevos!',
    13: '¡Toquen madera!', 14: '¡Los enamorados!', 15: '¡La niña bonita!', 18: '¡Ya es mayor de edad!',
    20: '¡Veinte en punto!', 22: '¡Los dos patitos!', 24: '¡Llegó la Nochebuena!', 25: '¡Feliz Navidad!',
    28: '¡Febrero loco!', 29: '¡Año bisiesto!', 30: '¡Día de pago!', 31: '¡Feliz año nuevo!',
    33: '¡La edad de Cristo!', 40: '¡Los cuarenta ladrones!', 44: '¡Las dos sillitas!', 50: '¡Medio siglo!',
    52: '¡Las semanas del año!', 60: '¡Un minuto completo!', 64: '¡El tablero de ajedrez!',
    65: '¡Hora de jubilarse!', 72: '¡Tres días de fiesta!', 75: '¡El último de la fila!',
}
ANIMO = ['¡Esto se puso bueno!', '¡No se me duerman!', '¡Ojo, mucho ojo!', '¡Ay, qué nervios!', '¡A marcar, familia!',
         '¡Huele a bingo!', '¿Quién lo tiene?', '¡Vamos, familia!', '¡Revisen ese cartón!', '¡Esto está que arde!',
         '¡Dedos cruzados!', '¡Que no tiemble la mano!']
CASI = ['¡Cuidado, alguien está que gana!', '¡Ay, ay, ay! ¡Falta poquito!', '¡A alguien le falta uno!',
        '¡El premio está cerquita!', '¡Qué tensión, familia!']
# Al ganar: esto y enseguida "¡Ganó Freddy!" (o quien sea; ver NOMBRES).
GANA = {
    'bingo': '¡Bingo, bingo! ¡Felicidades!',
    'linea': '¡Línea, línea! ¡Felicidades!',  # primer premio de "Línea + Cartón lleno"
    'empate': '¡Hubo empate! ¡Felicidades!',
}
# Si falta el nombre de alguien de la familia, agrégalo aquí y corre `npm run voces`.
# (El nombre que no esté lo dice la voz del celular o computador.)
NOMBRES = """
Abigail Adela Adolfo Adriana Adrián Agustín Aída Alba Alberto Alejandra Alejandro Alexandra Alexander Alexis Alfonso
Alfredo Alicia Alonso Álvaro Amalia Amanda Amparo Ana Anabel Andrea Andrés Ángel Ángela Angélica Angie Aníbal Antonia
Antonio Ariana Ariel Armando Arturo Astrid Aurora Bárbara Beatriz Belén Benjamín Bernardo Bertha Betty Bibiana Blanca
Brayan Brenda Camila Camilo Carlos Carlota Carmen Carmenza Carolina Catalina Catherine Cecilia César Cindy Clara Claudia
Consuelo Cristian Cristina Cristóbal Dalia Damián Daniel Daniela Danilo Danna Darío David Dayana Débora Diana Diego Dilan
Dora Doris Edgar Edison Eduardo Edwin Efraín Elena Elías Elisa Elizabeth Elkin Elsa Elvira Emilia Emilio Emma Emmanuel
Enrique Erika Ernesto Esperanza Esteban Estela Ester Eugenia Eva Fabián Fabio Fabiola Federico Felipe Félix Fernanda
Fernando Flor Francisca Francisco Franklin Freddy Gabriel Gabriela Genaro Gerardo Germán Gilberto Gina Giovanny Gladys
Gloria Gonzalo Graciela Gregorio Guadalupe Guillermo Gustavo Harold Héctor Helena Henry Hernán Hernando Hilda Hugo
Humberto Ignacio Inés Ingrid Irene Iris Isaac Isabel Isabela Ismael Iván Jaime Jairo Javier Jeison Jennifer Jenny Jerónimo
Jessica Jesús Jimena Joaquín Joel Johana John Jonathan Jorge José Josefina Juan Juana Judith Julia Julián Juliana Julieta
Julio Karen Karina Karla Katherine Kelly Kevin Laura Leidy Leonardo Leonor Leticia Lía Lina Liliana Lorena Lorenzo Lucas
Lucía Luciana Luis Luisa Luz Magdalena Manuel Manuela Marcela Marcelo Marco Margarita María Mariana Mariela Marina Mario
Marisol Marta Martín Mary Mateo Matías Mauricio Maximiliano Mercedes Micaela Miguel Milena Miriam Mónica Miryam Nancy
Natalia Nataly Nelson Néstor Nicolás Nicole Nidia Noelia Nohora Nora Norma Octavio Olga Oliva Omar Óscar Pablo Paola Patricia
Paula Paulina Pedro Pilar Rafael Ramiro Ramón Raquel Raúl Rebeca René Ricardo Roberto Rocío Rodrigo Rolando Rosa Rosalba
Rosario Rubén Ruth Salomé Salvador Samuel Sandra Santiago Sara Saúl Sebastián Sergio Silvia Simón Sofía Sonia Stefany Stella
Susana Tatiana Teresa Tomás Valentina Valentín Valeria Vanessa Verónica Vicente Víctor Victoria Violeta Virginia Viviana
Walter Wendy William Wilmer Wilson Ximena Yamile Yaneth Yesenia Yolanda Yuli Zoraida
Juan+Carlos Juan+Pablo Juan+David Juan+José Juan+Camilo Juan+Diego Juan+Manuel Juan+Sebastián José+Luis José+Antonio
José+Manuel Luis+Fernando Luis+Alberto Luis+Carlos Luis+Miguel Miguel+Ángel Carlos+Andrés Diego+Alejandro Ana+María
Ana+Lucía María+José María+Fernanda María+Elena María+Isabel María+Camila María+Paula Luz+Marina Luz+Dary Luz+Mery
Lucho Pacho Nando Memo Beto Pepe Paco Toño Kike Santi Sebas Mateíto Juancho Juanes Juanita Juanito Lucho Caro Cata Dani
Vale Isa Sofi Mafe Majo Cami Nati Pili Lucy Rosita Carmencita Anita Yayo Nico Alex Andy Tony Max Leo Mia Luna Liam Noah Gael Thiago
""".split()
# Parentescos: se usan cuando la persona no puso su nombre ("Abuela").
PARIENTES = {
    'Abuela': 'la abuela', 'Abuelo': 'el abuelo', 'Abuelita': 'la abuelita', 'Abuelito': 'el abuelito', 'Mamá': 'mamá',
    'Papá': 'papá', 'Mami': 'mami', 'Papi': 'papi', 'Tía': 'la tía', 'Tío': 'el tío', 'Nona': 'la nona', 'Nono': 'el nono',
    'Prima': 'la prima', 'Primo': 'el primo', 'Suegra': 'la suegra', 'Suegro': 'el suegro', 'Madrina': 'la madrina',
    'Padrino': 'el padrino', 'Nena': 'la nena', 'Nene': 'el nene', 'Princesa': 'la princesa', 'Mono': 'el mono',
    'Mona': 'la mona', 'Flaca': 'la flaca', 'Flaco': 'el flaco',
}


def en_palabras(n):
    if n < 30:
        return UNIDADES[n]
    return DECENAS[n // 10] + (f' y {UNIDADES[n % 10]}' if n % 10 else '')


def como_suena(nombre):
    """Fredy, Freddy y Fredi son la misma grabación. Igual que comoSuena() en public/app.js."""
    t = ''.join(c for c in unicodedata.normalize('NFD', nombre.lower()) if 'a' <= c <= 'z')
    for de, a in [('chr', 'kr'), ('ph', 'f'), ('ch', '1'), ('qu', 'k'), ('h', ''), ('ce', 'se'), ('ci', 'si'),
                  ('cy', 'si'), ('c', 'k'), ('z', 's'), ('v', 'b'), ('y', 'i')]:
        t = t.replace(de, a)
    return re.sub(r'(.)\1+', r'\1', t)


def nombres():
    """clave -> lo que se dice"""
    todo = {como_suena(n): n.replace('+', ' ') for n in NOMBRES}
    return {**todo, **{como_suena(k): v for k, v in PARIENTES.items()}}


def libreto(voz):
    """archivo -> (texto, velocidad %, tono Hz)"""
    todo = {'intro': ('¡Ojo al cartón, que esto se prendió!', 8, 12)}
    for n in range(1, 76):
        canto, rapidez, tono = (CANTOS_CLAROS if voz in CLARAS else CANTOS)[n % 3]
        todo[f'ball-{n}'] = (canto.format(l=LETRAS[(n - 1) // 15], n=en_palabras(n)), rapidez, tono)
    for n, t in DICHOS.items():
        todo[f'dicho-{n}'] = (t, 12, 14)
    for i, t in enumerate(ANIMO, 1):
        todo[f'animo-{i}'] = (t, 12, 14)
    for i, t in enumerate(CASI, 1):
        todo[f'casi-{i}'] = (t, 14, 18)
    for k, t in GANA.items():
        todo[f'gana-{k}'] = (t, 8, 18)
    return todo


def onda(mp3):
    crudo = subprocess.run(['ffmpeg', '-v', 'error', '-i', 'pipe:0', '-ac', '1', '-ar', str(HZ), '-f', 'f32le', '-'],
                           input=mp3, capture_output=True, check=True).stdout
    return np.frombuffer(crudo, np.float32).copy()


def acabar(x, destino, calidad='48k'):
    """Quita silencios, iguala el volumen y guarda."""
    suena = np.flatnonzero(np.abs(x) > np.abs(x).max() * 0.012)
    x = x[max(0, suena[0] - int(HZ * .03)):suena[-1] + int(HZ * .08)]
    fuerte = x[np.abs(x) > np.abs(x).max() * 0.1]
    x *= min(0.2 / np.sqrt((fuerte ** 2).mean()), 0.89 / np.abs(x).max())
    borde = int(HZ * .012)
    x[:borde] *= np.linspace(0, 1, borde)
    x[-borde:] *= np.linspace(1, 0, borde)
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'f32le', '-ar', str(HZ), '-ac', '1', '-i', 'pipe:0',
                    '-map_metadata', '-1', '-b:a', calidad, destino], input=x.tobytes(), check=True)


async def grabar(voz, clave, guion, turno):
    destino = os.path.join(SALIDA, voz, f'{clave}.mp3')
    if os.path.exists(destino):
        return True
    texto, rapidez, tono = guion
    async with turno:
        for intento in range(5):
            try:
                partes = edge_tts.Communicate(texto, VOCES[voz], rate=f'{rapidez:+d}%', pitch=f'{tono:+d}Hz').stream()
                mp3 = b''.join([p['data'] async for p in partes if p['type'] == 'audio'])
                await asyncio.to_thread(lambda: acabar(onda(mp3), destino))
                return True
            except Exception as e:  # el servicio corta la conexión de vez en cuando
                error = e
                await asyncio.sleep(1.5 * (intento + 1))
    print(f'NO se grabó {voz}/{clave}: {error}')
    return False


async def grabar_nombres(voz, claves, turno):
    """Muchos "¡Ganó X!" en una sola toma, que luego se corta por frases."""
    async with turno:
        for intento in range(5):
            try:
                mp3, cortes = b'', []
                texto = ' '.join(f'¡Ganó {nombres()[k]}!' for k in claves)
                async for p in edge_tts.Communicate(texto, VOCES[voz], rate='+4%', pitch='+16Hz').stream():
                    if p['type'] == 'audio':
                        mp3 += p['data']
                    else:
                        cortes.append((p['offset'] / 1e7, p['duration'] / 1e7))
                if len(cortes) != len(claves):
                    raise ValueError(f'{len(cortes)} frases y eran {len(claves)}')
                x = onda(mp3)
                for i, k in enumerate(claves):
                    ini = cortes[i][0] - .08
                    fin = min(cortes[i][0] + cortes[i][1] + .25, cortes[i + 1][0] - .08 if i + 1 < len(cortes) else 1e9)
                    acabar(x[max(0, int(ini * HZ)):int(min(fin * HZ, len(x)))], os.path.join(SALIDA, voz, f'gano-{k}.mp3'), '32k')
                return True
            except Exception as e:
                error = e
                await asyncio.sleep(1.5 * (intento + 1))
    print(f'NO se grabaron {len(claves)} nombres de {voz}: {error}')
    return False


async def main(voces):
    turno = asyncio.Semaphore(5)
    for voz in voces:
        os.makedirs(os.path.join(SALIDA, voz), exist_ok=True)
    with open(os.path.join(SALIDA, 'nombres.json'), 'w', encoding='utf8') as f:
        parientes = {como_suena(k) for k in PARIENTES}
        json.dump({'nombres': sorted(set(nombres()) - parientes), 'parientes': sorted(parientes)}, f, separators=(',', ':'))
    tandas = []
    for v in voces:
        faltan = [k for k in nombres() if not os.path.exists(os.path.join(SALIDA, v, f'gano-{k}.mp3'))]
        tandas += [(v, faltan[i:i + 20]) for i in range(0, len(faltan), 20)]
    listas = await asyncio.gather(*(grabar(v, k, g, turno) for v in voces for k, g in libreto(v).items()),
                                  *(grabar_nombres(v, t, turno) for v, t in tandas))
    print(f'{sum(listas)} de {len(listas)} tomas listas')
    return 0 if all(listas) else 1


if __name__ == '__main__':
    sys.exit(asyncio.run(main(sys.argv[1:] or list(VOCES))))
