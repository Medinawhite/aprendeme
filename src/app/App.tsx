import { useEffect } from 'react';
import { createHashRouter, RouterProvider } from 'react-router';
import { AchievementToasts } from '@core/achievements';
import { CatalogProvider, type Catalog } from '@core/content';
import { UnitRegistryProvider, type UnitRegistry } from '@core/units';
import { achievementColor } from './colors';
import { routes } from './routes';

const router = createHashRouter(routes);

interface AppProps {
  catalog: Catalog;
  registry: UnitRegistry;
}

export function App({ catalog, registry }: AppProps) {
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    for (const u of catalog.units) {
      if (u.entry.simulator && !registry[u.entry.simulator])
        console.warn(`[unidades] ${u.entry.id} declara el simulador "${u.entry.simulator}", pero no está en src/units/registry.ts`);
    }
  }, [catalog, registry]);

  return (
    <CatalogProvider catalog={catalog}>
      <UnitRegistryProvider registry={registry}>
        <RouterProvider router={router} />
        <AchievementToasts colorFor={(id) => achievementColor(catalog, id)} />
      </UnitRegistryProvider>
    </CatalogProvider>
  );
}
