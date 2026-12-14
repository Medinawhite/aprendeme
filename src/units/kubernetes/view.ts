/** Cómo se ven los objetos: YAML/JSON con su `status`, tablas de `get` y texto de `describe`. */
import { formatTable } from '@core/sim';
import { currentRs, nodeUsage, podsOf, replicaSetsOf, rolloutStatus } from './controllers';
import { digestOf, findImage, normalizeImage, type KindDef, type NodeDef } from './data';
import { podView, type PodView } from './kubelet';
import { containerReady, endpointsOf, podReady } from './net';
import { age, byUid, find, list, quantity, timestamp, type ContainerRt, type Json, type K8sState, type Obj } from './state';
import { claimNames, isDefaultClass, usersOf, volumeOf, volumePhase } from './storage';
import { gitopsViews } from './gitops';
import { openshiftViews, openshiftVirtual } from './openshift';
import { operatorViews, operatorVirtual } from './operators';
import { scalingViews } from './scaling';
import { entryViews } from './views-m6';
import { eventLines, mapLines, pad, REVISION, selectorText, since, type KindView } from './viewkit';
import { specOf } from './volumes';
import { activeJobs, jobStatus, lastSchedule, memberStatus, ownPods, revisionName } from './workloads';

export const viewPod = (s: K8sState, pod: Obj): PodView => podView(s, pod, (c) => containerReady(pod, c));

// ------------------------------------------------------------------ objetos que no se guardan

const nodeTaints = (n: NodeDef): NodeDef['taints'] => [...n.taints, ...(n.unschedulable ? [{ key: 'node.kubernetes.io/unschedulable', effect: 'NoSchedule' }] : [])];

/** Nodos, eventos y endpoints se calculan al leerlos: así nunca se quedan viejos. */
export function virtualObjects(s: K8sState, kind: string, namespace?: string): Obj[] | undefined {
  if (kind === 'Node')
    return s.nodes.map((n) => ({
      apiVersion: 'v1', kind, metadata: { name: n.name, labels: n.labels, uid: n.name, created: -s.cluster.ageDays * 86400, generation: 1 },
      spec: { ...(n.unschedulable ? { unschedulable: true } : {}), ...(nodeTaints(n).length ? { taints: nodeTaints(n) } : {}) },
      status: { addresses: [{ type: 'InternalIP', address: n.ip }, { type: 'Hostname', address: n.name }], capacity: { cpu: n.cpu, memory: n.memory }, allocatable: { cpu: n.cpu, memory: n.memory }, conditions: [{ type: 'Ready', status: 'True', reason: 'KubeletReady' }], nodeInfo: { kubeletVersion: s.cluster.version, containerRuntimeVersion: s.cluster.runtime, osImage: s.cluster.osImage, architecture: 'amd64' } },
    }));
  if (kind === 'EndpointSlice' || kind === 'Endpoints')
    return list(s, 'Service', namespace).filter((v) => v.spec.selector).map((v) => {
      const eps = endpointsOf(s, v);
      const target = ((v.spec.ports ?? []) as Json[]).map((p) => p.targetPort);
      return {
        apiVersion: kind === 'Endpoints' ? 'v1' : 'discovery.k8s.io/v1', kind,
        metadata: { name: kind === 'Endpoints' ? v.metadata.name : `${v.metadata.name}-${v.metadata.uid.slice(-4)}x`, namespace: v.metadata.namespace!, labels: { 'kubernetes.io/service-name': v.metadata.name }, uid: `${v.metadata.uid}-ep`, created: v.metadata.created, generation: 1 },
        addressType: 'IPv4', endpoints: eps.map((e) => ({ addresses: [e.ip], conditions: { ready: e.ready }, targetRef: { kind: 'Pod', name: e.pod.metadata.name } })), ports: target.map((port) => ({ port, protocol: 'TCP' })),
      };
    });
  if (kind === 'Event')
    return s.clusterEvents.filter((e) => namespace === undefined || e.namespace === namespace).map((e, i) => ({
      apiVersion: 'v1', kind, metadata: { name: `${e.name}.${(1e6 + i).toString(16)}`, namespace: e.namespace, uid: `ev${i}`, created: e.first, generation: 1 },
      type: e.type, reason: e.reason, message: e.message, count: e.count, lastTimestamp: timestamp(e.last), firstTimestamp: timestamp(e.first), involvedObject: { kind: e.kind, name: e.name },
    }));
  return openshiftVirtual(s, kind, namespace) ?? operatorVirtual(s, kind);
}

export function objectsOf(s: K8sState, k: KindDef, namespace?: string): Obj[] {
  return virtualObjects(s, k.kind, namespace) ?? list(s, k.kind, namespace);
}
export function findObject(s: K8sState, k: KindDef, namespace: string, name: string): Obj | undefined {
  return virtualObjects(s, k.kind, namespace)?.find((o) => o.metadata.name === name) ?? find(s, k.kind, namespace, name);
}

function containerStatus(pod: Obj, c: ContainerRt): Json {
  const state = c.state === 'running' ? { running: { startedAt: timestamp(c.startedAt) } } : c.state === 'waiting' ? { waiting: { reason: c.reason } } : { terminated: { exitCode: c.exitCode, reason: c.reason, startedAt: timestamp(c.startedAt), finishedAt: timestamp(c.since) } };
  return {
    name: c.name, image: specOf(pod, c).image, ready: c.init ? c.state === 'terminated' && c.exitCode === 0 : containerReady(pod, c), restartCount: c.restarts, started: c.started, state,
    lastState: c.last && c.state !== 'terminated' ? { terminated: { exitCode: c.last.exitCode, reason: c.last.reason, startedAt: timestamp(c.last.startedAt), finishedAt: timestamp(c.last.finishedAt) } } : {},
  };
}

