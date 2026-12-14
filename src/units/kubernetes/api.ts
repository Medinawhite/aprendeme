/** API server simulado: lee manifiestos, los valida como el real (kubernetes-spec §4.8) y guarda los objetos. */
import { parseAllDocuments } from 'yaml';
import { defaultService } from './controllers';
import { apiVersionOf, fieldsOf, isLaterKind, kindOf, pluralName, type KindDef } from './data';
import { createPod } from './kubelet';
import { kindAvailable } from './operators';
import { admitPod, newNamespace, podSecurityWarning } from './security';
import { addObj, clone, encode64, find, matches, quantity, removeObj, stable, type Json, type K8sState, type Obj } from './state';
import { defaultClaim, usersOf } from './storage';
import { parseCron, validZone } from './workloads';

/** Error que kubectl escribe tal cual. */
export class KubeError extends Error {}
/** Algo real que el simulador no cubre. */
export class SimError extends Error {}

export const notFound = (k: KindDef, name: string): KubeError => new KubeError(`Error from server (NotFound): ${pluralName(k)} "${name}" not found`);

// ------------------------------------------------------------------ lectura

export function parseManifest(text: string, file: string): Json[] {
  const docs = parseAllDocuments(text);
  const out: Json[] = [];
  for (const d of docs) {
    const e = d.errors[0];
    if (e) {
      const line = e.linePos?.[0].line;
      throw new KubeError(`error: error parsing ${file}: error converting YAML to JSON: yaml: ${line ? `line ${line}: ` : ''}${yamlMessage(e.message)}`);
    }
    const v = d.toJS() as Json;
    if (v === null || v === undefined) continue;
    if (typeof v !== 'object' || Array.isArray(v)) throw new KubeError(`error: error validating "${file}": error validating data: invalid object to validate; if you choose to ignore these errors, turn validation off with --validate=false`);
    if (v.kind === 'List' && Array.isArray(v.items)) out.push(...v.items);
    else out.push(v);
  }
  return out;
}

function yamlMessage(m: string): string {
  const first = m.split('\n')[0]!.replace(/ at line \d+, column \d+:?$/, '');
  if (/tab/i.test(first)) return 'found character that cannot start any token';
  if (/Nested mappings|Implicit keys|implicit map key/i.test(first)) return 'mapping values are not allowed in this context';
  if (/All mapping items|same column/i.test(first)) return 'did not find expected key';
  if (/sequence/i.test(first)) return "did not find expected '-' indicator";
  return first;
}

const goType = (type: string, list: boolean): string => {
  const base = { string: 'string', integer: 'int32', boolean: 'bool', map: 'map[string]string' }[type] ?? `v1.${type}`;
  return list ? `[]${base}` : base;
};
const jsonType = (v: Json): string => (Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v === 'boolean' ? 'bool' : typeof v);

interface Issue {
  path: string;
  message: string;
}

