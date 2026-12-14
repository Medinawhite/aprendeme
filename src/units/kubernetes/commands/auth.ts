/** `kubectl auth`, y los `create` de RBAC, ServiceAccounts, Ingress y certificados. */
import { formatTable, normalizePath } from '@core/sim';
import { KubeError } from '../api';
import { findKind, type KindDef } from '../data';
import { can, currentUser, forbidden, isAdmin, requestFor, rulesFor, serviceAccountUser, type Request } from '../security';
import { emit, encode64, errLines, fail, find, ok, simFail, suffix, type Json, type Out } from '../state';
import { notFound } from '../api';
import { one, on, type Ctx, UsageError } from './args';

/** Quién hace la petición: `--as`, o el usuario del contexto. */
export const actor = (c: Ctx): string => one(c.a, 'as') ?? currentUser(c.s);

/** Corta la petición si RBAC no la permite. */
export function guard(c: Ctx, verb: string, kind: KindDef, name?: string, ns = c.ns, sub?: string): void {
  const user = actor(c);
  if (isAdmin(user)) return;
  const q = requestFor(kind, verb, on(c.a, 'all-namespaces') ? undefined : ns, name, sub);
  // Sobre un namespace concreto mandan los permisos que se tengan dentro de él.
  if (name && ['Namespace', 'Project'].includes(kind.kind)) q.namespace = name;
  if (!can(c.s, user, q)) throw new KubeError(`Error from server (Forbidden): ${forbidden(user, q)}`);
}

/** `pods`, `deployments.apps`, `pods/log` → petición. */
function parseResource(token: string): { resource: string; group: string; kind?: KindDef } {
  const [base, sub] = token.split('/') as [string, string?];
  const kind = findKind(base);
  if (!kind) return { resource: token, group: base.split('.').slice(1).join('.') };
  return { resource: `${kind.plural}${sub ? `/${sub}` : ''}`, group: kind.group, kind };
}

export function auth(c: Ctx): Out {
  const { s, a } = c;
  const [sub, verb, target, extra] = a.pos;
  const user = actor(c);
  if (sub === 'whoami') return ok(...formatTable(['ATTRIBUTE', 'VALUE'], [['Username', user], ['Groups', isAdmin(user) ? '[system:masters system:authenticated]' : '[system:authenticated]']]));
  if (sub !== 'can-i') return sub ? simFail(`auth ${sub} no está disponible en este lab.`) : fail("error: must specify a subcommand. See 'kubectl auth -h' for help and examples");
  if (on(a, 'list')) {
    const rules = isAdmin(user) ? [{ apiGroups: ['*'], resources: ['*'], verbs: ['*'] }] : rulesFor(s, user, c.ns);
    emit(s, `can-i:${user}:list`);
    const rows = rules.flatMap((r: Json) => ((r.resources ?? []) as string[]).map((res) => [`${res}${r.apiGroups?.[0] ? `.${r.apiGroups[0]}` : ''}`, '[]', `[${(r.resourceNames ?? []).join(' ')}]`, `[${r.verbs.join(' ')}]`]));
    const own = ['selfsubjectreviews.authentication.k8s.io', 'selfsubjectaccessreviews.authorization.k8s.io', 'selfsubjectrulesreviews.authorization.k8s.io'].map((r) => [r, '[]', '[]', '[create]']);
    return ok(...formatTable(['Resources', 'Non-Resource URLs', 'Resource Names', 'Verbs'], [...rows, ...own]));
  }
  if (!verb || !target) return fail('error: you must specify two arguments: verb resource or verb resource/resourceName.\nSee \'kubectl auth can-i -h\' for help and examples.');
  const [type, slash] = target.split('/') as [string, string?];
  const sub2 = one(a, 'subresource');
  const named = slash && !['log', 'exec', 'scale', 'portforward', 'status'].includes(slash) ? slash : extra;
  const p = parseResource(named && slash === named ? type : target);
  const q: Request = { verb, resource: `${p.resource}${sub2 ? `/${sub2}` : ''}`, group: p.group, ...(p.kind?.namespaced === false || on(a, 'all-namespaces') ? {} : { namespace: c.ns }), ...(named ? { name: named } : {}) };
  const lines = [...(p.kind || target === '*' ? [] : errLines(`Warning: the server doesn't have a resource type '${type}'`)), ...(p.kind?.namespaced === false ? errLines(`Warning: resource '${p.kind.plural}' is not namespace scoped${p.kind.group ? ` in group '${p.kind.group}'` : ''}`) : [])].map((l) => ({ ...l, kind: 'warn' as const }));
  const yes = can(s, user, q);
  emit(s, `can-i:${user}:${verb}:${q.resource}:${yes ? 'yes' : 'no'}`);
  return { lines: [...lines, { text: yes ? 'yes' : 'no' }], code: yes ? 0 : 1 };
}

const list = (c: Ctx, k: string): string[] => (c.a.flags.get(k) ?? []).flatMap((v) => v.split(',')).filter(Boolean);

function rules(c: Ctx): Json[] {
  const verbs = list(c, 'verb');
  const resources = list(c, 'resource');
  if (!verbs.length) throw new KubeError('error: at least one verb must be specified');
  if (!resources.length) throw new KubeError('error: at least one resource must be specified');
  const groups = new Map<string, string[]>();
  for (const r of resources) {
    const p = parseResource(r);
    if (!p.kind) throw new KubeError(`error: the server doesn't have a resource type "${r}"`);
    groups.set(p.group, [...(groups.get(p.group) ?? []), p.resource]);
  }
  const names = list(c, 'resource-name');
  return [...groups].map(([g, res]) => ({ apiGroups: [g], ...(names.length ? { resourceNames: names } : {}), resources: res, verbs }));
}

