"""Genera los diagramas de la unidad Docker. Ejecutar desde la raíz: python3 tools/diagrams/docker_diagrams.py"""
import os, sys
sys.path.insert(0, os.path.dirname(__file__))
from svgkit import *
OUT = os.path.join(os.path.dirname(__file__), "..", "..", "content", "units", "docker", "diagrams")

# 1. VM vs contenedor
d = D(720, 380, "Máquinas virtuales frente a contenedores")
d.text(175, 28, "Máquinas virtuales", 16, INK, weight=700); d.text(545, 28, "Contenedores", 16, INK, weight=700)
for i, x in enumerate([30, 180]):
    d.box(x, 50, 140, 44, f"App {'AB'[i]}", kind="brand")
    d.box(x, 100, 140, 40, "Bins / libs", kind="panel", size=13)
    d.box(x, 146, 140, 54, "SO invitado", "kernel propio", kind="warn")
d.box(30, 210, 290, 46, "Hipervisor", kind="panel")
d.box(30, 264, 290, 46, "SO host", kind="dim")
d.box(30, 318, 290, 46, "Hardware", kind="dim")
for i, x in enumerate([400, 500, 600]):
    d.box(x, 120, 90, 44, f"App {'ABC'[i]}", kind="brand", size=14)
    d.box(x, 170, 90, 40, "libs", kind="panel", size=13)
d.box(400, 220, 290, 36, "Motor de contenedores", kind="docker", size=14)
d.box(400, 264, 290, 46, "SO host · kernel compartido", kind="docker")
d.box(400, 318, 290, 46, "Hardware", kind="dim")
d.text(545, 80, "Sin SO invitado: procesos aislados", 13, BRAND)
d.text(545, 100, "con namespaces y cgroups", 13, BRAND)
d.save_to(OUT, "vm-vs-container.svg")

# 2. Arquitectura
d = D(720, 330, "Arquitectura de Docker: CLI, dockerd, containerd y runc")
d.box(20, 60, 130, 60, "docker", "CLI (cliente)", kind="panel", mono=True)
d.box(200, 60, 140, 60, "dockerd", "daemon · API REST", kind="docker", mono=True)
d.box(390, 60, 140, 60, "containerd", "ciclo de vida", kind="docker", mono=True)
d.box(580, 60, 120, 60, "runc", "runtime OCI", kind="docker", mono=True)
d.arrow(150, 90, 198, 90, label="API", ly=80)
d.arrow(340, 90, 388, 90); d.arrow(530, 90, 578, 90)
d.text(175, 150, "/var/run/docker.sock", 12, WARN, mono=True)
d.arrow(640, 120, 640, 196, label="crea el proceso", lx=640, ly=165)
d.box(540, 200, 160, 64, "Contenedor", "namespaces + cgroups", kind="brand")
d.box(200, 200, 140, 64, "Imágenes, redes,", "volúmenes", kind="panel", size=14)
d.arrow(270, 120, 270, 198, dash=True, color=INK2)
d.box(20, 200, 130, 64, "Registro", "Docker Hub, GHCR…", kind="dim")
d.arrow(200, 232, 152, 232, label="pull", ly=222)
d.text(360, 305, "La CLI solo habla con la API. Kubernetes usa containerd/runc sin dockerd.", 13)
d.save_to(OUT, "architecture.svg")

# 3. Imagen vs contenedor
d = D(720, 330, "Imagen (capas de solo lectura) frente a contenedores (capa escribible propia)")
labels = ["FROM node:20-alpine", "COPY package*.json", "RUN npm ci", "COPY . ."]
for i, l in enumerate(reversed(labels)):
    d.box(230, 150 + i * 40, 260, 34, l, kind="docker", mono=True, size=13, r=6)
d.text(360, 330 - 10, "Imagen api:1.0 · solo lectura · compartida", 13, DOCKER)
for i, (x, n) in enumerate([(40, "api-1"), (260, "api-2"), (480, "api-3")]):
    d.box(x, 40, 200, 50, f"Capa escribible", n, kind="brand", size=14)
    d.arrow(x + 100, 92, 360 + (i - 1) * 60, 146, color=BRAND)
d.text(360, 24, "Tres contenedores, una sola imagen", 14, INK, weight=600)
d.save_to(OUT, "image-vs-container.svg")

