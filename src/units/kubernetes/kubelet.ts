/**
 * Kubelet simulado (kubernetes-spec §4.5): decide cada segundo qué pasa con los contenedores de un Pod.
 * Imagen, configuración, arranque, dependencias, memoria, probes y reinicios con espera creciente.
 */
import { findImage, type ImageDef } from './data';
import { lookup, podResponse, readyEndpoints } from './net';
import { addObj, decode64, find, quantity, record, recordEvery, suffix, type ContainerRt, type Json, type K8sState, type Obj, type PodRt, type ProbeKind } from './state';
import { admitPod, can, forbidden, runAsRootError, serviceAccountUser } from './security';
import { specOf, writeProblem } from './volumes';

export function newContainer(name: string, init: boolean): ContainerRt {
  return {
    name, init, state: 'waiting', reason: init ? 'PodInitializing' : 'ContainerCreating', since: 0, startedAt: 0, restarts: 0, lastRestart: 0, exitCode: 0,
    logs: [], env: {}, nextStart: 0, started: false, readyProbe: false, probes: {}, serving: false, announced: false, fs: {}, dirs: [], removed: [],
  };
}

export function newPodRt(pod: Obj): PodRt {
  return {
    containers: [
      ...((pod.spec.initContainers ?? []) as Json[]).map((c) => newContainer(c.name, true)),
      ...(pod.spec.containers as Json[]).map((c) => ({ ...newContainer(c.name, false), reason: pod.spec.initContainers?.length ? 'PodInitializing' : 'ContainerCreating' })),
    ],
  };
}

export function createPod(s: K8sState, o: { name: string; namespace: string; labels?: Record<string, string>; annotations?: Record<string, string>; spec: Json; owner?: string }): Obj {
  const pod = addObj(s, { apiVersion: 'v1', kind: 'Pod', metadata: { name: o.name, namespace: o.namespace, ...(o.labels ? { labels: o.labels } : {}), ...(o.annotations ? { annotations: o.annotations } : {}), ...(o.owner ? { owner: o.owner } : {}) }, spec: o.spec });
  s.rt[pod.metadata.uid] = newPodRt(pod);
  return pod;
}

/** Crea un Pod en nombre de un controlador. Si la admisión lo rechaza, queda un evento en el dueño. */
export function spawnPod(s: K8sState, owner: Obj, o: { prefix: string; name?: string; labels?: Record<string, string>; annotations?: Record<string, string>; spec: Json }, from: string): Obj | undefined {
  const ns = owner.metadata.namespace!;
  const a = admitPod(s, ns, o.spec);
  if (a.error) {
    recordEvery(s, owner, 'Warning', 'FailedCreate', `Error creating: pods "${o.name ?? `${o.prefix}${suffix({ seed: owner.metadata.created }, 5)}`}" is forbidden: ${a.error}`, from, 20);
    return undefined;
  }
  return createPod(s, { name: o.name ?? `${o.prefix}${suffix(s.rng, 5)}`, namespace: ns, owner: owner.metadata.uid, spec: a.spec, ...(o.labels ? { labels: o.labels } : {}), ...(o.annotations || a.annotations ? { annotations: { ...o.annotations, ...a.annotations } } : {}) });
}

/** Espera antes de volver a arrancar: la primera vez nada; luego 10 s, 20 s, 40 s… hasta 5 minutos. */
export const backoff = (restarts: number): number => (restarts === 0 ? 0 : Math.min(300, 10 * 2 ** (restarts - 1)));

function policy(pod: Obj): string {
  return pod.spec.restartPolicy ?? 'Always';
}

