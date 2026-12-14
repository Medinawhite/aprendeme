/** Estado del clúster simulado (kubernetes-spec §4.2) y utilidades básicas sobre los objetos. */
import { hashString, nextFloat, nextInt, type Rng, type TermLine } from '@core/sim';
import { kindOf, type ClusterDef, type NodeDef } from './data';
import type { AppRt, Repo } from './gitops';
import type { Release } from './helm';
import type { HpaRt } from './scaling';
import type { JobRt } from './workloads';

// Los objetos de Kubernetes tienen forma libre: cada tipo define la suya.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = any;

export interface Meta {
  name: string;
  namespace?: string;
  labels?: Record<string, string>;
  annotations?: Record<string, string>;
  uid: string;
  /** Segundo del reloj lógico en que se creó. */
  created: number;
  generation: number;
  /** `uid` del objeto que lo creó y lo arrastra al borrarse. */
  owner?: string;
  /** Borrado pendiente: un PVC espera a que ningún Pod lo use. */
  deleting?: boolean;
}

export interface Obj {
  apiVersion: string;
  kind: string;
  metadata: Meta;
  spec?: Json;
  data?: Record<string, string>;
  [key: string]: Json;
}

export type ProbeKind = 'startup' | 'liveness' | 'readiness';

/** Lo que el kubelet sabe de un contenedor. */
export interface ContainerRt {
  name: string;
  init: boolean;
  state: 'waiting' | 'running' | 'terminated';
  reason: string;
  since: number;
  startedAt: number;
  restarts: number;
  lastRestart: number;
  exitCode: number;
  last?: { reason: string; exitCode: number; startedAt: number; finishedAt: number; logs: string[] };
  logs: string[];
  env: Record<string, string>;
  nextStart: number;
  started: boolean;
  readyProbe: boolean;
  probes: Partial<Record<ProbeKind, { next: number; fails: number }>>;
  /** Final ya decidido al arrancar (variable que falta, comando corto…). */
  death?: { at: number; code: number; reason: string; logs: string[] };
  /** `until nslookup X`: espera a que ese nombre resuelva. */
  waitDns?: { host: string; message: string };
  /** `while true; do …; sleep N; done`. */
  loop?: { body: string; every: number; next: number };
  serving: boolean;
  announced: boolean;
  fs: Record<string, string>;
  /** Carpetas creadas con `mkdir` y ficheros de la imagen borrados. */
  dirs: string[];
  removed: string[];
}

export interface PodRt {
  scheduledAt?: number;
  ip?: string;
  containers: ContainerRt[];
  /** Nodo que le toca a un Pod de DaemonSet. */
  pin?: string;
  /** Pods del sistema: siempre en marcha. */
  fixed?: boolean;
}

export interface EventRec {
  uid: string;
  namespace: string;
  kind: string;
  name: string;
  type: 'Normal' | 'Warning';
  reason: string;
  message: string;
  count: number;
  first: number;
  last: number;
  from: string;
}

export interface Session {
  pod: string;
  namespace: string;
  container: string;
  /** `kubectl run --rm -it`: borrar el Pod al salir. */
  remove: boolean;
}

export interface K8sState {
  kind: string;
  cluster: ClusterDef;
  nodes: NodeDef[];
  objs: Obj[];
  rt: Record<string, PodRt>;
  /** Última configuración aplicada con `apply`, por uid. */
  applied: Record<string, Json>;
  files: Record<string, string>;
  /** Contenido de los volúmenes: `emptyDir` por Pod, PV por uid y disco de cada nodo. */
  disks: Record<string, { files: Record<string, string>; writers: Record<string, string> }>;
  /** Por uid: resultado de cada Job y último lanzamiento de cada CronJob. */
  jobs: Record<string, JobRt>;
  cronRuns: Record<string, number>;
  namespace: string;
  contexts: { name: string; cluster: string; user: string; namespace?: string }[];
  currentContext: string;
  clusterEvents: EventRec[];
  forwards: { local: number; target: { kind: string; name: string; namespace: string }; port: number }[];
  session: Session | null;
  clock: number;
  rng: Rng;
  ipCount: number;
  history: string[];
  /** Eventos del motor de checks emitidos por el comando en curso. */
  emitted: string[];
  /** Peticiones hechas con `curl`: reparten por turnos entre Pods y pesos. */
  hits: number;
  /** Carga de CPU de cada app, en % del request de un Pod. El HPA la reparte entre los que haya. */
  load: Record<string, number>;
  hpa: Record<string, HpaRt>;
  releases: Release[];
  /** Repositorios Git, por URL, y lo que sabe de cada uno el agente de GitOps. */
  git: Record<string, Repo>;
  apps: Record<string, AppRt>;
  /** Imagen que saldrá de cada build, por uid. */
  builds: Record<string, string>;
}

