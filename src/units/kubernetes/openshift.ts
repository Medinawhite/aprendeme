/** Lo que OpenShift añade (kubernetes-spec §4.5): Projects, ImageStreams, builds y despliegue al cambiar un tag. */
import { findImage, openshift, registerImage, type ImageDef } from './data';
import { createPod, podView } from './kubelet';
import { can, isAdmin, newNamespace } from './security';
import { age, byUid, clone, find, list, record, timestamp, type Json, type K8sState, type Obj } from './state';
import { eventLines, headLines, pad, since, type KindView } from './viewkit';

export const REGISTRY = 'image-registry.openshift-image-registry.svc:5000';
export const TRIGGERS = 'image.openshift.io/triggers';

// ------------------------------------------------------------------ Projects

/** Projects que ve un usuario: los suyos, o todos si administra el clúster. */
export const projectsOf = (s: K8sState, user: string): string[] => list(s, 'Namespace').map((n) => n.metadata.name).filter((n) => isAdmin(user) || can(s, user, { verb: 'get', resource: 'namespaces', group: '', namespace: n, name: n })).sort();

export function createProject(s: K8sState, name: string, user: string): Obj {
  const ns = newNamespace(s, name, { 'pod-security.kubernetes.io/audit': 'restricted' }, { 'openshift.io/requester': user });
  grantAdmin(s, name, user);
  return ns;
}
export function grantAdmin(s: K8sState, ns: string, user: string, role = 'admin'): void {
  s.objs.push({ apiVersion: 'rbac.authorization.k8s.io/v1', kind: 'RoleBinding', metadata: { name: role, namespace: ns, uid: `rb-${ns}-${user}-${role}`, created: s.clock, generation: 1 }, roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'ClusterRole', name: role }, subjects: [{ apiGroup: 'rbac.authorization.k8s.io', kind: 'User', name: user }] });
}

// ------------------------------------------------------------------ ImageStreams

interface TagItem {
  ref: string;
  /** De dónde salió: una imagen externa o un build. */
  from: string;
  at: number;
}
export const tagsOf = (is: Obj): Record<string, TagItem[]> => (is.status.tags ??= {}) as Record<string, TagItem[]>;

export function imageStream(s: K8sState, ns: string, name: string): Obj {
  const prev = find(s, 'ImageStream', ns, name);
  if (prev) return prev;
  const o: Obj = { apiVersion: 'image.openshift.io/v1', kind: 'ImageStream', metadata: { name, namespace: ns, uid: `is-${ns}-${name}-${s.clock}`, created: s.clock, generation: 1 }, spec: { lookupPolicy: { local: false } }, status: { tags: {} } };
  s.objs.push(o);
  return o;
}
export function setTag(s: K8sState, is: Obj, tag: string, ref: string, from: string): boolean {
  const items = (tagsOf(is)[tag] ??= []);
  if (items[0]?.ref === ref) return false;
  items.unshift({ ref, from, at: s.clock });
  return true;
}
/** Imagen exacta, por su digest, a la que apunta `web:latest` (o `proyecto/web:latest`). */
export function resolveTag(s: K8sState, ns: string, text: string): string | undefined {
  const [path, tag = 'latest'] = text.split(':') as [string, string?];
  const [project, name] = path.includes('/') ? (path.split('/') as [string, string]) : [ns, path];
  const is = find(s, 'ImageStream', project, name);
  return is && tagsOf(is)[tag]?.[0]?.ref;
}
/** Referencia por digest de una imagen del catálogo. */
export function pinned(ref: string): string | undefined {
  const def = findImage(ref);
  return def && registerImage(ref.replace(/[:@][^/:@]*(:[0-9a-f]+)?$/, ''), def);
}

export const triggerFor = (tag: string, container: string, ns?: string): Json => ({ from: { kind: 'ImageStreamTag', name: tag, ...(ns ? { namespace: ns } : {}) }, fieldPath: `spec.template.spec.containers[?(@.name=="${container}")].image` });

/** Pone en cada despliegue con *trigger* la imagen a la que apunta ahora su tag. */
export function imageTriggers(s: K8sState): boolean {
  let changed = false;
  for (const kind of ['Deployment', 'StatefulSet', 'DaemonSet'])
    for (const o of list(s, kind)) {
      const raw = o.metadata.annotations?.[TRIGGERS];
      if (!raw) continue;
      for (const t of JSON.parse(raw) as Json[]) {
        const ref = resolveTag(s, t.from.namespace ?? o.metadata.namespace, t.from.name);
        const name = /name=="([^"]+)"/.exec(t.fieldPath)?.[1];
        const c = (o.spec.template.spec.containers as Json[]).find((x) => x.name === name);
        if (!ref || !c || c.image === ref) continue;
        c.image = ref;
        o.metadata.generation++;
        changed = true;
      }
    }
  return changed;
}

