/** Permisos y admisión (kubernetes-spec §4.5): RBAC, Pod Security, SCC y NetworkPolicy. */
import { type ImageDef, type KindDef } from './data';
import { addNamespace, addObj, clone, find, hashOf, list, matches, type Json, type K8sState, type Obj } from './state';

// ------------------------------------------------------------------ RBAC

export interface Request {
  verb: string;
  /** Plural del recurso, con subrecurso si lo hay: `pods/log`. */
  resource: string;
  group: string;
  namespace?: string;
  name?: string;
}

/** Quien administra el clúster: no pasa por RBAC. */
export const isAdmin = (user: string): boolean => ['admin', 'kubeadmin'].includes(user);
export const currentUser = (s: K8sState): string => s.contexts.find((c) => c.name === s.currentContext)!.user;
export const serviceAccountUser = (ns: string, name: string): string => `system:serviceaccount:${ns}:${name}`;

function groupsOf(user: string): string[] {
  const sa = /^system:serviceaccount:([^:]+):/.exec(user);
  return ['system:authenticated', ...(sa ? ['system:serviceaccounts', `system:serviceaccounts:${sa[1]}`] : [])];
}

function isSubject(x: Json, user: string, ns: string | undefined): boolean {
  if (x.kind === 'User') return x.name === user;
  if (x.kind === 'Group') return groupsOf(user).includes(x.name);
  return x.kind === 'ServiceAccount' && serviceAccountUser(x.namespace ?? ns ?? 'default', x.name) === user;
}

const wild = (items: string[] | undefined, v: string): boolean => Boolean(items?.includes('*') || items?.includes(v));
const grants = (r: Json, q: Request): boolean => wild(r.verbs, q.verb) && wild(r.apiGroups, q.group) && (wild(r.resources, q.resource) || (q.resource.includes('/') && r.resources?.includes(`*/${q.resource.split('/')[1]}`))) && (!r.resourceNames?.length || (q.name !== undefined && r.resourceNames.includes(q.name)));

/** Reglas que tiene un usuario en un namespace: las de sus RoleBindings y las de sus ClusterRoleBindings. */
export function rulesFor(s: K8sState, user: string, namespace: string | undefined): Json[] {
  const bindings = [...list(s, 'ClusterRoleBinding'), ...(namespace ? list(s, 'RoleBinding', namespace) : [])].filter((b) => ((b.subjects ?? []) as Json[]).some((x) => isSubject(x, user, b.metadata.namespace)));
  return bindings.flatMap((b) => (find(s, b.roleRef.kind, b.roleRef.kind === 'Role' ? b.metadata.namespace : undefined, b.roleRef.name)?.rules ?? []) as Json[]);
}

export const can = (s: K8sState, user: string, q: Request): boolean => isAdmin(user) || rulesFor(s, user, q.namespace).some((r) => grants(r, q));

export const requestFor = (k: KindDef, verb: string, namespace: string | undefined, name?: string, sub?: string): Request => ({ verb, resource: `${k.plural}${sub ? `/${sub}` : ''}`, group: k.group, ...(k.namespaced && namespace ? { namespace } : {}), ...(name ? { name } : {}) });

/** Motivo de un `Forbidden`, como lo escribe el API server. */
export function forbidden(user: string, q: Request): string {
  const base = q.resource.split('/')[0]!;
  const what = `${base}${q.group ? `.${q.group}` : ''}${q.name ? ` "${q.name}"` : ''}`;
  return `${what} is forbidden: User "${user}" cannot ${q.verb} resource "${q.resource}" in API group "${q.group}" ${q.namespace ? `in the namespace "${q.namespace}"` : 'at the cluster scope'}`;
}

/** Namespace nuevo. En OpenShift lleva su rango de UID y la cuenta que usan los builds. */
export function newNamespace(s: K8sState, name: string, labels?: Record<string, string>, annotations?: Record<string, string>): Obj {
  if (s.kind !== 'openshift') return addNamespace(s, name, labels, annotations);
  const ns = addNamespace(s, name, labels, { ...projectAnnotations(name), ...annotations });
  addObj(s, { apiVersion: 'v1', kind: 'ServiceAccount', metadata: { name: 'builder', namespace: name } });
  return ns;
}

// ------------------------------------------------------------------ identidad del proceso

/** UID y GID con los que corre un contenedor, con lo que digan el Pod, el contenedor y la imagen. */
export function identity(podSpec: Json, spec: Json, img: Pick<ImageDef, 'uid'> | undefined): { uid: number; gid: number; groups: number[] } {
  const pick = (k: string) => spec?.securityContext?.[k] ?? podSpec?.securityContext?.[k];
  const uid = pick('runAsUser') ?? img?.uid ?? 0;
  const own = uid === (img?.uid ?? 0);
  // Un UID que no está en la imagen corre con el grupo 0. En eso se apoya OpenShift.
  const gid = pick('runAsGroup') ?? (own ? uid : 0);
  const fs = podSpec?.securityContext?.fsGroup;
  return { uid, gid, groups: [...new Set([gid, ...(fs === undefined ? [] : [fs])])] };
}

