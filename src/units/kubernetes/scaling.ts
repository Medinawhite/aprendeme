/** Escalado y reparto (kubernetes-spec §4.5): HPA, affinity, reparto entre nodos y PodDisruptionBudget. */
import { currentRs, podsOf } from './controllers';
import type { NodeDef } from './data';
import { podReady } from './net';
import { selectorMatches } from './security';
import { find, list, quantity, record, recordEvery, type Json, type K8sState, type Obj } from './state';
import type { KindView } from './viewkit';
import { eventLines, headLines, pad, since } from './viewkit';
import { ownPods } from './workloads';

// ------------------------------------------------------------------ HPA

export interface HpaRt {
  /** Último porcentaje medido. Sin medir, `undefined`. */
  usage?: number;
  recent: { at: number; n: number }[];
}

const target = (s: K8sState, hpa: Obj): Obj | undefined => find(s, hpa.spec.scaleTargetRef.kind, hpa.metadata.namespace, hpa.spec.scaleTargetRef.name);
const podsFor = (s: K8sState, o: Obj): Obj[] => {
  const rs = o.kind === 'Deployment' ? currentRs(s, o) : undefined;
  return o.kind === 'Deployment' ? (rs ? podsOf(s, rs) : []) : ownPods(s, o);
};
const cpuGoal = (hpa: Obj): number | undefined => ((hpa.spec.metrics ?? []) as Json[]).find((m) => m.resource?.name === 'cpu')?.resource.target.averageUtilization;

/** Uso de CPU por Pod, en % de su request: la carga total se reparte entre los que están listos. */
export function cpuUsage(s: K8sState, o: Obj): number | undefined {
  const load = s.load[`${o.metadata.namespace}/${o.metadata.name}`];
  const ready = podsFor(s, o).filter((p) => podReady(s, p)).length;
  return ready ? Math.round((load ?? 5 * ready) / ready) : undefined;
}

const SYNC = 15;
const STABLE = 300;

export function autoscalers(s: K8sState): void {
  if (s.clock % SYNC) return;
  for (const hpa of list(s, 'HorizontalPodAutoscaler')) {
    const rt = (s.hpa[hpa.metadata.uid] ??= { recent: [] });
    const o = target(s, hpa);
    const from = 'horizontal-pod-autoscaler';
    if (!o) {
      recordEvery(s, hpa, 'Warning', 'FailedGetScale', `${hpa.spec.scaleTargetRef.kind.toLowerCase()}s.apps "${hpa.spec.scaleTargetRef.name}" not found`, from);
      continue;
    }
    const bare = (o.spec.template.spec.containers as Json[]).find((c) => quantity(c.resources?.requests?.cpu ?? c.resources?.limits?.cpu) === undefined);
    const usage = cpuUsage(s, o);
    if (bare || usage === undefined) {
      delete rt.usage;
      const pod = podsFor(s, o)[0];
      if (bare && pod) recordEvery(s, hpa, 'Warning', 'FailedGetResourceMetric', `failed to get cpu utilization: missing request for cpu in container ${bare.name} of Pod ${pod.metadata.name}`, from);
      continue;
    }
    rt.usage = usage;
    const now = o.spec.replicas as number;
    const min = (hpa.spec.minReplicas ?? 1) as number;
    const max = hpa.spec.maxReplicas as number;
    const ratio = usage / (cpuGoal(hpa) ?? 80);
    const ready = podsFor(s, o).filter((p) => podReady(s, p)).length;
    // Dentro del 10 % de margen no se mueve.
    const wanted = Math.abs(1 - ratio) <= 0.1 ? now : Math.ceil(ready * ratio - 1e-9);
    rt.recent = [...rt.recent.filter((r) => s.clock - r.at < STABLE), { at: s.clock, n: wanted }];
    // Crece deprisa, pero con tope por vuelta; para encoger espera a que la bajada dure 5 minutos.
    const next = Math.min(max, Math.max(min, wanted > now ? Math.min(wanted, Math.max(now * 2, now + 4)) : Math.max(...rt.recent.map((r) => Math.min(r.n, now)))));
    if (next === now) continue;
    o.spec.replicas = next;
    record(s, hpa, 'Normal', 'SuccessfulRescale', `New size: ${next}; reason: ${next > now ? (now < min ? 'Current number of replicas below Spec.MinReplicas' : 'cpu resource utilization (percentage of request) above target') : 'All metrics below target'}`, from);
  }
}

