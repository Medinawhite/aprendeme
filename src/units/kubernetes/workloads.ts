/** StatefulSet, DaemonSet, Job y CronJob (kubernetes-spec §4.5). */
import type { NodeDef } from './data';
import { podView, spawnPod } from './kubelet';
import { podReady } from './net';
import { addObj, byUid, clone, EPOCH, find, list, ownedBy, record, removeObj, templateHash, type Json, type K8sState, type Obj } from './state';
import { defaultClaim } from './storage';

const REV = 'controller-revision-hash';

export const revisionName = (o: Obj): string => (o.kind === 'DaemonSet' ? templateHash(o.spec.template) : `${o.metadata.name}-${templateHash(o.spec.template)}`);
export const isCurrent = (o: Obj, pod: Obj): boolean => pod.metadata.labels?.[REV] === revisionName(o);
export const ownPods = (s: K8sState, o: Obj): Obj[] => ownedBy(s, o.metadata.uid, 'Pod');

// ------------------------------------------------------------------ StatefulSet

const ordinal = (pod: Obj): number => Number(/-(\d+)$/.exec(pod.metadata.name)![1]);

/** Crea el Pod número `i`, con su nombre fijo y un PVC por plantilla. Los PVC no tienen dueño: sobreviven. */
function createMember(s: K8sState, o: Obj, i: number): boolean {
  const { name, namespace } = o.metadata;
  const podName = `${name}-${i}`;
  const templates = (o.spec.volumeClaimTemplates ?? []) as Json[];
  for (const t of templates) {
    const claim = `${t.metadata.name}-${podName}`;
    if (find(s, 'PersistentVolumeClaim', namespace, claim)) continue;
    defaultClaim(s, addObj(s, { apiVersion: 'v1', kind: 'PersistentVolumeClaim', metadata: { name: claim, namespace: namespace!, labels: { ...o.spec.selector.matchLabels } }, spec: clone(t.spec) }));
    record(s, o, 'Normal', 'SuccessfulCreate', `create Claim ${claim} Pod ${podName} in StatefulSet ${name} success`, 'statefulset-controller');
  }
  const spec = clone(o.spec.template.spec);
  const own = templates.map((t) => t.metadata.name);
  if (own.length) spec.volumes = [...templates.map((t) => ({ name: t.metadata.name, persistentVolumeClaim: { claimName: `${t.metadata.name}-${podName}` } })), ...((spec.volumes ?? []) as Json[]).filter((v) => !own.includes(v.name))];
  const pod = spawnPod(s, o, {
    prefix: podName, name: podName, annotations: clone(o.spec.template.metadata?.annotations),
    labels: { ...o.spec.template.metadata?.labels, 'apps.kubernetes.io/pod-index': String(i), [REV]: revisionName(o), 'statefulset.kubernetes.io/pod-name': podName },
    spec: { ...spec, hostname: podName, ...(o.spec.serviceName ? { subdomain: o.spec.serviceName } : {}) },
  }, 'statefulset-controller');
  if (!pod) return false;
  record(s, o, 'Normal', 'SuccessfulCreate', `create Pod ${podName} in StatefulSet ${name} successful`, 'statefulset-controller');
  return true;
}

function dropMember(s: K8sState, o: Obj, pod: Obj): void {
  record(s, o, 'Normal', 'SuccessfulDelete', `delete Pod ${pod.metadata.name} in StatefulSet ${o.metadata.name} successful`, 'statefulset-controller');
  removeObj(s, pod);
}

export function statefulSets(s: K8sState): boolean {
  let changed = false;
  for (const o of list(s, 'StatefulSet')) {
    const n = (o.spec.replicas ??= 1) as number;
    const parallel = o.spec.podManagementPolicy === 'Parallel';
    const pods = new Map(ownPods(s, o).map((p) => [ordinal(p), p]));
    // De uno en uno y en orden: el siguiente espera a que el anterior esté listo.
    let blocked = false;
    for (let i = 0; i < n && !blocked; i++) {
      const pod = pods.get(i);
      if (!pod) {
        const created = createMember(s, o, i);
        changed = created || changed;
        if (!created) blocked = true;
      }
      if (!parallel && !blocked) blocked = !pod || !podReady(s, pod);
    }
    if (blocked) continue;
    const extra = [...pods.keys()].filter((i) => i >= n).sort((a, b) => b - a);
    if (extra.length) {
      dropMember(s, o, pods.get(extra[0]!)!);
      changed = true;
      continue;
    }
    if (o.spec.updateStrategy?.type === 'OnDelete') continue;
    const from = (o.spec.updateStrategy?.rollingUpdate?.partition ?? 0) as number;
    // Al actualizar, del último al primero, esperando a cada uno.
    for (let i = n - 1; i >= from; i--) {
      const pod = pods.get(i);
      if (!pod) break;
      if (!isCurrent(o, pod)) {
        dropMember(s, o, pod);
        changed = true;
        break;
      }
      if (!podReady(s, pod)) break;
    }
  }
  return changed;
}