/** Variables del contenedor, o el motivo por el que no se pueden resolver. */
export function resolveEnv(s: K8sState, pod: Obj, spec: Json): { env: Record<string, string>; error?: string } {
  const ns = pod.metadata.namespace;
  const env: Record<string, string> = {};
  const valueIn = (kind: 'ConfigMap' | 'Secret', ref: Json): { value?: string; error?: string } => {
    const obj = find(s, kind, ns, ref.name);
    if (!obj) return ref.optional ? {} : { error: `${kind.toLowerCase()} "${ref.name}" not found` };
    const raw = obj.data?.[ref.key];
    if (raw === undefined) return ref.optional ? {} : { error: `couldn't find key ${ref.key} in ${kind} ${ns}/${ref.name}` };
    return { value: kind === 'Secret' ? (decode64(raw) ?? '') : raw };
  };
  for (const from of (spec.envFrom ?? []) as Json[]) {
    const kind = from.secretRef ? 'Secret' : 'ConfigMap';
    const ref = from.secretRef ?? from.configMapRef;
    if (!ref) continue;
    const obj = find(s, kind, ns, ref.name);
    if (!obj) {
      if (ref.optional) continue;
      return { env, error: `${kind.toLowerCase()} "${ref.name}" not found` };
    }
    for (const [k, v] of Object.entries(obj.data ?? {})) env[`${from.prefix ?? ''}${k}`] = kind === 'Secret' ? (decode64(v) ?? '') : v;
  }
  for (const e of (spec.env ?? []) as Json[]) {
    const src = e.valueFrom;
    if (!src) {
      env[e.name] = String(e.value ?? '').replace(/\$\((\w+)\)/g, (all, n: string) => env[n] ?? all);
      continue;
    }
    if (src.configMapKeyRef || src.secretKeyRef) {
      const r = valueIn(src.secretKeyRef ? 'Secret' : 'ConfigMap', src.secretKeyRef ?? src.configMapKeyRef);
      if (r.error) return { env, error: r.error };
      if (r.value !== undefined) env[e.name] = r.value;
    } else if (src.fieldRef) {
      const path = src.fieldRef.fieldPath as string;
      env[e.name] = path === 'metadata.name' ? pod.metadata.name : path === 'metadata.namespace' ? (ns ?? '') : path === 'spec.nodeName' ? (pod.spec.nodeName ?? '') : path === 'status.podIP' ? (s.rt[pod.metadata.uid]?.ip ?? '') : '';
    }
  }
  return { env };
}

/** Volumen que apunta a un ConfigMap o Secret que no existe: el Pod no pasa de `ContainerCreating`. */
function missingVolume(s: K8sState, pod: Obj): string | undefined {
  for (const v of (pod.spec.volumes ?? []) as Json[]) {
    const [kind, name] = v.configMap ? ['ConfigMap', v.configMap.name] : v.secret ? ['Secret', v.secret.secretName] : [];
    if (kind && !(v.configMap ?? v.secret).optional && !find(s, kind, pod.metadata.namespace, name))
      return `MountVolume.SetUp failed for volume "${v.name}" : ${kind.toLowerCase()} "${name}" not found`;
  }
  return undefined;
}

const fill = (lines: string[] | undefined, env: Record<string, string>) => (lines ?? []).map((l) => l.replace(/\$\{(\w+)\}/g, (_, v: string) => env[v] ?? ''));

/** Lo que hará el proceso según su comando. Los comandos cortos los ejecuta `runCommand`. */
export type CommandRunner = (s: K8sState, pod: Obj, c: ContainerRt, argv: string[]) => { logs: string[]; code: number };
let runCommand: CommandRunner = () => ({ logs: [], code: 0 });
export function setCommandRunner(fn: CommandRunner): void {
  runCommand = fn;
}

