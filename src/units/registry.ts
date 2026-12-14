import type { UnitRegistry } from '@core/units';

/**
 * Registro de unidades con código propio (academia-spec §4.3). Clave = `simulator` de `content/units.json`.
 * Añadir una unidad con simulador: crear `src/units/<id>/` y registrarla aquí. `src/core` no cambia.
 * Cada simulador va en su propio fichero y solo se descarga al abrir un lab de esa unidad.
 */
export const unitRegistry: UnitRegistry = {
  docker: { id: 'docker', loadSimulator: () => import('./docker').then((m) => m.dockerSimulator as never) },
  kubernetes: { id: 'kubernetes', loadSimulator: () => import('./kubernetes').then((m) => m.kubernetesSimulator as never) },
};