# 4. Nombre de imagen
d = D(720, 260, "Anatomía de un nombre de imagen")
parts = [("ghcr.io", "registro", "por defecto: docker.io", 30, 150), ("/", None, None, 180, 20), ("acme", "namespace", "Docker Hub oficial: library", 200, 140),
         ("/", None, None, 340, 20), ("pagos", "repositorio", None, 360, 140), (":", None, None, 500, 20), ("2.1.0", "tag", "por defecto: latest", 520, 170)]
for txt, lab, dflt, x, w in parts:
    if lab:
        d.box(x, 60, w, 64, txt, kind="docker", mono=True, size=22)
        d.text(x + w / 2, 152, lab, 14, INK, weight=600)
        if dflt: d.text(x + w / 2, 174, dflt, 12)
    else:
        d.text(x + w / 2, 101, txt, 26, INK2, mono=True)
d.text(360, 228, "nginx  =  docker.io/library/nginx:latest", 15, BRAND, mono=True)
d.save_to(OUT, "image-name.svg")

# 5. Capas y copy-on-write
d = D(720, 340, "Capas de imagen, capa escribible y copy-on-write")
d.box(140, 40, 300, 46, "Capa escribible del contenedor", kind="brand", size=14)
d.box(140, 100, 300, 40, "Capa 3 · COPY . .", kind="docker", mono=True, size=13, r=6)
d.box(140, 146, 300, 40, "Capa 2 · RUN npm ci", kind="docker", mono=True, size=13, r=6)
d.box(140, 192, 300, 40, "Capa 1 · FROM node:20-alpine", kind="docker", mono=True, size=13, r=6)
d.text(290, 258, "Solo lectura · overlay2 las une en un único sistema de ficheros", 12, DOCKER)
d.box(500, 150, 190, 44, "config.json", "original (capa 2)", kind="dim", mono=True, size=13)
d.box(500, 44, 190, 44, "config.json", "copia modificada", kind="ok", mono=True, size=13)
d.arrow(595, 148, 595, 92, color=OK, label="1. se copia arriba", lx=600, ly=125)
d.text(595, 222, "2. se modifica la copia;", 12, INK2)
d.text(595, 240, "la capa original no cambia", 12, INK2)
d.text(360, 300, "Borrar un fichero en una capa superior solo lo oculta: sigue pesando en la inferior.", 13, WARN)
d.save_to(OUT, "layers-cow.svg")

# 6. Port mapping
d = D(720, 290, "Publicación de puertos: -p 8080:80")
d.box(20, 110, 150, 64, "Navegador", "localhost:8080", kind="panel")
d.line(220, 40, 220, 250, BORDER); d.line(220, 40, 700, 40, BORDER); d.line(700, 40, 700, 250, BORDER); d.line(220, 250, 700, 250, BORDER)
d.text(460, 30, "Host", 13, INK2)
d.box(240, 110, 120, 64, ":8080", "puerto del host", kind="warn", mono=True, size=18)
d.box(430, 70, 250, 150, "", kind="docker")
d.text(555, 96, "Contenedor web", 14, INK, weight=600)
d.box(470, 120, 170, 64, ":80", "nginx escucha aquí", kind="brand", mono=True, size=18)
d.arrow(170, 142, 238, 142)
d.arrow(360, 142, 468, 152, label="NAT / proxy", ly=134)
d.text(460, 276, "-p HOST:CONTENEDOR   ·   sin -p solo se llega desde la red de Docker", 13, INK, mono=True)
d.save_to(OUT, "port-mapping.svg")

# 7. Estados
d = D(720, 330, "Estados de un contenedor")
d.box(30, 130, 120, 50, "created", kind="panel", mono=True)
d.box(250, 130, 120, 50, "running", kind="ok", mono=True)
d.box(480, 130, 120, 50, "exited", kind="warn", mono=True)
d.box(250, 250, 120, 50, "paused", kind="dim", mono=True)
d.box(560, 250, 140, 50, "(borrado)", kind="err", mono=True, dash=True)
d.arrow(150, 155, 248, 155, label="start", ly=145)
d.arrow(370, 145, 478, 145)
d.text(424, 110, "stop · kill · fin del PID 1", 12)
d.arrow(478, 168, 372, 168, label="start · restart", ly=186)
d.arrow(300, 180, 300, 248, label="pause", lx=272, ly=220); d.arrow(320, 248, 320, 182, label="unpause", lx=356, ly=220)
d.arrow(560, 180, 610, 248, label="rm", lx=605, ly=212)
d.text(330, 56, "docker run = create + start", 13, BRAND, mono=True)
d.text(90, 110, "docker create", 13, INK2, mono=True)
d.text(150, 310, "rm -f mata y borra en un paso", 12)
d.save_to(OUT, "container-states.svg")