function applyCommand(s: K8sState, pod: Obj, c: ContainerRt, argv: string[]): void {
  const text = argv.join(' ');
  const wait = /until\s+nslookup\s+([\w.-]+)/.exec(text);
  if (wait) {
    c.waitDns = { host: wait[1]!, message: /echo\s+["']?([^;"']+?)["']?\s*;/.exec(text)?.[1] ?? '' };
    return;
  }
  const sleep = /^(?:(?:\/bin\/)?(?:sh|bash) -c )?sleep (\d+|infinity)$/.exec(text);
  if (sleep) {
    if (sleep[1] !== 'infinity') c.death = { at: s.clock + Number(sleep[1]), code: 0, reason: 'Completed', logs: [] };
    return;
  }
  const script = /(^|\/)(sh|bash)$/.test(argv[0] ?? '') && argv[1] === '-c' ? (argv[2] ?? '').trim() : '';
  const loop = /^while (?:true|:)\s*;\s*do\s+([\s\S]*?);?\s*sleep (\d+)\s*;\s*done\s*;?$/.exec(script);
  if (loop) {
    c.loop = { body: loop[1]!, every: Math.max(1, Number(loop[2])), next: s.clock };
    return;
  }
  // `preparar algo && sleep infinity`: lo primero se ejecuta ya y después se queda esperando.
  const hold = /^([\s\S]+?)\s*(;|&&)\s*sleep (\d+|infinity)\s*;?$/.exec(script);
  if (hold) {
    const r = runCommand(s, pod, c, ['sh', '-c', hold[1]!]);
    c.logs.push(...r.logs);
    if (hold[2] === '&&' && r.code) c.death = { at: s.clock + 1, code: r.code, reason: 'Error', logs: [] };
    else if (hold[3] !== 'infinity') c.death = { at: s.clock + Number(hold[3]), code: 0, reason: 'Completed', logs: [] };
    return;
  }
  if (/tail -f|while true|sleep infinity|while :/.test(text)) return;
  const r = runCommand(s, pod, c, argv);
  c.logs.push(...r.logs);
  c.death = { at: s.clock + 1, code: r.code, reason: r.code === 0 ? 'Completed' : 'Error', logs: [] };
}

/** Fallo de la dependencia declarada en una URL (`postgres://db:5432/x`), si lo hay. */
function dependencyError(s: K8sState, pod: Obj, url: string): string[] | undefined {
  const m = /^\w+:\/\/(?:[^@/]*@)?([^:/?]+)(?::(\d+))?/.exec(url);
  if (!m) return [`Error: URL no válida: ${url}`];
  const [, host, port = '5432'] = m;
  const hit = lookup(s, host!, pod.metadata.namespace!);
  if (!hit) return [`Error: getaddrinfo ENOTFOUND ${host}`, '    at GetAddrInfoReqWrap.onlookup [as oncomplete] (node:dns:122:26)'];
  const direct = hit.pods && podResponse(s, hit.pods[0]!, Number(port), '/');
  const refused = direct ? !direct.ok && direct.error === 'refused' : !readyEndpoints(s, hit.svc).length || !(hit.svc.spec.ports as Json[]).some((p) => String(p.port) === port);
  if (refused) return [`Error: connect ECONNREFUSED ${hit.ips[0]}:${port}`];
  return undefined;
}

function start(s: K8sState, pod: Obj, c: ContainerRt, spec: Json, img: ImageDef, env: Record<string, string>): void {
  if (c.exitCode !== 0 || c.last) {
    c.restarts++;
    c.lastRestart = s.clock;
  }
  Object.assign(c, { state: 'running', reason: '', since: s.clock, startedAt: s.clock, logs: [], env, started: !spec.startupProbe, readyProbe: false, probes: {}, serving: false, announced: false, fs: {}, dirs: [], removed: [] });
  delete c.death;
  delete c.loop;
  delete c.waitDns;
  record(s, pod, 'Normal', 'Pulled', `Container image "${spec.image}" already present on machine`, 'kubelet');
  record(s, pod, 'Normal', 'Created', `Created container: ${c.name}`, 'kubelet');
  record(s, pod, 'Normal', 'Started', `Started container ${c.name}`, 'kubelet');

  const argv = [...((spec.command ?? []) as string[]), ...((spec.args ?? []) as string[])].map((a) => a.replace(/\$\((\w+)\)/g, (_, n: string) => env[n] ?? ''));
  if (spec.command || (argv.length && !img.port)) return applyCommand(s, pod, c, argv);

  const missing = Object.entries(img.requiredEnv ?? {}).find(([k]) => !env[k]);
  if (missing) {
    c.death = { at: s.clock + 1, code: 1, reason: 'Error', logs: missing[1] };
    return;
  }
  const blocked = writeProblem(s, pod, c);
  if (blocked) {
    c.death = { at: s.clock + 1, code: 1, reason: 'Error', logs: [(img.writeError ?? 'Error: cannot write ${path}: ${reason}').replace('${path}', blocked.path).replace('${reason}', blocked.reason)] };
    return;
  }
  const me = serviceAccountUser(pod.metadata.namespace!, pod.spec.serviceAccountName ?? 'default');
  const denied = img.needs?.map((n) => ({ ...n, namespace: pod.metadata.namespace! })).find((q) => !can(s, me, q));
  if (denied) {
    c.death = { at: s.clock + 2, code: 1, reason: 'Error', logs: [...fill(img.startLogs, env), `Error from server (Forbidden): ${forbidden(me, denied)}`] };
    return;
  }
  Object.assign(env, { ...(img.needs ? { NAMESPACE: pod.metadata.namespace! } : {}) });
  c.logs.push(...fill(img.startLogs, env));
  const limit = quantity(spec.resources?.limits?.memory);
  if (limit !== undefined && img.memoryMB * 1024 ** 2 > limit) {
    c.death = { at: s.clock + 3, code: 137, reason: 'OOMKilled', logs: [] };
    return;
  }
  if (img.oneshot) {
    const { seconds, code, logs } = img.oneshot;
    c.death = { at: s.clock + seconds, code, reason: code ? 'Error' : 'Completed', logs: fill(logs, env) };
    return;
  }
  // Una imagen base sin comando (busybox, alpine): la shell no tiene entrada y termina al momento.
  if (!img.port && !img.logs) c.death = { at: s.clock + 1, code: 0, reason: 'Completed', logs: [] };
}

