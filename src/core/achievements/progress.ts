/**
 * Motor de logros (academia-spec §9.2): progreso n/m de cada regla y cuáles se cumplen ya.
 * Puro: lo usan las insignias y `AchievementToasts`, que los desbloquea al cambiar el progreso.
 */
import type { Catalog } from '../content/catalog';
import type { Achievement } from '../content/types';
import { lessonStatus } from '../progress/selectors';
import type { SaveV1 } from '../progress/types';

export interface AchievementView {
  achievement: Achievement;
  unlockedAt?: string;
  /** Progreso hacia el logro, si la regla es contable. */
  progress?: { current: number; target: number };
}

function lessonIdsForRule(catalog: Catalog, a: Achievement): string[] | undefined {
  const r = a.rule;
  const moduleLessons = (moduleId: string) =>
    catalog.units.flatMap((u) => u.modules.filter((m) => m.id === moduleId).flatMap((m) => m.lessons.map((l) => l.id)));
  switch (r.type) {
    case 'lessons-completed':
      return r.lessons ?? (r.module ? moduleLessons(r.module) : []);
    case 'module-completed':
      return moduleLessons(r.module);
    case 'unit-completed':
      return catalog.unit(r.unit)?.lessons.map((x) => x.lesson.id) ?? [];
    default:
      return undefined;
  }
}

function labsCleanCount(save: SaveV1, lessonIds?: string[]): number {
  return Object.entries(save.lessons)
    .filter(([id]) => !lessonIds || lessonIds.includes(id))
    .flatMap(([, rec]) => Object.values(rec.labs ?? {}))
    .filter((lab) => lab.usedHints === 0 && !lab.usedSolution).length;
}

export function achievementProgress(catalog: Catalog, save: SaveV1, a: Achievement): AchievementView['progress'] {
  const r = a.rule;
  const ids = lessonIdsForRule(catalog, a);
  if (ids) return { current: ids.filter((id) => lessonStatus(save, id) === 'completed').length, target: ids.length };
  switch (r.type) {
    case 'troubleshooting-count': {
      const unit = catalog.unit(r.unit);
      const done = unit?.lessons.filter((x) => x.lesson.kind === 'troubleshooting' && lessonStatus(save, x.lesson.id) === 'completed').length ?? 0;
      return { current: Math.min(done, r.count), target: r.count };
    }
    case 'perfect-lesson': {
      const perfect = Object.values(save.lessons).filter((l) => l.status === 'completed' && l.bestScore === 1).length;
      return { current: Math.min(perfect, r.count), target: r.count };
    }
    case 'labs-without-hints-count':
      return { current: Math.min(labsCleanCount(save), r.count), target: r.count };
    case 'labs-without-hints':
      return { current: r.lessons.filter((id) => lessonStatus(save, id) === 'completed' && labsCleanCount(save, [id]) > 0).length, target: r.lessons.length };
    default:
      return undefined;
  }
}

/** ¿Se cumple ya la regla? Las contables se cumplen al llegar a su objetivo (academia-spec §9.2). */
export function isAchieved(catalog: Catalog, save: SaveV1, a: Achievement): boolean {
  const r = a.rule;
  switch (r.type) {
    case 'lesson-completed':
      return lessonStatus(save, r.lesson) === 'completed';
    case 'interview-score':
      return (save.interviews[r.interview]?.attempts ?? []).some((at) => at.score >= r.min);
    case 'interview-improvement':
      return Object.values(save.interviews).some(({ attempts }) => attempts.some((at, i) => i > 0 && at.score - attempts[i - 1]!.score >= r.delta));
    case 'comeback':
      return Object.values(save.lessons).some((l) => l.comeback);
    default: {
      const p = achievementProgress(catalog, save, a);
      return Boolean(p && p.target > 0 && p.current >= p.target);
    }
  }
}

/** Logros que se cumplen y aún no están desbloqueados. */
export function pendingUnlocks(catalog: Catalog, save: SaveV1): Achievement[] {
  return catalog.achievements.filter((a) => !(save.achievements[a.id] && 'unlockedAt' in save.achievements[a.id]!) && isAchieved(catalog, save, a));
}

export function achievementViews(catalog: Catalog, save: SaveV1): AchievementView[] {
  return catalog.achievements.map((achievement) => {
    const rec = save.achievements[achievement.id];
    const unlockedAt = rec && 'unlockedAt' in rec ? rec.unlockedAt : undefined;
    const progress = achievementProgress(catalog, save, achievement);
    return { achievement, ...(unlockedAt ? { unlockedAt } : {}), ...(progress ? { progress } : {}) };
  });
}

/**
 * «Logros recientes» de Inicio (academia-spec §11.1): hasta 3 desbloqueados (los más recientes)
 * y, al final, pendientes con progreso, ordenados por lo cerca que están.
 */
export function recentAchievements(catalog: Catalog, save: SaveV1, count = 4): AchievementView[] {
  const views = achievementViews(catalog, save);
  const unlocked = views
    .filter((v) => v.unlockedAt)
    .sort((a, b) => (b.unlockedAt ?? '').localeCompare(a.unlockedAt ?? ''))
    .slice(0, count - 1);
  const ratio = (v: AchievementView) => (v.progress && v.progress.target ? v.progress.current / v.progress.target : -1);
  const pending = views
    .filter((v) => !v.unlockedAt)
    .map((v, i) => ({ v, i }))
    .sort((a, b) => ratio(b.v) - ratio(a.v) || a.i - b.i)
    .map(({ v }) => v);
  return [...unlocked, ...pending].slice(0, count);
}
