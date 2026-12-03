---
name: escribir-contenido
description: Guía de estilo y formato para escribir lecciones, preguntas, laboratorios y entrevistas de Aprendeme en JSON. Úsala al crear o editar cualquier fichero de content/units/ (módulos, entrevistas, logros), o cuando el usuario pida nuevas preguntas o labs.
---

# Escribir contenido de Aprendeme

Formato exacto: `specs/academia-spec.md` §5. Referencia viva: `content/units/docker/`. Valida siempre con `python3 tools/validate_content.py --unit <id>`.

## Voz

- **Español de España**, tuteo, frases cortas. Términos técnicos en inglés cuando así se usan en el trabajo (*build*, *pipeline*, *tag*, *healthcheck*), en cursiva solo la primera vez si no son evidentes.
- Habla un **Senior DevOps que enseña**: directo, práctico, con criterio («en producción…», «en la entrevista…»). Nada de relleno ni de «¡Genial pregunta!».
- La personalidad sarcástica es de **Echo** (frases en `academy.json`), no del contenido. Las explicaciones son claras y amables; nunca ridiculizan el error.
- Texto propio siempre. No copies documentación ni cursos.

## Lección

- **Un concepto por lección**, 5–10 minutos, 5–8 pasos.
- `context`: una frase de por qué importa (trabajo real o entrevista).
- Estructura típica: [teoría 0–1] → 3–5 preguntas variadas → 1 lab.
- **Sin preguntas abiertas de entrevista** (`interview`) en las lecciones: solo van en `interview-junior.json` e `interview-mid.json`. El validador lo rechaza.
- **Teoría solo si hace falta** (cómo funciona por dentro, modelo mental, tabla de referencia). Máximo ~120 palabras por tarjeta, listas cortas, un bloque de código si ayuda. Diagrama si la estructura se entiende mejor viéndola.
- Varía los tipos: no más de 2 `mcq` seguidos.
- Etiqueta el `level` de la lección y, si un paso es más difícil que la lección, ponle `level` propio.

## Preguntas

| Tipo | Úsalo para | Reglas |
|---|---|---|
| `mcq` | conceptos, elegir la opción correcta | 4 opciones, **todas plausibles** (errores reales de gente que empieza), una sola correcta, longitud parecida. Pon la correcta en cualquier índice. |
| `truefalse` | desmontar mitos | Enunciados que mucha gente creería. Mezcla verdaderos y falsos. |
| `fill` | memorizar comandos y flags | Un solo hueco `___`; `answers` con todas las formas válidas (`-d`, `--detach`). |
| `order` | flujos y secuencias | 3–6 elementos, en orden correcto en el JSON. |
| `spot-bug` | leer código/config con ojo crítico | Fragmento realista de 4–8 líneas con **un** error; `answerLine` 1-based. |
| `predict` | entender salidas y errores | Salidas/errores **literales** de la herramienta real. |
| `interview` | preguntas abiertas, **solo en las entrevistas** (nunca en lecciones) | `modelAnswer` de 60–120 palabras como lo diría un buen candidato; 4–6 `keyPoints` verificables. |

**`explain` es donde se enseña:** 1–2 frases que dicen **por qué** es así y añaden un dato útil (el error exacto, el flag relacionado, la trampa típica). Se muestra se acierte o se falle, así que no empieces con «¡Correcto!».

## Laboratorios

- Un lab por lección práctica; los troubleshooting son lecciones de un solo lab (`kind: "troubleshooting"`).
- `brief`: el encargo en 1–3 frases, con nombres concretos (contenedor `web`, imagen `api:1.0`, puerto 8080). El usuario debe saber qué nombres usar porque los checks los comprueban.
- `goals`: 2–4 objetivos observables, en orden lógico. Recuerda que **se enganchan** (latch): puedes pedir «páralo» y luego «bórralo».
  - Prefiere comprobar **estado** (`container`, `image`, `file`…) antes que comandos concretos (`ran`): hay muchas formas válidas de llegar.
  - Usa `ran` solo cuando el objetivo es precisamente usar un comando (`docker logs`, `--password-stdin`), con regex tolerantes (`^docker (container )?logs .*web`).
  - Usa `event` para resultados observables (un `curl` que responde, un `ping` que llega).
- `hints`: 2–3 pistas **progresivas** (de orientación a casi la solución).
- `solution`: comandos exactos que lo resuelven; `solutionFiles` con el contenido final de los editables. **Deben funcionar en el simulador**: el golden test lo comprueba.
- Troubleshooting: el `setup` reproduce el problema real; ningún objetivo puede estar cumplido al empezar; el primer objetivo suele ser diagnosticar (leer logs, inspeccionar).
- Todo lo que un lab use (comandos, flags, imágenes, ficheros, mensajes) debe estar en la sección del simulador de la spec de la unidad. Si añades algo nuevo, actualiza la spec.

## Entrevistas

- Dos por unidad: `interview-junior.json` y `interview-mid.json`, `passMark: 70`.
- 10–12 pasos: ~45 % abiertas, ~35 % rápidas, 2 labs de troubleshooting distintos de los de las lecciones.
- `relatedLessons` en **cada** paso (lecciones existentes): alimenta el informe de temas flojos.
- `intro` con la voz de Echo de entrevistador, una o dos frases.

## IDs

`<unidad>.m<n>`, `<unidad>.m<n>.l<n>`, `<unidad>.m<n>.t<n>`, pasos `<lección>.s<n>` (correlativos), entrevistas `<unidad>.interview.<junior|mid>`. **Nunca cambies un ID publicado**: el progreso del usuario depende de ellos. Para quitar una lección, márcala y pregunta.

## Checklist antes de dar un módulo por terminado

- [ ] Cada lección enseña un concepto y tiene `context`.
- [ ] Ninguna opción de `mcq` es absurda; las correctas no siguen un patrón.
- [ ] Todas las `explain` explican el porqué.
- [ ] Los comandos, flags y mensajes son reales y actuales.
- [ ] Cada lab tiene nombres concretos en el `brief`, objetivos de estado, pistas progresivas y una `solution` que funciona.
- [ ] El validador pasa sin errores.
