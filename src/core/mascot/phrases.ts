import type { EchoState, MascotConfig } from '../content/types';

/**
 * Elige una frase de Echo al azar para un estado, sin repetir la anterior (academia-spec §10).
 * `random` es inyectable para tests deterministas.
 */
export function pickPhrase(
  mascot: MascotConfig,
  state: EchoState,
  previous?: string,
  random: () => number = Math.random,
): string {
  const pool = mascot.phrases[state] ?? [];
  if (pool.length === 0) return '';
  const candidates = pool.length > 1 ? pool.filter((p) => p !== previous) : pool;
  return candidates[Math.floor(random() * candidates.length)] ?? candidates[0] ?? '';
}
