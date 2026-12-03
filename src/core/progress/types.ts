/** Esquema de guardado (academia-spec §9.1). Versionado: cada cambio incompatible sube `version` con su migración. */
import type { LessonAttempt } from '../lesson/engine';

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
  /** Alguna vez se acertó en el reintento una pregunta fallada (logro `comeback`). Opcional, sin cambiar de versión. */
  comeback?: boolean;
  /**
   * Intento en curso (cola con reencolados y resultados), para retomar la lección exactamente donde se dejó.
   * Campo opcional añadido a SaveV1 sin cambiar de versión: un guardado sin él sigue siendo válido.
   */
  attempt?: LessonAttempt;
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
