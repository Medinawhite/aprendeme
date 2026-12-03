/**
 * Motor de lecciones (academia-spec §6): cola de pasos, reencolado de fallos y puntuación. Puro: sin React.
 *
 * - Un paso con respuesta que se falla se reencola al final UNA vez. Si se vuelve a fallar, queda «a repasar».
 * - `score` = aciertos a la primera / pasos con respuesta. Teoría, entrevista y labs no puntúan.
 */
import type { Lesson, Step } from '../content/types';
import { isAnswerable } from './answers';

/** `ok`/`fail`: pasos con respuesta. `done`: teoría o pregunta abierta autoevaluada. `skipped`: lab sin hacer. */
export type StepOutcome = 'ok' | 'fail' | 'done' | 'skipped';

export interface QueueItem {
  stepId: string;
  /** `true` si es el reintento de un paso fallado. */
  retry: boolean;
  outcome?: StepOutcome;
}

/** Intento en curso de una lección. Se guarda tal cual para poder retomarla. */
export interface LessonAttempt {
  queue: QueueItem[];
  /** Posición actual en `queue`. Igual a `queue.length` cuando la lección ha terminado. */
  position: number;
}

export type SegmentState = 'ok' | 'fail' | 'current' | 'pending';

export interface LessonSummary {
  /** Pasos con respuesta de la lección. */
  answerable: number;
  /** Aciertos a la primera. */
  firstTry: number;
  /** 0..1 */
  score: number;
  /** Pasos fallados también en el reintento. */
  toReview: string[];
  /** Pasos fallados a la primera y acertados en el reintento (logro «comeback»). */
  comebacks: string[];
  /** Labs que se dejaron sin hacer. */
  skippedLabs: string[];
}

export function stepById(lesson: Lesson, id: string): Step | undefined {
  return lesson.steps.find((s) => s.id === id);
}

export function startAttempt(lesson: Lesson): LessonAttempt {
  return { queue: lesson.steps.map((s) => ({ stepId: s.id, retry: false })), position: 0 };
}

/**
 * Recupera un intento guardado. Si ya no encaja con el contenido (pasos que no existen,
 * posición imposible), se descarta y se empieza de cero.
 */
export function restoreAttempt(lesson: Lesson, saved: unknown): LessonAttempt | undefined {
  const a = saved as LessonAttempt | undefined;
  if (!a || !Array.isArray(a.queue) || typeof a.position !== 'number') return undefined;
  const ids = new Set(lesson.steps.map((s) => s.id));
  const originals = a.queue.filter((q) => !q.retry).map((q) => q.stepId);
  const sameSteps = originals.length === lesson.steps.length && originals.every((id, i) => id === lesson.steps[i]?.id);
  if (!sameSteps || !a.queue.every((q) => ids.has(q.stepId))) return undefined;
  if (a.position < 0 || a.position > a.queue.length) return undefined;
  // Si el paso actual ya tenía resultado (se cerró la página en el panel de feedback), se pasa al siguiente.
  const position = a.queue[a.position]?.outcome ? a.position + 1 : a.position;
  return { queue: a.queue.map((q) => ({ ...q })), position };
}

export function currentItem(a: LessonAttempt): QueueItem | undefined {
  return a.queue[a.position];
}

export function isFinished(a: LessonAttempt): boolean {
  return a.position >= a.queue.length;
}

/** Registra el resultado del paso actual. Un primer fallo reencola el paso al final. */
export function recordOutcome(a: LessonAttempt, outcome: StepOutcome): LessonAttempt {
  const item = a.queue[a.position];
  if (!item || item.outcome) return a;
  const queue = a.queue.map((q, i) => (i === a.position ? { ...q, outcome } : q));
  if (outcome === 'fail' && !item.retry) queue.push({ stepId: item.stepId, retry: true });
  return { queue, position: a.position };
}

export function advance(a: LessonAttempt): LessonAttempt {
  return { ...a, position: Math.min(a.position + 1, a.queue.length) };
}

/** Barra segmentada (academia-spec §6.2): un segmento por elemento de la cola. */
export function segments(a: LessonAttempt): SegmentState[] {
  return a.queue.map((q, i) => {
    if (q.outcome === 'fail') return 'fail';
    if (q.outcome) return 'ok';
    return i === a.position ? 'current' : 'pending';
  });
}

export function summarize(lesson: Lesson, a: LessonAttempt): LessonSummary {
  const answerableIds = new Set(lesson.steps.filter(isAnswerable).map((s) => s.id));
  const first = a.queue.filter((q) => !q.retry);
  const retries = a.queue.filter((q) => q.retry);
  const firstTry = first.filter((q) => answerableIds.has(q.stepId) && q.outcome === 'ok').length;
  const answerable = answerableIds.size;
  return {
    answerable,
    firstTry,
    score: answerable ? firstTry / answerable : 1,
    toReview: retries.filter((q) => q.outcome === 'fail').map((q) => q.stepId),
    comebacks: retries.filter((q) => q.outcome === 'ok').map((q) => q.stepId),
    skippedLabs: a.queue.filter((q) => q.outcome === 'skipped').map((q) => q.stepId),
  };
}
