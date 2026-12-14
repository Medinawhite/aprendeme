#!/usr/bin/env python3
"""Valida el contenido de Aprendeme (todas las unidades).

Uso:  python3 tools/validate_content.py [--unit docker]
Sale con código 1 si hay errores.
"""
import json, os, re, sys, glob

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "content")
LEVELS = {"J", "J/M", "M"}
STEP_FIELDS = {
    "theory": {"title", "body"},
    "mcq": {"prompt", "options", "answer", "explain"},
    "truefalse": {"prompt", "answer", "explain"},
    "fill": {"template", "answers", "explain"},
    "order": {"prompt", "items", "explain"},
    "spot-bug": {"prompt", "lang", "code", "answerLine", "explain"},
    "predict": {"command", "options", "answer", "explain"},
    "lab": {"title", "mode", "brief", "goals", "hints", "solution"},
    "interview": {"prompt", "modelAnswer", "keyPoints"},
}
CORE_CHECKS = {"all", "any", "not", "ran", "file", "event"}

errors, warnings = [], []
def err(where, msg): errors.append(f"✗ {where}: {msg}")
def warn(where, msg): warnings.append(f"! {where}: {msg}")

def load(path):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except Exception as e:
        err(os.path.relpath(path, ROOT), f"JSON inválido: {e}")
        return None

def check_regex(where, rx, flags=""):
    try:
        re.compile(rx.replace("(?<", "(?P<") if False else rx)
    except re.error as e:
        err(where, f"regex inválida {rx!r}: {e}")

def validate_check(where, chk, unit_checks):
    if not isinstance(chk, dict) or len(chk) != 1:
        err(where, f"un check debe ser un objeto con una sola clave: {chk}")
        return
    (k, v), = chk.items()
    if k in ("all", "any"):
        if not isinstance(v, list) or not v: err(where, f"`{k}` necesita una lista no vacía")
        else:
            for c in v: validate_check(where, c, unit_checks)
    elif k == "not":
        validate_check(where, v, unit_checks)
    elif k in ("ran", "event"):
        check_regex(where, v)
    elif k == "file":
        if "path" not in v: err(where, "`file` necesita `path`")
        if not any(x in v for x in ("regex", "contains", "absent")): err(where, "`file` necesita `regex`, `contains` o `absent`")
        if "regex" in v: check_regex(where, v["regex"])
    elif k not in unit_checks:
        err(where, f"check desconocido `{k}` (núcleo: {sorted(CORE_CHECKS)}, unidad: {sorted(unit_checks)})")

def validate_step(s, where, unit_dir, unit_checks, ids):
    t = s.get("type")
    sid = s.get("id", "?")
    w = f"{where} › {sid}"
    if sid in ids: err(w, "id de paso duplicado")
    ids.add(sid)
    if t not in STEP_FIELDS:
        err(w, f"tipo de paso desconocido: {t}")
        return
    missing = STEP_FIELDS[t] - set(s)
    if missing: err(w, f"faltan campos: {sorted(missing)}")
    if "level" in s and s["level"] not in LEVELS: err(w, f"nivel inválido {s['level']}")
    if t in ("mcq", "predict"):
        if not (0 <= s.get("answer", -1) < len(s.get("options", []))): err(w, "`answer` fuera de rango")
        if len(s.get("options", [])) < 2: err(w, "necesita al menos 2 opciones")
        if len(set(s.get("options", []))) != len(s.get("options", [])): err(w, "opciones repetidas")
    if t == "truefalse" and not isinstance(s.get("answer"), bool): err(w, "`answer` debe ser booleano")
    if t == "fill":
        if "___" not in s.get("template", ""): err(w, "`template` debe contener ___")
        if not s.get("answers"): err(w, "`answers` vacío")
    if t == "order" and len(s.get("items", [])) < 3: warn(w, "un `order` con menos de 3 elementos es trivial")
    if t == "spot-bug":
        n = len(s.get("code", "").split("\n"))
        if not (1 <= s.get("answerLine", 0) <= n): err(w, f"`answerLine` fuera del código (1..{n})")
    if t == "theory" and s.get("diagram"):
        if not os.path.exists(os.path.join(unit_dir, "diagrams", s["diagram"])): err(w, f"no existe el diagrama diagrams/{s['diagram']}")
    if t == "lab":
        if s.get("mode") not in ("guided", "editor", "troubleshoot"): err(w, f"modo de lab inválido {s.get('mode')}")
        if not s.get("goals"): err(w, "un lab necesita objetivos")
        for g in s.get("goals", []):
            if "text" not in g or "check" not in g: err(w, "cada objetivo necesita `text` y `check`")
            else: validate_check(w, g["check"], unit_checks)
        if not s.get("solution"): err(w, "un lab necesita `solution`")
        for f in s.get("editable", []):
            if f not in (s.get("files") or {}): err(w, f"`editable` incluye {f} que no está en `files`")
        if s.get("openFile") and s["openFile"] not in (s.get("files") or {}): err(w, "`openFile` no está en `files`")
        for f in (s.get("solutionFiles") or {}):
            if f not in s.get("editable", []): warn(w, f"`solutionFiles` contiene {f}, que no es editable")
    if t == "interview" and len(s.get("keyPoints", [])) < 2: warn(w, "pocas `keyPoints`")

