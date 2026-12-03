# Unidad Docker · Especificación

> Unidad piloto de Aprendeme. Lee antes `specs/academia-spec.md`: aquí solo está lo propio de Docker.
> Contenido: `content/units/docker/`. Plugin del simulador: `src/units/docker/`.

---

## 1. Alcance y objetivos por nivel

| Nivel | Al terminar, sabes… |
|---|---|
| `J` | Explicar qué es un contenedor; ejecutar, publicar, parar, borrar y depurar contenedores; gestionar imágenes; escribir un Dockerfile correcto. |
| `J/M` | Entender PID 1, señales y exit codes; optimizar builds con la caché y `.dockerignore`; persistir datos; conectar contenedores por red; usar Compose. |
| `M` | Construir imágenes de producción (multi-stage, bases mínimas, no root, secretos, escaneo, healthchecks, límites) e integrarlas en CI/CD (tags, registros, multiarquitectura, OpenShift). |

**Cifras:** 9 módulos · 40 lecciones · 8 troubleshooting · 2 entrevistas (11 y 12 pasos) · 46 labs · 14 diagramas.

## 2. Temario (IDs)

| Módulo | Lecciones | Troubleshooting |
|---|---|---|
| `docker.m1` Fundamentos `J` | l1 Qué es un contenedor · l2 Arquitectura · l3 Imagen vs contenedor · l4 Tu primer contenedor | — |
| `docker.m2` Imágenes y registros `J` | l1 Nombres y tags · l2 pull/images/rmi · l3 Capas y CoW · l4 Digests `J/M` | t1 Disco lleno en CI |
| `docker.m3` Ciclo de vida `J → J/M` | l1 Flags de run · l2 Publicar puertos · l3 Estados · l4 logs/exec/inspect · l5 PID 1 y exit codes `J/M` · l6 Políticas de reinicio `J/M` | t1 Bucle de reinicios |
| `docker.m4` Dockerfile `J → J/M` | l1 Instrucciones básicas · l2 Contexto y .dockerignore · l3 Caché de capas · l4 CMD vs ENTRYPOINT `J/M` · l5 ARG vs ENV `J/M` | t1 Build lenta y pesada |
| `docker.m5` Datos `J/M` | l1 Capa escribible efímera · l2 Volúmenes · l3 Bind mounts y tmpfs · l4 Persistir una BD | t1 Datos que desaparecen |
| `docker.m6` Redes `J/M` | l1 Drivers · l2 Redes de usuario y DNS · l3 EXPOSE vs -p | t1 La API no llega a la BD |
| `docker.m7` Compose `J/M → M` | l1 compose.yaml básico · l2 up/down/logs · l3 Variables y overrides · l4 depends_on y healthchecks `M` | t1 El entorno local no arranca |
| `docker.m8` Producción `M` | l1 Multi-stage · l2 Bases · l3 No root · l4 Secretos BuildKit · l5 Trivy · l6 Healthcheck y límites | t1 Auditoría de seguridad |
| `docker.m9` CI/CD `M` | l1 Tags SHA y semver · l2 Login y push · l3 Buildx multiarch · l4 OpenShift UID arbitrario | t1 exec format error |

## 3. Ficheros de la unidad

```
content/units/docker/
  track.json                  metadatos, niveles, cabecera del mapa, orden de módulos, sandbox
  m1-fundamentos.json … m9-cicd.json
  interview-junior.json  interview-mid.json
  achievements.json           13 logros de la unidad
  diagrams/*.svg              14 diagramas (paleta oscura de la app)
  sim/images.json             catálogo de imágenes, costes de build, entorno simulado
  sim/checks.json             checks propios que el validador acepta
```

---

## 4. Simulador Docker (`src/units/docker/`)

Implementa `UnitSimulator` (academia-spec §4.2). Es la pieza más crítica de la unidad: **cada lab debe resolverse ejecutando su `solution`** (y aplicando `solutionFiles`), y ese test se genera automáticamente.

### 4.1 Principios

- **Fidelidad en lo que se enseña, no en todo.** La salida imita la de Docker 27 (formatos de tabla, mensajes de error clave textuales). Lo que no se enseña puede simplificarse.
- **Determinista.** IDs de 64 hex desde un PRNG con semilla por lab. Tiempos (`Up 3 seconds`) derivados de un reloj lógico que avanza 3–7 s por comando.
- **Data-driven.** Las imágenes vienen de `sim/images.json`; no se codifican en el simulador.
- **Comandos desconocidos:** `bash: foo: command not found` (exit 127). Flags no soportados de un subcomando conocido: `unknown flag: --x\nSee 'docker run --help'.`
- **Ayuda:** `help` lista los comandos soportados con una línea cada uno; `docker --help` y `docker <sub> --help` muestran un resumen.

