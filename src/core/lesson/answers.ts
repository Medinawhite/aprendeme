/**
 * Respuestas de los pasos y su corrección (academia-spec §5.2, §6.1). Puro: sin React.
 * Las opciones de `mcq`/`predict` y los elementos de `order` se refieren siempre por su
 * índice ORIGINAL en el contenido; el orden en pantalla es solo presentación.
 */
import type { FillStep, McqStep, OrderStep, PredictStep, SpotBugStep, Step, TrueFalseStep } from '../content/types';

export type AnswerableStep = McqStep | TrueFalseStep | FillStep | OrderStep | SpotBugStep | PredictStep;

export interface Draft {
  /** mcq / predict: índice original de la opción elegida. */
  choice?: number;
  /** truefalse */
  value?: boolean;
  /** fill */
  text?: string;
  /** order: índices originales de `items`, en el orden elegido. */
  picked?: number[];
  /** spot-bug: línea elegida (1-based). */
  line?: number;
}

const ANSWERABLE = new Set<Step['type']>(['mcq', 'truefalse', 'fill', 'order', 'spot-bug', 'predict']);

export function isAnswerable(step: Step): step is AnswerableStep {
  return ANSWERABLE.has(step.type);
}

/** Normalización de `fill`: sin espacios al principio ni al final y espacios internos colapsados. Mayúsculas sí importan. */
export function normalizeFill(s: string): string {
  return s.trim().replace(/\s+/g, ' ');
}

/** ¿El borrador está listo para «Comprobar»? */
export function isComplete(step: AnswerableStep, d: Draft): boolean {
  switch (step.type) {
    case 'mcq':
    case 'predict':
      return d.choice !== undefined;
    case 'truefalse':
      return d.value !== undefined;
    case 'fill':
      return normalizeFill(d.text ?? '') !== '';
    case 'order':
      return (d.picked?.length ?? 0) === step.items.length;
    case 'spot-bug':
      return d.line !== undefined;
  }
}

export function isCorrect(step: AnswerableStep, d: Draft): boolean {
  switch (step.type) {
    case 'mcq':
    case 'predict':
      return d.choice === step.answer;
    case 'truefalse':
      return d.value === step.answer;
    case 'fill': {
      const given = normalizeFill(d.text ?? '');
      return step.answers.some((a) => normalizeFill(a) === given);
    }
    case 'order':
      return d.picked?.length === step.items.length && d.picked.every((idx, pos) => step.items[idx] === step.items[pos]);
    case 'spot-bug':
      return d.line === step.answerLine;
  }
}

/** La respuesta correcta, como borrador (para resaltarla tras un fallo y para los tests). */
export function correctDraft(step: AnswerableStep): Draft {
  switch (step.type) {
    case 'mcq':
    case 'predict':
      return { choice: step.answer };
    case 'truefalse':
      return { value: step.answer };
    case 'fill':
      return { text: step.answers[0] ?? '' };
    case 'order':
      return { picked: step.items.map((_, i) => i) };
    case 'spot-bug':
      return { line: step.answerLine };
  }
}

// ---------------------------------------------------------------- barajado

export type Rng = () => number;

/** Permutación aleatoria de 0..n-1 (Fisher–Yates). */
export function permutation(n: number, rng: Rng = Math.random): number[] {
  const p = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [p[i], p[j]] = [p[j]!, p[i]!];
  }
  return p;
}

const isIdentity = (p: number[]) => p.every((v, i) => v === i);

/**
 * Orden de presentación de un paso. En `mcq`/`predict` la respuesta correcta suele ser la primera
 * en el contenido, así que se barajan. En `order` nunca se muestran ya ordenados.
 */
export function displayOrder(step: Step, rng: Rng = Math.random): number[] | undefined {
  if (step.type === 'mcq' || step.type === 'predict') return permutation(step.options.length, rng);
  if (step.type === 'order') {
    if (step.items.length < 2) return [0];
    for (let tries = 0; tries < 20; tries++) {
      const p = permutation(step.items.length, rng);
      if (!isIdentity(p)) return p;
    }
    return step.items.map((_, i) => i).reverse();
  }
  return undefined;
}
