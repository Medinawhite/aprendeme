import type { ReactNode } from 'react';
import { RegistryContext } from './context';
import type { UnitRegistry } from './types';

export function UnitRegistryProvider({ registry, children }: { registry: UnitRegistry; children: ReactNode }) {
  return <RegistryContext.Provider value={registry}>{children}</RegistryContext.Provider>;
}
