/** `kubectl` simulado (kubernetes-spec §4.6). */
import { stringify } from 'yaml';
import { formatTable, normalizePath, type TermLine } from '@core/sim';
import { applyObject, checkManifest, createObject, deleteObject, KubeError, mutate, notFound, parseManifest, podSpecPath, podWarning, SimError, strategicMerge, type Checked } from '../api';
import { advance, advanceUntil, currentRs, deploymentOf, podsOf, replicaSetsOf, revisionOf, rolloutStatus, templateOf } from '../controllers';
import { apiVersionOf, fieldsOf, findImage, findKind, isLaterKind, kindOf, kinds, resourceName, typeDoc, type KindDef } from '../data';
import { kustomize } from '../kustomize';
import { podReady, readyEndpoints } from '../net';
import { projectsOf } from '../openshift';
import { kindAvailable } from '../operators';
import { clone, emit, encode64, errLines, fail, find, list, ok, out, parseSelector, quantity, sim, simFail, suffix, type ContainerRt, type Json, type K8sState, type Obj, type Out } from '../state';
import { describe, findObject, objectsOf, render, table, viewPod } from '../view';
import { cpuUsage } from '../scaling';
import { podSecurityViolations } from '../security';
import { memberStatus, ownPods, revisionName } from '../workloads';
import { on, one, parseArgs, UsageError, VALUE, type Args, type Ctx } from './args';
import { actor, auth, guard, isOut, securityDoc } from './auth';
import { contextFor, execArgv, execLine } from './container';
import { autoscaleDoc, cordon, drain, taint } from './nodes';

// ------------------------------------------------------------------ selección de recursos

function kindFor(token: string): KindDef {
  const k = findKind(token);
  if (k) return k;
  if (isLaterKind(token.toLowerCase())) throw new SimError(`${token} llega en un módulo posterior: todavía no está en esta consola.`);
  throw new KubeError(`error: the server doesn't have a resource type "${token}"`);
}

const ALL = ['Pod', 'Service', 'DaemonSet', 'Deployment', 'ReplicaSet', 'StatefulSet', 'CronJob', 'Job', 'BuildConfig', 'Build', 'ImageStream', 'Route'];

interface Target {
  kind: KindDef;
  name?: string;
}

/** `pods`, `deploy,rs`, `pod web`, `deployment/web svc/web`, `all`. */
function targets(pos: string[], verb: string): Target[] {
  if (!pos.length) throw new UsageError(verb === 'get' ? 'You must specify the type of resource to get. Use "kubectl api-resources" for a complete list of supported resources.\n\nerror: Required resource not specified.' : 'error: You must provide one or more resources by argument or filename.');
  if (pos.some((p) => p.includes('/')))
    return pos.map((p) => {
      const [t, name] = p.split('/');
      if (!name) throw new KubeError('error: there is no need to specify a resource type as a separate argument when passing arguments in resource/name form (e.g. \'kubectl get resource/<resource_name>\' instead of \'kubectl get resource resource/<resource_name>\'');
      return { kind: kindFor(t!), name };
    });
  const types = pos[0]!.split(',').filter(Boolean).flatMap((t) => (t === 'all' ? ALL.map((k) => kindOf(k)!) : [kindFor(t)]));
  const names = pos.slice(1);
  return names.length ? types.flatMap((kind) => names.map((name) => ({ kind, name }))) : types.map((kind) => ({ kind }));
}

function select(c: Ctx, t: Target): Obj[] {
  const { s, a, ns } = c;
  if (!kindAvailable(s, t.kind)) {
    if (a.pos[0]?.split(',').includes('all')) return [];
    throw new KubeError(`error: the server doesn't have a resource type "${t.kind.plural}"`);
  }
  // Cada usuario lista solo sus Projects.
  if (t.kind.kind === 'Project' && !t.name) return objectsOf(s, t.kind).filter((o) => projectsOf(s, actor(c)).includes(o.metadata.name)).sort((x, y) => x.metadata.name.localeCompare(y.metadata.name));
  guard(c, t.name ? 'get' : 'list', t.kind, t.name);
  const scope = on(a, 'all-namespaces') ? undefined : ns;
  if (t.name) {
    const o = findObject(s, t.kind, ns, t.name);
    if (!o) throw notFound(t.kind, t.name);
    return [o];
  }
  const sel = one(a, 'selector');
  const field = one(a, 'field-selector');
  let objs = objectsOf(s, t.kind, scope);
  if (sel) objs = objs.filter((o) => parseSelector(sel)(o.metadata.labels));
  if (field)
    for (const f of field.split(',')) {
      const [path, v] = f.split(/==?/);
      objs = objs.filter((o) => String(path!.split('.').reduce((x: Json, k) => x?.[k], render(s, o)) ?? '') === v);
    }
  return [...objs].sort((x, y) => (x.metadata.namespace ?? '').localeCompare(y.metadata.namespace ?? '') || (t.kind.kind === 'Event' ? 0 : x.metadata.name.localeCompare(y.metadata.name)));
}

/** Objetos de los argumentos, con `-l` o `--all` cuando el verbo lo exige. */
function selectAll(c: Ctx, verb: string): Obj[] {
  if (c.a.flags.has('filename') || c.a.flags.has('kustomize')) return manifestsIn(c).map(({ doc, file }) => {
    const { kind, obj } = checkManifest(doc, file);
    const o = find(c.s, kind.kind, obj.metadata.namespace ?? c.ns, obj.metadata.name);
    if (!o) throw notFound(kind, obj.metadata.name);
    return o;
  });
  const VERBS: Record<string, string> = { delete: 'delete', scale: 'patch', set: 'patch', patch: 'patch', label: 'patch', annotation: 'patch', rollout: 'get' };
  const ts = targets(c.a.pos, verb);
  for (const t of ts) if (VERBS[verb]) guard(c, VERBS[verb]!, t.kind, t.name, c.ns, verb === 'scale' ? 'scale' : undefined);
  if (ts.some((t) => !t.name) && !c.a.flags.has('selector') && !on(c.a, 'all')) throw new UsageError(`error: resource(s) were provided, but no name was specified`);
  return ts.flatMap((t) => select(c, t));
}

/** Manifiestos de `-f` y `-k`. */
const manifestsIn = (c: Ctx): { doc: Json; file: string }[] => [...(c.a.flags.get('filename') ?? []).flatMap((f) => readFiles(c, f)), ...(c.a.flags.get('kustomize') ?? []).flatMap((d) => kustomize(c.s.files, d).map((doc) => ({ doc, file: d })))];

function readFiles({ s, stdin }: Ctx, arg: string): { doc: Json; file: string }[] {
  if (arg === '-') return parseManifest((stdin ?? []).join('\n'), 'STDIN').map((doc) => ({ doc, file: 'STDIN' }));
  const path = normalizePath(arg.replace(/^~\/lab\/?/, ''));
  if (s.files[path] !== undefined) return parseManifest(s.files[path], arg).map((doc) => ({ doc, file: arg }));
  const inDir = Object.keys(s.files).filter((f) => (path ? f.startsWith(`${path}/`) : !f.includes('/')) && /\.(ya?ml|json)$/.test(f)).sort();
  if (inDir.length) return inDir.flatMap((f) => parseManifest(s.files[f]!, f).map((doc) => ({ doc, file: f })));
  throw new KubeError(`error: the path "${arg}" does not exist`);
}

// ------------------------------------------------------------------ jsonpath

