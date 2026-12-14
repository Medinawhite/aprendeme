/**
 * Validación del contenido en desarrollo (academia-spec §5.4): forma (Zod) + comprobaciones cruzadas
 * equivalentes a `tools/validate_content.py`. Solo se importa con `import.meta.env.DEV`,
 * así Zod no entra en el bundle de producción.
 */
import { z } from 'zod';
import { unitDir, type RawContent } from './raw';
import {
  AcademySchema,
  InterviewSchema,
  ModuleSchema,
  SimChecksFileSchema,
  LessonStepSchema,
  TrackSchema,
  UnitAchievementsFileSchema,
  UnitsFileSchema,
} from './schema';
import type { Achievement, Check, Interview, Module, Step, Track, UnitsFile } from './types';

z.config(z.locales.es());

export type IssueSeverity = 'error' | 'warning';

export interface ContentIssue {
  severity: IssueSeverity;
  /** Fichero relativo a la raíz del proyecto (`content/units/<unidad>/m3-….json`). */
  file: string;
  /** Dónde dentro del fichero: el id más cercano y la ruta JSON (`<unidad>.m3.l2.s3 › answer`). */
  where?: string;
  message: string;
}

const CORE_CHECKS = new Set(['all', 'any', 'not', 'ran', 'file', 'event']);
const escapeRx = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

class Collector {
  readonly issues: ContentIssue[] = [];
  add(severity: IssueSeverity, file: string, where: string | undefined, message: string) {
    this.issues.push({ severity, file: `content/${file}`, ...(where ? { where } : {}), message });
  }
  error(file: string, where: string | undefined, message: string) {
    this.add('error', file, where, message);
  }
  warn(file: string, where: string | undefined, message: string) {
    this.add('warning', file, where, message);
  }
}

/** Convierte una ruta de Zod en algo legible, anclada al `id` más cercano del contenido. */
function describePath(data: unknown, path: readonly PropertyKey[]): string | undefined {
  let node: unknown = data;
  let anchor: string | undefined;
  let rest: string[] = [];
  for (const key of path) {
    if (node && typeof node === 'object') {
      const nodeId = (node as Record<string, unknown>).id;
      if (typeof nodeId === 'string') {
        anchor = nodeId;
        rest = [];
      }
      node = (node as Record<PropertyKey, unknown>)[key];
    } else {
      node = undefined;
    }
    rest.push(typeof key === 'number' ? `[${key}]` : `${rest.length ? '.' : ''}${String(key)}`);
  }
  // El error es del propio objeto (p. ej. una clave desconocida en un paso): se ancla a su id.
  if (node && typeof node === 'object' && typeof (node as Record<string, unknown>).id === 'string') {
    return (node as Record<string, unknown>).id as string;
  }
  const tail = rest.join('').replace(/^\./, '');
  if (anchor && tail) return `${anchor} › ${tail}`;
  return anchor ?? (tail || undefined);
}

function parse<T>(c: Collector, raw: RawContent, file: string, schema: z.ZodType): T | undefined {
  const data = raw.json[file];
  if (data === undefined) {
    c.error(file, undefined, 'el fichero no existe');
    return undefined;
  }
  const res = schema.safeParse(data);
  if (!res.success) {
    for (const issue of res.error.issues) c.error(file, describePath(data, issue.path), issue.message);
    return undefined;
  }
  return data as T;
}

function regexOk(c: Collector, file: string, where: string, rx: unknown, flags?: unknown) {
  if (typeof rx !== 'string') {
    c.error(file, where, `se esperaba una regex (texto), recibido ${JSON.stringify(rx)}`);
    return;
  }
  try {
    new RegExp(rx, typeof flags === 'string' ? flags : undefined);
  } catch (e) {
    c.error(file, where, `regex inválida ${JSON.stringify(rx)}: ${(e as Error).message}`);
  }
}

