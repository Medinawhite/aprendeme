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

# 8. Ingress
d = D(720, 300, "Un controlador de Ingress reparte el tráfico de un dominio entre varios Services")
d.box(20, 110, 130, 64, "Navegador", "tienda.example.com", kind="panel", size=14)
d.box(230, 100, 190, 84, "Controlador", "lee los Ingress", kind="unit")
d.arrow(150, 142, 228, 142)
d.box(500, 40, 200, 56, "Service web", "→ sus Pods", kind="brand", size=14)
d.box(500, 188, 200, 56, "Service pedidos", "→ sus Pods", kind="brand", size=14)
d.arrow(420, 125, 498, 72); d.arrow(420, 159, 498, 212)
d.text(440, 80, "/", 14, INK, mono=True); d.text(436, 210, "/api", 14, INK, mono=True)
d.box(245, 16, 160, 44, "Ingress", kind="panel", mono=True, size=14, dash=True)
d.arrow(325, 60, 325, 98, dash=True, color=UNIT)
d.text(360, 284, "El Ingress son las reglas. Quien mueve el tráfico es el controlador.", 13, UNIT)
d.save_to(OUT, "ingress.svg")

# 9. Gateway API
d = D(720, 320, "Gateway API: GatewayClass, Gateway y HTTPRoute, y quién gestiona cada pieza")
for y, n, sub, who in [(24, "GatewayClass", "qué tecnología hay detrás", "La plataforma"), (112, "Gateway", "puertos y certificados", "Quien administra el clúster"), (200, "HTTPRoute", "dominios y rutas de una app", "Cada equipo")]:
    d.box(250, y, 220, 58, n, sub, kind="brand" if n == "HTTPRoute" else "unit", mono=True)
    d.text(230, y + 34, who, 13, INK2, anchor="end")
d.arrow(360, 110, 360, 84); d.arrow(360, 198, 360, 172)
d.text(372, 102, "gatewayClassName", 12, anchor="start", mono=True); d.text(372, 190, "parentRefs", 12, anchor="start", mono=True)
d.box(560, 186, 140, 42, "web-v1", kind="panel", mono=True, size=13); d.box(560, 240, 140, 42, "web-v2", kind="panel", mono=True, size=13)
d.arrow(470, 222, 558, 207, label="90", ly=204); d.arrow(470, 238, 558, 260, label="10", ly=266)
d.text(360, 308, "Cada flecha apunta a la pieza de la que depende.", 13, UNIT)
d.save_to(OUT, "gateway-api.svg")

# 10. RBAC
d = D(720, 280, "Un RoleBinding une a un sujeto con un Role, que tiene los permisos")
d.box(20, 44, 160, 52, "ana", "usuaria", kind="brand", mono=True)
d.box(20, 116, 160, 52, "ci", "ServiceAccount", kind="brand", mono=True)
d.box(270, 74, 170, 64, "RoleBinding", "a quién", kind="unit", mono=True, size=14)
d.box(530, 74, 170, 64, "Role", "qué se puede hacer", kind="unit", mono=True, size=14)
d.arrow(268, 94, 182, 72); d.arrow(268, 118, 182, 140); d.arrow(440, 106, 528, 106)
d.text(615, 166, "get, list, watch", 13, INK, mono=True); d.text(615, 188, "pods, services", 13, INK, mono=True)
d.line(250, 30, 250, 210, dash=True); d.text(258, 206, "namespace tienda: solo vale aquí", 12, anchor="start")
d.text(360, 262, "Sin binding no hay permiso. Y no existe forma de prohibir: solo de no dar.", 13, UNIT)
d.save_to(OUT, "rbac.svg")

# 11. NetworkPolicy
d = D(720, 290, "Una NetworkPolicy deja pasar a api hacia db y corta a web")
d.box(40, 40, 160, 60, "Pod api", "app=api", kind="brand")
d.box(40, 160, 160, 60, "Pod web", "app=web", kind="dim")
d.box(500, 100, 170, 64, "Pod db", "puerto 5432", kind="unit")
d.line(440, 30, 440, 232, UNIT, w=2, dash=True); d.text(440, 22, "NetworkPolicy", 13, UNIT, weight=600)
d.arrow(200, 70, 498, 120, color=OK); d.text(320, 72, "permitido", 12, OK)
d.arrow(200, 190, 434, 152, color=ERR); d.text(330, 196, "descartado en silencio", 12, ERR)
d.text(360, 272, "Sin política entra cualquiera. Con una, solo lo que permite.", 13, UNIT)
d.save_to(OUT, "network-policy.svg")

# 12. HPA
d = D(720, 290, "Bucle del HPA: mide, calcula y cambia el número de réplicas")
d.box(20, 40, 180, 64, "Métricas", "uso de CPU por Pod", kind="panel")
d.box(290, 40, 180, 64, "HPA", "compara con el objetivo", kind="unit", mono=True)
d.box(550, 40, 150, 64, "Deployment", "réplicas", kind="brand", mono=True, size=14)
d.arrow(200, 72, 288, 72); d.arrow(470, 72, 548, 72)
d.box(290, 170, 410, 44, "api   api   api   api", kind="dim", mono=True, size=14)
d.arrow(625, 104, 625, 168); d.arrow(288, 192, 110, 106)
d.text(380, 142, "2 réplicas × 120 % / 60 % = 4", 14, INK, mono=True)
d.text(360, 264, "Sin requests de CPU no hay porcentaje, y sin porcentaje no escala.", 13, UNIT)
d.save_to(OUT, "hpa-loop.svg")