/** Comprueba forma y campos. Devuelve los que faltan; lanza con los que sobran o tienen otro tipo. */
function walk(type: string, value: Json, path: string, kind: KindDef, issues: Issue[], unknown: string[], goPath: string): void {
  const fields = fieldsOf(type);
  if (!fields || value === null || value === undefined) return;
  const mismatch = (v: Json, p: string, want: string) => {
    throw new KubeError(`${kind.kind} in version "${kind.version}" cannot be handled as a ${kind.kind}: json: cannot unmarshal ${jsonType(v)} into Go struct field ${p} of type ${want}`);
  };
  for (const key of Object.keys(value)) if (!(key in fields) && !['apiVersion', 'kind', 'metadata', 'status'].includes(path ? '' : key)) unknown.push(path ? `${path}.${key}` : key);
  for (const [key, def] of Object.entries(fields)) {
    const v = value[key];
    const p = path ? `${path}.${key}` : key;
    const gp = `${goPath || type}.${key}`;
    if (v === undefined || v === null || (def.list && Array.isArray(v) && !v.length && def.required)) {
      if (def.required) issues.push({ path: p, message: 'Required value' });
      continue;
    }
    const items: [Json, string][] = def.list ? (Array.isArray(v) ? v.map((x: Json, i: number) => [x, `${p}[${i}]`] as [Json, string]) : mismatch(v, gp, goType(def.type, true))!) : [[v, p]];
    for (const [item, ip] of items) {
      if (def.type === 'any' || item === null) continue;
      if (def.type === 'string') {
        if (typeof item !== 'string') mismatch(item, gp, 'string');
      } else if (def.type === 'integer') {
        if (typeof item !== 'number') mismatch(item, gp, 'int32');
      } else if (def.type === 'boolean') {
        if (typeof item !== 'boolean') mismatch(item, gp, 'bool');
      } else if (def.type === 'map' || def.type === 'qty') {
        if (typeof item !== 'object' || Array.isArray(item)) mismatch(item, gp, 'map[string]string');
        for (const [k, x] of Object.entries(item)) {
          if (def.type === 'qty') {
            if (x !== null && quantity(x as string) === undefined) throw new KubeError(`${kind.kind} in version "${kind.version}" cannot be handled as a ${kind.kind}: quantities must match the regular expression '^([+-]?[0-9.]+)([eEinumkKMGTP]*[-+]?[0-9]*)$'`);
          } else if (typeof x !== 'string' && x !== null) mismatch(x, gp, 'string');
          else if (x === null) item[k] = '';
        }
      } else if (def.type === 'intstr') {
        if (typeof item !== 'number' && typeof item !== 'string') mismatch(item, gp, 'intstr.IntOrString');
      } else if (typeof item !== 'object' || Array.isArray(item)) mismatch(item, gp, `v1.${def.type}`);
      else walk(def.type, item, ip, kind, issues, unknown, def.type);
    }
  }
}

/** Dónde está el `spec` del Pod en cada tipo que crea Pods. */
export const podSpecPath = (kind: string): string | undefined =>
  kind === 'Pod' ? 'spec' : kind === 'CronJob' ? 'spec.jobTemplate.spec.template.spec' : ['Deployment', 'ReplicaSet', 'StatefulSet', 'DaemonSet', 'Job'].includes(kind) ? 'spec.template.spec' : undefined;

const ACCESS_MODES = ['ReadOnlyMany', 'ReadWriteMany', 'ReadWriteOnce', 'ReadWriteOncePod'];
function claimIssues(spec: Json, path: string, issues: Issue[]): void {
  const modes = (spec?.accessModes ?? []) as Json[];
  if (!modes.length) issues.push({ path: `${path}.accessModes`, message: 'Required value: at least 1 access mode is required' });
  for (const m of modes) if (!ACCESS_MODES.includes(m)) issues.push({ path: `${path}.accessModes`, message: `Unsupported value: "${m ?? ''}": supported values: ${ACCESS_MODES.map((x) => `"${x}"`).join(', ')}` });
  const requests = spec?.resources?.requests;
  if (!requests || !('storage' in requests)) issues.push({ path: `${path}.resources[storage]`, message: 'Required value' });
  else if (!quantity(requests.storage)) issues.push({ path: `${path}.resources[storage]`, message: 'Invalid value: "0": must be greater than zero' });
}

