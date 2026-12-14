/** Catálogos del simulador (kubernetes-spec §4.4), leídos de `content/units/kubernetes/sim/`. */
import { hashString } from '@core/sim';
import rawCluster from '../../../content/units/kubernetes/sim/cluster.json';
import rawImages from '../../../content/units/kubernetes/sim/images.json';
import rawOpenshift from '../../../content/units/kubernetes/sim/openshift.json';
import rawResources from '../../../content/units/kubernetes/sim/resources.json';

export interface ImageDef {
  ref: string;
  /** Puerto en el que escucha. Sin puerto: ejecuta un comando o se queda en marcha. */
  port?: number | null;
  memoryMB: number;
  cpuM: number;
  os: string;
  uid: number;
  shell: string;
  tools: string[];
  http?: Record<string, string> | null;
  /** Carpeta que publica: si un volumen la tapa, se sirve lo que haya en él. */
  docRoot?: string;
  /** Tarea que termina sola: segundos que tarda, código de salida y últimas líneas. */
  oneshot?: { seconds: number; code: number; logs: string[] };
  files?: Record<string, string>;
  /** Lo que escribe al arrancar el proceso, antes de estar listo. */
  startLogs?: string[];
  logs?: string[];
  startupDelay?: number;
  requiredEnv?: Record<string, string[]>;
  /** Rutas en las que necesita escribir al arrancar, y cómo lo cuenta si no puede. */
  writesTo?: string[];
  writeError?: string;
  /** Sus carpetas dan al grupo 0 los permisos del dueño: vale con cualquier UID. */
  groupWritable?: boolean;
  /** Lo que pide al API server con su ServiceAccount. Sin permiso, no arranca. */
  needs?: { verb: string; resource: string; group: string }[];
  /** Variable con la URL de un servicio sin el que no arranca. */
  dependsOn?: string;
}

export interface NodeDef {
  name: string;
  ip: string;
  cpu: string;
  memory: string;
  roles: string[];
  labels: Record<string, string>;
  taints: { key: string; value?: string; effect: string }[];
  /** Marcado con `cordon`: no admite Pods nuevos. */
  unschedulable?: boolean;
}

export interface ClusterDef {
  version: string;
  runtime: string;
  osImage: string;
  kernel: string;
  ageDays: number;
  openshiftVersion?: string;
  /** Principio de las IP de Services y Pods. */
  net: { service: string; pod: string };
  context: { name: string; cluster: string; user: string };
  server: string;
  nodes: NodeDef[];
  namespaces: string[];
  systemPods: { name: string; node: string; image: string }[];
  storageClasses: { name: string; default: boolean; provisioner: string; reclaimPolicy: string; volumeBindingMode: string; allowVolumeExpansion: boolean }[];
  provisioners: Record<string, { accessModes: string[]; error: string }>;
  /** IP por las que entra el tráfico y dominio de las Routes. */
  entry: { ingress: string; gateway: string; domain?: string };
  /** Objetos que trae de serie. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  objects: any[];
  /** Ficheros de cada nodo, para `hostPath`. */
  hostFiles: Record<string, string>;
}

export interface KindDef {
  kind: string;
  plural: string;
  singular: string;
  short: string[];
  group: string;
  version: string;
  namespaced: boolean;
  /** Solo existe en ese tipo de clúster. */
  only?: string;
  /** Lo añade un Operator: no existe hasta que está su CRD. */
  crd?: boolean;
}

const images = new Map((rawImages.images as ImageDef[]).map((i) => [i.ref, i]));

