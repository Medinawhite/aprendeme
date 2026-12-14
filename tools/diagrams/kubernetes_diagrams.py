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
