# Aprendeme

Academia web personal para aprender tecnologías de 0 a Mid: preguntas cortas, consolas simuladas, la teoría justa y una mascota con mala uva (Echo).

## Qué hay en esta carpeta

```
aprendeme/
├── CLAUDE.md                        instrucciones para Claude Code
├── README.md
├── specs/
│   ├── academia-spec.md             arquitectura de toda la academia
│   └── unidades/
│       └── docker-spec.md           unidad Docker + especificación del simulador
├── content/                         contenido listo para cargar (JSON)
│   ├── academy.json                 frases de Echo y logros globales
│   ├── units.json                   registro de unidades
│   └── units/docker/
│       ├── track.json               módulos, niveles, sandbox
│       ├── m1-fundamentos.json … m9-cicd.json
│       ├── achievements.json
│       ├── diagrams/                14 diagramas SVG
│       └── sim/                     catálogo de imágenes y checks del simulador
├── design/                          Echo (6 estados en SVG) y referencias visuales
├── tools/
│   ├── validate_content.py          validador de contenido
│   └── diagrams/                    svgkit + generador de diagramas de Docker
└── .claude/skills/                  skills de Claude Code
    ├── crear-unidad/
    ├── escribir-contenido/
    ├── crear-simulador/
    └── crear-diagramas/
```

## Unidad Docker

9 módulos · 40 lecciones · 8 troubleshooting · 46 labs · 277 pasos · 11 logros · 14 diagramas.

## Unidad Kubernetes y OpenShift (borrador)

12 módulos · 52 lecciones · 11 troubleshooting · 61 labs · 457 pasos · 14 logros · 21 diagramas. Solo se ve con `?dev` hasta que se publique (`status` en `content/units.json`).

Las entrevistas Junior y Mid están suspendidas; lo que había se guarda en `archivo/entrevistas/`, que la app no carga.

## Cómo empezar con Claude Code

1. Abre esta carpeta con Claude Code.
2. Pídele: *«Lee CLAUDE.md y las specs, y empieza la fase 1 del plan de implementación»*.
3. Para añadir otra tecnología más adelante: *«Usa la skill crear-unidad para crear la unidad de Git»*.

## Desarrollo

Requisitos: Node 20+ y Python 3 (para el validador).

| Comando | Qué hace |
|---|---|
| `npm install` | Instala dependencias. |
| `npm run dev` | App en `http://localhost:5173` (valida el contenido al arrancar y muestra los errores en pantalla). |
| `npm run build` | Comprueba tipos y genera `dist/` (estático, rutas relativas). `npm run preview` lo sirve. |
| `npm run lint` | ESLint (incluye la regla de que `src/core` no importa de `src/units` ni `src/app`). |
| `npm test` | Vitest: contenido, lecciones, progreso, arquitectura y el golden test del simulador (cada `solution` completa su lab). |
| `npm run validate:content` | `tools/validate_content.py` con el Python que haya (`py`, `python` o `python3`). |

`?dev` antes del `#` (`http://localhost:5173/?dev#/`) muestra también las unidades en borrador.

```
src/
  main.tsx            arranque: carga content/, lo valida (solo en dev) y monta la app
  app/                rutas, layout y pantallas (Inicio, Mapa de unidad, Lección, Sandbox, Logros, Ajustes…)
  core/               núcleo, no conoce ninguna unidad concreta
    content/          tipos (§5.2), esquemas Zod, carga, catálogo y pantalla de errores
    lesson/           motor de lecciones (cola, reencolado, puntuación) y reproductor
    lab/              sesión de lab, motor de checks, terminal, editor (CodeMirror), vista del lab y sandbox
    steps/            un componente por tipo de paso
    progress/         guardado SaveV1 en localStorage, cálculos de progreso y exportar/importar
    achievements/     motor de logros, insignias y avisos de desbloqueo
    mascot/           <Echo state size /> a partir de design/echo/*.svg
    ui/               tokens, fuentes, Markdown, bloques de código y componentes base
    sim/              contrato de simulador y utilidades: tokenizer de shell, PRNG, FS virtual, tablas
    units/            registro de unidades
  units/
    registry.ts       unidades con código propio
    docker/           simulador de Docker (docker-spec §4) y sus golden tests
    kubernetes/       clúster en miniatura con kubectl (kubernetes-spec §4) y sus golden tests; unidad en borrador
```

Validar el contenido en cualquier momento:

```bash
python3 tools/validate_content.py
```

Demos visuales: [Aprendeme · Demos](https://claude.ai/artifact/PbWm1NFpB1bUeBZnpZr1Ai)
