/**
 * Sesión de un lab: estado del simulador, comandos ejecutados, eventos y objetivos enganchados (latch).
 * Pura (sin React): la usan la vista del lab y el golden test de cada unidad.
 */
import type { LabStep } from '../content/types';
import { splitCommands } from '../sim/shell';
import type { SimResult, UnitSimulator } from '../sim/types';
import { evaluateCheck } from './checks';

export interface LabSession<S = unknown> {
  sim: UnitSimulator<S>;
  step: LabStep;
  state: S;
  ran: string[];
  events: string[];
  /** Objetivos cumplidos. Una vez a `true` no vuelven a `false` (academia-spec §4.4). */
  done: boolean[];
}

export function createLabSession<S>(sim: UnitSimulator<S>, step: LabStep): LabSession<S> {
  const session: LabSession<S> = {
    sim,
    step,
    state: sim.createState(step.setup ?? null, { ...(step.files ?? {}) }),
    ran: [],
    events: [],
    done: step.goals.map(() => false),
  };
  return session;
}

/** Objetivos que se cumplen ahora mismo, sin tocar el latch (para el golden test de los troubleshoot). */
export function goalsNow<S>(session: LabSession<S>): boolean[] {
  return session.step.goals.map((g) => evaluateCheck(g.check, session));
}

/** Evalúa los objetivos y engancha los cumplidos. Devuelve los índices recién completados. */
export function evaluateGoals<S>(session: LabSession<S>): number[] {
  const fresh: number[] = [];
  session.step.goals.forEach((g, i) => {
    if (!session.done[i] && evaluateCheck(g.check, session)) {
      session.done[i] = true;
      fresh.push(i);
    }
  });
  return fresh;
}

export function isLabComplete<S>(session: LabSession<S>): boolean {
  return session.done.every(Boolean);
}

export function runCommand<S>(session: LabSession<S>, line: string): SimResult {
  const trimmed = line.trim();
  if (trimmed) session.ran.push(...splitCommands(trimmed));
  const result = session.sim.run(session.state, line);
  if (result.events?.length) session.events.push(...result.events);
  return result;
}

export function writeFile<S>(session: LabSession<S>, path: string, content: string): void {
  session.sim.setFile(session.state, path, content);
}