# --- «Explica antes de preguntar» (academia-spec §2) -------------------------------------------
# Los comandos, flags e instrucciones que una pregunta o un lab dan por sabidos deben haber
# aparecido antes: en la teoría previa de la misma lección o en una lección anterior.
BACKTICK = re.compile(r"`([^`\n]+)`")
FLAG = re.compile(r"(?<![\w-])(--?[a-zA-Z][\w-]*)")
INSTR = re.compile(r"^\s*([A-Z]{3,11})\s", re.M)

def command_regex(cli):
    """Regex de `<cli> <subcomando>` a partir de `sim/checks.json` → `cli`: { "docker": ["compose", …] }.
    La lista son los grupos con un segundo nivel: `docker compose up` es un comando distinto de `docker compose down`."""
    if not cli: return None
    parts = []
    for name, groups in cli.items():
        group = rf"(?:(?:{'|'.join(map(re.escape, groups))}) )?" if groups else ""
        parts.append(rf"{re.escape(name)} {group}[a-z][\w-]*")
    return re.compile(rf"(?<![\w-])({'|'.join(parts)})")

def code_text(code):
    return code.get("text", "") if isinstance(code, dict) else (code or "")

def step_text(s):
    """Todo el texto de un paso: lo que el usuario ya ha visto al terminarlo."""
    parts = [s.get(k) or "" for k in ("title", "body", "prompt", "template", "command", "brief", "explain", "outro")]
    parts.append(code_text(s.get("code")))
    parts += [o if isinstance(o, str) else json.dumps(o) for o in s.get("options", [])]
    parts += s.get("items", []) + s.get("hints", []) + s.get("solution", [])
    parts += [g.get("text", "") for g in s.get("goals", [])]
    parts += list((s.get("files") or {}).values()) + list((s.get("solutionFiles") or {}).values())
    return "\n".join(p for p in parts if isinstance(p, str))

def asked_terms(s, cmd):
    """Lo que el paso da por sabido. No cuentan `explain` ni `hints`: llegan después."""
    frags = []
    for k in ("prompt", "template", "brief"):
        frags += BACKTICK.findall(s.get(k) or "")
    for o in s.get("options", []):
        if isinstance(o, str): frags += BACKTICK.findall(o)
    for g in s.get("goals", []):
        frags += BACKTICK.findall(g.get("text", ""))
    if s.get("type") == "predict": frags.append(s.get("command", ""))
    if s.get("type") == "lab": frags += s.get("solution", [])
    terms = set()
    for f in frags:
        if cmd: terms |= set(cmd.findall(f))
        terms |= set(FLAG.findall(f))
    blocks = [code_text(s.get("code"))]
    if s.get("type") == "lab": blocks += list((s.get("solutionFiles") or {}).values())
    for b in blocks:
        terms |= set(INSTR.findall(b))
    return terms

def known(term, text):
    if term.startswith("-"):
        return re.search(rf"(?<![\w-]){re.escape(term)}(?![\w-])", text) is not None
    return term.lower() in text.lower()

def check_taught(lessons, cmd):
    seen = ""
    for l in lessons:
        before = seen
        for s in l["steps"]:
            if s.get("type") == "theory":
                before += "\n" + step_text(s)
                continue
            missing = sorted(t for t in asked_terms(s, cmd) if not known(t, before))
            if missing:
                warn(f"{l['id']} › {s.get('id')}", "da por sabido algo que aún no se ha explicado: " + ", ".join(f"`{m}`" for m in missing))
        seen += "\n" + "\n".join(step_text(s) for s in l["steps"])