function semantic(o: Json, kind: KindDef, issues: Issue[]): void {
  const base = podSpecPath(kind.kind);
  const podSpec = base?.split('.').reduce((v: Json, k) => v?.[k], o);
  if (podSpec && typeof podSpec === 'object') {
    const seen = new Set<string>();
    const volumes = new Set(((podSpec.volumes ?? []) as Json[]).map((v) => v.name));
    if (kind.kind === 'StatefulSet') for (const t of (o.spec.volumeClaimTemplates ?? []) as Json[]) volumes.add(t.metadata?.name);
    ((podSpec.volumes ?? []) as Json[]).forEach((v, i) => {
      if (v.persistentVolumeClaim && !v.persistentVolumeClaim.claimName) issues.push({ path: `${base}.volumes[${i}].persistentVolumeClaim.claimName`, message: 'Required value' });
      if (v.hostPath && !v.hostPath.path) issues.push({ path: `${base}.volumes[${i}].hostPath.path`, message: 'Required value' });
    });
    if (kind.kind === 'Job' || kind.kind === 'CronJob') {
      const policy = podSpec.restartPolicy ?? 'Always';
      if (policy === 'Always') issues.push({ path: `${base}.restartPolicy`, message: 'Required value: valid values: "OnFailure", "Never"' });
      else if (!['OnFailure', 'Never'].includes(policy)) issues.push({ path: `${base}.restartPolicy`, message: `Unsupported value: "${policy}": supported values: "OnFailure", "Never"` });
    } else if (kind.kind !== 'Pod' && podSpec.restartPolicy && podSpec.restartPolicy !== 'Always') issues.push({ path: `${base}.restartPolicy`, message: `Unsupported value: "${podSpec.restartPolicy}": supported values: "Always"` });
    for (const group of ['initContainers', 'containers'])
      ((podSpec[group] ?? []) as Json[]).forEach((c, i) => {
        const at = `${base}.${group}[${i}]`;
        if (c.name && seen.has(c.name)) issues.push({ path: `${at}.name`, message: `Duplicate value: "${c.name}"` });
        seen.add(c.name);
        if (c.name && !/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(c.name)) issues.push({ path: `${at}.name`, message: `Invalid value: "${c.name}": a lowercase RFC 1123 label must consist of lower case alphanumeric characters or '-'` });
        for (const [k, req] of Object.entries((c.resources?.requests ?? {}) as Record<string, string>)) {
          const lim = c.resources?.limits?.[k];
          if (lim !== undefined && quantity(req)! > quantity(lim)!) issues.push({ path: `${at}.resources.requests`, message: `Invalid value: "${req}": must be less than or equal to ${k} limit of ${lim}` });
        }
        ((c.volumeMounts ?? []) as Json[]).forEach((m, j) => {
          if (!volumes.has(m.name)) issues.push({ path: `${at}.volumeMounts[${j}].name`, message: `Not found: "${m.name}"` });
        });
      });
  }
  if (kind.kind === 'Ingress')
    ((o.spec?.rules ?? []) as Json[]).forEach((r, i) =>
      ((r.http?.paths ?? []) as Json[]).forEach((p, j) => {
        const at = `spec.rules[${i}].http.paths[${j}]`;
        if (!p.pathType) issues.push({ path: `${at}.pathType`, message: 'Required value: pathType must be specified' });
        else if (!['Exact', 'Prefix', 'ImplementationSpecific'].includes(p.pathType)) issues.push({ path: `${at}.pathType`, message: `Unsupported value: "${p.pathType}": supported values: "Exact", "ImplementationSpecific", "Prefix"` });
        if (p.path && !p.path.startsWith('/')) issues.push({ path: `${at}.path`, message: `Invalid value: "${p.path}": must be an absolute path` });
        const port = p.backend?.service?.port;
        if (p.backend?.service && !port?.number && !port?.name) issues.push({ path: `${at}.backend`, message: 'Required value: port name or number is required' });
      }),
    );
  if (kind.kind === 'PodDisruptionBudget' && o.spec?.minAvailable !== undefined && o.spec?.maxUnavailable !== undefined) issues.push({ path: 'spec', message: `Invalid value: {"minAvailable":${JSON.stringify(o.spec.minAvailable)},"maxUnavailable":${JSON.stringify(o.spec.maxUnavailable)}}: minAvailable and maxUnavailable cannot be both set` });
  if (kind.kind === 'HorizontalPodAutoscaler' && o.spec && (o.spec.minReplicas ?? 1) > o.spec.maxReplicas) issues.push({ path: 'spec.maxReplicas', message: `Invalid value: ${o.spec.maxReplicas}: must be greater than or equal to \`minReplicas\`` });
  if (kind.kind === 'NetworkPolicy' && o.spec && !('podSelector' in o.spec)) issues.push({ path: 'spec.podSelector', message: 'Required value' });
  if (kind.kind === 'PersistentVolumeClaim') claimIssues(o.spec, 'spec', issues);
  if (kind.kind === 'StatefulSet') ((o.spec?.volumeClaimTemplates ?? []) as Json[]).forEach((t, i) => claimIssues(t.spec, `spec.volumeClaimTemplates[${i}].spec`, issues));
  if (kind.kind === 'CronJob' && o.spec) {
    const cron = parseCron(String(o.spec.schedule ?? ''));
    if (o.spec.schedule && 'error' in cron) issues.push({ path: 'spec.schedule', message: `Invalid value: "${o.spec.schedule}": ${cron.error}` });
    if (o.spec.timeZone && !validZone(o.spec.timeZone)) issues.push({ path: 'spec.timeZone', message: `Invalid value: "${o.spec.timeZone}": unknown time zone ${o.spec.timeZone}` });
    if (o.spec.concurrencyPolicy && !['Allow', 'Forbid', 'Replace'].includes(o.spec.concurrencyPolicy)) issues.push({ path: 'spec.concurrencyPolicy', message: `Unsupported value: "${o.spec.concurrencyPolicy}": supported values: "Allow", "Forbid", "Replace"` });
  }
  if (['Deployment', 'ReplicaSet', 'StatefulSet', 'DaemonSet'].includes(kind.kind)) {
    const labels = o.spec?.template?.metadata?.labels;
    const sel = o.spec?.selector?.matchLabels;
    if (sel && !matches(labels, sel)) issues.push({ path: 'spec.template.metadata.labels', message: `Invalid value: ${JSON.stringify(labels ?? {})}: \`selector\` does not match template \`labels\`` });
  }
  if (kind.kind === 'Service') {
    if (o.spec?.type && !['ClusterIP', 'NodePort', 'LoadBalancer', 'ExternalName'].includes(o.spec.type)) issues.push({ path: 'spec.type', message: `Unsupported value: "${o.spec.type}": supported values: "ClusterIP", "ExternalName", "LoadBalancer", "NodePort"` });
    if (!o.spec?.ports?.length && o.spec?.clusterIP !== 'None' && o.spec?.type !== 'ExternalName') issues.push({ path: 'spec.ports', message: 'Required value' });
    ((o.spec?.ports ?? []) as Json[]).forEach((p, i) => {
      if (p.nodePort && (p.nodePort < 30000 || p.nodePort > 32767)) issues.push({ path: `spec.ports[${i}].nodePort`, message: `Invalid value: ${p.nodePort}: provided port is not in the valid range. The range of valid ports is 30000-32767` });
      if (p.nodePort && (o.spec.type ?? 'ClusterIP') === 'ClusterIP') issues.push({ path: `spec.ports[${i}].nodePort`, message: "Forbidden: may not be used when `type` is 'ClusterIP'" });
    });
  }
}