### 4.2 Estado

```ts
interface DockerState {
  images: Image[];              // locales
  containers: Container[];
  networks: Network[];          // siempre: bridge, host, none
  volumes: Volume[];            // { name, data: Record<path, string>, labels }
  files: Record<string,string>; // ficheros del lab (directorio ~/lab); el editor los sincroniza
  history: string[];            // todas las líneas ejecutadas (también dentro de contenedores) → check `ran`
  events: string[];             // ver 4.9 → check `event`
  logins: Record<string,string>;// registro → usuario
  pushed: { ref: string; platforms: string[]; digest: string }[];
  buildCache: Record<string,true>;
  builder: { name: string; active: boolean } | null;  // buildx
  session: { containerId: string; mode: 'run' | 'exec'; user: string } | null; // shell interactiva
  clock: number; rng: Rng;
  hosts: string[];              // hosts externos resolubles (setup.hosts)
  appWritesTo?: string;         // setup.appWritesTo (lab OpenShift)
}
interface Image { id: string; repoTags: string[]; sizeMB: number; def: ImageDef; platform: string; created: number;
                  built?: BuildInfo; dangling?: boolean }
interface Container { id: string; name: string; image: string; imageId: string; status: 'created'|'running'|'exited'|'restarting'|'paused';
  exitCode: number; oomKilled: boolean; ports: {host:number; hostIp:string; container:number; proto:'tcp'|'udp'}[];
  env: string[]; mounts: {type:'volume'|'bind'|'tmpfs'; source:string; target:string; ro:boolean}[];
  networks: string[]; aliases: string[]; restart: string; user?: string; memory?: string; cpus?: string;
  health?: { cmd: string; status: 'starting'|'healthy'|'unhealthy' }; fs: Record<string,string>; logs: string[];
  cmd: string[]; entrypoint: string[]; autoRemove: boolean; started: number; compose?: { project: string; service: string } }
```

### 4.3 `setup` de los labs

| Clave | Ejemplo | Efecto |
|---|---|---|
| `images` | `["nginx:1.27", "<none>", "api:local", "ghcr.io/acme/api:1.0.0=api:local", "ghcr.io/acme/api:sha-3f9c2e1@arm64"]` | Imágenes locales. `<none>` crea una imagen *dangling*. `A=B` crea el tag A apuntando a la imagen B (B se crea antes si no existe; si B no está en el catálogo es una imagen de app construida con el Dockerfile por defecto de Node). `@arm64` fija la plataforma (por defecto `linux/amd64`). |
| `containers` | ver abajo | Contenedores ya existentes. |
| `networks` | `["app-net"]` | Redes de usuario (driver bridge, con DNS). |
| `volumes` | `["pgdata"]` | Volúmenes vacíos. |
| `hosts` | `["db.interno"]` | Hosts externos resolubles desde cualquier contenedor con red (y la BD de ese host «está lista»). |
| `logins` | `{"ghcr.io": "miusuario"}` | Sesiones iniciadas. |
| `appWritesTo` | `"/app/cache"` | Las imágenes **construidas** en este lab escriben en esa ruta al arrancar (ver 4.8, OpenShift). |

Los contenedores del `setup` que están `running` se consideran ya inicializados (una BD del setup acepta conexiones desde el primer comando).

Contenedor en `setup.containers`: `{ name, image, status?='running', exitCode?, ports?: ["H:C"], env?: ["K=V"], mounts?: ["src:dst[:ro]"], network?, restart?, memory?, oomKilled?, user? }`. Si `status` es `running`, sus logs iniciales son los `logs` de la imagen. Si es `restarting` o `exited` con un `requiredEnv` ausente, sus logs son los del error de la imagen (repetidos 3 veces en `restarting`).

Ficheros (`lab.files`): viven en `~/lab`. Rutas con `/` crean carpetas (`node_modules/express/package.json`, `web/index.html`). `ls`, `cat`, el contexto de build, los bind mounts relativos (`./web`) y Compose leen de aquí.

### 4.4 Catálogo de imágenes (`sim/images.json`)