# 13. Taints y affinity
d = D(720, 300, "Un taint repele Pods, una toleration permite entrar y una affinity atrae")
d.box(20, 36, 150, 50, "Pod web", "normal", kind="panel"); d.box(20, 116, 150, 50, "Pod informes", "con toleration", kind="brand", size=14); d.box(20, 196, 150, 50, "Pod cache", "con affinity", kind="unit", size=14)
d.box(470, 36, 230, 70, "Nodo reservado", "taint uso=informes", kind="warn"); d.box(470, 176, 230, 70, "Nodo normal", "label disco=ssd", kind="dim")
d.arrow(170, 56, 462, 62, color=ERR); d.text(320, 48, "rechazado", 12, ERR)
d.arrow(170, 134, 468, 92, color=OK); d.text(300, 100, "puede entrar", 12, OK)
d.arrow(170, 221, 468, 221, color=UNIT); d.text(320, 212, "prefiere ese nodo", 12, UNIT)
d.text(360, 284, "La toleration abre la puerta, pero no empuja. Para atraer hace falta affinity.", 13, UNIT)
d.save_to(OUT, "taints-affinity.svg")

# 14. Helm
d = D(720, 280, "Helm combina plantillas y valores, genera manifiestos y guarda una release")
d.box(20, 36, 160, 56, "templates/", "YAML con huecos", kind="unit", mono=True); d.box(20, 130, 160, 56, "values.yaml", "los valores", kind="brand", mono=True)
d.box(280, 80, 160, 64, "Manifiestos", "YAML normal", kind="panel"); d.box(540, 80, 160, 64, "Release", "revisión 1, 2, 3…", kind="ok")
d.arrow(180, 64, 278, 100); d.arrow(180, 158, 278, 124); d.arrow(440, 112, 538, 112)
d.text(489, 100, "install", 12, mono=True); d.text(489, 136, "upgrade", 12, mono=True)
d.text(360, 200, "helm template enseña hasta aquí", 12); d.line(360, 148, 360, 186, dash=True)
d.text(360, 256, "Misma plantilla, otros valores: otro entorno. Y cada cambio deja una revisión.", 13, UNIT)
d.save_to(OUT, "helm-render.svg")

# 15. GitOps
d = D(720, 280, "GitOps: un agente dentro del clúster compara con Git y corrige las diferencias")
d.box(20, 80, 150, 64, "Git", "lo que debe haber", kind="brand", mono=True); d.box(290, 80, 160, 64, "Agente", "Argo CD", kind="unit"); d.box(550, 80, 150, 64, "Clúster", "lo que hay", kind="panel")
d.arrow(288, 98, 172, 98, label="lee", ly=90); d.arrow(450, 98, 548, 98, label="aplica", ly=90); d.arrow(548, 128, 452, 128, label="compara", ly=148)
d.box(20, 196, 150, 40, "commit", kind="dim", mono=True, size=13); d.arrow(95, 194, 95, 146)
d.box(550, 196, 150, 40, "cambio a mano", kind="err", size=13); d.arrow(625, 194, 625, 146, color=ERR)
d.text(370, 222, "se deshace", 13, ERR)
d.text(360, 266, "Nadie entra al clúster: se cambia Git y el agente hace el resto.", 13, UNIT)
d.save_to(OUT, "gitops-loop.svg")

# 16. Capas de OpenShift
d = D(720, 330, "OpenShift es Kubernetes más seguridad, entrada, construcción de imágenes y consola")
d.box(40, 250, 640, 50, "Nodos con RHCOS, gestionados por el propio clúster", kind="dim", size=14)
d.box(40, 186, 640, 54, "Kubernetes", "el mismo API: Pods, Deployments, Services…", kind="panel")
for i, (n, s) in enumerate([("Seguridad", "SCC, usuarios"), ("Entrada", "Routes, router"), ("Imágenes", "registro, builds"), ("Operators", "OperatorHub")]):
    d.box(40 + i * 163, 106, 151, 64, n, s, kind="unit")
d.box(40, 30, 314, 60, "Consola web", "todo con ratón", kind="brand"); d.box(366, 30, 314, 60, "oc", "kubectl y algo más", kind="brand", mono=True)
d.text(360, 322, "Lo que sabes de Kubernetes vale igual. OpenShift decide lo demás por ti.", 13, UNIT)
d.save_to(OUT, "openshift-layers.svg")

