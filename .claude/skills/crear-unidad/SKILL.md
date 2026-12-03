---
name: crear-unidad
description: Crea una unidad nueva de la academia Aprendeme (una tecnología como Git, Kubernetes, Terraform o Python) de principio a fin. Temario de 0 a Mid, especificación, contenido JSON, entrevistas, logros, diagramas y simulador. Úsala cuando el usuario pida añadir, crear o preparar una tecnología o unidad nueva.
---

# Crear una unidad de Aprendeme

Una **unidad** es una tecnología independiente dentro de la academia. Esta skill la lleva desde «quiero aprender X» hasta una unidad publicada y validada. Sigue los pasos en orden y **no te saltes las pausas de validación con el usuario**.

## Antes de empezar

1. Lee `specs/academia-spec.md` entero (arquitectura, formato de contenido, motor de checks, design system).
2. Lee `specs/unidades/docker-spec.md` y hojea `content/units/docker/` como **unidad de referencia**: el nivel de detalle, el tono y la estructura de una unidad nueva deben ser equivalentes.
3. Elige el `id` de la unidad: minúsculas, sin espacios (`git`, `kubernetes`, `terraform`, `github-actions`).

## Paso 1 · Alcance por nivel (pausa)

Define qué sabe hacer alguien al terminar cada nivel en **esta** tecnología, orientado a entrevistas reales:

- `J` (Junior): uso diario con soltura y conceptos que siempre preguntan.
- `J/M` (Junior/Mid): por qué fallan las cosas, buenas prácticas, depuración.
- `M` (Mid): producción, seguridad, rendimiento, integración con CI/CD y plataformas.

Busca en la web qué se pregunta hoy en entrevistas de esa tecnología si tienes acceso; si no, usa tu conocimiento y dilo. Presenta el alcance al usuario en una tabla y **espera su visto bueno**.

## Paso 2 · Índice del temario (pausa)

- Módulos ordenados de `J` a `M`, cada uno con 3–6 lecciones de **un solo concepto** (5–10 min).
- **Un troubleshooting por módulo** (salvo el primero, si es introductorio): un problema realista con un estado inicial roto.
- Marca con 🖼 las lecciones que necesitan un diagrama (lo que no se entiende sin ver la estructura: arquitectura, flujos, estados, capas).
- La extensión depende de la tecnología: no copies el tamaño de Docker (9 módulos / 40 lecciones) si la tecnología no lo pide.
- Decide si la unidad necesita **simulador** (casi siempre sí si tiene CLI: `git`, `kubectl`, `terraform`, `helm`…). Si es teórica, sin labs.

Presenta el índice con niveles y **espera validación**. Ajusta lo que pida el usuario.

## Paso 3 · Especificación de la unidad

Crea `specs/unidades/<id>-spec.md` con la misma estructura que `docker-spec.md`:
1. Alcance y objetivos por nivel. 2. Temario con IDs. 3. Ficheros de la unidad.
4. **Simulador** (si lo hay): estado, `setup`, catálogos de datos, comandos soportados con sus flags y mensajes de error literales, eventos y checks propios. Usa la skill `crear-simulador` para esta sección.
5. Diagramas (tabla fichero → lección → qué muestra). 6. Logros. 7. Entrevistas.

**Regla de oro:** el simulador debe soportar exactamente lo que piden los labs. Escribe la sección del simulador **después** de diseñar los labs, o revísala al terminar el contenido.

## Paso 4 · Contenido, módulo a módulo

Usa la skill `escribir-contenido`. Para cada módulo:
1. Escribe `content/units/<id>/m<n>-<slug>.json`.
2. Ejecuta `python3 tools/validate_content.py --unit <id>` y corrige.
3. Enseña al usuario un resumen corto (lecciones, nº de pasos, labs) y sigue. Si el usuario lo pidió, pausa por módulo.

Después:
- `track.json` (niveles, `mapHeader` con un guiño a la tecnología, módulos, entrevistas, `sandbox`).
- `interview-junior.json` (≈10–12 pasos) e `interview-mid.json` (≈12): mezcla de preguntas abiertas (~45 %), rápidas (~35 %) y 2 labs de troubleshooting; `relatedLessons` en cada paso; `passMark: 70`. Las preguntas abiertas (`interview`) solo van aquí, nunca en las lecciones.
- `achievements.json`: primer hito, uno por módulo relevante, troubleshooting (3 y todos), entrevistas Junior y Mid, unidad completa. Solo tipos de regla de academia-spec §9.2.
- `sim/checks.json` con los nombres de los checks propios (para el validador), y los catálogos de datos que necesite el simulador en `sim/`.

## Paso 5 · Diagramas

Usa la skill `crear-diagramas`. Un script `tools/diagrams/<id>_diagrams.py` que genere todos los SVG de la unidad en `content/units/<id>/diagrams/`.

## Paso 6 · Simulador

Usa la skill `crear-simulador` para implementar `src/units/<id>/` y registrarlo en `src/units/registry.ts`. **Obligatorio:** el golden test (cada `solution` completa su lab y cada troubleshooting empieza con todos los objetivos sin cumplir).

## Paso 7 · Registro y cierre

1. Añade la unidad a `content/units.json` con `status: "draft"`, su color (distinto de los existentes y legible sobre `#12141A`) e icono.
2. `python3 tools/validate_content.py` sin errores; tests del simulador en verde; la app arranca y la unidad se recorre entera.
3. Cambia a `status: "available"`.
4. Resume al usuario: módulos, lecciones, labs, entrevistas, logros, y cualquier simplificación del simulador que deba conocer.

## Lo que no se hace

- No tocar `src/core/` para meter lógica de una unidad concreta. Si el núcleo necesita algo nuevo y genérico, proponlo al usuario primero.
- No inventar comandos, flags o mensajes que la herramienta real no tenga. Ante la duda, compruébalo en la documentación oficial.
- No copiar texto de documentación o cursos: todo el contenido se escribe con palabras propias.
- No usar imágenes externas: solo diagramas SVG propios.