function subjects(c: Ctx): Json[] {
  const out: Json[] = [
    ...list(c, 'user').map((name) => ({ apiGroup: 'rbac.authorization.k8s.io', kind: 'User', name })), ...list(c, 'group').map((name) => ({ apiGroup: 'rbac.authorization.k8s.io', kind: 'Group', name })),
    ...list(c, 'serviceaccount').map((v) => {
      const [namespace, name] = v.split(':');
      if (!name) throw new KubeError('error: serviceaccount must be <namespace>:<name>');
      return { kind: 'ServiceAccount', name, namespace };
    }),
  ];
  return out;
}

const pem = (c: Ctx, flag: string): string => {
  const path = one(c.a, flag);
  const text = path && c.s.files[normalizePath(path)];
  if (!path) throw new KubeError(`error: ${flag === 'cert' ? 'key and cert must be specified' : 'key and cert must be specified'}`);
  if (text === undefined) throw new KubeError(`error: open ${path}: no such file or directory`);
  if (!text.includes('-----BEGIN')) throw new KubeError('error: tls: failed to find any PEM data in certificate input');
  return text;
};

/** Manifiesto que construye `kubectl create <tipo>`, o `undefined` si no es de los de aquí. */
export function securityDoc(c: Ctx, type: string, names: string[]): Json | Out | undefined {
  const need = (n: string | undefined): string => {
    if (!n) throw new UsageError(`error: exactly one NAME is required, got 0\nSee 'kubectl create ${type} -h' for help and examples`);
    return n;
  };
  const rbac = (kind: string, extra: Json): Json => ({ apiVersion: 'rbac.authorization.k8s.io/v1', kind, metadata: { name: need(names[0]) }, ...extra });
  const ref = (): Json => {
    const role = one(c.a, 'role');
    const cluster = one(c.a, 'clusterrole');
    if (Boolean(role) === Boolean(cluster)) throw new KubeError('error: exactly one of clusterrole or role must be specified');
    return { apiGroup: 'rbac.authorization.k8s.io', kind: role ? 'Role' : 'ClusterRole', name: role ?? cluster };
  };
  switch (type) {
    case 'role':
      return rbac('Role', { rules: rules(c) });
    case 'clusterrole':
      return rbac('ClusterRole', { rules: rules(c) });
    case 'rolebinding':
      return rbac('RoleBinding', { roleRef: ref(), subjects: subjects(c) });
    case 'clusterrolebinding':
      return rbac('ClusterRoleBinding', { roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'ClusterRole', name: one(c.a, 'clusterrole') ?? '' }, subjects: subjects(c) });
    case 'serviceaccount':
    case 'sa':
      return { apiVersion: 'v1', kind: 'ServiceAccount', metadata: { name: need(names[0]) } };
    case 'token': {
      const name = need(names[0]);
      if (!find(c.s, 'ServiceAccount', c.ns, name)) throw notFound(findKind('sa')!, name);
      const part = (o: Json) => encode64(JSON.stringify(o)).replace(/=+$/, '');
      return ok(`${part({ alg: 'RS256', typ: 'JWT' })}.${part({ sub: serviceAccountUser(c.ns, name), aud: ['https://kubernetes.default.svc'], exp: 3600 })}.${suffix(c.s.rng, 43)}`);
    }
    case 'ingress':
    case 'ing': {
      const name = need(names[0]);
      const given = c.a.flags.get('rule') ?? [];
      if (!given.length) throw new KubeError('error: not enough information provided: every ingress has to either specify a default-backend (which catches all traffic) or a list of rules (which catch specific paths)');
      const tls: Json[] = [];
      const parsed = given.map((r) => {
        const m = /^([^/=]*)(\/[^=]*)=([^:]+):([^,]+)(?:,tls(?:=(.+))?)?$/.exec(r);
        if (!m) throw new KubeError(`error: rule ${r} is invalid and should be in format host/path=svcname:svcport[,tls[=secret]]`);
        if (r.includes(',tls')) tls.push({ hosts: [m[1]], ...(m[5] ? { secretName: m[5] } : {}) });
        const prefix = m[2]!.endsWith('*');
        return { host: m[1], path: { backend: { service: { name: m[3], port: /^\d+$/.test(m[4]!) ? { number: Number(m[4]) } : { name: m[4] } } }, path: prefix ? m[2]!.slice(0, -1) || '/' : m[2], pathType: prefix ? 'Prefix' : 'Exact' } };
      });
      const hosts = [...new Set(parsed.map((p) => p.host))];
      const cls = one(c.a, 'class');
      return { apiVersion: 'networking.k8s.io/v1', kind: 'Ingress', metadata: { name }, spec: { ...(cls ? { ingressClassName: cls } : {}), rules: hosts.map((host) => ({ ...(host ? { host } : {}), http: { paths: parsed.filter((p) => p.host === host).map((p) => p.path) } })), ...(tls.length ? { tls } : {}) } };
    }
    case 'secret-tls':
      return { apiVersion: 'v1', kind: 'Secret', metadata: { name: need(names[1]) }, type: 'kubernetes.io/tls', data: { 'tls.crt': encode64(pem(c, 'cert')), 'tls.key': encode64(pem(c, 'key')) } };
    default:
      return undefined;
  }
}
export const isOut = (x: Json): x is Out => Boolean(x && Array.isArray(x.lines));