/** Quita los campos vacíos (`clave:` sin valor), que Kubernetes trata como no escritos. */
function prune(v: Json): Json {
  if (Array.isArray(v)) return v.map(prune);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null && x !== undefined).map(([k, x]) => [k, prune(x)]));
  return v;
}

export interface Checked {
  kind: KindDef;
  obj: Json;
}

/** Valida un documento de un fichero. `verb` es lo que kubectl intentaba hacer. */
export function checkManifest(doc: Json, file: string, verb = 'creating'): Checked {
  const invalid = (what: string) => new KubeError(`error: error validating "${file}": error validating data: ${what}; if you choose to ignore these errors, turn validation off with --validate=false`);
  const missing = [!doc.apiVersion && 'apiVersion not set', !doc.kind && 'kind not set'].filter(Boolean);
  if (missing.length) throw invalid(missing.length > 1 ? `[${missing.join(', ')}]` : String(missing[0]));
  const kind = kindOf(doc.kind);
  if (!kind || apiVersionOf(kind) !== doc.apiVersion) {
    if (!kind && isLaterKind(String(doc.kind).toLowerCase())) throw new SimError(`${doc.kind} llega en un módulo posterior: todavía no se puede crear en esta consola.`);
    throw new KubeError(`error: resource mapping not found for name: "${doc.metadata?.name ?? ''}" namespace: "${doc.metadata?.namespace ?? ''}" from "${file}": no matches for kind "${doc.kind}" in version "${doc.apiVersion}"\nensure CRDs are installed first`);
  }
  if (['Event', 'EndpointSlice', 'Endpoints', 'Node', 'ReplicaSet'].includes(kind.kind)) throw new SimError(`los ${kind.kind} los crea el propio clúster; aquí no se escriben a mano.`);
  const issues: Issue[] = [];
  const unknown: string[] = [];
  const at = (m: string) => new KubeError(`Error from server (BadRequest): error when ${verb} "${file}": ${m}`);
  try {
    walk('ObjectMeta', doc.metadata, 'metadata', kind, [], unknown, 'ObjectMeta');
    walk(kind.kind, doc, '', kind, issues, unknown, '');
  } catch (e) {
    if (e instanceof KubeError) throw at(e.message);
    throw e;
  }
  if (unknown.length) throw at(`${kind.kind} in version "${kind.version}" cannot be handled as a ${kind.kind}: strict decoding error: ${unknown.map((u) => `unknown field "${u}"`).join(', ')}`);
  const name = doc.metadata?.name;
  if (!name) throw new KubeError(`error: error when ${verb} "${file}": resource name may not be empty`);
  if (!/^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$/.test(name)) issues.unshift({ path: 'metadata.name', message: `Invalid value: "${name}": a lowercase RFC 1123 subdomain must consist of lower case alphanumeric characters, '-' or '.', and must start and end with an alphanumeric character` });
  semantic(doc, kind, issues);
  if (issues.length) throw invalidObject(kind, name, issues);
  const obj = prune(clone(doc));
  if (kind.kind === 'Secret') {
    for (const [k, v] of Object.entries((obj.data ?? {}) as Record<string, string>))
      if (!/^[A-Za-z0-9+/\s]*={0,2}$/.test(v) || v.replace(/\s/g, '').length % 4) throw at(`Secret in version "v1" cannot be handled as a Secret: illegal base64 data at input byte ${Math.max(0, v.search(/[^A-Za-z0-9+/=]/))} (data.${k})`);
    if (obj.stringData) {
      obj.data = { ...obj.data, ...Object.fromEntries(Object.entries(obj.stringData as Record<string, string>).map(([k, v]) => [k, encode64(v)])) };
      delete obj.stringData;
    }
    obj.type ??= 'Opaque';
  }
  return { kind, obj };
}

