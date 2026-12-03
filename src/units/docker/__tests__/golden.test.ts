/**
 * Golden test (docker-spec §4.14.1): cada `solution` completa su lab.
 * Recorre todos los pasos `lab` del contenido (lecciones y entrevistas).
 */
import { describe, expect, it } from 'vitest';
import { buildCatalog } from '@core/content/catalog';
import { loadRawContent } from '@core/content/loader';
import type { LabStep } from '@core/content/types';
import { createLabSession, evaluateGoals, goalsNow, runCommand, writeFile } from '@core/lab/session';
import { dockerSimulator } from '../index';

const docker = buildCatalog(loadRawContent()).unit('docker')!;

const labs: { where: string; step: LabStep; troubleshoot: boolean }[] = [];
for (const m of docker.modules) {
  for (const l of m.lessons) for (const s of l.steps) if (s.type === 'lab') labs.push({ where: l.id, step: s, troubleshoot: s.mode === 'troubleshoot' });
}
for (const iv of [docker.interviews.junior, docker.interviews.mid]) {
  for (const s of iv.steps) if (s.type === 'lab') labs.push({ where: iv.id, step: s as LabStep, troubleshoot: s.mode === 'troubleshoot' });
}

describe('golden: cada solución completa su lab', () => {
  it('recorre los 46 labs de las lecciones y los 4 de las entrevistas', () => {
    expect(labs).toHaveLength(50);
  });

  it.each(labs.map((l) => [`${l.where} · ${l.step.id}`, l] as const))('%s', (_name, { step, troubleshoot }) => {
    const session = createLabSession(dockerSimulator, step);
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