/** Por qué el kubelet se niega a crear el contenedor, si se niega. */
export function runAsRootError(pod: Obj, spec: Json, img: ImageDef): string | undefined {
  const nonRoot = spec.securityContext?.runAsNonRoot ?? pod.spec.securityContext?.runAsNonRoot;
  if (!nonRoot || identity(pod.spec, spec, img).uid !== 0) return undefined;
  return `container has runAsNonRoot and image will run as root (pod: "${pod.metadata.name}_${pod.metadata.namespace}(${pod.metadata.uid})", container: ${spec.name})`;
}

// ------------------------------------------------------------------ Pod Security

const containersOf = (spec: Json): Json[] => [...((spec.initContainers ?? []) as Json[]), ...((spec.containers ?? []) as Json[])];
const named = (cs: Json[]): string => `${cs.length > 1 ? 'containers' : 'container'} ${cs.map((c) => `"${c.name}"`).join(', ')}`;
const BASELINE_CAPS = ['AUDIT_WRITE', 'CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'FSETID', 'KILL', 'MKNOD', 'NET_BIND_SERVICE', 'SETFCAP', 'SETGID', 'SETPCAP', 'SETUID', 'SYS_CHROOT'];

/** Lo que incumple un Pod para un nivel, con las palabras del API server. */
export function podSecurityViolations(spec: Json, level: string): string[] {
  if (!['baseline', 'restricted'].includes(level)) return [];
  const cs = containersOf(spec);
  const sc = (c: Json) => c.securityContext ?? {};
  const pod = spec.securityContext ?? {};
  const out: string[] = [];
  const add = (bad: Json[], text: (who: string) => string) => bad.length && out.push(text(named(bad)));
  const host = ['hostNetwork', 'hostPID', 'hostIPC'].filter((k) => spec[k]);
  if (host.length) out.push(`host namespaces (${host.map((h) => `${h}=true`).join(', ')})`);
  const paths = ((spec.volumes ?? []) as Json[]).filter((v) => v.hostPath);
  if (paths.length) out.push(`hostPath volumes (${paths.length > 1 ? 'volumes' : 'volume'} ${paths.map((v) => `"${v.name}"`).join(', ')})`);
  add(cs.filter((c) => sc(c).privileged), (w) => `privileged (${w} must not set securityContext.privileged=true)`);
  const extra = cs.filter((c) => ((sc(c).capabilities?.add ?? []) as string[]).some((x) => !BASELINE_CAPS.includes(x)));
  add(extra, (w) => `non-default capabilities (${w} must not include ${extra.flatMap((c) => (sc(c).capabilities.add as string[]).filter((x) => !BASELINE_CAPS.includes(x)).map((x) => `"${x}"`)).join(', ')} in securityContext.capabilities.add)`);
  if (level === 'baseline') return out;
  add(cs.filter((c) => sc(c).allowPrivilegeEscalation !== false), (w) => `allowPrivilegeEscalation != false (${w} must set securityContext.allowPrivilegeEscalation=false)`);
  add(cs.filter((c) => !((sc(c).capabilities?.drop ?? []) as string[]).includes('ALL')), (w) => `unrestricted capabilities (${w} must set securityContext.capabilities.drop=["ALL"])`);
  add(cs.filter((c) => (sc(c).runAsNonRoot ?? pod.runAsNonRoot) !== true), (w) => `runAsNonRoot != true (pod or ${w} must set securityContext.runAsNonRoot=true)`);
  if (pod.runAsUser === 0) out.push('runAsUser=0 (pod must not set runAsUser=0)');
  add(cs.filter((c) => sc(c).runAsUser === 0), (w) => `runAsUser=0 (${w} must not set runAsUser=0)`);
  add(cs.filter((c) => !['RuntimeDefault', 'Localhost'].includes(sc(c).seccompProfile?.type ?? pod.seccompProfile?.type)), (w) => `seccompProfile (pod or ${w} must set securityContext.seccompProfile.type to "RuntimeDefault" or "Localhost")`);
  return out;
}
const levelOf = (s: K8sState, ns: string, mode: string): string => find(s, 'Namespace', undefined, ns)?.metadata.labels?.[`pod-security.kubernetes.io/${mode}`] ?? 'privileged';

/** Aviso al aplicar algo que crea Pods en un namespace con `warn`. */
export function podSecurityWarning(s: K8sState, ns: string, spec: Json): string | undefined {
  const level = levelOf(s, ns, 'warn');
  const bad = podSecurityViolations(spec, level);
  return bad.length ? `Warning: would violate PodSecurity "${level}:latest": ${bad.join(', ')}` : undefined;
}

// ------------------------------------------------------------------ SCC (OpenShift)

/** Bloque de UID de un Project: cada uno tiene el suyo. */
export const uidRange = (s: K8sState, ns: string): number => {
  const text = find(s, 'Namespace', undefined, ns)?.metadata.annotations?.['openshift.io/sa.scc.uid-range'];
  return Number(/^(\d+)/.exec(text ?? '')?.[1] ?? 1000000000);
};
export const projectAnnotations = (name: string): Record<string, string> => {
  const base = 1000000000 + 10000 * (hashOf(name) % 900 + 60);
  return { 'openshift.io/sa.scc.mcs': `s0:c${base % 37},c${base % 23}`, 'openshift.io/sa.scc.supplemental-groups': `${base}/10000`, 'openshift.io/sa.scc.uid-range': `${base}/10000` };
};

/** SCC que puede usar una ServiceAccount: las de todos, más las que le hayan dado. */
export function sccsFor(s: K8sState, user: string): Obj[] {
  return list(s, 'SecurityContextConstraints').filter((scc) => ((scc.groups ?? []) as string[]).some((g) => groupsOf(user).includes(g)) || (scc.users ?? []).includes(user) || (s.kind === 'openshift' && !isAdmin(user) && find(s, 'Namespace', undefined, user.split(':')[2] ?? '') && rulesFor(s, user, user.split(':')[2]).some((r) => grants(r, { verb: 'use', resource: 'securitycontextconstraints', group: 'security.openshift.io', name: scc.metadata.name }))));
}

/** Motivos por los que una SCC no vale para un Pod. Si vale, deja puestos UID y grupo. */
function tryScc(s: K8sState, scc: Obj, spec: Json, ns: string): { errors: string[]; spec: Json } {
  const name = scc.metadata.name;
  const out = clone(spec);
  const errors: string[] = [];
  const start = uidRange(s, ns);
  const strategy = scc.runAsUser?.type;
  containersOf(out).forEach((c, i) => {
    const at = `.containers[${i}]`;
    const sc = (c.securityContext ??= {});
    const uid = sc.runAsUser ?? out.securityContext?.runAsUser;
    if (strategy === 'MustRunAsRange') {
      if (uid === undefined) sc.runAsUser = start;
      else if (uid < start || uid >= start + 10000) errors.push(`provider "${name}": ${at}.runAsUser: Invalid value: ${uid}: must be in the ranges: [${start}, ${start + 9999}]`);
    } else if (strategy === 'MustRunAsNonRoot') {
      if (uid === 0) errors.push(`provider "${name}": ${at}.runAsUser: Invalid value: 0: running with the root UID is forbidden`);
      else sc.runAsNonRoot = true;
    }
    if (sc.privileged && !scc.allowPrivilegedContainer) errors.push(`provider "${name}": ${at}.privileged: Invalid value: true: Privileged containers are not allowed`);
    const add = ((sc.capabilities?.add ?? []) as string[]).filter((x) => !((scc.allowedCapabilities ?? []) as string[]).some((a) => a === '*' || a === x));
    for (const x of add) errors.push(`provider "${name}": ${at}.capabilities.add: Invalid value: "${x}": capability may not be added`);
    if (strategy === 'MustRunAsRange') {
      sc.allowPrivilegeEscalation ??= false;
      sc.capabilities = { ...sc.capabilities, drop: sc.capabilities?.drop ?? ['ALL'] };
      sc.runAsNonRoot ??= true;
    }
  });
  if (strategy === 'MustRunAsRange') out.securityContext = { ...out.securityContext, fsGroup: out.securityContext?.fsGroup ?? start, seccompProfile: out.securityContext?.seccompProfile ?? { type: 'RuntimeDefault' } };
  for (const v of (out.volumes ?? []) as Json[]) if (v.hostPath && !scc.allowHostDirVolumePlugin) errors.push(`provider "${name}": .spec.volumes[0]: Invalid value: "hostPath": hostPath volumes are not allowed to be used`);
  if (out.hostNetwork && !scc.allowHostNetwork) errors.push(`provider "${name}": .spec.securityContext.hostNetwork: Invalid value: true: Host network is not allowed to be used`);
  return { errors, spec: out };
}

// ------------------------------------------------------------------ admisión de un Pod

export interface Admission {
  error?: string;
  spec: Json;
  annotations?: Record<string, string>;
}

/** Última puerta antes de crear un Pod: ServiceAccount, Pod Security y, en OpenShift, SCC. */
export function admitPod(s: K8sState, ns: string, spec: Json): Admission {
  const sa = spec.serviceAccountName ?? 'default';
  if (!find(s, 'ServiceAccount', ns, sa)) return { error: `error looking up service account ${ns}/${sa}: serviceaccount "${sa}" not found`, spec };
  if (s.kind === 'openshift' && !/^(openshift|kube)-?/.test(ns)) {
    const user = serviceAccountUser(ns, sa);
    const allowed = sccsFor(s, user).sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || (a.rank ?? 0) - (b.rank ?? 0));
    const errors: string[] = [];
    for (const scc of allowed) {
      const r = tryScc(s, scc, spec, ns);
      if (!r.errors.length) return { spec: { ...r.spec, serviceAccountName: sa }, annotations: { 'openshift.io/scc': scc.metadata.name } };
      errors.push(...r.errors);
    }
    for (const scc of list(s, 'SecurityContextConstraints')) if (!allowed.includes(scc)) errors.push(`provider "${scc.metadata.name}": Forbidden: not usable by user or serviceaccount`);
    return { error: `unable to validate against any security context constraint: [${errors.join(', ')}]`, spec };
  }
  const level = levelOf(s, ns, 'enforce');
  const bad = podSecurityViolations(spec, level);
  if (bad.length) return { error: `violates PodSecurity "${level}:latest": ${bad.join(', ')}`, spec };
  return { spec: { ...spec, serviceAccountName: sa } };
}

