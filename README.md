# Aprendeme

Academia web personal para aprender tecnologías de 0 a Mid y preparar entrevistas: preguntas cortas, consolas simuladas, la teoría justa y una mascota con mala uva (Echo).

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
│       ├── interview-junior.json  interview-mid.json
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

9 módulos · 40 lecciones · 8 troubleshooting · 46 labs · 250 pasos · 2 entrevistas (Junior y Mid) · 13 logros · 14 diagramas.

## Cómo empezar con Claude Code

1. Abre esta carpeta con Claude Code.
2. Pídele: *«Lee CLAUDE.md y las specs, y empieza la fase 1 del plan de implementación»*.
3. Para añadir otra tecnología más adelante: *«Usa la skill crear-unidad para crear la unidad de Git»*.

Validar el contenido en cualquier momento:

```bash
python3 tools/validate_content.py
```

Demos visuales: [Aprendeme · Demos](https://claude.ai/artifact/PbWm1NFpB1bUeBZnpZr1Ai)