function validateCheck(c: Collector, file: string, where: string, chk: Check, unitChecks: Set<string>) {
  const entries = Object.entries(chk);
  if (entries.length !== 1) {
    c.error(file, where, `un check debe tener una sola clave: ${JSON.stringify(chk)}`);
    return;
  }
  const [key, value] = entries[0]!;
  if (key === 'all' || key === 'any') {
    if (!Array.isArray(value) || value.length === 0) c.error(file, where, `\`${key}\` necesita una lista no vacía`);
    else for (const sub of value) validateCheck(c, file, where, sub as Check, unitChecks);
  } else if (key === 'not') {
    validateCheck(c, file, where, value as Check, unitChecks);
  } else if (key === 'ran' || key === 'event') {
    regexOk(c, file, where, value, 'i');
  } else if (key === 'file') {
    const v = (value ?? {}) as Record<string, unknown>;
    if (typeof v.path !== 'string') c.error(file, where, '`file` necesita `path`');
    const modes = ['regex', 'contains', 'absent'].filter((k) => k in v);
    if (modes.length !== 1) c.error(file, where, '`file` necesita exactamente uno de `regex`, `contains` o `absent`');
    if ('regex' in v) regexOk(c, file, where, v.regex, v.flags);
  } else if (!unitChecks.has(key)) {
    c.error(
      file,
      where,
      `check desconocido \`${key}\` (núcleo: ${[...CORE_CHECKS].join(', ')}; unidad: ${[...unitChecks].join(', ') || 'ninguno'})`,
    );
  }
}

interface UnitCtx {
  unit: string;
  dir: string;
  unitChecks: Set<string>;
  diagrams: Set<string>;
  stepIds: Set<string>;
}

function validateStep(c: Collector, file: string, parentId: string, s: Step, ctx: UnitCtx) {
  const w = s.id;
  if (ctx.stepIds.has(s.id)) c.error(file, w, 'id de paso duplicado');
  ctx.stepIds.add(s.id);
  if (!new RegExp(`^${escapeRx(parentId)}\\.s\\d+$`).test(s.id)) c.error(file, w, `el id del paso debe ser ${parentId}.s<n>`);

  switch (s.type) {
    case 'mcq':
    case 'predict':
      if (s.answer >= s.options.length) c.error(file, w, `\`answer\` fuera de rango (0..${s.options.length - 1})`);
      if (new Set(s.options).size !== s.options.length) c.error(file, w, 'opciones repetidas');
      break;
    case 'fill':
      if (!s.template.includes('___')) c.error(file, w, '`template` debe contener ___');
      break;
    case 'order':
      if (s.items.length < 3) c.warn(file, w, 'un `order` con menos de 3 elementos es trivial');
      break;
    case 'spot-bug': {
      const n = s.code.split('\n').length;
      if (s.answerLine > n) c.error(file, w, `\`answerLine\` fuera del código (1..${n})`);
      break;
    }
    case 'theory':
      if (s.diagram && !ctx.diagrams.has(s.diagram)) c.error(file, w, `no existe el diagrama ${ctx.dir}/diagrams/${s.diagram}`);
      break;
    case 'lab': {
      const files = s.files ?? {};
      for (const g of s.goals) validateCheck(c, file, w, g.check, ctx.unitChecks);
      for (const f of s.editable ?? []) if (!(f in files)) c.error(file, w, `\`editable\` incluye ${f}, que no está en \`files\``);
      if (s.openFile && !(s.openFile in files)) c.error(file, w, `\`openFile\` (${s.openFile}) no está en \`files\``);
      for (const f of Object.keys(s.solutionFiles ?? {}))
        if (!(s.editable ?? []).includes(f)) c.warn(file, w, `\`solutionFiles\` contiene ${f}, que no es editable`);
      break;
    }
    case 'interview':
      if (s.keyPoints.length < 2) c.warn(file, w, 'pocas `keyPoints`');
      break;
    default:
      break;
  }
}

function validateAchievements(
  c: Collector,
  file: string,
  list: Achievement[],
  idPrefix: string,
  refs: { lessons: Set<string>; modules: Set<string>; units: Set<string>; interviews: Set<string> },
  seen: Set<string>,
) {
  for (const a of list) {
    if (!new RegExp(`^${escapeRx(idPrefix)}\\.[a-z0-9-]+$`).test(a.id)) c.error(file, a.id, `el id del logro debe ser ${idPrefix}.<slug>`);
    if (seen.has(a.id)) c.error(file, a.id, 'id de logro duplicado');
    seen.add(a.id);
    const r = a.rule as Record<string, unknown>;
    const missing = (kind: string, value: string) => c.error(file, a.id, `la regla apunta a ${kind} ${value}, que no existe`);
    if (typeof r.lesson === 'string' && !refs.lessons.has(r.lesson)) missing('la lección', r.lesson);
    for (const l of (r.lessons as string[] | undefined) ?? []) if (!refs.lessons.has(l)) missing('la lección', l);
    if (typeof r.module === 'string' && !refs.modules.has(r.module)) missing('el módulo', r.module);
    if (typeof r.unit === 'string' && !refs.units.has(r.unit)) missing('la unidad', r.unit);
    if (typeof r.interview === 'string' && !refs.interviews.has(r.interview)) missing('la entrevista', r.interview);
  }
}

