/**
 * Golden test (kubernetes-spec §4.11): cada `solution` completa su lab.
 * Recorre todos los pasos `lab` del contenido (lecciones y entrevistas).
 */
import { describe, expect, it } from 'vitest';
import { buildCatalog } from '@core/content/catalog';
import { loadRawContent } from '@core/content/loader';
import type { LabStep } from '@core/content/types';
import { createLabSession, evaluateGoals, goalsNow, runCommand, writeFile } from '@core/lab/session';
import { kubernetesSimulator } from '../index';

const unit = buildCatalog(loadRawContent(), { includeDrafts: true }).unit('kubernetes')!;

const labs: { where: string; step: LabStep; troubleshoot: boolean }[] = [];
for (const m of unit.modules) {
  for (const l of m.lessons) for (const s of l.steps) if (s.type === 'lab') labs.push({ where: l.id, step: s, troubleshoot: s.mode === 'troubleshoot' });
}
for (const iv of [unit.interviews.junior, unit.interviews.mid]) {
  for (const s of iv.steps) if (s.type === 'lab') labs.push({ where: iv.id, step: s as LabStep, troubleshoot: s.mode === 'troubleshoot' });
}

describe('golden: cada solución completa su lab', () => {
  // Crece con cada bloque de la unidad; al terminar serán 65.
  it('recorre todos los labs escritos', () => {
    expect(labs).toHaveLength(25);
  });

  it.each(labs.map((l) => [`${l.where} · ${l.step.id}`, l] as const))('%s', (_name, { step, troubleshoot }) => {
    const session = createLabSession(kubernetesSimulator, step);
    if (troubleshoot) {
      const initially = goalsNow(session)
        .map((ok, i) => (ok ? step.goals[i]!.text : null))
        .filter(Boolean);
      expect(initially, 'en un troubleshoot ningún objetivo debe cumplirse de inicio').toEqual([]);
    }
    for (const [path, content] of Object.entries(step.solutionFiles ?? {})) writeFile(session, path, content);
    evaluateGoals(session);
    const transcript: string[] = [];
    for (const line of step.solution) {
      const res = runCommand(session, line);
      transcript.push(`$ ${line}`, ...res.lines.map((l) => l.text));
      evaluateGoals(session);
    }
    const missing = step.goals.filter((_, i) => !session.done[i]).map((g) => g.text);
    expect(missing, `objetivos sin cumplir.\n${transcript.join('\n')}`).toEqual([]);
  });
});
