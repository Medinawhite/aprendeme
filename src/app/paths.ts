import type { InterviewKey } from '@core/content';

/** Rutas de la app en un solo sitio (academia-spec §11). */
export const paths = {
  home: () => '/',
  unit: (unit: string) => `/u/${unit}`,
  lesson: (unit: string, lessonId: string) => `/u/${unit}/l/${lessonId}`,
  sandbox: (unit: string) => `/u/${unit}/sandbox`,
  interview: (unit: string, level: InterviewKey) => `/u/${unit}/interview/${level}`,
  interviews: () => '/entrevistas',
  achievements: () => '/logros',
  settings: () => '/ajustes',
};