// ------------------------------------------------------------------ NetworkPolicy

export const selectorMatches = (sel: Json, labels: Record<string, string> | undefined): boolean => !sel || !Object.keys(sel).length || ((!sel.matchLabels || matches(labels, sel.matchLabels)) && ((sel.matchExpressions ?? []) as Json[]).every((e) => (e.operator === 'In' ? e.values.includes(labels?.[e.key]) : e.operator === 'NotIn' ? !e.values.includes(labels?.[e.key]) : e.operator === 'Exists' ? e.key in (labels ?? {}) : !(e.key in (labels ?? {})))));
export const policiesFor = (s: K8sState, pod: Obj, type: 'Ingress' | 'Egress'): Obj[] =>
  list(s, 'NetworkPolicy', pod.metadata.namespace).filter((p) => selectorMatches(p.spec.podSelector, pod.metadata.labels) && ((p.spec.policyTypes ?? ['Ingress', ...(p.spec.egress ? ['Egress'] : [])]) as string[]).includes(type));

function peerMatches(s: K8sState, peer: Json, policy: Obj, other: Obj | undefined): boolean {
  if (!other || peer.ipBlock) return Boolean(peer.ipBlock?.cidr === '0.0.0.0/0');
  const ns = find(s, 'Namespace', undefined, other.metadata.namespace!);
  const nsOk = peer.namespaceSelector ? selectorMatches(peer.namespaceSelector, ns?.metadata.labels) : other.metadata.namespace === policy.metadata.namespace;
  return nsOk && (!peer.podSelector || selectorMatches(peer.podSelector, other.metadata.labels));
}
function ruleAllows(s: K8sState, rule: Json, peers: Json[] | undefined, policy: Obj, other: Obj | undefined, port: number, target: Obj | undefined): boolean {
  const named = (p: Json) => ((target?.spec.containers ?? []) as Json[]).flatMap((c) => c.ports ?? []).some((x: Json) => x.name === p && x.containerPort === port);
  const portOk = !rule.ports?.length || (rule.ports as Json[]).some((p) => p.port === undefined || p.port === port || named(p.port) || (p.endPort && port >= p.port && port <= p.endPort));
  return portOk && (!peers?.length || peers.some((x) => peerMatches(s, x, policy, other)));
}

/** ¿Deja la red pasar de un Pod (o de fuera) a otro en ese puerto? Las políticas suman permisos; nunca los quitan. */
export function networkAllows(s: K8sState, from: Obj | undefined, to: Obj, port: number): boolean {
  const inbound = policiesFor(s, to, 'Ingress');
  if (inbound.length && !inbound.some((p) => ((p.spec.ingress ?? []) as Json[]).some((r) => ruleAllows(s, r, r.from, p, from, port, to)))) return false;
  const outbound = from ? policiesFor(s, from, 'Egress') : [];
  return !outbound.length || outbound.some((p) => ((p.spec.egress ?? []) as Json[]).some((r) => ruleAllows(s, r, r.to, p, to, port, to)));
}
/** Una política de salida que no abre el 53 deja al Pod sin DNS. */
export function dnsAllowed(s: K8sState, from: Obj): boolean {
  const outbound = policiesFor(s, from, 'Egress');
  const dns = list(s, 'Pod', 'kube-system').find((p) => p.metadata.labels?.['k8s-app'] === 'kube-dns');
  return !outbound.length || outbound.some((p) => ((p.spec.egress ?? []) as Json[]).some((r) => ruleAllows(s, r, r.to, p, dns, 53, dns)));
}

