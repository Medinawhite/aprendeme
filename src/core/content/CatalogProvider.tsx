import type { ReactNode } from 'react';
import type { Catalog } from './catalog';
import { CatalogContext } from './context';

export function CatalogProvider({ catalog, children }: { catalog: Catalog; children: ReactNode }) {
  return <CatalogContext.Provider value={catalog}>{children}</CatalogContext.Provider>;
}