// ------------------------------------------------------------------ DaemonSet

/** Taint del nodo que el Pod no acepta, si lo hay. */
export const untolerated = (podSpec: Json, n: NodeDef): NodeDef['taints'][number] | undefined =>
  n.taints.find((t) => t.effect !== 'PreferNoSchedule' && !((podSpec.tolerations ?? []) as Json[]).some((x) => (x.key === undefined || x.key === t.key) && (x.operator === 'Exists' || (x.value ?? '') === (t.value ?? '')) && (!x.effect || x.effect === t.effect)));
export const selectsNode = (podSpec: Json, n: NodeDef): boolean => Object.entries((podSpec.nodeSelector ?? {}) as Record<string, string>).every(([k, v]) => n.labels[k] === v);
export const eligibleNodes = (s: K8sState, o: Obj): NodeDef[] => s.nodes.filter((n) => !untolerated(o.spec.template.spec, n) && selectsNode(o.spec.template.spec, n));

export function daemonSets(s: K8sState): boolean {
  let changed = false;
  for (const o of list(s, 'DaemonSet')) {
    const pinOf = (pod: Obj) => s.rt[pod.metadata.uid]!.pin ?? '';
    const nodes = eligibleNodes(s, o).map((n) => n.name);
    const drop = (pod: Obj) => {
      record(s, o, 'Normal', 'SuccessfulDelete', `Deleted pod: ${pod.metadata.name}`, 'daemonset-controller');
      removeObj(s, pod);
      changed = true;
    };
    for (const p of ownPods(s, o)) if (!nodes.includes(pinOf(p))) drop(p);
    if (o.spec.updateStrategy?.type !== 'OnDelete') {
      // Los que no funcionan se sustituyen ya; los demás, de uno en uno.
      const old = ownPods(s, o).filter((p) => !isCurrent(o, p));
      const next = old.find((p) => podReady(s, p));
      for (const p of old) if (!podReady(s, p)) drop(p);
      const all = ownPods(s, o);
      if (next && all.length === nodes.length && all.every((p) => podReady(s, p))) drop(next);
    }
    const covered = ownPods(s, o).map(pinOf);
    for (const node of nodes.filter((n) => !covered.includes(n))) {
      const pod = spawnPod(s, o, { prefix: `${o.metadata.name}-`, annotations: clone(o.spec.template.metadata?.annotations), labels: { ...o.spec.template.metadata?.labels, [REV]: revisionName(o), 'pod-template-generation': String(o.metadata.generation) }, spec: clone(o.spec.template.spec) }, 'daemonset-controller');
      if (!pod) break;
      s.rt[pod.metadata.uid]!.pin = node;
      record(s, o, 'Normal', 'SuccessfulCreate', `Created pod: ${pod.metadata.name}`, 'daemonset-controller');
      changed = true;
    }
  }
  return changed;
}

/** Recuento común de StatefulSet y DaemonSet. */
export function memberStatus(s: K8sState, o: Obj): { desired: number; total: number; ready: number; updated: number; updatedReady: number } {
  const pods = ownPods(s, o);
  const updated = pods.filter((p) => isCurrent(o, p));
  const ready = (ps: Obj[]) => ps.filter((p) => podReady(s, p)).length;
  return { desired: o.kind === 'DaemonSet' ? eligibleNodes(s, o).length : (o.spec.replicas ?? 1), total: pods.length, ready: ready(pods), updated: updated.length, updatedReady: ready(updated) };
}

// ------------------------------------------------------------------ Job

const phase = (s: K8sState, p: Obj): string => podView(s, p, () => false).phase;

/** Lo que el controlador sabe de un Job. */
export interface JobRt {
  start: number;
  end?: number;
  outcome?: 'Complete' | 'Failed';
  reason?: string;
  message?: string;
}

export function jobStatus(s: K8sState, o: Obj): { active: number; succeeded: number; failed: number; rt: JobRt } {
  const phases = ownPods(s, o).map((p) => phase(s, p));
  const count = (x: string) => phases.filter((p) => p === x).length;
  return { active: phases.length - count('Succeeded') - count('Failed'), succeeded: count('Succeeded'), failed: count('Failed'), rt: (s.jobs[o.metadata.uid] ??= { start: o.metadata.created }) };
}