export function statusOf(s: K8sState, o: Obj): Json {
  if (o.kind === 'Pod') {
    const rt = s.rt[o.metadata.uid]!;
    const v = viewPod(s, o);
    const ready = podReady(s, o);
    const init = rt.containers.filter((c) => c.init);
    return {
      phase: v.phase, ...(rt.ip ? { podIP: rt.ip, hostIP: s.nodes.find((n) => n.name === o.spec.nodeName)?.ip } : {}), qosClass: qosOf(o),
      conditions: [{ type: 'PodScheduled', status: rt.scheduledAt === undefined ? 'False' : 'True' }, { type: 'Ready', status: ready ? 'True' : 'False' }],
      containerStatuses: rt.containers.filter((c) => !c.init).map((c) => containerStatus(o, c)), ...(init.length ? { initContainerStatuses: init.map((c) => containerStatus(o, c)) } : {}),
    };
  }
  if (o.kind === 'Deployment') {
    const r = rolloutStatus(s, o);
    return { replicas: r.total, updatedReplicas: r.updated, readyReplicas: r.available, availableReplicas: r.available, conditions: [{ type: 'Available', status: r.available >= r.desired - Math.floor(r.desired / 4) ? 'True' : 'False' }, { type: 'Progressing', status: 'True' }] };
  }
  if (o.kind === 'ReplicaSet') {
    const pods = podsOf(s, o);
    return { replicas: pods.length, readyReplicas: pods.filter((p) => podReady(s, p)).length };
  }
  if (o.kind === 'StatefulSet') {
    const m = memberStatus(s, o);
    return { replicas: m.total, readyReplicas: m.ready, availableReplicas: m.ready, updatedReplicas: m.updated, updateRevision: revisionName(o) };
  }
  if (o.kind === 'DaemonSet') {
    const m = memberStatus(s, o);
    return { desiredNumberScheduled: m.desired, currentNumberScheduled: m.total, numberReady: m.ready, numberAvailable: m.ready, updatedNumberScheduled: m.updated };
  }
  if (o.kind === 'Job') {
    const j = jobStatus(s, o);
    const cond = j.rt.outcome ? { conditions: [{ type: j.rt.outcome, status: 'True', ...(j.rt.outcome === 'Failed' ? { reason: j.rt.reason, message: j.rt.message } : {}) }] } : {};
    return { ...(j.active ? { active: j.active } : {}), ...cond, ...(j.rt.outcome === 'Complete' ? { completionTime: timestamp(j.rt.end!) } : {}), ...(j.failed ? { failed: j.failed } : {}), startTime: timestamp(j.rt.start), ...(j.succeeded ? { succeeded: j.succeeded } : {}) };
  }
  if (o.kind === 'CronJob') {
    const last = lastSchedule(s, o);
    return last === undefined ? {} : { lastScheduleTime: timestamp(last) };
  }
  if (o.kind === 'PersistentVolumeClaim') {
    const pv = volumeOf(s, o);
    return pv ? { accessModes: o.spec.accessModes, capacity: pv.spec.capacity, phase: 'Bound' } : { phase: 'Pending' };
  }
  if (o.kind === 'PersistentVolume') return { phase: volumePhase(s, o) };
  if (o.kind === 'Namespace') return { phase: 'Active' };
  if (o.kind === 'Service') return { loadBalancer: {} };
  return EXTRA[o.kind]?.status?.(s, o) ?? o.status;
}

export function qosOf(pod: Obj): string {
  const cs = pod.spec.containers as Json[];
  const any = cs.some((c) => Object.keys({ ...c.resources?.requests, ...c.resources?.limits }).length);
  if (!any) return 'BestEffort';
  const full = cs.every((c) => ['cpu', 'memory'].every((r) => c.resources?.limits?.[r] !== undefined && quantity(c.resources?.requests?.[r] ?? c.resources.limits[r]) === quantity(c.resources.limits[r])));
  return full ? 'Guaranteed' : 'Burstable';
}

/** Objeto tal como lo devuelve la API, con fechas, dueño y `status`. */
export function render(s: K8sState, o: Obj): Json {
  const { apiVersion, kind, metadata: m, status: _s, ...rest } = o;
  const owner = byUid(s, m.owner);
  const status = statusOf(s, o);
  const meta: Json = { creationTimestamp: timestamp(m.created) };
  if (m.annotations && Object.keys(m.annotations).length) meta.annotations = m.annotations;
  meta.generation = m.generation;
  if (m.labels && Object.keys(m.labels).length) meta.labels = m.labels;
  meta.name = m.name;
  if (m.namespace) meta.namespace = m.namespace;
  if (owner) meta.ownerReferences = [{ apiVersion: owner.apiVersion, controller: true, kind: owner.kind, name: owner.metadata.name, uid: owner.metadata.uid }];
  meta.uid = m.uid;
  return { apiVersion, kind, metadata: meta, ...rest, ...(status ? { status } : {}) };
}

// ------------------------------------------------------------------ tablas

function portText(svc: Obj): string {
  return ((svc.spec.ports ?? []) as Json[]).map((p) => `${p.port}${p.nodePort ? `:${p.nodePort}` : ''}/${p.protocol ?? 'TCP'}`).join(',') || '<none>';
}

const MODES: Record<string, string> = { ReadWriteOnce: 'RWO', ReadOnlyMany: 'ROX', ReadWriteMany: 'RWX', ReadWriteOncePod: 'RWOP' };
const modesText = (modes: string[] | undefined): string => (modes ?? []).map((m) => MODES[m] ?? m).join(',');
const templateText = (spec: Json): string[] => [(spec.containers as Json[]).map((c) => c.name).join(','), (spec.containers as Json[]).map((c) => c.image).join(',')];
function claimStatus(s: K8sState, o: Obj): string {
  return o.metadata.deleting ? 'Terminating' : volumeOf(s, o) ? 'Bound' : 'Pending';
}
function jobDuration(s: K8sState, o: Obj): string {
  const { rt } = jobStatus(s, o);
  return age((rt.outcome === 'Complete' ? rt.end! : s.clock) - rt.start);
}

