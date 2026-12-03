import { createContext, useContext } from 'react';
import type { UnitPlugin, UnitRegistry } from './types';

/**
 * El núcleo recibe el registro de unidades por contexto: así nunca importa `src/units/`
 * (academia-spec §4.1). Quien monta la app (`src/app`) le pasa `src/units/registry.ts`.
 */
export const RegistryContext = createContext<UnitRegistry>({});

export function useUnitPlugin(pluginId: string | undefined): UnitPlugin | undefined {
  const registry = useContext(RegistryContext);
  return pluginId ? registry[pluginId] : undefined;
}
