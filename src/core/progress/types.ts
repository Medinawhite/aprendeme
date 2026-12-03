/** Esquema de guardado (academia-spec §9.1). Versionado: cada cambio incompatible sube `version` con su migración. */

export interface LabRecord {
  usedHints: number;
  usedSolution: boolean;
}

export interface LessonRecord {
  status: 'in-progress' | 'completed';
  /** Paso actual, para retomar. */
  stepIndex?: number;
  bestScore?: number;
  lastScore?: number;
  completedAt?: string;
  /** Pasos marcados «a repasar». */
  toReview?: string[];
  labs?: Record<string, LabRecord>;
}

export interface InterviewAttempt {
  at: string;
  score: number;
  breakdown: Record<string, number>;
  weak: string[];
}

export type AchievementRecord = { unlockedAt: string } | { progress: number };

export interface Settings {
  evaluator: 'self' | 'ai';
  reducedMotion?: boolean;
  sound?: boolean;
}

export interface SaveV1 {
  version: 1;
  lessons: Record<string, LessonRecord>;
  interviews: Record<string, { attempts: InterviewAttempt[] }>;
  achievements: Record<string, AchievementRecord>;
  settings: Settings;
  lastVisited?: { unit: string; lessonId?: string };
}

export const SAVE_KEY = 'aprendeme:v1';

export function emptySave(): SaveV1 {
  return { version: 1, lessons: {}, interviews: {}, achievements: {}, settings: { evaluator: 'self' } };
}
