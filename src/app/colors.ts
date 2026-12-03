import type { Catalog } from '@core/content';

/** Color de un logro: el de su unidad (`docker.port-hunter` → Docker) o el de marca para los de la academia. */
export function achievementColor(catalog: Catalog, achievementId: string): string {
  const unitId = achievementId.split('.')[0] ?? '';
  return catalog.unit(unitId)?.entry.color ?? 'var(--brand)';
}
