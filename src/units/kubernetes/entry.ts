/** Entrada de tráfico desde fuera (kubernetes-spec §4.7): Ingress, Gateway API y Routes de OpenShift. */
import { podResponse, readyEndpoints, targetPortOf, type Response, type Url } from './net';
import { networkAllows } from './security';
import { find, list, type Json, type K8sState, type Obj } from './state';

const answer = (code: number, body: string): Response => ({ ok: true, code, body });
const NO_SERVER = '<html><body><h1>503 Service Unavailable</h1>\nNo server is available to handle this request.\n</body></html>';
const NO_ROUTE = 'default backend - 404';
export const UNAVAILABLE = '<h1>Application is not available</h1>\n<p>The application is currently not serving requests at this endpoint. It may not have been started or is still starting.</p>';

const hostMatches = (rule: string | undefined, host: string): boolean => !rule || rule === host || (rule.startsWith('*.') && host.split('.').slice(1).join('.') === rule.slice(2));
/** `Prefix` compara por tramos: `/api` vale para `/api/x`, pero no para `/apiario`. */
const pathMatches = (type: string, want: string, path: string): boolean => {
  const p = path.split('?')[0]!;
  if (/^Exact$/.test(type)) return p === want;
  const base = want.replace(/\/$/, '');
  return base === '' || p === base || p.startsWith(`${base}/`);
};

/** Puerto de un Service por número o nombre. */
export const servicePort = (svc: Obj | undefined, port: Json): Json | undefined => ((svc?.spec.ports ?? []) as Json[]).find((p) => p.port === port || p.name === port);

function toService(s: K8sState, ns: string, name: string, port: Json, url: Url, down: string): Response {
  const svc = find(s, 'Service', ns, name);
  const p = servicePort(svc, port);
  const eps = svc && p ? readyEndpoints(s, svc) : [];
  if (!eps.length) return answer(503, down);
  const pod = eps[s.hits % eps.length]!.pod;
  const target = targetPortOf(pod, p) ?? 0;
  if (!networkAllows(s, undefined, pod, target)) return answer(504, '504 Gateway Time-out');
  const r = podResponse(s, pod, target, url.path);
  return r.ok ? r : answer(503, down);
}

// ------------------------------------------------------------------ Ingress

/** Clase que atiende a un Ingress. Sin clase (ni una por defecto) nadie lo mira. */
export function classOf(s: K8sState, ing: Obj): Obj | undefined {
  const name = ing.spec.ingressClassName ?? ing.metadata.annotations?.['kubernetes.io/ingress.class'];
  return name ? find(s, 'IngressClass', undefined, name) : list(s, 'IngressClass').find((c) => c.metadata.annotations?.['ingressclass.kubernetes.io/is-default-class'] === 'true');
}

function ingressResponse(s: K8sState, host: string, url: Url): Response {
  const hits = list(s, 'Ingress').filter((i) => classOf(s, i)).flatMap((ing) => ((ing.spec.rules ?? []) as Json[]).filter((r) => hostMatches(r.host, host)).flatMap((r) => ((r.http?.paths ?? []) as Json[]).filter((p) => pathMatches(p.pathType, p.path ?? '/', url.path)).map((p) => ({ ing, p }))));
  const best = hits.sort((a, b) => Number(b.p.pathType === 'Exact') - Number(a.p.pathType === 'Exact') || (b.p.path ?? '/').length - (a.p.path ?? '/').length)[0];
  if (!best) return answer(404, NO_ROUTE);
  const b = best.p.backend?.service;
  return b ? toService(s, best.ing.metadata.namespace!, b.name, b.port?.number ?? b.port?.name, url, NO_SERVER) : answer(503, NO_SERVER);
}

/** Cómo enseña `describe` un backend: con sus IP, vacío o con el error. */
export function backendText(s: K8sState, ns: string, b: Json): string {
  const port = b?.service?.port?.number ?? b?.service?.port?.name;
  const text = `${b?.service?.name}:${port}`;
  const svc = find(s, 'Service', ns, b?.service?.name);
  if (!svc) return `${text} (<error: services "${b?.service?.name}" not found>)`;
  const p = servicePort(svc, port);
  return `${text} (${p ? readyEndpoints(s, svc).map((e) => `${e.ip}:${targetPortOf(e.pod, p)}`).join(',') : ''})`;
}

// ------------------------------------------------------------------ Gateway API

export const gatewayReady = (s: K8sState, gw: Obj | undefined): boolean => Boolean(gw && find(s, 'GatewayClass', undefined, gw.spec.gatewayClassName));
export const parentsOf = (s: K8sState, route: Obj): (Obj | undefined)[] => ((route.spec.parentRefs ?? []) as Json[]).map((p) => find(s, 'Gateway', p.namespace ?? route.metadata.namespace, p.name));

