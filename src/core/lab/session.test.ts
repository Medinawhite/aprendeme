import { describe, expect, it } from 'vitest';
import type { LabStep } from '../content/types';
import type { UnitSimulator } from '../sim/types';
import { createLabSession, evaluateGoals, isLabComplete, runCommand, writeFile } from './session';

/** Simulador de juguete: un contador y ficheros. */
interface Toy {
  n: number;
  files: Record<string, string>;
}
const toy: UnitSimulator<Toy> = {
  id: 'toy',
  createState: (setup, files) => ({ n: (setup as { n?: number } | null)?.n ?? 0, files: { ...files } }),
  run(state, line) {
    if (line === 'inc') state.n++;
    if (line === 'dec') state.n--;
    return { lines: [{ text: String(state.n) }], events: [`n:${state.n}`] };
  },
  prompt: () => '$ ',
  setFile: (s, p, c) => void (s.files[p] = c),
  getFile: (s, p) => s.files[p],
  checks: { counter: (s, arg: { eq: number }) => s.n === arg.eq },
};

const step = (goals: LabStep['goals']): LabStep => ({ id: 'x', type: 'lab', title: 't', mode: 'guided', brief: 'b', goals, hints: [], solution: [], files: { 'a.txt': 'hola' } });

describe('sesión de lab y motor de checks', () => {
  it('resuelve los checks genéricos y delega los de la unidad', () => {
    const s = createLabSession(
      toy,
      step([
        { text: 'ran', check: { ran: '^inc$' } },
        { text: 'event', check: { event: '^n:2$' } },
        { text: 'unidad', check: { counter: { eq: 2 } } },
        { text: 'file', check: { file: { path: 'a.txt', regex: '^HOLA', flags: 'i' } } },
        { text: 'combinado', check: { all: [{ not: { file: { path: 'b.txt', absent: true } } }, { any: [{ ran: 'nunca' }, { counter: { eq: 2 } }] }] } },
      ]),
    );
    expect(evaluateGoals(s)).toEqual([3]);
    runCommand(s, 'inc');
    runCommand(s, 'inc');
    writeFile(s, 'b.txt', '');
    expect(evaluateGoals(s)).toEqual([0, 1, 2, 4]);
    expect(isLabComplete(s)).toBe(true);
  });

  it('los objetivos se enganchan aunque el estado cambie después (latch)', () => {
    const s = createLabSession(toy, step([{ text: 'llegar a 1', check: { counter: { eq: 1 } } }]));
    runCommand(s, 'inc');
    evaluateGoals(s);
    runCommand(s, 'dec');
    evaluateGoals(s);
    expect(s.done).toEqual([true]);
  });

  it('`ran` ve cada comando de una línea encadenada', () => {
    const s = createLabSession(toy, step([{ text: 'x', check: { ran: '^dec$' } }]));
    runCommand(s, 'inc && dec');
    expect(evaluateGoals(s)).toEqual([0]);
  });
});
