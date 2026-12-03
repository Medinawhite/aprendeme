import type { UnitPlugin } from '@core/units';

/**
 * Unidad Docker. El simulador (docker-spec §4) se implementa en la Fase 3;
 * hasta entonces la unidad se registra sin él y sus labs no se pueden abrir.
 */
export const dockerUnit: UnitPlugin = {
  id: 'docker',
};