# 8. Caché de capas
d = D(720, 360, "Caché de capas: lo que cambia poco, arriba")
steps = [("FROM node:20-alpine", True), ("WORKDIR /app", True), ("COPY package*.json ./", True), ("RUN npm ci", True), ("COPY . .", False), ("CMD [\"node\",\"server.js\"]", False)]
for i, (s, cached) in enumerate(steps):
    y = 40 + i * 48
    d.box(40, y, 330, 38, s, kind="ok" if cached else "warn", mono=True, size=13, r=6)
    d.text(400, y + 24, "CACHED" if cached else ("cambió server.js → se rehace" if i == 4 else "se rehace"), 13, OK if cached else WARN, anchor="start", mono=True)
d.arrow(20, 40, 20, 330, color=INK2)
d.text(14, 352, "orden", 11, INK2, anchor="start")
d.text(560, 336, "Cada cambio invalida su capa y todas las de debajo.", 12, INK2)
d.save_to(OUT, "layer-cache.svg")

# 9. Volúmenes
d = D(720, 330, "Volúmenes, bind mounts y tmpfs")
d.box(30, 40, 200, 70, "Contenedor db (v1)", "docker rm → desaparece", kind="err", dash=True, size=14)
d.box(260, 40, 200, 70, "Contenedor db (v2)", "nuevo, mismo volumen", kind="ok", size=14)
d.box(120, 190, 250, 70, "Volumen pgdata", "/var/lib/docker/volumes/pgdata", kind="docker", size=15)
d.arrow(130, 112, 200, 188, dash=True, color=ERR); d.arrow(360, 112, 300, 188, color=OK)
d.text(245, 290, "Los datos viven en el volumen, no en el contenedor", 13, DOCKER)
d.box(500, 40, 200, 70, "Bind mount", "./web → /usr/share/nginx/html", kind="panel", size=14)
d.box(500, 130, 200, 70, "tmpfs", "en memoria, no persiste", kind="dim", size=14)
d.box(500, 220, 200, 70, "Volumen con nombre", "gestionado por Docker", kind="docker", size=14)
d.text(600, 315, "-v ./ruta  ·  --tmpfs  ·  -v nombre", 12, INK2, mono=True)
d.save_to(OUT, "volumes.svg")

# 10. Drivers de red
d = D(720, 330, "Drivers de red: bridge, host y none")
for x, t in [(20, "bridge (por defecto)"), (260, "host"), (500, "none")]:
    d.text(x + 100, 30, t, 15, INK, weight=700)
d.box(20, 50, 200, 150, "", kind="docker")
d.box(40, 70, 70, 40, "c1", kind="brand", mono=True, size=13); d.box(130, 70, 70, 40, "c2", kind="brand", mono=True, size=13)
d.box(40, 140, 160, 40, "docker0 · 172.17.0.0/16", kind="panel", mono=True, size=11)
d.arrow(75, 112, 100, 138); d.arrow(165, 112, 140, 138)
d.arrow(120, 200, 120, 250, label="NAT + -p", lx=165, ly=230)
d.box(40, 252, 160, 40, "eth0 del host", kind="dim", mono=True, size=13)
d.box(260, 50, 200, 150, "", kind="warn")
d.box(300, 100, 120, 44, "contenedor", kind="brand", mono=True, size=13)
d.text(360, 175, "usa la pila de red del host", 12, INK2)
d.arrow(360, 200, 360, 250); d.box(280, 252, 160, 40, "eth0 del host", kind="dim", mono=True, size=13)
d.text(360, 314, "sin aislamiento · sin -p", 12, WARN)
d.box(500, 50, 200, 150, "", kind="dim")
d.box(540, 100, 120, 44, "contenedor", kind="brand", mono=True, size=13)
d.text(600, 175, "solo loopback (lo)", 12, INK2)
d.text(600, 240, "sin red", 14, ERR, weight=600)
d.save_to(OUT, "network-drivers.svg")

