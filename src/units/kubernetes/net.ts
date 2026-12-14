/** Red simulada (kubernetes-spec §4.7): DNS interno, endpoints y peticiones HTTP. */
import { findImage } from './data';
import { find, list, matches, type ContainerRt, type Json, type K8sState, type Obj } from './state';

export interface Endpoint {
  pod: Obj;
  ip: string;
  ready: boolean;
}

export const podRt = (s: K8sState, pod: Obj) => s.rt[pod.metadata.uid];
export const mainContainers = (s: K8sState, pod: Obj): ContainerRt[] => (podRt(s, pod)?.containers ?? []).filter((c) => !c.init);

export function containerReady(pod: Obj, c: ContainerRt): boolean {
  if (c.state !== 'running' || !c.started) return false;
  const spec = (pod.spec.containers as Json[]).find((x) => x.name === c.name);
  return spec?.readinessProbe ? c.readyProbe : true;
}

export function podReady(s: K8sState, pod: Obj): boolean {
  const rt = podRt(s, pod);
  if (!rt) return false;
  if (rt.fixed) return true;
  const cs = mainContainers(s, pod);
  return cs.length > 0 && cs.every((c) => containerReady(pod, c));
}

export function endpointsOf(s: K8sState, svc: Obj): Endpoint[] {
  return list(s, 'Pod', svc.metadata.namespace)
    .filter((p) => matches(p.metadata.labels, svc.spec.selector) && podRt(s, p)?.ip)
    .map((pod) => ({ pod, ip: podRt(s, pod)!.ip!, ready: podReady(s, pod) }));
}
export const readyEndpoints = (s: K8sState, svc: Obj): Endpoint[] => endpointsOf(s, svc).filter((e) => e.ready);

/** Número de puerto de un `targetPort`, que puede ser el nombre de un puerto del contenedor. */
export function targetPortOf(pod: Obj, port: Json): number | undefined {
  const target = port.targetPort ?? port.port;
  if (typeof target === 'number' || /^\d+$/.test(String(target))) return Number(target);
  for (const c of pod.spec.containers as Json[]) for (const p of c.ports ?? []) if (p.name === target) return p.containerPort;
  return undefined;
}

/** Service al que resuelve un nombre desde un namespace. */
export function resolveService(s: K8sState, host: string, namespace: string): Obj | undefined {
  const [name, ns, ...rest] = host.replace(/\.$/, '').split('.');
  const tail = rest.join('.');
  if (tail && !['svc', 'svc.cluster.local'].includes(tail)) return undefined;
  return find(s, 'Service', ns ?? namespace, name!);
}
export const fqdn = (svc: Obj): string => `${svc.metadata.name}.${svc.metadata.namespace}.svc.cluster.local`;

export type Response = { ok: true; code: number; body: string } | { ok: false; error: 'resolve' | 'refused' | 'timeout' | 'empty' };

const CODE_BODY: Record<number, string> = { 404: '<h1>404 Not Found</h1>', 503: 'Service Unavailable' };

/** Respuesta de la app de un Pod en un puerto. */
export function podResponse(s: K8sState, pod: Obj, port: number, path: string): Response {
  for (const c of mainContainers(s, pod)) {
    if (c.state !== 'running' || !c.serving) continue;
    const spec = (pod.spec.containers as Json[]).find((x) => x.name === c.name);
    const img = findImage(spec.image);
    if (!img?.port || img.port !== port) continue;
    if (!img.http) return { ok: false, error: 'empty' };
    const body = img.http[path.split('?')[0] || '/'];
    if (body === undefined) return { ok: true, code: 404, body: CODE_BODY[404]! };
    return { ok: true, code: 200, body: body.replace(/\$\{(\w+)\}/g, (_, v: string) => c.env[v] ?? '') };
  }
  return { ok: false, error: 'refused' };
}

export function serviceResponse(s: K8sState, svc: Obj, port: Json | undefined, path: string): Response {
  if (!port) return { ok: false, error: 'timeout' };
  const eps = readyEndpoints(s, svc);
  if (!eps.length) return { ok: false, error: 'refused' };
  const ep = eps[s.clock % eps.length]!;
  const target = targetPortOf(ep.pod, port);
  return target === undefined ? { ok: false, error: 'refused' } : podResponse(s, ep.pod, target, path);
}

export interface Url {
  scheme: string;
  host: string;
  port: number;
  path: string;
}
export function parseUrl(text: string): Url | undefined {
  const m = /^(?:(https?):\/\/)?([^/:\s]+)(?::(\d+))?(\/\S*)?$/.exec(text);
  if (!m) return undefined;
  const scheme = m[1] ?? 'http';
  return { scheme, host: m[2]!, port: Number(m[3] ?? (scheme === 'https' ? 443 : 80)), path: m[4] ?? '/' };
}

const isIp = (h: string) => /^\d+\.\d+\.\d+\.\d+$/.test(h);

/** Petición desde dentro del clúster, hecha por un Pod de `namespace`. */
export function requestFromPod(s: K8sState, url: Url, namespace: string, self: Obj): Response {
  if (url.host === 'localhost' || url.host === '127.0.0.1') return podResponse(s, self, url.port, url.path);
  if (isIp(url.host)) {
    const svc = list(s, 'Service').find((x) => x.spec.clusterIP === url.host);
    if (svc) return serviceResponse(s, svc, svcPort(svc, url.port), url.path);
    const pod = list(s, 'Pod').find((p) => podRt(s, p)?.ip === url.host);
    if (pod) return podResponse(s, pod, url.port, url.path);
    return nodeResponse(s, url) ?? { ok: false, error: 'timeout' };
  }
  const svc = resolveService(s, url.host, namespace);
  return svc ? serviceResponse(s, svc, svcPort(svc, url.port), url.path) : { ok: false, error: 'resolve' };
}

const svcPort = (svc: Obj, port: number): Json | undefined => (svc.spec.ports as Json[] | undefined)?.find((p) => p.port === port);

function nodeResponse(s: K8sState, url: Url): Response | undefined {
  if (!s.nodes.some((n) => n.ip === url.host || n.name === url.host)) return undefined;
  for (const svc of list(s, 'Service')) {
    const port = (svc.spec.ports as Json[] | undefined)?.find((p) => p.nodePort === url.port);
    if (port) return serviceResponse(s, svc, port, url.path);
  }
  return { ok: false, error: 'refused' };
}

/** Petición desde la máquina del usuario: NodePort y `port-forward`. */
export function requestFromHost(s: K8sState, url: Url): Response {
  if (url.host === 'localhost' || url.host === '127.0.0.1') {
    const f = s.forwards.find((x) => x.local === url.port);
    if (!f) return { ok: false, error: 'refused' };
    const obj = find(s, f.target.kind, f.target.namespace, f.target.name);
    if (!obj) return { ok: false, error: 'refused' };
    return obj.kind === 'Service' ? serviceResponse(s, obj, svcPort(obj, f.port), url.path) : podResponse(s, obj, f.port, url.path);
  }
  const node = nodeResponse(s, url);
  if (node) return node;
  return isIp(url.host) ? { ok: false, error: 'timeout' } : { ok: false, error: 'resolve' };
}