export function jobs(s: K8sState): boolean {
  let changed = false;
  for (const o of list(s, 'Job')) {
    const { active, succeeded, failed, rt } = jobStatus(s, o);
    if (rt.outcome) {
      if (o.spec.ttlSecondsAfterFinished !== undefined && s.clock - rt.end! >= o.spec.ttlSecondsAfterFinished) {
        removeObj(s, o);
        changed = true;
      }
      continue;
    }
    const cron = byUid(s, o.metadata.owner);
    const pods = ownPods(s, o);
    const restarts = o.spec.template.spec.restartPolicy === 'OnFailure' ? pods.flatMap((p) => s.rt[p.metadata.uid]!.containers).reduce((n, c) => n + c.restarts, 0) : 0;
    const finish = (outcome: 'Complete' | 'Failed', reason: string, message: string) => {
      Object.assign(rt, { outcome, end: s.clock, reason, message });
      record(s, o, outcome === 'Complete' ? 'Normal' : 'Warning', reason, message, 'job-controller');
      if (cron) record(s, cron, 'Normal', 'SawCompletedJob', `Saw completed job: ${o.metadata.name}, condition: ${outcome}`, 'cronjob-controller');
      // Al rendirse, retira los Pods que aún estuvieran en marcha.
      if (outcome === 'Failed') for (const p of pods) if (!['Succeeded', 'Failed'].includes(phase(s, p))) removeObj(s, p);
      changed = true;
    };
    const completions = (o.spec.completions ?? 1) as number;
    if (succeeded >= completions) finish('Complete', 'Completed', 'Job completed');
    else if (failed + restarts > (o.spec.backoffLimit ?? 6)) finish('Failed', 'BackoffLimitExceeded', 'Job has reached the specified backoff limit');
    else if (o.spec.activeDeadlineSeconds !== undefined && s.clock - rt.start >= o.spec.activeDeadlineSeconds) finish('Failed', 'DeadlineExceeded', 'Job was active longer than specified deadline');
    else if (!o.spec.suspend) {
      // Tras cada fallo espera más: 10 s, 20 s, 40 s…
      const lastFail = Math.max(-Infinity, ...pods.filter((p) => phase(s, p) === 'Failed').map((p) => s.rt[p.metadata.uid]!.containers.at(-1)!.since));
      if (failed && s.clock < lastFail + Math.min(360, 10 * 2 ** (failed - 1))) continue;
      const { uid, name } = o.metadata;
      for (let i = active; i < Math.min(o.spec.parallelism ?? 1, completions - succeeded); i++) {
        const pod = spawnPod(s, o, { prefix: `${name}-`, annotations: clone(o.spec.template.metadata?.annotations), labels: { ...o.spec.template.metadata?.labels, 'batch.kubernetes.io/controller-uid': uid, 'batch.kubernetes.io/job-name': name, 'controller-uid': uid, 'job-name': name }, spec: clone(o.spec.template.spec) }, 'job-controller');
        if (!pod) break;
        record(s, o, 'Normal', 'SuccessfulCreate', `Created pod: ${pod.metadata.name}`, 'job-controller');
        changed = true;
      }
    }
  }
  return changed;
}

// ------------------------------------------------------------------ CronJob

const FIELDS = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]] as const;
const index = (names: string, from: number): Record<string, number> => Object.fromEntries(names.split(' ').map((n, i) => [n, i + from]));
const MONTHS = index('jan feb mar apr may jun jul aug sep oct nov dec', 1);
const DAYS = index('sun mon tue wed thu fri sat', 0);
const MACROS: Record<string, string> = { '@hourly': '0 * * * *', '@daily': '0 0 * * *', '@midnight': '0 0 * * *', '@weekly': '0 0 * * 0', '@monthly': '0 0 1 * *', '@yearly': '0 0 1 1 *', '@annually': '0 0 1 1 *' };

