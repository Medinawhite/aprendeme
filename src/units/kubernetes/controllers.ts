/** Controladores (kubernetes-spec §4.5): acercan lo que hay a lo declarado. Se ejecutan tras cada comando y con cada segundo del reloj. */
import { nextInt } from '@core/sim';
import { applications } from './gitops';
import { builds, imageTriggers } from './openshift';
import { databases, olm, pipelines } from './operators';
import { spawnPod, stepPod } from './kubelet';
import { podFinished, podReady } from './net';
import { autoscalers, placementReason, placementScore } from './scaling';
import { claims, provisionPending, volumesForScheduling } from './storage';
import { REVISION } from './viewkit';
import { cronJobs, daemonSets, jobs, selectsNode, statefulSets, untolerated } from './workloads';
import { addObj, byUid, clone, find, list, matches, ownedBy, quantity, record, removeObj, templateHash, type Json, type K8sState, type Obj } from './state';

export const HASH = 'pod-template-hash';

/** `25%` o un número, sobre el total de réplicas. */
function amount(v: Json, total: number, round: (n: number) => number): number {
  const text = String(v ?? '25%');
  return text.endsWith('%') ? round((Number(text.slice(0, -1)) / 100) * total) : Number(text);
}

export const revisionOf = (rs: Obj): number => Number(rs.metadata.annotations?.[REVISION] ?? 0);
export const replicaSetsOf = (s: K8sState, d: Obj): Obj[] => ownedBy(s, d.metadata.uid, 'ReplicaSet').sort((a, b) => revisionOf(a) - revisionOf(b));
export const currentRs = (s: K8sState, d: Obj): Obj | undefined => {
  const hash = templateHash(d.spec.template);
  return ownedBy(s, d.metadata.uid, 'ReplicaSet').find((r) => r.metadata.labels?.[HASH] === hash);
};
export const podsOf = (s: K8sState, rs: Obj): Obj[] => ownedBy(s, rs.metadata.uid, 'Pod');

export interface RolloutStatus {
  desired: number;
  /** Pods de la última versión. */
  updated: number;
  total: number;
  available: number;
  updatedAvailable: number;
  complete: boolean;
}
export function rolloutStatus(s: K8sState, d: Obj): RolloutStatus {
  const desired = d.spec.replicas ?? 1;
  const cur = currentRs(s, d);
  const updatedPods = cur ? podsOf(s, cur) : [];
  const all = replicaSetsOf(s, d).flatMap((r) => podsOf(s, r));
  const available = all.filter((p) => podReady(s, p)).length;
  const updatedAvailable = updatedPods.filter((p) => podReady(s, p)).length;
  return { desired, updated: updatedPods.length, total: all.length, available, updatedAvailable, complete: Boolean(cur) && updatedPods.length === desired && all.length === desired && updatedAvailable === desired };
}

function scaleRs(s: K8sState, d: Obj, rs: Obj, n: number): boolean {
  const from = rs.spec.replicas as number;
  if (from === n) return false;
  rs.spec.replicas = n;
  record(s, d, 'Normal', 'ScalingReplicaSet', `Scaled ${n > from ? 'up' : 'down'} replica set ${rs.metadata.name} from ${from} to ${n}`, 'deployment-controller');
  return true;
}

function deployments(s: K8sState): boolean {
  let changed = false;
  for (const d of list(s, 'Deployment')) {
    const desired = (d.spec.replicas ??= 1) as number;
    // Espera a que un ImageStream le dé la imagen.
    if ((d.spec.template.spec.containers as Json[]).some((c) => !String(c.image).trim())) continue;
    const sets = replicaSetsOf(s, d);
    let cur = currentRs(s, d);
    const lastRev = Math.max(0, ...sets.map(revisionOf));
    if (!cur) {
      const hash = templateHash(d.spec.template);
      const labels = { ...(d.spec.template.metadata?.labels ?? {}), [HASH]: hash };
      cur = addObj(s, {
        apiVersion: 'apps/v1',
        kind: 'ReplicaSet',
        metadata: { name: `${d.metadata.name}-${hash}`, namespace: d.metadata.namespace!, labels, annotations: { [REVISION]: String(lastRev + 1) }, owner: d.metadata.uid },
        spec: {
          replicas: 0,
          selector: { matchLabels: { ...d.spec.selector.matchLabels, [HASH]: hash } },
          template: { ...clone(d.spec.template), metadata: { ...clone(d.spec.template.metadata), labels } },
        },
      });
      changed = true;
    } else if (revisionOf(cur) < lastRev) {
      // Volver a una plantilla anterior reutiliza su ReplicaSet, que pasa a ser la última revisión.
      cur.metadata.annotations = { ...cur.metadata.annotations, [REVISION]: String(lastRev + 1) };
      changed = true;
    }
    d.metadata.annotations = { ...d.metadata.annotations, [REVISION]: String(revisionOf(cur)) };
    if (d.spec.paused) continue;

    const old = sets.filter((r) => r !== cur && r.spec.replicas > 0);
    const recreate = d.spec.strategy?.type === 'Recreate';
    if (recreate) {
      for (const r of old) changed = scaleRs(s, d, r, 0) || changed;
      if (!old.some((r) => podsOf(s, r).length)) changed = scaleRs(s, d, cur, desired) || changed;
      continue;
    }
    const surge = amount(d.spec.strategy?.rollingUpdate?.maxSurge, desired, Math.ceil);
    const unavailable = amount(d.spec.strategy?.rollingUpdate?.maxUnavailable, desired, Math.floor);
    if (!old.length) {
      changed = scaleRs(s, d, cur, desired) || changed;
      continue;
    }
    const totalSpec = [cur, ...old].reduce((n, r) => n + r.spec.replicas, 0);
    const room = Math.max(0, desired + surge - totalSpec);
    const up = Math.min(desired, cur.spec.replicas + room);
    if (up > cur.spec.replicas) changed = scaleRs(s, d, cur, up) || changed;
    else if (cur.spec.replicas > desired) changed = scaleRs(s, d, cur, desired) || changed;

    const readyIn = (r: Obj) => podsOf(s, r).filter((p) => podReady(s, p)).length;
    let spare = [cur, ...old].reduce((n, r) => n + readyIn(r), 0) - (desired - unavailable);
    for (const r of old) {
      // Los Pods viejos que no funcionan se retiran antes: no aportan disponibilidad.
      const broken = r.spec.replicas - readyIn(r);
      const cut = Math.min(r.spec.replicas, broken + Math.max(0, Math.min(readyIn(r), spare)));
      spare -= Math.max(0, cut - broken);
      if (cut > 0) changed = scaleRs(s, d, r, r.spec.replicas - cut) || changed;
    }
  }
  return changed;
}

