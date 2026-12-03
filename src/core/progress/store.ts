import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { emptySave, SAVE_KEY, type SaveV1 } from './types';

interface ProgressActions {
  setLastVisited(unit: string, lessonId?: string): void;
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