function invalidObject(kind: KindDef, name: string, issues: Issue[]): KubeError {
  const text = issues.map((i) => `${i.path}: ${i.message}`);
  return new KubeError(`The ${kind.kind} "${name}" is invalid: ${text.length === 1 ? text[0] : text.map((t) => `\n* ${t}`).join('')}`);
}

// ------------------------------------------------------------------ escritura

function body(obj: Json): Json {
  const { apiVersion: _a, kind: _k, metadata: _m, status: _s, ...rest } = obj;
  return rest;
}

function ensureNamespace(s: K8sState, ns: string, verb: string, file?: string): void {
  if (!find(s, 'Namespace', undefined, ns)) throw new KubeError(`Error from server (NotFound): ${file ? `error when ${verb} "${file}": ` : ''}namespaces "${ns}" not found`);
}

/** Guarda un objeto nuevo, ya validado. */
export function createObject(s: K8sState, { kind, obj }: Checked, ns: string, file?: string): Obj {
  const namespace = kind.namespaced ? (obj.metadata.namespace ?? ns) : undefined;
  const name = obj.metadata.name;
  if (!kindAvailable(s, kind)) throw new KubeError(`error: resource mapping not found for name: "${name}" namespace: "${obj.metadata.namespace ?? ''}" from "${file ?? ''}": no matches for kind "${kind.kind}" in version "${obj.apiVersion}"\nensure CRDs are installed first`);
  if (namespace) ensureNamespace(s, namespace, 'creating', file);
  if (find(s, kind.kind, namespace, name)) throw new KubeError(`Error from server (AlreadyExists): ${file ? `error when creating "${file}": ` : ''}${pluralName(kind)} "${name}" already exists`);
  if (kind.kind === 'Namespace') return newNamespace(s, name, obj.metadata.labels, obj.metadata.annotations);
  if (kind.kind === 'Pod') {
    const a = admitPod(s, namespace!, clone(obj.spec));
    if (a.error) throw new KubeError(`Error from server (Forbidden): ${file ? `error when creating "${file}": ` : ''}pods "${name}" is forbidden: ${a.error}`);
    return createPod(s, { name, namespace: namespace!, labels: obj.metadata.labels, annotations: a.annotations ? { ...obj.metadata.annotations, ...a.annotations } : obj.metadata.annotations, spec: a.spec });
  }
  const created = addObj(s, { ...clone(body(obj)), apiVersion: obj.apiVersion, kind: kind.kind, metadata: { name, ...(namespace ? { namespace } : {}), ...(obj.metadata.labels ? { labels: clone(obj.metadata.labels) } : {}), ...(obj.metadata.annotations ? { annotations: clone(obj.metadata.annotations) } : {}) } });
  if (kind.kind === 'Service') defaultService(s, created);
  if (kind.kind === 'PersistentVolumeClaim') defaultClaim(s, created);
  return created;
}

