/** Checks propios de los labs (kubernetes-spec §4.10). Miran el estado, no lo que se ha tecleado. */
import { currentRs, podsOf } from './controllers';
import { findImage, findKind } from './data';
import { latest } from './helm';
import { can, identity, networkAllows, requestFor } from './security';
import { containerReady, podReady, readyEndpoints, requestFromHost } from './net';
import { find, list, parseSelector, type Json, type K8sState, type Obj } from './state';
import { findObject, objectsOf, render, sameImage, viewPod } from './view';
import { specOf } from './volumes';
import { isCurrent, ownPods } from './workloads';

/** Un valor esperado: literal, `{regex}`, `{min}` o `{max}`. */
export function expected(actual: Json, want: Json): boolean {
  if (want && typeof want === 'object') {
    if ('regex' in want) return actual !== undefined && new RegExp(want.regex).test(String(actual));
    if ('min' in want || 'max' in want) return typeof actual === 'number' && actual >= (want.min ?? -Infinity) && actual <= (want.max ?? Infinity);
    return JSON.stringify(actual) === JSON.stringify(want);
  }
  return actual !== undefined && String(actual) === String(want);
}
const image = (actual: string, want: Json): boolean => (typeof want === 'string' ? sameImage(actual, want) : expected(actual, want));

/** `spec.ports.0.port`. Las claves con puntos se escriben entre corchetes: `metadata.labels[app.kubernetes.io/name]`. */
export const at = (o: Json, path: string): Json => (path.match(/\[[^\]]+\]|[^.[\]]+/g) ?? []).reduce((v: Json, k) => v?.[k.replace(/^\[|\]$/g, '')], o);

interface ResourceArg { kind: string; name?: string; namespace?: string; exists?: boolean; match?: Record<string, Json> }
interface WorkloadArg { name: string; kind?: 'Deployment' | 'StatefulSet' | 'DaemonSet'; namespace?: string; ready?: number; image?: Json; env?: Record<string, Json> }
interface PodArg { name?: string; selector?: string; namespace?: string; image?: Json; phase?: string; ready?: boolean; reason?: Json; node?: string; uid?: Json; scc?: string }
interface HttpArg { host: string; path?: string; scheme?: string; port?: number; status: number }

const podsNamed = (s: K8sState, ns: string, name: string): Obj[] => list(s, 'Pod', ns).filter((p) => p.metadata.name === name || p.metadata.labels?.app === name);

export const kubernetesChecks = {
  resource(s: K8sState, a: ResourceArg): boolean {
    const k = findKind(a.kind)!;
    const ns = a.namespace ?? s.namespace;
    const objs = a.name ? [findObject(s, k, ns, a.name)].filter((o): o is Obj => Boolean(o)) : objectsOf(s, k, ns);
    const hit = objs.some((o) => Object.entries(a.match ?? {}).every(([p, v]) => expected(at(render(s, o), p), v)));
    return hit === (a.exists ?? true);
  },
  /** Réplicas de la versión **declarada** que están listas: un rollout a medias no cuenta. */
  workload(s: K8sState, a: WorkloadArg): boolean {
    const d = find(s, a.kind ?? 'Deployment', a.namespace ?? s.namespace, a.name);
    if (!d) return false;
    const rs = d.kind === 'Deployment' ? currentRs(s, d) : undefined;
    const pods = d.kind === 'Deployment' ? (rs ? podsOf(s, rs) : []) : ownPods(s, d).filter((p) => isCurrent(d, p));
    if (a.image !== undefined && !(d.spec.template.spec.containers as Json[]).some((c) => image(c.image, a.image))) return false;
    const good = pods.filter((p) => podReady(s, p) && Object.entries(a.env ?? {}).every(([k, v]) => s.rt[p.metadata.uid]!.containers.some((c) => !c.init && expected(c.env[k], v))));
    return good.length >= (a.ready ?? 1);
  },
  pod(s: K8sState, a: PodArg): boolean {
    const name = a.name && new RegExp(`^${a.name.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
    return list(s, 'Pod', a.namespace ?? s.namespace).some((p) => {
      const v = viewPod(s, p);
      const cs = s.rt[p.metadata.uid]!.containers.filter((c) => !c.init);
      return (
        (!name || name.test(p.metadata.name)) && (!a.selector || parseSelector(a.selector)(p.metadata.labels)) && (a.image === undefined || cs.some((c) => image(specOf(p, c).image, a.image))) &&
        (!a.phase || v.phase === a.phase) && (a.ready === undefined || cs.every((c) => containerReady(p, c)) === a.ready) && (a.reason === undefined || expected(v.status, a.reason)) && (!a.node || p.spec.nodeName === a.node) &&
        (a.uid === undefined || cs.some((c) => expected(identity(p.spec, specOf(p, c), findImage(specOf(p, c).image)).uid, a.uid))) && (!a.scc || p.metadata.annotations?.['openshift.io/scc'] === a.scc)
      );
    });
  },
  endpoints(s: K8sState, a: { service: string; namespace?: string; min: number }): boolean {
    const svc = find(s, 'Service', a.namespace ?? s.namespace, a.service);
    return Boolean(svc) && readyEndpoints(s, svc!).length >= a.min;
  },
  http(s: K8sState, a: HttpArg): boolean {
    const scheme = a.scheme ?? 'http';
    const r = requestFromHost(s, { scheme, host: a.host, port: a.port ?? (scheme === 'https' ? 443 : 80), path: a.path ?? '/' });
    return r.ok && r.code === a.status;
  },
  context(s: K8sState, a: { namespace?: string; user?: string }): boolean {
    const c = s.contexts.find((x) => x.name === s.currentContext)!;
    return (a.namespace === undefined || s.namespace === a.namespace) && (a.user === undefined || c.user === a.user);
  },
  can(s: K8sState, a: { as: string; verb: string; resource: string; namespace?: string; allowed?: boolean }): boolean {
    const [base, sub] = a.resource.split('/') as [string, string?];
    const k = findKind(base)!;
    return can(s, a.as, requestFor(k, a.verb, a.namespace ?? s.namespace, undefined, sub)) === (a.allowed ?? true);
  },
  /** Entre Pods (o de un Pod a un Service) en ese puerto, con las NetworkPolicies puestas. */
  reachable(s: K8sState, a: { from: string; to: string; port: number; namespace?: string; allowed?: boolean }): boolean {
    const ns = a.namespace ?? s.namespace;
    const from = podsNamed(s, ns, a.from)[0];
    const to = podsNamed(s, ns, a.to)[0];
    return Boolean(from && to) && networkAllows(s, from, to!, a.port) === (a.allowed ?? true);
  },
  release(s: K8sState, a: { name: string; namespace?: string; status?: string; revision?: Json }): boolean {
    const r = latest(s, a.namespace ?? s.namespace, a.name);
    return Boolean(r) && (!a.status || r!.status === a.status) && (a.revision === undefined || expected(r!.revision, a.revision));
  },
};
