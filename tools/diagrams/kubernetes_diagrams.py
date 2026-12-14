"""Genera los diagramas de la unidad Kubernetes. Ejecutar desde la raíz: python3 tools/diagrams/kubernetes_diagrams.py"""
import os, sys
sys.path.insert(0, os.path.dirname(__file__))
from svgkit import *
OUT = os.path.join(os.path.dirname(__file__), "..", "..", "content", "units", "kubernetes", "diagrams")
UNIT = "#A78BFA"
STYLE["unit"] = ("#251F3D", UNIT, INK)

# 1. Arquitectura del clúster
d = D(720, 390, "Arquitectura de un clúster: plano de control y nodos de trabajo")
d.box(20, 98, 110, 60, "kubectl", "tú", kind="brand", mono=True)
d.line(180, 34, 700, 34); d.line(180, 34, 180, 224); d.line(700, 34, 700, 224); d.line(180, 224, 700, 224)
d.text(182, 24, "Plano de control", 14, INK, anchor="start", weight=600)
d.box(210, 98, 150, 60, "API server", "única entrada", kind="unit")
d.box(500, 46, 180, 50, "etcd", "guarda el estado", kind="panel", mono=True)
d.box(500, 104, 180, 50, "scheduler", "elige nodo", kind="panel")
d.box(500, 162, 180, 50, "controller manager", "reconcilia", kind="panel", size=14)
d.arrow(130, 128, 208, 128)
d.arrow(360, 114, 498, 74)
d.arrow(498, 129, 362, 129)
d.arrow(498, 186, 362, 146)
for x, n in [(180, "Nodo worker-1"), (450, "Nodo worker-2")]:
    d.box(x, 278, 250, 74, "", kind="dim")
    d.text(x + 248, 270, n, 13, INK, anchor="end", weight=600)
    d.box(x + 12, 294, 72, 42, "kubelet", kind="unit", size=13)
    d.box(x + 92, 294, 66, 42, "runtime", kind="panel", size=13)
    d.box(x + 166, 294, 72, 42, "Pods", kind="brand", size=13)
d.arrow(228, 292, 262, 160)
d.arrow(492, 292, 336, 160)
d.text(440, 380, "Todos observan el API server. Solo él habla con etcd.", 13, UNIT)
d.save_to(OUT, "cluster-architecture.svg")

# 2. Deployment → ReplicaSet → Pods
d = D(720, 320, "Un Deployment crea ReplicaSets y cada ReplicaSet mantiene sus Pods")
d.box(260, 20, 200, 58, "Deployment web", "versiones", kind="unit")
d.box(60, 130, 220, 58, "ReplicaSet web-7c5d", "versión 1 · 0 copias", kind="dim", size=14)
d.box(440, 130, 220, 58, "ReplicaSet web-9f8b", "versión 2 · 3 copias", kind="unit", size=14)
d.arrow(330, 78, 200, 128, dash=True)
d.arrow(390, 78, 520, 128)
for i, x in enumerate([390, 500, 610]):
    d.box(x, 236, 90, 44, "Pod", kind="brand", size=14)
    d.arrow(550, 188, x + 45, 234)
d.text(170, 220, "se queda a 0 por si", 13)
d.text(170, 238, "hay que volver atrás", 13)
d.text(360, 308, "El Deployment gestiona versiones. El ReplicaSet cuenta copias.", 13, UNIT)
d.save_to(OUT, "deployment-rs-pod.svg")

# 3. Rolling update
d = D(720, 300, "Actualización progresiva: los Pods viejos se retiran cuando los nuevos están listos")
steps = [("Antes", "vvv", ""), ("Arranca uno nuevo", "vvv", "c"), ("Listo: sale uno viejo", "vv", "n"), ("Se repite", "v", "nn"), ("Terminado", "", "nnn")]
for i, (t, old, new) in enumerate(steps):
    y = 30 + i * 46
    d.text(20, y + 22, f"{i + 1}. {t}", 14, INK, anchor="start")
    x = 250
    for _ in old:
        d.box(x, y, 92, 34, "v1", kind="dim", mono=True, size=14, r=8); x += 104
    for c in new:
        d.box(x, y, 92, 34, "v2" if c == "n" else "v2 …", kind="brand" if c == "n" else "warn", mono=True, size=14, r=8); x += 104
d.text(360, 284, "Nunca hay menos de 3 atendiendo. «v2 …» todavía no recibe tráfico.", 13, UNIT)
d.save_to(OUT, "rolling-update.svg")

