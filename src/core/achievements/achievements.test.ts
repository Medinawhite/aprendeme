import { describe, expect, it } from 'vitest';
import { buildCatalog } from '../content/catalog';
import { loadRawContent } from '../content/loader';
import type { Achievement } from '../content/types';
import { emptySave, type LessonRecord, type SaveV1 } from '../progress/types';
import { isAchieved, pendingUnlocks } from './progress';

const catalog = buildCatalog(loadRawContent());
const docker = catalog.unit('docker')!;
const done: LessonRecord = { status: 'completed', bestScore: 0.8 };
const withLessons = (ids: string[], extra: Partial<SaveV1> = {}): SaveV1 => ({
  ...emptySave(),
  lessons: Object.fromEntries(ids.map((id) => [id, done])),
  ...extra,
});
const pending = (save: SaveV1) => pendingUnlocks(catalog, save).map((a) => a.id);
const rule = (r: Achievement['rule']): Achievement => ({ id: 'x.test', title: 't', description: 'd', icon: 'cube', rule: r });

describe('motor de logros (academia-spec §9.2)', () => {
  it('sin progreso no se desbloquea nada', () => {
    expect(pending(emptySave())).toEqual([]);
  });

  it('lesson-completed: «Primer contenedor» al completar docker.m1.l4', () => {
    expect(pending(withLessons(['docker.m1.l4']))).toEqual(['docker.first-container']);
  });

  it('un logro ya desbloqueado no vuelve a salir', () => {
    const save = withLessons(['docker.m1.l4'], { achievements: { 'docker.first-container': { unlockedAt: '2026-12-01T00:00:00Z' } } });
    expect(pending(save)).toEqual([]);
  });

  it('labs-without-hints: solo cuenta si los labs se hicieron sin pistas ni solución', () => {
    const lab = (usedHints: number): LessonRecord => ({ ...done, labs: { lab: { usedHints, usedSolution: false } } });
    const clean = { ...emptySave(), lessons: { 'docker.m3.l2': lab(0), 'docker.m6.l3': lab(0) } };
    const hinted = { ...emptySave(), lessons: { 'docker.m3.l2': lab(0), 'docker.m6.l3': lab(1) } };
    expect(pending(clean)).toContain('docker.port-hunter');
    expect(pending(hinted)).not.toContain('docker.port-hunter');
  });

  it('troubleshooting-count y module-completed', () => {
    const ts = docker.lessons.filter((x) => x.lesson.kind === 'troubleshooting').map((x) => x.lesson.id);
    expect(pending(withLessons(ts.slice(0, 2)))).toEqual([]);
    expect(pending(withLessons(ts.slice(0, 3)))).toEqual(['docker.troubleshooter']);
    const m4 = docker.modules.find((m) => m.id === 'docker.m4')!.lessons.map((l) => l.id);
    expect(pending(withLessons(m4))).toContain('docker.dockerfile-artisan');
  });

  it('unit-completed: completar toda la unidad desbloquea todo salvo las entrevistas y lo que pide labs limpios', () => {
    const all = docker.lessons.map((x) => x.lesson.id);
    const ids = pending(withLessons(all));
    expect(ids).toContain('docker.captain');
    expect(ids).toContain('docker.on-call');
    expect(ids).not.toContain('docker.junior-ready');
  });

  it('reglas de entrevista y comeback', () => {
    const attempts = (...scores: number[]) => scores.map((score) => ({ at: '2026-12-01T00:00:00Z', score, breakdown: {}, weak: [] }));
    const iv = (scores: number[]): SaveV1 => ({ ...emptySave(), interviews: { 'docker.interview.junior': { attempts: attempts(...scores) } } });
    expect(pending(iv([60, 75]))).toEqual(expect.arrayContaining(['docker.junior-ready', 'academy.improvement']));
    expect(isAchieved(catalog, iv([50, 62]), rule({ type: 'interview-improvement', delta: 10 }))).toBe(true);
    expect(isAchieved(catalog, iv([50, 55]), rule({ type: 'interview-improvement', delta: 10 }))).toBe(false);
    const comeback: SaveV1 = { ...emptySave(), lessons: { 'docker.m1.l1': { ...done, comeback: true } } };
    expect(isAchieved(catalog, comeback, rule({ type: 'comeback' }))).toBe(true);
    expect(isAchieved(catalog, emptySave(), rule({ type: 'comeback' }))).toBe(false);
  });
});
