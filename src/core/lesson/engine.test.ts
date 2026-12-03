import { describe, expect, it } from 'vitest';
import { buildCatalog } from '../content/catalog';
import { loadRawContent } from '../content/loader';
import type { FillStep, Lesson, Step } from '../content/types';
import { correctDraft, displayOrder, isAnswerable, isComplete, isCorrect, normalizeFill, type Draft } from './answers';
import { advance, recordOutcome, restoreAttempt, segments, startAttempt, summarize, type LessonAttempt } from './engine';

const catalog = buildCatalog(loadRawContent());
const allSteps: Step[] = catalog.units.flatMap((u) => [
  ...u.lessons.flatMap((r) => r.lesson.steps),
  ...u.interviews.junior.steps,
  ...u.interviews.mid.steps,
]);

const lesson: Lesson = {
  id: 'x.m1.l1',
  title: 't',
  level: 'J',
  minutes: 5,
  tags: [],
  steps: [
    { id: 'x.m1.l1.s1', type: 'theory', title: 'T', body: 'b' },
    { id: 'x.m1.l1.s2', type: 'truefalse', prompt: 'p', answer: true, explain: 'e' },
    { id: 'x.m1.l1.s3', type: 'mcq', prompt: 'p', options: ['a', 'b'], answer: 0, explain: 'e' },
    { id: 'x.m1.l1.s4', type: 'truefalse', prompt: 'p', answer: false, explain: 'e' },
  ],
};

function play(outcomes: ('ok' | 'fail' | 'done')[]): LessonAttempt {
  let a = startAttempt(lesson);
  for (const o of outcomes) a = advance(recordOutcome(a, o));
  return a;
}

describe('corrección con el contenido real', () => {
  const answerable = allSteps.filter(isAnswerable);

  it(`la respuesta correcta de los ${answerable.length} pasos con respuesta se acepta`, () => {
    for (const s of answerable) {
      const d = correctDraft(s);
      expect(isComplete(s, d), s.id).toBe(true);
      expect(isCorrect(s, d), s.id).toBe(true);
    }
  });

  it('todas las alternativas de los fill se aceptan, con espacios de más', () => {
    for (const s of allSteps) if (s.type === 'fill') for (const a of s.answers) expect(isCorrect(s, { text: `  ${a}  ` }), s.id).toBe(true);
  });

  it('una respuesta incorrecta se rechaza', () => {
    for (const s of answerable) {
      const wrong: Draft =
        s.type === 'mcq' || s.type === 'predict'
          ? { choice: (s.answer + 1) % s.options.length }
          : s.type === 'truefalse'
            ? { value: !s.answer }
            : s.type === 'fill'
              ? { text: 'respuesta-equivocada' }
              : s.type === 'order'
                ? { picked: s.items.map((_, i) => i).reverse() }
                : { line: s.answerLine === 1 ? 2 : 1 };
      expect(isCorrect(s, wrong), s.id).toBe(false);
    }
  });
});

describe('respuestas', () => {
  it('fill: colapsa espacios y respeta mayúsculas', () => {
    expect(normalizeFill('  docker   run  ')).toBe('docker run');
    const s: FillStep = { id: 'a.s1', type: 'fill', template: '___', answers: ['ExitCode'], explain: 'e' };
    expect(isCorrect(s, { text: 'exitcode' })).toBe(false);
  });

  it('order nunca se presenta ya ordenado y mcq baraja', () => {
    const order = allSteps.find((s) => s.type === 'order')!;
    for (let i = 0; i < 50; i++) expect(displayOrder(order)).not.toEqual(order.type === 'order' && order.items.map((_, k) => k));
    const seen = new Set<number>();
    const mcq = allSteps.find((s) => s.type === 'mcq')!;
    for (let i = 0; i < 50; i++) seen.add(displayOrder(mcq)![0]!);
    expect(seen.size).toBeGreaterThan(1);
  });
});

describe('cola y puntuación (academia-spec §6)', () => {
  it('todo bien a la primera', () => {
    const a = play(['done', 'ok', 'ok', 'ok']);
    expect(a.position).toBe(4);
    expect(summarize(lesson, a)).toMatchObject({ answerable: 3, firstTry: 3, score: 1, toReview: [] });
  });

  it('un fallo se reencola al final una sola vez', () => {
    let a = play(['done', 'fail']);
    expect(a.queue).toHaveLength(5);
    expect(a.queue[4]).toEqual({ stepId: 'x.m1.l1.s2', retry: true });
    a = play(['done', 'fail', 'ok', 'ok', 'fail']);
    expect(a.queue).toHaveLength(5);
    expect(summarize(lesson, a)).toMatchObject({ firstTry: 2, toReview: ['x.m1.l1.s2'], comebacks: [] });
  });

  it('acertar en el reintento es un comeback y no cuenta como acierto a la primera', () => {
    const a = play(['done', 'fail', 'ok', 'ok', 'ok']);
    expect(summarize(lesson, a)).toMatchObject({ firstTry: 2, score: 2 / 3, toReview: [], comebacks: ['x.m1.l1.s2'] });
  });

  it('segmentos: verde, rojo, actual y pendiente', () => {
    expect(segments(play(['done', 'fail']))).toEqual(['ok', 'fail', 'current', 'pending', 'pending']);
  });

  it('restaurar: retoma donde se quedó y descarta intentos que no encajan con el contenido', () => {
    const a = play(['done', 'fail']);
    expect(restoreAttempt(lesson, JSON.parse(JSON.stringify(a)))).toEqual(a);
    // Cerró la página con el feedback abierto: el resultado ya estaba guardado, se pasa al siguiente.
    const mid = recordOutcome(play(['done']), 'ok');
    expect(restoreAttempt(lesson, mid)?.position).toBe(2);
    expect(restoreAttempt(lesson, { queue: [{ stepId: 'otro', retry: false }], position: 0 })).toBeUndefined();
    expect(restoreAttempt(lesson, null)).toBeUndefined();
  });
});
