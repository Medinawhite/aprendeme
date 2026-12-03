import { createContext, useContext } from 'react';
import type { Catalog, UnitContent } from './catalog';

export const CatalogContext = createContext<Catalog | null>(null);

export function useCatalog(): Catalog {
  const c = useContext(CatalogContext);
  if (!c) throw new Error('useCatalog() fuera de <CatalogProvider>');
  return c;
}

export function useUnit(id: string | undefined): UnitContent | undefined {
  const catalog = useCatalog();
  return id ? catalog.unit(id) : undefined;
}