function exit(s: K8sState, c: ContainerRt, code: number, reason: string, logs: string[] = []): void {
  c.logs.push(...logs);
  c.last = { reason, exitCode: code, startedAt: c.startedAt, finishedAt: s.clock, logs: c.logs };
  Object.assign(c, { state: 'terminated', reason, exitCode: code, since: s.clock, serving: false, readyProbe: false, started: false });
}

function pullOrStart(s: K8sState, pod: Obj, c: ContainerRt): void {
  const spec = specOf(pod, c);
  const img = findImage(spec.image);
  if (!img) {
    const repo = String(spec.image).replace(/[:@][^/:]*$/, '');
    if (c.reason !== 'ErrImagePull' && c.reason !== 'ImagePullBackOff') {
      Object.assign(c, { reason: 'ErrImagePull', since: s.clock });
      record(s, pod, 'Normal', 'Pulling', `Pulling image "${spec.image}"`, 'kubelet');
      record(s, pod, 'Warning', 'Failed', `Failed to pull image "${spec.image}": rpc error: code = NotFound desc = failed to pull and unpack image "${repo.includes('/') ? '' : 'docker.io/library/'}${spec.image}": not found`, 'kubelet');
      record(s, pod, 'Warning', 'Failed', 'Error: ErrImagePull', 'kubelet');
    } else if (s.clock - c.since >= 2) {
      if (c.reason !== 'ImagePullBackOff') record(s, pod, 'Warning', 'Failed', 'Error: ImagePullBackOff', 'kubelet');
      if (c.reason !== 'ImagePullBackOff' || (s.clock - c.since) % 15 === 0) record(s, pod, 'Normal', 'BackOff', `Back-off pulling image "${spec.image}"`, 'kubelet');
      c.reason = 'ImagePullBackOff';
    }
    return;
  }
  const { env, error: envError } = resolveEnv(s, pod, spec);
  const error = envError ?? runAsRootError(pod, spec, img);
  if (error) {
    if (c.reason !== 'CreateContainerConfigError' || (s.clock - c.since) % 12 === 0) record(s, pod, 'Warning', 'Failed', `Error: ${error}`, 'kubelet');
    if (c.reason !== 'CreateContainerConfigError') Object.assign(c, { reason: 'CreateContainerConfigError', since: s.clock });
    return;
  }
  start(s, pod, c, spec, img, env);
}

const PROBE_FIELD: Record<ProbeKind, string> = { startup: 'startupProbe', liveness: 'livenessProbe', readiness: 'readinessProbe' };
const PROBE_LABEL: Record<ProbeKind, string> = { startup: 'Startup', liveness: 'Liveness', readiness: 'Readiness' };

