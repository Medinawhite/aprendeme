# Entrevistas (suspendidas)

Las entrevistas Junior y Mid están suspendidas hasta nuevo aviso. Nada de esta carpeta se carga en la app ni lo lee el validador.

El código sigue preparado: la interfaz muestra las entrevistas solo si alguna unidad las declara en su `track.json`. Para reactivarlas:

1. Devuelve `interview-junior.json` e `interview-mid.json` a `content/units/<unidad>/`.
2. Añade a su `track.json`: `"interviews": { "junior": "interview-junior.json", "mid": "interview-mid.json" }`.
3. Devuelve los logros de `docker/achievements.json` y `academy-achievements.json` a los suyos.
4. Recupera del historial de Git las secciones de entrevistas de las skills `crear-unidad` y `escribir-contenido`.

`kubernetes/` es un borrador con tres preguntas.