// ------------------------------------------------------------------ affinity y reparto

const onNode = (s: K8sState, value: string, key: string): Obj[] => list(s, 'Pod').filter((p) => p.spec.nodeName && s.nodes.find((n) => n.name === p.spec.nodeName)?.labels[key] === value);
function termHits(s: K8sState, pod: Obj, term: Json, n: NodeDef): boolean {
  const zone = n.labels[term.topologyKey];
  const spaces = (term.namespaces ?? [pod.metadata.namespace]) as string[];
  return zone !== undefined && onNode(s, zone, term.topologyKey).some((p) => p !== pod && spaces.includes(p.metadata.namespace!) && selectorMatches(term.labelSelector, p.metadata.labels));
}
const nodeTerm = (term: Json, n: NodeDef): boolean => selectorMatches({ matchExpressions: term.matchExpressions ?? [] }, n.labels);

/** Motivo por el que un nodo no vale, por affinity o reparto. */
export function placementReason(s: K8sState, pod: Obj, n: NodeDef): string | undefined {
  const a = pod.spec.affinity ?? {};
  const need = a.nodeAffinity?.requiredDuringSchedulingIgnoredDuringExecution?.nodeSelectorTerms as Json[] | undefined;
  if (need && !need.some((t) => nodeTerm(t, n))) return "node(s) didn't match Pod's node affinity/selector";
  for (const t of (a.podAffinity?.requiredDuringSchedulingIgnoredDuringExecution ?? []) as Json[]) if (!termHits(s, pod, t, n)) return "node(s) didn't match pod affinity rules";
  for (const t of (a.podAntiAffinity?.requiredDuringSchedulingIgnoredDuringExecution ?? []) as Json[]) if (termHits(s, pod, t, n)) return "node(s) didn't match pod anti-affinity rules";
  for (const t of (pod.spec.topologySpreadConstraints ?? []) as Json[]) {
    if (t.whenUnsatisfiable === 'ScheduleAnyway') continue;
    const count = (v: string) => onNode(s, v, t.topologyKey).filter((p) => p !== pod && p.metadata.namespace === pod.metadata.namespace && selectorMatches(t.labelSelector, p.metadata.labels)).length;
    const zones = [...new Set(s.nodes.filter((x) => !x.unschedulable && !x.taints.length).map((x) => x.labels[t.topologyKey]).filter((x): x is string => Boolean(x)))];
    const mine = n.labels[t.topologyKey];
    if (mine === undefined || count(mine) + 1 - Math.min(...zones.map(count)) > (t.maxSkew ?? 1)) return "node(s) didn't match pod topology spread constraints";
  }
  return undefined;
}

/** Puntos de las preferencias: las `preferred…` empujan, pero no obligan. */
export function placementScore(s: K8sState, pod: Obj, n: NodeDef): number {
  const a = pod.spec.affinity ?? {};
  const sum = (items: Json[] | undefined, hit: (x: Json) => boolean) => (items ?? []).reduce((t, x) => t + (hit(x) ? Number(x.weight ?? 1) : 0), 0);
  const key = 'preferredDuringSchedulingIgnoredDuringExecution';
  return sum(a.nodeAffinity?.[key], (x) => nodeTerm(x.preference, n)) + sum(a.podAffinity?.[key], (x) => termHits(s, pod, x.podAffinityTerm, n)) - sum(a.podAntiAffinity?.[key], (x) => termHits(s, pod, x.podAffinityTerm, n));
}

// ------------------------------------------------------------------ PodDisruptionBudget

const portion = (v: Json, total: number): number => (String(v).endsWith('%') ? Math.ceil((Number(String(v).slice(0, -1)) / 100) * total) : Number(v));