/** Backend de una regla según sus pesos: 90/10 manda una de cada diez peticiones al segundo. */
export function pickBackend(refs: Json[], hit: number): Json | undefined {
  const weights = refs.map((r) => Number(r.weight ?? 1));
  const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
  const unit = weights.reduce(gcd, 0) || 1;
  const total = weights.reduce((a, b) => a + b, 0) / unit;
  if (!total) return undefined;
  // Reparte los pesos pequeños dentro del ciclo en vez de dejarlos siempre para el final.
  let n = (((hit * 3 - 12) % total) + total) % total;
  if (gcd(3, total) !== 1) n = hit % total;
  for (let i = refs.length - 1; i >= 0; i--) {
    if (n < weights[i]! / unit) return refs[i];
    n -= weights[i]! / unit;
  }
  return undefined;
}

function gatewayResponse(s: K8sState, host: string, url: Url): Response | undefined {
  const routes = list(s, 'HTTPRoute').filter((r) => ((r.spec.hostnames ?? []) as string[]).some((h) => hostMatches(h, host)) || !r.spec.hostnames?.length);
  const attached = routes.filter((r) => parentsOf(s, r).some((g) => gatewayReady(s, g) && ((g!.spec.listeners ?? []) as Json[]).some((l) => l.port === url.port && hostMatches(l.hostname, host))));
  if (!attached.length) return undefined;
  const size = (m: Json) => (m.path?.value ?? '/').length + Object.keys(m.headers ?? []).length * 1000;
  const hits = attached.flatMap((r) => ((r.spec.rules ?? [{}]) as Json[]).flatMap((rule) => ((rule.matches ?? [{}]) as Json[]).filter((m) => pathMatches(m.path?.type ?? 'PathPrefix', m.path?.value ?? '/', url.path) && ((m.headers ?? []) as Json[]).every((h) => url.headers?.[String(h.name).toLowerCase()] === h.value)).map((m) => ({ r, rule, m }))));
  const best = hits.sort((a, b) => size(b.m) - size(a.m))[0];
  if (!best) return answer(404, '');
  const ref = pickBackend((best.rule.backendRefs ?? []) as Json[], s.hits);
  return ref ? toService(s, ref.namespace ?? best.r.metadata.namespace!, ref.name, ref.port, url, 'no healthy upstream') : answer(500, '');
}

// ------------------------------------------------------------------ Route (OpenShift)

export const routeHost = (s: K8sState, r: Obj): string => r.spec.host ?? `${r.metadata.name}-${r.metadata.namespace}.${s.cluster.entry.domain}`;

function routeResponse(s: K8sState, host: string, url: Url): Response {
  const r = list(s, 'Route').filter((x) => routeHost(s, x) === host && pathMatches('Prefix', x.spec.path ?? '/', url.path)).sort((a, b) => (b.spec.path ?? '').length - (a.spec.path ?? '').length)[0];
  if (!r) return answer(503, UNAVAILABLE);
  const tls = r.spec.tls;
  if (url.scheme === 'https' && !tls) return answer(503, UNAVAILABLE);
  if (url.scheme === 'http' && tls) {
    if (tls.insecureEdgeTerminationPolicy === 'Redirect') return { ok: true, code: 302, body: '', location: `https://${host}${url.path}` };
    if (tls.insecureEdgeTerminationPolicy !== 'Allow') return answer(503, UNAVAILABLE);
  }
  const svc = find(s, 'Service', r.metadata.namespace, r.spec.to?.name);
  // `targetPort` es el puerto del Pod, o el nombre del puerto del Service.
  const want = r.spec.port?.targetPort;
  const port = ((svc?.spec.ports ?? []) as Json[]).find((p) => want === undefined || p.name === want || p.targetPort === want || (p.targetPort === undefined && p.port === want));
  return svc && port ? toService(s, r.metadata.namespace!, svc.metadata.name, port.port, url, UNAVAILABLE) : answer(503, UNAVAILABLE);
}

/** Petición que llega por un dominio o por la IP de entrada. `undefined` si no es cosa nuestra. */
export function entryResponse(s: K8sState, url: Url): Response | undefined {
  const { ingress, gateway, domain } = s.cluster.entry;
  const host = url.vhost ?? url.host;
  const byIp = url.host === ingress || url.host === gateway;
  if (!byIp && !host.endsWith('.example.com')) return undefined;
  if (domain && host.endsWith(`.${domain}`)) return routeResponse(s, host, url);
  if (url.host !== ingress) {
    const r = gatewayResponse(s, host, url);
    if (r) return r;
    if (url.host === gateway) return list(s, 'Gateway').some((g) => gatewayReady(s, g)) ? answer(404, '') : { ok: false, error: 'refused' };
  }
  return url.port === 80 || url.port === 443 ? ingressResponse(s, host, url) : { ok: false, error: 'refused' };
}