/** Valores de cada campo de un horario de cron, o el motivo por el que no es válido. */
export function parseCron(text: string): { sets: Set<number>[]; any: boolean[] } | { error: string } {
  const parts = (MACROS[text.trim()] ?? text).trim().split(/\s+/).filter(Boolean);
  if (parts.length !== 5) return { error: `expected exactly 5 fields, found ${parts.length}: [${parts.join(' ')}]` };
  const sets: Set<number>[] = [];
  for (const [i, field] of parts.entries()) {
    const [min, max] = FIELDS[i]!;
    const names = i === 3 ? MONTHS : i === 4 ? DAYS : {};
    const num = (v: string) => names[v.toLowerCase()] ?? (/^\d+$/.test(v) ? Number(v) : NaN);
    const set = new Set<number>();
    for (const piece of field.split(',')) {
      const m = /^(\*|\?|\w+)(?:-(\w+))?(?:\/(\d+))?$/.exec(piece);
      const star = m?.[1] === '*' || m?.[1] === '?';
      const lo = !m ? NaN : star ? min : num(m[1]!);
      const hi = !m ? NaN : star ? max : m[2] ? num(m[2]) : m[3] ? max : lo;
      if (Number.isNaN(lo) || Number.isNaN(hi)) return { error: `failed to parse int from ${piece}: strconv.Atoi: parsing "${piece}": invalid syntax` };
      if (lo < min) return { error: `beginning of range (${lo}) below minimum (${min}): ${piece}` };
      if (hi > max) return { error: `end of range (${hi}) above maximum (${max}): ${piece}` };
      if (lo > hi) return { error: `beginning of range (${lo}) beyond end of range (${hi}): ${piece}` };
      for (let v = lo; v <= hi; v += Number(m![3] ?? 1) || 1) set.add(i === 4 ? v % 7 : v);
    }
    sets.push(set);
  }
  return { sets, any: parts.map((p) => /^[*?]/.test(p)) };
}

/** Minuto, hora, día, mes y día de la semana de un instante en una zona horaria. */
function wallClock(ms: number, zone: string | undefined): number[] {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: zone ?? 'UTC', hourCycle: 'h23', minute: 'numeric', hour: 'numeric', day: 'numeric', month: 'numeric', weekday: 'short' });
  const p = Object.fromEntries(f.formatToParts(ms).map((x) => [x.type, x.value]));
  return [Number(p.minute), Number(p.hour), Number(p.day), Number(p.month), DAYS[p.weekday!.toLowerCase()]!];
}
export function validZone(zone: string): boolean {
  try {
    wallClock(0, zone);
    return true;
  } catch {
    return false;
  }
}

export function isDue(schedule: string, zone: string | undefined, ms: number): boolean {
  const cron = parseCron(schedule);
  if ('error' in cron) return false;
  const hit = wallClock(ms, zone).map((v, i) => cron.sets[i]!.has(v));
  // Como en cron: si se fijan los dos, basta con que coincida el día del mes o el de la semana.
  const day = cron.any[2] || cron.any[4] ? hit[2]! && hit[4]! : hit[2]! || hit[4]!;
  return hit[0]! && hit[1]! && hit[3]! && day;
}

const jobsOf = (s: K8sState, cj: Obj): Obj[] => ownedBy(s, cj.metadata.uid, 'Job');
export const activeJobs = (s: K8sState, cj: Obj): Obj[] => jobsOf(s, cj).filter((j) => !s.jobs[j.metadata.uid]?.outcome);

/** Segundo del último lanzamiento por horario. */
export const lastSchedule = (s: K8sState, cj: Obj): number | undefined => s.cronRuns[cj.metadata.uid];

/** Se llama cada segundo del reloj: lanza un Job al empezar el minuto que toca. */
export function cronJobs(s: K8sState): void {
  const ms = EPOCH + s.clock * 1000;
  for (const cj of list(s, 'CronJob')) {
    if (ms % 60000 === 0 && !cj.spec.suspend && isDue(cj.spec.schedule, cj.spec.timeZone, ms)) {
      const active = activeJobs(s, cj);
      if (active.length && cj.spec.concurrencyPolicy === 'Forbid') record(s, cj, 'Normal', 'JobAlreadyActive', 'Not starting job because prior execution is running and concurrency policy is Forbid', 'cronjob-controller');
      else {
        if (cj.spec.concurrencyPolicy === 'Replace') for (const j of active) removeObj(s, j);
        const t = cj.spec.jobTemplate;
        const name = `${cj.metadata.name}-${ms / 60000}`;
        addObj(s, { apiVersion: 'batch/v1', kind: 'Job', metadata: { name, namespace: cj.metadata.namespace!, ...(t.metadata?.labels ? { labels: clone(t.metadata.labels) } : {}), ...(t.metadata?.annotations ? { annotations: clone(t.metadata.annotations) } : {}), owner: cj.metadata.uid }, spec: clone(t.spec) });
        s.cronRuns[cj.metadata.uid] = s.clock;
        record(s, cj, 'Normal', 'SuccessfulCreate', `Created job ${name}`, 'cronjob-controller');
      }
    }
    for (const [outcome, limit] of [['Complete', cj.spec.successfulJobsHistoryLimit ?? 3], ['Failed', cj.spec.failedJobsHistoryLimit ?? 1]] as const) {
      const done = jobsOf(s, cj).filter((j) => s.jobs[j.metadata.uid]?.outcome === outcome).sort((a, b) => a.metadata.created - b.metadata.created);
      for (const j of done.slice(0, Math.max(0, done.length - limit))) removeObj(s, j);
    }
  }
}