/** Error de una probe, o `undefined` si ha ido bien. */
function probeError(s: K8sState, pod: Obj, probe: Json): string | undefined {
  const ip = s.rt[pod.metadata.uid]!.ip!;
  const portOf = (p: Json): number => {
    if (typeof p === 'number' || /^\d+$/.test(String(p))) return Number(p);
    for (const c of pod.spec.containers as Json[]) for (const x of c.ports ?? []) if (x.name === p) return x.containerPort;
    return 0;
  };
  if (probe.httpGet) {
    const port = portOf(probe.httpGet.port);
    const path = probe.httpGet.path ?? '/';
    const r = podResponse(s, pod, port, path);
    if (r.ok) return r.code >= 200 && r.code < 400 ? undefined : `HTTP probe failed with statuscode: ${r.code}`;
    return `Get "http://${ip}:${port}${path}": dial tcp ${ip}:${port}: connect: connection refused`;
  }
  if (probe.tcpSocket) {
    const port = portOf(probe.tcpSocket.port);
    const r = podResponse(s, pod, port, '/');
    return !r.ok && r.error === 'refused' ? `dial tcp ${ip}:${port}: connect: connection refused` : undefined;
  }
  return undefined;
}

/** Evalúa una probe si le toca. Devuelve `true` si ha agotado sus fallos. */
function probe(s: K8sState, pod: Obj, c: ContainerRt, kind: ProbeKind): boolean {
  const def = specOf(pod, c)[PROBE_FIELD[kind]];
  const period = def.periodSeconds ?? 10;
  const p = (c.probes[kind] ??= { next: Math.max(s.clock, c.startedAt + (def.initialDelaySeconds ?? 0)), fails: 0 });
  if (s.clock < p.next) return false;
  p.next = s.clock + period;
  const error = probeError(s, pod, def);
  if (!error) {
    p.fails = 0;
    if (kind === 'startup') c.started = true;
    if (kind === 'readiness') c.readyProbe = true;
    return false;
  }
  p.fails++;
  record(s, pod, 'Warning', 'Unhealthy', `${PROBE_LABEL[kind]} probe failed: ${error}`, 'kubelet');
  if (p.fails < (def.failureThreshold ?? 3)) return false;
  if (kind === 'readiness') c.readyProbe = false;
  return kind !== 'readiness';
}

function stepRunning(s: K8sState, pod: Obj, c: ContainerRt): void {
  const spec = specOf(pod, c);
  const up = s.clock - c.startedAt;
  if (c.waitDns) {
    const { host, message } = c.waitDns;
    if (lookup(s, host, pod.metadata.namespace!)) return exit(s, c, 0, 'Completed');
    if (up % 2 === 0 && c.logs.length < 60) c.logs.push(`** server can't find ${host}.${pod.metadata.namespace}.svc.cluster.local: NXDOMAIN`, ...(message ? [message] : []));
    return;
  }
  if (c.death) {
    if (s.clock >= c.death.at) exit(s, c, c.death.code, c.death.reason, c.death.logs);
    return;
  }
  if (c.loop && s.clock >= c.loop.next) {
    c.loop.next = s.clock + c.loop.every;
    c.logs = [...c.logs, ...runCommand(s, pod, c, ['sh', '-c', c.loop.body]).logs].slice(-200);
  }
  const img = findImage(spec.image)!;
  if (!c.announced && up >= (img.startupDelay ?? 0) && up >= 1 && !spec.command) {
    const url = img.dependsOn ? c.env[img.dependsOn] : undefined;
    const error = url === undefined ? undefined : dependencyError(s, pod, url);
    if (error) return exit(s, c, 1, 'Error', error);
    c.announced = true;
    c.serving = Boolean(img.port);
    c.logs.push(...fill(img.logs, c.env));
  }
  const kill = (kind: ProbeKind) => {
    record(s, pod, 'Normal', 'Killing', `Container ${c.name} failed ${kind} probe, will be restarted`, 'kubelet');
    exit(s, c, 137, 'Error');
  };
  if (!c.started) {
    if (probe(s, pod, c, 'startup')) kill('startup');
    return;
  }
  if (spec.readinessProbe) probe(s, pod, c, 'readiness');
  if (spec.livenessProbe && probe(s, pod, c, 'liveness')) kill('liveness');
}

