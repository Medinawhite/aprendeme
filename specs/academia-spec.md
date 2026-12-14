# Aprendeme · Especificación de la Academia

> Documento de arquitectura de **toda la academia**, sea cual sea el número y tipo de unidades que contenga.
> Lo específico de cada tecnología vive en `specs/unidades/<unidad>-spec.md` (la primera es `docker-spec.md`).
> Este documento manda sobre cualquier otro en caso de conflicto, salvo en lo que una unidad declare explícitamente como propio.

---

## 0. Cómo usar este documento (para Claude Code)

1. Lee este documento entero antes de escribir código.
2. Lee después la especificación de la unidad que vayas a implementar (`specs/unidades/docker-spec.md`).
3. El contenido ya está escrito en `content/`. **No inventes contenido**: la app lo carga y lo pinta. Si falta algo para que un lab funcione, el fallo está en el simulador, no en el contenido. Si de verdad hay un error en el contenido, corrígelo en el JSON y ejecuta `python3 tools/validate_content.py`.
4. Las demos visuales de referencia están en el lienzo [Aprendeme · Demos](https://claude.ai/artifact/PbWm1NFpB1bUeBZnpZr1Ai); la sección 12 las describe para que no dependas de abrirlas.
5. El orden de implementación recomendado está en la sección 15.

---

## 1. Qué es Aprendeme

- **Una academia web personal** para aprender tecnologías desde cero hasta nivel **Mid**, con foco en **superar entrevistas técnicas** de nivel Junior y Junior/Mid.
- **Un solo usuario** (el autor). No hay registro, login, ranking ni monetización. No hay backend en el MVP.
- **Multiunidad.** La academia contiene **unidades**; cada unidad es una tecnología (Docker, Git, Kubernetes, Terraform, Python…). Las unidades son **independientes entre sí**: no hay un flujo que las encadene ni un orden obligatorio.
- **Hoy solo existe la unidad Docker.** La arquitectura debe permitir añadir una unidad nueva **sin tocar el núcleo**: solo añadiendo su contenido y, si la necesita, su plugin de simulador.

### Principios de producto

| Principio | Qué implica |
|---|---|
| Aprender es divertido | Feedback inmediato, mascota con personalidad (Echo), logros e insignias. Nada de XP, rachas ni rankings. |
| De 0 a Mid | Cada unidad sube de dificultad: `J` (Junior) → `J/M` (Junior/Mid) → `M` (Mid). Cada lección y paso lleva su nivel. |
| Nada bloqueado | Todo se puede abrir siempre. El progreso es informativo; la app **sugiere** qué toca, no lo impone. |
| Extensión adaptada | Ninguna cifra fija de módulos, lecciones o preguntas: cada unidad dura lo que necesita su tecnología. |
| Explica antes de preguntar | Ninguna pregunta ni lab da por sabido algo que no se haya explicado antes: en una tarjeta de teoría corta de la misma lección, justo antes de usarlo, o en una lección anterior. Luego se practica mucho: preguntas cortas y consolas simuladas. El validador avisa de los comandos, flags e instrucciones que se usan sin haberlos explicado. |
| Se refuerza con el feedback | Todas las respuestas, aciertes o falles, muestran una explicación breve que añade el porqué o un dato útil. |
| Orientado a entrevista | Cada unidad tiene dos entrevistas simuladas (Junior y Mid) separadas de las lecciones. |
| Estética de programación | Tema oscuro tipo IDE, terminal y editor como protagonistas, tipografía monoespaciada en lo técnico. |

---

## 2. Glosario y jerarquía

```
Academia
└── Unidad (docker, git, …)                ← content/units/<unidad>/
    ├── Módulo (m1 … mN)                    ← un fichero JSON por módulo
    │   └── Lección (normal o troubleshooting)
    │       └── Paso (theory, mcq, truefalse, fill, order, spot-bug, predict, lab)
    ├── Entrevista Junior                   ← interview-junior.json (además admite pasos interview)
    ├── Entrevista Mid                      ← interview-mid.json
    ├── Logros de la unidad                 ← achievements.json
    ├── Diagramas                           ← diagrams/*.svg
    └── Datos del simulador (opcional)      ← sim/*.json
```

- **Lección**: enseña **un solo concepto** en 5–10 minutos. Tipo `lesson` (por defecto) o `troubleshooting` (un único lab de diagnóstico que cierra el módulo).
- **Paso**: una pantalla dentro de la lección.
- **Lab**: paso con consola simulada (y editor opcional) y objetivos verificables.
- **Sandbox**: consola libre de una unidad, sin objetivos ni progreso.
- **Entrevista**: secuencia de pasos (preguntas abiertas, rápidas y labs) evaluada al final con un informe. Las preguntas abiertas (`interview`) **solo** existen aquí: las lecciones no las llevan.

IDs estables y legibles, que nunca cambian una vez publicados (el progreso se guarda por ID):

| Elemento | Formato | Ejemplo |
|---|---|---|
| Unidad | `<unidad>` | `docker` |
| Módulo | `<unidad>.m<n>` | `docker.m3` |
| Lección | `<unidad>.m<n>.l<n>` | `docker.m3.l2` |
| Troubleshooting | `<unidad>.m<n>.t<n>` | `docker.m3.t1` |
| Paso | `<leccion>.s<n>` | `docker.m3.l2.s4` |
| Entrevista | `<unidad>.interview.<junior|mid>` | `docker.interview.mid` |
| Logro | `<unidad>.<slug>` o `academy.<slug>` | `docker.port-hunter` |

---

## 3. Stack técnico

Recomendado (Claude Code puede proponer alternativas equivalentes si las justifica):

| Pieza | Elección | Motivo |
|---|---|---|
| Build | **Vite** | Rápido, estático, sin servidor. |
| UI | **React 18 + TypeScript** (strict) | Tipado de contenido y simuladores. |
| Router | **React Router** (hash router) | Despliegue estático sin configuración de servidor. |
| Estado | **Zustand** con `persist` | Progreso en `localStorage`, simple. |
| Editor | **CodeMirror 6** | Ligero; modos Dockerfile, YAML, JSON, shell. |
| Terminal | **Componente propio** (no xterm.js) | Solo necesitamos líneas de texto, prompt, historial y colores; más fácil de testear. |
| Markdown | `marked` (contenido propio, de confianza) | Teoría y explicaciones. |
| Estilos | CSS Modules o Tailwind con los tokens de la sección 12 | Cualquiera, pero los tokens son obligatorios. |
| Tests | **Vitest** (simuladores, checks, motor de lecciones) + **Playwright** (2–3 flujos E2E) | El simulador es la parte crítica. |
| Despliegue | Estático (GitHub Pages, Netlify o similar) | Sin backend. |

El contenido JSON se importa en build time (`import.meta.glob('/content/**/*.json')`) para que el validador de tipos detecte errores pronto. Los SVG de diagramas se sirven como assets.

---

## 4. Arquitectura: núcleo + unidades

```
src/
  core/                      ← NO conoce ninguna tecnología concreta
    content/                 carga, tipos y validación del contenido
    lesson/                  motor de lecciones (cola, reintentos, puntuación)
    steps/                   un componente por tipo de paso
    lab/                     terminal, editor, panel de objetivos, motor de checks genéricos
    interview/               modo entrevista, evaluador, informe
    progress/                store persistente, export/import
    achievements/            motor de logros
    mascot/                  Echo: componente SVG + frases + reacciones
    ui/                      design system (tokens, botones, tarjetas, layout)
    sim/                     utilidades compartidas: tokenizer de shell, FS virtual, parser YAML, tablas
  units/
    registry.ts              registro de plugins por id de unidad
    docker/                  plugin del simulador Docker (ver docker-spec.md)
  app/
    routes/                  pantallas (inicio, unidad, lección, lab, sandbox, entrevista, informe, logros)
content/                     contenido (fuera de src, ver sección 5)
tools/validate_content.py    validador del contenido
```

### 4.1 Regla de oro

`core/` **nunca** importa nada de `units/<unidad>/`. Las unidades se registran en `units/registry.ts` y el núcleo las usa a través del contrato de la sección 4.2. Una unidad sin simulador (por ejemplo una de teoría pura) es válida: sus lecciones simplemente no tendrán pasos `lab`.

### 4.2 Contrato de plugin de unidad

```ts
// src/core/sim/types.ts
export interface TermLine { text: string; kind?: 'out' | 'err' | 'ok' | 'dim' | 'warn' | 'cmd' }

export interface SimResult {
  lines: TermLine[];          // salida a pintar
  clear?: boolean;            // limpiar la terminal (comando `clear`)
  events?: string[];          // eventos emitidos (ver 4.4)
}

export interface UnitSimulator<State = unknown> {
  id: string;                                   // 'docker'
  createState(setup: unknown, files: Record<string,string>): State;
  run(state: State, line: string): SimResult;   // muta el estado y devuelve salida
  prompt(state: State): string;                 // 'dev@aprendeme:~/lab$ ' o el de dentro de un contenedor
  setFile(state: State, path: string, content: string): void;   // el editor sincroniza ficheros
  getFile(state: State, path: string): string | undefined;
  checks: Record<string, (state: State, arg: any) => boolean>;  // checks propios de la unidad
  complete?(state: State, partial: string): string[];           // autocompletado (opcional)
  welcome?(state: State): TermLine[];                           // banner inicial (opcional)
}
```

- El simulador es **determinista**: para la misma secuencia de comandos produce la misma salida (los IDs “aleatorios” salen de un PRNG con semilla fija por lab). Así los tests son estables.
- El simulador **nunca ejecuta nada real** ni hace peticiones de red.
- Comandos de shell comunes (`clear`, `help`, `ls`, `cat`, `pwd`, `echo`, `history`, `whoami`) los ofrece `core/sim` como utilidades; cada unidad decide cuáles expone.

### 4.3 Registro de unidades

`content/units.json` declara las unidades visibles:

```json
{
  "units": [
    {
      "id": "docker",
      "title": "Docker",
      "tagline": "Contenedores, imágenes, Dockerfile, redes, volúmenes, Compose e imágenes de producción.",
      "color": "#4C9AFF",
      "icon": "cube",
      "simulator": "docker",
      "status": "available"
    }
  ]
}
```

`status`: `available` o `draft` (las `draft` solo se ven con `?dev`). Añadir una unidad = añadir su entrada aquí + su carpeta en `content/units/<id>/` + (opcional) su plugin en `src/units/<id>/` registrado en `registry.ts` con `loadSimulator`, que lo descarga solo al abrir un lab o el sandbox de esa unidad.

### 4.4 Motor de checks (objetivos de los labs)

Cada objetivo de un lab tiene un `check` declarativo. El núcleo resuelve los checks genéricos y delega el resto en `simulator.checks[nombre]`.

**Checks genéricos (núcleo):**

| Check | Forma | Verdadero si… |
|---|---|---|
| `all` | `{"all": [check, …]}` | todos se cumplen |
| `any` | `{"any": [check, …]}` | alguno se cumple |
| `not` | `{"not": check}` | el check no se cumple |
| `ran` | `{"ran": "regex"}` | alguna línea ejecutada en la terminal (fuera o dentro de un contenedor) cumple la regex |
| `file` | `{"file": {"path": "Dockerfile", "regex": "…", "flags": "m"}}` o `{"contains": "…"}` o `{"absent": true}` | el fichero del lab cumple |
| `event` | `{"event": "regex"}` | algún evento emitido por el simulador cumple la regex |

Las regex usan sintaxis JavaScript; `ran` y `event` se evalúan con flag `i` por defecto; `file` usa `flags` si se indica.

**Reglas de evaluación:**
- Se evalúan **tras cada comando** y **tras cada cambio en el editor** (con debounce de 300 ms).
- **Los objetivos se enganchan (latch):** una vez cumplido, un objetivo queda marcado aunque el estado cambie después. Esto permite objetivos secuenciales (“para el contenedor” → “vuelve a arrancarlo” → “bórralo”).
- Los objetivos se muestran en orden, pero se pueden cumplir en cualquier orden.
- El lab se completa cuando todos los objetivos están marcados. Entonces se habilita **Continuar** y Echo celebra.

---

## 5. Formato del contenido

Todo en `content/`. **Claves en inglés, textos en español.** Markdown permitido en: `body`, `explain`, `brief`, `context`, `modelAnswer`, `prompt`, `text` de objetivos y pistas (inline: `code`, **negrita**, enlaces).

### 5.1 Estructura de ficheros

```
content/
  academy.json                      ← nombre, frases de Echo, logros globales
  units.json                        ← registro de unidades (4.3)
  units/
    <unidad>/
      track.json                    ← metadatos de la unidad y orden de módulos
      m1-<slug>.json … mN-<slug>.json
      interview-junior.json
      interview-mid.json
      achievements.json
      diagrams/*.svg
      sim/*.json                    ← datos del simulador (opcional, lo define la unidad)
```

### 5.2 Tipos (TypeScript de referencia)

```ts
type Level = 'J' | 'J/M' | 'M';

interface Track {
  unit: string; title: string; description: string;
  levels: Record<Level, string>;               // qué significa cada nivel en esta unidad
  modules: { id: string; file: string }[];     // en orden
  interviews: { junior: string; mid: string }; // ficheros
  sandbox?: { setup: unknown; files?: Record<string,string> };
}

interface Module {
  id: string; unit: string; title: string; level: Level | `${Level} → ${Level}`;
  summary: string;
  lessons: Lesson[];
}

interface Lesson {
  id: string; kind?: 'lesson' | 'troubleshooting';
  title: string; level: Level; minutes: number; tags: string[];
  context?: string;                              // por qué importa (1 frase)
  steps: LessonStep[];                           // sin preguntas abiertas de entrevista
}

type Step = { id: string; level?: Level } & (
  | { type: 'theory';    title: string; body: string; diagram?: string; code?: { lang: string; text: string } }
  | { type: 'mcq';       prompt: string; code?: Code; options: string[]; answer: number; explain: string }
  | { type: 'truefalse'; prompt: string; code?: Code; answer: boolean; explain: string }
  | { type: 'fill';      prompt?: string; template: string; answers: string[]; explain: string }
  | { type: 'order';     prompt: string; items: string[]; explain: string }          // items en orden correcto
  | { type: 'spot-bug';  prompt: string; lang: string; code: string; answerLine: number; explain: string } // 1-based
  | { type: 'predict';   prompt?: string; command: string; options: string[]; answer: number; explain: string }
  | { type: 'lab';       title: string; mode: 'guided' | 'editor' | 'troubleshoot'; brief: string;
                         setup?: unknown; files?: Record<string,string>; editable?: string[]; openFile?: string;
                         goals: { text: string; check: Check }[]; hints: string[]; solution: string[];
                         solutionFiles?: Record<string,string>; outro?: string }
  | { type: 'interview'; prompt: string; modelAnswer: string; keyPoints: string[] }   // solo en entrevistas
);

type LessonStep = Exclude<Step, { type: 'interview' }>;   // pasos válidos en una lección

type Code = { lang: string; text: string };

interface Interview {
  id: string; unit: string; level: 'J' | 'M'; title: string; intro: string;
  steps: (Step & { relatedLessons: string[] })[];
  passMark: number;                              // % para considerarla superada (p. ej. 70)
}
```

Notas:
- `fill`: el hueco es `___`. Se compara tras normalizar (trim, espacios colapsados; mayúsculas/minúsculas **sí** importan salvo que la unidad diga lo contrario). Acepta cualquiera de `answers`.
- `order`: la UI baraja `items` y el usuario los ordena (clic para mover entre “disponibles” y “tu orden”, o arrastrar).
- `spot-bug`: la UI muestra el código con números de línea; el usuario pulsa la línea errónea.
- `predict`: muestra `command` en un bloque de terminal y las opciones como bloques de salida monoespaciada.
- `lab.mode`: `guided` (solo terminal), `editor` (editor + terminal, `editable` lista los ficheros editables, `openFile` el que se abre primero), `troubleshoot` (como guided/editor, pero el estado inicial viene roto).
- `lab.setup` y los checks no genéricos los define cada unidad (ver su spec).
- `lab.solution`: comandos, en orden, que resuelven el lab. `solutionFiles`: contenido final de los ficheros editables.
- `interview`: pregunta abierta, **solo** en `interview-junior.json` e `interview-mid.json`. Una lección con un paso `interview` es un error de validación.

### 5.3 `academy.json`

Contiene `name`, `mascot` (frases de Echo por estado, ver 10) y `achievements` globales (ver 9).

### 5.4 Validación

`tools/validate_content.py` comprueba: JSON válido, IDs únicos y con el formato de la tabla de IDs, `answer` dentro de rango, `answerLine` dentro del código, `___` presente en `fill`, diagramas existentes, `relatedLessons` existentes, checks con claves conocidas, que cada lección tenga al menos un paso y que ninguna lección tenga pasos `interview`. La app debe hacer una validación equivalente en desarrollo (Zod o similar) y mostrar errores claros.

---

## 6. Motor de lecciones

### 6.1 Flujo

1. Se abre la lección: se muestra `context` (si hay) como primera tarjeta junto a Echo.
2. Se recorren los `steps` en orden.
3. **Pasos con respuesta** (`mcq`, `truefalse`, `fill`, `order`, `spot-bug`, `predict`): el usuario responde → **Comprobar** → panel inferior de feedback:
   - Acierto: panel verde, Echo `success`, explicación, botón **Continuar**.
   - Fallo: panel rojo, Echo `fail`, la respuesta correcta resaltada, explicación, botón **Entendido**.
4. **Fallos**: el paso fallado se **reencola al final** de la lección (una sola vez). Si se vuelve a fallar, no se repite más; queda marcado como “a repasar”.
5. `theory`: tarjeta con texto, diagrama y código opcional; botón **Continuar**.
6. `lab`: ver sección 7. No se puede “fallar”; se completa al cumplir los objetivos.
7. Las lecciones **no** incluyen preguntas abiertas de entrevista (`interview`): esa práctica vive solo en el modo entrevista (sección 8).
8. **Reiniciar:** la cabecera de la lección tiene un botón **Reiniciar** que vuelve al primer paso y descarta el intento en curso (pide confirmación si ya hay respuestas). Una lección completada conserva su mejor y última puntuación.
9. Fin: pantalla de resumen (aciertos a la primera, pasos a repasar, logros desbloqueados, siguiente lección sugerida).

### 6.2 Barra de progreso

Segmentada, un segmento por paso (los reencolados añaden segmento). Colores: verde acierto, rojo fallo, verde alien el actual, gris pendiente.

### 6.3 Estado de una lección

`not-started` → `in-progress` (guarda el intento en curso, con la cola y los reencolados, para retomar exactamente donde se dejó) → `completed`. Una lección completada se puede repetir; se guarda la mejor puntuación y la última.

`score = aciertos a la primera / pasos con respuesta`. Los labs no puntúan, pero registran si se usaron pistas o la solución.

### 6.4 Teclado

`1–9` eligen opción, `Enter` comprueba/continúa, `Esc` sale (con confirmación si hay una respuesta sin comprobar). Nunca capturar teclas mientras el foco está en la terminal o el editor.

---

## 7. Laboratorios

### 7.1 Layout

- **Columna izquierda (≈340 px):** enunciado (`brief`), objetivos con su estado, bocadillo de Echo con la pista actual, botones **Pista**, **Ver solución** y **Reiniciar lab**.
- **Derecha:** editor con pestañas de ficheros (cuando el lab tiene `editable`, sea cual sea su `mode`; se ocultan `node_modules/` y `.git/`) encima; terminal debajo (ocupa todo el alto si no hay editor).
- **Pie:** texto “Los objetivos se marcan solos…” (o el `outro` al completarlo) y botón **Completar lab · n/m**, que pasa a **Continuar** al cumplir todos los objetivos. En una lección normal hay además **Saltar el lab** (resultado `skipped`, sale en el resumen); en un troubleshooting no se puede saltar.
- Al completarlo se guarda `labs[stepId] = { usedHints, usedSolution }` en la lección (§9.1), conservando el mejor resultado si se repite.
- Salir con trabajo en la consola sin completar pide confirmación: el estado del lab no se guarda.
- Por debajo de 900 px: enunciado y objetivos arriba, editor, terminal.

### 7.2 Terminal

- Prompt dado por `simulator.prompt(state)`. Colores: usuario y host en verde `#4ADE80`, ruta en azul `#7DB6FF`.
- Historial con ↑/↓, `Ctrl+L` limpia, `Ctrl+C` cancela la línea actual (imprime `^C`), `Tab` autocompleta si el plugin lo ofrece.
- Copiar/pegar nativo. Salida con scroll automático al final.
- Las líneas de la solución se pueden insertar con un clic en el prompt (no se ejecutan solas).
- La terminal y el editor se quedan todas sus teclas: `Esc`, `Enter` y los números no activan los atajos de la lección (§6.4).
- Banner inicial opcional (`welcome`). Siempre hay un comando `help` que lista los comandos soportados por la unidad.

### 7.3 Editor

- CodeMirror 6 con el modo por extensión/nombre (`Dockerfile`, `*.yaml`, `*.json`, `*.js`, `.env`, `.dockerignore`…).
- Los ficheros no listados en `editable` se abren en solo lectura.
- Cada cambio llama a `simulator.setFile`; los objetivos se evalúan 300 ms después (§4.4). Botón **Restaurar** devuelve el fichero a su estado inicial. Si un comando cambia un fichero (`echo … > fichero`), el editor lo refleja.

### 7.4 Pistas y solución

- **Pista**: muestra la siguiente de `hints` (progresivas) en el bocadillo de Echo (estado `hint`).
- **Ver solución**: pide confirmación (“¿Seguro? Echo suspirará”), muestra `solution` (cada línea se inserta en el prompt con un clic) y `solutionFiles` (con **Usar en el editor** si el fichero es editable). El lab se puede completar igualmente, pero queda registrado `usedSolution: true` (afecta a logros).
- **Reiniciar lab**: recrea el estado desde `setup` y `files`.

### 7.5 Sandbox

Cada unidad con simulador ofrece una consola libre (`track.sandbox`), sin objetivos, con el estado guardado mientras dure la sesión y botón **Reiniciar**. Si `track.sandbox.files` trae ficheros, se muestran en el editor, todos editables.

---

## 8. Modo entrevista

> **Suspendido hasta nuevo aviso** (14 dic 2026). `interviews` es opcional en `track.json` y hoy ninguna unidad lo declara, así que la app no carga ni enseña entrevistas. Lo escrito está en `archivo/entrevistas/`, con los pasos para reactivarlo.

### 8.1 Concepto

- **Separado de las lecciones.** Dos por unidad: **Junior** y **Mid**. Sin temporizador.
- Echo hace de entrevistador (estado `interviewer`, con corbata).
- Una entrevista mezcla: preguntas abiertas (`interview`), preguntas rápidas (`mcq`, `truefalse`, `fill`, `predict`…) y labs de troubleshooting (`lab`).
- Cada paso lleva `relatedLessons` para construir el informe.

### 8.2 Pregunta abierta

1. Se muestra la pregunta. El usuario escribe su respuesta (textarea; se puede dejar vacía).
2. **Ver respuesta modelo**: aparece `modelAnswer` y la lista de `keyPoints` como checkboxes.
3. El usuario marca los puntos que cubrió. Puntuación del paso = puntos marcados / total.

### 8.3 Evaluador intercambiable (preparado para IA)

```ts
export interface OpenAnswerEvaluator {
  id: 'self' | 'ai';
  evaluate(input: { question: string; answer: string; modelAnswer: string; keyPoints: string[] }):
    Promise<{ covered: boolean[]; feedback?: string }>;
}
```

- MVP: `SelfEvaluator` devuelve lo que marca el usuario.
- Futuro: `AiEvaluator` llamará a un backend propio (nunca una clave de API en el cliente) que pida a un LLM qué puntos clave cubre la respuesta. La UI ya debe soportar `feedback` opcional y mostrar los checkboxes pre-marcados por la IA, editables por el usuario.
- Se elige en Ajustes; mientras no exista backend, solo `self`.

### 8.4 Puntuación e informe

- Preguntas rápidas: 1 o 0. Abiertas: proporción de puntos clave. Labs: 1 si se completan sin ver la solución, 0,5 con solución, 0 si se saltan (se puede **Saltar** cualquier paso).
- Nota final = media ponderada (abiertas ×2, labs ×2, rápidas ×1), en %.
- **Informe:** nota grande, comparación con el intento anterior, desglose por tipo de paso, **temas flojos** (agrupando pasos con nota < 0,7 por `relatedLessons`, ordenados por peor nota) con enlace directo a cada lección, logros desbloqueados y botones **Repetir** y, si es la Junior, **Probar la Mid**.
- Se guarda el historial de intentos (fecha, nota, desglose).
- `passMark` marca la entrevista como superada (insignia).

---

## 9. Progreso, persistencia y logros

### 9.1 Persistencia

`localStorage` con clave `aprendeme:v1`. Esquema versionado con migraciones.

```ts
interface SaveV1 {
  version: 1;
  lessons: Record<string, { status: 'in-progress' | 'completed'; stepIndex?: number;
                            bestScore?: number; lastScore?: number; completedAt?: string;
                            toReview?: string[]; labs?: Record<string, { usedHints: number; usedSolution: boolean }>;
                            comeback?: boolean;   // logro `comeback`
                            attempt?: { queue: { stepId: string; retry: boolean; outcome?: 'ok' | 'fail' | 'done' | 'skipped' }[];
                                        position: number } }>;   // intento en curso, para retomar
  interviews: Record<string, { attempts: { at: string; score: number; breakdown: Record<string, number>; weak: string[] }[] }>;
  achievements: Record<string, { unlockedAt: string } | { progress: number }>;
  settings: { evaluator: 'self' | 'ai'; reducedMotion?: boolean; sound?: boolean };
  lastVisited?: { unit: string; lessonId?: string };
}
```

En **Ajustes**: exportar progreso (descarga JSON), importar y borrar todo (con confirmación).

### 9.2 Logros

Motor genérico basado en reglas declarativas, evaluadas cuando ocurre un evento de la app (`lesson-completed`, `lab-completed`, `interview-finished`, `module-completed`, `unit-completed`).

```json
{
  "id": "docker.port-hunter",
  "title": "Cazador de puertos",
  "description": "Completa todos los labs de puertos y redes sin pistas.",
  "icon": "magnifier",
  "rule": { "type": "labs-without-hints", "lessons": ["docker.m3.l2", "docker.m6.l3"] }
}
```

Tipos de regla que el núcleo debe soportar:

| `type` | Parámetros | Se cumple cuando… |
|---|---|---|
| `lesson-completed` | `lesson` | se completa esa lección |
| `lessons-completed` | `lessons[]` o `module` | se completan todas (muestra progreso n/m) |
| `module-completed` | `module` | todas las lecciones del módulo completadas |
| `unit-completed` | `unit` | todas las lecciones de la unidad |
| `labs-without-hints` | `lessons[]` | sus labs se completan sin pistas ni solución |
| `labs-without-hints-count` | `count` | n labs cualesquiera completados sin pistas ni solución (progreso n/m) |
| `troubleshooting-count` | `unit`, `count` | n labs de troubleshooting completados (progreso n/m) |
| `perfect-lesson` | `count` | n lecciones con todo acertado a la primera |
| `interview-score` | `interview`, `min` | nota ≥ min en esa entrevista |
| `interview-improvement` | `delta` | una entrevista mejora ≥ delta puntos sobre el intento anterior |
| `comeback` | — | aciertas en el reintento una pregunta fallada antes |

Cuando se desbloquea un logro: toast con la insignia y Echo `achievement` (`AchievementToasts`, montado en la raíz: escucha cada cambio del progreso, así también desbloquea los logros que ya se cumplían o que llegan con una importación). Pantalla **Logros** con todas las insignias (desbloqueadas a color; pendientes en gris con progreso si lo tienen).

---

## 10. Echo, la mascota

- **Quién es:** un alien verde original, con estilo de animación adulta: trazo grueso, cabeza alargada, ojos saltones con párpados caídos y pupilas desiguales, ojeras, sonrisa sarcástica, sudadera gris y siempre con su portátil.
- **Personalidad:** ha visto caer mil servidores y ya nada le impresiona. Sarcasmo amable, frases cortas, jerga de terminal. **Nunca humilla ni ridiculiza**: tras un fallo siempre explica.
- **Implementación:** componente `<Echo state=… size=…/>` en SVG, con estados como variantes del mismo dibujo. Los SVG de referencia de cada estado están en `design/echo/`.
- **Estados:**

| Estado | Pantalla del portátil | Cara | Cuándo |
|---|---|---|---|
| `idle` | `>_` verde | párpados caídos, sonrisa ladeada | inicio, contexto de lección |
| `success` | `200 OK` verde | ojos abiertos, sonrisa enorme, brazos arriba | acierto, lab completado |
| `fail` | `exit 1` rojo | ceño, gota de sudor, antenas rojas | fallo |
| `hint` | `?` amarillo | ceja levantada, mirada arriba | pista |
| `achievement` | estrella amarilla | ojos de asombro, brazos arriba | logro desbloqueado |
| `interviewer` | `>_` verde | como `idle` + cuello de camisa y corbata azul | modo entrevista |

- **Frases:** `academy.json → mascot.phrases[estado]` (varias por estado; se elige una al azar sin repetir la anterior). Las explicaciones del contenido siempre se muestran tal cual; la frase de Echo va aparte, como coletilla.
- **Animación:** un pequeño rebote al cambiar de estado (200 ms), desactivado con `prefers-reduced-motion`.

---

## 11. Pantallas y navegación

Rutas (hash router):

| Ruta | Pantalla |
|---|---|
| `#/` | Inicio |
| `#/u/:unit` | Mapa de la unidad |
| `#/u/:unit/l/:lessonId` | Reproductor de lección |
| `#/u/:unit/sandbox` | Sandbox |
| `#/u/:unit/interview/:level` | Entrevista |
| `#/u/:unit/interview/:level/report/:attempt` | Informe |
| `#/logros` | Logros |
| `#/ajustes` | Ajustes |

### 11.1 Inicio
- Cabecera: logo `>_ aprendeme`, navegación **Aprender · Entrevistas · Logros**, enlace a Ajustes.
- Bloque de Echo (`idle`) con la última lección a medias y botones **Continuar lección** y **Simular entrevista**.
- **Logros recientes** (4 insignias, la última pendiente con progreso).
- **Tus unidades:** tarjeta grande por unidad disponible (color de la unidad, icono, módulos, lecciones, entrevistas, barra de progreso, “vas por el Módulo n”, rango de niveles) + tarjeta discontinua “Próxima unidad”.
- **Recomendado hoy** (algoritmo 11.6) y **Entrevistas** (último intento de cada una).

### 11.2 Mapa de unidad
- Título con icono y color de la unidad, resumen (`n módulos · n lecciones · J → M`) y progreso.
- Lista de módulos como bloque de terminal (en Docker: cabecera `$ docker history aprendeme/docker:mid`; cada unidad puede definir su cabecera en `track.mapHeader`). Cada fila: `M<n>`, título, nivel, puntos de progreso por lección (círculo = lección, cuadrado = troubleshooting), estado.
- El módulo en curso aparece desplegado con sus lecciones (completada, actual “sigues aquí”, pendiente, nivel si es `J/M` o `M`) y su troubleshooting (borde discontinuo, icono de llave).
- Lateral: consejo de Echo, entrevistas Junior/Mid, sandbox, leyenda.

### 11.3 Lección
- Cabecera: cerrar, barra segmentada, etiqueta `<Unidad> · <nivel>` y botón **Reiniciar** (solo icono en móvil).
- Columna central de 760 px máximo. Panel de feedback anclado abajo a todo el ancho.

### 11.4 Lab, 11.5 Entrevista e Informe
Ver secciones 7 y 8.

### 11.6 Recomendación “qué toca ahora”
1. Lección `in-progress` más reciente.
2. Pasos marcados “a repasar” más antiguos (agrupados por lección).
3. Primera lección no completada de la unidad visitada más recientemente.
4. Si una entrevista no se ha intentado y el módulo relacionado está completo, sugerirla.

---

## 12. Design system

### 12.1 Tokens

| Token | Valor | Uso |
|---|---|---|
| `--bg` | `#12141A` | fondo de la app |
| `--bg-sunken` | `#0E1015` / terminal `#0A0C10` | editor, terminal, bloques de código |
| `--panel` | `#181B23` | tarjetas |
| `--panel-2` | `#1F232D` | filas dentro de tarjetas, botones secundarios `#232733` |
| `--border` | `#262A34` (fuerte `#333846`) | bordes |
| `--ink` | `#E6E8EE` | texto |
| `--ink-2` | `#A3ABBA` | texto secundario (contraste AA sobre `--bg`) |
| `--brand` | `#A3E635` | verde alien: acento de marca, botón primario (texto `#12141A`), elemento actual |
| `--brand-soft` | `#DDF8B0` / fondo `#26330F` | enlaces hover, chips de marca |
| `--ok` | `#4ADE80` (fondo `#10291B`, borde `#2F8F55`) | acierto |
| `--err` | `#F87171` | fallo |
| `--warn` | `#F5C542` | aviso, notas medias, estrellas |
| `--unit` | por unidad (`units.json`) | Docker `#4C9AFF` |

El verde de marca (`--brand`) y el de acierto (`--ok`) son distintos a propósito: el primero es identidad y el segundo feedback.

Sintaxis en editor/terminal: palabras clave `#7DB6FF`, strings `#A5E07A`, comentarios `#6B7385`, números de línea `#4A5060`.

### 12.2 Tipografía
- Títulos: **Space Grotesk** 600–700 (40/32/24/20 px).
- Texto: **Inter** 400–600 (16–17 px; mínimo 13 px).
- Código, terminal, etiquetas de nivel y de comandos: **JetBrains Mono** 400–600.

### 12.3 Forma
Radios 10–14 px en controles, 16–20 px en tarjetas. Bordes de 1 px. Sin degradados ni sombras grandes; como mucho un halo de 6 px del color de la unidad en el elemento destacado. Objetivos táctiles ≥ 44 px. Foco visible (anillo `--brand`).

### 12.4 Iconos
Iconos de trazo (24 px, stroke 2) dibujados en SVG o de Lucide. Nada de emoji.

---

## 13. Accesibilidad y responsive

- Contraste AA en todo el texto. El estado nunca se comunica solo por color (✓, ✗, texto).
- Todos los controles son `button`/`a`/`input` reales con nombre accesible. La terminal es un `role="log"` con `aria-live="polite"` + un `input` real para el comando.
- Funciona desde 360 px de ancho: columnas que se apilan, tablas con scroll horizontal, terminal y editor a ancho completo.
- `prefers-reduced-motion` desactiva animaciones.

---

## 14. Añadir una unidad nueva (checklist)

1. Crear `content/units/<id>/` con `track.json`, módulos, entrevistas, `achievements.json` y `diagrams/`.
2. Añadir la entrada en `content/units.json` (`status: "draft"` mientras se escribe).
3. Si tiene labs: crear `src/units/<id>/` implementando `UnitSimulator`, registrarlo en `src/units/registry.ts` y documentarlo en `specs/unidades/<id>-spec.md` (comandos soportados, `setup`, checks y eventos).
4. Tests del simulador: cada lab de la unidad se resuelve ejecutando su `solution` (y aplicando `solutionFiles`) y todos sus objetivos quedan cumplidos. **Este test es obligatorio** y se genera automáticamente recorriendo el contenido.
5. `python3 tools/validate_content.py` sin errores.
6. Cambiar a `status: "available"`.

---

## 15. Plan de implementación y criterios de aceptación (MVP)

**Fase 1 · Esqueleto:** Vite + React + TS, rutas, tokens, layout, carga y validación de contenido, pantalla de inicio y mapa de unidad leyendo `content/`.

**Fase 2 · Lecciones:** reproductor con todos los tipos de paso (excepto lab), feedback, reencolado, progreso persistente, Echo con estados y frases.

**Fase 3 · Labs:** terminal, editor, motor de checks genéricos, plugin Docker (ver `docker-spec.md`), test automático “cada solución completa su lab”.

**Fase 4 · Entrevistas (suspendida):** modo entrevista, evaluador `self`, informe e historial.

**Fase 5 · Logros, sandbox, ajustes** (export/import) y pulido responsive.

**Aceptación del MVP:**
- [ ] Se pueden recorrer las 40 lecciones y 8 troubleshooting de Docker y las dos entrevistas sin errores.
- [x] Todos los labs se completan con su `solution` (test automático en verde: `src/units/docker/__tests__/golden.test.ts`, 46 labs de lecciones + 4 de entrevistas).
- [x] El progreso sobrevive a recargar la página y se puede exportar e importar (Ajustes; `src/core/progress/backup.test.ts`).
- [ ] Añadir una unidad ficticia de prueba (solo con preguntas) no requiere tocar `src/core/`.
- [ ] Lighthouse accesibilidad ≥ 95; la app funciona a 360 px.
- [x] `tools/validate_content.py` sin errores.