// ------------------------------------------------------------------ builds

/** Imagen que sale de un Dockerfile, con lo justo para saber si funcionará: usuario, puerto y permisos. */
export function buildDockerfile(files: Record<string, string>): { def?: ImageDef; log: string[]; error?: string } {
  const text = files.Dockerfile;
  if (text === undefined) return { log: [], error: 'error: open /tmp/build/inputs/Dockerfile: no such file or directory' };
  const steps = text.replace(/\\\n\s*/g, ' ').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  const log: string[] = [];
  let base: ImageDef | undefined;
  let uid = 0;
  let port: number | null = null;
  const shared: string[] = [];
  const made: string[] = [];
  for (const [i, line] of steps.entries()) {
    log.push(`STEP ${i + 1}/${steps.length}: ${line}`);
    const [word, ...rest] = line.split(/\s+/);
    const arg = rest.join(' ');
    const op = word!.toUpperCase();
    if (op === 'FROM') {
      base = findImage(rest[0]!);
      if (!base) return { log, error: `error: build error: creating build container: initializing source docker://${rest[0]}: reading manifest: manifest unknown` };
      uid = base.uid;
      port = base.port ?? null;
    } else if (op === 'USER') uid = Number(rest[0]?.split(':')[0]) || (rest[0] === 'root' || rest[0] === '0' ? 0 : 1001);
    else if (op === 'EXPOSE') port = Number(rest[0]!.split('/')[0]);
    else if (op === 'COPY') {
      const src = rest.filter((x) => !x.startsWith('--')).slice(0, -1);
      for (const f of src) if (f !== '.' && !f.includes('*') && files[f.replace(/^\.\//, '')] === undefined && !Object.keys(files).some((p) => p.startsWith(`${f.replace(/\/$/, '')}/`))) return { log, error: `error: build error: building at STEP "${line}": checking on sources: copier: stat: "/${f}": no such file or directory` };
    } else if (op === 'RUN') {
      for (const m of arg.matchAll(/mkdir\s+(?:-p\s+)?((?:\/\S+\s*)+)/g)) made.push(...m[1]!.trim().split(/\s+/));
      for (const m of arg.matchAll(/chmod\s+(?:-R\s+)?(\S+)\s+((?:\/\S+\s*)+)/g)) if (/^(g=u|g\+rwX?|g\+w|g=rwX?|ug\+rwX?|[0-7]?[0-7][67][0-7]|a\+rwX?)$/.test(m[1]!)) shared.push(...m[2]!.trim().split(/\s+/));
    }
  }
  if (!base) return { log, error: 'error: build error: no FROM statement found' };
  // Rutas en las que escribe la app, leídas de su código.
  const writes = [...new Set(Object.entries(files).filter(([f]) => /\.(js|py|sh)$/.test(f)).flatMap(([, t]) => [...t.matchAll(/(?:write|append)\w*\(\s*['"](\/[^'"]+)['"]/gi)].map((m) => m[1]!)))];
  const covered = writes.length > 0 && writes.every((w) => shared.some((d) => w.startsWith(`${d.replace(/\/$/, '')}/`)));
  const logs = Object.entries(files).filter(([f]) => f.endsWith('.js')).flatMap(([, t]) => [...t.matchAll(/console\.log\(\s*['"`]([^'"`]+)['"`]/g)].map((m) => m[1]!));
  return { log: [...log, 'COMMIT temp.builder.openshift.io/build'], def: { ...base, ref: 'build', uid, port: port ?? 8080, memoryMB: 60, http: { '/': 'Hola desde la app\n'.trim() }, files: Object.fromEntries(Object.entries(files).map(([f, t]) => [`/app/${f}`, t])), logs: logs.length ? logs : ['App en marcha'], writesTo: writes, writeError: "Error: EACCES: permission denied, open '${path}'", groupWritable: covered } };
}

export interface BuildPlan {
  def?: ImageDef;
  log: string[];
  error?: string;
}
function planFor(bc: Obj, input?: Record<string, string>): BuildPlan {
  if (bc.spec.source?.type === 'Binary' || !bc.spec.source?.git) return buildDockerfile(input ?? {});
  const url = String(bc.spec.source.git.uri);
  const repo = openshift.repos[url.replace(/\.git$/, '')] ?? openshift.repos[url];
  if (!repo) return { log: [`Cloning "${url}" ...`], error: `error: fatal: repository '${url}/' not found` };
  const builder = bc.spec.strategy.sourceStrategy?.from.name as string;
  if (!new RegExp(repo.builder).test(builder)) return { log: [`Cloning "${url}" ...`, `Using ${builder} as the s2i builder image`, '---> Installing application source ...'], error: `error: build error: ${repo.wrongBuilder}` };
  return { log: [`Cloning "${url}" ...`, `\tCommit:\t${repo.commit}`, `Using ${builder} as the s2i builder image`, ...repo.log], def: { ref: 'build', memoryMB: 64, cpuM: 4, os: 'debian', uid: 1001, shell: 'bash', tools: ['curl'], port: 8080, http: repo.http, logs: repo.logs, groupWritable: true } };
}

/** Lanza un build: crea el objeto Build y el Pod que lo ejecuta. */
export function startBuild(s: K8sState, bc: Obj, input?: Record<string, string>): Obj {
  const n = (bc.status = { lastVersion: (bc.status?.lastVersion ?? 0) + 1 }).lastVersion as number;
  const ns = bc.metadata.namespace!;
  const name = `${bc.metadata.name}-${n}`;
  const plan = planFor(bc, input);
  const out = String(bc.spec.output.to.name);
  const push = plan.error ? [plan.error] : [`Successfully pushed ${REGISTRY}/${ns}/${out}`, 'Push successful'];
  const runner = registerImage('registry.redhat.io/openshift5/ose-docker-builder', { ref: 'builder', memoryMB: 400, cpuM: 300, os: 'debian', uid: 0, shell: 'bash', tools: [], startLogs: plan.log, oneshot: { seconds: 12, code: plan.error ? 1 : 0, logs: push } });
  const build: Obj = { apiVersion: 'build.openshift.io/v1', kind: 'Build', metadata: { name, namespace: ns, labels: { buildconfig: bc.metadata.name, 'openshift.io/build-config.name': bc.metadata.name }, uid: `build-${ns}-${name}-${s.clock}`, created: s.clock, generation: 1, owner: bc.metadata.uid }, spec: clone(bc.spec), status: {} };
  s.objs.push(build);
  createPod(s, { name: `${name}-build`, namespace: ns, labels: { 'openshift.io/build.name': name }, annotations: { 'openshift.io/scc': 'privileged' }, owner: build.metadata.uid, spec: { restartPolicy: 'Never', serviceAccountName: 'builder', containers: [{ name: 'sti-build', image: runner }] } });
  if (plan.def) s.builds[build.metadata.uid] = registerImage(`${REGISTRY}/${ns}/${out.split(':')[0]}`, plan.def);
  record(s, build, 'Normal', 'BuildStarted', `Build ${ns}/${name} is now running`, 'build-controller');
  return build;
}

export const buildPod = (s: K8sState, b: Obj): Obj | undefined => s.objs.find((o) => o.kind === 'Pod' && o.metadata.owner === b.metadata.uid);
export function buildPhase(s: K8sState, b: Obj): string {
  if (b.status.phase) return b.status.phase as string;
  const pod = buildPod(s, b);
  const p = pod && podView(s, pod, () => true).phase;
  return p === 'Succeeded' ? 'Complete' : p === 'Failed' ? 'Failed' : p === 'Running' ? 'Running' : 'Pending';
}

/** Al terminar un build, su imagen pasa a ser el tag de salida. */
export function builds(s: K8sState): boolean {
  let changed = false;
  for (const b of list(s, 'Build')) {
    if (b.status.phase) continue;
    const phase = buildPhase(s, b);
    if (phase !== 'Complete' && phase !== 'Failed') continue;
    Object.assign(b.status, { phase, end: s.clock });
    const ref = s.builds[b.metadata.uid];
    const [name, tag = 'latest'] = String(b.spec.output.to.name).split(':') as [string, string?];
    if (phase === 'Complete' && ref) setTag(s, imageStream(s, b.metadata.namespace!, name), tag, ref, 'build');
    s.emitted.push(`build:${b.metadata.labels?.buildconfig}:${phase === 'Complete' ? 'complete' : 'failed'}`);
    record(s, b, phase === 'Complete' ? 'Normal' : 'Warning', phase === 'Complete' ? 'BuildCompleted' : 'BuildFailed', `Build ${b.metadata.namespace}/${b.metadata.name} ${phase === 'Complete' ? 'completed successfully' : 'failed'}`, 'build-controller');
    changed = true;
  }
  return changed;
}

// ------------------------------------------------------------------ tablas

const condition = (o: Obj, type: string): string => ((o.status?.conditions ?? []) as Json[]).find((c) => c.type === type)?.status ?? 'Unknown';
const strategy = (o: Obj): string => (o.spec.strategy.sourceStrategy ? 'Source' : 'Docker');
const origin = (o: Obj): string => (o.spec.source?.git ? 'Git' : 'Binary');

export const openshiftViews: Record<string, KindView> = {
  Project: { head: ['NAME', 'DISPLAY NAME', 'STATUS'], row: (_s, o) => [o.metadata.name, o.metadata.annotations?.['openshift.io/display-name'] ?? '', 'Active'], describe: (s, o) => [`${pad('Name', 16)}${o.metadata.name}`, `${pad('Created', 16)}${since(s, o)} ago`, `${pad('Annotations', 16)}${Object.entries(o.metadata.annotations ?? {}).map(([k, v]) => `${k}=${v}`).join(`\n${' '.repeat(16)}`)}`, `${pad('Status', 16)}Active`] },
  ImageStream: {
    head: ['NAME', 'IMAGE REPOSITORY', 'TAGS', 'UPDATED'],
    row(s, o) {
      const t = tagsOf(o);
      const last = Math.max(-Infinity, ...Object.values(t).map((x) => x[0]!.at));
      return [o.metadata.name, `${REGISTRY}/${o.metadata.namespace}/${o.metadata.name}`, Object.keys(t).join(','), Number.isFinite(last) ? `${age(s.clock - last)} ago` : ''];
    },
    status: (_s, o) => ({ dockerImageRepository: `${REGISTRY}/${o.metadata.namespace}/${o.metadata.name}`, tags: Object.entries(tagsOf(o)).map(([tag, items]) => ({ tag, items: items.map((i) => ({ created: timestamp(i.at), dockerImageReference: i.ref, image: i.ref.split('@')[1] })) })) }),
    describe: (s, o) => [...headLines(o, 24), `${pad('Image Repository', 24)}${REGISTRY}/${o.metadata.namespace}/${o.metadata.name}`, `${pad('Image Lookup', 24)}local=${Boolean(o.spec.lookupPolicy?.local)}`, `${pad('Tags', 24)}${Object.keys(tagsOf(o)).length}`, ...Object.entries(tagsOf(o)).flatMap(([t, items]) => ['', t, ...(items[0]!.from === 'build' ? [] : [`  tagged from ${items[0]!.from}`]), '', ...items.map((i, n) => `  ${n ? ' ' : '*'} ${i.ref}\n      ${age(s.clock - i.at)} ago`)])],
  },
  ImageStreamTag: { head: ['NAME', 'IMAGE REFERENCE', 'UPDATED'], row: (s, o) => [o.metadata.name, o.ref, `${since(s, o)} ago`] },
  BuildConfig: {
    head: ['NAME', 'TYPE', 'FROM', 'LATEST'], row: (_s, o) => [o.metadata.name, strategy(o), origin(o), String(o.status?.lastVersion ?? 0)],
    describe: (s, o) => [...headLines(o, 16), `${pad('Latest Version', 16)}${o.status?.lastVersion ?? 0}`, '', `${pad('Strategy', 16)}${strategy(o)}`, ...(o.spec.source?.git ? [`${pad('URL', 16)}${o.spec.source.git.uri}`] : [`${pad('Binary', 16)}provided on build`]), ...(o.spec.strategy.sourceStrategy ? [`${pad('From Image', 16)}${o.spec.strategy.sourceStrategy.from.name}`] : []), `${pad('Output to', 16)}ImageStreamTag ${o.spec.output.to.name}`, '', 'Build  Status  Duration  Creation Time', ...list(s, 'Build', o.metadata.namespace).filter((b) => b.metadata.owner === o.metadata.uid).map((b) => `${b.metadata.name}  ${buildPhase(s, b).toLowerCase()}  ${age((b.status.end ?? s.clock) - b.metadata.created)}  ${timestamp(b.metadata.created)}`), ...eventLines(s, o)],
  },
  Build: {
    head: ['NAME', 'TYPE', 'FROM', 'STATUS', 'STARTED', 'DURATION'],
    row: (s, o) => [o.metadata.name, strategy(o), origin(o), buildPhase(s, o) === 'Failed' ? `Failed (${o.spec.strategy.sourceStrategy ? 'AssembleFailed' : 'DockerBuildFailed'})` : buildPhase(s, o), `${since(s, o)} ago`, age((o.status.end ?? s.clock) - o.metadata.created)],
    status: (s, o) => ({ phase: buildPhase(s, o) }),
    describe: (s, o) => [...headLines(o, 16), `${pad('Status', 16)}${buildPhase(s, o)}`, `${pad('Build Config', 16)}${byUid(s, o.metadata.owner)?.metadata.name ?? ''}`, `${pad('Strategy', 16)}${strategy(o)}`, `${pad('Output to', 16)}ImageStreamTag ${o.spec.output.to.name}`, ...eventLines(s, o)],
  },
  DeploymentConfig: { head: ['NAME', 'REVISION', 'DESIRED', 'CURRENT', 'TRIGGERED BY'], row: (_s, o) => [o.metadata.name, '1', String(o.spec?.replicas ?? 1), '0', 'config'] },
  SecurityContextConstraints: {
    head: ['NAME', 'PRIV', 'CAPS', 'SELINUX', 'RUNASUSER', 'FSGROUP', 'SUPGROUP', 'PRIORITY', 'READONLYROOTFS'],
    row: (_s, o) => [o.metadata.name, String(Boolean(o.allowPrivilegedContainer)), JSON.stringify(o.allowedCapabilities ?? []).replace('[]', '<no value>'), o.seLinuxContext.type, o.runAsUser.type, o.fsGroup.type, 'RunAsAny', String(o.priority ?? '<no value>'), String(Boolean(o.readOnlyRootFilesystem))],
    describe: (_s, o) => [`${pad('Name', 42)}${o.metadata.name}`, `${pad('Priority', 42)}${o.priority ?? '<none>'}`, 'Access:', `${pad('  Users', 42)}${(o.users ?? []).join(',') || '<none>'}`, `${pad('  Groups', 42)}${(o.groups ?? []).join(',') || '<none>'}`, 'Settings:', `${pad('  Allow Privileged', 42)}${Boolean(o.allowPrivilegedContainer)}`, `${pad('  Allowed Capabilities', 42)}${(o.allowedCapabilities ?? []).join(',') || '<none>'}`, `${pad('  Allow Host Network', 42)}${Boolean(o.allowHostNetwork)}`, `  Run As User Strategy: ${o.runAsUser.type}`, `  FSGroup Strategy: ${o.fsGroup.type}`],
  },
  ClusterVersion: { head: ['NAME', 'VERSION', 'AVAILABLE', 'PROGRESSING', 'SINCE', 'STATUS'], row: (s, o) => [o.metadata.name, o.status.desired.version, condition(o, 'Available'), condition(o, 'Progressing'), since(s, o), `Cluster version is ${o.status.desired.version}`], describe: (_s, o) => [`Name:         ${o.metadata.name}`, 'Spec:', `  Channel:     ${o.spec.channel}`, `  Cluster ID:  ${o.spec.clusterID}`, 'Status:', `  Desired Version:  ${o.status.desired.version}`] },
  ClusterOperator: { head: ['NAME', 'VERSION', 'AVAILABLE', 'PROGRESSING', 'DEGRADED', 'SINCE', 'MESSAGE'], row: (s, o) => [o.metadata.name, s.cluster.openshiftVersion ?? '', condition(o, 'Available'), condition(o, 'Progressing'), condition(o, 'Degraded'), since(s, o), ''], describe: (_s, o) => [`Name:  ${o.metadata.name}`, 'Status:', '  Conditions:', ...((o.status?.conditions ?? []) as Json[]).map((c) => `    ${c.type}: ${c.status}`)] },
  MachineConfigPool: { head: ['NAME', 'CONFIG', 'UPDATED', 'UPDATING', 'DEGRADED', 'MACHINECOUNT', 'READYMACHINECOUNT', 'UPDATEDMACHINECOUNT', 'DEGRADEDMACHINECOUNT', 'AGE'], row: (s, o) => [o.metadata.name, o.spec.configuration.name, condition(o, 'Updated'), condition(o, 'Updating'), condition(o, 'Degraded'), ...Array<string>(3).fill(String(o.status.machineCount)), '0', since(s, o)] },
};

/** Projects y tags son vistas de otros objetos. */
export function openshiftVirtual(s: K8sState, kind: string, namespace?: string): Obj[] | undefined {
  if (kind === 'Project') return list(s, 'Namespace').map((n) => ({ ...n, apiVersion: 'project.openshift.io/v1', kind }));
  if (kind === 'ImageStreamTag')
    return list(s, 'ImageStream', namespace).flatMap((is) => Object.entries(tagsOf(is)).map(([tag, [item]]) => ({ apiVersion: 'image.openshift.io/v1', kind, metadata: { name: `${is.metadata.name}:${tag}`, namespace: is.metadata.namespace!, uid: `${is.metadata.uid}:${tag}`, created: item!.at, generation: 1 }, ref: item!.ref })));
  return undefined;
}