const MERGE_KEYS = ['name', 'containerPort', 'port', 'mountPath'];
const mergeKey = (items: Json[]): string | undefined => MERGE_KEYS.find((k) => items.length > 0 && items.every((i) => i && typeof i === 'object' && i[k] !== undefined));

/** Mezcla a tres bandas de `kubectl apply`: lo que hay, lo último aplicado y lo que se pide ahora. */
export function merge3(live: Json, last: Json, want: Json): Json {
  if (Array.isArray(want)) {
    const key = Array.isArray(live) ? mergeKey([...want, ...live]) : undefined;
    if (!key) return clone(want);
    const lastKeys = new Set((Array.isArray(last) ? last : []).map((x: Json) => x?.[key]));
    const wantKeys = new Set(want.map((x: Json) => x[key]));
    const merged = want.map((w: Json) => {
      const l = (live as Json[]).find((x) => x[key] === w[key]);
      return l ? merge3(l, (Array.isArray(last) ? last : []).find((x: Json) => x?.[key] === w[key]), w) : clone(w);
    });
    return [...merged, ...(live as Json[]).filter((x) => !wantKeys.has(x[key]) && !lastKeys.has(x[key])).map(clone)];
  }
  if (want && typeof want === 'object') {
    const base: Record<string, Json> = live && typeof live === 'object' && !Array.isArray(live) ? clone(live) : {};
    if (last && typeof last === 'object') for (const k of Object.keys(last)) if (!(k in want)) delete base[k];
    for (const [k, v] of Object.entries(want)) base[k] = merge3(live?.[k], last?.[k], v);
    return base;
  }
  return want;
}

/** Con el modo `warn` de Pod Security, avisa al crear algo cuyos Pods no cumplirían. */
export function podWarning(s: K8sState, { kind, obj }: Checked, ns: string | undefined): string | undefined {
  const path = podSpecPath(kind.kind);
  const spec = path?.split('.').reduce((v: Json, k) => v?.[k], obj);
  return spec && ns && kind.kind !== 'Pod' ? podSecurityWarning(s, ns, spec) : undefined;
}

/** Mezcla de `kubectl patch` y de Kustomize: las listas con `name` se casan por nombre y `null` borra. */
export function strategicMerge(live: Json, want: Json): Json {
  if (Array.isArray(want) && Array.isArray(live)) {
    const key = mergeKey([...want, ...live]);
    if (key) return [...live.map((l) => { const w = want.find((x) => x[key] === l[key]); return w ? strategicMerge(l, w) : l; }), ...want.filter((w) => !live.some((l) => l[key] === w[key]))];
  }
  if (want && typeof want === 'object' && !Array.isArray(want)) {
    const base = { ...(live && typeof live === 'object' ? live : {}) };
    for (const [k, v] of Object.entries(want)) if (v === null) delete base[k]; else base[k] = strategicMerge(base[k], v);
    return base;
  }
  return want;
}

export type ApplyResult = 'created' | 'configured' | 'unchanged';

