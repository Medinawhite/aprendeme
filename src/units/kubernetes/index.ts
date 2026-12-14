/**
 * Unidad Kubernetes: un clúster en miniatura (kubernetes-spec §4) registrado como plugin.
 * Los comandos escriben objetos; los controladores los reconcilian. Determinista: PRNG con semilla por lab.
 */
import { createRng, nextInt, normalizePath, type SimResult, type UnitSimulator } from '@core/sim';
import type { UnitPlugin } from '@core/units';
import { applyObject, checkManifest, parseManifest } from './api';
import { kubernetesChecks } from './checks';
import { contextFor, leaveHint, sessionPrompt } from './commands/container';
import { helmCommands } from './commands/helm';
import { endSession, kubectlCommands, sessionLine } from './commands/kubectl';
import { ocCommands } from './commands/oc';
import { hostCommands, runLine } from './commands/shell';
import { advance, settle } from './controllers';
import { addRepo } from './gitops';
import { clusters, kinds, type NodeDef } from './data';
import { newContainer } from './kubelet';
import { createProject } from './openshift';
import { isAdmin, newNamespace } from './security';
import { addObj, clone, find, list, type K8sState } from './state';
import { createClasses } from './storage';

const PROMPT = 'dev@aprendeme:~/lab$ ';

interface Setup {
  cluster?: string;
  namespace?: string;
  manifests?: string[];
  nodes?: Partial<NodeDef>[];
  /** Uso de CPU de cada Deployment, en % del request de sus Pods. */
  load?: Record<string, number>;
  /** Con qué usuario se empieza. */
  user?: string;
  /** Repositorio Git → carpeta del lab que es su copia de trabajo. */
  git?: Record<string, string>;
  /** Comandos ya ejecutados, después de los manifiestos: releases de Helm instaladas, builds… */
  commands?: string[];
}

/** Segundos entre un manifiesto del `setup` y el siguiente, y los que pasan antes de empezar. */
const SETUP_GAP = 90;
const SETUP_AGE = 240;

function createState(setup: unknown, files: Record<string, string>): K8sState {
  const cfg = (setup ?? {}) as Setup;
  const kind = cfg.cluster ?? 'kubernetes';
  const cluster = clusters[kind];
  if (!cluster) throw new Error(`simulador: no existe el clúster "${kind}"`);
  const user = cfg.user ?? cluster.context.user;
  const s: K8sState = {
    kind, cluster, nodes: clone(cluster.nodes), objs: [], rt: {}, applied: {}, disks: {}, jobs: {}, cronRuns: {}, hits: 0, load: {}, hpa: {}, releases: [], git: {}, apps: {}, builds: {}, files: Object.fromEntries(Object.entries(files).map(([p, t]) => [normalizePath(p), t])),
    namespace: cfg.namespace ?? 'default', contexts: [{ ...cluster.context, user, ...(cfg.namespace ? { namespace: cfg.namespace } : {}) }], currentContext: cluster.context.name,
    clusterEvents: [], forwards: [], session: null, clock: -cluster.ageDays * 86400, rng: createRng(JSON.stringify({ setup, files: Object.keys(files).sort() })), ipCount: 0, history: [], emitted: [],
  };
  if (cfg.nodes) s.nodes = cfg.nodes.map((n, i) => ({ ...clone(cluster.nodes[Math.min(i + 1, cluster.nodes.length - 1)]!), ip: `10.0.0.${11 + i}`, ...n, labels: { 'kubernetes.io/hostname': n.name ?? `worker-${i + 1}`, 'kubernetes.io/os': 'linux', ...n.labels }, taints: n.taints ?? [] }));
  for (const name of cluster.namespaces) newNamespace(s, name);
  addObj(s, { apiVersion: 'v1', kind: 'Service', metadata: { name: 'kubernetes', namespace: 'default' }, spec: { type: 'ClusterIP', clusterIP: `${cluster.net.service}.0.1`, ports: [{ name: 'https', port: 443, protocol: 'TCP', targetPort: 6443 }] } });
  for (const p of cluster.systemPods.filter((x) => s.nodes.some((n) => n.name === x.node))) {
    const name = p.image.split('/').pop()!.split(':')[0]!;
    const pod = addObj(s, { apiVersion: 'v1', kind: 'Pod', metadata: { name: p.name, namespace: 'kube-system', labels: { 'k8s-app': name === 'coredns' ? 'kube-dns' : name } }, spec: { containers: [{ name, image: p.image }], nodeName: p.node } });
    s.rt[pod.metadata.uid] = { fixed: true, scheduledAt: s.clock, ip: s.nodes.find((n) => n.name === p.node)!.ip, containers: [{ ...newContainer(name, false), state: 'running', startedAt: s.clock, started: true }] };
  }
  createClasses(s);
  for (const o of cluster.objects) addObj(s, clone(o));
  s.clock = 0;
  if (cfg.namespace && !find(s, 'Namespace', undefined, cfg.namespace)) {
    if (kind === 'openshift' && !isAdmin(user)) createProject(s, cfg.namespace, user);
    else newNamespace(s, cfg.namespace);
  }
  for (const [url, dir] of Object.entries(cfg.git ?? {})) addRepo(s, url, dir);
  cfg.manifests?.forEach((text, i) => {
    if (i) advance(s, SETUP_GAP);
    for (const doc of parseManifest(text, 'setup')) applyObject(s, checkManifest(doc, 'setup'), s.namespace, 'setup');
    settle(s);
  });
  for (const line of cfg.commands ?? []) {
    runLine(s, line);
    advance(s, SETUP_GAP);
  }
  if (cfg.manifests?.length || cfg.commands?.length) advance(s, SETUP_AGE);
  for (const [key, pct] of Object.entries(cfg.load ?? {})) {
    const [ns, name] = key.includes('/') ? (key.split('/') as [string, string]) : [s.namespace, key];
    s.load[`${ns}/${name}`] = pct * (find(s, 'Deployment', ns, name)?.spec.replicas ?? 1);
  }
  s.emitted = [];
  return s;
}

