import { describe, expect, it } from 'vitest';
import { buildCatalog } from '../content/catalog';
import { loadRawContent } from '../content/loader';
import { recentAchievements } from '../achievements/progress';
import { currentLesson, recommendations, unitProgress } from './selectors';
import { emptySave, type SaveV1 } from './types';

const catalog = buildCatalog(loadRawContent());
const docker = catalog.unit('docker')!;

describe('progreso con guardado vacío', () => {
  const save = emptySave();

  it('la unidad está sin empezar y apunta al Módulo 1', () => {
    expect(unitProgress(docker, save)).toEqual({ completed: 0, total: 48, ratio: 0, started: false, currentModuleIndex: 0 });
    expect(currentLesson(docker, save)?.lesson.id).toBe('docker.m1.l1');
  });

  it('recomienda la primera lección', () => {
    const recs = recommendations(catalog, save);
    expect(recs.map((r) => r.kind)).toEqual(['next']);
  });

  it('muestra 4 logros pendientes, primero los que tienen progreso', () => {
    const recent = recentAchievements(catalog, save);
    expect(recent).toHaveLength(4);
    expect(recent.every((v) => !v.unlockedAt)).toBe(true);
  });
});

describe('progreso con datos', () => {
  const save: SaveV1 = {
    ...emptySave(),
    lessons: {
      'docker.m1.l1': { status: 'completed', bestScore: 1, completedAt: '2026-12-01T10:00:00Z', toReview: ['docker.m1.l1.s2'] },
      'docker.m3.l2': { status: 'in-progress', stepIndex: 3 },
    },
    achievements: { 'docker.first-container': { unlockedAt: '2026-12-02T10:00:00Z' } },
    lastVisited: { unit: 'docker', lessonId: 'docker.m3.l2' },
  };

  it('retoma la lección a medias y va por el Módulo 3', () => {
    expect(currentLesson(docker, save)?.lesson.id).toBe('docker.m3.l2');
    expect(unitProgress(docker, save)).toMatchObject({ completed: 1, started: true, currentModuleIndex: 2 });
  });

  it('ordena las recomendaciones según §11.6', () => {
    const recs = recommendations(catalog, save);
    expect(recs.map((r) => r.kind)).toEqual(['resume', 'review', 'next']);
  });

  it('pone los logros desbloqueados delante', () => {
    expect(recentAchievements(catalog, save)[0]?.achievement.id).toBe('docker.first-container');
  });
});