/** `nginx` → `nginx:latest`, sin `docker.io/` ni `library/`. */
export function normalizeImage(ref: string): string {
  const r = ref.replace(/^docker\.io\//, '').replace(/^library\//, '');
  return /[:@][^/]*$/.test(r) ? r : `${r}:latest`;
}

/** Imágenes fijadas por su contenido: las que llevan digest y las que construye un build. La clave es el propio contenido, así que es seguro compartirlas. */
const pinned = new Map<string, ImageDef>();
const digests = new WeakMap<ImageDef, string>();
export function digestOf(def: ImageDef): string {
  let d = digests.get(def);
  if (!d) {
    const text = JSON.stringify({ ...def, ref: '' });
    d = Array.from({ length: 8 }, (_, i) => (hashString(`${i}:${text}`) >>> 0).toString(16).padStart(8, '0')).join('');
    digests.set(def, d);
  }
  return d;
}
/** Guarda una imagen por su digest y devuelve la referencia exacta. */
export function registerImage(repo: string, def: ImageDef): string {
  const ref = `${repo}@sha256:${digestOf(def)}`;
  if (!pinned.has(ref)) pinned.set(ref, def);
  return ref;
}

/** Imagen del catálogo. Un parche concreto (`httpd:2.4.62`) se sirve con su versión menor. */
export function findImage(ref: string): ImageDef | undefined {
  const fixed = pinned.get(ref);
  if (fixed) return fixed;
  const r = normalizeImage(ref);
  const exact = images.get(r);
  if (exact) return exact;
  const minor = /^(.*:\d+\.\d+)\.\d+$/.exec(r)?.[1];
  if (minor) return images.get(minor);
  if (r.endsWith(':latest')) {
    const repo = r.slice(0, -'latest'.length);
    return [...images.values()].find((i) => i.ref.startsWith(repo) && !repo.startsWith('ghcr.io/'));
  }
  return undefined;
}

export interface PackageDef {
  name: string;
  displayName: string;
  catalog: string;
  catalogName: string;
  defaultChannel: string;
  channels: Record<string, { version: string; csv: string }>;
  modes: string[];
  deployments: string[];
  crds: Record<string, string>;
}
export interface RepoDef {
  builder: string;
  commit: string;
  wrongBuilder: string;
  log: string[];
  http: Record<string, string>;
  logs: string[];
}
/** Usuarios, repositorios de código y Operators del clúster OpenShift. */
export const openshift = rawOpenshift as unknown as { users: Record<string, string>; repos: Record<string, RepoDef>; packages: PackageDef[]; operatorImage: string; databaseImage: string };

export const imageRefs = [...images.keys()];
export const clusters = rawCluster as unknown as Record<string, ClusterDef>;
export const kinds = rawResources.kinds as KindDef[];

/** Tipos reales que aún no simula la unidad. */
const later = rawResources.later as Record<string, string>;
export const isLaterKind = (t: string): boolean => Object.entries(later).some(([plural, short]) => [plural, short, plural.replace(/ies$/, 'y').replace(/(ss)?es$/, '$1').replace(/s$/, '')].includes(t));

export function findKind(token: string): KindDef | undefined {
  const t = token.toLowerCase().split('.')[0]!;
  return kinds.find((k) => k.plural === t || k.singular === t || k.short.includes(t));
}
export const kindOf = (kind: string): KindDef | undefined => kinds.find((k) => k.kind === kind);
export const apiVersionOf = (k: KindDef): string => (k.group ? `${k.group}/${k.version}` : k.version);
/** `deployment.apps`, `pod`: como nombra kubectl los objetos en sus mensajes. */
export const resourceName = (k: KindDef): string => (k.group ? `${k.singular}.${k.group}` : k.singular);
export const pluralName = (k: KindDef): string => (k.group ? `${k.plural}.${k.group}` : k.plural);

export interface FieldDef {
  type: string;
  list: boolean;
  required: boolean;
  doc: string;
}

const fieldCache = new Map<string, Record<string, FieldDef>>();
const types = rawResources.types as unknown as Record<string, Record<string, string>>;

/** Campos de un tipo. El catálogo los escribe como `[]Container! Descripción`. */
export function fieldsOf(type: string): Record<string, FieldDef> | undefined {
  const hit = fieldCache.get(type);
  if (hit) return hit;
  const raw = types[type];
  if (!raw) return undefined;
  const out: Record<string, FieldDef> = {};
  for (const [name, text] of Object.entries(raw)) {
    if (name === '_') continue;
    const m = /^(\[\])?(\w+)(!)? (.*)$/.exec(text)!;
    out[name] = { type: m[2]!, list: Boolean(m[1]), required: Boolean(m[3]), doc: m[4]! };
  }
  fieldCache.set(type, out);
  return out;
}
export const typeDoc = (type: string): string => types[type]?._ ?? '';