Cada entrada: `ref`, `sizeMB`, `kind`, y opcionalmente `inherits` (copia los campos de otra y sobrescribe), `port`, `cmd`, `entrypoint`, `shell` (`null` = no tiene shell, como distroless), `os`, `user`, `platforms`, `logs`, `files` (sistema de ficheros inicial para `cat`/`ls`), `http` (respuesta por ruta a `curl`), `requiredEnv` (variable → líneas de error si falta), `dependsOn.urlFromEnv`, `minMemoryMB`, `dataDir`, `psql`, `healthTools`, `startupDelay`, `cves`, `layers`, `errors`, `process`.

| `kind` | Comportamiento al arrancar |
|---|---|
| `oneshot` | Imprime `output` y sale con `exitCode`. |
| `server` | Queda `running` y añade `logs`. Sin `-d`: imprime los logs, luego `^C` y queda `exited (0)` con la nota *(simulación) en primer plano la terminal quedaría enganchada; usa -d*. |
| `os` | Ejecuta el comando dado (4.7). Sin comando y sin `-it`: `sh` sin TTY → sale 0 al instante. `sleep N`/`sleep infinity`/`tail -f /dev/null` → `running`. |
| `app` | Imagen de aplicación (catálogo o construida): servidor en su puerto (4.8). |

Imágenes que **no** están en el catálogo y no son locales: `Unable to find image 'x:y' locally` + `docker: Error response from daemon: pull access denied for x, repository does not exist or may require 'docker login'.` (exit 125). Una imagen publicada con `push` en esta sesión sí se puede descargar.

### 4.5 Comandos soportados

**Shell del host** (prompt `dev@aprendeme:~/lab$ `): `help`, `clear`, `ls [ruta]`, `cat fichero`, `pwd`, `echo …` (con `$VAR`), `whoami`, `history`, `curl [-s|-f|-i] URL`, `git rev-parse --short HEAD` → `3f9c2e1` (también dentro de `$(…)`), `trivy image [--severity X] [--exit-code N] REF`, pipes del tipo `echo $CR_PAT | docker login …` y encadenado con `&&`. Variables del entorno simulado en `images.json → env`.

**docker** (también la forma `docker container …` / `docker image …` equivalente):