function harvestIds(data: unknown, refs: { lessons: Set<string>; modules: Set<string> }) {
  const m = data as { id?: unknown; lessons?: { id?: unknown }[] } | undefined;
  if (typeof m?.id === 'string') refs.modules.add(m.id);
  for (const l of Array.isArray(m?.lessons) ? m.lessons : []) if (typeof l?.id === 'string') refs.lessons.add(l.id);
}

function interviewStepsInLessons(data: unknown): { lessonId: string; stepId?: string }[] {
  const m = data as { lessons?: { id?: unknown; steps?: { id?: unknown; type?: unknown }[] }[] } | undefined;
  const out: { lessonId: string; stepId?: string }[] = [];
  for (const l of Array.isArray(m?.lessons) ? m.lessons : [])
    for (const st of Array.isArray(l?.steps) ? l.steps : [])
      if (st?.type === 'interview') out.push({ lessonId: String(l.id), ...(typeof st.id === 'string' ? { stepId: st.id } : {}) });
  return out;
}

function wellFormedSteps(data: unknown): { lessonId: string; step: Step }[] {
  const m = data as { lessons?: { id?: unknown; steps?: unknown[] }[] } | undefined;
  const out: { lessonId: string; step: Step }[] = [];
  for (const l of Array.isArray(m?.lessons) ? m.lessons : []) {
    if (typeof l?.id !== 'string' || !Array.isArray(l.steps)) continue;
    for (const s of l.steps) if (LessonStepSchema.safeParse(s).success) out.push({ lessonId: l.id, step: s as Step });
  }
  return out;
}

