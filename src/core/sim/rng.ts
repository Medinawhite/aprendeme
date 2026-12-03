/**
 * PRNG determinista (mulberry32) para los simuladores: mismos comandos ⇒ mismos IDs y salidas.
 * El estado es un número, así que se puede clonar y serializar con el resto del estado.
 */
export interface Rng {
  seed: number;
}

export function createRng(seed: number | string): Rng {
  return { seed: typeof seed === 'number' ? seed >>> 0 : hashString(seed) };
}

/** Número en [0, 1). */
export function nextFloat(rng: Rng): number {
  rng.seed = (rng.seed + 0x6d2b79f5) >>> 0;
  let t = rng.seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/** Entero en [min, max]. */
export function nextInt(rng: Rng, min: number, max: number): number {
  return min + Math.floor(nextFloat(rng) * (max - min + 1));
}

export function nextHex(rng: Rng, length: number): string {
  let s = '';
  while (s.length < length) s += Math.floor(nextFloat(rng) * 0x10000).toString(16).padStart(4, '0');
  return s.slice(0, length);
}

export function pick<T>(rng: Rng, items: readonly T[]): T {
  return items[Math.floor(nextFloat(rng) * items.length)]!;
}

/** Hash FNV-1a de 32 bits: estable entre ejecuciones (semillas, claves de caché). */
export function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Hash hexadecimal de longitud arbitraria derivado de un texto (digests `sha256:…` simulados). */
export function hashHex(s: string, length = 64): string {
  const rng = createRng(s);
  return nextHex(rng, length);
}
