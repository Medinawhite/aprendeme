---
name: crear-diagramas
description: Crea los diagramas SVG de las tarjetas de teoría de Aprendeme con el estilo de la app (tema oscuro, paleta y tipografías propias) usando tools/diagrams/svgkit.py. Úsala cuando una lección lleve campo diagram, al crear una unidad nueva o al corregir un diagrama.
---

# Crear diagramas de Aprendeme

Los diagramas explican **estructura** (arquitectura, capas, flujos, estados, redes) mejor que el texto. Se muestran en tarjetas de teoría sobre el panel `#181B23`, con un ancho máximo de 720 px.

## Herramienta

`tools/diagrams/svgkit.py` (clase `D`):

```python
import os, sys
sys.path.insert(0, os.path.dirname(__file__))
from svgkit import *
OUT = os.path.join(os.path.dirname(__file__), "..", "..", "content", "units", "<id>", "diagrams")

d = D(720, 300, "Título accesible del diagrama")       # ancho fijo 720; alto 260–380
d.box(20, 60, 140, 60, "dockerd", "daemon · API", kind="docker", mono=True)
d.arrow(160, 90, 238, 90, label="API")               # la etiqueta va encima, centrada
d.text(360, 280, "Nota al pie", 13)
d.save_to(OUT, "architecture.svg")
```

- `kind` de caja: `panel` (neutra), `docker` (usa el color de la unidad: cambia el valor en tu script si la unidad no es Docker), `brand` (verde alien, lo que el usuario controla o el resultado), `dim` (infraestructura de fondo), `ok`, `err`, `warn` (estados).
- Ejemplo completo con 14 diagramas: `tools/diagrams/docker_diagrams.py`. Cada unidad tiene su script `tools/diagrams/<id>_diagrams.py`.

## Estilo

- **Fondo transparente**, texto `#E6E8EE`, secundario `#A3ABBA`. Nada de degradados, sombras ni iconos de marcas o logotipos de terceros.
- **Monoespaciada** para comandos, rutas, puertos e identificadores; **sans** para conceptos.
- Pocas cajas (≤ 10), etiquetas cortas (≤ 4 palabras en la caja, el detalle en `sub`). Si hace falta más texto, va en el `body` de la teoría, no en el dibujo.
- Flujos de izquierda a derecha o de arriba abajo. Flechas rectas; etiqueta de flecha solo si el hueco es más ancho que el texto (≈ 7 px por carácter a 12 px). Si no cabe, pon la etiqueta como `d.text` en una zona libre.
- Una frase final en la parte de abajo con la idea clave (color de acento) cuando ayude.
- `title` accesible y descriptivo (se usa como `aria-label`).

## Proceso

1. Escribe o amplía `tools/diagrams/<id>_diagrams.py` y ejecútalo desde la raíz.
2. **Revisa el resultado visualmente**: renderiza a PNG (por ejemplo con `cairosvg`, sobre fondo `#181B23`) y mira que ningún texto se salga de su caja ni se cruce con una flecha o con otra caja. Corrige coordenadas y repite.
3. Referencia el fichero en el paso `theory` (`"diagram": "nombre.svg"`) y en la tabla de diagramas de la spec de la unidad.
4. `python3 tools/validate_content.py --unit <id>` avisa de diagramas que faltan o que no se usan.