def main():
    only = sys.argv[sys.argv.index("--unit") + 1] if "--unit" in sys.argv else None
    units = load(os.path.join(ROOT, "units.json")) or {"units": []}
    load(os.path.join(ROOT, "academy.json"))
    total = {"lessons": 0, "steps": 0, "labs": 0}
    for u in units["units"]:
        uid = u["id"]
        if only and uid != only: continue
        udir = os.path.join(ROOT, "units", uid)
        if not os.path.isdir(udir):
            err(uid, "falta la carpeta de la unidad"); continue
        checks_file = os.path.join(udir, "sim", "checks.json")
        sim = (load(checks_file) if os.path.exists(checks_file) else None) or {"checks": []}
        unit_checks = set(sim["checks"])
        track = load(os.path.join(udir, "track.json"))
        if not track: continue
        lesson_ids, step_ids = set(), set()
        ordered = []
        for mref in track["modules"]:
            m = load(os.path.join(udir, mref["file"]))
            if not m: continue
            if m["id"] != mref["id"]: err(mref["file"], f"id {m['id']} ≠ {mref['id']} en track.json")
            if not re.fullmatch(rf"{uid}\.m\d+", m["id"]): err(mref["file"], f"id de módulo con formato inválido: {m['id']}")
            ordered += m["lessons"]
            for l in m["lessons"]:
                lid = l["id"]
                if lid in lesson_ids: err(lid, "id de lección duplicado")
                lesson_ids.add(lid)
                kind = l.get("kind", "lesson")
                pat = rf"{re.escape(m['id'])}\.{'t' if kind == 'troubleshooting' else 'l'}\d+"
                if not re.fullmatch(pat, lid): err(lid, f"formato de id inválido para {kind}")
                if l.get("level") not in LEVELS: err(lid, f"nivel inválido {l.get('level')}")
                if not l.get("steps"): err(lid, "lección sin pasos")
                total["lessons"] += 1
                for s in l["steps"]:
                    if s.get("type") == "interview":
                        err(f"{lid} › {s.get('id', '?')}", "las lecciones no admiten pasos `interview`: las preguntas abiertas van en las entrevistas Junior/Mid")
                    total["steps"] += 1
                    total["labs"] += s.get("type") == "lab"
                    validate_step(s, lid, udir, unit_checks, step_ids)
        check_taught(ordered, command_regex(sim.get("cli")))
        # Las entrevistas son opcionales: solo se comprueban si la unidad las declara.
        for key in ("junior", "mid") if track.get("interviews") else ():
            f = track.get("interviews", {}).get(key)
            if not f: err(uid, f"falta la entrevista {key}"); continue
            iv = load(os.path.join(udir, f))
            if not iv: continue
            for s in iv["steps"]:
                validate_step(s, iv["id"], udir, unit_checks, step_ids)
                for rl in s.get("relatedLessons", []):
                    if rl not in lesson_ids: err(f"{iv['id']} › {s.get('id')}", f"relatedLessons apunta a {rl}, que no existe")
                if not s.get("relatedLessons"): err(f"{iv['id']} › {s.get('id')}", "falta `relatedLessons`")
        ach = os.path.join(udir, "achievements.json")
        if os.path.exists(ach):
            for a in load(ach)["achievements"]:
                r = a.get("rule", {})
                for k in ("lesson",):
                    if k in r and r[k] not in lesson_ids: err(a["id"], f"regla apunta a {r[k]}, que no existe")
                for rl in r.get("lessons", []):
                    if rl not in lesson_ids: err(a["id"], f"regla apunta a {rl}, que no existe")
        for d in glob.glob(os.path.join(udir, "diagrams", "*.svg")):
            name = os.path.basename(d)
            used = any(name in open(os.path.join(udir, mr["file"]), encoding="utf-8").read() for mr in track["modules"])
            if not used: warn(uid, f"diagrama sin usar: {name}")
    for w in warnings: print(w)
    for e in errors: print(e)
    print(f"\n{total['lessons']} lecciones · {total['steps']} pasos · {total['labs']} labs · {len(errors)} errores · {len(warnings)} avisos")
    sys.exit(1 if errors else 0)

if __name__ == "__main__":
    main()
