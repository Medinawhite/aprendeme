/** Tablas y `describe` de entrada de tráfico y seguridad. */
import { formatTable } from '@core/sim';
import { backendText, classOf, gatewayReady, parentsOf, routeHost } from './entry';
import { find, timestamp, type Json, type Obj } from './state';
import { eventLines, headLines, mapLines, pad, selectorText, since, type KindView } from './viewkit';

const hosts = (o: Obj): string => [...new Set(((o.spec.rules ?? []) as Json[]).map((r) => r.host ?? '*'))].join(',') || '*';
const selText = (sel: Json): string => [...Object.entries((sel?.matchLabels ?? {}) as Record<string, string>).map(([k, v]) => `${k}=${v}`), ...((sel?.matchExpressions ?? []) as Json[]).map((e) => `${e.key} ${String(e.operator).toLowerCase()} (${(e.values ?? []).join(',')})`)].join(',') || '<none>';
const subjects = (o: Obj, kind: string): string => ((o.subjects ?? []) as Json[]).filter((x) => x.kind === kind).map((x) => (kind === 'ServiceAccount' ? `${x.namespace}/${x.name}` : x.name)).join(', ');

function ruleTable(o: Obj): string[] {
  const rows = ((o.rules ?? []) as Json[]).flatMap((r) => ((r.resources ?? []) as string[]).map((res) => [`  ${res}${r.apiGroups?.[0] && r.apiGroups[0] !== '*' ? `.${r.apiGroups[0]}` : r.apiGroups?.[0] === '*' ? '.*' : ''}`, '[]', `[${(r.resourceNames ?? []).join(' ')}]`, `[${(r.verbs ?? []).join(' ')}]`]));
  return ['PolicyRule:', ...formatTable(['  Resources', 'Non-Resource URLs', 'Resource Names', 'Verbs'], [['  ---------', '-----------------', '--------------', '-----'], ...rows], 2)];
}
const role: KindView = { head: ['NAME', 'CREATED AT'], row: (_s, o) => [o.metadata.name, timestamp(o.metadata.created)], describe: (_s, o) => [`${pad('Name', 14)}${o.metadata.name}`, ...mapLines('Labels', o.metadata.labels, 14), ...mapLines('Annotations', o.metadata.annotations, 14), ...ruleTable(o)] };
const binding: KindView = {
  head: ['NAME', 'ROLE', 'AGE'], wide: ['USERS', 'GROUPS', 'SERVICEACCOUNTS'],
  row: (s, o, wide) => [o.metadata.name, `${o.roleRef.kind}/${o.roleRef.name}`, since(s, o), ...(wide ? ['User', 'Group', 'ServiceAccount'].map((k) => subjects(o, k)) : [])],
  describe: (_s, o) => [
    `${pad('Name', 14)}${o.metadata.name}`, ...mapLines('Labels', o.metadata.labels, 14), ...mapLines('Annotations', o.metadata.annotations, 14), 'Role:', `  Kind:  ${o.roleRef.kind}`, `  Name:  ${o.roleRef.name}`, 'Subjects:',
    ...formatTable(['  Kind', 'Name', 'Namespace'], [['  ----', '----', '---------'], ...((o.subjects ?? []) as Json[]).map((x) => [`  ${x.kind}`, x.name, x.namespace ?? ''])], 2),
  ],
};

function peers(list: Json[] | undefined, word: 'From' | 'To'): string[] {
  if (!list?.length) return [`    ${word}: <any> (traffic not restricted by ${word === 'From' ? 'source' : 'destination'})`];
  return list.flatMap((p) => [`    ${word}:`, ...(p.namespaceSelector ? [`      NamespaceSelector: ${selText(p.namespaceSelector)}`] : []), ...(p.podSelector ? [`      PodSelector: ${selText(p.podSelector)}`] : []), ...(p.ipBlock ? ['      IPBlock:', `        CIDR: ${p.ipBlock.cidr}`] : [])]);
}
function direction(rules: Json[] | undefined, word: 'From' | 'To'): string[] {
  if (!rules?.length) return [`    <none> (Selected pods are isolated for ${word === 'From' ? 'ingress' : 'egress'} connectivity)`];
  return rules.flatMap((r, i) => [...(i ? ['    ----------'] : []), ...(r.ports?.length ? (r.ports as Json[]).map((p) => `    To Port: ${p.port}/${p.protocol ?? 'TCP'}`) : ['    To Port: <any> (traffic allowed to all ports)']), ...peers(word === 'From' ? r.from : r.to, word)]);
}