/** Tipos que se enseñan desde otros ficheros. */
const EXTRA: Record<string, KindView> = { ...entryViews, ...scalingViews, ...gitopsViews, ...openshiftViews, ...operatorViews };

const COLUMNS: Record<string, { head: string[]; wide?: string[]; row(s: K8sState, o: Obj, wide: boolean): string[] }> = {
  Pod: {
    head: ['NAME', 'READY', 'STATUS', 'RESTARTS', 'AGE'],
    wide: ['IP', 'NODE', 'NOMINATED NODE', 'READINESS GATES'],
    row(s, o, wide) {
      const v = viewPod(s, o);
      const restarts = v.restarts ? `${v.restarts} (${age(s.clock - v.lastRestart)} ago)` : '0';
      return [o.metadata.name, `${v.ready}/${v.total}`, v.status, restarts, since(s, o), ...(wide ? [s.rt[o.metadata.uid]!.ip ?? '<none>', o.spec.nodeName ?? '<none>', '<none>', '<none>'] : [])];
    },
  },
  Deployment: {
    head: ['NAME', 'READY', 'UP-TO-DATE', 'AVAILABLE', 'AGE'],
    wide: ['CONTAINERS', 'IMAGES', 'SELECTOR'],
    row(s, o, wide) {
      const r = rolloutStatus(s, o);
      const cs = o.spec.template.spec.containers as Json[];
      return [o.metadata.name, `${r.available}/${r.desired}`, String(r.updated), String(r.available), since(s, o), ...(wide ? [cs.map((c) => c.name).join(','), cs.map((c) => c.image).join(','), selectorText(o.spec.selector.matchLabels)] : [])];
    },
  },
  ReplicaSet: {
    head: ['NAME', 'DESIRED', 'CURRENT', 'READY', 'AGE'],
    wide: ['CONTAINERS', 'IMAGES', 'SELECTOR'],
    row(s, o, wide) {
      const pods = podsOf(s, o);
      const cs = o.spec.template.spec.containers as Json[];
      return [o.metadata.name, String(o.spec.replicas), String(pods.length), String(pods.filter((p) => podReady(s, p)).length), since(s, o), ...(wide ? [cs.map((c) => c.name).join(','), cs.map((c) => c.image).join(','), selectorText(o.spec.selector.matchLabels)] : [])];
    },
  },
  StatefulSet: {
    head: ['NAME', 'READY', 'AGE'],
    wide: ['CONTAINERS', 'IMAGES'],
    row(s, o, wide) {
      const m = memberStatus(s, o);
      return [o.metadata.name, `${m.ready}/${m.desired}`, since(s, o), ...(wide ? templateText(o.spec.template.spec) : [])];
    },
  },
  DaemonSet: {
    head: ['NAME', 'DESIRED', 'CURRENT', 'READY', 'UP-TO-DATE', 'AVAILABLE', 'NODE SELECTOR', 'AGE'],
    wide: ['CONTAINERS', 'IMAGES', 'SELECTOR'],
    row(s, o, wide) {
      const m = memberStatus(s, o);
      return [o.metadata.name, ...[m.desired, m.total, m.ready, m.updated, m.ready].map(String), selectorText(o.spec.template.spec.nodeSelector), since(s, o), ...(wide ? [...templateText(o.spec.template.spec), selectorText(o.spec.selector.matchLabels)] : [])];
    },
  },
  Job: {
    head: ['NAME', 'STATUS', 'COMPLETIONS', 'DURATION', 'AGE'],
    wide: ['CONTAINERS', 'IMAGES', 'SELECTOR'],
    row(s, o, wide) {
      const j = jobStatus(s, o);
      return [o.metadata.name, j.rt.outcome ?? (o.spec.suspend ? 'Suspended' : 'Running'), `${j.succeeded}/${o.spec.completions ?? 1}`, jobDuration(s, o), since(s, o), ...(wide ? [...templateText(o.spec.template.spec), `batch.kubernetes.io/controller-uid=${o.metadata.uid}`] : [])];
    },
  },
  CronJob: {
    head: ['NAME', 'SCHEDULE', 'TIMEZONE', 'SUSPEND', 'ACTIVE', 'LAST SCHEDULE', 'AGE'],
    wide: ['CONTAINERS', 'IMAGES', 'SELECTOR'],
    row(s, o, wide) {
      const last = lastSchedule(s, o);
      return [o.metadata.name, o.spec.schedule, o.spec.timeZone ?? '<none>', o.spec.suspend ? 'True' : 'False', String(activeJobs(s, o).length), last === undefined ? '<none>' : age(s.clock - last), since(s, o), ...(wide ? [...templateText(o.spec.jobTemplate.spec.template.spec), '<none>'] : [])];
    },
  },
  PersistentVolumeClaim: {
    head: ['NAME', 'STATUS', 'VOLUME', 'CAPACITY', 'ACCESS MODES', 'STORAGECLASS', 'VOLUMEATTRIBUTESCLASS', 'AGE'],
    wide: ['VOLUMEMODE'],
    row(s, o, wide) {
      const pv = volumeOf(s, o);
      return [o.metadata.name, claimStatus(s, o), o.spec.volumeName ?? '', pv?.spec.capacity.storage ?? '', pv ? modesText(pv.spec.accessModes) : '', o.spec.storageClassName ?? '', '<unset>', since(s, o), ...(wide ? [o.spec.volumeMode ?? 'Filesystem'] : [])];
    },
  },
  PersistentVolume: {
    head: ['NAME', 'CAPACITY', 'ACCESS MODES', 'RECLAIM POLICY', 'STATUS', 'CLAIM', 'STORAGECLASS', 'VOLUMEATTRIBUTESCLASS', 'REASON', 'AGE'],
    wide: ['VOLUMEMODE'],
    row: (s, o, wide) => [o.metadata.name, o.spec.capacity?.storage ?? '', modesText(o.spec.accessModes), o.spec.persistentVolumeReclaimPolicy ?? 'Retain', volumePhase(s, o), o.spec.claimRef ? `${o.spec.claimRef.namespace}/${o.spec.claimRef.name}` : '', o.spec.storageClassName ?? '', '<unset>', '', since(s, o), ...(wide ? [o.spec.volumeMode ?? 'Filesystem'] : [])],
  },
  StorageClass: {
    head: ['NAME', 'PROVISIONER', 'RECLAIMPOLICY', 'VOLUMEBINDINGMODE', 'ALLOWVOLUMEEXPANSION', 'AGE'],
    row: (s, o) => [`${o.metadata.name}${isDefaultClass(o) ? ' (default)' : ''}`, o.provisioner, o.reclaimPolicy ?? 'Delete', o.volumeBindingMode ?? 'Immediate', String(o.allowVolumeExpansion ?? false), since(s, o)],
  },
  Service: {
    head: ['NAME', 'TYPE', 'CLUSTER-IP', 'EXTERNAL-IP', 'PORT(S)', 'AGE'],
    wide: ['SELECTOR'],
    row: (s, o, wide) => [o.metadata.name, o.spec.type, o.spec.clusterIP ?? '<none>', o.spec.type === 'LoadBalancer' ? '<pending>' : (o.spec.externalName ?? '<none>'), portText(o), since(s, o), ...(wide ? [selectorText(o.spec.selector)] : [])],
  },
  Node: {
    head: ['NAME', 'STATUS', 'ROLES', 'AGE', 'VERSION'],
    wide: ['INTERNAL-IP', 'EXTERNAL-IP', 'OS-IMAGE', 'KERNEL-VERSION', 'CONTAINER-RUNTIME'],
    row(s, o, wide) {
      const n = s.nodes.find((x) => x.name === o.metadata.name)!;
      return [n.name, n.unschedulable ? 'Ready,SchedulingDisabled' : 'Ready', n.roles.join(',') || '<none>', since(s, o), s.cluster.version, ...(wide ? [n.ip, '<none>', s.cluster.osImage, s.cluster.kernel, s.cluster.runtime] : [])];
    },
  },
  Namespace: { head: ['NAME', 'STATUS', 'AGE'], row: (s, o) => [o.metadata.name, 'Active', since(s, o)] },
  ConfigMap: { head: ['NAME', 'DATA', 'AGE'], row: (s, o) => [o.metadata.name, String(Object.keys(o.data ?? {}).length), since(s, o)] },
  Secret: { head: ['NAME', 'TYPE', 'DATA', 'AGE'], row: (s, o) => [o.metadata.name, o.type ?? 'Opaque', String(Object.keys(o.data ?? {}).length), since(s, o)] },
  EndpointSlice: {
    head: ['NAME', 'ADDRESSTYPE', 'PORTS', 'ENDPOINTS', 'AGE'],
    row(s, o) {
      const eps = (o.endpoints as Json[]).filter((e) => e.conditions.ready).flatMap((e) => e.addresses as string[]);
      return [o.metadata.name, 'IPv4', eps.length ? (o.ports as Json[]).map((p) => p.port).join(',') : '<unset>', eps.slice(0, 3).join(',') + (eps.length > 3 ? ` + ${eps.length - 3} more...` : '') || '<unset>', since(s, o)];
    },
  },
  Endpoints: {
    head: ['NAME', 'ENDPOINTS', 'AGE'],
    row(s, o) {
      const eps = (o.endpoints as Json[]).filter((e) => e.conditions.ready).map((e) => `${e.addresses[0]}:${(o.ports as Json[])[0]?.port}`);
      return [o.metadata.name, eps.slice(0, 3).join(',') + (eps.length > 3 ? ` + ${eps.length - 3} more...` : '') || '<none>', since(s, o)];
    },
  },
  Event: {
    head: ['LAST SEEN', 'TYPE', 'REASON', 'OBJECT', 'MESSAGE'],
    row(s, o) {
      const last = s.clusterEvents.find((e) => e.name === o.involvedObject.name && e.message === o.message && e.kind === o.involvedObject.kind)!.last;
      return [age(s.clock - last), o.type, o.reason, `${String(o.involvedObject.kind).toLowerCase()}/${o.involvedObject.name}`, o.message];
    },
  },
};

