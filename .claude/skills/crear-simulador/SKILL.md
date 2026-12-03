---
name: crear-simulador
description: Diseña, especifica e implementa el simulador de consola de una unidad de Aprendeme (por ejemplo, docker, git, kubectl, helm o terraform) como plugin UnitSimulator, con sus checks, eventos y golden tests. Úsala al crear la sección de simulador de una spec de unidad, al implementar src/units/<id>/ o al arreglar un lab que no se puede completar.
---

# Crear el simulador de una unidad

El simulador hace que los labs funcionen en el navegador sin ejecutar nada real. Contrato: `specs/academia-spec.md` §4.2–4.4. Ejemplo completo de especificación: `specs/unidades/docker-spec.md` §4.

## 1. Diseña a partir de los labs, no al revés

1. Recorre **todos** los pasos `lab` de la unidad (lecciones y entrevistas) y apunta: comandos y flags usados en `solution` e `hints`, ficheros, `setup`, checks y eventos de los `goals`, y los mensajes de error que el contenido cita literalmente.
2. Esa lista es el **mínimo** que debe soportar el simulador. Añade lo que un usuario probaría de forma natural alrededor (`--help`, listar, inspeccionar, borrar) para que no parezca un decorado.
3. Lo que no se enseña puede simplificarse, pero **nunca debe dar una salida falsa** sobre un concepto que sí se enseña.

## 2. Especifica (en `specs/unidades/<id>-spec.md`)

Incluye, como en Docker:
- **Estado** (interfaz TypeScript).
- **`setup`** de los labs: claves y convenciones (por ejemplo `A=B` para alias o `@arm64` para plataformas).
- **Catálogos de datos** en `content/units/<id>/sim/*.json` (imágenes, charts, providers, repos…). El simulador es *data-driven*: nada de datos de contenido codificados en TS.
- **Comandos soportados**: tabla con flags y comportamiento; **mensajes de error literales** de la herramienta real para los casos enseñados.
- **Eventos** (`<tipo>:<detalle>`) y **checks propios** (forma y semántica), que también van en `sim/checks.json`.
- Tests obligatorios.

## 3. Implementa (`src/units/<id>/`)

```
src/units/<id>/
  index.ts          export const <id>Simulator: UnitSimulator<State>
  state.ts          tipos y createState(setup, files)
  commands/         un fichero por comando o grupo (run.ts, build.ts, compose.ts…)
  checks.ts         checks propios
  format.ts         tablas y salidas
  data.ts           carga de content/units/<id>/sim/*.json
  __tests__/        unitarios + golden.test.ts
```

Reglas:
- **Determinismo:** PRNG con semilla por lab para IDs y hashes; reloj lógico que avanza por comando. Mismos comandos ⇒ misma salida.
- **Reutiliza `src/core/sim`:** tokenizer de shell (comillas, `&&`, `|`, `$VAR`, `$(…)`), sistema de ficheros virtual, parser YAML (librería `yaml`), formateo de tablas, comandos comunes de shell.
- **Fidelidad:** formatos de tabla y mensajes de error copiados de la herramienta real (versión actual, indicada en la spec). Mira la documentación oficial si dudas.
- **Sin efectos externos:** nada de red, `eval` ni timers reales. Las «esperas» se simulan con el reloj lógico.
- **Errores amables del simulador:** si el usuario usa algo real pero no soportado, responde `(simulación) <comando> no está disponible en este lab` en lugar de fingir que no existe.
- Emite eventos para todo lo que un objetivo pueda querer observar (resultados, no solo comandos).
- Registra el plugin en `src/units/registry.ts`.

## 4. Golden tests (obligatorios)

`__tests__/golden.test.ts` recorre el contenido de la unidad y, por cada lab:
1. `createState(setup, files)` y comprueba que en los `troubleshoot` **ningún** objetivo se cumple de inicio.
2. Aplica `solutionFiles` con `setFile`.
3. Ejecuta `solution` línea a línea, evaluando los objetivos tras cada una (con latch).
4. Al final, **todos** los objetivos cumplidos; si no, el test falla diciendo qué objetivo y en qué lab.

Añade unitarios de los parsers y de la lógica con más reglas (en Docker: flags de `run`, caché de build, DNS por red, permisos, Compose), y un test de no regresión de los mensajes literales que cita el contenido.

## 5. Cuando un lab no se puede completar

1. Reprodúcelo con el golden test de ese lab.
2. Si el simulador no hace lo que haría la herramienta real → arregla el simulador.
3. Si el contenido pide algo incorrecto o ambiguo → corrige el JSON (y la spec si hace falta) y vuelve a validar.
4. Nunca adaptes el simulador para que «trague» algo que la herramienta real rechazaría.