export const entryViews: Record<string, KindView> = {
  IngressClass: { head: ['NAME', 'CONTROLLER', 'PARAMETERS', 'AGE'], row: (s, o) => [o.metadata.name, o.spec.controller, '<none>', since(s, o)], describe: (s, o) => [...headLines(o, 14), `${pad('Controller', 14)}${o.spec.controller}`, ...eventLines(s, o)] },
  Ingress: {
    head: ['NAME', 'CLASS', 'HOSTS', 'ADDRESS', 'PORTS', 'AGE'],
    row: (s, o) => [o.metadata.name, o.spec.ingressClassName ?? '<none>', hosts(o), classOf(s, o) ? s.cluster.entry.ingress : '', o.spec.tls?.length ? '80, 443' : '80', since(s, o)],
    status: (s, o) => ({ loadBalancer: classOf(s, o) ? { ingress: [{ ip: s.cluster.entry.ingress }] } : {} }),
    describe(s, o) {
      const ns = o.metadata.namespace!;
      const rows = ((o.spec.rules ?? []) as Json[]).flatMap((r) => [[`  ${r.host ?? '*'}`, '', ''], ...((r.http?.paths ?? []) as Json[]).map((p) => ['', p.path ?? '/', backendText(s, ns, p.backend)])]);
      const tls = (o.spec.tls ?? []) as Json[];
      return [
        ...headLines(o).slice(0, 2), `${pad('Address')}${classOf(s, o) ? s.cluster.entry.ingress : ''}`, `${pad('Ingress Class')}${o.spec.ingressClassName ?? '<none>'}`, `${pad('Default backend')}${o.spec.defaultBackend ? backendText(s, ns, o.spec.defaultBackend) : '<default>'}`,
        ...(tls.length ? ['TLS:', ...tls.map((t) => `  ${t.secretName ?? 'SNI routes'} terminates ${(t.hosts ?? []).join(',')}`)] : []), 'Rules:', ...formatTable(['  Host', 'Path', 'Backends'], [['  ----', '----', '--------'], ...rows], 2), ...mapLines('Annotations', o.metadata.annotations), ...eventLines(s, o),
      ];
    },
  },
  GatewayClass: { head: ['NAME', 'CONTROLLER', 'ACCEPTED', 'AGE'], row: (s, o) => [o.metadata.name, o.spec.controllerName, 'True', since(s, o)] },
  Gateway: {
    head: ['NAME', 'CLASS', 'ADDRESS', 'PROGRAMMED', 'AGE'],
    row: (s, o) => [o.metadata.name, o.spec.gatewayClassName, gatewayReady(s, o) ? s.cluster.entry.gateway : '', gatewayReady(s, o) ? 'True' : 'Unknown', since(s, o)],
    status: (s, o) => (gatewayReady(s, o) ? { addresses: [{ type: 'IPAddress', value: s.cluster.entry.gateway }], conditions: [{ type: 'Accepted', status: 'True' }, { type: 'Programmed', status: 'True' }] } : { conditions: [{ type: 'Accepted', status: 'Unknown', reason: 'Pending', message: 'Waiting for controller' }] }),
    describe: (s, o) => [...headLines(o), `${pad('Gateway Class')}${o.spec.gatewayClassName}`, 'Listeners:', ...((o.spec.listeners ?? []) as Json[]).map((l) => `  ${l.name}  ${l.protocol}:${l.port}${l.hostname ? `  ${l.hostname}` : ''}`), `${pad('Programmed')}${gatewayReady(s, o) ? 'True' : 'Unknown (Waiting for controller)'}`, ...eventLines(s, o)],
  },
  HTTPRoute: {
    head: ['NAME', 'HOSTNAMES', 'AGE'],
    row: (s, o) => [o.metadata.name, o.spec.hostnames?.length ? JSON.stringify(o.spec.hostnames) : '', since(s, o)],
    status(s, o) {
      const refs = ((o.spec.rules ?? []) as Json[]).flatMap((r) => (r.backendRefs ?? []) as Json[]);
      const missing = refs.find((r) => !find(s, 'Service', r.namespace ?? o.metadata.namespace, r.name));
      return { parents: parentsOf(s, o).map((g, i) => ({ parentRef: o.spec.parentRefs[i], conditions: [{ type: 'Accepted', status: g ? 'True' : 'False', reason: g ? 'Accepted' : 'NoMatchingParent' }, { type: 'ResolvedRefs', status: missing ? 'False' : 'True', reason: missing ? 'BackendNotFound' : 'ResolvedRefs', ...(missing ? { message: `service "${missing.name}" not found` } : {}) }] })) };
    },
    describe(s, o) {
      const parents = entryViews.HTTPRoute!.status!(s, o).parents as Json[];
      return [...headLines(o), `${pad('Hostnames')}${(o.spec.hostnames ?? []).join(', ') || '*'}`, 'Rules:', ...((o.spec.rules ?? []) as Json[]).flatMap((r) => [`  Matches: ${((r.matches ?? [{}]) as Json[]).map((m) => m.path?.value ?? '/').join(', ')}`, ...((r.backendRefs ?? []) as Json[]).map((b) => `    ${b.name}:${b.port}  weight=${b.weight ?? 1}`)]), 'Parents:', ...parents.flatMap((p) => [`  ${p.parentRef.name}`, ...(p.conditions as Json[]).map((c) => `    ${c.type}: ${c.status} (${c.reason})${c.message ? ` ${c.message}` : ''}`)]), ...eventLines(s, o)];
    },
  },
  Route: {
    head: ['NAME', 'HOST/PORT', 'PATH', 'SERVICES', 'PORT', 'TERMINATION', 'WILDCARD'],
    row(s, o) {
      const tls = o.spec.tls;
      return [o.metadata.name, routeHost(s, o), o.spec.path ?? '', o.spec.to?.name ?? '', String(o.spec.port?.targetPort ?? '<all>'), tls ? `${tls.termination}${tls.insecureEdgeTerminationPolicy && tls.insecureEdgeTerminationPolicy !== 'None' ? `/${tls.insecureEdgeTerminationPolicy}` : ''}` : '', 'None'];
    },
    status: (s, o) => ({ ingress: [{ conditions: [{ status: 'True', type: 'Admitted' }], host: routeHost(s, o), routerName: 'default' }] }),
    describe(s, o) {
      const svc = find(s, 'Service', o.metadata.namespace, o.spec.to?.name);
      const ends = svc ? backendText(s, o.metadata.namespace!, { service: { name: svc.metadata.name, port: { number: svc.spec.ports?.[0]?.port } } }).replace(/^[^(]*\(|\)$/g, '') : '';
      return [...headLines(o, 24), `${pad('Requested Host', 24)}${routeHost(s, o)}`, `${' '.repeat(26)}exposed on router default (host router-default.${s.cluster.entry.domain})`, `${pad('Path', 24)}${o.spec.path ?? '<none>'}`, `${pad('TLS Termination', 24)}${o.spec.tls?.termination ?? '<none>'}`, `${pad('Insecure Policy', 24)}${o.spec.tls?.insecureEdgeTerminationPolicy ?? '<none>'}`, `${pad('Endpoint Port', 24)}${o.spec.port?.targetPort ?? '<all endpoint ports>'}`, '', `${pad('Service', 11)}${o.spec.to?.name}`, `${pad('Weight', 11)}100 (100%)`, `${pad('Endpoints', 11)}${svc ? ends || '<none>' : `<error: services "${o.spec.to?.name}" not found>`}`];
    },
  },
  ServiceAccount: { head: ['NAME', 'AGE'], row: (s, o) => [o.metadata.name, since(s, o)], describe: (s, o) => [...headLines(o, 21), `${pad('Image pull secrets', 21)}<none>`, ...eventLines(s, o)] },
  Role: role, ClusterRole: role, RoleBinding: binding, ClusterRoleBinding: binding,
  NetworkPolicy: {
    head: ['NAME', 'POD-SELECTOR', 'AGE'],
    row: (s, o) => [o.metadata.name, selText(o.spec.podSelector), since(s, o)],
    describe(_s, o) {
      const types = (o.spec.policyTypes ?? ['Ingress', ...(o.spec.egress ? ['Egress'] : [])]) as string[];
      const sel = selText(o.spec.podSelector);
      return [
        ...headLines(o, 14).slice(0, 2), `${pad('Created on', 14)}${timestamp(o.metadata.created)}`, ...headLines(o, 14).slice(2), 'Spec:', `  PodSelector:     ${sel === '<none>' ? '<none> (Allowing the specific traffic to all pods in this namespace)' : sel}`,
        ...(types.includes('Ingress') ? ['  Allowing ingress traffic:', ...direction(o.spec.ingress, 'From')] : ['  Not affecting ingress traffic']), ...(types.includes('Egress') ? ['  Allowing egress traffic:', ...direction(o.spec.egress, 'To')] : ['  Not affecting egress traffic']), `  Policy Types: ${types.join(', ')}`,
      ];
    },
  },
};
export { selectorText };
