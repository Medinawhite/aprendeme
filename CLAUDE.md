# Aprendeme · instrucciones para Claude Code

Aprendeme es una **academia web personal** para aprender tecnologías de 0 a nivel Mid. Cada tecnología es una **unidad** independiente. Hoy hay una publicada, **Docker**, y otra en borrador, **Kubernetes y OpenShift**.

## Fuentes de verdad (léelas antes de programar)

1. `specs/academia-spec.md`: arquitectura de toda la academia (núcleo, contrato de unidades, formato de contenido, lecciones, labs, progreso, logros, Echo, design system y plan de implementación).
2. `specs/unidades/docker-spec.md`: la unidad Docker y su **simulador**.
3. `content/`: el contenido ya escrito (JSON). La app lo carga; **no lo dupliques en el código**.
4. `design/`: Echo (mascota) en SVG y enlace a las demos visuales.

## Reglas del proyecto

- `src/core/` nunca importa nada de `src/units/<unidad>/`. Las unidades se enchufan por `src/units/registry.ts`.
- Textos de la interfaz en **español**. Claves de JSON y código en inglés.
- No cambies IDs de contenido publicados (el progreso depende de ellos).
- Tras tocar `content/`: `python3 tools/validate_content.py`.
- El golden test del simulador (cada `solution` completa su lab) debe estar siempre en verde.
- Sigue el orden de fases de `academia-spec.md` §15 y marca los criterios de aceptación.
- **Las entrevistas están suspendidas** hasta nuevo aviso: no escribas, cargues ni enseñes ninguna. Lo que había está en `archivo/entrevistas/`.

## Skills del proyecto (`.claude/skills/`)

| Skill | Para |
|---|---|
| `crear-unidad` | Añadir una tecnología nueva de principio a fin. |
| `escribir-contenido` | Estilo y formato de lecciones, preguntas y labs. |
| `crear-simulador` | Especificar e implementar el simulador de consola de una unidad. |
| `crear-diagramas` | Diagramas SVG de teoría con el estilo de la app. |