# 4. Service ClusterIP
d = D(720, 300, "Un Service da una dirección estable y reparte entre los Pods de su selector")
d.box(20, 110, 130, 60, "Pod web", "cliente", kind="panel")
d.box(260, 100, 180, 80, "Service api", "IP fija · puerto 80", kind="unit")
d.text(350, 206, "selector: app=api", 13, UNIT, mono=True)
d.arrow(150, 140, 258, 140, label="http://api", ly=130)
for y, ip, k, s in [(24, "Pod api", "brand", "10.1.0.7:3000"), (110, "Pod api", "brand", "10.1.1.4:3000"), (196, "Pod web", "dim", "app=web: no coincide")]:
    d.box(540, y, 160, 60, ip, s, kind=k)
d.arrow(440, 126, 538, 58)
d.arrow(440, 140, 538, 140)
d.text(360, 284, "Los Pods cambian de IP. El nombre y la IP del Service, no.", 13, UNIT)
d.save_to(OUT, "service-clusterip.svg")

# 5. Estados de un Pod
d = D(720, 330, "Fases de un Pod y motivos por los que se queda parado")
d.box(20, 40, 130, 54, "Pending", "sin arrancar", kind="warn", mono=True)
d.box(290, 40, 130, 54, "Running", "proceso en marcha", kind="ok", mono=True)
d.box(560, 20, 140, 48, "Succeeded", "terminó bien", kind="panel", mono=True, size=14)
d.box(560, 84, 140, 48, "Failed", "terminó mal", kind="err", mono=True, size=14)
d.arrow(150, 67, 288, 67, label="arranca", ly=57)
d.arrow(420, 60, 558, 44)
d.arrow(420, 74, 558, 106)
d.text(85, 150, "No ha arrancado", 13, WARN, weight=600)
for i, t in enumerate(["FailedScheduling", "ImagePullBackOff", "CreateContainer…Error", "Init:0/1"]):
    d.text(85, 176 + i * 22, t, 12, INK, mono=True)
d.text(85, 276, "→ mira los eventos", 13, WARN)
d.line(85, 96, 85, 132, WARN, dash=True)
d.text(355, 150, "Arranca y muere", 13, ERR, weight=600)
for i, t in enumerate(["CrashLoopBackOff", "OOMKilled"]):
    d.text(355, 176 + i * 22, t, 12, INK, mono=True)
d.text(355, 232, "→ logs --previous y describe", 13, ERR)
d.line(355, 96, 355, 132, ERR, dash=True)
d.text(360, 316, "La primera pregunta: ¿ha llegado a arrancar?", 13, UNIT)
d.save_to(OUT, "pod-states.svg")

# 6. Probes
d = D(720, 300, "Startup, readiness y liveness: cuándo actúa cada una y qué hace si falla")
d.box(20, 100, 180, 64, "Startup", "¿has arrancado?", kind="warn")
d.box(290, 30, 180, 64, "Readiness", "¿puedes atender?", kind="unit")
d.box(290, 170, 180, 64, "Liveness", "¿sigues vivo?", kind="unit")
d.arrow(200, 120, 288, 70)
d.arrow(200, 144, 288, 194)
d.text(215, 82, "cuando pasa", 12)
d.box(550, 30, 150, 64, "Sin tráfico", "sigue vivo", kind="panel")
d.box(550, 170, 150, 64, "Reinicio", "del contenedor", kind="err")
d.arrow(470, 62, 548, 62, label="falla", ly=52, color=ERR)
d.arrow(470, 202, 548, 202, label="falla", ly=192, color=ERR)
d.text(360, 284, "Readiness protege a los usuarios. Liveness recupera apps bloqueadas.", 13, UNIT)
d.save_to(OUT, "probes.svg")

# 7. Pod → PVC → StorageClass → PV
d = D(720, 310, "Un Pod usa un PVC, la StorageClass crea el PV y los dos quedan unidos")
d.box(20, 40, 150, 64, "Pod", "monta el volumen", kind="panel")
d.box(270, 40, 180, 64, "PVC", "«quiero 5 Gi»", kind="brand")
d.box(550, 40, 150, 64, "PV", "el disco", kind="unit")
d.box(270, 186, 180, 64, "StorageClass", "la receta", kind="unit")
d.arrow(170, 72, 268, 72, label="claimName", ly=62)
d.arrow(450, 72, 548, 72, label="Bound", ly=62)
d.arrow(360, 104, 360, 184)
d.text(350, 150, "¿quién lo crea?", 12, anchor="end")
d.arrow(450, 210, 610, 106)
d.text(560, 190, "fabrica el disco", 12, anchor="start")
d.text(95, 132, "lo escribe quien", 12); d.text(95, 148, "despliega la app", 12)
d.text(360, 292, "Si se borra el Pod, el PVC y su disco se quedan.", 13, UNIT)
d.save_to(OUT, "pvc-flow.svg")