export interface TableOptions {
  wide?: boolean;
  showLabels?: boolean;
  allNamespaces?: boolean;
  /** `pod/web`, cuando se piden varios tipos a la vez. */
  prefix?: string;
}

export function table(s: K8sState, k: KindDef, objs: Obj[], o: TableOptions): string[] {
  const col = EXTRA[k.kind] ?? COLUMNS[k.kind]!;
  const head = [...(o.allNamespaces && k.namespaced ? ['NAMESPACE'] : []), ...col.head, ...(o.wide ? (col.wide ?? []) : []), ...(o.showLabels ? ['LABELS'] : [])];
  const rows = objs.map((x) => {
    const row = col.row(s, x, Boolean(o.wide && col.wide));
    if (o.prefix) row[k.kind === 'Event' ? 3 : 0] = `${o.prefix}/${row[k.kind === 'Event' ? 3 : 0]}`;
    return [...(o.allNamespaces && k.namespaced ? [x.metadata.namespace!] : []), ...row, ...(o.showLabels ? [selectorText(x.metadata.labels)] : [])];
  });
  return formatTable(head, rows);
}

// ------------------------------------------------------------------ describe

function probeText(p: Json): string {
  const what = p.httpGet ? `http-get http://:${p.httpGet.port}${p.httpGet.path ?? '/'}` : p.tcpSocket ? `tcp-socket :${p.tcpSocket.port}` : 'exec';
  return `${what} delay=${p.initialDelaySeconds ?? 0}s timeout=${p.timeoutSeconds ?? 1}s period=${p.periodSeconds ?? 10}s #success=${p.successThreshold ?? 1} #failure=${p.failureThreshold ?? 3}`;
}

