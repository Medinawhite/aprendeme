/** Kustomize: una base y cambios encima, sin plantillas (kubernetes-spec §4.6). */
import { normalizePath } from '@core/sim';
import { KubeError, parseManifest, podSpecPath, strategicMerge } from './api';
import { clone, encode64, stable, suffix, hashOf, type Json } from './state';

const NAMES = ['kustomization.yaml', 'kustomization.yml', 'Kustomization'];
const FIELDS = ['apiVersion', 'kind', 'metadata', 'resources', 'bases', 'components', 'namespace', 'namePrefix', 'nameSuffix', 'labels', 'commonLabels', 'commonAnnotations', 'images', 'replicas', 'patches', 'patchesStrategicMerge', 'configMapGenerator', 'secretGenerator', 'generatorOptions', 'sortOptions'];

const join = (dir: string, p: string): string => normalizePath(dir ? `${dir}/${p}` : p);
export const kustomizationIn = (files: Record<string, string>, dir: string): string | undefined => NAMES.map((n) => join(dir, n)).find((p) => files[p] !== undefined);

function keyValues(g: Json, files: Record<string, string>, dir: string): Record<string, string> {
  const data: Record<string, string> = {};
  const read = (p: string) => {
    const t = files[join(dir, p)];
    if (t === undefined) throw new KubeError(`error: loading KV pairs: file sources: [${p}]: evalsymlink failure on '/home/dev/lab/${join(dir, p)}' : lstat /home/dev/lab/${join(dir, p)}: no such file or directory`);
    return t;
  };
  for (const l of (g.literals ?? []) as string[]) data[l.slice(0, l.indexOf('='))] = l.slice(l.indexOf('=') + 1).replace(/^["']|["']$/g, '');
  for (const f of (g.files ?? []) as string[]) {
    const [k, p] = f.includes('=') ? (f.split('=') as [string, string]) : [f.split('/').pop()!, f];
    data[k] = read(p);
  }
  for (const f of (g.envs ?? []) as string[]) for (const line of read(f).split('\n')) if (/^\s*[^#\s][^=]*=/.test(line)) data[line.slice(0, line.indexOf('=')).trim()] = line.slice(line.indexOf('=') + 1);
  return data;
}

const podSpecOf = (o: Json): Json => podSpecPath(o.kind)?.split('.').reduce((v: Json, k) => v?.[k], o);

/** Cambia las referencias a un ConfigMap o Secret generado, que lleva el hash en el nombre. */
function rename(objs: Json[], kind: 'ConfigMap' | 'Secret', from: string, to: string): void {
  const [ref, key, vol, name] = kind === 'ConfigMap' ? ['configMapRef', 'configMapKeyRef', 'configMap', 'name'] : ['secretRef', 'secretKeyRef', 'secret', 'secretName'];
  for (const o of objs) {
    const spec = podSpecOf(o);
    if (!spec) continue;
    for (const c of [...(spec.initContainers ?? []), ...(spec.containers ?? [])] as Json[]) {
      for (const e of c.envFrom ?? []) if (e[ref!]?.name === from) e[ref!].name = to;
      for (const e of c.env ?? []) if (e.valueFrom?.[key!]?.name === from) e.valueFrom[key!].name = to;
    }
    for (const v of spec.volumes ?? []) if (v[vol!]?.[name!] === from) v[vol!][name!] = to;
  }
}

function addLabels(o: Json, pairs: Record<string, string>, selectors: boolean, templates: boolean): void {
  o.metadata.labels = { ...o.metadata.labels, ...pairs };
  if (templates && o.spec?.template) o.spec.template.metadata = { ...o.spec.template.metadata, labels: { ...o.spec.template.metadata?.labels, ...pairs } };
  if (selectors && o.spec?.selector) {
    if (o.kind === 'Service') o.spec.selector = { ...o.spec.selector, ...pairs };
    else o.spec.selector.matchLabels = { ...o.spec.selector.matchLabels, ...pairs };
  }
}

/** Parche JSON 6902: `op`, `path` y `value`. */
function jsonPatch(o: Json, ops: Json[]): void {
  for (const { op, path, value } of ops) {
    const keys = String(path).split('/').slice(1).map((k) => k.replace(/~1/g, '/').replace(/~0/g, '~'));
    const last = keys.pop()!;
    const parent = keys.reduce((v: Json, k) => v?.[k], o);
    if (parent === undefined || (op !== 'add' && parent[last] === undefined)) throw new KubeError(`error: ${op} operation does not apply: doc is missing path: ${path}: missing value`);
    if (Array.isArray(parent)) {
      if (op === 'remove') parent.splice(Number(last), 1);
      else if (op === 'add') parent.splice(last === '-' ? parent.length : Number(last), 0, value);
      else parent[Number(last)] = value;
    } else if (op === 'remove') delete parent[last];
    else parent[last] = value;
  }
}

function setImage(image: string, i: Json): string {
  const m = /^(.*?)(?::([^/:@]+))?(?:@(.+))?$/.exec(image)!;
  if (m[1] !== i.name) return image;
  const repo = i.newName ?? m[1];
  return i.digest ? `${repo}@${i.digest}` : `${repo}${i.newTag !== undefined || m[2] ? `:${i.newTag ?? m[2]}` : ''}`;
}

/** Construye una carpeta con `kustomization.yaml`. */
export function kustomize(files: Record<string, string>, dirArg: string): Json[] {
  const dir = normalizePath(dirArg);
  const path = kustomizationIn(files, dir);
  if (!path) throw new KubeError(`error: unable to find one of 'kustomization.yaml', 'kustomization.yml' or 'Kustomization' in directory '/home/dev/lab${dir ? `/${dir}` : ''}'`);
  const k = parseManifest(files[path]!, path)[0] ?? {};
  const odd = Object.keys(k).find((f) => !FIELDS.includes(f));
  if (odd) throw new KubeError(`error: invalid Kustomization: json: unknown field "${odd}"`);

  const objs: Json[] = [];
  for (const r of [...(k.resources ?? []), ...(k.bases ?? [])] as string[]) {
    const p = join(dir, r);
    if (files[p] !== undefined) objs.push(...clone(parseManifest(files[p], p)));
    else if (kustomizationIn(files, p)) objs.push(...kustomize(files, p));
    else throw new KubeError(`error: accumulating resources: accumulation err='accumulating resources from '${r}': evalsymlink failure on '/home/dev/lab/${p}' : lstat /home/dev/lab/${p}: no such file or directory'`);
  }
  const renames: ['ConfigMap' | 'Secret', string, string][] = [];
  for (const [field, kind] of [['configMapGenerator', 'ConfigMap'], ['secretGenerator', 'Secret']] as const)
    for (const g of (k[field] ?? []) as Json[]) {
      const raw = keyValues(g, files, dir);
      const data = kind === 'Secret' ? Object.fromEntries(Object.entries(raw).map(([n, v]) => [n, encode64(v)])) : raw;
      const fixed = g.options?.disableNameSuffixHash ?? k.generatorOptions?.disableNameSuffixHash;
      const name = fixed ? g.name : `${g.name}-${suffix({ seed: hashOf(stable(data)) }, 10)}`;
      objs.push({ apiVersion: 'v1', data, kind, metadata: { name }, ...(kind === 'Secret' ? { type: g.type ?? 'Opaque' } : {}) });
      if (!fixed) renames.push([kind, g.name, name]);
    }

  for (const p of [...((k.patches ?? []) as Json[]), ...((k.patchesStrategicMerge ?? []) as string[]).map((x) => ({ path: x }))]) {
    const text = p.patch ?? files[join(dir, p.path ?? '')];
    if (text === undefined) throw new KubeError(`error: failed to get the patch file from path(${p.path}): evalsymlink failure on '/home/dev/lab/${join(dir, p.path)}' : lstat /home/dev/lab/${join(dir, p.path)}: no such file or directory`);
    const raw = /^\s*-\s/.test(text.replace(/^\s*#.*\n/gm, '')) ? undefined : parseManifest(text, p.path ?? 'patch');
    if (!raw) {
      const ops = (parseManifest(`apiVersion: x\nkind: y\nops:\n${text}`, 'patch')[0] as Json).ops as Json[];
      const hits = objs.filter((o) => (!p.target?.kind || o.kind === p.target.kind) && (!p.target?.name || o.metadata.name === p.target.name));
      if (!p.target || !hits.length) throw new KubeError('error: must specify a target for JSON patch');
      for (const o of hits) jsonPatch(o, ops);
      continue;
    }
    for (const d of raw) {
      const want = p.target ?? { kind: d.kind, name: d.metadata?.name };
      const i = objs.findIndex((o) => o.kind === want.kind && (!want.name || o.metadata.name === want.name));
      if (i < 0) throw new KubeError(`error: no matches for Id ${d.kind}.${String(d.apiVersion).includes('/') ? String(d.apiVersion).split('/').reverse().join('.') : `${d.apiVersion}.[noGrp]`}/${d.metadata?.name}.[noNs]; failed to find unique target for patch ${d.kind}.${d.apiVersion}/${d.metadata?.name}.[noNs]`);
      const { metadata, ...rest } = d;
      objs[i] = strategicMerge(objs[i], { ...rest, metadata: { ...metadata, name: objs[i].metadata.name } });
    }
  }
  for (const [kind, from, to] of renames) rename(objs, kind, from, to);
  for (const r of (k.replicas ?? []) as Json[]) for (const o of objs) if (o.metadata.name === r.name && ['Deployment', 'StatefulSet'].includes(o.kind)) o.spec.replicas = r.count;
  for (const o of objs) {
    const spec = podSpecOf(o);
    for (const i of (k.images ?? []) as Json[]) for (const c of [...(spec?.initContainers ?? []), ...(spec?.containers ?? [])] as Json[]) c.image = setImage(c.image, i);
    if (k.commonLabels) addLabels(o, k.commonLabels, true, true);
    for (const l of (k.labels ?? []) as Json[]) addLabels(o, l.pairs, Boolean(l.includeSelectors), Boolean(l.includeSelectors || l.includeTemplates));
    if (k.commonAnnotations) o.metadata.annotations = { ...o.metadata.annotations, ...k.commonAnnotations };
    if (k.namespace && !['Namespace', 'ClusterRole', 'ClusterRoleBinding', 'StorageClass', 'PersistentVolume'].includes(o.kind)) o.metadata.namespace = k.namespace;
  }
  if (k.namePrefix || k.nameSuffix) {
    for (const o of objs.filter((x) => x.kind !== 'Namespace')) {
      const from = o.metadata.name;
      const to = `${k.namePrefix ?? ''}${from}${k.nameSuffix ?? ''}`;
      if (o.kind === 'ConfigMap' || o.kind === 'Secret') rename(objs, o.kind, from, to);
      if (o.kind === 'Service') for (const i of objs.filter((x) => x.kind === 'Ingress')) for (const p of (i.spec.rules ?? []).flatMap((r: Json) => r.http?.paths ?? []) as Json[]) if (p.backend.service?.name === from) p.backend.service.name = to;
      o.metadata.name = to;
    }
  }
  return objs;
}