/** Valida todo el contenido. Devuelve errores y avisos; la app no arranca si hay algún error. */
export function validateContent(raw: RawContent): ContentIssue[] {
  const c = new Collector();
  const academy = parse<{ achievements: Achievement[] }>(c, raw, 'academy.json', AcademySchema);
  const units = parse<UnitsFile>(c, raw, 'units.json', UnitsFileSchema);
  if (!units) return c.issues;

  const refs = { lessons: new Set<string>(), modules: new Set<string>(), units: new Set<string>(), interviews: new Set<string>() };
  const pendingAchievements: [string, Achievement[], string][] = [];
  const unitIds = new Set<string>();

  for (const entry of units.units) {
    const unit = entry.id;
    if (unitIds.has(unit)) c.error('units.json', unit, 'id de unidad duplicado');
    unitIds.add(unit);
    refs.units.add(unit);
    const dir = unitDir(unit);

    const checksFile = `${dir}/sim/checks.json`;
    const unitChecks = new Set<string>();
    if (raw.json[checksFile] !== undefined) {
      const parsed = parse<{ checks: string[] }>(c, raw, checksFile, SimChecksFileSchema);
      for (const k of parsed?.checks ?? []) unitChecks.add(k);
    }

    const diagrams = new Set(
      Object.keys(raw.diagrams)
        .filter((p) => p.startsWith(`${dir}/diagrams/`))
        .map((p) => p.slice(`${dir}/diagrams/`.length)),
    );
    const ctx: UnitCtx = { unit, dir, unitChecks, diagrams, stepIds: new Set() };

    const trackFile = `${dir}/track.json`;
    const track = parse<Track>(c, raw, trackFile, TrackSchema);
    if (!track) continue;
    if (track.unit !== unit) c.error(trackFile, 'unit', `\`unit\` es ${track.unit} pero la unidad es ${unit}`);

    const referenced = new Set<string>([trackFile]);
    const usedDiagrams = new Set<string>();

    for (const ref of track.modules) {
      const file = `${dir}/${ref.file}`;
      referenced.add(file);
      for (const { lessonId, stepId } of interviewStepsInLessons(raw.json[file]))
        c.error(file, stepId ?? lessonId, 'las lecciones no admiten pasos `interview`: las preguntas abiertas van en las entrevistas Junior/Mid');
      const m = parse<Module>(c, raw, file, ModuleSchema);
      if (!m) {
        // Aunque el módulo tenga errores de forma, sus ids siguen existiendo: así no se encadenan
        // errores falsos en relatedLessons o en los logros que apuntan a él. Y los pasos que sí
        // tienen forma válida se siguen comprobando, para ver todos los errores de una vez.
        harvestIds(raw.json[file], refs);
        for (const { lessonId, step } of wellFormedSteps(raw.json[file])) {
          validateStep(c, file, lessonId, step, ctx);
          if (step.type === 'theory' && step.diagram) usedDiagrams.add(step.diagram);
        }
        continue;
      }
      if (m.id !== ref.id) c.error(file, m.id, `el id ${m.id} no coincide con ${ref.id} de track.json`);
      if (!new RegExp(`^${escapeRx(unit)}\\.m\\d+$`).test(m.id)) c.error(file, m.id, `id de módulo con formato inválido (debe ser ${unit}.m<n>)`);
      if (m.unit !== unit) c.error(file, m.id, `\`unit\` es ${m.unit} pero la unidad es ${unit}`);
      refs.modules.add(m.id);
      for (const l of m.lessons) {
        if (refs.lessons.has(l.id)) c.error(file, l.id, 'id de lección duplicado');
        refs.lessons.add(l.id);
        const letter = l.kind === 'troubleshooting' ? 't' : 'l';
        if (!new RegExp(`^${escapeRx(m.id)}\\.${letter}\\d+$`).test(l.id))
          c.error(file, l.id, `formato de id inválido para ${l.kind ?? 'lesson'} (debe ser ${m.id}.${letter}<n>)`);
        for (const s of l.steps) {
          validateStep(c, file, l.id, s, ctx);
          if (s.type === 'theory' && s.diagram) usedDiagrams.add(s.diagram);
        }
      }
    }

    for (const key of track.interviews ? (['junior', 'mid'] as const) : []) {
      const file = `${dir}/${track.interviews![key]}`;
      referenced.add(file);
      const iv = parse<Interview>(c, raw, file, InterviewSchema);
      if (!iv) continue;
      const expectedId = `${unit}.interview.${key}`;
      if (iv.id !== expectedId) c.error(file, iv.id, `el id debe ser ${expectedId}`);
      if (iv.unit !== unit) c.error(file, iv.id, `\`unit\` es ${iv.unit} pero la unidad es ${unit}`);
      if (iv.level !== (key === 'junior' ? 'J' : 'M')) c.error(file, iv.id, `el nivel de la entrevista ${key} debe ser ${key === 'junior' ? 'J' : 'M'}`);
      refs.interviews.add(iv.id);
      for (const s of iv.steps) {
        validateStep(c, file, iv.id, s, ctx);
        for (const rl of s.relatedLessons) if (!refs.lessons.has(rl)) c.error(file, s.id, `\`relatedLessons\` apunta a ${rl}, que no existe`);
      }
    }

    const achFile = `${dir}/achievements.json`;
    if (raw.json[achFile] !== undefined) {
      referenced.add(achFile);
      const ach = parse<{ unit: string; achievements: Achievement[] }>(c, raw, achFile, UnitAchievementsFileSchema);
      if (ach) pendingAchievements.push([achFile, ach.achievements, unit]);
    }

    for (const d of diagrams) if (!usedDiagrams.has(d)) c.warn(`${dir}/diagrams/${d}`, undefined, 'diagrama sin usar');
    for (const path of Object.keys(raw.json)) {
      if (path.startsWith(`${dir}/`) && !path.startsWith(`${dir}/sim/`) && !referenced.has(path))
        c.warn(path, undefined, 'fichero JSON que no referencia track.json (no se carga)');
    }
  }

  // Los logros se validan al final: sus reglas pueden apuntar a cualquier unidad.
  const seen = new Set<string>();
  if (academy) validateAchievements(c, 'academy.json', academy.achievements, 'academy', refs, seen);
  for (const [file, list, unit] of pendingAchievements) validateAchievements(c, file, list, unit, refs, seen);

  return c.issues;
}