function containerTemplate(spec: Json, pre: string, w: number): string[] {
  const l: string[] = [];
  l.push(`${pre}${'Port:'.padEnd(w)}${(spec.ports as Json[] | undefined)?.map((p) => `${p.containerPort}/${p.protocol ?? 'TCP'}`).join(', ') ?? '<none>'}`);
  if (spec.command || spec.args) l.push(`${pre}Command:`, ...[...(spec.command ?? []), ...(spec.args ?? [])].map((c: string) => `${pre}  ${c}`));
  return l;
}
function containerConfig(spec: Json, pre: string, w: number): string[] {
  const l: string[] = [];
  for (const [title, key] of [['Limits', 'limits'], ['Requests', 'requests']] as const) if (spec.resources?.[key]) l.push(`${pre}${title}:`, ...Object.entries(spec.resources[key]).map(([k, v]) => `${pre}  ${`${k}:`.padEnd(9)} ${v}`));
  for (const [title, key] of [['Liveness', 'livenessProbe'], ['Readiness', 'readinessProbe'], ['Startup', 'startupProbe']] as const) if (spec[key]) l.push(`${pre}${`${title}:`.padEnd(w)}${probeText(spec[key])}`);
  if (spec.envFrom) l.push(`${pre}Environment Variables from:`, ...(spec.envFrom as Json[]).map((f) => `${pre}  ${(f.configMapRef ?? f.secretRef).name}  ${f.secretRef ? 'Secret' : 'ConfigMap'}  Optional: false`));
  const env = (spec.env ?? []) as Json[];
  if (env.length)
    l.push(`${pre}Environment:`, ...env.map((e) => `${pre}  ${e.name}:  ${e.valueFrom?.secretKeyRef ? `<set to the key '${e.valueFrom.secretKeyRef.key}' in secret '${e.valueFrom.secretKeyRef.name}'>  Optional: false` : e.valueFrom?.configMapKeyRef ? `<set to the key '${e.valueFrom.configMapKeyRef.key}' of config map '${e.valueFrom.configMapKeyRef.name}'>  Optional: false` : (e.value ?? '')}`));
  else if (!spec.envFrom) l.push(`${pre}${'Environment:'.padEnd(w)}<none>`);
  l.push(`${pre}${spec.volumeMounts ? 'Mounts:' : `${'Mounts:'.padEnd(w)}<none>`}`, ...((spec.volumeMounts ?? []) as Json[]).map((m) => `${pre}  ${m.mountPath} from ${m.name} (${m.readOnly ? 'ro' : 'rw'})`));
  return l;
}

function describeContainer(pod: Obj, c: ContainerRt): string[] {
  const spec = specOf(pod, c);
  const st = c.state === 'running' ? ['    State:          Running', `      Started:      ${timestamp(c.startedAt)}`] : c.state === 'waiting' ? ['    State:          Waiting', `      Reason:       ${c.reason}`] : ['    State:          Terminated', `      Reason:       ${c.reason}`, `      Exit Code:    ${c.exitCode}`];
  const last = c.last && c.state !== 'terminated' ? ['    Last State:     Terminated', `      Reason:       ${c.last.reason}`, `      Exit Code:    ${c.last.exitCode}`, `      Started:      ${timestamp(c.last.startedAt)}`, `      Finished:     ${timestamp(c.last.finishedAt)}`] : [];
  return [`  ${c.name}:`, `    Image:          ${spec.image}`, ...containerTemplate(spec, '    ', 16), ...st, ...last, `    Ready:          ${c.init ? (c.state === 'terminated' && c.exitCode === 0 ? 'True' : 'False') : containerReady(pod, c) ? 'True' : 'False'}`, `    Restart Count:  ${c.restarts}`, ...containerConfig(spec, '    ', 16)];
}

const VOLUME_TYPES: Record<string, (v: Json) => string[]> = {
  persistentVolumeClaim: (v) => ['PersistentVolumeClaim (a reference to a PersistentVolumeClaim in the same namespace)', `ClaimName:  ${v.claimName}`, `ReadOnly:   ${Boolean(v.readOnly)}`],
  configMap: (v) => ['ConfigMap (a volume populated by a ConfigMap)', `Name:       ${v.name}`, `Optional:   ${Boolean(v.optional)}`],
  secret: (v) => ['Secret (a volume populated by a Secret)', `SecretName: ${v.secretName}`, `Optional:   ${Boolean(v.optional)}`],
  hostPath: (v) => ['HostPath (bare host directory volume)', `Path:          ${v.path}`, `HostPathType:  ${v.type ?? ''}`],
};
function volumeLines(volumes: Json[] | undefined, pre = ''): string[] {
  if (!volumes?.length) return [];
  return [
    `${pre}Volumes:`,
    ...volumes.flatMap((v) => {
      const type = Object.keys(VOLUME_TYPES).find((t) => v[t]);
      const [title, ...rest] = type ? VOLUME_TYPES[type]!(v[type]) : ["EmptyDir (a temporary directory that shares a pod's lifetime)", 'Medium:     ', 'SizeLimit:  <unset>'];
      return [`${pre}  ${v.name}:`, `${pre}    Type:       ${title}`, ...rest.map((l) => `${pre}    ${l}`)];
    }),
  ];
}
/** Plantilla de Pod, como la enseña `describe` en los objetos que crean Pods. */
function templateLines(template: Json): string[] {
  return [
    'Pod Template:', `  Labels:  ${selectorText(template.metadata?.labels)}`, '  Containers:',
    ...(template.spec.containers as Json[]).flatMap((c) => [`   ${c.name}:`, `    Image:       ${c.image}`, ...containerTemplate(c, '    ', 13), ...containerConfig(c, '    ', 13)]),
    ...volumeLines(template.spec.volumes, '  '),
  ];
}
const phaseCount = (s: K8sState, o: Obj): string => {
  const phases = ownPods(s, o).map((p) => viewPod(s, p).phase);
  const n = (x: string) => phases.filter((p) => p === x).length;
  return `${n('Running')} Running / ${n('Pending')} Waiting / ${n('Succeeded')} Succeeded / ${n('Failed')} Failed`;
};