| Comando | Flags soportados | Notas |
|---|---|---|
| `version`, `--version`, `info` | — | `info` muestra Containers/Running/Stopped, Images, Server Version 27.3.1, Storage Driver overlay2, Cgroup Driver systemd, Cgroup Version 2. |
| `pull REF` | — | Salida por capas `Pull complete`, `Digest:`, `Status: Downloaded newer image for …`. Si ya existe: `Status: Image is up to date…`. |
| `images` / `image ls` | `-a`, `-q`, `--digests` | Columnas `REPOSITORY TAG [DIGEST] IMAGE ID CREATED SIZE`. Dangling como `<none> <none>`. |
| `rmi` / `image rm` | `-f` | Conflicto si un contenedor (aunque esté parado) la usa: mensaje literal de §M2.l2. Con varios tags solo `Untagged:`. |
| `image prune` | `-a`, `-f` | Sin `-f` pide confirmación `[y/N]` (la siguiente línea `y` confirma). Muestra `Total reclaimed space`. |
| `tag SRC DST` | — | Mismo IMAGE ID. |
| `history REF` | — | Columnas `IMAGE CREATED CREATED BY SIZE`. Imágenes construidas: sus instrucciones, incluidos los `ARG` con su valor. |
| `inspect X` / `image inspect` | `-f '{{…}}'` | JSON abreviado (State, Config, HostConfig, Mounts, NetworkSettings) o `Architecture`, `Os`, `Config.User`… para imágenes. `-f` soporta rutas con puntos (`.State.ExitCode`, `.State.OOMKilled`, `.HostConfig.RestartPolicy.Name`, `.HostConfig.Memory`, `.Architecture`, `.Config.User`). |
| `run` | `-d -i -t -it --rm --name -p -P -e --env-file -v --mount --tmpfs --network --restart -u/--user -m/--memory --cpus --read-only --entrypoint -w --health-cmd --health-interval --init` | Ver 4.6. |
| `create`, `start`, `stop`, `restart`, `kill`, `rm`, `pause`, `unpause` | `rm -f`, `stop -t`, `kill -s` | `stop` → exit 0 en servers (143 si la imagen no gestiona SIGTERM: `api:old`), tarda 10 s simulados en ese caso. `kill` → 137. |
| `ps` | `-a`, `-q`, `--format` (solo `{{.Names}}`) | Columnas `CONTAINER ID IMAGE COMMAND CREATED STATUS PORTS NAMES`. STATUS con `(healthy)` si aplica, `Restarting (1) 3 seconds ago`. |
| `logs NAME` | `-f`, `--tail N` | `-f` imprime y añade `(simulación) siguiendo el log… Ctrl+C para salir`. |
| `exec [-it] [-u U] NAME CMD…` | | Error si no corre: `Error response from daemon: container … is not running`. `sh`/`bash` con `-it` abre sesión (4.7). Sin shell en la imagen: `OCI runtime exec failed: exec: "sh": executable file not found in $PATH`. |
| `port NAME` | | `80/tcp -> 0.0.0.0:8080`. |
| `stats` | `--no-stream` | `CONTAINER ID NAME CPU % MEM USAGE / LIMIT MEM % NET I/O PIDS`; LIMIT = `--memory` o `7.6GiB`. |
| `update` | `--restart`, `-m`, `--cpus` | |
| `container prune` | `-f` | Borra los `exited`. |
| `system df`, `system prune` | `-a`, `-f`, `--volumes` | |
| `network ls/create/rm/inspect/connect/disconnect` | `create -d driver` | `inspect` lista contenedores con IP. Las redes de usuario usan 172.18.0.0/16, 172.19…; la bridge 172.17. |
| `volume ls/create/rm/inspect/prune` | | `inspect` → `Mountpoint: /var/lib/docker/volumes/<n>/_data`. `rm` de uno en uso: `volume is in use`. |
| `build` | `-t` (varios), `-f`, `--build-arg`, `--no-cache`, `--secret id=X,src=Y`, `--target`, `--platform` | Ver 4.8. |
| `buildx create/use/ls/build`, `buildx imagetools inspect` | `create --name --use`; `build --platform a,b --push --load -t` | Ver 4.10. |
| `login [REG]` | `-u`, `--password-stdin`, `-p` | `-p` → `WARNING! Using --password via the CLI is insecure. Use --password-stdin.` + `Login Succeeded`. Sin contraseña: `Error: Cannot perform an interactive login from a non TTY device` (la terminal simulada no pide contraseña). |
| `logout [REG]` | | |
| `push REF` | | Requiere imagen local y login en su registro. Sin login en ghcr.io: `unauthorized: unauthenticated: User cannot be authenticated with the token provided.`; en docker.io: `denied: requested access to the resource is denied`. Éxito: capas `Pushed` y `<tag>: digest: sha256:… size: 1572`. |
| `compose …` | ver 4.11 | |

### 4.6 `docker run` en detalle

1. Parsear flags hasta el primer argumento que no empieza por `-` (soportar `-it`, `-dit`, `--name=web`, `-p8080:80` no). Lo que sigue a la imagen es el comando.
2. Errores, en este orden: nombre en uso (`Conflict. The container name "/web" is already in use by container "<id>". You have to remove (or rename) that container to be able to reuse that name.`), red inexistente (`network app-net not found`), imagen (pull implícito con `Unable to find image 'nginx:1.27' locally` + salida de pull), puerto del host ocupado por un contenedor corriendo (`Bind for 0.0.0.0:8080 failed: port is already allocated`), `--network host` con `-p` (aviso `WARNING: Published ports are discarded when using host network mode`).
3. `-p`: `H:C`, `IP:H:C`, `C` (host aleatorio 32768+), `/udp`. `-P` publica cada `port` de la imagen (y EXPOSE de imágenes construidas) desde 32768 en adelante.
4. `-v`: si el origen es un nombre (`[A-Za-z0-9][\w.-]*`) → volumen (se crea si no existe; si está vacío y la imagen tiene ficheros en el destino, se copian). Si empieza por `/`, `./`, `~` o `$(pwd)` → bind mount sobre `~/lab`. Sufijo `:ro`. `--mount type=…,source=…,target=…[,readonly]` equivalente. `--tmpfs /ruta`.
5. Arranque según `kind` (4.4) y además:
   - **requiredEnv**: si falta la variable → logs de error, `exitCode 1`. Con `--restart always|unless-stopped|on-failure` el estado es `restarting`.
   - **dependsOn.urlFromEnv**: extrae el host de la URL. Si el host no es resoluble desde las redes del contenedor (otro contenedor en una **red de usuario compartida** por nombre o alias, o un host de `setup.hosts`) → `errors.dnsFail`, exit 1. Si es un contenedor Postgres que aún no está listo (`startupDelay`, ver 4.11) → `errors.notReady`, exit 1. En la red `bridge` por defecto **no** hay resolución por nombre.
   - **minMemoryMB**: si `--memory` < mínimo → logs `oomLogs`, `exitCode 137`, `oomKilled: true`.
   - **user** (`--user`): si no es root y la app escucha en un puerto < 1024 → `Error: listen EACCES: permission denied 0.0.0.0:80`, exit 1. Si `appWritesTo` está definido y el UID no es 0 → necesita que la imagen se haya construido con `chgrp -R 0 <dir>` y `chmod -R g=u <dir>` sobre un antecesor de esa ruta (o con `USER` igual al UID); si no → `Error: EACCES: permission denied, mkdir '/app/cache'`, exit 1.
   - **--rm**: al salir, el contenedor se elimina.
   - **--health-cmd**: `health.status = 'starting'`; pasa a `healthy` tras el siguiente comando si la herramienta del comando (`curl`, `wget`, `pg_isready`) está en `healthTools` de la imagen (o la imagen es de tipo `app`), si no `unhealthy`.
