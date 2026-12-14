import type { UnitRegistry } from '@core/units';
import { dockerUnit } from './docker';
import { kubernetesUnit } from './kubernetes';

/**
 * Registro de unidades con código propio (academia-spec §4.3). Clave = `simulator` de `content/units.json`.
 * Añadir una unidad con simulador: crear `src/units/<id>/` y registrarla aquí. `src/core` no cambia.
 */
export const unitRegistry: UnitRegistry = {
  [dockerUnit.id]: dockerUnit,
  [kubernetesUnit.id]: kubernetesUnit,
};