/** Cambia el contenido de un objeto. Devuelve si ha cambiado algo. */
export function updateObject(s: K8sState, live: Obj, next: { labels?: Json; annotations?: Json; body: Json }): boolean {
  const kind = kindOf(live.kind)!;
  const key = (b: Json, l: Json, a: Json) => stable({ b, l: l ?? {}, a: a ?? {} });
  if (key(next.body, next.labels, next.annotations) === key(body(live), live.metadata.labels, live.metadata.annotations)) return false;
  if (live.kind === 'Deployment' && stable(live.spec.selector) !== stable(next.body.spec?.selector))
    throw new KubeError(`The Deployment "${live.metadata.name}" is invalid: spec.selector: Invalid value: ${JSON.stringify(next.body.spec?.selector)}: field is immutable`);
  if (['RoleBinding', 'ClusterRoleBinding'].includes(live.kind) && stable(live.roleRef) !== stable(next.body.roleRef)) throw new KubeError(`The ${live.kind} "${live.metadata.name}" is invalid: roleRef: Invalid value: ${JSON.stringify(next.body.roleRef)}: cannot change roleRef`);
  if (live.kind === 'StatefulSet') {
    const { replicas: _r, template: _t, updateStrategy: _u, minReadySeconds: _m, revisionHistoryLimit: _h, persistentVolumeClaimRetentionPolicy: _p, ordinals: _o, ...fixed } = live.spec;
    if (Object.keys({ ...fixed, ...next.body.spec }).some((k) => !['replicas', 'template', 'updateStrategy', 'minReadySeconds', 'revisionHistoryLimit', 'persistentVolumeClaimRetentionPolicy', 'ordinals'].includes(k) && stable(live.spec[k]) !== stable(next.body.spec[k])))
      throw new KubeError(`The StatefulSet "${live.metadata.name}" is invalid: spec: Forbidden: updates to statefulset spec for fields other than 'replicas', 'ordinals', 'template', 'updateStrategy', 'revisionHistoryLimit', 'persistentVolumeClaimRetentionPolicy' and 'minReadySeconds' are forbidden`);
  }
  if (live.kind === 'DaemonSet' && stable(live.spec.selector) !== stable(next.body.spec?.selector)) throw new KubeError(`The DaemonSet "${live.metadata.name}" is invalid: spec.selector: Invalid value: ${JSON.stringify(next.body.spec?.selector)}: field is immutable`);
  if (live.kind === 'Job' && stable(live.spec.template) !== stable(next.body.spec?.template)) throw new KubeError(`The Job "${live.metadata.name}" is invalid: spec.template: Invalid value: ${JSON.stringify(next.body.spec?.template)}: field is immutable`);
  if (live.kind === 'PersistentVolumeClaim') claimUpdate(s, live, next.body.spec);
  if (live.kind === 'Service' && live.spec.clusterIP && (live.spec.clusterIP === 'None') !== (next.body.spec?.clusterIP === 'None') && next.body.spec?.clusterIP) throw new KubeError(`The Service "${live.metadata.name}" is invalid: spec.clusterIPs[0]: Invalid value: ["${next.body.spec.clusterIP}"]: may not change once set`);
  if (live.kind === 'Pod') {
    const soft = (spec: Json) => stable({ ...spec, containers: (spec.containers as Json[]).map((c) => ({ ...c, image: '' })) });
    if (soft(live.spec) !== soft(next.body.spec)) throw new KubeError(`The Pod "${live.metadata.name}" is invalid: spec: Forbidden: pod updates may not change fields other than \`spec.containers[*].image\`,\`spec.initContainers[*].image\`,\`spec.activeDeadlineSeconds\`,\`spec.tolerations\` (only additions to existing tolerations),\`spec.terminationGracePeriodSeconds\` (allow it to be set to 1 if it was previously negative)`);
    if (stable(live.spec) !== stable(next.body.spec)) for (const c of s.rt[live.metadata.uid]!.containers) Object.assign(c, { state: 'waiting', reason: 'ContainerCreating', nextStart: 0, last: { reason: 'Completed', exitCode: 0, startedAt: c.startedAt, finishedAt: s.clock, logs: c.logs } });
  }
  const issues: Issue[] = [];
  semantic({ ...next.body, metadata: live.metadata }, kind, issues);
  if (issues.length) throw invalidObject(kind, live.metadata.name, issues);
  for (const k of Object.keys(body(live))) if (!(k in next.body)) delete live[k];
  Object.assign(live, clone(next.body));
  if (next.labels) live.metadata.labels = clone(next.labels);
  if (next.annotations) live.metadata.annotations = clone(next.annotations);
  live.metadata.generation++;
  if (live.kind === 'Service') defaultService(s, live);
  return true;
}

