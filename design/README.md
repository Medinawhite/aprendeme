# Diseño de Aprendeme

- **Demos de referencia (lienzo):** [Aprendeme · Demos](https://claude.ai/artifact/PbWm1NFpB1bUeBZnpZr1Ai): inicio, mapa de unidad, lección, lab, entrevista, informe y ficha de Echo.
- **Tokens, tipografía y componentes:** `specs/academia-spec.md` §12.
- **Echo:** `echo/echo-<estado>.svg` (idle, success, fail, hint, achievement, interviewer). `echo_generator.py` es el script que los genera; sirve de referencia para portar el dibujo a un componente React (`<Echo state="success" size={96} />`): mismas formas, con las variantes de ojos, boca, brazos, antenas y pantalla según el estado.
- **Diagramas:** cada unidad tiene los suyos en `content/units/<unidad>/diagrams/`. Estilo en `.claude/skills/crear-diagramas/SKILL.md`.