# 11. Redes de usuario y DNS
d = D(720, 330, "Red bridge por defecto frente a red de usuario con DNS")
d.box(20, 40, 320, 230, "", kind="dim")
d.text(180, 64, "Red bridge por defecto", 14, INK, weight=600)
d.box(50, 110, 100, 44, "api", kind="panel", mono=True); d.box(210, 110, 100, 44, "db", kind="panel", mono=True)
d.arrow(150, 132, 208, 132, color=ERR)
d.text(180, 190, "ping db → bad address", 13, ERR, mono=True)
d.text(180, 212, "solo por IP", 12)
d.box(380, 40, 320, 230, "", kind="docker")
d.text(540, 64, "Red app-net (de usuario)", 14, INK, weight=600)
d.box(410, 110, 100, 44, "api", kind="brand", mono=True); d.box(570, 110, 100, 44, "db", kind="brand", mono=True)
d.arrow(510, 132, 568, 132, color=OK)
d.box(450, 190, 180, 44, "DNS 127.0.0.11", kind="panel", mono=True, size=13)
d.arrow(460, 156, 500, 188, dash=True, color=INK2)
d.text(540, 254, "ping db → 172.18.0.3", 13, OK, mono=True)
d.text(360, 310, "docker network create app-net   ·   --network app-net", 13, INK, mono=True)
d.save_to(OUT, "user-network-dns.svg")

# 12. Multi-stage
d = D(720, 300, "Multi-stage build")
d.box(20, 50, 280, 190, "", kind="dim")
d.text(160, 76, "Etapa build · golang:1.22", 14, INK, weight=600)
for i, s in enumerate(["compilador Go", "código fuente", "dependencias", "binario saludos"]):
    d.box(50, 92 + i * 36, 220, 30, s, kind="brand" if i == 3 else "panel", size=13, r=6)
d.text(160, 266, "≈ 850 MB · se descarta", 13, ERR)
d.arrow(300, 225, 418, 160, color=BRAND)
d.text(360, 292, "COPY --from=build", 13, BRAND, mono=True)
d.box(420, 80, 280, 160, "", kind="docker")
d.text(560, 106, "Etapa final · distroless", 14, INK, weight=600)
d.box(450, 126, 220, 30, "binario saludos", kind="brand", size=13, r=6)
d.box(450, 166, 220, 30, "certificados, tzdata", kind="panel", size=13, r=6)
d.text(560, 266, "≈ 25 MB · es la imagen", 13, OK)
d.save_to(OUT, "multi-stage.svg")

# 13. Push flow
d = D(720, 290, "Del build al registro y al clúster")
xs = [20, 160, 300, 440]
for (x, t, s) in zip(xs, ["build", "tag", "login", "push"], ["api:local", "nombre del registro", "token por stdin", "sube las capas"]):
    d.box(x, 60, 120, 64, t, s, kind="panel", mono=True)
for a, b in zip(xs, xs[1:]):
    d.arrow(a + 120, 92, b - 2, 92)
d.box(590, 52, 120, 80, "Registro", "ghcr.io", kind="docker")
d.arrow(560, 92, 588, 92)
d.box(590, 196, 120, 64, "Clúster", "pull por tag/digest", kind="brand")
d.arrow(650, 134, 650, 194)
d.text(290, 180, "En CI: tag con SHA del commit + semver en releases", 13)
d.text(290, 202, "y el token del propio CI (GITHUB_TOKEN)", 13)
d.save_to(OUT, "push-flow.svg")

# 14. OpenShift UID
d = D(720, 320, "OpenShift: UID arbitrario y grupo 0")
d.box(20, 50, 300, 90, "Dockerfile", "USER 1001", kind="panel")
d.arrow(320, 95, 398, 95)
d.text(360, 36, "OpenShift lo ignora", 12)
d.box(400, 50, 300, 90, "uid=1000650000 gid=0", "UID aleatorio del proyecto", kind="warn", mono=True, size=14)
d.box(20, 180, 300, 100, "/app  root:root  755", "el UID aleatorio no puede escribir", kind="err", mono=True, size=14)
d.box(400, 180, 300, 100, "/app  root:0  775 (g=u)", "el grupo 0 escribe → funciona", kind="ok", mono=True, size=14)
d.arrow(320, 230, 398, 230)
d.text(360, 166, "chgrp -R 0 /app · chmod -R g=u /app", 12, BRAND, mono=True)
d.text(360, 308, "Y escucha en puertos > 1024 (8080), nunca en el 80.", 13, INK)
d.save_to(OUT, "openshift-uid.svg")
print("diagramas:", len(os.listdir(OUT)))