function run(s: K8sState, line: string): SimResult {
  s.emitted = [];
  const text = line.trim();
  if (!text) return { lines: [] };
  s.history.push(text);
  advance(s, nextInt(s.rng, 3, 7));
  if (s.session) {
    if (/^exit(\s+\d+)?$/.test(text)) return { lines: [{ text: 'exit', kind: 'dim' }, ...endSession(s).lines], events: [...s.emitted] };
    if (text === 'clear') return { lines: [], clear: true };
    if (/^kubectl\b/.test(text)) return { lines: [{ text: 'sh: kubectl: not found', kind: 'err' }, leaveHint] };
    const r = sessionLine(s, line)!;
    return { lines: r.lines, events: [...s.emitted] };
  }
  const r = runLine(s, line);
  settle(s);
  return { lines: r.lines, ...(r.clear ? { clear: true } : {}), events: [...s.emitted] };
}

const SUBS: Record<string, string[]> = {
  create: ['namespace', 'deployment', 'configmap', 'secret', 'service', 'job', 'cronjob'], rollout: ['status', 'history', 'undo', 'restart'], set: ['image', 'env', 'resources'],
  config: ['get-contexts', 'current-context', 'use-context', 'set-context', 'view'], top: ['pod', 'node'], auth: ['can-i', 'whoami'],
};
const FLAGS = ['--namespace=', '--all-namespaces', '--show-labels', '--selector=', '--image=', '--replicas=', '--previous', '--from-literal=', '--port=', '--target-port=', '--overwrite', '--sort-by=.lastTimestamp', '--dry-run=client', '--restart=Never', '--schedule=', '--from=', '--for=condition='];

const HELM_FLAGS = ['--namespace', '--create-namespace', '--set', '--values', '--wait', '--timeout', '--install', '--rollback-on-failure', '--dry-run', '--revision'];

function complete(s: K8sState, partial: string): string[] {
  const words = partial.split(/\s+/);
  const last = words.at(-1) ?? '';
  const prefix = partial.slice(0, partial.length - last.length);
  let pool: string[];
  if (s.session) pool = ['ls', 'cat', 'echo', 'touch', 'mkdir', 'rm', 'df', 'env', 'curl', 'wget', 'nslookup', 'nc', 'whoami', 'id', 'exit'];
  else if (words.length === 1) pool = hostCommands;
  else if (words[0] === 'helm') pool = words.length === 2 ? helmCommands : last.startsWith('-') ? HELM_FLAGS : [...s.releases.map((r) => r.name), ...Object.keys(s.files).filter((f) => f.endsWith('Chart.yaml')).map((f) => `./${f.slice(0, -11)}`), ...Object.keys(s.files)];
  else if (!['kubectl', 'k', 'oc'].includes(words[0]!)) pool = Object.keys(s.files);
  else if (words.length === 2) pool = words[0] === 'oc' ? ocCommands : kubectlCommands;
  else if (last.startsWith('--')) pool = FLAGS;
  else if (['-n', '--namespace'].includes(words.at(-2)!)) pool = list(s, 'Namespace').map((o) => o.metadata.name);
  else if (words.at(-2) === '-f') pool = Object.keys(s.files);
  else if (words.length === 3 && SUBS[words[1]!]) pool = SUBS[words[1]!]!;
  else if (last.includes('/')) pool = s.objs.filter((o) => o.metadata.namespace === s.namespace).map((o) => `${o.kind.toLowerCase()}/${o.metadata.name}`);
  else {
    const type = kinds.find((k) => words.slice(1, -1).some((w) => w === k.plural || w === k.singular || k.short.includes(w)));
    const direct = ['logs', 'exec'].includes(words[1]!);
    if (type || direct) pool = type?.kind === 'Node' ? s.nodes.map((n) => n.name) : list(s, type?.kind ?? 'Pod', s.namespace).map((o) => o.metadata.name);
    else pool = kinds.flatMap((k) => [k.plural, k.singular]);
  }
  return [...new Set(pool)].filter((w) => w.startsWith(last) && w !== last).sort().map((w) => prefix + w);
}

export const kubernetesSimulator: UnitSimulator<K8sState> = {
  id: 'kubernetes',
  createState,
  run,
  prompt(s) {
    const pod = s.session && find(s, 'Pod', s.session.namespace, s.session.pod);
    const c = pod && s.rt[pod.metadata.uid]!.containers.find((x) => x.name === s.session!.container);
    return pod && c ? sessionPrompt(contextFor(s, pod, c)) : PROMPT;
  },
  setFile: (s, path, content) => void (s.files[normalizePath(path)] = content),
  getFile: (s, path) => s.files[normalizePath(path)],
  checks: kubernetesChecks,
  complete,
  welcome: (s) => [
    { text: `${s.kind === 'openshift' ? `Clúster OpenShift ${s.cluster.openshiftVersion} · Kubernetes` : 'Clúster Kubernetes'} ${s.cluster.version} (simulado) · ${s.nodes.length} nodos · tu directorio es ~/lab`, kind: 'dim' },
    { text: 'Escribe help para ver los comandos disponibles.', kind: 'dim' },
  ],
};

export const kubernetesUnit: UnitPlugin = { id: 'kubernetes', simulator: kubernetesSimulator as UnitPlugin['simulator'] };
