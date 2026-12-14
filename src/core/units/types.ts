import type { UnitSimulator } from '../sim/types';

/**
 * Lo que una unidad aporta en código. El contenido (lecciones, logros…) vive en `content/`;
 * aquí solo lo que no se puede expresar como datos, como el simulador de consola.
 * Una unidad sin labs puede no registrar nada.
 */
export interface UnitPlugin {
  id: string;
  /** Descarga el simulador de consola. Solo se llama al abrir un lab o el sandbox de esa unidad. */
  loadSimulator?(): Promise<UnitSimulator>;
}

export type UnitRegistry = Readonly<Record<string, UnitPlugin>>;