export interface Out {
  lines: TermLine[];
  code: number;
  clear?: boolean;
}

export const out = (...text: string[]): TermLine[] => text.flatMap((t) => t.split('\n')).map((text) => ({ text }));
export const errLines = (...text: string[]): TermLine[] => out(...text).map((l) => ({ ...l, kind: 'err' as const }));
export const ok = (...text: string[]): Out => ({ lines: out(...text), code: 0 });
export const fail = (text: string, code = 1): Out => ({ lines: errLines(text), code });
export const sim = (text: string): TermLine => ({ text: `(simulación) ${text}`, kind: 'dim' });
export const simFail = (text: string): Out => ({ lines: [sim(text)], code: 1 });

export const emit = (s: K8sState, e: string): void => void s.emitted.push(e);
export const clone = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));

/** Alfabeto de los sufijos de Kubernetes: sin vocales ni caracteres que se confundan. */
const SAFE = 'bcdfghjklmnpqrstvwxz2456789';
export function suffix(rng: Rng, n: number): string {
  let s = '';
  for (let i = 0; i < n; i++) s += SAFE[Math.floor(nextFloat(rng) * SAFE.length)];
  return s;
}
export const hashOf = (text: string): number => Math.abs(hashString(text));
export function templateHash(template: Json): string {
  return suffix({ seed: hashString(stable(template)) }, 9);
}

