/**
 * Catálogo del simulador (docker-spec §4.4), leído de `content/units/docker/sim/images.json`.
 * Resuelve `inherits` y rellena valores por defecto para que el resto del código no tenga que hacerlo.
 */
import raw from '../../../content/units/docker/sim/images.json';

export type ImageKind = 'oneshot' | 'server' | 'os' | 'app';

export interface Layer {
  createdBy: string;
  sizeMB: number;
}

export interface ImageDef {
  ref: string;
  sizeMB: number;
  kind: ImageKind;
  /** Puerto en el que escucha (servidores y apps). */
  port: number | null;
  cmd: string[];
  entrypoint: string[];
  /** `null`: la imagen no tiene shell (distroless, hello-world). */
  shell: string | null;
  os: string;
  user: string;
  users: string[];
  platforms: string[];
  logs: string[];
  output: string[];
  exitCode: number;
  files: Record<string, string>;
  http: Record<string, string> | null;
  requiredEnv: Record<string, string[]>;
  dependsOn?: { urlFromEnv: string };
  minMemoryMB?: number;
  oomLogs: string[];
  dataDir?: string;
  psql: boolean;
  healthTools: string[];
  startupDelay: number;
  cves: { critical: number; high: number };
  layers: Layer[];
  errors: Record<string, string>;
  process: string;
  /** Imagen base (imágenes de app y construidas). */
  base?: string;
  env: string[];
  workdir?: string;
  /** Rutas preparadas con `chgrp -R 0` + `chmod -R g=u` (docker-spec §4.6, OpenShift). */
  groupWritable: string[];
  /** Puertos declarados con EXPOSE (para `-P`). */
  expose: number[];
  /** El CMD/ENTRYPOINT final está en forma shell. */
  shellForm?: boolean;
  /** Imagen construida en este lab. */
  built?: boolean;
  /** Carpeta servida por HTTP en `/` (nginx: `/usr/share/nginx/html`), deducida del catálogo. */
  docroot?: string;
}

interface RawImage {
  ref: string;
  inherits?: string;
  [key: string]: unknown;
}

interface RawCatalog {
  images: RawImage[];
  buildCosts: { match: string; sizeMB: number | 'context' }[];
  contextSizes: Record<string, number>;
  env: Record<string, string>;
  git: { shortSha: string; branch: string };
  user: string;
  host: string;
  cwd: string;
  project: string;
}

const catalog = raw as unknown as RawCatalog;

function resolveRaw(ref: string, seen = new Set<string>()): Record<string, unknown> | undefined {
  const img = catalog.images.find((i) => i.ref === ref);
  if (!img) return undefined;
  if (!img.inherits || seen.has(ref)) return { ...img };
  seen.add(ref);
  const parent = resolveRaw(img.inherits, seen) ?? {};
  return { ...parent, ...img };
}

function toDef(r: Record<string, unknown>): ImageDef {
  const get = <T>(k: string, d: T): T => (r[k] === undefined ? d : (r[k] as T));
  const shell = r.shell === undefined ? '/bin/sh' : (r.shell as string | null);
  const files = get<Record<string, string>>('files', {});
  const home = get<Record<string, string> | null>('http', null)?.['/'];
  const index = Object.keys(files).find((p) => p.endsWith('/index.html') && files[p] === home);
  return {
    ...(index ? { docroot: index.slice(0, -'/index.html'.length) } : {}),
    ref: r.ref as string,
    sizeMB: get('sizeMB', 1),
    kind: get<ImageKind>('kind', 'os'),
    port: get<number | null>('port', null),
    cmd: get<string[]>('cmd', []),
    entrypoint: get<string[]>('entrypoint', []),
    shell,
    os: get('os', 'debian'),
    user: get('user', 'root'),
    users: get<string[]>('users', ['root']),
    platforms: get<string[]>('platforms', ['linux/amd64']),
    logs: get<string[]>('logs', []),
    output: get<string[]>('output', []),
    exitCode: get('exitCode', 0),
    files: get<Record<string, string>>('files', {}),
    http: get<Record<string, string> | null>('http', null),
    requiredEnv: get<Record<string, string[]>>('requiredEnv', {}),
    ...(r.dependsOn ? { dependsOn: r.dependsOn as { urlFromEnv: string } } : {}),
    ...(typeof r.minMemoryMB === 'number' ? { minMemoryMB: r.minMemoryMB } : {}),
    oomLogs: get<string[]>('oomLogs', ['Killed']),
    ...(typeof r.dataDir === 'string' ? { dataDir: r.dataDir } : {}),
    psql: get('psql', false),
    healthTools: get<string[]>('healthTools', []),
    startupDelay: get('startupDelay', 0),
    cves: get('cves', { critical: 0, high: 0 }),
    layers: get<Layer[]>('layers', []),
    errors: get<Record<string, string>>('errors', {}),
    process: get('process', get<string[]>('cmd', []).join(' ')),
    ...(typeof r.base === 'string' ? { base: r.base } : {}),
    env: get<string[]>('env', []),
    groupWritable: [],
    expose: typeof r.port === 'number' ? [r.port] : [],
  };
}

/** Definición de una imagen del catálogo por ref normalizado (`nginx:1.27`). */
export function catalogImage(ref: string): ImageDef | undefined {
  const r = resolveRaw(ref);
  return r ? toDef(r) : undefined;
}

export const catalogRefs = catalog.images.map((i) => i.ref);
export const buildCosts = catalog.buildCosts.map((c) => ({ match: new RegExp(c.match), sizeMB: c.sizeMB }));
export const contextSizes = catalog.contextSizes;
export const simEnv = catalog.env;
export const git = catalog.git;
export const hostUser = catalog.user;
export const hostName = catalog.host;
export const project = catalog.project;
