/**
 * Exportar e importar el progreso (academia-spec §9.1, Ajustes). Puro y sin dependencias:
 * el fichero lo genera y lo lee la propia app, pero se comprueba igualmente antes de sustituir nada.
 */
import { emptySave, type SaveV1 } from './types';

export const BACKUP_APP = 'aprendeme';

export interface BackupFile {
  app: typeof BACKUP_APP;
  exportedAt: string;
  save: SaveV1;
}

export function makeBackup(save: SaveV1, now = new Date()): BackupFile {
  const { version, lessons, interviews, achievements, settings, lastVisited } = save;
  return { app: BACKUP_APP, exportedAt: now.toISOString(), save: { version, lessons, interviews, achievements, settings, ...(lastVisited ? { lastVisited } : {}) } };
}

export function backupFileName(now = new Date()): string {
  return `aprendeme-progreso-${now.toISOString().slice(0, 10)}.json`;
}

export type ParseResult = { ok: true; save: SaveV1 } | { ok: false; error: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const LESSON_STATUS = new Set(['in-progress', 'completed']);

/**
 * Lee un fichero de progreso. Acepta el formato de exportación (`{ app, save }`), un `SaveV1` suelto
 * y lo que Zustand guarda en `localStorage` (`{ state, version }`).
 */
export function parseBackup(text: string): ParseResult {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, error: 'El fichero no es un JSON válido.' };
  }
  if (!isObj(data)) return { ok: false, error: 'El fichero no contiene un progreso de Aprendeme.' };
  const raw = isObj(data.save) ? data.save : isObj(data.state) ? data.state : data;
  if (raw.version !== 1) {
    return { ok: false, error: typeof raw.version === 'number' ? `Versión de progreso no compatible (${raw.version}).` : 'El fichero no contiene un progreso de Aprendeme.' };
  }
  if (!isObj(raw.lessons)) return { ok: false, error: 'Falta la lista de lecciones.' };
  for (const [id, rec] of Object.entries(raw.lessons)) {
    if (!isObj(rec) || !LESSON_STATUS.has(rec.status as string)) return { ok: false, error: `La lección ${id} tiene un estado inválido.` };
  }
  const base = emptySave();
  const interviews = isObj(raw.interviews) ? raw.interviews : base.interviews;
  for (const [id, iv] of Object.entries(interviews)) {
    if (!isObj(iv) || !Array.isArray(iv.attempts)) return { ok: false, error: `La entrevista ${id} tiene un formato inválido.` };
  }
  const achievements = isObj(raw.achievements) ? raw.achievements : base.achievements;
  const save: SaveV1 = {
    version: 1,
    lessons: raw.lessons as SaveV1['lessons'],
    interviews: interviews as SaveV1['interviews'],
    achievements: achievements as SaveV1['achievements'],
    settings: { ...base.settings, ...(isObj(raw.settings) ? (raw.settings as Partial<SaveV1['settings']>) : {}) },
    ...(isObj(raw.lastVisited) && typeof raw.lastVisited.unit === 'string' ? { lastVisited: raw.lastVisited as SaveV1['lastVisited'] & object } : {}),
  };
  return { ok: true, save };
}
