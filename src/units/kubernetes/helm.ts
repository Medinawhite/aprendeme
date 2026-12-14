/** Helm simulado (kubernetes-spec §4.6): charts de la carpeta del lab, releases y su historial. */
import { normalizePath } from '@core/sim';
import { parse, YAMLError } from 'yaml';
import { applyObject, checkManifest, deleteObject, KubeError, parseManifest, type Checked } from './api';
import { advanceUntil, rolloutStatus, settle } from './controllers';
import { apiVersionOf, kindOf } from './data';
import { Templates, TemplateError } from './gotemplate';
import { podReady } from './net';
import { addObj, clone, encode64, find, removeObj, type Json, type K8sState, type Obj } from './state';
import { memberStatus } from './workloads';

/** Error que helm escribe detrás de su prefijo (`INSTALLATION FAILED: …`). */
export class HelmError extends Error {}

export interface Chart {
  path: string;
  meta: Json;
  values: Json;
  templates: { name: string; text: string }[];
}
export interface Release {
  name: string;
  namespace: string;
  revision: number;
  status: 'deployed' | 'superseded' | 'failed' | 'uninstalled';
  description: string;
  updated: number;
  chart: Chart;
  /** Valores dados por quien instala, sin los del chart. */
  values: Json;
  manifest: string;
  notes: string;
}

export function loadChart(s: K8sState, arg: string): Chart {
  const path = normalizePath(arg);
  const at = (f: string) => (path ? `${path}/${f}` : f);
  const read = (f: string): Json => {
    try {
      return (parse(s.files[at(f)] ?? '') ?? {}) as Json;
    } catch (e) {
      throw new HelmError(`cannot load ${f}: error converting YAML to JSON: yaml: ${(e as YAMLError).message.split('\n')[0]}`);
    }
  };
  if (s.files[at('Chart.yaml')] === undefined) {
    const any = Object.keys(s.files).some((f) => f.startsWith(`${path}/`));
    throw new HelmError(any ? 'Chart.yaml file is missing' : /^[\w-]+\/[\w-]+$/.test(arg) && !arg.startsWith('.') ? `repo ${arg.split('/')[0]} not found` : `path "${arg}" not found`);
  }
  const meta = read('Chart.yaml');
  if (!meta.name) throw new HelmError('validation: chart.metadata.name is required');
  if (!meta.version) throw new HelmError('validation: chart.metadata.version is required');
  const prefix = at('templates/');
  return { path, meta, values: read('values.yaml'), templates: Object.keys(s.files).filter((f) => f.startsWith(prefix)).sort().map((f) => ({ name: `${meta.name}/${f.slice(path ? path.length + 1 : 0)}`, text: s.files[f]! })) };
}

export function mergeValues(base: Json, over: Json): Json {
  if (!over || typeof over !== 'object' || Array.isArray(over) || !base || typeof base !== 'object' || Array.isArray(base)) return over === undefined ? clone(base) : clone(over);
  const out = clone(base);
  for (const [k, v] of Object.entries(over)) if (v === null) delete out[k]; else out[k] = mergeValues(out[k], v);
  return out;
}

/** `--set a.b=1,c=x`, con los tipos de Helm: números, booleanos y `null`. */
export function parseSet(items: string[], asText = false): Json {
  const out: Json = {};
  for (const item of items.flatMap((i) => i.split(/(?<!\\),/))) {
    const eq = item.indexOf('=');
    if (eq < 1) throw new HelmError(`failed parsing --set data: key "${item}" has no value`);
    const raw = item.slice(eq + 1).replace(/\\,/g, ',');
    const value = asText ? raw : /^-?(0|[1-9]\d*)$/.test(raw) ? Number(raw) : raw === 'true' || raw === 'false' ? raw === 'true' : raw === 'null' ? null : raw;
    const keys = item.slice(0, eq).split(/(?<!\\)\./).map((k) => k.replace(/\\\./g, '.'));
    let at = out;
    keys.forEach((k, i) => {
      const idx = /^(.*)\[(\d+)\]$/.exec(k);
      const key = idx ? idx[1]! : k;
      const last = i === keys.length - 1;
      if (idx) {
        const arr = (at[key] ??= []) as Json[];
        if (last) arr[Number(idx[2])] = value;
        else at = arr[Number(idx[2])] ??= {};
      } else if (last) at[key] = value;
      else at = typeof at[key] === 'object' && at[key] ? at[key] : (at[key] = {});
    });
  }
  return out;
}

