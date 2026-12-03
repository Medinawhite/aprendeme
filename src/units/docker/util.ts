/** Utilidades del simulador Docker: refs, IDs, tiempos, tamaños y salida. */
import { nextHex, nextInt, pick, type TermLine } from '@core/sim';
import type { Container, DockerState, Image } from './state';

// ---------------------------------------------------------------- salida

export interface Out {
  lines: TermLine[];
  code: number;
  clear?: boolean;
}

export const out = (...texts: string[]): TermLine[] => texts.flatMap((t) => t.split('\n')).map((text) => ({ text }));
export const err = (...texts: string[]): TermLine[] => texts.flatMap((t) => t.split('\n')).map((text) => ({ text, kind: 'err' as const }));
export const ok = (lines: TermLine[] = []): Out => ({ lines, code: 0 });
export const fail = (lines: TermLine[], code = 1): Out => ({ lines, code });
export const dim = (text: string): TermLine => ({ text, kind: 'dim' });
export const warn = (text: string): TermLine => ({ text, kind: 'warn' });
export const sim = (text: string): TermLine => ({ text: `(simulación) ${text}`, kind: 'dim' });

export function emit(state: DockerState, event: string): void {
  state.events.push(event);
  state.newEvents.push(event);
}

// ---------------------------------------------------------------- refs

/** Separa `registry/repo:tag` en partes. El registro solo existe si el primer segmento tiene `.`/`:` o es `localhost`. */
export function parseRef(ref: string): { registry: string; repo: string; tag: string } {
  let rest = ref.split('@')[0]!;
  let registry = 'docker.io';
  const first = rest.split('/')[0]!;
  if (rest.includes('/') && (first.includes('.') || first.includes(':') || first === 'localhost')) {
    registry = first;
    rest = rest.slice(first.length + 1);
  }
  const slash = rest.lastIndexOf('/');
  const colon = rest.lastIndexOf(':');
  let tag = 'latest';
  if (colon > slash) {
    tag = rest.slice(colon + 1);
    rest = rest.slice(0, colon);
  }
  if (registry === 'docker.io' && rest.startsWith('library/')) rest = rest.slice(8);
  return { registry, repo: rest, tag };
}

/** Ref normalizado: `hello-world` → `hello-world:latest`; quita `docker.io/library/`. */
export function normRef(ref: string): string {
  const { registry, repo, tag } = parseRef(ref);
  return `${registry === 'docker.io' ? '' : `${registry}/`}${repo}:${tag}`;
}

export function registryOf(ref: string): string {
  return parseRef(ref).registry;
}

export function isValidRef(ref: string): boolean {
  return /^[a-z0-9]([a-z0-9._/:-]*[a-z0-9])?(@sha256:[0-9a-f]+)?$/.test(ref) && !ref.includes('//');
}

export function findImage(state: DockerState, ref: string): Image | undefined {
  const n = normRef(ref);
  const byTag = state.images.find((i) => i.repoTags.includes(n));
  if (byTag) return byTag;
  const id = ref.replace(/^sha256:/, '');
  if (/^[0-9a-f]{4,64}$/.test(id)) return state.images.find((i) => i.id.startsWith(id));
  return undefined;
}

export function findContainer(state: DockerState, nameOrId: string): Container | undefined {
  const byName = state.containers.find((c) => c.name === nameOrId.replace(/^\//, ''));
  if (byName) return byName;
  if (/^[0-9a-f]{2,64}$/.test(nameOrId)) return state.containers.find((c) => c.id.startsWith(nameOrId));
  return undefined;
}

// ---------------------------------------------------------------- IDs y nombres

export const newId = (state: DockerState) => nextHex(state.rng, 64);

const ADJ = ['admiring', 'brave', 'clever', 'eager', 'focused', 'gifted', 'jolly', 'keen', 'nifty', 'quirky', 'serene', 'vibrant'];
const NAMES = ['turing', 'hopper', 'lovelace', 'curie', 'darwin', 'euler', 'galileo', 'hypatia', 'knuth', 'noether', 'ritchie', 'shannon'];

export function randomName(state: DockerState): string {
  for (;;) {
    const n = `${pick(state.rng, ADJ)}_${pick(state.rng, NAMES)}`;
    if (!state.containers.some((c) => c.name === n)) return n;
  }
}

export function advanceClock(state: DockerState): void {
  state.clock += nextInt(state.rng, 3, 7);
}

// ---------------------------------------------------------------- tiempos y tamaños

export function duration(seconds: number): string {
  const s = Math.max(1, Math.round(seconds));
  if (s < 60) return s === 1 ? '1 second' : `${s} seconds`;
  if (s < 120) return 'About a minute';
  if (s < 3600) return `${Math.floor(s / 60)} minutes`;
  if (s < 7200) return 'About an hour';
  if (s < 86400) return `${Math.floor(s / 3600)} hours`;
  if (s < 14 * 86400) return `${Math.floor(s / 86400)} days`;
  return `${Math.floor(s / (7 * 86400))} weeks`;
}

export const ago = (state: DockerState, t: number) => {
  const d = duration(state.clock - t);
  return `${d.startsWith('About') ? d : d} ago`;
};

/** Tamaño al estilo de Docker: `13.3kB`, `7.8MB`, `192MB`, `1.24GB`. */
export function formatSize(mb: number): string {
  const trim = (n: number) => String(Number(n.toPrecision(3)));
  if (mb < 1) return `${trim(mb * 1000)}kB`;
  if (mb < 1000) return `${trim(mb)}MB`;
  return `${trim(mb / 1000)}GB`;
}

/** `256m`, `1g`, `512M` → bytes. */
export function parseMemory(v: string): number | undefined {
  const m = /^(\d+(?:\.\d+)?)([bkmg])?b?$/i.exec(v.trim());
  if (!m) return undefined;
  const mult = { b: 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3 }[(m[2] ?? 'b').toLowerCase() as 'b'];
  return Math.round(Number(m[1]) * mult);
}

export function formatMiB(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1).replace(/\.0$/, '')}GiB`;
  return `${Math.round(bytes / 1024 ** 2)}MiB`;
}

export const short = (id: string) => id.slice(0, 12);

export function envMap(list: string[]): Record<string, string> {
  const m: Record<string, string> = {};
  for (const kv of list) {
    const i = kv.indexOf('=');
    if (i > 0) m[kv.slice(0, i)] = kv.slice(i + 1);
  }
  return m;
}

/** Mezcla listas `K=V`: las de la derecha ganan. */
export function mergeEnv(...lists: string[][]): string[] {
  const m = new Map<string, string>();
  for (const l of lists) for (const kv of l) m.set(kv.split('=')[0]!, kv);
  return [...m.values()];
}