function stepContainer(s: K8sState, pod: Obj, c: ContainerRt): void {
  if (c.state === 'running') return stepRunning(s, pod, c);
  if (c.state === 'terminated') {
    const p = policy(pod);
    const again = c.exitCode === 0 ? p === 'Always' && !c.init : p !== 'Never';
    if (!again) return;
    if (s.clock <= c.since) return;
    const wait = backoff(c.restarts);
    c.nextStart = c.since + Math.max(1, wait);
    Object.assign(c, { state: 'waiting', reason: wait ? 'CrashLoopBackOff' : c.reason });
    if (wait) record(s, pod, 'Warning', 'BackOff', `Back-off restarting failed container ${c.name} in pod ${pod.metadata.name}_${pod.metadata.namespace}(${pod.metadata.uid})`, 'kubelet');
  }
  if (s.clock >= c.nextStart) pullOrStart(s, pod, c);
}

/** Segundos entre tener nodo y arrancar el contenedor. Menos que lo que avanza el reloj en un comando: el siguiente ya lo ve en marcha. */
const START_DELAY = 3;

/** Un segundo de vida de un Pod ya asignado a un nodo. */
export function stepPod(s: K8sState, pod: Obj): void {
  const rt = s.rt[pod.metadata.uid]!;
  if (rt.fixed || rt.scheduledAt === undefined || s.clock < rt.scheduledAt + START_DELAY) return;
  const volume = missingVolume(s, pod);
  if (volume && rt.containers.every((c) => c.state === 'waiting')) {
    record(s, pod, 'Warning', 'FailedMount', volume, 'kubelet');
    return;
  }
  for (const c of rt.containers.filter((x) => x.init)) {
    if (c.state === 'terminated' && c.exitCode === 0) continue;
    stepContainer(s, pod, c);
    return;
  }
  for (const c of rt.containers.filter((x) => !x.init)) {
    stepContainer(s, pod, c);
  }
}

// ------------------------------------------------------------------ estado visible

export interface PodView {
  phase: 'Pending' | 'Running' | 'Succeeded' | 'Failed';
  /** Columna STATUS de kubectl. */
  status: string;
  ready: number;
  total: number;
  restarts: number;
  lastRestart: number;
}

export function podView(s: K8sState, pod: Obj, isReady: (c: ContainerRt) => boolean): PodView {
  const rt = s.rt[pod.metadata.uid]!;
  const main = rt.containers.filter((c) => !c.init);
  const init = rt.containers.filter((c) => c.init);
  const total = main.length;
  if (rt.fixed) return { phase: 'Running', status: 'Running', ready: total, total, restarts: 0, lastRestart: 0 };
  const restarts = rt.containers.reduce((n, c) => n + c.restarts, 0);
  const base = { ready: main.filter(isReady).length, total, restarts, lastRestart: Math.max(0, ...rt.containers.map((c) => c.lastRestart)) };
  if (rt.scheduledAt === undefined) return { phase: 'Pending', status: 'Pending', ...base };
  const pendingInit = init.findIndex((c) => !(c.state === 'terminated' && c.exitCode === 0));
  if (pendingInit >= 0) {
    const c = init[pendingInit]!;
    const waiting = c.state === 'waiting' && !['PodInitializing', 'ContainerCreating'].includes(c.reason);
    return { phase: 'Pending', status: waiting ? `Init:${c.reason}` : c.state === 'terminated' ? `Init:${c.reason}` : `Init:${pendingInit}/${init.length}`, ...base };
  }
  const done = main.every((c) => c.state === 'terminated' && (policy(pod) === 'Never' || (c.exitCode === 0 && policy(pod) === 'OnFailure')));
  const phase = done ? (main.every((c) => c.exitCode === 0) ? 'Succeeded' : 'Failed') : main.every((c) => c.state !== 'waiting' || c.last) ? 'Running' : 'Pending';
  const bad = main.find((c) => c.state !== 'running');
  const status = bad ? bad.reason : 'Running';
  return { phase, status, ...base };
}