function pathValues(root: Json, path: string): Json[] {
  const tokens = path.match(/\[[^\]]*\]|(?:\\.|[^.[\]\\])+/g) ?? [];
  let cur: Json[] = [root];
  for (const t of tokens) {
    if (t.startsWith('[')) {
      const inner = t.slice(1, -1).trim();
      if (inner === '*') cur = cur.flatMap((v) => (Array.isArray(v) ? v : Object.values(v ?? {})));
      else if (/^-?\d+$/.test(inner)) cur = cur.map((v) => (Array.isArray(v) ? v.at(Number(inner)) : undefined));
      else cur = cur.map((v) => v?.[inner.replace(/^['"]|['"]$/g, '')]);
    } else cur = t === '*' ? cur.flatMap((v) => Object.values(v ?? {})) : cur.map((v) => v?.[t.replace(/\\(.)/g, '$1')]);
    cur = cur.filter((v) => v !== undefined && v !== null);
  }
  return cur;
}
const text = (v: Json): string => (typeof v === 'object' ? JSON.stringify(v) : String(v));

export function jsonpath(root: Json, template: string): string {
  const tpl = template.startsWith('{') || template.includes('{') ? template : `{${template}}`;
  const range = /\{range ([^}]+)\}([\s\S]*?)\{end\}/.exec(tpl);
  if (range) return jsonpath(root, tpl.slice(0, range.index)) + pathValues(root, range[1]!.trim()).map((v) => jsonpath(v, range[2]!)).join('') + jsonpath(root, tpl.slice(range.index + range[0].length));
  return tpl.replace(/\{([^}]*)\}/g, (_, e: string) => {
    const ex = e.trim();
    const lit = /^["'](.*)["']$/.exec(ex);
    if (lit) return lit[1]!.replace(/\\n/g, '\n').replace(/\\t/g, '\t');
    return pathValues(root, ex.replace(/^[$@]/, '')).map(text).join(' ');
  }).replace(/\\n/g, '\n');
}

function printObjects(c: Ctx, objs: Obj[], single: boolean, output: string): Out {
  const data = objs.map((o) => render(c.s, o));
  const root = single ? data[0] : { apiVersion: 'v1', items: data, kind: 'List', metadata: { resourceVersion: '' } };
  if (output === 'json') return ok(JSON.stringify(root, null, 4));
  if (output === 'yaml') return ok(toYaml(root));
  if (output === 'name') return ok(...objs.map((o) => `${resourceName(kindOf(o.kind)!)}/${o.metadata.name}`));
  const jp = /^jsonpath=([\s\S]*)$/.exec(output);
  if (jp) {
    const r = jsonpath(root, jp[1]!);
    return r ? ok(...r.replace(/\n$/, '').split('\n')) : ok();
  }
  if (/^(custom-columns|go-template)/.test(output)) return simFail(`-o ${output.split('=')[0]} no está disponible en este lab; prueba -o jsonpath.`);
  return fail(`error: unable to match a printer suitable for the output format "${output}", allowed formats are: custom-columns,go-template,json,jsonpath,name,wide,yaml`);
}
const toYaml = (v: Json): string => stringify(v, { lineWidth: 0, aliasDuplicateObjects: false }).replace(/\n$/, '');

// ------------------------------------------------------------------ get y describe

function get(c: Ctx): Out {
  const { s, a } = c;
  const output = one(a, 'output');
  const fromFile = a.flags.has('filename') || a.flags.has('kustomize');
  const groups: { kind: KindDef; objs: Obj[] }[] = [];
  let named: boolean;
  if (fromFile) {
    for (const o of selectAll(c, 'get')) groups.push({ kind: kindOf(o.kind)!, objs: [o] });
    named = groups.length === 1;
  } else {
    const ts = targets(a.pos, 'get');
    named = ts.length === 1 && Boolean(ts[0]!.name);
    const errors: TermLine[] = [];
    for (const t of ts) {
      try {
        const objs = select(c, t);
        const same = groups.find((g) => g.kind === t.kind);
        if (same && t.name) same.objs.push(...objs);
        else groups.push({ kind: t.kind, objs });
      } catch (e) {
        if (!(e instanceof KubeError) || ts.length === 1) throw e;
        errors.push(...errLines(e.message));
      }
    }
    if (errors.length && !groups.some((g) => g.objs.length)) return { lines: errors, code: 1 };
    if (errors.length) return { lines: [...print(c, groups, output, named).lines, ...errors], code: 1 };
  }
  const first = print(c, groups, output, named);
  if (!on(a, 'watch') || !groups.length) return first;
  // `-w`: deja correr el reloj y escribe cada fila cuando cambia.
  const lines = [...first.lines];
  const kind = groups[0]!.kind;
  let prev = new Map(groups[0]!.objs.map((o) => [o.metadata.uid, '']));
  // Un cambio solo de antigüedad o duración no es un cambio.
  const key = (row: string) => row.replace(/\b(\d+[dhms])+\b/g, '').replace(/\s+/g, ' ');
  for (let i = 0; i < 60; i++) {
    advance(s, 1);
    const objs = select(c, { kind, ...(a.pos[1] ? { name: a.pos[1] } : {}) });
    const [head, ...rows] = table(s, kind, objs, { wide: output === 'wide' });
    if (!prev.size && objs.length && !groups[0]!.objs.length) lines.push({ text: head! });
    const next = new Map(objs.map((o, j) => [o.metadata.uid, key(rows[j]!)]));
    if (i > 0) objs.forEach((o, j) => prev.get(o.metadata.uid) !== next.get(o.metadata.uid) && lines.push({ text: rows[j]! }));
    prev = next;
  }
  lines.push(sim('han pasado 60 segundos; en la terminal real seguiría mirando hasta que pulses Ctrl+C.'));
  return { lines, code: 0 };
}

function print(c: Ctx, groups: { kind: KindDef; objs: Obj[] }[], output: string | undefined, named: boolean): Out {
  const { s, a, ns } = c;
  const all = groups.flatMap((g) => g.objs);
  const sortBy = one(a, 'sort-by');
  if (sortBy) {
    const path = sortBy.replace(/^\{?\.?|\}$/g, '');
    for (const g of groups) g.objs = [...g.objs].sort((x, y) => String(pathValues(render(s, x), path)[0] ?? '').localeCompare(String(pathValues(render(s, y), path)[0] ?? ''), undefined, { numeric: true }));
  }
  if (output && output !== 'wide') return printObjects(c, sortBy ? groups.flatMap((g) => g.objs) : all, named, output);
  const lines: TermLine[] = [];
  if (groups.some((g) => g.kind.kind === 'Endpoints')) lines.push({ text: 'Warning: v1 Endpoints is deprecated in v1.33+; use discovery.k8s.io/v1 EndpointSlice', kind: 'warn' });
  if (!all.length) return { lines: [...lines, ...out(groups.some((g) => g.kind.namespaced) && !on(a, 'all-namespaces') ? `No resources found in ${ns} namespace.` : 'No resources found')], code: 0 };
  const multi = groups.length > 1;
  groups.filter((g) => g.objs.length).forEach((g, i) => {
    if (i) lines.push({ text: '' });
    const t = table(s, g.kind, g.objs, { wide: output === 'wide', showLabels: on(a, 'show-labels'), allNamespaces: on(a, 'all-namespaces'), ...(multi ? { prefix: resourceName(g.kind) } : {}) });
    lines.push(...out(...(on(a, 'no-headers') ? t.slice(1) : t)));
  });
  return { lines, code: 0 };
}

function describeCmd(c: Ctx): Out {
  const objs = c.a.flags.has('filename') ? selectAll(c, 'describe') : targets(c.a.pos, 'describe').flatMap((t) => {
    if (t.name && !findObject(c.s, t.kind, c.ns, t.name)) {
      // `describe` acepta el principio del nombre.
      const pre = objectsOf(c.s, t.kind, c.ns).filter((o) => o.metadata.name.startsWith(t.name!));
      if (pre.length) return pre;
    }
    return select(c, t);
  });
  if (!objs.length) return ok(`No resources found in ${c.ns} namespace.`);
  return { lines: out(...objs.flatMap((o, i) => [...(i ? ['', ''] : []), ...describe(c.s, o)])), code: 0 };
}

// ------------------------------------------------------------------ crear, aplicar y borrar

const label = (o: { kind: string; metadata: { name: string } }): string => `${resourceName(kindOf(o.kind)!)}/${o.metadata.name}`;
const dryText = (a: Args): string => (a.flags.has('dry-run') ? ` (${one(a, 'dry-run') === 'server' ? 'server ' : ''}dry run)` : '');

function apply(c: Ctx): Out {
  const { s, a, ns } = c;
  const files = a.flags.get('filename');
  if (!files && !a.flags.has('kustomize')) return fail('error: must specify one of -f and -k');
  const lines: TermLine[] = [];
  let code = 0;
  for (const { doc, file } of manifestsIn(c)) {
    try {
      const checked = checkManifest(doc, file);
      if (a.flags.has('dry-run')) {
        const live = find(s, checked.kind.kind, checked.obj.metadata.namespace ?? ns, checked.obj.metadata.name);
        lines.push(...out(`${label(checked.obj)} ${live ? 'configured' : 'created'}${dryText(a)}`));
        continue;
      }
      const where = checked.obj.metadata.namespace ?? ns;
      guard(c, find(s, checked.kind.kind, where, checked.obj.metadata.name) ? 'patch' : 'create', checked.kind, undefined, where);
      const r = applyObject(s, checked, ns, file);
      if (r.warning) lines.push({ text: r.warning, kind: 'warn' });
      lines.push(...out(`${label(r.obj)} ${r.result}`));
      emit(s, `apply:${checked.kind.singular}/${r.obj.metadata.name}:${r.result}`);
    } catch (e) {
      code = 1;
      if (e instanceof KubeError) lines.push(...errLines(e.message));
      else if (e instanceof SimError) lines.push(sim(e.message));
      else throw e;
    }
  }
  return { lines, code };
}

const pairs = (items: string[] | undefined, flag: string): Record<string, string> =>
  Object.fromEntries((items ?? []).flatMap((i) => (flag === 'env' ? [i] : i.split(','))).map((i) => {
    const eq = i.indexOf('=');
    if (eq < 1) throw new KubeError(`error: invalid ${flag} format: ${i}`);
    return [i.slice(0, eq), i.slice(eq + 1)];
  }));

function literals({ s, a }: Ctx): Record<string, string> {
  const data: Record<string, string> = {};
  for (const l of a.flags.get('from-literal') ?? []) {
    const eq = l.indexOf('=');
    if (eq < 1) throw new KubeError(`error: invalid literal source ${l}, expected key=value`);
    data[l.slice(0, eq)] = l.slice(eq + 1);
  }
  for (const f of a.flags.get('from-file') ?? []) {
    const [key, path] = f.includes('=') ? [f.slice(0, f.indexOf('=')), f.slice(f.indexOf('=') + 1)] : [f.split('/').pop()!, f];
    const t = s.files[normalizePath(path)];
    if (t === undefined) throw new KubeError(`error: error reading ${path}: no such file or directory`);
    data[key] = t;
  }
  return data;
}

/** Guarda lo construido por un comando imperativo, o lo enseña con `--dry-run -o yaml`. */
function submit(c: Ctx, doc: Json, verb = 'created'): Out {
  const { s, a, ns } = c;
  const checked: Checked = checkManifest(doc, doc.metadata.name, 'creating');
  const output = one(a, 'output');
  guard(c, 'create', checked.kind);
  const made = a.flags.has('dry-run') ? undefined : createObject(s, checked, ns);
  const unsafe = made && podWarning(s, checked, made.metadata.namespace);
  if (output === 'yaml' || output === 'json') {
    const shown = { ...checked.obj, metadata: { ...checked.obj.metadata, ...(checked.kind.namespaced && a.flags.has('namespace') ? { namespace: ns } : {}) } };
    return ok(output === 'yaml' ? toYaml(shown) : JSON.stringify(shown, null, 4));
  }
  return { lines: [...(unsafe ? [{ text: unsafe, kind: 'warn' as const }] : []), ...out(`${label(checked.obj)} ${verb}${dryText(a)}`)], code: 0 };
}

const taskSpec = (name: string, image: string, command: string[] | undefined, restartPolicy: string): Json => ({ containers: [{ ...(command?.length ? { command } : {}), image, name }], restartPolicy });

const numeric = (v: string): string | number => (/^\d+$/.test(v) ? Number(v) : v);

function deploymentDoc(name: string, image: string, replicas: number): Json {
  return { apiVersion: 'apps/v1', kind: 'Deployment', metadata: { name, labels: { app: name } }, spec: { replicas, selector: { matchLabels: { app: name } }, template: { metadata: { labels: { app: name } }, spec: { containers: [{ name: image.split('/').pop()!.split(/[:@]/)[0], image }] } } } };
}

function create(c: Ctx): Out {
  const { s, a, ns } = c;
  const files = a.flags.get('filename');
  if (files) {
    const lines: TermLine[] = [];
    let code = 0;
    for (const { doc, file } of files.flatMap((f) => readFiles(c, f))) {
      try {
        // `generateName` solo funciona con `create`: cada vez sale un nombre distinto.
        const named = !doc.metadata?.name && doc.metadata?.generateName ? { ...doc, metadata: { ...doc.metadata, name: `${doc.metadata.generateName}${suffix(s.rng, 5)}` } } : doc;
        const checked = checkManifest(named, file);
        guard(c, 'create', checked.kind, undefined, checked.obj.metadata.namespace ?? ns);
        lines.push(...out(`${label(createObject(s, checked, ns, file))} created`));
      } catch (e) {
        code = 1;
        if (!(e instanceof KubeError)) throw e;
        lines.push(...errLines(e.message));
      }
    }
    return { lines, code };
  }
  const [type, ...names] = a.pos;
  if (!type) return fail("error: must specify one of -f and -k\n\nerror: unknown command \"\"\nSee 'kubectl create -h' for help and examples");
  const need = (n: string | undefined): string => {
    if (!n) throw new UsageError(`error: exactly one NAME is required, got 0\nSee 'kubectl create ${type} -h' for help and examples`);
    return n;
  };
  const doc = securityDoc(c, type === 'secret' && names[0] === 'tls' ? 'secret-tls' : type, names);
  if (doc) return isOut(doc) ? doc : submit(c, doc);
  switch (type) {
    case 'namespace':
    case 'ns':
      return submit(c, { apiVersion: 'v1', kind: 'Namespace', metadata: { name: need(names[0]) } });
    case 'deployment':
    case 'deploy': {
      const name = need(names[0]);
      const image = one(a, 'image');
      if (!image) return fail('error: required flag(s) "image" not set');
      const doc = deploymentDoc(name, image, Number(one(a, 'replicas') ?? 1));
      const port = one(a, 'port');
      if (port) doc.spec.template.spec.containers[0].ports = [{ containerPort: Number(port) }];
      return submit(c, doc);
    }
    case 'poddisruptionbudget':
    case 'pdb':
      return submit(c, { apiVersion: 'policy/v1', kind: 'PodDisruptionBudget', metadata: { name: need(names[0]) }, spec: { ...(one(a, 'min-available') ? { minAvailable: numeric(one(a, 'min-available')!) } : {}), ...(one(a, 'max-unavailable') ? { maxUnavailable: numeric(one(a, 'max-unavailable')!) } : {}), selector: { matchLabels: pairs(a.flags.get('selector'), 'label') } } });
    case 'configmap':
    case 'cm':
      return submit(c, { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: need(names[0]) }, data: literals(c) });
    case 'secret': {
      if (names[0] !== 'generic') return names[0] === 'docker-registry' ? simFail(`create secret ${names[0]} llega en un módulo posterior.`) : fail("error: must specify one of: docker-registry, generic, tls\nSee 'kubectl create secret -h' for help and examples");
      return submit(c, { apiVersion: 'v1', kind: 'Secret', metadata: { name: need(names[1]) }, type: one(a, 'type') ?? 'Opaque', data: Object.fromEntries(Object.entries(literals(c)).map(([k, v]) => [k, encode64(v)])) });
    }
    case 'service':
    case 'svc': {
      const sub = { clusterip: 'ClusterIP', nodeport: 'NodePort', loadbalancer: 'LoadBalancer' }[names[0] ?? ''];
      if (!sub) return fail("error: must specify one of: clusterip, externalname, loadbalancer, nodeport\nSee 'kubectl create service -h' for help and examples");
      const name = need(names[1]);
      const ports = (a.flags.get('tcp') ?? []).map((p) => p.split(':').map(Number)).map(([port, target]) => ({ name: `${port}-${target ?? port}`, port, targetPort: target ?? port, ...(one(a, 'node-port') ? { nodePort: Number(one(a, 'node-port')) } : {}) }));
      if (!ports.length) return fail('error: at least one tcp port specifier must be provided');
      return submit(c, { apiVersion: 'v1', kind: 'Service', metadata: { name, labels: { app: name } }, spec: { type: sub, selector: { app: name }, ports } });
    }
    case 'job': {
      const name = need(names[0]);
      const from = one(a, 'from');
      const image = one(a, 'image');
      if (from) {
        if (image) return fail('error: either --image or --from must be specified');
        const [t, cronName] = from.split('/');
        if (!cronName || findKind(t!)?.kind !== 'CronJob') return fail('error: from must be an existing cronjob');
        const cron = find(s, 'CronJob', ns, cronName);
        if (!cron) throw notFound(kindOf('CronJob')!, cronName);
        const tpl = cron.spec.jobTemplate;
        const r = submit(c, { apiVersion: 'batch/v1', kind: 'Job', metadata: { name, annotations: { ...tpl.metadata?.annotations, 'cronjob.kubernetes.io/instantiate': 'manual' }, ...(tpl.metadata?.labels ? { labels: tpl.metadata.labels } : {}) }, spec: clone(tpl.spec) });
        const job = find(s, 'Job', ns, name);
        if (job && !a.flags.has('dry-run')) job.metadata.owner = cron.metadata.uid;
        return r;
      }
      if (!image) return fail('error: either --image or --from must be specified');
      return submit(c, { apiVersion: 'batch/v1', kind: 'Job', metadata: { name }, spec: { template: { spec: taskSpec(name, image, a.rest, one(a, 'restart') ?? 'Never') } } });
    }
    case 'cronjob':
    case 'cj': {
      const name = need(names[0]);
      const image = one(a, 'image');
      const schedule = one(a, 'schedule');
      const missing = [!image && '"image"', !schedule && '"schedule"'].filter(Boolean);
      if (missing.length) return fail(`error: required flag(s) ${missing.join(', ')} not set`);
      return submit(c, { apiVersion: 'batch/v1', kind: 'CronJob', metadata: { name }, spec: { jobTemplate: { metadata: { name }, spec: { template: { spec: taskSpec(name, image!, a.rest, one(a, 'restart') ?? 'OnFailure') } } }, schedule } });
    }
    default:
      if (isLaterKind(type) || ['quota', 'priorityclass', 'poddisruptionbudget'].includes(type)) return simFail(`create ${type} llega en un módulo posterior.`);
      return fail(`error: unknown command "${type}"\nSee 'kubectl create -h' for help and examples`);
  }
}

function del(c: Ctx): Out {
  const { s, a } = c;
  const lines: TermLine[] = [];
  let code = 0;
  let objs: Obj[];
  if (a.pos.length > 2 && !a.pos[0]!.includes('/') && !a.flags.has('filename')) {
    // Varios nombres: borra los que existan y avisa de los que no.
    objs = [];
    for (const t of targets(a.pos, 'delete')) {
      try {
        objs.push(...select(c, t));
      } catch (e) {
        if (!(e instanceof KubeError)) throw e;
        lines.push(...errLines(e.message));
        code = 1;
      }
    }
  } else if (on(a, 'ignore-not-found')) {
    try {
      objs = selectAll(c, 'delete');
    } catch (e) {
      if (e instanceof KubeError && /NotFound/.test(e.message)) return ok();
      throw e;
    }
  } else objs = selectAll(c, 'delete');
  if (!objs.length) return { lines: [...lines, ...out('No resources found')], code };
  if (on(a, 'force')) lines.push({ text: 'Warning: Immediate deletion does not wait for confirmation that the running resource has been terminated. The resource may continue to run on the cluster indefinitely.', kind: 'warn' });
  const waiting: string[] = [];
  for (const o of objs) {
    const k = kindOf(o.kind)!;
    if (['Node', 'Event', 'Endpoints', 'EndpointSlice'].includes(o.kind)) return simFail(`borrar ${k.plural} no está disponible en este lab.`);
    if (!s.objs.includes(o)) continue;
    if (!a.flags.has('dry-run')) deleteObject(s, o);
    if (o.metadata.deleting) waiting.push(`${k.singular}/${o.metadata.name}`);
    lines.push(...out(`${resourceName(k)} "${o.metadata.name}" ${on(a, 'force') ? 'force ' : ''}deleted${k.namespaced ? ` from ${o.metadata.namespace} namespace` : ''}${dryText(a)}`));
  }
  if (waiting.length) lines.push(sim(`${waiting.join(', ')} sigue en Terminating porque un Pod lo está usando. En la terminal real, kubectl se quedaría esperando aquí.`));
  return { lines, code };
}

// ------------------------------------------------------------------ Pods: run, logs, exec

/** Un Pod a partir de `web`, `pod/web`, `deploy/web` o `svc/web`. */
function podFor(c: Ctx, ref: string): Obj {
  const { s, ns } = c;
  const [type, name] = ref.includes('/') ? ref.split('/') : ['pod', ref];
  const k = kindFor(type!);
  guard(c, 'get', k, name);
  const o = findObject(s, k, ns, name!);
  if (!o) throw notFound(k, name!);
  if (k.kind === 'Pod') return o;
  const pods = k.kind === 'Deployment' ? replicaSetsOf(s, o).flatMap((r) => podsOf(s, r)) : k.kind === 'ReplicaSet' ? podsOf(s, o) : k.kind === 'Service' ? readyEndpoints(s, o).map((e) => e.pod) : ownPods(s, o);
  const pod = pods.find((p) => podReady(s, p)) ?? pods[0];
  if (!pod) throw new KubeError(`error: timed out waiting for the condition`);
  return pod;
}

function pickContainer(s: K8sState, pod: Obj, name: string | undefined): ContainerRt {
  const rt = s.rt[pod.metadata.uid]!;
  if (name) {
    const c = rt.containers.find((x) => x.name === name);
    if (!c) throw new KubeError(`error: container ${name} is not valid for pod ${pod.metadata.name}`);
    return c;
  }
  return rt.containers.find((x) => !x.init)!;
}

function logs(c: Ctx): Out {
  const { s, a } = c;
  const sel = one(a, 'selector');
  if (!sel && !a.pos.length) return fail("error: expected 'logs [-f] [-p] (POD | TYPE/NAME) [-c CONTAINER]'.\nPOD or TYPE/NAME is a required argument for the logs command\nSee 'kubectl logs -h' for help and examples");
  const tail = one(a, 'tail') ?? (sel ? '10' : undefined);
  const pre: TermLine[] = [];
  let pods: Obj[];
  if (sel) pods = select(c, { kind: kindOf('Pod')! });
  else {
    const ref = a.pos.length > 1 && findKind(a.pos[0]!) ? `${a.pos[0]}/${a.pos[1]}` : a.pos[0]!;
    pods = [podFor(c, ref)];
    const owner = ref.includes('/') ? find(s, kindFor(ref.split('/')[0]!).kind, c.ns, ref.split('/')[1]!) : undefined;
    if (owner && owner.kind !== 'Pod') {
      const n = owner.kind === 'Deployment' ? replicaSetsOf(s, owner).flatMap((r) => podsOf(s, r)).length : ownPods(s, owner).length;
      if (n > 1) pre.push({ text: `Found ${n} pods, using pod/${pods[0]!.metadata.name}`, kind: 'dim' });
    }
  }
  if (!pods.length) return ok(`No resources found in ${c.ns} namespace.`);
  const lines: TermLine[] = [...pre];
  let code = 0;
  const container = one(a, 'container') ?? (a.pos[1] && !findKind(a.pos[0]!) ? a.pos[1] : undefined);
  for (const pod of pods) {
    guard(c, 'get', kindOf('Pod')!, pod.metadata.name, pod.metadata.namespace, 'log');
    if (s.rt[pod.metadata.uid]!.fixed) {
      lines.push(sim('los logs de los componentes del sistema no están disponibles en este lab.'));
      continue;
    }
    const rts = on(a, 'all-containers') ? s.rt[pod.metadata.uid]!.containers : [pickContainer(s, pod, container)];
    const main = s.rt[pod.metadata.uid]!.containers.filter((x) => !x.init);
    if (!container && !on(a, 'all-containers') && main.length > 1) lines.push({ text: `Defaulted container "${main[0]!.name}" out of: ${main.map((m) => m.name).join(', ')}`, kind: 'dim' });
    for (const ct of rts) {
      const where = `container "${ct.name}" in pod "${pod.metadata.name}"`;
      if (on(a, 'previous')) {
        if (!ct.last || (ct.state === 'terminated' && ct.restarts === 0)) {
          if (ct.state === 'terminated') lines.push(...out(...ct.logs));
          else {
            lines.push(...errLines(`Error from server (BadRequest): previous terminated ${where} not found`));
            code = 1;
          }
        } else lines.push(...out(...cut(ct.last.logs, tail)));
        continue;
      }
      if (ct.state === 'waiting' && !ct.last) {
        const why = { ErrImagePull: 'trying and failing to pull image', ImagePullBackOff: 'trying and failing to pull image' }[ct.reason] ?? ct.reason;
        lines.push(...errLines(`Error from server (BadRequest): ${where} is waiting to start: ${why}`));
        code = 1;
      } else lines.push(...out(...cut(ct.state === 'waiting' ? ct.last!.logs : ct.logs, tail)));
    }
  }
  if (on(a, 'follow')) lines.push(sim('siguiendo los logs… en la terminal real saldrías con Ctrl+C.'));
  return { lines, code };
}
const cut = (l: string[], tail: string | undefined): string[] => (tail && Number(tail) >= 0 ? l.slice(-Number(tail) || l.length) : l);

function exec(c: Ctx): Out {
  const { s, a, ns } = c;
  const ref = a.pos[0];
  let cmd = a.rest;
  const lines: TermLine[] = [];
  if (!cmd && a.pos.length > 1) {
    lines.push({ text: 'error: exec [POD] [COMMAND] is not supported anymore. Use exec [POD] -- [COMMAND] instead', kind: 'err' });
    return { lines: [...lines, ...errLines("See 'kubectl exec -h' for help and examples")], code: 1 };
  }
  cmd ??= [];
  if (!ref) return fail('error: pod, type/name or --filename must be specified');
  if (!cmd.length) return fail('error: you must specify at least one command for the container');
  const pod = podFor(c, ref);
  guard(c, 'create', kindOf('Pod')!, pod.metadata.name, pod.metadata.namespace, 'exec');
  if (s.rt[pod.metadata.uid]!.fixed) return simFail('los Pods del sistema no admiten exec en este lab.');
  const ct = pickContainer(s, pod, one(a, 'container'));
  if (ct.state !== 'running') {
    const v = viewPod(s, pod);
    if (v.phase === 'Succeeded' || v.phase === 'Failed') return fail(`error: cannot exec into a container in a completed pod; current phase is ${v.phase}`);
    return fail(`error: Internal error occurred: unable to upgrade connection: container not found ("${ct.name}")`);
  }
  const ctx = contextFor(s, pod, ct);
  const shell = /^(\/bin\/|\/usr\/bin\/)?(sh|bash)$/.exec(cmd[0]!);
  const missing = shell ? shell[2] === 'bash' && ctx.img.shell !== 'bash' : false;
  if (missing) return fail(`error: Internal error occurred: Internal error occurred: error executing command in container: failed to exec in container: OCI runtime exec failed: exec failed: unable to start container process: exec: "${cmd[0]}": executable file not found in $PATH`);
  if (shell && cmd.length === 1) {
    if (!on(a, 'stdin')) return ok();
    s.session = { pod: pod.metadata.name, namespace: ns, container: ct.name, remove: false };
    return ok();
  }
  const r = execArgv(ctx, cmd);
  if (r.code === 127 && !shell) return fail(`error: Internal error occurred: Internal error occurred: error executing command in container: failed to exec in container: OCI runtime exec failed: exec failed: unable to start container process: exec: "${cmd[0]}": executable file not found in $PATH`);
  return { lines: [...r.lines, ...(r.code ? errLines(`command terminated with exit code ${r.code}`) : [])], code: r.code };
}

function runPod(c: Ctx): Out {
  const { s, a, ns } = c;
  const name = a.pos[0];
  const image = one(a, 'image');
  if (!name) return fail('error: NAME is required for run\nSee \'kubectl run -h\' for help and examples');
  if (!image) return fail('error: required flag(s) "image" not set');
  const args = a.rest ?? a.pos.slice(1);
  const interactive = on(a, 'stdin');
  const shell = interactive && args.length === 1 && /(^|\/)(sh|bash)$/.test(args[0]!);
  const env = Object.entries(pairs(a.flags.get('env'), 'env')).map(([n, value]) => ({ name: n, value }));
  const spec: Json = { containers: [{ name, image, ...(env.length ? { env } : {}), ...(one(a, 'port') ? { ports: [{ containerPort: Number(one(a, 'port')) }] } : {}), ...(args.length ? { [on(a, 'command') ? 'command' : 'args']: args } : {}) }], restartPolicy: one(a, 'restart') ?? 'Always' };
  const doc = { apiVersion: 'v1', kind: 'Pod', metadata: { name, labels: a.flags.has('labels') ? pairs(a.flags.get('labels'), 'label') : { run: name } }, spec };
  if (on(a, 'rm') && !interactive) return fail("error: --rm should only be used for attached containers");
  if (!interactive || a.flags.has('dry-run')) return submit(c, doc);

  // Con `-it` la terminal se engancha al contenedor: se ejecuta aquí y, con `--rm`, se borra al acabar.
  const held = clone(doc);
  delete held.spec.containers[0].args;
  held.spec.containers[0].command = ['sleep', 'infinity'];
  const pod = createObject(s, checkManifest(held, name), ns);
  if (!findImage(image)) {
    advance(s, 4);
    return fail(`error: timed out waiting for the condition\npod ${ns}/${name} is stuck: ImagePullBackOff`);
  }
  advanceUntil(s, () => podReady(s, pod), 30);
  const ct = pickContainer(s, pod, undefined);
  if (shell || !args.length) {
    s.session = { pod: name, namespace: ns, container: ct.name, remove: on(a, 'rm') };
    return { lines: [{ text: "If you don't see a command prompt, try pressing enter.", kind: 'dim' }], code: 0 };
  }
  const r = execArgv(contextFor(s, pod, ct), args);
  const lines = [...r.lines];
  if (on(a, 'rm')) {
    deleteObject(s, pod);
    lines.push(...out(`pod "${name}" deleted from ${ns} namespace`));
  } else {
    Object.assign(ct, { state: 'terminated', reason: r.code ? 'Error' : 'Completed', exitCode: r.code, logs: r.lines.map((l) => l.text), since: s.clock });
    pod.spec.restartPolicy = one(a, 'restart') ?? 'Always';
  }
  if (r.code) lines.push(...errLines(`pod ${ns}/${name} terminated (Error)`));
  return { lines, code: r.code };
}

// ------------------------------------------------------------------ cambios sobre lo que ya existe

const containersIn = (o: Obj, body: Json): Json[] => podSpecPath(o.kind)!.split('.').reduce((v: Json, k) => v[k], body).containers;

function setCmd(c: Ctx): Out {
  const { s, a } = c;
  const [what, ...pos] = a.pos;
  if (!what || !['image', 'env', 'resources'].includes(what)) {
    if (['selector', 'serviceaccount', 'subject'].includes(what ?? '')) return simFail(`set ${what} no está disponible en este lab.`);
    return fail(`error: unknown command "${what ?? ''}"\nSee 'kubectl set -h' for help and examples`);
  }
  const changes = pos.filter((p) => !p.includes('/') || p.indexOf('=') > 0 ? p.includes('=') : false).concat(what === 'env' ? pos.filter((p) => /^\w+-$/.test(p)) : []);
  const refs = pos.filter((p) => !changes.includes(p));
  const objs = selectAll({ ...c, a: { ...a, pos: refs } }, 'set');
  const lines: TermLine[] = [];
  for (const o of objs) {
    if (!podSpecPath(o.kind)) throw new KubeError(`error: set ${what} is not supported for ${kindOf(o.kind)!.plural}`);
    if (what === 'env' && on(a, 'list')) {
      for (const ct of containersIn(o, o)) lines.push(...out(`# ${label(o)}, container ${ct.name}`, ...((ct.env ?? []) as Json[]).map((e) => `${e.name}=${e.value ?? ''}`)));
      continue;
    }
    if (what !== 'resources' && !changes.length && !a.flags.has('from')) return fail(what === 'image' ? 'error: at least one image update is required' : 'error: at least one environment variable must be provided');
    const only = one(a, 'container') ?? one(a, 'containers');
    const changed = mutate(s, o, ({ body }) => {
      const cs = containersIn(o, body);
      if (what === 'image')
        for (const ch of changes) {
          const eq = ch.indexOf('=');
          const [name, image] = [ch.slice(0, eq), ch.slice(eq + 1)];
          const hit = cs.filter((x) => name === '*' || x.name === name);
          if (!hit.length) throw new KubeError(`error: unable to find container named "${name}"`);
          for (const x of hit) x.image = image;
        }
      else if (what === 'env')
        for (const x of cs.filter((y) => !only || y.name === only)) {
          const env = (x.env ?? []) as Json[];
          for (const ch of changes) {
            if (ch.endsWith('-') && !ch.includes('=')) {
              x.env = env.filter((e) => e.name !== ch.slice(0, -1));
              continue;
            }
            const eq = ch.indexOf('=');
            const prev = env.find((e) => e.name === ch.slice(0, eq));
            if (prev) {
              prev.value = ch.slice(eq + 1);
              delete prev.valueFrom;
            } else env.push({ name: ch.slice(0, eq), value: ch.slice(eq + 1) });
            x.env = env;
          }
          const from = /^(configmap|cm|secret)\/(.+)$/.exec(one(a, 'from') ?? '');
          if (from) {
            const kind = from[1] === 'secret' ? 'Secret' : 'ConfigMap';
            const src = find(s, kind, c.ns, from[2]!);
            if (!src) throw notFound(kindOf(kind)!, from[2]!);
            for (const k of Object.keys(src.data ?? {})) env.push({ name: k, valueFrom: { [kind === 'Secret' ? 'secretKeyRef' : 'configMapKeyRef']: { key: k, name: from[2] } } });
            x.env = env;
          }
        }
      else {
        const req = pairs(a.flags.get('requests'), 'argument');
        const lim = pairs(a.flags.get('limits'), 'argument');
        if (!Object.keys({ ...req, ...lim }).length) throw new KubeError('error: you must specify an update to requests or limits (in the form of --requests/--limits)');
        for (const x of cs.filter((y) => !only || y.name === only)) x.resources = { ...x.resources, ...(Object.keys(req).length ? { requests: { ...x.resources?.requests, ...req } } : {}), ...(Object.keys(lim).length ? { limits: { ...x.resources?.limits, ...lim } } : {}) };
      }
    });
    if (changed) lines.push(...out(`${label(o)} ${what === 'image' ? 'image updated' : what === 'env' ? 'env updated' : 'resource requirements updated'}`));
  }
  return { lines, code: 0 };
}

function scale(c: Ctx): Out {
  const n = one(c.a, 'replicas');
  if (n === undefined || !/^\d+$/.test(n)) return fail('error: The --replicas=COUNT flag is required, and COUNT must be greater than or equal to 0');
  const lines: TermLine[] = [];
  for (const o of selectAll(c, 'scale')) {
    if (o.kind === 'ReplicaSet') return simFail('escala el Deployment: el ReplicaSet lo gestiona él y desharía el cambio.');
    if (!['Deployment', 'StatefulSet'].includes(o.kind)) return fail('Error from server (NotFound): the server could not find the requested resource');
    o.spec.replicas = Number(n);
    lines.push(...out(`${label(o)} scaled`));
  }
  return { lines, code: 0 };
}

/** Al subir el nivel de Pod Security, avisa de los Pods que ya no cumplirían. Siguen corriendo. */
function securityImpact(s: K8sState, ns: Obj, next: Record<string, string>): TermLine[] {
  const key = 'pod-security.kubernetes.io/enforce';
  const level = next[key];
  if (!level || level === ns.metadata.labels?.[key]) return [];
  const bad = list(s, 'Pod', ns.metadata.name).map((p) => ({ p, v: podSecurityViolations(p.spec, level) })).filter((x) => x.v.length);
  if (!bad.length) return [];
  // Agrupa los Pods con el mismo problema, como hace el API server.
  const groups = new Map<string, string[]>();
  for (const { p, v } of bad) {
    const text = v.map((x) => x.replace(/ \(.*\)$/, '')).join(', ');
    groups.set(text, [...(groups.get(text) ?? []), p.metadata.name]);
  }
  return [`Warning: existing pods in namespace "${ns.metadata.name}" violate the new PodSecurity enforce level "${level}:latest"`, ...[...groups].map(([v, pods]) => `Warning: ${pods[0]}${pods.length > 1 ? ` (and ${pods.length - 1} other pod${pods.length > 2 ? 's' : ''})` : ''}: ${v}`)].map((text) => ({ text, kind: 'warn' as const }));
}

function metaCmd(c: Ctx, what: 'labels' | 'annotations'): Out {
  const { s, a } = c;
  const changes = a.pos.filter((p) => /^[^=]+=.*$/.test(p) || /^[\w./-]+-$/.test(p));
  const refs = a.pos.filter((p) => !changes.includes(p));
  const noun = what === 'labels' ? 'label' : 'annotation';
  if (!changes.length) return fail(`error: at least one ${noun} update is required`);
  const lines: TermLine[] = [];
  for (const o of selectAll({ ...c, a: { ...a, pos: refs } }, noun)) {
    if (o.kind === 'Node') {
      const n = s.nodes.find((x) => x.name === o.metadata.name)!;
      for (const ch of changes) {
        if (what === 'annotations') continue;
        if (ch.endsWith('-') && !ch.includes('=')) {
          delete n.labels[ch.slice(0, -1)];
          continue;
        }
        const key = ch.slice(0, ch.indexOf('='));
        const value = ch.slice(ch.indexOf('=') + 1);
        if (n.labels[key] !== undefined && n.labels[key] !== value && !on(a, 'overwrite')) return fail(`error: '${key}' already has a value (${n.labels[key]}), and --overwrite is false`);
        n.labels[key] = value;
      }
      lines.push(...out(`${label(o)} ${what === 'annotations' ? 'annotated' : changes.every((x) => x.endsWith('-') && !x.includes('=')) ? 'unlabeled' : 'labeled'}`));
      continue;
    }
    const cur = { ...o.metadata[what] };
    for (const ch of changes) {
      if (ch.endsWith('-') && !ch.includes('=')) {
        if (!(ch.slice(0, -1) in cur)) lines.push(...out(`${noun} "${ch.slice(0, -1)}" not found.`));
        delete cur[ch.slice(0, -1)];
        continue;
      }
      const k = ch.slice(0, ch.indexOf('='));
      const v = ch.slice(ch.indexOf('=') + 1);
      if (cur[k] !== undefined && cur[k] !== v && !on(a, 'overwrite')) return fail(what === 'labels' ? `error: '${k}' already has a value (${cur[k]}), and --overwrite is false` : `error: --overwrite is false but found the following declared annotation(s): '${k}' already has a value (${cur[k]})`);
      cur[k] = v;
    }
    if (o.kind === 'Namespace' && what === 'labels') lines.push(...securityImpact(s, o, cur));
    const same = JSON.stringify(cur) === JSON.stringify(o.metadata[what] ?? {});
    o.metadata[what] = cur;
    lines.push(...out(`${label(o)} ${same ? `not ${noun}${noun === 'label' ? 'ed' : 'd'}`.replace('annotationd', 'annotated') : what === 'labels' ? (changes.every((x) => x.endsWith('-') && !x.includes('=')) ? 'unlabeled' : 'labeled') : 'annotated'}`));
  }
  return { lines, code: 0 };
}

function expose(c: Ctx): Out {
  const { a } = c;
  const [o] = selectAll(c, 'expose');
  if (!o) return ok('No resources found');
  const selector = o.kind === 'Deployment' || o.kind === 'ReplicaSet' ? o.spec.selector.matchLabels : o.kind === 'Pod' ? o.metadata.labels : o.kind === 'Service' ? o.spec.selector : undefined;
  if (!selector) return fail(`error: cannot expose a ${kindOf(o.kind)!.plural}`);
  const tpl = o.kind === 'Deployment' ? o.spec.template.spec : o.spec;
  const port = one(a, 'port') ?? ((tpl.containers ?? []) as Json[]).flatMap((x) => x.ports ?? [])[0]?.containerPort;
  if (!port) return fail("error: couldn't find port via --port flag or introspection\nSee 'kubectl expose -h' for help and examples");
  const num = (v: string | undefined): Json => (v === undefined ? undefined : /^\d+$/.test(v) ? Number(v) : v);
  const { 'pod-template-hash': _h, ...sel } = selector as Record<string, string>;
  return submit(c, { apiVersion: 'v1', kind: 'Service', metadata: { name: one(a, 'name') ?? o.metadata.name, ...(o.metadata.labels ? { labels: o.metadata.labels } : {}) }, spec: { ...(one(a, 'type') ? { type: one(a, 'type') } : {}), selector: sel, ports: [{ port: Number(port), protocol: 'TCP', targetPort: num(one(a, 'target-port')) ?? Number(port) }] } }, 'exposed');
}

function patch(c: Ctx): Out {
  const raw = one(c.a, 'patch');
  if (!raw) return fail('error: must specify --patch or --patch-file containing the contents of the patch');
  if (one(c.a, 'type') === 'json') return simFail('patch --type=json no está disponible en este lab; usa el patch normal.');
  let p: Json;
  try {
    p = JSON.parse(raw);
  } catch {
    try {
      p = parseManifest(raw, 'patch')[0];
    } catch {
      p = undefined;
    }
    if (!p || typeof p !== 'object') return fail(`Error from server (BadRequest): error decoding patch: invalid character in "${raw}"`);
  }
  const lines: TermLine[] = [];
  for (const o of selectAll(c, 'patch')) {
    const { metadata, ...rest } = p;
    const changed = mutate(c.s, o, (d) => {
      d.body = strategicMerge(d.body, rest);
      if (metadata?.labels) d.labels = strategicMerge(d.labels, metadata.labels);
      if (metadata?.annotations) d.annotations = strategicMerge(d.annotations, metadata.annotations);
    });
    lines.push(...out(`${label(o)} patched${changed ? '' : ' (no change)'}`));
  }
  return { lines, code: 0 };
}

// ------------------------------------------------------------------ rollout

const seconds = (t: string | undefined): number | undefined => {
  const m = /^(\d+)(s|m|h)?$/.exec(t ?? '');
  return m ? Number(m[1]) * { s: 1, m: 60, h: 3600 }[(m[2] ?? 's') as 's' | 'm' | 'h'] : undefined;
};

function waitingText(name: string, r: ReturnType<typeof rolloutStatus>): string {
  if (r.updated < r.desired) return `Waiting for deployment "${name}" rollout to finish: ${r.updated} out of ${r.desired} new replicas have been updated...`;
  if (r.total > r.updated) return `Waiting for deployment "${name}" rollout to finish: ${r.total - r.updated} old replicas are pending termination...`;
  return `Waiting for deployment "${name}" rollout to finish: ${r.updatedAvailable} of ${r.desired} updated replicas are available...`;
}

/** `rollout` de StatefulSet y DaemonSet: `status` y `restart`. */
function memberRollout({ s, a }: Ctx, o: Obj, sub: string): Out {
  const name = o.metadata.name;
  if (sub === 'restart') {
    restartPods(s, o);
    return ok(`${label(o)} restarted`);
  }
  if (sub !== 'status') return simFail(`rollout ${sub} solo está disponible para Deployments en este lab.`);
  const waiting = (): string | undefined => {
    const m = memberStatus(s, o);
    if (o.kind === 'DaemonSet') {
      if (m.updated < m.desired) return `Waiting for daemon set "${name}" rollout to finish: ${m.updated} out of ${m.desired} new pods have been updated...`;
      return m.ready < m.desired ? `Waiting for daemon set "${name}" rollout to finish: ${m.ready} of ${m.desired} updated pods are available...` : undefined;
    }
    if (m.ready < m.desired) return `Waiting for ${m.desired - m.ready} pods to be ready...`;
    return m.updated < m.desired ? `waiting for statefulset rolling update to complete ${m.updated} pods at revision ${revisionName(o)}...` : undefined;
  };
  const lines: TermLine[] = [];
  let prev: string | undefined;
  const limit = seconds(one(a, 'timeout'));
  const done = advanceUntil(s, () => {
    const text = waiting();
    if (text && text !== prev) lines.push(...out(text));
    prev = text;
    return !text;
  }, limit ?? 180);
  emit(s, `rollout:${name}:${done ? 'complete' : 'timeout'}`);
  if (done) return { lines: [...lines, ...out(o.kind === 'DaemonSet' ? `daemon set "${name}" successfully rolled out` : `partitioned roll out complete: ${memberStatus(s, o).updated} new pods have been updated...`)], code: 0 };
  return { lines: [...lines, ...(limit === undefined ? [sim('han pasado 3 minutos y no avanza. En la terminal real saldrías con Ctrl+C: mira qué le pasa al Pod que falta.')] : errLines('error: timed out waiting for the condition'))], code: 1 };
}

function restartPods(s: K8sState, o: Obj): void {
  const meta = (o.spec.template.metadata ??= {});
  meta.annotations = { ...meta.annotations, 'kubectl.kubernetes.io/restartedAt': `2026-12-14T09:00:${s.clock}` };
  o.metadata.generation++;
  emit(s, `restart:${o.metadata.name}`);
}

function rollout(c: Ctx): Out {
  const { s, a } = c;
  const [sub, ...pos] = a.pos;
  if (!sub || !['status', 'history', 'undo', 'restart', 'pause', 'resume'].includes(sub)) return fail(`error: unknown command "${sub ?? ''}"\nSee 'kubectl rollout -h' for help and examples`);
  const objs = selectAll({ ...c, a: { ...a, pos } }, 'rollout');
  const lines: TermLine[] = [];
  for (const d of objs) {
    if (d.kind === 'StatefulSet' || d.kind === 'DaemonSet') {
      const r = memberRollout(c, d, sub);
      lines.push(...r.lines);
      if (r.code) return { lines, code: r.code };
      continue;
    }
    if (d.kind !== 'Deployment') return fail(`error: no ${sub === 'status' ? 'status viewer' : sub === 'history' ? 'history viewer' : 'rollbacker'} has been implemented for ${d.apiVersion}, Kind=${d.kind}`);
    const name = d.metadata.name;
    const sets = replicaSetsOf(s, d);
    if (sub === 'status') {
      const limit = seconds(one(a, 'timeout'));
      const seen = new Set<string>();
      const done = advanceUntil(s, () => {
        const r = rolloutStatus(s, d);
        if (!r.complete && !seen.has(waitingText(name, r))) {
          seen.add(waitingText(name, r));
          lines.push(...out(waitingText(name, r)));
        }
        return r.complete;
      }, limit ?? 180);
      if (!done) {
        emit(s, `rollout:${name}:timeout`);
        if (limit !== undefined) return { lines: [...lines, ...errLines('error: timed out waiting for the condition')], code: 1 };
        return { lines: [...lines, sim('han pasado 3 minutos y no avanza. En la terminal real saldrías con Ctrl+C: mira qué les pasa a los Pods nuevos.')], code: 1 };
      }
      emit(s, `rollout:${name}:complete`);
      lines.push(...out(`deployment "${name}" successfully rolled out`));
    } else if (sub === 'history') {
      const rev = one(a, 'revision');
      if (rev) {
        const rs = sets.find((r) => String(revisionOf(r)) === rev);
        if (!rs) return fail(`error: unable to find the specified revision`);
        const ct = rs.spec.template.spec.containers as Json[];
        lines.push(...out(`deployment.apps/${name} with revision #${rev}`, 'Pod Template:', '  Containers:', ...ct.flatMap((x) => [`   ${x.name}:`, `    Image:      ${x.image}`])));
      } else lines.push(...out(`deployment.apps/${name}`, ...formatTable(['REVISION', 'CHANGE-CAUSE'], sets.map((r) => [String(revisionOf(r)), d.metadata.annotations?.['kubernetes.io/change-cause'] && r === currentRs(s, d) ? d.metadata.annotations['kubernetes.io/change-cause'] : '<none>']), 2)));
    } else if (sub === 'undo') {
      const want = one(a, 'to-revision');
      const cur = currentRs(s, d);
      const target = want && want !== '0' ? sets.find((r) => String(revisionOf(r)) === want) : sets.filter((r) => r !== cur).at(-1);
      if (!target) return fail(want ? `error: unable to find specified revision ${want} in history` : `error: no rollout history found for deployment "${name}"`);
      if (target === cur) {
        lines.push(...out(`deployment.apps/${name} skipped rollback (current template already matches revision ${want})`));
        continue;
      }
      d.spec.template = templateOf(target);
      d.metadata.generation++;
      emit(s, `undo:${name}`);
      lines.push(...out(`deployment.apps/${name} rolled back`));
    } else if (sub === 'restart') {
      restartPods(s, d);
      lines.push(...out(`deployment.apps/${name} restarted`));
    } else {
      d.spec.paused = sub === 'pause' ? true : undefined;
      lines.push(...out(`deployment.apps/${name} ${sub === 'pause' ? 'paused' : 'resumed'}`));
    }
  }
  return { lines, code: 0 };
}

function waitCmd(c: Ctx): Out {
  const { s, a } = c;
  const cond = one(a, 'for');
  if (!cond) return fail('error: --for is required');
  const objs = selectAll(c, 'wait');
  if (!objs.length) return fail('error: no matching resources found');
  const m = /^condition=(\w+)(?:=(\w+))?$/i.exec(cond);
  const jp = /^jsonpath=(.+?)=(.*)$/.exec(cond);
  const met = (o: Obj): boolean => {
    if (cond === 'delete') return !s.objs.includes(o);
    const r = render(s, o);
    if (jp) return jsonpath(r, jp[1]!.replace(/^['"]|['"]$/g, '')) === jp[2];
    return ((r.status?.conditions ?? []) as Json[]).some((x) => x.type.toLowerCase() === m?.[1]?.toLowerCase() && x.status === (m?.[2] ?? 'True'));
  };
  if (!m && !jp && cond !== 'delete') return fail(`error: unrecognized condition: "${cond}"`);
  const done = advanceUntil(s, () => objs.every(met), seconds(one(a, 'timeout')) ?? 30);
  return { lines: [...out(...objs.filter(met).map((o) => `${label(o)} condition met`)), ...(done ? [] : errLines(...objs.filter((o) => !met(o)).map((o) => `error: timed out waiting for the condition on ${kindOf(o.kind)!.plural}/${o.metadata.name}`)))], code: done ? 0 : 1 };
}

// ------------------------------------------------------------------ explain, top, config…

function explain(c: Ctx): Out {
  const path = c.a.pos[0];
  if (!path) return fail('error: You must specify the type of resource to explain. Use "kubectl api-resources" for a complete list of supported resources.');
  const [res, ...parts] = path.split('.');
  const k = kindFor(res!);
  if (!kindAvailable(c.s, k)) return fail(`error: the server doesn't have a resource type "${res}"`);
  let type = k.kind;
  let field: { name: string; def: { type: string; list: boolean; required: boolean; doc: string } } | undefined;
  for (const p of parts) {
    const def = p === 'metadata' && type === k.kind ? { type: 'ObjectMeta', list: false, required: false, doc: typeDoc('ObjectMeta') } : fieldsOf(type)?.[p];
    if (!def) return fail(`error: field "${p}" does not exist`);
    field = { name: p, def };
    type = def.type;
  }
  const show = (d: { type: string; list: boolean }) => `<${d.list ? '[]' : ''}${{ map: 'map[string]string', qty: 'map[string]Quantity', intstr: 'IntOrString', any: 'Object' }[d.type] ?? d.type}>`;
  const lines = [`KIND:       ${k.kind}`, `VERSION:    ${apiVersionOf(k)}`, '', ...(field ? [`FIELD: ${field.name} ${show(field.def)}${field.def.required ? ' -required-' : ''}`, ''] : []), 'DESCRIPTION:', `    ${field?.def.doc ?? typeDoc(type)}`, ''];
  const fields = fieldsOf(type);
  if (fields) {
    lines.push('FIELDS:');
    const all = field ? fields : { apiVersion: { type: 'string', list: false, required: false, doc: 'Versión de la API de este tipo.' }, kind: { type: 'string', list: false, required: false, doc: 'Tipo del objeto.' }, metadata: { type: 'ObjectMeta', list: false, required: false, doc: typeDoc('ObjectMeta') }, ...fields };
    for (const [n, d] of Object.entries(all)) lines.push(`  ${n}\t${show(d)}${d.required ? ' -required-' : ''}`, `    ${d.doc}`, '');
  }
  return ok(...lines);
}

function top(c: Ctx): Out {
  const { s, a, ns } = c;
  const what = findKind(a.pos[0] ?? '')?.kind;
  const use = (p: Obj) => (p.spec.containers as Json[]).reduce((n, x, i) => {
    const img = findImage(x.image);
    const running = s.rt[p.metadata.uid]!.containers.filter((r) => !r.init)[i]?.state === 'running';
    // Con carga simulada, el uso es un porcentaje de lo que reserva.
    const owner = deploymentOf(s, p);
    const load = owner && s.load[`${owner.metadata.namespace}/${owner.metadata.name}`] !== undefined ? ((cpuUsage(s, owner) ?? 0) / 100) * (quantity(x.resources?.requests?.cpu) ?? 0) * 1000 : undefined;
    return running && img ? { cpu: n.cpu + Math.round(load ?? img.cpuM), mem: n.mem + img.memoryMB } : n;
  }, { cpu: 0, mem: 0 });
  if (what === 'Pod') {
    const pods = select({ ...c, a: { ...a, pos: [] } }, { kind: kindOf('Pod')!, ...(a.pos[1] ? { name: a.pos[1] } : {}) }).filter((p) => !s.rt[p.metadata.uid]!.fixed && viewPod(s, p).status === 'Running');
    if (!pods.length) return ok(`No resources found in ${ns} namespace.`);
    const nsCol = on(a, 'all-namespaces');
    return ok(...formatTable([...(nsCol ? ['NAMESPACE'] : []), 'NAME', 'CPU(cores)', 'MEMORY(bytes)'], pods.map((p) => [...(nsCol ? [p.metadata.namespace!] : []), p.metadata.name, `${use(p).cpu}m`, `${use(p).mem}Mi`])));
  }
  if (what === 'Node') return ok(...formatTable(['NAME', 'CPU(cores)', 'CPU(%)', 'MEMORY(bytes)', 'MEMORY(%)'], s.nodes.map((n) => {
    const u = list(s, 'Pod').filter((p) => p.spec.nodeName === n.name && !s.rt[p.metadata.uid]!.fixed).map(use).reduce((x, y) => ({ cpu: x.cpu + y.cpu, mem: x.mem + y.mem }), { cpu: n.roles.length ? 142 : 38, mem: n.roles.length ? 1180 : 412 });
    return [n.name, `${u.cpu}m`, `${Math.round(u.cpu / (Number(n.cpu) * 10))}%`, `${u.mem}Mi`, `${Math.round((u.mem / (parseInt(n.memory) * 1024)) * 100)}%`];
  })));
  return fail("error: unknown command\nSee 'kubectl top -h' for help and examples. Available: node, pod");
}

function config(c: Ctx): Out {
  const { s, a } = c;
  const [sub, name] = a.pos;
  const cur = s.contexts.find((x) => x.name === s.currentContext)!;
  switch (sub) {
    case 'get-contexts':
      return ok(...formatTable(['CURRENT', 'NAME', 'CLUSTER', 'AUTHINFO', 'NAMESPACE'], s.contexts.map((x) => [x.name === s.currentContext ? '*' : '', x.name, x.cluster, x.user, x.namespace ?? ''])));
    case 'current-context':
      return ok(s.currentContext);
    case 'use-context': {
      if (!name) return fail('error: accepts 1 arg(s), received 0');
      if (!s.contexts.some((x) => x.name === name)) return fail(`error: no context exists with the name: "${name}"`);
      s.currentContext = name;
      s.namespace = s.contexts.find((x) => x.name === name)!.namespace ?? 'default';
      return ok(`Switched to context "${name}".`);
    }
    case 'set-context': {
      const target = on(a, 'current') ? cur : s.contexts.find((x) => x.name === name);
      if (!target) return name ? simFail('crear contextos nuevos no está disponible en este lab.') : fail('error: you must specify a non-empty context name or --current');
      const ns = one(a, 'namespace');
      if (ns !== undefined) target.namespace = ns;
      if (target === cur) s.namespace = cur.namespace ?? 'default';
      return ok(`Context "${target.name}" modified.`);
    }
    case 'view':
      return ok(toYaml({ apiVersion: 'v1', clusters: [{ cluster: { 'certificate-authority-data': 'DATA+OMITTED', server: s.cluster.server }, name: cur.cluster }], contexts: s.contexts.map((x) => ({ context: { cluster: x.cluster, ...(x.namespace ? { namespace: x.namespace } : {}), user: x.user }, name: x.name })), 'current-context': s.currentContext, kind: 'Config', users: [{ name: cur.user, user: { 'client-certificate-data': 'DATA+OMITTED' } }] }));
    default:
      return sub ? simFail(`config ${sub} no está disponible en este lab.`) : fail("error: must specify a subcommand. See 'kubectl config -h' for help and examples");
  }
}

function portForward(c: Ctx): Out {
  const { s, a, ns } = c;
  const [ref, ...ports] = a.pos;
  if (!ref || !ports.length) return fail('error: TYPE/NAME and list of ports are required for port-forward');
  const [type, name] = ref.includes('/') ? ref.split('/') : ['pod', ref];
  const k = kindFor(type!);
  const o = find(s, k.kind, ns, name!);
  if (!o) throw notFound(k, name!);
  const target = k.kind === 'Deployment' ? podFor(c, ref) : o;
  const lines: TermLine[] = [];
  for (const p of ports) {
    const m = /^(\d+)(?::(\d+))?$/.exec(p);
    if (!m) return fail(`error: invalid port argument ${p}`);
    const local = Number(m[1]);
    const port = Number(m[2] ?? m[1]);
    if (target.kind === 'Service' && !(target.spec.ports as Json[]).some((x) => x.port === port)) return fail(`error: Service ${name} does not have a service port ${port}`);
    if (target.kind === 'Service' && !readyEndpoints(s, target).length) return fail('error: timed out waiting for the condition');
    s.forwards = [...s.forwards.filter((f) => f.local !== local), { local, target: { kind: target.kind, name: target.metadata.name, namespace: ns }, port }];
    lines.push(...out(`Forwarding from 127.0.0.1:${local} -> ${port}`));
  }
  lines.push(sim(`el túnel queda abierto: prueba curl localhost:${ports[0]!.split(':')[0]}. En la terminal real ocuparía esta ventana.`));
  return { lines, code: 0 };
}

function diff(c: Ctx): Out {
  const lines: TermLine[] = [];
  let code = 0;
  for (const { doc, file } of manifestsIn(c)) {
    const { kind, obj } = checkManifest(doc, file);
    const live = find(c.s, kind.kind, obj.metadata.namespace ?? c.ns, obj.metadata.name);
    const flat = (v: Json, p = ''): [string, string][] => (v && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => flat(x, p ? `${p}.${k}` : k)) : [[p, String(v)]]);
    const before = new Map(live ? flat({ spec: live.spec, data: live.data }) : []);
    const changes = flat({ spec: obj.spec, data: obj.data }).filter(([k, v]) => k && v !== 'undefined' && before.get(k) !== v);
    if (!changes.length) continue;
    code = 1;
    lines.push(...out(`--- LIVE/${kind.singular}/${obj.metadata.name}`, `+++ MERGED/${kind.singular}/${obj.metadata.name}`));
    for (const [k, v] of changes) lines.push(...(before.has(k) ? [{ text: `-${k}: ${before.get(k)}`, kind: 'err' as const }] : []), { text: `+${k}: ${v}`, kind: 'ok' });
  }
  return { lines, code };
}

// ------------------------------------------------------------------ despacho

const COMMANDS: Record<string, (c: Ctx) => Out> = {
  get, describe: describeCmd, apply, create, delete: del, run: runPod, logs, exec, expose, scale, patch, rollout, explain, auth, top, drain, taint, cordon: cordon(true), uncordon: cordon(false), config, diff, set: setCmd, wait: waitCmd,
  autoscale(c) {
    const { doc, warning } = autoscaleDoc(c);
    const r = submit(c, doc, 'autoscaled');
    return warning ? { ...r, lines: [{ text: warning, kind: 'warn' }, ...r.lines] } : r;
  },
  label: (c) => metaCmd(c, 'labels'),
  annotate: (c) => metaCmd(c, 'annotations'),
  'port-forward': portForward,
  kustomize: (c) => ok(...kustomize(c.s.files, c.a.pos[0] ?? '.').map(toYaml).join('\n---\n').split('\n')),
  events: (c) => get({ ...c, a: { ...c.a, pos: ['events'] } }),
  version: ({ s }) => ok(`Client Version: ${s.cluster.version}`, 'Kustomize Version: v5.7.1', `Server Version: ${s.cluster.version}`),
  'cluster-info': ({ s }) => ok(`Kubernetes control plane is running at ${s.cluster.server}`, `CoreDNS is running at ${s.cluster.server}/api/v1/namespaces/kube-system/services/kube-dns:dns/proxy`),
  'api-resources': ({ s }) => ok(...formatTable(['NAME', 'SHORTNAMES', 'APIVERSION', 'NAMESPACED', 'KIND'], kinds.filter((k) => kindAvailable(s, k)).map((k) => [k.plural, k.short.join(','), apiVersionOf(k), String(k.namespaced), k.kind]))),
  edit: () => simFail('kubectl edit no está disponible: cambia el fichero en el editor y usa kubectl apply -f.'),
};

export const kubectlCommands = [...Object.keys(COMMANDS)].sort();

const HELP = ['kubectl controls the Kubernetes cluster manager.', '', 'Comandos disponibles en esta consola:', `  ${kubectlCommands.join(', ')}`, '', 'Uso: kubectl [comando] [tipo] [nombre] [opciones]', 'Documentación de un campo: kubectl explain pod.spec'];

export function kubectl(s: K8sState, argv: string[], stdin?: string[]): Out {
  // Las opciones globales pueden ir antes del comando: `kubectl -n tienda get pods`.
  let i = 0;
  while (i < argv.length && argv[i]!.startsWith('-')) i += VALUE[argv[i]!] ? 2 : 1;
  const cmd = argv[i];
  const before = argv.slice(0, i);
  if (!cmd || cmd === 'help' || before.includes('--help') || before.includes('-h')) return ok(...HELP);
  const fn = COMMANDS[cmd];
  if (!fn) {
    if (['cp', 'attach', 'proxy', 'debug', 'plugin', 'replace', 'certificate', 'completion'].includes(cmd)) return simFail(`kubectl ${cmd} no está disponible en este lab.`);
    return fail(`error: unknown command "${cmd}" for "kubectl"\n\nDid you mean this?\n\t${kubectlCommands.find((k) => k[0] === cmd[0]) ?? 'get'}`);
  }
  const own = argv.slice(i + 1);
  const dash = own.indexOf('--');
  if ((dash < 0 ? own : own.slice(0, dash)).some((x) => x === '--help' || x === '-h')) return ok(`Uso: kubectl ${cmd} …`, `Los comandos de esta consola siguen la sintaxis real. Prueba help para ver ejemplos.`);
  try {
    const a = parseArgs([...before, ...own], cmd);
    const ctxName = one(a, 'context');
    if (ctxName && !s.contexts.some((x) => x.name === ctxName)) return fail(`error: context "${ctxName}" does not exist`);
    return fn({ s, a, ns: one(a, 'namespace') ?? s.namespace, ...(stdin ? { stdin } : {}) });
  } catch (e) {
    if (e instanceof SimError) return simFail(e.message);
    if (e instanceof KubeError || e instanceof UsageError) return fail(e.message);
    throw e;
  }
}

/** Línea escrita en la sesión abierta con `-it`. */
export function sessionLine(s: K8sState, line: string): Out | undefined {
  const ses = s.session!;
  const pod = find(s, 'Pod', ses.namespace, ses.pod);
  const ct = pod && s.rt[pod.metadata.uid]!.containers.find((x) => x.name === ses.container);
  if (!pod || !ct || ct.state !== 'running') {
    s.session = null;
    return fail('command terminated with exit code 137', 137);
  }
  return execLine(contextFor(s, pod, ct), line);
}
export function endSession(s: K8sState): Out {
  const ses = s.session!;
  s.session = null;
  const pod = find(s, 'Pod', ses.namespace, ses.pod);
  if (!ses.remove || !pod) return ok();
  deleteObject(s, pod);
  return ok(`pod "${ses.pod}" deleted from ${ses.namespace} namespace`);
}