# 17. Route
d = D(720, 260, "Camino de una petición: DNS comodín, router, Service y Pods")
for x, w, n, s, k in [(16, 168, "DNS comodín", "*.apps.lab.example.com", "panel"), (232, 130, "Router", "HAProxy", "unit"), (412, 130, "Service", "web", "panel"), (590, 114, "Pods", "app=web", "brand")]:
    d.box(x, 96, w, 64, n, s, kind=k)
d.arrow(184, 128, 230, 128); d.arrow(362, 128, 410, 128); d.arrow(542, 128, 588, 128)
d.box(232, 20, 130, 42, "Route", kind="unit", mono=True, size=14, dash=True); d.arrow(297, 62, 297, 94, dash=True, color=UNIT)
d.text(100, 186, "todo lo que acabe así", 12); d.text(100, 202, "llega al router", 12)
d.text(360, 240, "El router ya viene instalado: crear la Route es todo lo que haces tú.", 13, UNIT)
d.save_to(OUT, "route-flow.svg")

# 18. SCC
d = D(720, 290, "La SCC asigna al Pod un UID del rango del Project, siempre con el grupo 0")
d.box(20, 40, 170, 64, "Project tienda", "rango 1000650000…", kind="panel"); d.box(270, 40, 180, 64, "SCC", "restricted-v2", kind="unit", mono=True); d.box(530, 40, 170, 64, "Pod", "admitido", kind="brand")
d.arrow(190, 72, 268, 72); d.arrow(450, 72, 528, 72)
d.box(270, 150, 430, 46, "uid=1000650000   gid=0(root)", kind="dim", mono=True, size=14); d.arrow(615, 104, 615, 148)
d.text(250, 178, "dentro del contenedor", 12, anchor="end")
d.text(360, 230, "El UID no existe en la imagen. El grupo 0, sí.", 14, INK)
d.text(360, 268, "Por eso las carpetas donde escribe la app tienen que ser del grupo 0.", 13, UNIT)
d.save_to(OUT, "scc-uid.svg")

# 19. TLS en Routes
d = D(720, 310, "Dónde se descifra el tráfico en las Routes edge, passthrough y reencrypt")
d.text(290, 28, "cliente → router", 13, INK2); d.text(540, 28, "router → Pod", 13, INK2)
for y, n, a, b in [(44, "edge", 1, 0), (124, "passthrough", 1, 1), (204, "reencrypt", 1, 1)]:
    d.box(20, y, 150, 50, n, kind="unit", mono=True, size=14)
    d.arrow(190, y + 25, 382, y + 25, color=OK, w=3); d.text(286, y + 16, "cifrado", 12, OK)
    d.box(390, y, 50, 50, "", kind="panel" if n != "passthrough" else "dim")
    d.text(415, y + 30, {"edge": "abre", "passthrough": "pasa", "reencrypt": "abre"}[n], 12, INK)
    d.arrow(448, y + 25, 640, y + 25, color=OK if b else WARN, w=3); d.text(544, y + 16, "cifrado" if b else "sin cifrar", 12, OK if b else WARN)
    d.box(648, y, 54, 50, "Pod", kind="brand", size=13)
d.text(360, 292, "edge es lo habitual. Los otros dos, si el tráfico interno también va cifrado.", 13, UNIT)
d.save_to(OUT, "route-tls.svg")

# 20. S2I
d = D(720, 280, "Source-to-Image: código más imagen constructora dan una imagen lista para desplegar")
d.box(20, 36, 160, 56, "Código", "repositorio Git", kind="brand"); d.box(20, 130, 160, 56, "Constructora", "nodejs-20", kind="panel")
d.box(250, 80, 130, 64, "Build", "BuildConfig", kind="unit"); d.box(430, 80, 130, 64, "ImageStream", "api:latest", kind="unit", size=14); d.box(606, 80, 100, 64, "Pods", "api", kind="brand")
d.arrow(180, 64, 248, 98); d.arrow(180, 158, 248, 126); d.arrow(380, 112, 428, 112); d.arrow(560, 112, 604, 112)
d.text(360, 206, "No hay Dockerfile: la constructora sabe compilar y arrancar ese lenguaje.", 13, INK)
d.text(360, 252, "Cuando cambia el tag, el despliegue se actualiza.", 13, UNIT)
d.save_to(OUT, "s2i-build.svg")

# 21. Operator
d = D(720, 290, "Un Operator observa un recurso propio y gestiona lo que hace falta para cumplirlo")
d.box(20, 90, 180, 70, "BaseDatos", "«3 copias, versión 16»", kind="brand", mono=True, size=14); d.box(280, 90, 160, 70, "Operator", "observa y corrige", kind="unit")
for i, n in enumerate(["StatefulSet", "Services", "Secrets", "copias de seguridad"]):
    d.box(530, 24 + i * 56, 170, 42, n, kind="panel", size=13, mono=i < 3); d.arrow(440, 125, 528, 45 + i * 56)
d.arrow(278, 125, 202, 125)
d.text(110, 184, "lo escribes tú", 12); d.text(360, 184, "un Pod más del clúster", 12)
d.text(330, 274, "Tú dices qué quieres. El Operator sabe cómo, como lo sabría un administrador.", 13, UNIT)
d.save_to(OUT, "operator-loop.svg")
