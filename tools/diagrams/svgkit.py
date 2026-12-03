"""svgkit: utilidades para dibujar diagramas SVG con la paleta de Aprendeme.

Uso:
    from svgkit import D, INK, BRAND, DOCKER
    d = D(720, 300, "Título accesible")
    d.box(20, 40, 160, 60, "dockerd", "daemon", kind="docker", mono=True)
    d.arrow(180, 70, 260, 70, label="API")
    d.save_to("content/units/<unidad>/diagrams", "nombre.svg")
"""
import os
INK, INK2, PANEL, PANEL2, BORDER = "#E6E8EE", "#A3ABBA", "#181B23", "#1F232D", "#333846"
DOCKER, BRAND, OK, ERR, WARN = "#4C9AFF", "#A3E635", "#4ADE80", "#F87171", "#F5C542"
SANS = "Inter, 'Segoe UI', system-ui, sans-serif"
MONO = "'JetBrains Mono', ui-monospace, Menlo, monospace"
STYLE = {"panel": (PANEL, BORDER, INK), "docker": ("#172A45", DOCKER, INK), "brand": ("#1F2A12", BRAND, INK),
         "dim": ("#15171D", "#2A2F3A", INK2), "ok": ("#10291B", OK, INK), "err": ("#2A1416", ERR, INK), "warn": ("#2A2417", WARN, INK)}

class D:
    def __init__(self, w, h, title):
        self.w, self.h, self.title, self.p, self.n = w, h, title, [], 0
    def box(self, x, y, w, h, label, sub=None, kind="panel", mono=False, size=15, r=10, dash=False):
        fill, stroke, ink = STYLE[kind]
        da = ' stroke-dasharray="6 5"' if dash else ""
        self.p.append(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{r}" fill="{fill}" stroke="{stroke}" stroke-width="1.5"{da}/>')
        fam = MONO if mono else SANS
        cy = y + h / 2 + (-8 if sub else 0)
        self.p.append(f'<text x="{x + w / 2}" y="{cy + size * 0.35:.1f}" text-anchor="middle" font-family="{fam}" font-size="{size}" font-weight="600" fill="{ink}">{label}</text>')
        if sub:
            self.p.append(f'<text x="{x + w / 2}" y="{cy + 20:.1f}" text-anchor="middle" font-family="{SANS}" font-size="12" fill="{INK2}">{sub}</text>')
    def text(self, x, y, s, size=13, color=INK2, anchor="middle", mono=False, weight=400):
        self.p.append(f'<text x="{x}" y="{y}" text-anchor="{anchor}" font-family="{MONO if mono else SANS}" font-size="{size}" font-weight="{weight}" fill="{color}">{s}</text>')
    def arrow(self, x1, y1, x2, y2, color=INK2, label=None, lx=None, ly=None, dash=False, w=2):
        self.n += 1
        mid = f"a{self.n}"
        da = ' stroke-dasharray="5 5"' if dash else ""
        self.p.append(f'<defs><marker id="{mid}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">'
                      f'<path d="M0 0 L10 5 L0 10 z" fill="{color}"/></marker></defs>')
        self.p.append(f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="{color}" stroke-width="{w}"{da} marker-end="url(#{mid})"/>')
        if label:
            self.text(lx if lx is not None else (x1 + x2) / 2, ly if ly is not None else (y1 + y2) / 2 - 8, label, size=12, color=color)
    def line(self, x1, y1, x2, y2, color=BORDER, w=1.5, dash=False):
        da = ' stroke-dasharray="5 5"' if dash else ""
        self.p.append(f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="{color}" stroke-width="{w}"{da}/>')
    def save_to(self, out_dir, name):
        os.makedirs(out_dir, exist_ok=True)
        svg = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {self.w} {self.h}" width="{self.w}" height="{self.h}" role="img" aria-label="{self.title}">'
               f'<title>{self.title}</title>' + "".join(self.p) + "</svg>\n")
        open(os.path.join(out_dir, name), "w", encoding="utf-8").write(svg)