6. Con `-d` imprime el ID completo (64 hex). Evento `run:<name>`.

### 4.7 Dentro de un contenedor

Sesión interactiva (`run -it … sh`, `exec -it … sh`): el prompt cambia a `/ # ` (alpine/busybox), `root@<id12>:/# ` (debian/ubuntu) o `<user>@<id12>:/app$ ` si el usuario no es root. `exit` vuelve al host (y en `run -it` el contenedor sale con 0 y se borra si `--rm`).

Comandos dentro (también vía `exec NAME cmd` o como comando de `run`): `ls [ruta]`, `cat ruta`, `echo … [> fichero | >> fichero]`, `sh -c "…"`, `whoami`, `id`, `hostname`, `env`, `pwd`, `ps` (PID 1 = `process` de la imagen), `ping [-c N] host`, `curl`/`wget` a `http://host[:puerto]/`, `nslookup host`, `psql -U postgres -c "…"`, `pg_isready`, `apk add`/`apt-get install` (simulados, éxito), `sleep`, `exit`. Desconocido: `sh: foo: not found` (127).

**Sistema de ficheros:** una ruta se resuelve contra los montajes del contenedor (volumen → `volume.data`; bind → `~/lab`; tmpfs → memoria del contenedor), y si no, contra la capa escribible `container.fs` y después los `files` de la imagen. Escribir en un bind `:ro` o con `--read-only` fuera de tmpfs/volúmenes → `Read-only file system`.

**Red:** `ping`/`curl` a otro contenedor funciona si ambos comparten una red **de usuario** (por nombre o alias) o por IP en la misma red. `ping 8.8.8.8` funciona salvo con `--network none` (`ping: sendto: Network unreachable`). `curl` entre contenedores usa el **puerto interno**.

**psql** (imágenes con `psql: true`): soporta `CREATE TABLE nombre (…);`, `\dt` y `SELECT 1;`. Las tablas se guardan en el **almacén de `dataDir`**: si hay un volumen montado exactamente en `dataDir`, en ese volumen; si no, en la capa escribible del contenedor (y se pierden con `rm`). `\dt` lista tablas o `Did not find any relations.`.

### 4.8 `docker build`

