import { createContext, useContext, useEffect, useState } from 'react';
import type { UnitSimulator } from '../sim/types';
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

const loaded = new Map<UnitPlugin, UnitSimulator>();

/**
 * Simulador de una unidad, descargado la primera vez que hace falta. Si la descarga falla
 * (sin conexión), queda sin simulador: los labs se pueden saltar y la lección sigue.
 */
export function useUnitSimulator(pluginId: string | undefined): { simulator?: UnitSimulator; loading: boolean } {
  const plugin = useUnitPlugin(pluginId);
  const [settled, setSettled] = useState<UnitPlugin>();
  const simulator = plugin && loaded.get(plugin);
  useEffect(() => {
    if (!plugin?.loadSimulator || loaded.has(plugin)) return;
    let alive = true;
    plugin
      .loadSimulator()
      .then((s) => void loaded.set(plugin, s), (e: unknown) => console.error('[unidades] no se pudo cargar el simulador', e))
      .finally(() => alive && setSettled(plugin));
    return () => {
      alive = false;
    };
  }, [plugin]);
  return { ...(simulator ? { simulator } : {}), loading: Boolean(plugin?.loadSimulator) && !simulator && settled !== plugin };
}
