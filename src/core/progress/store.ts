import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { LessonAttempt, LessonSummary } from '../lesson/engine';
import { emptySave, SAVE_KEY, type LabRecord, type LessonRecord, type SaveV1 } from './types';

interface ProgressActions {
  setLastVisited(unit: string, lessonId?: string): void;
  /** Guarda el intento en curso. Una lección completada que se repite sigue contando como completada. */
  saveAttempt(lessonId: string, attempt: LessonAttempt): void;
  /** Cierra el intento: puntuaciones, pasos a repasar y fecha. */
  finishLesson(lessonId: string, summary: LessonSummary): void;
  /** Lab completado. Se guarda el mejor resultado: menos pistas y, si alguna vez se hizo sin mirar la solución, sin solución. */
  recordLab(lessonId: string, stepId: string, result: LabRecord): void;
  /** Descarta el intento en curso (p. ej. «Repetir lección»). */
  discardAttempt(lessonId: string): void;
  /** Borra todo el progreso (Ajustes, con confirmación en la UI). */
  reset(): void;
}

export type ProgressState = SaveV1 & ProgressActions;

/**
 * Progreso persistente en `localStorage` (clave `aprendeme:v1`).
 * En la Fase 1 solo se registra la última unidad visitada; lecciones, entrevistas y logros llegan después.
 */
export const useProgress = create<ProgressState>()(
  persist(
    (set) => ({
      ...emptySave(),
      setLastVisited: (unit, lessonId) =>
        set((s) =>
          s.lastVisited?.unit === unit && s.lastVisited.lessonId === lessonId
            ? s
            : { lastVisited: lessonId ? { unit, lessonId } : { unit } },
        ),
      saveAttempt: (lessonId, attempt) =>
        set((s) => {
          const prev = s.lessons[lessonId];
          const rec: LessonRecord = { ...prev, status: prev?.status ?? 'in-progress', stepIndex: attempt.position, attempt };
          return { lessons: { ...s.lessons, [lessonId]: rec } };
        }),
      finishLesson: (lessonId, summary) =>
        set((s) => {
          const prev = s.lessons[lessonId];
          const { attempt: _attempt, stepIndex: _stepIndex, ...rest } = prev ?? { status: 'completed' as const };
          const rec: LessonRecord = {
            ...rest,
            status: 'completed',
            lastScore: summary.score,
            bestScore: Math.max(summary.score, prev?.bestScore ?? 0),
            completedAt: new Date().toISOString(),
            toReview: summary.toReview,
          };
          return { lessons: { ...s.lessons, [lessonId]: rec } };
        }),
      recordLab: (lessonId, stepId, result) =>
        set((s) => {
          const prev = s.lessons[lessonId];
          const old = prev?.labs?.[stepId];
          const best: LabRecord = old
            ? { usedHints: Math.min(old.usedHints, result.usedHints), usedSolution: old.usedSolution && result.usedSolution }
            : result;
          const rec: LessonRecord = { ...prev, status: prev?.status ?? 'in-progress', labs: { ...prev?.labs, [stepId]: best } };
          return { lessons: { ...s.lessons, [lessonId]: rec } };
        }),
      discardAttempt: (lessonId) =>
        set((s) => {
          const prev = s.lessons[lessonId];
          if (!prev?.attempt) return s;
          const { attempt: _attempt, stepIndex: _stepIndex, ...rest } = prev;
          // Si no se había completado nunca, vuelve a «sin empezar».
          if (rest.status === 'in-progress') {
            const { [lessonId]: _gone, ...others } = s.lessons;
            return { lessons: others };
          }
          return { lessons: { ...s.lessons, [lessonId]: rest } };
        }),
      reset: () => set(emptySave()),
    }),
    {
      name: SAVE_KEY,
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: ({ version, lessons, interviews, achievements, settings, lastVisited }): SaveV1 => ({
        version,
        lessons,
        interviews,
        achievements,
        settings,
        ...(lastVisited ? { lastVisited } : {}),
      }),
      // Punto de entrada para futuras migraciones (v1 → v2…). Ante datos irreconocibles, se empieza de cero.
      migrate: (persisted, fromVersion) => {
        if (fromVersion === 1 && persisted && typeof persisted === 'object') return persisted as SaveV1;
        return emptySave();
      },
    },
  ),
);

/** Instantánea de solo datos (sin acciones), para los cálculos puros de `selectors.ts`. */
export function useSave(): SaveV1 {
  const s = useProgress();
  return s;
}