1. Requiere el contexto (`.`). Sin él: `ERROR: "docker buildx build" requires exactly 1 argument.` Lee `Dockerfile` (o `-f`). Si no existe: `ERROR: failed to solve: failed to read dockerfile: open Dockerfile: no such file or directory`.
2. Parsea: continuaciones `\`, comentarios, instrucciones en mayúsculas o minúsculas. Instrucción desconocida → `ERROR: failed to solve: dockerfile parse error on line N: unknown instruction: XYZ`. Sustituye `${ARG}` con `--build-arg`/valores por defecto (los `ARG` previos al `FROM` solo valen en el `FROM`).
3. Etapas (`FROM x AS nombre`). `COPY --from=` debe referirse a una etapa anterior o a una imagen; si no: `ERROR: failed to solve: invalid from flag value builder: …`. Con `--target` se para en esa etapa.
4. `COPY`/`ADD` comprueban que los orígenes existen en el contexto (respetando `.dockerignore`), con globs (`package*.json`); si no: `ERROR: failed to solve: failed to compute cache key: failed to calculate checksum of ref …: "/server.js": not found`. Orígenes fuera del contexto (`../x`) → mismo error.
5. **Salida** estilo BuildKit: `[+] Building 6.2s (10/10) FINISHED`, `=> [internal] load build definition from Dockerfile`, `=> [internal] load .dockerignore`, `=> [internal] load build context` con `=> => transferring context: <tamaño>` (178 MB si `node_modules` no está ignorado; si no, unos KB), `=> [etapa n/N] INSTRUCCIÓN`, `=> CACHED [n/N] …`, `=> exporting to image`, `=> => naming to docker.io/library/api:1.0`.
6. **Caché:** clave = clave del paso anterior + instrucción + (para `COPY`/`ADD`) hash del contenido de los ficheros copiados. Si existe y no hay `--no-cache` → `CACHED` y evento `cache-hit:<instrucción>` (texto tal cual del Dockerfile, p. ej. `cache-hit:RUN npm ci --omit=dev`).
7. **Avisos** BuildKit al final: `CMD` o `ENTRYPOINT` en forma shell → `JSONArgsRecommended`; `ARG`/`ENV` cuyo nombre contenga `TOKEN|PASSWORD|SECRET|KEY` → `SecretsUsedInArgOrEnv`.
8. **Imagen resultante** (`kind: app`): `base` = imagen del `FROM` de la última etapa; `sizeMB` = tamaño de la base + suma de `buildCosts` de las instrucciones **de la última etapa** (`COPY . .` suma el tamaño del contexto copiado); `user` = último `USER` (o el de la base); `port` = último `EXPOSE`; `cmd`/`entrypoint`; `env`; `files` = ficheros copiados (con su ruta destino, p. ej. `/app/.env` si no se ignoró); `cves` = los de la base; `layers` para `history` (incluidos `ARG` con su valor); `groupWritable` = rutas tratadas con `chgrp -R 0` + `chmod -R g=u`; `secretMounts` = ids usados en `RUN --mount=type=secret` (si el build no recibe `--secret id=X` correspondiente, el paso falla con `ERROR: failed to solve: secret X not found`).
9. **Ejecución de una imagen `app`:** el proceso escucha en `env.PORT` si existe (del `-e` o del `ENV`), si no en su `port`. Si el CMD ejecuta `ping` → imprime 3 respuestas al destino y sale 0. `curl` al puerto publicado devuelve `{"status":"ok"}`. Si la imagen final no tiene shell y el CMD es forma shell → `exec: "/bin/sh": stat /bin/sh: no such file or directory`, exit 127.
10. Eventos: `build:<ref>` por cada tag.

### 4.9 Eventos (check `event`)

| Evento | Cuándo |
|---|---|
| `curl:<puerto>:ok` y `curl:<puerto>:ok:<primera línea del cuerpo>` | `curl` desde el host a un puerto publicado de un contenedor corriendo que responde HTTP |
| `curl:<puerto>:fail` | conexión rechazada (`curl: (7) Failed to connect to localhost port 8080 after 0 ms: Connection refused`) o respuesta no HTTP (`curl: (52) Empty reply from server`) |
| `ping:<origen>><destino>:ok|fail` | `ping` desde un contenedor (origen = nombre del contenedor) |
| `fs-write:volume:<vol>:<ruta-en-volumen>` / `fs-write:container:<nombre>:<ruta>` | escritura de un fichero |
| `fs-read:volume:<vol>:<ruta>:ok|miss` / `fs-read:container:<nombre>:<ruta>:ok|miss` | lectura (`cat`) |
| `psql:<contenedor>:create:<tabla>` / `psql:<contenedor>:found:<tabla>` / `psql:<contenedor>:missing:<tabla>` | `CREATE TABLE` / `\dt` (un `found` por cada tabla listada) |
| `whoami:<contenedor>:<usuario>` | `whoami` dentro de un contenedor |
| `trivy:<ref-sin-registro-ni-tag-latest>:critical=<n>` | `trivy image` (p. ej. `trivy:api:new:critical=0`) |
| `cache-hit:<instrucción>` | paso de build servido desde la caché |
| `build:<ref>` | imagen construida |
| `compose:up` / `compose:down` | fin correcto de esos comandos |
| `login:<registro>` / `push:<ref>` | login correcto / push correcto |
| `run:<nombre>` | contenedor creado |

### 4.10 Registros, push y buildx

- El registro de un ref es su primer segmento si contiene `.` o `:` o es `localhost` (`ghcr.io`), si no `docker.io`.
- `docker push` publica la plataforma de la imagen local (`pushed[].platforms = [image.platform]`).
- `buildx create --name X --use` crea y activa un builder (`docker-container`). `buildx build --platform a,b --push -t REF .` construye (misma lógica que 4.8) y publica `REF` con esas plataformas; requiere builder activo para más de una plataforma (si no: `ERROR: Multi-platform build is not supported for the docker driver. Switch to a different driver, or turn on the containerd image store, and try again.`) y login en el registro. `--load` con varias plataformas → error similar; con una, carga la imagen local.
- `buildx imagetools inspect REF` muestra `Name`, `MediaType: application/vnd.oci.image.index.v1+json`, `Digest` y una entrada `Platform:` por plataforma publicada.
- `image inspect -f '{{.Architecture}}'` → `amd64`/`arm64` según la plataforma local.

### 4.11 Docker Compose

- Fichero: `compose.yaml` (o `compose.yml`, `docker-compose.yml`), más `compose.override.yaml` si existe, o los `-f` indicados (fusión en orden). Parser YAML: usar una librería (`yaml`), no uno propio.
- Interpolación `${VAR}`, `${VAR:-def}` desde el entorno simulado y `.env` (el entorno gana).
- Proyecto = `lab` (nombre de la carpeta). Red `lab_default`; contenedores `lab-<servicio>-1` con alias `<servicio>`; volúmenes declarados → `lab_<nombre>`.
- Campos soportados por servicio: `image`, `build` (`.` o `{context, dockerfile}`), `ports`, `environment` (lista o mapa), `env_file`, `volumes`, `depends_on` (lista o mapa con `condition: service_started|service_healthy`), `healthcheck` (`test`, `interval`, `timeout`, `retries`), `restart`, `command`, `networks`, `user`. Errores de esquema: `validating compose.yaml: services.web additional property imagen not allowed`; YAML inválido: `yaml: line 3: mapping values are not allowed in this context`. `service_healthy` sin healthcheck: `dependency failed to start: container lab-db-1 has no healthcheck configured`.
- `up [-d] [--build]`: orden topológico por `depends_on`. Salida estilo v2: `[+] Running 4/4`, ` ✔ Network lab_default  Created`, ` ✔ Container lab-db-1  Healthy`, ` ✔ Container lab-api-1  Started`. Error de puerto: ` ✘ Container lab-web-1  Error` + `Error response from daemon: … Bind for 0.0.0.0:8080 failed: port is already allocated`. Idempotente: servicios sin cambios → `Running`; con cambios → `Recreated`.
- **Arranque de Postgres:** un contenedor con `startupDelay` no acepta conexiones hasta que pasa ese número de comandos del usuario desde su arranque. Si un servicio espera con `condition: service_healthy`, `up` simula la espera (`Waiting` → `Healthy`) y marca la BD lista. Con `depends_on` corto, la API arranca antes y falla con `errors.notReady` (exit 1, sin restart → `exited`); un `up -d` posterior la recrea y ya funciona.
- `down [-v]`, `ps`, `logs [-f] [servicio]` (prefijo `web-1  | `), `config` (YAML resuelto), `exec servicio cmd`, `stop`, `start`, `restart`, `pull`, `build`.

### 4.12 Trivy

`trivy image [--severity LIST] [--exit-code N] REF` imprime un resumen `REF (debian 12.8)` / `Total: N (HIGH: h, CRITICAL: c)` y una tabla corta con 3–5 CVE ficticios plausibles (`CVE-2024-XXXXX`, paquete, versión instalada, versión corregida) según `cves` de la imagen. Con `--exit-code 1` y hallazgos de la severidad pedida, sale con 1. Emite `trivy:<ref>:critical=<n>`.

### 4.13 Checks propios (`sim/checks.json`)

| Check | Forma | Verdadero si… |
|---|---|---|
| `container` | `{name, status?, image?, port?, network?, mount?, env?, user?, restart?, memory?, health?}` | existe un contenedor con ese nombre y cumple todo lo indicado. `status: "absent"` = no existe. `image` compara refs normalizadas (`hello-world` = `hello-world:latest`; ignora `docker.io/library/`). `port` = `"H:C"` publicado. `mount` = `"origen:destino"` (prefijo, ignora `:ro`; `./web` se compara normalizado). `env` = `"K"` (existe) o `"K=V"`. `memory` = `"256m"` (comparando bytes). `health` = estado actual. |
| `image` | `{ref, exists?=true, base?, user?, maxSizeMB?, noFile?}` | la imagen local existe (o no) y cumple: `base` del build, `user` efectivo, tamaño ≤ `maxSizeMB`, y que `noFile` **no** está entre sus ficheros. |
| `network` | `{name, exists?}` | |
| `volume` | `{name, exists?}` | |
| `count` | `{of: "containers"|"images"|"volumes", where?: {status?, image?, dangling?}, eq?|min?|max?}` | el número de objetos que cumplen `where` cumple la comparación. |
| `login` | `"ghcr.io"` | hay sesión en ese registro. |
| `pushed` | `{ref, platforms?}` | ese ref se ha publicado en esta sesión del lab (y con al menos esas plataformas). |

### 4.14 Tests obligatorios del plugin

1. **Golden test por lab:** para cada paso `lab` del contenido (lecciones y entrevistas): `createState(setup, files)` → aplicar `solutionFiles` → ejecutar `solution` línea a línea → todos los objetivos cumplidos (con latch). Además, en los labs `troubleshoot`, ningún objetivo debe estar cumplido en el estado inicial.
2. Tests unitarios de: parser de flags de `run`, parser de Dockerfile y caché, resolución DNS por red, permisos (UID/puertos), Compose (orden, healthy, interpolación), formato de tablas (`ps`, `images`).
3. Un test de no regresión de mensajes clave: los literales citados en el contenido (`port is already allocated`, `pull access denied`, `conflict: unable to remove repository reference`, `executable file not found in $PATH`, `getaddrinfo ENOTFOUND`…) aparecen tal cual.

---

## 5. Diagramas

SVG propios con la paleta de la app (fondo transparente, texto `#E6E8EE`, cajas `#181B23` con borde `#333846`, Docker `#4C9AFF`, acentos `#A3E635`). Se muestran en tarjetas de teoría con ancho máximo 720 px.

