/**
 * Cálculos de progreso puros (sin React ni store): reciben el contenido y el guardado.
 * Funcionan igual con el guardado vacío de la Fase 1 que con datos reales.
 */
import type { Catalog, LessonRef, UnitContent } from '../content/catalog';
import type { Interview, InterviewKey, Module } from '../content/types';
import type { InterviewAttempt, SaveV1 } from './types';

export type LessonStatus = 'not-started' | 'in-progress' | 'completed';
export type ModuleStatus = LessonStatus;

export function lessonStatus(save: SaveV1, lessonId: string): LessonStatus {
  return save.lessons[lessonId]?.status ?? 'not-started';
}

export function moduleStatus(save: SaveV1, module: Module): ModuleStatus {
  const st = module.lessons.map((l) => lessonStatus(save, l.id));
  if (st.every((s) => s === 'completed')) return 'completed';
  if (st.some((s) => s !== 'not-started')) return 'in-progress';
  return 'not-started';
}

/** Lección en la que «sigues»: la última a medias visitada, otra a medias, o la primera sin completar. */
export function currentLesson(unit: UnitContent, save: SaveV1): LessonRef | undefined {
  const last = save.lastVisited?.unit === unit.entry.id ? save.lastVisited.lessonId : undefined;
  if (last && lessonStatus(save, last) === 'in-progress') {
    const ref = unit.lessonById.get(last);
    if (ref) return ref;
  }
  return (
    unit.lessons.find((r) => lessonStatus(save, r.lesson.id) === 'in-progress') ??
    unit.lessons.find((r) => lessonStatus(save, r.lesson.id) !== 'completed')
  );
}

export interface UnitProgress {
  completed: number;
  total: number;
  /** 0..1 */
  ratio: number;
  started: boolean;
  /** Índice (0-based) del módulo por el que vas; `undefined` si la unidad está completa. */
  currentModuleIndex: number | undefined;
}

export function unitProgress(unit: UnitContent, save: SaveV1): UnitProgress {
  const total = unit.lessons.length;
  const completed = unit.lessons.filter((r) => lessonStatus(save, r.lesson.id) === 'completed').length;
  const started = unit.lessons.some((r) => lessonStatus(save, r.lesson.id) !== 'not-started');
  return {
    completed,
    total,
    ratio: total ? completed / total : 0,
    started,
    currentModuleIndex: currentLesson(unit, save)?.moduleIndex,
  };
}

export function lastAttempt(save: SaveV1, interview: Interview): InterviewAttempt | undefined {
  const attempts = save.interviews[interview.id]?.attempts ?? [];
  return attempts[attempts.length - 1];
}

// ---------------------------------------------------------------- «qué toca ahora» (academia-spec §11.6)

export type Recommendation =
  | { kind: 'resume'; unit: UnitContent; ref: LessonRef }
  | { kind: 'review'; unit: UnitContent; ref: LessonRef; steps: number }
  | { kind: 'next'; unit: UnitContent; ref: LessonRef }
  | { kind: 'interview'; unit: UnitContent; key: InterviewKey; interview: Interview };

function findLesson(catalog: Catalog, lessonId: string): { unit: UnitContent; ref: LessonRef } | undefined {
  for (const unit of catalog.units) {
    const ref = unit.lessonById.get(lessonId);
    if (ref) return { unit, ref };
  }
  return undefined;
}

export function recommendations(catalog: Catalog, save: SaveV1, max = 3): Recommendation[] {
  const out: Recommendation[] = [];
  const seen = new Set<string>();
  const push = (r: Recommendation) => {
    const key = r.kind === 'interview' ? r.interview.id : r.ref.lesson.id;
    if (seen.has(key) || out.length >= max) return;
    seen.add(key);
    out.push(r);
  };

  // 1. Lección a medias más reciente.
  const lastId = save.lastVisited?.lessonId;
  // En el orden del temario, para que coincida con «la lección por la que vas» (currentLesson).
  const order = new Map(catalog.units.flatMap((u) => u.lessons.map((r) => r.lesson.id)).map((id, i) => [id, i]));
  const inProgress = Object.keys(save.lessons)
    .filter((id) => save.lessons[id]?.status === 'in-progress')
    .sort((a, b) => (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity));
  for (const id of lastId && inProgress.includes(lastId) ? [lastId, ...inProgress] : inProgress) {
    const hit = findLesson(catalog, id);
    if (hit) {
      push({ kind: 'resume', ...hit });
      break;
    }
  }

  // 2. Pasos «a repasar» más antiguos, agrupados por lección.
  const reviews = Object.entries(save.lessons)
    .filter(([, rec]) => (rec.toReview?.length ?? 0) > 0)
    .sort(([, a], [, b]) => (a.completedAt ?? '').localeCompare(b.completedAt ?? ''));
  for (const [id, rec] of reviews) {
    const hit = findLesson(catalog, id);
    if (hit) push({ kind: 'review', ...hit, steps: rec.toReview?.length ?? 0 });
  }

  // 3. Primera lección sin completar de la unidad visitada más recientemente (o de la primera unidad).
  const unit = catalog.unit(save.lastVisited?.unit ?? '') ?? catalog.units[0];
  if (unit) {
    const next = unit.lessons.find((r) => lessonStatus(save, r.lesson.id) !== 'completed');
    if (next) push({ kind: 'next', unit, ref: next });
  }

  // 4. Entrevistas sin intentar cuyos módulos relacionados están completos.
  for (const u of catalog.units) {
    for (const key of ['junior', 'mid'] as const) {
      const iv = u.interviews[key];
      if (!iv || lastAttempt(save, iv)) continue;
      const modules = new Set(iv.steps.flatMap((s) => s.relatedLessons.map((l) => u.lessonById.get(l)?.module)));
      const ready = modules.size > 0 && [...modules].every((m) => m && moduleStatus(save, m) === 'completed');
      if (ready) push({ kind: 'interview', unit: u, key, interview: iv });
    }
  }

  return out;
}
