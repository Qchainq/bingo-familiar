"""Graba las voces del bingo (public/audio/<voz>/*.mp3).

    uv run --with edge-tts --with numpy scripts/voces.py            # todo lo que falte
    uv run --with edge-tts --with numpy scripts/voces.py jorge      # solo esas voces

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
    'jorge': 'es-MX-JorgeNeural',
    'gonzalo': 'es-CO-GonzaloNeural',
    'tomas': 'es-AR-TomasNeural',
    'salome': 'es-CO-SalomeNeural',
    'dalia': 'es-MX-DaliaNeural',
    'elena': 'es-AR-ElenaNeural',
    'alvaro': 'es-ES-AlvaroNeural',
    'elvira': 'es-ES-ElviraNeural',
}

UNIDADES = ['', 'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez', 'once', 'doce',
            'trece', 'catorce', 'quince', 'dieciséis', 'diecisiete', 'dieciocho', 'diecinueve', 'veinte', 'veintiuno',
            'veintidós', 'veintitrés', 'veinticuatro', 'veinticinco', 'veintiséis', 'veintisiete', 'veintiocho',
            'veintinueve']
DECENAS = {3: 'treinta', 4: 'cuarenta', 5: 'cincuenta', 6: 'sesenta', 7: 'setenta'}
# Cada balota dice solo su letra y su número: "Ene, treinta."
# La B va suelta: escrita "Be", el servicio la lee en inglés y dice "bi".
LETRAS = ['B', 'I', 'Ene', 'Ge', 'O']
# Balotas que se confundían (33 con 23, 35 con 25) y así se oyen más claras: texto y ritmo.
ESPECIALES = {'jorge': {'ball-33': ('Ene, 33.', '+0%'), 'ball-35': ('Ene, treinta y cinco.', '-10%')}}

INICIO = '¡Ojo al cartón, que esto se prendió!'
# Lo único que se dice entre balotas: que alguien está a un número de ganar.
# Cortas, para que quepan incluso en ritmo rápido.
CASI = ['¡Cuidado, alguien está que gana!', '¡Ojo, que alguien va a ganar!']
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
    """Tandas de (archivo, texto) que se graban de una sola toma y luego se cortan."""
    balotas = [(f'ball-{n}', f'{LETRAS[(n - 1) // 15]}, {en_palabras(n)}.') for n in range(1, 76)]
    ganadores = [(f'gano-{k}', f'¡Ganó {v}!') for k, v in nombres().items()]
    sueltas = [('intro', INICIO)] + [(f'casi-{i}', t) for i, t in enumerate(CASI, 1)]
    sueltas += [(f'gana-{k}', t) for k, t in GANA.items()]
    especiales = ESPECIALES.get(voz, {})
    sueltas += [(k, texto) for k, (texto, _) in especiales.items()]
    balotas = [[x for x in balotas[i:i + 15] if x[0] not in especiales] for i in range(0, 75, 15)]
    return balotas + [ganadores[i:i + 20] for i in range(0, len(ganadores), 20)] + [[x] for x in sueltas]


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


async def grabar(voz, tanda, turno):
    def archivo(clave):
        return os.path.join(SALIDA, voz, f'{clave}.mp3')
    tanda = [(k, t) for k, t in tanda if not os.path.exists(archivo(k))]
    if not tanda:
        return True
    ritmo = ESPECIALES.get(voz, {}).get(tanda[0][0], ('', '+0%'))[1]
    async with turno:
        for intento in range(5):
            try:
                mp3, cortes = b'', []
                async for p in edge_tts.Communicate(' '.join(t for _, t in tanda), VOCES[voz], rate=ritmo).stream():
                    if p['type'] == 'audio':
                        mp3 += p['data']
                    else:
                        cortes.append((p['offset'] / 1e7, p['duration'] / 1e7))
                x = onda(mp3)
                if len(tanda) == 1:
                    cortes = [(0, len(x) / HZ)]  # una frase suelta va entera, aunque tenga varias oraciones
                if len(cortes) != len(tanda):
                    raise ValueError(f'{len(cortes)} frases y eran {len(tanda)}')
                for i, (k, _) in enumerate(tanda):
                    ini, dura = cortes[i]
                    fin = min(ini + dura + .25, cortes[i + 1][0] - .08 if i + 1 < len(cortes) else 1e9)
                    trozo = x[max(0, int((ini - .08) * HZ)):int(min(fin * HZ, len(x)))]
                    acabar(trozo, archivo(k), '32k' if k.startswith('gano') else '48k')
                return True
            except Exception as e:  # el servicio corta la conexión de vez en cuando
                error = e
                await asyncio.sleep(1.5 * (intento + 1))
    print(f'NO se grabó {voz} {tanda[0][0]}…{tanda[-1][0]}: {error}')
    return False


async def main(voces):
    turno = asyncio.Semaphore(5)
    for voz in voces:
        os.makedirs(os.path.join(SALIDA, voz), exist_ok=True)
    with open(os.path.join(SALIDA, 'nombres.json'), 'w', encoding='utf8') as f:
        parientes = {como_suena(k) for k in PARIENTES}
        json.dump({'nombres': sorted(set(nombres()) - parientes), 'parientes': sorted(parientes)}, f, separators=(',', ':'))
    listas = await asyncio.gather(*(grabar(v, t, turno) for v in voces for t in libreto(v)))
    print(f'{sum(listas)} de {len(listas)} tomas listas')
    return 0 if all(listas) else 1


if __name__ == '__main__':
    sys.exit(asyncio.run(main(sys.argv[1:] or list(VOCES))))