| Fichero | Lección | Muestra |
|---|---|---|
| `vm-vs-container.svg` | m1.l1 | Pila VM (hardware → hipervisor → SO invitado + app) frente a pila de contenedores (hardware → SO host/kernel → motor → apps). |
| `architecture.svg` | m1.l2 | CLI → API (`docker.sock`) → dockerd → containerd → runc → contenedor. |
| `image-vs-container.svg` | m1.l3 | Capas de solo lectura compartidas y una capa escribible por contenedor. |
| `image-name.svg` | m2.l1 | `ghcr.io / acme / pagos : 2.1.0` con cada parte etiquetada y los valores por defecto. |
| `layers-cow.svg` | m2.l3 | Capas, capa escribible y copy-on-write de un fichero. |
| `port-mapping.svg` | m3.l2 | Navegador → host:8080 → contenedor:80. |
| `container-states.svg` | m3.l3 | Máquina de estados created/running/paused/exited/removed con los comandos en las flechas. |
| `layer-cache.svg` | m4.l3 | Dockerfile bien ordenado: pasos CACHED y el primero que cambia invalida los siguientes. |
| `volumes.svg` | m5.l2 | Contenedor efímero frente a volumen que sobrevive; bind mount y tmpfs. |
| `network-drivers.svg` | m6.l1 | bridge (NAT, docker0), host y none. |
| `user-network-dns.svg` | m6.l2 | Red por defecto sin DNS frente a red de usuario con DNS 127.0.0.11. |
| `multi-stage.svg` | m8.l1 | Etapa build (compilador, 850 MB) → solo el binario → etapa final (25 MB). |
| `push-flow.svg` | m9.l2 | build → tag → login → push → registro → pull del clúster. |
| `openshift-uid.svg` | m9.l4 | UID aleatorio + GID 0 y permisos de grupo sobre `/app`. |

---

## 6. Logros de la unidad

En `achievements.json`: Primer contenedor · Cazador de puertos · Troubleshooter (3) · De guardia (8) · Artesano del Dockerfile · Guardián de los datos · Bien conectado · Director de orquesta · Imagen blindada · Listo para el pipeline · Junior preparado · Mid preparado · Capitán de contenedores.

## 7. Entrevistas

- **Junior** (`interview-junior.json`, 11 pasos): 4 abiertas, 5 rápidas, 2 labs (puertos al revés; BD sin volumen).
- **Mid** (`interview-mid.json`, 12 pasos): 5 abiertas, 5 rápidas, 2 labs (auditoría de seguridad; compose roto).
- Las preguntas abiertas (`interview`) solo están en estas dos entrevistas; las lecciones de la unidad no llevan ninguna.
- `passMark: 70`. Cada paso lleva `relatedLessons` para el informe de temas flojos.
