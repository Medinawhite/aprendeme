import type { Level, UnitStats } from '@core/content';

export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** `J → J/M → M` */
export const levelRange = (levels: Level[]) => levels.join(' → ');

/** `9 módulos · 40 lecciones · 8 troubleshooting · 2 entrevistas` */
export function unitSummary(stats: UnitStats, opts: { interviews?: boolean } = {}): string {
  const parts = [
    plural(stats.modules, 'módulo', 'módulos'),
    plural(stats.lessons, 'lección', 'lecciones'),
    `${stats.troubleshooting} troubleshooting`,
  ];
  if (opts.interviews !== false && stats.interviews) parts.push(plural(stats.interviews, 'entrevista', 'entrevistas'));
  return parts.join(' · ');
}

export const percent = (ratio: number) => `${Math.round(ratio * 100)} %`;