const DESCRIBE: Record<string, (s: K8sState, o: Obj) => string[]> = {
  Pod(s, o) {
    const rt = s.rt[o.metadata.uid]!;
    const v = viewPod(s, o);
    const node = s.nodes.find((n) => n.name === o.spec.nodeName);
    const owner = byUid(s, o.metadata.owner);
    const init = rt.containers.filter((c) => c.init);
    return [
      `${pad('Name')}${o.metadata.name}`, `${pad('Namespace')}${o.metadata.namespace}`, ...(o.spec.serviceAccountName ? [`${pad('Service Account')}${o.spec.serviceAccountName}`] : []), `${pad('Node')}${node ? `${node.name}/${node.ip}` : '<none>'}`,
      ...mapLines('Labels', o.metadata.labels), ...mapLines('Annotations', o.metadata.annotations), `${pad('Status')}${v.phase}`, `${pad('IP')}${rt.ip ?? ''}`,
      ...(owner ? [`${pad('Controlled By')}${owner.kind}/${owner.metadata.name}`] : []),
      ...(init.length ? ['Init Containers:', ...init.flatMap((c) => describeContainer(o, c))] : []),
      'Containers:', ...rt.containers.filter((c) => !c.init).flatMap((c) => describeContainer(o, c)),
      'Conditions:', '  Type              Status', `  PodScheduled      ${rt.scheduledAt === undefined && !rt.fixed ? 'False' : 'True'}`, `  Ready             ${podReady(s, o) ? 'True' : 'False'}`,
      ...volumeLines(o.spec.volumes), `${pad('QoS Class')}${qosOf(o)}`, `${pad('Node-Selectors')}${selectorText(o.spec.nodeSelector)}`, ...eventLines(s, o),
    ];
  },
  Deployment(s, o) {
    const r = rolloutStatus(s, o);
    const cur = currentRs(s, o);
    const old = replicaSetsOf(s, o).filter((x) => x !== cur && x.spec.replicas > 0);
    const rsText = (x: Obj) => `${x.metadata.name} (${podsOf(s, x).length}/${x.spec.replicas} replicas created)`;
    const w = 24;
    return [
      `${pad('Name', w)}${o.metadata.name}`, `${pad('Namespace', w)}${o.metadata.namespace}`, `${pad('CreationTimestamp', w)}${timestamp(o.metadata.created)}`,
      ...mapLines('Labels', o.metadata.labels, w), `${pad('Annotations', w)}${REVISION}: ${o.metadata.annotations?.[REVISION] ?? 1}`, `${pad('Selector', w)}${selectorText(o.spec.selector.matchLabels)}`,
      `${pad('Replicas', w)}${r.desired} desired | ${r.updated} updated | ${r.total} total | ${r.available} available | ${r.total - r.available} unavailable`,
      `${pad('StrategyType', w)}${o.spec.strategy?.type ?? 'RollingUpdate'}`, ...(o.spec.strategy?.type === 'Recreate' ? [] : [`RollingUpdateStrategy:  ${o.spec.strategy?.rollingUpdate?.maxUnavailable ?? '25%'} max unavailable, ${o.spec.strategy?.rollingUpdate?.maxSurge ?? '25%'} max surge`]),
      ...templateLines(o.spec.template),
      `OldReplicaSets:  ${old.length ? old.map(rsText).join(', ') : '<none>'}`, `NewReplicaSet:   ${cur ? rsText(cur) : '<none>'}`, ...eventLines(s, o),
    ];
  },
  Service(s, o) {
    const w = 26;
    const eps = endpointsOf(s, o).filter((e) => e.ready);
    return [
      `${pad('Name', w)}${o.metadata.name}`, `${pad('Namespace', w)}${o.metadata.namespace}`, ...mapLines('Labels', o.metadata.labels, w), ...mapLines('Annotations', o.metadata.annotations, w), `${pad('Selector', w)}${selectorText(o.spec.selector)}`, `${pad('Type', w)}${o.spec.type}`, `${pad('IP', w)}${o.spec.clusterIP}`,
      ...((o.spec.ports ?? []) as Json[]).flatMap((p) => [`${pad('Port', w)}${p.name ?? '<unset>'}  ${p.port}/${p.protocol}`, `${pad('TargetPort', w)}${p.targetPort}/${p.protocol}`, ...(p.nodePort ? [`${pad('NodePort', w)}${p.name ?? '<unset>'}  ${p.nodePort}/${p.protocol}`] : []), `${pad('Endpoints', w)}${eps.map((e) => `${e.ip}:${p.targetPort}`).join(',')}`]),
      `${pad('Session Affinity', w)}${o.spec.sessionAffinity ?? 'None'}`, ...eventLines(s, o),
    ];
  },
  ConfigMap: (s, o) => [`${pad('Name', 14)}${o.metadata.name}`, `${pad('Namespace', 14)}${o.metadata.namespace}`, ...mapLines('Labels', o.metadata.labels, 14), '', 'Data', '====', ...Object.entries(o.data ?? {}).flatMap(([k, v]) => [`${k}:`, '----', ...v.replace(/\n$/, '').split('\n'), '']), ...eventLines(s, o)],
  Secret: (_s, o) => [`${pad('Name', 14)}${o.metadata.name}`, `${pad('Namespace', 14)}${o.metadata.namespace}`, ...mapLines('Labels', o.metadata.labels, 14), '', `Type:  ${o.type ?? 'Opaque'}`, '', 'Data', '====', ...Object.entries(o.data ?? {}).map(([k, v]) => `${k}:  ${atob(v).length} bytes`)],
  Namespace: (_s, o) => [`${pad('Name', 14)}${o.metadata.name}`, ...mapLines('Labels', o.metadata.labels, 14), ...mapLines('Annotations', o.metadata.annotations, 14), `${pad('Status', 14)}Active`, '', 'No resource quota.', '', 'No LimitRange resource.'],
  Node(s, o) {
    const n = s.nodes.find((x) => x.name === o.metadata.name)!;
    const u = nodeUsage(s, n.name);
    const mi = (b: number) => `${Math.round(b / 1024 ** 2)}Mi`;
    return [
      `${pad('Name', 20)}${n.name}`, `${pad('Roles', 20)}${n.roles.join(',') || '<none>'}`, ...mapLines('Labels', n.labels, 20), `${pad('Taints', 20)}${nodeTaints(n).map((t) => `${t.key}${t.value ? `=${t.value}` : ''}:${t.effect}`).join(', ') || '<none>'}`, `${pad('Unschedulable', 20)}${Boolean(n.unschedulable)}`, 'Conditions:', '  Type    Status  Reason', '  Ready   True    KubeletReady', 'Capacity:', `  cpu:     ${n.cpu}`, `  memory:  ${n.memory}`,
      `Non-terminated Pods:  (${u.pods.length} in total)`, ...formatTable(['  Namespace', 'Name'], u.pods.map((p) => [`  ${p.metadata.namespace}`, p.metadata.name])),
      'Allocated resources:', ...formatTable(['  Resource', 'Requests'], [['  cpu', `${Math.round(u.cpu * 1000)}m (${Math.round((u.cpu / quantity(n.cpu)!) * 100)}%)`], ['  memory', `${mi(u.memory)} (${Math.round((u.memory / quantity(n.memory)!) * 100)}%)`]]),
    ];
  },
  StatefulSet(s, o) {
    const m = memberStatus(s, o);
    const claims = (o.spec.volumeClaimTemplates ?? []) as Json[];
    return [
      `${pad('Name')}${o.metadata.name}`, `${pad('Namespace')}${o.metadata.namespace}`, `${pad('CreationTimestamp', 20)}${timestamp(o.metadata.created)}`, `${pad('Selector')}${selectorText(o.spec.selector.matchLabels)}`, ...mapLines('Labels', o.metadata.labels), ...mapLines('Annotations', o.metadata.annotations),
      `${pad('Replicas')}${m.desired} desired | ${m.total} total`, `${pad('Update Strategy')}${o.spec.updateStrategy?.type ?? 'RollingUpdate'}`, `${pad('Pods Status')}${phaseCount(s, o)}`, ...templateLines(o.spec.template),
      claims.length ? 'Volume Claims:' : 'Volume Claims:  <none>', ...claims.flatMap((t) => [`  Name:          ${t.metadata.name}`, `  StorageClass:  ${t.spec.storageClassName ?? ''}`, `  Capacity:      ${t.spec.resources.requests.storage}`, `  Access Modes:  [${t.spec.accessModes.join(' ')}]`]), ...eventLines(s, o),
    ];
  },
  DaemonSet(s, o) {
    const m = memberStatus(s, o);
    return [
      `${pad('Name', 16)}${o.metadata.name}`, `${pad('Namespace', 16)}${o.metadata.namespace}`, `${pad('Selector', 16)}${selectorText(o.spec.selector.matchLabels)}`, `${pad('Node-Selector', 16)}${selectorText(o.spec.template.spec.nodeSelector)}`, ...mapLines('Labels', o.metadata.labels, 16), ...mapLines('Annotations', o.metadata.annotations, 16),
      `Desired Number of Nodes Scheduled: ${m.desired}`, `Current Number of Nodes Scheduled: ${m.total}`, `Number of Nodes Scheduled with Up-to-date Pods: ${m.updated}`, `Number of Nodes Scheduled with Available Pods: ${m.ready}`, `${pad('Pods Status', 14)}${phaseCount(s, o)}`, ...templateLines(o.spec.template), ...eventLines(s, o),
    ];
  },
  Job(s, o) {
    const j = jobStatus(s, o);
    const owner = byUid(s, o.metadata.owner);
    return [
      `${pad('Name')}${o.metadata.name}`, `${pad('Namespace')}${o.metadata.namespace}`, `${pad('Selector')}batch.kubernetes.io/controller-uid=${o.metadata.uid}`, ...mapLines('Labels', o.metadata.labels), ...mapLines('Annotations', o.metadata.annotations), ...(owner ? [`${pad('Controlled By')}${owner.kind}/${owner.metadata.name}`] : []),
      `${pad('Parallelism')}${o.spec.parallelism ?? 1}`, `${pad('Completions')}${o.spec.completions ?? 1}`, `${pad('Backoff Limit')}${o.spec.backoffLimit ?? 6}`, `${pad('Start Time')}${timestamp(j.rt.start)}`, ...(j.rt.outcome === 'Complete' ? [`${pad('Completed At')}${timestamp(j.rt.end!)}`, `${pad('Duration')}${jobDuration(s, o)}`] : []),
      `${pad('Pods Statuses')}${j.active} Active / ${j.succeeded} Succeeded / ${j.failed} Failed`, ...templateLines(o.spec.template), ...eventLines(s, o),
    ];
  },
  CronJob(s, o) {
    const last = lastSchedule(s, o);
    const w = 31;
    return [
      `${pad('Name', w)}${o.metadata.name}`, `${pad('Namespace', w)}${o.metadata.namespace}`, ...mapLines('Labels', o.metadata.labels, w), ...mapLines('Annotations', o.metadata.annotations, w), `${pad('Schedule', w)}${o.spec.schedule}`, `${pad('Time Zone', w)}${o.spec.timeZone ?? '<unset>'}`, `${pad('Concurrency Policy', w)}${o.spec.concurrencyPolicy ?? 'Allow'}`, `${pad('Suspend', w)}${o.spec.suspend ? 'True' : 'False'}`,
      `${pad('Successful Job History Limit', w)}${o.spec.successfulJobsHistoryLimit ?? 3}`, `${pad('Failed Job History Limit', w)}${o.spec.failedJobsHistoryLimit ?? 1}`, ...templateLines(o.spec.jobTemplate.spec.template), `${pad('Last Schedule Time', w)}${last === undefined ? '<unset>' : timestamp(last)}`, `${pad('Active Jobs', w)}${activeJobs(s, o).map((j) => j.metadata.name).join(', ') || '<none>'}`, ...eventLines(s, o),
    ];
  },
  PersistentVolumeClaim(s, o) {
    const pv = volumeOf(s, o);
    const pods = list(s, 'Pod', o.metadata.namespace).filter((p) => claimNames(p).includes(o.metadata.name)).map((p) => p.metadata.name);
    const w = 15;
    return [
      `${pad('Name', w)}${o.metadata.name}`, `${pad('Namespace', w)}${o.metadata.namespace}`, `${pad('StorageClass', w)}${o.spec.storageClassName ?? ''}`, `${pad('Status', w)}${o.metadata.deleting ? `Terminating (in use by ${usersOf(s, o).length} pod)` : claimStatus(s, o)}`, `${pad('Volume', w)}${o.spec.volumeName ?? ''}`, ...mapLines('Labels', o.metadata.labels, w), ...mapLines('Annotations', o.metadata.annotations, w), `${pad('Finalizers', w)}[kubernetes.io/pvc-protection]`,
      `${pad('Capacity', w)}${pv?.spec.capacity.storage ?? ''}`, `${pad('Access Modes', w)}${pv ? modesText(pv.spec.accessModes) : ''}`, `${pad('VolumeMode', w)}${o.spec.volumeMode ?? 'Filesystem'}`, ...(pods.length ? pods.map((p, i) => `${i ? ' '.repeat(w) : pad('Used By', w)}${p}`) : [`${pad('Used By', w)}<none>`]), ...eventLines(s, o),
    ];
  },
  PersistentVolume(s, o) {
    const w = 17;
    return [
      `${pad('Name', w)}${o.metadata.name}`, ...mapLines('Labels', o.metadata.labels, w), ...mapLines('Annotations', o.metadata.annotations, w), `${pad('StorageClass', w)}${o.spec.storageClassName ?? ''}`, `${pad('Status', w)}${volumePhase(s, o)}`, `${pad('Claim', w)}${o.spec.claimRef ? `${o.spec.claimRef.namespace}/${o.spec.claimRef.name}` : ''}`, `${pad('Reclaim Policy', w)}${o.spec.persistentVolumeReclaimPolicy ?? 'Retain'}`, `${pad('Access Modes', w)}${modesText(o.spec.accessModes)}`, `${pad('VolumeMode', w)}${o.spec.volumeMode ?? 'Filesystem'}`, `${pad('Capacity', w)}${o.spec.capacity?.storage ?? ''}`,
      ...eventLines(s, o),
    ];
  },
  StorageClass: (s, o) => [`${pad('Name', 23)}${o.metadata.name}`, `${pad('IsDefaultClass', 23)}${isDefaultClass(o) ? 'Yes' : 'No'}`, `${pad('Provisioner', 23)}${o.provisioner}`, `${pad('Parameters', 23)}<none>`, `${pad('AllowVolumeExpansion', 23)}${o.allowVolumeExpansion ? 'True' : '<unset>'}`, `${pad('ReclaimPolicy', 23)}${o.reclaimPolicy ?? 'Delete'}`, `${pad('VolumeBindingMode', 23)}${o.volumeBindingMode ?? 'Immediate'}`, ...eventLines(s, o)],
  ReplicaSet(s, o) {
    const pods = podsOf(s, o);
    return [`${pad('Name', 14)}${o.metadata.name}`, `${pad('Namespace', 14)}${o.metadata.namespace}`, `${pad('Selector', 14)}${selectorText(o.spec.selector.matchLabels)}`, ...mapLines('Labels', o.metadata.labels, 14), `${pad('Controlled By', 15)}Deployment/${byUid(s, o.metadata.owner)?.metadata.name ?? '<none>'}`, `${pad('Replicas', 14)}${pods.length} current / ${o.spec.replicas} desired`, ...eventLines(s, o)];
  },
  EndpointSlice: (_s, o) => [`${pad('Name', 14)}${o.metadata.name}`, `${pad('Namespace', 14)}${o.metadata.namespace}`, ...mapLines('Labels', o.metadata.labels, 14), 'AddressType:  IPv4', `Ports:        ${(o.ports as Json[]).map((p) => p.port).join(', ')}`, 'Endpoints:', ...(o.endpoints as Json[]).flatMap((e) => [`  - Addresses:  ${e.addresses[0]}`, `    Conditions:`, `      Ready:    ${e.conditions.ready}`, `    TargetRef:  Pod/${e.targetRef.name}`])],
};

export function describe(s: K8sState, o: Obj): string[] {
  const fn = EXTRA[o.kind]?.describe ?? DESCRIBE[o.kind];
  return fn ? fn(s, o) : [`Name:  ${o.metadata.name}`];
}

/** Coincide con la imagen pedida, ignorando `docker.io/library` y `:latest`. */
export function sameImage(a: string, b: string): boolean {
  if (!a.includes('@sha256:')) return normalizeImage(a) === normalizeImage(b);
  const [x, y] = [findImage(a), findImage(b)];
  return Boolean(x && y) && digestOf(x!) === digestOf(y!);
}