function replicaSets(s: K8sState): boolean {
  let changed = false;
  for (const rs of list(s, 'ReplicaSet')) {
    const sel = rs.spec.selector.matchLabels as Record<string, string>;
    // Un Pod al que le cambian la label deja de ser suyo, aunque siga corriendo.
    for (const p of podsOf(s, rs)) if (!matches(p.metadata.labels, sel)) delete p.metadata.owner;
    for (const p of list(s, 'Pod', rs.metadata.namespace)) if (!p.metadata.owner && matches(p.metadata.labels, sel)) p.metadata.owner = rs.metadata.uid;
    const pods = podsOf(s, rs);
    const diff = (rs.spec.replicas ?? 1) - pods.length;
    if (diff > 0) {
      for (let i = 0; i < diff; i++) {
        const pod = spawnPod(s, rs, { prefix: `${rs.metadata.name}-`, labels: clone(rs.spec.template.metadata?.labels), annotations: clone(rs.spec.template.metadata?.annotations), spec: clone(rs.spec.template.spec) }, 'replicaset-controller');
        if (!pod) break;
        record(s, rs, 'Normal', 'SuccessfulCreate', `Created pod: ${pod.metadata.name}`, 'replicaset-controller');
        changed = true;
      }
    } else if (diff < 0) {
      const order = [...pods].sort((a, b) => Number(podReady(s, a)) - Number(podReady(s, b)) || b.metadata.created - a.metadata.created);
      for (const p of order.slice(0, -diff)) {
        record(s, rs, 'Normal', 'SuccessfulDelete', `Deleted pod: ${p.metadata.name}`, 'replicaset-controller');
        removeObj(s, p);
      }
      changed = true;
    }
  }
  return changed;
}

// ------------------------------------------------------------------ scheduler

const sum = (pod: Obj, what: 'cpu' | 'memory'): number => (pod.spec.containers as Json[]).reduce((n, c) => n + (quantity(c.resources?.requests?.[what] ?? c.resources?.limits?.[what]) ?? 0), 0);

export function nodeUsage(s: K8sState, node: string): { cpu: number; memory: number; pods: Obj[] } {
  const pods = list(s, 'Pod').filter((p) => p.spec.nodeName === node && !podFinished(s, p));
  return { cpu: pods.reduce((n, p) => n + sum(p, 'cpu'), 0), memory: pods.reduce((n, p) => n + sum(p, 'memory'), 0), pods };
}

function unschedulable(s: K8sState, pod: Obj, message: string): false {
  if (!s.clusterEvents.some((e) => e.uid === pod.metadata.uid && e.message === message)) record(s, pod, 'Warning', 'FailedScheduling', message, 'default-scheduler');
  return false;
}