const ORDER = ['Namespace', 'ServiceAccount', 'Secret', 'ConfigMap', 'StorageClass', 'PersistentVolume', 'PersistentVolumeClaim', 'ClusterRole', 'ClusterRoleBinding', 'Role', 'RoleBinding', 'Service', 'DaemonSet', 'Pod', 'ReplicaSet', 'Deployment', 'HorizontalPodAutoscaler', 'StatefulSet', 'Job', 'CronJob', 'Ingress'];

export interface Rendered {
  manifest: string;
  notes: string;
  objects: Checked[];
}

/** Combina plantillas y valores. `check` los valida contra el clúster, como hace al instalar. */
export function renderChart(s: K8sState, chart: Chart, values: Json, rel: { name: string; namespace: string; revision: number; isUpgrade?: boolean }, check = true): Rendered {
  const root = {
    Values: mergeValues(chart.values, values), Release: { Name: rel.name, Namespace: rel.namespace, Revision: rel.revision, IsInstall: !rel.isUpgrade, IsUpgrade: Boolean(rel.isUpgrade), Service: 'Helm' },
    Chart: Object.fromEntries(Object.entries(chart.meta).map(([k, v]) => [k[0]!.toUpperCase() + k.slice(1), v])), Capabilities: { KubeVersion: { Version: s.cluster.version } }, Template: {},
  };
  const engine = new Templates(root, chart.templates);
  const docs: { name: string; text: string; kind: string }[] = [];
  let notes = '';
  for (const t of chart.templates) {
    if (/\/_[^/]*$/.test(t.name)) continue;
    const text = engine.render(t.name);
    if (t.name.endsWith('NOTES.txt')) {
      notes = text.trim();
      continue;
    }
    for (const part of text.split(/^---\s*$/m)) {
      if (!part.replace(/^\s*#.*$/gm, '').trim()) continue;
      let doc: Json;
      try {
        doc = parse(part) as Json;
      } catch (e) {
        throw new HelmError(`YAML parse error on ${t.name}: error converting YAML to JSON: yaml: line ${(e as YAMLError).linePos?.[0].line ?? 1}: ${/indent|map|Implicit|Nested/i.test((e as Error).message) ? 'mapping values are not allowed in this context' : 'did not find expected key'}`);
      }
      docs.push({ name: t.name, text: part.replace(/^\n+|\s+$/g, ''), kind: doc?.kind ?? '' });
    }
  }
  const rank = (k: string) => (ORDER.includes(k) ? ORDER.indexOf(k) : ORDER.length);
  docs.sort((a, b) => rank(a.kind) - rank(b.kind));
  const manifest = docs.map((d) => `---\n# Source: ${d.name}\n${d.text}`).join('\n');
  const objects = check
    ? docs.map((d) => {
        const doc = parseManifest(d.text, d.name)[0];
        const known = kindOf(doc.kind);
        if (!known || apiVersionOf(known) !== doc.apiVersion) throw new HelmError(`unable to build kubernetes objects from release manifest: resource mapping not found for name: "${doc.metadata?.name ?? ''}" namespace: "" from "": no matches for kind "${doc.kind}" in version "${doc.apiVersion}"\nensure CRDs are installed first`);
        return checkManifest(doc, d.name);
      })
    : [];
  return { manifest, notes, objects };
}

// ------------------------------------------------------------------ releases

export const historyOf = (s: K8sState, ns: string, name: string): Release[] => s.releases.filter((r) => r.name === name && r.namespace === ns).sort((a, b) => a.revision - b.revision);
export const latest = (s: K8sState, ns: string, name: string): Release | undefined => historyOf(s, ns, name).at(-1);

const keyOf = (c: Checked, ns: string): string => `${c.kind.kind}/${c.kind.namespaced ? (c.obj.metadata.namespace ?? ns) : ''}/${c.obj.metadata.name}`;
const objectsIn = (manifest: string, ns: string): Map<string, Checked> => new Map(manifest ? parseManifest(manifest, 'release').map((d) => checkManifest(d, 'release')).map((c) => [keyOf(c, ns), c]) : []);
const liveOf = (s: K8sState, c: Checked, ns: string): Obj | undefined => find(s, c.kind.kind, c.kind.namespaced ? (c.obj.metadata.namespace ?? ns) : undefined, c.obj.metadata.name);

/** Cada revisión se guarda en un Secret, que es de donde Helm lee su historial. */
function store(s: K8sState, r: Release): void {
  for (const x of s.releases) if (x.name === r.name && x.namespace === r.namespace && x.status === 'deployed' && r.status === 'deployed') x.status = 'superseded';
  s.releases.push(r);
  addObj(s, { apiVersion: 'v1', kind: 'Secret', metadata: { name: `sh.helm.release.v1.${r.name}.v${r.revision}`, namespace: r.namespace, labels: { name: r.name, owner: 'helm', status: r.status, version: String(r.revision) } }, type: 'helm.sh/release.v1', data: { release: encode64(`H4sI/${r.name}/${r.revision}`) } });
}

function applyAll(s: K8sState, r: Release, objects: Checked[]): void {
  for (const c of objects) {
    const live = liveOf(s, c, r.namespace);
    const owner = live?.metadata.annotations?.['meta.helm.sh/release-name'];
    if (live && owner !== r.name) {
      const why = owner ? `annotation validation error: key "meta.helm.sh/release-name" must equal "${r.name}": current value is "${owner}"` : `label validation error: missing key "app.kubernetes.io/managed-by": must be set to "Helm"; annotation validation error: missing key "meta.helm.sh/release-name": must be set to "${r.name}"; annotation validation error: missing key "meta.helm.sh/release-namespace": must be set to "${r.namespace}"`;
      throw new HelmError(`unable to continue with ${r.revision === 1 ? 'install' : 'update'}: ${c.kind.kind} "${c.obj.metadata.name}" in namespace "${live.metadata.namespace ?? ''}" exists and cannot be imported into the current release: invalid ownership metadata; ${why}`);
    }
  }
  for (const c of objects) {
    const obj = clone(c.obj);
    obj.metadata.labels = { ...obj.metadata.labels, 'app.kubernetes.io/managed-by': 'Helm' };
    obj.metadata.annotations = { ...obj.metadata.annotations, 'meta.helm.sh/release-name': r.name, 'meta.helm.sh/release-namespace': r.namespace };
    applyObject(s, { kind: c.kind, obj }, r.namespace, c.obj.metadata.name);
  }
  settle(s);
}

/** Primer objeto de la release que no llega a estar listo. */
function notReady(s: K8sState, objects: Checked[], ns: string): Checked | undefined {
  return objects.find((c) => {
    const o = liveOf(s, c, ns);
    if (!o) return true;
    if (o.kind === 'Deployment') return !rolloutStatus(s, o).complete;
    if (o.kind === 'StatefulSet' || o.kind === 'DaemonSet') return memberStatus(s, o).updatedReady < memberStatus(s, o).desired;
    if (o.kind === 'Pod') return !podReady(s, o);
    if (o.kind === 'Job') return s.jobs[o.metadata.uid]?.outcome !== 'Complete';
    return false;
  });
}

export interface DeployOptions {
  wait: boolean;
  timeout: number;
  rollback: boolean;
}

/** Instala o actualiza. Devuelve la release, aunque haya fallado, y el motivo. */
export function deploy(s: K8sState, chart: Chart, values: Json, name: string, ns: string, o: DeployOptions, action: 'install' | 'upgrade'): { release: Release; error?: string } {
  const prev = historyOf(s, ns, name);
  const revision = (prev.at(-1)?.revision ?? 0) + 1;
  const r = renderChart(s, chart, values, { name, namespace: ns, revision, isUpgrade: action === 'upgrade' });
  const release: Release = { name, namespace: ns, revision, status: 'deployed', description: action === 'install' ? 'Install complete' : 'Upgrade complete', updated: s.clock, chart: clone(chart), values: clone(values), manifest: r.manifest, notes: r.notes };
  const last = prev.filter((x) => x.status !== 'uninstalled').at(-1);
  const fail = (text: string): { release: Release; error: string } => {
    release.status = 'failed';
    release.description = `${action === 'install' ? 'Release' : 'Upgrade'} "${name}" failed: ${text.split('\n')[0]}`;
    store(s, release);
    if (!o.rollback) return { release, error: text };
    if (action === 'install') {
      uninstall(s, ns, name, false);
      return { release, error: `release ${name} failed, and has been uninstalled due to rollback-on-failure being set: ${text}` };
    }
    rollback(s, ns, name, undefined);
    return { release, error: `release ${name} failed, and has been rolled back due to rollback-on-failure being set: ${text}` };
  };
  try {
    applyAll(s, release, r.objects);
  } catch (e) {
    if (e instanceof HelmError && action === 'install') throw e;
    if (e instanceof KubeError || e instanceof HelmError) return fail(e.message.replace(/^Error from server \(\w+\): /, ''));
    throw e;
  }
  if (last) prune(s, last, r.objects, ns);
  if (o.wait && !advanceUntil(s, () => !notReady(s, r.objects, ns), o.timeout)) {
    const bad = notReady(s, r.objects, ns)!;
    return fail(`resource not ready, name: ${bad.obj.metadata.name}, kind: ${bad.kind.kind}, status: InProgress\ncontext deadline exceeded`);
  }
  store(s, release);
  return { release };
}

/** Borra lo que estaba en la revisión anterior y ya no está. */
function prune(s: K8sState, last: Release, now: Checked[], ns: string): void {
  const keep = new Set(now.map((c) => keyOf(c, ns)));
  for (const [k, c] of objectsIn(last.manifest, ns)) if (!keep.has(k)) {
    const live = liveOf(s, c, ns);
    if (live) deleteObject(s, live);
  }
}

export function rollback(s: K8sState, ns: string, name: string, to: number | undefined): Release {
  const all = historyOf(s, ns, name);
  const cur = all.at(-1);
  if (!cur) throw new HelmError('release: not found');
  const target = to ? all.find((r) => r.revision === to) : all.filter((r) => r.revision < cur.revision && r.status !== 'failed').at(-1);
  if (!target) throw new HelmError(to ? `release has no ${to} version` : 'release has no previous version');
  const release: Release = { ...clone(target), revision: cur.revision + 1, status: 'deployed', description: `Rollback to ${target.revision}`, updated: s.clock };
  const objects = [...objectsIn(target.manifest, ns).values()];
  applyAll(s, release, objects);
  prune(s, cur, objects, ns);
  store(s, release);
  return release;
}

export function uninstall(s: K8sState, ns: string, name: string, keep: boolean): void {
  const all = historyOf(s, ns, name);
  const cur = all.at(-1);
  if (!cur || cur.status === 'uninstalled') throw new HelmError(`uninstall: Release not loaded: ${name}: release: not found`);
  for (const r of all) for (const c of objectsIn(r.manifest, ns).values()) {
    const live = liveOf(s, c, ns);
    if (live?.metadata.annotations?.['meta.helm.sh/release-name'] === name) deleteObject(s, live);
  }
  if (keep) cur.status = 'uninstalled';
  else {
    s.releases = s.releases.filter((r) => !all.includes(r));
    for (const r of all) {
      const sec = find(s, 'Secret', ns, `sh.helm.release.v1.${name}.v${r.revision}`);
      if (sec) removeObj(s, sec);
    }
  }
  settle(s);
}

export const templateMessage = (e: unknown): string | undefined => (e instanceof TemplateError || e instanceof HelmError ? e.message : e instanceof KubeError ? e.message.replace(/^error: /, '') : undefined);