export function budget(s: K8sState, pdb: Obj): { expected: number; healthy: number; desired: number; allowed: number } {
  const pods = list(s, 'Pod', pdb.metadata.namespace).filter((p) => selectorMatches(pdb.spec.selector, p.metadata.labels));
  const healthy = pods.filter((p) => podReady(s, p)).length;
  const expected = pods.length;
  const desired = pdb.spec.minAvailable !== undefined ? portion(pdb.spec.minAvailable, expected) : Math.max(0, expected - portion(pdb.spec.maxUnavailable ?? 1, expected));
  return { expected, healthy, desired, allowed: Math.max(0, healthy - desired) };
}
/** PDB que impide desalojar un Pod ahora mismo. */
export const blockedBy = (s: K8sState, pod: Obj): Obj | undefined => list(s, 'PodDisruptionBudget', pod.metadata.namespace).find((b) => selectorMatches(b.spec.selector, pod.metadata.labels) && podReady(s, pod) && budget(s, b).allowed < 1);

// ------------------------------------------------------------------ tablas

const reference = (o: Obj): string => `${o.spec.scaleTargetRef.kind}/${o.spec.scaleTargetRef.name}`;
const metricsText = (s: K8sState, o: Obj): string => {
  const u = s.hpa[o.metadata.uid]?.usage;
  return `cpu: ${u === undefined ? '<unknown>' : `${u}%`}/${cpuGoal(o) ?? 80}%`;
};
const replicasOf = (s: K8sState, o: Obj): number => target(s, o)?.spec.replicas ?? 0;

export const scalingViews: Record<string, KindView> = {
  HorizontalPodAutoscaler: {
    head: ['NAME', 'REFERENCE', 'TARGETS', 'MINPODS', 'MAXPODS', 'REPLICAS', 'AGE'],
    row: (s, o) => [o.metadata.name, reference(o), metricsText(s, o), String(o.spec.minReplicas ?? 1), String(o.spec.maxReplicas), s.hpa[o.metadata.uid] ? String(replicasOf(s, o)) : '0', since(s, o)],
    status: (s, o) => ({ currentReplicas: replicasOf(s, o), desiredReplicas: replicasOf(s, o), ...(s.hpa[o.metadata.uid]?.usage === undefined ? {} : { currentMetrics: [{ type: 'Resource', resource: { name: 'cpu', current: { averageUtilization: s.hpa[o.metadata.uid]!.usage } } }] }) }),
    describe: (s, o) => [...headLines(o, 56), `${pad('Reference', 56)}${reference(o)}`, `${pad('Metrics', 56)}( current / target )`, `${pad('  resource cpu on pods  (as a percentage of request)', 56)}${metricsText(s, o).replace('cpu: ', '').replace('/', ' / ')}`, `${pad('Min replicas', 56)}${o.spec.minReplicas ?? 1}`, `${pad('Max replicas', 56)}${o.spec.maxReplicas}`, `${pad(`${o.spec.scaleTargetRef.kind} pods`, 56)}${replicasOf(s, o)} current / ${replicasOf(s, o)} desired`, ...eventLines(s, o)],
  },
  PodDisruptionBudget: {
    head: ['NAME', 'MIN AVAILABLE', 'MAX UNAVAILABLE', 'ALLOWED DISRUPTIONS', 'AGE'],
    row: (s, o) => [o.metadata.name, String(o.spec.minAvailable ?? 'N/A'), String(o.spec.maxUnavailable ?? 'N/A'), String(budget(s, o).allowed), since(s, o)],
    status: (s, o) => ({ currentHealthy: budget(s, o).healthy, desiredHealthy: budget(s, o).desired, disruptionsAllowed: budget(s, o).allowed, expectedPods: budget(s, o).expected }),
    describe(s, o) {
      const b = budget(s, o);
      return [`${pad('Name', 16)}${o.metadata.name}`, `${pad('Namespace', 16)}${o.metadata.namespace}`, o.spec.minAvailable !== undefined ? `${pad('Min available', 16)}${o.spec.minAvailable}` : `${pad('Max unavailable', 16)}${o.spec.maxUnavailable}`, `${pad('Selector', 16)}${Object.entries((o.spec.selector?.matchLabels ?? {}) as Record<string, string>).map(([k, v]) => `${k}=${v}`).join(',')}`, 'Status:', `    Allowed disruptions:  ${b.allowed}`, `    Current:              ${b.healthy}`, `    Desired:              ${b.desired}`, `    Total:                ${b.expected}`, ...eventLines(s, o)];
    },
  },
};
