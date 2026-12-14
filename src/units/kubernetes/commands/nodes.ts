/** Nodos y escalado: `cordon`, `uncordon`, `drain`, `taint` y `autoscale`. */
import type { TermLine } from '@core/sim';
import { advance, settle } from '../controllers';
import { findKind, kindOf, type NodeDef } from '../data';
import { blockedBy } from '../scaling';
import { byUid, emit, errLines, fail, find, list, out, removeObj, sim, type Json, type K8sState, type Obj, type Out } from '../state';
import { KubeError, notFound } from '../api';
import { untolerated } from '../workloads';
import { on, one, type Ctx } from './args';

function nodesOf({ s, a }: Ctx): NodeDef[] {
  const names = a.pos.filter((p) => !['node', 'nodes', 'no'].includes(p)).map((p) => p.replace(/^nodes?\//, ''));
  if (!names.length) throw new KubeError('error: one or more nodes must be specified');
  return names.map((n) => s.nodes.find((x) => x.name === n) ?? (() => { throw notFound(kindOf('Node')!, n); })());
}

export const cordon = (value: boolean) => (c: Ctx): Out => {
  const word = value ? 'cordoned' : 'uncordoned';
  const lines = nodesOf(c).flatMap((n) => {
    const same = Boolean(n.unschedulable) === value;
    n.unschedulable = value;
    return out(`node/${n.name} ${same ? 'already ' : ''}${word}`);
  });
  return { lines, code: 0 };
};

const isDaemon = (s: K8sState, p: Obj): boolean => byUid(s, p.metadata.owner)?.kind === 'DaemonSet' || (Boolean(s.rt[p.metadata.uid]!.fixed) && p.metadata.name.startsWith('kube-proxy'));
const path = (p: Obj): string => `${p.metadata.namespace}/${p.metadata.name}`;

/** Cuánto insiste antes de que el simulador se rinda, si no se pone `--timeout`. */
const PATIENCE = 60;

export function drain(c: Ctx): Out {
  const { s, a } = c;
  const lines: TermLine[] = [];
  let code = 0;
  for (const n of nodesOf(c)) {
    lines.push(...out(`node/${n.name} ${n.unschedulable ? 'already cordoned' : 'cordoned'}`));
    n.unschedulable = true;
    const pods = list(s, 'Pod').filter((p) => p.spec.nodeName === n.name);
    const daemons = pods.filter((p) => isDaemon(s, p));
    const rest = pods.filter((p) => !isDaemon(s, p) && !s.rt[p.metadata.uid]!.fixed);
    const local = rest.filter((p) => ((p.spec.volumes ?? []) as Json[]).some((v) => v.emptyDir));
    const bare = rest.filter((p) => !p.metadata.owner);
    const errors = [
      ...(daemons.length && !on(a, 'ignore-daemonsets') ? [`cannot delete DaemonSet-managed Pods (use --ignore-daemonsets to ignore): ${daemons.map(path).join(', ')}`] : []),
      ...(local.length && !on(a, 'delete-emptydir-data') ? [`cannot delete Pods with local storage (use --delete-emptydir-data to override): ${local.map(path).join(', ')}`] : []),
      ...(bare.length && !on(a, 'force') ? [`cannot delete Pods that declare no controller (use --force to override): ${bare.map(path).join(', ')}`] : []),
    ];
    if (errors.length) {
      lines.push(...errLines(`error: unable to drain node "${n.name}" due to error: ${errors.length > 1 ? `[${errors.join(', ')}]` : errors[0]}, continuing command...`, 'There are pending nodes to be drained:', ` ${n.name}`, ...errors));
      code = 1;
      continue;
    }
    if (daemons.length) lines.push({ text: `Warning: ignoring DaemonSet-managed Pods: ${daemons.map(path).join(', ')}`, kind: 'warn' });
    if (bare.length) lines.push({ text: `Warning: deleting Pods that declare no controller: ${bare.map(path).join(', ')}`, kind: 'warn' });
    const given = /^(\d+)(s|m)?$/.exec(one(a, 'timeout') ?? '');
    const limit = given ? Number(given[1]) * (given[2] === 'm' ? 60 : 1) : PATIENCE;
    const start = s.clock;
    let left = rest;
    while (left.length) {
      const waiting: Obj[] = [];
      for (const p of left) {
        lines.push(...out(`evicting pod ${path(p)}`));
        const pdb = blockedBy(s, p);
        if (pdb) {
          emit(s, `blocked:${pdb.metadata.name}`);
          lines.push(...errLines(`error when evicting pods/"${p.metadata.name}" -n "${p.metadata.namespace}" (will retry after 5s): Cannot evict pod as it would violate the pod's disruption budget.`));
          waiting.push(p);
          continue;
        }
        removeObj(s, p);
        emit(s, `evicted:${p.metadata.name}`);
        lines.push(...out(`pod/${p.metadata.name} evicted`));
      }
      left = waiting;
      settle(s);
      if (!left.length) break;
      if (s.clock - start >= limit) {
        lines.push(...(given ? errLines(`There are pending nodes to be drained:`, ` ${n.name}`, `error when evicting pods/"${left[0]!.metadata.name}" -n "${left[0]!.metadata.namespace}": global timeout reached: ${one(a, 'timeout')}`) : [sim('lleva un minuto reintentando y el PDB no cede. En la terminal real seguiría así hasta que pulses Ctrl+C.')]));
        return { lines, code: 1 };
      }
      advance(s, 5);
    }
    lines.push(...out(`node/${n.name} drained`));
    emit(s, `drained:${n.name}`);
  }
  return { lines, code };
}

export function taint(c: Ctx): Out {
  const { s, a } = c;
  const specs = a.pos.filter((p) => /[:=]|-$/.test(p) && !p.startsWith('node/') && !s.nodes.some((n) => n.name === p));
  const nodes = nodesOf({ ...c, a: { ...a, pos: a.pos.filter((p) => !specs.includes(p)) } });
  if (!specs.length) return fail('error: at least one taint update is required');
  const lines: TermLine[] = [];
  for (const n of nodes) {
    let removed = false;
    for (const t of specs) {
      const m = /^([^=:]+?)(?:=([^:]*))?(?::(\w+))?(-)?$/.exec(t);
      if (!m || (!m[4] && !m[3])) return fail(`error: invalid taint spec: ${t}, format is <key>=<value>:<effect>`);
      const [, key, value, effect, minus] = m as unknown as [string, string, string?, string?, string?];
      if (effect && !['NoSchedule', 'PreferNoSchedule', 'NoExecute'].includes(effect)) return fail(`error: invalid taint effect: ${effect}, unsupported taint effect`);
      const same = (x: NodeDef['taints'][number]) => x.key === key && (!effect || x.effect === effect);
      if (minus) {
        if (!n.taints.some(same)) return fail(`error: taint "${t.slice(0, -1)}" not found`);
        n.taints = n.taints.filter((x) => !same(x));
        removed = true;
        continue;
      }
      if (n.taints.some(same) && !on(a, 'overwrite')) return fail(`error: node ${n.name} already has ${key} taint(s) with same effect(s) and --overwrite is false`);
      n.taints = [...n.taints.filter((x) => !same(x)), { key, ...(value ? { value } : {}), effect: effect! }];
      // `NoExecute` echa también a los que ya estaban.
      if (effect === 'NoExecute') for (const p of list(s, 'Pod')) if (p.spec.nodeName === n.name && !s.rt[p.metadata.uid]!.fixed && untolerated(p.spec, n)) removeObj(s, p);
    }
    lines.push(...out(`node/${n.name} ${removed ? 'untainted' : 'tainted'}`));
  }
  return { lines, code: 0 };
}

/** Manifiesto de `kubectl autoscale`. */
export function autoscaleDoc(c: Ctx): { doc: Json; warning?: string } {
  const { s, a } = c;
  const [type, name] = a.pos[0]?.includes('/') ? a.pos[0].split('/') : [a.pos[0], a.pos[1]];
  const k = type && findKind(type);
  if (!k || !name) throw new KubeError('error: resource(s) were provided, but no name was specified');
  if (!find(s, k.kind, c.ns, name)) throw notFound(k, name);
  if (!['Deployment', 'StatefulSet', 'ReplicaSet'].includes(k.kind)) throw new KubeError(`error: cannot autoscale a ${k.kind}`);
  const max = Number(one(a, 'max') ?? -1);
  const min = Number(one(a, 'min') ?? -1);
  if (max < 1) throw new KubeError('error: --max=MAXPODS is required and must be at least 1, max: -1');
  if (max < min) throw new KubeError(`error: --max=MAXPODS must be larger or equal to --min=MINPODS, max: ${max}, min: ${min}`);
  const old = one(a, 'cpu-percent');
  const cpu = old ?? one(a, 'cpu');
  const pct = cpu === undefined ? undefined : /^(\d+)%?$/.exec(cpu);
  if (cpu !== undefined && (!pct || (!old && !cpu.endsWith('%')))) throw new KubeError('(simulación) --cpu espera aquí un porcentaje, como --cpu=60%.');
  return {
    doc: { apiVersion: 'autoscaling/v2', kind: 'HorizontalPodAutoscaler', metadata: { name: one(a, 'name') ?? name }, spec: { maxReplicas: max, metrics: [{ resource: { name: 'cpu', target: { averageUtilization: pct ? Number(pct[1]) : 80, type: 'Utilization' } }, type: 'Resource' }], ...(min > 0 ? { minReplicas: min } : {}), scaleTargetRef: { apiVersion: 'apps/v1', kind: k.kind, name } } },
    ...(old ? { warning: "Flag --cpu-percent has been deprecated, Use --cpu with percentage or resource quantity format (e.g., '70%' for utilization or '500m' for milliCPU)." } : {}),
  };
}
