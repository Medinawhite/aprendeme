import type { UnitSimulator } from '../sim/types';

/**
 * Lo que una unidad aporta en código. El contenido (lecciones, entrevistas…) vive en `content/`;
 * aquí solo lo que no se puede expresar como datos, como el simulador de consola.
 * Una unidad sin labs puede no registrar nada.
 */
export interface UnitPlugin {
  id: string;
  simulator?: UnitSimulator;
}

export type UnitRegistry = Readonly<Record<string, UnitPlugin>>;