/** JSON con las claves ordenadas, para comparar objetos. */
export function stable(v: Json): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object')
    return `{${Object.keys(v)
      .filter((k) => v[k] !== undefined && v[k] !== null)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable(v[k])}`)
      .join(',')}}`;
  return JSON.stringify(v ?? null);
}

// ------------------------------------------------------------------ almacén

const isNamespaced = (kind: string) => kindOf(kind)?.namespaced ?? true;

export function find(s: K8sState, kind: string, namespace: string | undefined, name: string): Obj | undefined {
  return s.objs.find((o) => o.kind === kind && o.metadata.name === name && (!isNamespaced(kind) || o.metadata.namespace === namespace));
}
export function list(s: K8sState, kind: string, namespace?: string): Obj[] {
  return s.objs.filter((o) => o.kind === kind && (namespace === undefined || !isNamespaced(kind) || o.metadata.namespace === namespace));
}
export const byUid = (s: K8sState, uid: string | undefined): Obj | undefined => (uid ? s.objs.find((o) => o.metadata.uid === uid) : undefined);
export const ownedBy = (s: K8sState, uid: string, kind: string): Obj[] => s.objs.filter((o) => o.kind === kind && o.metadata.owner === uid);

export interface NewObj {
  apiVersion: string;
  kind: string;
  metadata: { name: string; namespace?: string; labels?: Record<string, string>; annotations?: Record<string, string>; owner?: string };
  [key: string]: Json;
}

export function addObj(s: K8sState, o: NewObj): Obj {
  const uid = `${hashString(`${o.kind}/${o.metadata.name}/${s.clock}/${nextInt(s.rng, 0, 1e9)}`).toString(16).padStart(8, '0')}-${suffix(s.rng, 4)}`;
  const obj: Obj = { ...o, metadata: { ...o.metadata, uid, created: s.clock, generation: 1 } };
  s.objs.push(obj);
  return obj;
}

/** Borra un objeto y todo lo que cuelga de él. */
export function removeObj(s: K8sState, o: Obj): void {
  s.objs = s.objs.filter((x) => x !== o);
  delete s.rt[o.metadata.uid];
  delete s.applied[o.metadata.uid];
  for (const k of Object.keys(s.disks)) if (k === o.metadata.uid || k.startsWith(`${o.metadata.uid}/`)) delete s.disks[k];
  if (o.kind === 'Namespace') for (const c of s.objs.filter((x) => x.metadata.namespace === o.metadata.name)) removeObj(s, c);
  for (const c of s.objs.filter((x) => x.metadata.owner === o.metadata.uid)) removeObj(s, c);
}

export function record(s: K8sState, o: Obj, type: EventRec['type'], reason: string, message: string, from: string): void {
  const namespace = o.metadata.namespace ?? 'default';
  const prev = s.clusterEvents.find((e) => e.uid === o.metadata.uid && e.reason === reason && e.message === message);
  if (prev) {
    prev.count++;
    prev.last = s.clock;
  } else s.clusterEvents.push({ uid: o.metadata.uid, namespace, kind: o.kind, name: o.metadata.name, type, reason, message, count: 1, first: s.clock, last: s.clock, from });
}

/** Como `record`, pero como mucho una vez cada `every` segundos: los controladores insisten. */
export function recordEvery(s: K8sState, o: Obj, type: EventRec['type'], reason: string, message: string, from: string, every = 15): void {
  const prev = s.clusterEvents.find((e) => e.uid === o.metadata.uid && e.message === message);
  if (!prev || s.clock - prev.last >= every) record(s, o, type, reason, message, from);
}

/** Un namespace nace con su ServiceAccount `default`. */
export function addNamespace(s: K8sState, name: string, labels: Record<string, string> = {}, annotations?: Record<string, string>): Obj {
  const ns = addObj(s, { apiVersion: 'v1', kind: 'Namespace', metadata: { name, labels: { 'kubernetes.io/metadata.name': name, ...labels }, ...(annotations ? { annotations } : {}) } });
  addObj(s, { apiVersion: 'v1', kind: 'ServiceAccount', metadata: { name: 'default', namespace: name } });
  return ns;
}

// ------------------------------------------------------------------ labels, cantidades y tiempo

export const matches = (labels: Record<string, string> | undefined, selector: Record<string, string> | undefined): boolean =>
  Boolean(selector && Object.keys(selector).length) && Object.entries(selector!).every(([k, v]) => labels?.[k] === String(v));

/** Selector de línea de comandos: `a=b,c!=d,e,!f`, `x in (a,b)`. */
export function parseSelector(text: string): (labels: Record<string, string> | undefined) => boolean {
  const parts = text.match(/[^,(]+(\([^)]*\))?/g) ?? [];
  const tests = parts.map((p) => p.trim()).filter(Boolean).map((p) => {
    const set = /^(\S+)\s+(in|notin)\s+\(([^)]*)\)$/.exec(p);
    if (set) {
      const vals = set[3]!.split(',').map((v) => v.trim());
      return (l: Record<string, string>) => vals.includes(l[set[1]!] ?? '\0') === (set[2] === 'in');
    }
    const eq = /^([^=!]+)(==|=|!=)(.*)$/.exec(p);
    if (eq) return (l: Record<string, string>) => (l[eq[1]!.trim()] === eq[3]!.trim()) === (eq[2] !== '!=');
    return p.startsWith('!') ? (l: Record<string, string>) => !(p.slice(1) in l) : (l: Record<string, string>) => p in l;
  });
  return (labels) => tests.every((t) => t(labels ?? {}));
}

const UNITS: Record<string, number> = { '': 1, m: 1e-3, k: 1e3, M: 1e6, G: 1e9, T: 1e12, Ki: 1024, Mi: 1024 ** 2, Gi: 1024 ** 3, Ti: 1024 ** 4 };
/** Cantidad de Kubernetes a número: núcleos o bytes. `undefined` si no es válida. */
export function quantity(v: string | number | undefined | null): number | undefined {
  if (v === undefined || v === null) return undefined;
  const m = /^(\d+(?:\.\d+)?)(m|k|M|G|T|Ki|Mi|Gi|Ti)?$/.exec(String(v));
  return m ? Number(m[1]) * UNITS[m[2] ?? '']! : undefined;
}

/** Duración como la escribe kubectl en la columna AGE. */
export function age(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 120) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 10) return s % 60 ? `${m}m${s % 60}s` : `${m}m`;
  if (m < 180) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 8) return m % 60 ? `${h}h${m % 60}m` : `${h}h`;
  if (h < 48) return `${h}h`;
  const d = Math.floor(h / 24);
  return d < 8 && h % 24 ? `${d}d${h % 24}h` : `${d}d`;
}
export const EPOCH = Date.UTC(2026, 11, 14, 9, 0, 0);
export const timestamp = (clock: number): string => new Date(EPOCH + clock * 1000).toISOString().replace('.000Z', 'Z');

export const encode64 = (t: string): string => btoa(String.fromCharCode(...new TextEncoder().encode(t)));
export function decode64(t: string): string | undefined {
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(t.trim()), (c) => c.charCodeAt(0)));
  } catch {
    return undefined;
  }
}
