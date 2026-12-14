import { unitDir, type RawContent } from './raw';
import type {
  Academy,
  Achievement,
  Interview,
  InterviewKey,
  Lesson,
  Level,
  Module,
  Track,
  UnitAchievementsFile,
  UnitEntry,
  UnitsFile,
} from './types';

export interface LessonRef {
  lesson: Lesson;
  module: Module;
  /** Posición del módulo en el track (0-based). */
  moduleIndex: number;
}

export interface UnitStats {
  modules: number;
  /** Lecciones normales (sin contar troubleshooting). */
  lessons: number;
  troubleshooting: number;
  labs: number;
  steps: number;
  interviews: number;
  /** Niveles distintos que recorre la unidad, en orden (J, J/M, M). */
  levels: Level[];
}

export interface UnitContent {
  entry: UnitEntry;
  track: Track;
  modules: Module[];
  /** Todas las lecciones (incluido troubleshooting) en orden de recorrido. */
  lessons: LessonRef[];
  lessonById: ReadonlyMap<string, LessonRef>;
  interviews: Partial<Record<InterviewKey, Interview>>;
  achievements: Achievement[];
  /** Nombre del diagrama (`port-mapping.svg`) → URL. */
  diagrams: Record<string, string>;
  /** Datos del simulador: nombre del fichero de `sim/` (`images.json`) → contenido. */
  sim: Record<string, unknown>;
  stats: UnitStats;
}

export interface Catalog {
  academy: Academy;
  /** Unidades visibles (las `draft` solo con `?dev`), en el orden de `units.json`. */
  units: UnitContent[];
  unit(id: string): UnitContent | undefined;
  /** Logros de la academia y de las unidades visibles. */
  achievements: Achievement[];
}

export const LEVEL_ORDER: readonly Level[] = ['J', 'J/M', 'M'];

export class ContentError extends Error {}

function need<T>(raw: RawContent, path: string): T {
  const data = raw.json[path];
  if (data === undefined) throw new ContentError(`Falta el fichero content/${path}`);
  return data as T;
}

function levelsOf(modules: Module[]): Level[] {
  const found = new Set<Level>();
  for (const m of modules) {
    for (const part of m.level.split('→')) found.add(part.trim() as Level);
    for (const l of m.lessons) found.add(l.level);
  }
  return LEVEL_ORDER.filter((l) => found.has(l));
}

function buildUnit(raw: RawContent, entry: UnitEntry): UnitContent {
  const dir = unitDir(entry.id);
  const track = need<Track>(raw, `${dir}/track.json`);
  const modules = track.modules.map((ref) => need<Module>(raw, `${dir}/${ref.file}`));

  const lessons: LessonRef[] = modules.flatMap((module, moduleIndex) =>
    module.lessons.map((lesson) => ({ lesson, module, moduleIndex })),
  );

  const interviews: UnitContent['interviews'] = track.interviews
    ? {
        junior: need<Interview>(raw, `${dir}/${track.interviews.junior}`),
        mid: need<Interview>(raw, `${dir}/${track.interviews.mid}`),
      }
    : {};

  const achFile = raw.json[`${dir}/achievements.json`] as UnitAchievementsFile | undefined;

  const prefix = `${dir}/`;
  const diagrams: Record<string, string> = {};
  for (const [path, url] of Object.entries(raw.diagrams)) {
    if (path.startsWith(`${prefix}diagrams/`)) diagrams[path.slice(prefix.length + 'diagrams/'.length)] = url;
  }
  const sim: Record<string, unknown> = {};
  for (const [path, data] of Object.entries(raw.json)) {
    if (path.startsWith(`${prefix}sim/`)) sim[path.slice(prefix.length + 'sim/'.length)] = data;
  }

  const allSteps = lessons.flatMap((r) => r.lesson.steps);
  const stats: UnitStats = {
    modules: modules.length,
    lessons: lessons.filter((r) => r.lesson.kind !== 'troubleshooting').length,
    troubleshooting: lessons.filter((r) => r.lesson.kind === 'troubleshooting').length,
    labs: allSteps.filter((s) => s.type === 'lab').length,
    steps: allSteps.length,
    interviews: Object.keys(interviews).length,
    levels: levelsOf(modules),
  };

  return {
    entry,
    track,
    modules,
    lessons,
    lessonById: new Map(lessons.map((r) => [r.lesson.id, r])),
    interviews,
    achievements: achFile?.achievements ?? [],
    diagrams,
    sim,
    stats,
  };
}

/** Construye el catálogo a partir del contenido en bruto. Puro: no depende de Vite ni del navegador. */
export function buildCatalog(raw: RawContent, opts: { includeDrafts?: boolean } = {}): Catalog {
  const academy = need<Academy>(raw, 'academy.json');
  const unitsFile = need<UnitsFile>(raw, 'units.json');
  const units = unitsFile.units
    .filter((u) => u.status === 'available' || opts.includeDrafts)
    .map((u) => buildUnit(raw, u));
  const byId = new Map(units.map((u) => [u.entry.id, u]));
  return {
    academy,
    units,
    unit: (id) => byId.get(id),
    achievements: [...academy.achievements, ...units.flatMap((u) => u.achievements)],
  };
}