/** De un PVC solo se puede ampliar el tamaño, y solo si ya tiene disco y su clase lo permite. */
function claimUpdate(s: K8sState, live: Obj, next: Json): void {
  const size = (spec: Json) => quantity(spec?.resources?.requests?.storage) ?? 0;
  const rest = (spec: Json) => stable({ ...spec, resources: undefined });
  const invalid = (text: string) => new KubeError(`The PersistentVolumeClaim "${live.metadata.name}" is invalid: ${text}`);
  if (rest(live.spec) !== rest(next) || (size(live.spec) !== size(next) && !live.spec.volumeName)) throw invalid('spec: Forbidden: spec is immutable after creation except resources.requests and volumeAttributesClassName for bound claims');
  if (size(next) < size(live.spec)) throw invalid('spec.resources.requests.storage: Forbidden: field can not be less than previous value');
  if (size(next) > size(live.spec) && !find(s, 'StorageClass', undefined, live.spec.storageClassName ?? '')?.allowVolumeExpansion)
    throw new KubeError(`Error from server (Forbidden): persistentvolumeclaims "${live.metadata.name}" is forbidden: only dynamically provisioned pvc can be resized and the storageclass that provisions the pvc must support resize`);
}

export function applyObject(s: K8sState, checked: Checked, ns: string, file: string): { result: ApplyResult; obj: Obj; warning?: string } {
  const { kind, obj } = checked;
  const namespace = kind.namespaced ? (obj.metadata.namespace ?? ns) : undefined;
  const want = { labels: obj.metadata.labels, annotations: obj.metadata.annotations, body: body(obj) };
  const live = find(s, kind.kind, namespace, obj.metadata.name);
  if (!live) {
    const created = createObject(s, checked, ns, file);
    s.applied[created.metadata.uid] = clone(want);
    const unsafe = podWarning(s, checked, namespace);
    return { result: 'created', obj: created, ...(unsafe ? { warning: unsafe } : {}) };
  }
  const last = s.applied[live.metadata.uid];
  const changed = updateObject(s, live, { labels: merge3(live.metadata.labels, last?.labels, want.labels ?? {}), annotations: merge3(live.metadata.annotations, last?.annotations, want.annotations ?? {}), body: merge3(body(live), last?.body, want.body) });
  s.applied[live.metadata.uid] = clone(want);
  return {
    result: changed ? 'configured' : 'unchanged',
    obj: live,
    ...(last ? {} : { warning: `Warning: resource ${kind.plural}/${live.metadata.name} is missing the kubectl.kubernetes.io/last-applied-configuration annotation which is required by kubectl apply. kubectl apply should only be used on resources created declaratively by either kubectl create --save-config or kubectl apply. The missing annotation will be patched automatically.` }),
  };
}

/** Cambia un objeto con una función sobre una copia, pasando por la misma validación. */
export function mutate(s: K8sState, live: Obj, fn: (draft: { labels: Record<string, string>; annotations: Record<string, string>; body: Json }) => void): boolean {
  const draft = { labels: { ...live.metadata.labels }, annotations: { ...live.metadata.annotations }, body: clone(body(live)) };
  fn(draft);
  // Pasa por la comprobación de campos y tipos, como cualquier petición.
  checkManifest({ apiVersion: live.apiVersion, kind: live.kind === 'ReplicaSet' ? 'ReplicaSet' : live.kind, metadata: { name: live.metadata.name, labels: draft.labels }, ...clone(draft.body) }, live.metadata.name, 'updating');
  return updateObject(s, live, draft);
}

export function deleteObject(s: K8sState, o: Obj): void {
  if (o.kind === 'Namespace' && ['default', 'kube-system', 'kube-public', 'kube-node-lease'].includes(o.metadata.name))
    throw new KubeError(`Error from server (Forbidden): namespaces "${o.metadata.name}" is forbidden: this namespace may not be deleted`);
  // Un PVC en uso no se borra: espera en `Terminating` a que ningún Pod lo tenga montado.
  if (o.kind === 'PersistentVolumeClaim' && usersOf(s, o).length) o.metadata.deleting = true;
  else removeObj(s, o);
}