function schedule(s: K8sState, pod: Obj): boolean {
  const total = s.nodes.length;
  const tail = `preemption: 0/${total} nodes are available: ${total} Preemption is not helpful for scheduling.`;
  const volumes = volumesForScheduling(s, pod);
  if (volumes.error) return unschedulable(s, pod, `0/${total} nodes are available: ${volumes.error}. ${tail}`);
  const why = new Map<string, number>();
  const pin = s.rt[pod.metadata.uid]!.pin;
  const fits = s.nodes.filter((n) => {
    if (pin && n.name !== pin) {
      why.set("node(s) didn't satisfy plugin(s) [NodeAffinity]", total - 1);
      return false;
    }
    const reasons: string[] = [];
    const taint = untolerated(pod.spec, n);
    const place = placementReason(s, pod, n);
    if (n.unschedulable && !pin) reasons.push('node(s) were unschedulable');
    else if (taint) reasons.push(`node(s) had untolerated taint(s)`);
    else if (!selectsNode(pod.spec, n)) reasons.push("node(s) didn't match Pod's node affinity/selector");
    else if (place) reasons.push(place);
    else if (volumes.nodes.some((x) => x !== n.name)) reasons.push("node(s) didn't match PersistentVolume's node affinity");
    else {
      const used = nodeUsage(s, n.name);
      if (used.cpu + sum(pod, 'cpu') > quantity(n.cpu)!) reasons.push('Insufficient cpu');
      if (used.memory + sum(pod, 'memory') > quantity(n.memory)!) reasons.push('Insufficient memory');
    }
    for (const r of reasons) why.set(r, (why.get(r) ?? 0) + 1);
    return !reasons.length;
  });
  if (!fits.length) {
    const detail = [...why].map(([r, n]) => `${n} ${r}`).join(', ');
    return unschedulable(s, pod, `0/${total} nodes are available: ${detail}. no new claims to deallocate, ${tail}`);
  }
  const best = fits.map((n) => ({ n, score: placementScore(s, pod, n), count: nodeUsage(s, n.name).pods.filter((p) => !s.rt[p.metadata.uid]?.fixed).length })).sort((a, b) => b.score - a.score || a.count - b.count)[0]!.n;
  // Los discos que esperaban a su primer Pod se crean ahora, en el nodo elegido.
  if (!provisionPending(s, volumes.pending, best.name)) return false;
  pod.spec.nodeName = best.name;
  const rt = s.rt[pod.metadata.uid]!;
  rt.scheduledAt = s.clock;
  rt.ip = `${s.cluster.net.pod}.${s.nodes.indexOf(best)}.${5 + (s.ipCount++ % 240)}`;
  record(s, pod, 'Normal', 'Scheduled', `Successfully assigned ${pod.metadata.namespace}/${pod.metadata.name} to ${best.name}`, 'default-scheduler');
  return true;
}

function scheduler(s: K8sState): boolean {
  let changed = false;
  for (const p of list(s, 'Pod')) if (s.rt[p.metadata.uid]!.scheduledAt === undefined && !s.rt[p.metadata.uid]!.fixed) changed = schedule(s, p) || changed;
  return changed;
}

/** Pone a un Service lo que asigna el clúster: IP interna y NodePort. */
export function defaultService(s: K8sState, svc: Obj): void {
  svc.spec.type ??= 'ClusterIP';
  if (!svc.spec.clusterIP && svc.spec.type !== 'ExternalName') svc.spec.clusterIP = `${s.cluster.net.service}.${nextInt(s.rng, 1, 250)}.${nextInt(s.rng, 2, 250)}`;
  for (const p of (svc.spec.ports ?? []) as Json[]) {
    p.protocol ??= 'TCP';
    p.targetPort ??= p.port;
    if (['NodePort', 'LoadBalancer'].includes(svc.spec.type)) {
      while (!p.nodePort || list(s, 'Service').some((x) => x !== svc && ((x.spec.ports ?? []) as Json[]).some((y) => y.nodePort === p.nodePort))) p.nodePort = nextInt(s.rng, 30000, 32767);
    } else delete p.nodePort;
  }
}

/** Repite los controladores hasta que nadie cambia nada, sin mover el reloj. */
export function settle(s: K8sState): void {
  for (let i = 0; i < 50; i++) {
    const a = deployments(s);
    const b = replicaSets(s);
    const rest = [builds, imageTriggers, databases, statefulSets, daemonSets, jobs, claims, scheduler].map((step) => step(s));
    if (!a && !b && !rest.some(Boolean)) return;
  }
  throw new Error('simulador: los controladores no convergen');
}

export function advance(s: K8sState, seconds: number): void {
  for (let i = 0; i < seconds; i++) {
    s.clock++;
    for (const p of list(s, 'Pod')) stepPod(s, p);
    cronJobs(s);
    autoscalers(s);
    applications(s);
    olm(s);
    pipelines(s);
    settle(s);
  }
}

/** Adelanta el reloj hasta que se cumple algo, como mucho `max` segundos. */
export function advanceUntil(s: K8sState, done: () => boolean, max: number): boolean {
  for (let i = 0; i <= max; i++) {
    if (done()) return true;
    if (i < max) advance(s, 1);
  }
  return false;
}

/** Deployment al que pertenece un Pod, si lo hay. */
export const deploymentOf = (s: K8sState, pod: Obj): Obj | undefined => byUid(s, byUid(s, pod.metadata.owner)?.metadata.owner);

/** Plantilla de una revisión, sin la label que añade el controlador. */
export function templateOf(rs: Obj): Json {
  const t = clone(rs.spec.template);
  delete t.metadata.labels[HASH];
  return t;
}
export const findDeployment = (s: K8sState, ns: string, name: string): Obj | undefined => find(s, 'Deployment', ns, name);
