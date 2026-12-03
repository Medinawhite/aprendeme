/** Docker Compose v2 (docker-spec §4.11). El YAML se lee con la librería `yaml`, no con un parser propio. */
import { hashHex, parseLine, type TermLine } from '@core/sim';
import { isMap, isSeq, parseDocument, stringify, YAMLParseError } from 'yaml';
import { project as PROJECT, simEnv } from '../data';
import {
  addNetwork,
  connect,
  createContainer,
  effectiveUser,
  ensureVolume,
  findNetwork,
  imageOf,
  labPath,
  parsePort,
  pullOutput,
  removeContainer,
  startContainer,
  stopContainer,
  tickHealth,
} from '../runtime';
import type { Container, DockerState, Mount, Port } from '../state';
import { emit, err, fail, findImage, ok, out, sim, warn, type Out } from '../util';
import { runBuild } from './build';
import { execArgv } from './container';
import { commandText, portsText, statusText } from './format';
import { formatTable } from '@core/sim';

const DEFAULT_FILES = ['compose.yaml', 'compose.yml', 'docker-compose.yml', 'docker-compose.yaml'];
const OVERRIDES = ['compose.override.yaml', 'compose.override.yml', 'docker-compose.override.yml', 'docker-compose.override.yaml'];

const SERVICE_KEYS = new Set([
  'image', 'build', 'ports', 'environment', 'env_file', 'volumes', 'depends_on', 'healthcheck', 'restart', 'command', 'entrypoint', 'networks', 'user',
  'container_name', 'expose', 'working_dir', 'deploy', 'labels', 'read_only', 'tmpfs', 'mem_limit', 'cpus', 'hostname', 'stop_grace_period', 'init', 'profiles', 'platform', 'secrets', 'configs', 'logging', 'pull_policy', 'stdin_open', 'tty',
]);
const TOP_KEYS = new Set(['services', 'volumes', 'networks', 'version', 'name', 'configs', 'secrets', 'include']);

type Condition = 'service_started' | 'service_healthy' | 'service_completed_successfully';

interface Service {
  name: string;
  image?: string;
  build?: { context: string; dockerfile?: string; args: Record<string, string> };
  ports: string[];
  environment: string[];
  volumes: string[];
  dependsOn: Record<string, Condition>;
  healthcheck?: string;
  restart?: string;
  command?: string[];
  entrypoint?: string[];
  networks: string[];
  user?: string;
  containerName?: string;
  memLimit?: string;
  readOnly?: boolean;
  tmpfs: string[];
}

interface Project {
  name: string;
  files: string[];
  services: Service[];
  volumes: string[];
  networks: string[];
  warnings: string[];
  /** Documento resuelto (para `config`). */
  doc: Record<string, unknown>;
}

class ComposeError extends Error {}

function interpolate(text: string, env: Record<string, string>, warnings: string[]): string {
  return text.replace(/\$\$|\$\{(\w+)(?::?([-?])([^}]*))?\}|\$(\w+)/g, (m, a: string | undefined, op: string | undefined, def: string | undefined, b: string | undefined) => {
    if (m === '$$') return '$';
    const name = (a ?? b)!;
    const value = env[name];
    if (value !== undefined && value !== '') return value;
    if (op === '-') return def ?? '';
    if (op === '?') throw new ComposeError(`required variable ${name} is missing a value: ${def ?? ''}`);
    if (value === undefined && !warnings.some((w) => w.includes(`"${name}"`))) warnings.push(`The "${name}" variable is not set. Defaulting to a blank string.`);
    return '';
  });
}

function dotEnv(content: string | undefined): Record<string, string> {
  const env: Record<string, string> = {};
  for (const raw of (content ?? '').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i > 0) env[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^(["'])(.*)\1$/, '$2');
  }
  return env;
}

function yamlError(e: YAMLParseError): string {
  const line = e.linePos?.[0]?.line ?? 1;
  const msg = /BLOCK_AS_IMPLICIT_KEY|MULTILINE_IMPLICIT_KEY|BAD_INDENT|UNEXPECTED_TOKEN/.test(e.code)
    ? e.code === 'BAD_INDENT' ? 'did not find expected key' : 'mapping values are not allowed in this context'
    : e.code === 'TAB_AS_INDENT' ? 'found character that cannot start any token' : "could not find expected ':'";
  return `yaml: line ${line}: ${msg}`;
}

function deepMerge(a: unknown, b: unknown): unknown {
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    const res: Record<string, unknown> = { ...(a as Record<string, unknown>) };
    for (const [k, v] of Object.entries(b as Record<string, unknown>)) res[k] = k in res ? deepMerge(res[k], v) : v;
    return res;
  }
  return b;
}

const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);
const str = (v: unknown) => (v === null || v === undefined ? '' : String(v));

function splitCommand(v: unknown): string[] | undefined {
  if (v === undefined || v === null) return undefined;
  if (Array.isArray(v)) return v.map(str);
  try {
    return parseLine(String(v), { env: () => '' }).flatMap((l) => l.pipeline.flatMap((c) => c.argv));
  } catch {
    return String(v).split(/\s+/);
  }
}

function loadProject(state: DockerState, fileArgs: string[], projectName?: string): Project {
  const files = fileArgs.length ? fileArgs.map((f) => f.replace(/^\.\//, '')) : [DEFAULT_FILES.find((f) => state.files[f] !== undefined)].filter((f): f is string => Boolean(f));
  if (!files.length) throw new ComposeError('no configuration file provided: not found');
  if (!fileArgs.length) {
    const override = OVERRIDES.find((f) => state.files[f] !== undefined);
    if (override) files.push(override);
  }
  const env = { ...dotEnv(state.files['.env']), ...simEnv };
  const warnings: string[] = [];
  let merged: Record<string, unknown> = {};
  for (const file of files) {
    const text = state.files[file];
    if (text === undefined) throw new ComposeError(`open /home/dev/lab/${file}: no such file or directory`);
    const doc = parseDocument(interpolate(text, env, warnings));
    if (doc.errors.length) throw new ComposeError(yamlError(doc.errors[0]!));
    const js = doc.toJS() as unknown;
    if (js === null || js === undefined) continue;
    if (typeof js !== 'object' || Array.isArray(js)) throw new ComposeError(`validating ${file}: top-level object must be a mapping`);
    for (const k of Object.keys(js)) {
      if (k === 'version') warnings.push(`/home/dev/lab/${file}: the attribute \`version\` is obsolete, it will be ignored, please remove it to avoid potential confusion`);
      else if (!TOP_KEYS.has(k) && !k.startsWith('x-')) throw new ComposeError(`validating ${file}: additional properties '${k}' not allowed`);
    }
    const services = (js as Record<string, unknown>).services;
    if (services !== undefined && services !== null && (typeof services !== 'object' || Array.isArray(services))) throw new ComposeError(`validating ${file}: services must be a mapping`);
    for (const [name, svc] of Object.entries((services ?? {}) as Record<string, unknown>)) {
      if (svc === null || typeof svc !== 'object' || Array.isArray(svc)) throw new ComposeError(`validating ${file}: services.${name} must be a mapping`);
      for (const k of Object.keys(svc)) if (!SERVICE_KEYS.has(k) && !k.startsWith('x-')) throw new ComposeError(`validating ${file}: services.${name} additional property ${k} not allowed`);
    }
    void isMap;
    void isSeq;
    merged = deepMerge(merged, js) as Record<string, unknown>;
  }
  const name = projectName ?? (merged.name as string | undefined) ?? PROJECT;
  const servicesRaw = (merged.services ?? {}) as Record<string, Record<string, unknown>>;
  if (!Object.keys(servicesRaw).length) throw new ComposeError('no service selected');
  const volumes = Object.keys((merged.volumes ?? {}) as object);
  const networks = Object.keys((merged.networks ?? {}) as object);

  const services: Service[] = Object.entries(servicesRaw).map(([sname, s]) => {
    if (!s.image && !s.build) throw new ComposeError(`service "${sname}" has neither an image nor a build context specified: invalid compose project`);
    const environment: string[] = [];
    for (const f of asList(s.env_file)) {
      const path = typeof f === 'object' && f ? str((f as Record<string, unknown>).path) : str(f);
      const content = state.files[path.replace(/^\.\//, '')];
      if (content === undefined) throw new ComposeError(`env file /home/dev/lab/${path.replace(/^\.\//, '')} not found: stat /home/dev/lab/${path.replace(/^\.\//, '')}: no such file or directory`);
      for (const [k, v] of Object.entries(dotEnv(content))) environment.push(`${k}=${v}`);
    }
    if (Array.isArray(s.environment)) environment.push(...s.environment.map(str));
    else if (s.environment && typeof s.environment === 'object') for (const [k, v] of Object.entries(s.environment)) environment.push(`${k}=${str(v)}`);
    const dependsOn: Record<string, Condition> = {};
    if (Array.isArray(s.depends_on)) for (const d of s.depends_on) dependsOn[str(d)] = 'service_started';
    else if (s.depends_on && typeof s.depends_on === 'object')
      for (const [d, v] of Object.entries(s.depends_on as Record<string, unknown>)) dependsOn[d] = ((v as Record<string, unknown> | null)?.condition as Condition) ?? 'service_started';
    for (const d of Object.keys(dependsOn)) if (!(d in servicesRaw)) throw new ComposeError(`service "${sname}" depends on undefined service "${d}": invalid compose project`);
    let healthcheck: string | undefined;
    const hc = s.healthcheck as Record<string, unknown> | undefined;
    if (hc && !hc.disable) {
      const test = hc.test;
      if (Array.isArray(test)) healthcheck = test[0] === 'CMD-SHELL' ? str(test[1]) : test[0] === 'CMD' ? test.slice(1).map(str).join(' ') : test[0] === 'NONE' ? undefined : test.map(str).join(' ');
      else if (test) healthcheck = str(test);
    }
    const b = s.build as string | Record<string, unknown> | undefined;
    const build = b === undefined ? undefined : typeof b === 'string' ? { context: b, args: {} } : { context: str(b.context ?? '.'), ...(b.dockerfile ? { dockerfile: str(b.dockerfile) } : {}), args: Object.fromEntries(Object.entries((b.args ?? {}) as Record<string, unknown>).map(([k, v]) => [k, str(v)])) };
    const nets = Array.isArray(s.networks) ? s.networks.map(str) : s.networks && typeof s.networks === 'object' ? Object.keys(s.networks) : ['default'];
    for (const n of nets) if (n !== 'default' && !networks.includes(n)) throw new ComposeError(`service "${sname}" refers to undefined network ${n}: invalid compose project`);
    const vols = asList(s.volumes).map((v) => {
      if (typeof v === 'string') return v;
      const o = v as Record<string, unknown>;
      return `${str(o.source)}:${str(o.target)}${o.read_only ? ':ro' : ''}`;
    });
    for (const v of vols) {
      const src = v.split(':')[0]!;
      if (/^[A-Za-z0-9][\w.-]*$/.test(src) && v.includes(':') && !volumes.includes(src)) throw new ComposeError(`service "${sname}" refers to undefined volume ${src}: invalid compose project`);
    }
    const command = splitCommand(s.command);
    const entrypoint = splitCommand(s.entrypoint);
    return {
      name: sname,
      ...(s.image ? { image: str(s.image) } : {}),
      ...(build ? { build } : {}),
      ports: asList(s.ports).map((p) => (typeof p === 'object' && p ? `${str((p as Record<string, unknown>).published)}:${str((p as Record<string, unknown>).target)}` : str(p))),
      environment,
      volumes: vols,
      dependsOn,
      ...(healthcheck ? { healthcheck } : {}),
      ...(s.restart ? { restart: str(s.restart) } : {}),
      ...(command ? { command } : {}),
      ...(entrypoint ? { entrypoint } : {}),
      networks: nets,
      ...(s.user !== undefined ? { user: str(s.user) } : {}),
      ...(s.container_name ? { containerName: str(s.container_name) } : {}),
      ...(s.mem_limit ? { memLimit: str(s.mem_limit) } : {}),
      ...(s.read_only ? { readOnly: true } : {}),
      tmpfs: asList(s.tmpfs).map(str),
    };
  });
  const doc: Record<string, unknown> = { name, ...merged };
  delete doc.version;
  return { name, files, services, volumes, networks, warnings, doc };
}

/** Orden topológico por `depends_on`, estable respecto al orden del fichero. */
function topo(services: Service[]): Service[] {
  const out: Service[] = [];
  const state = new Map<string, 'visiting' | 'done'>();
  const byName = new Map(services.map((s) => [s.name, s]));
  const visit = (s: Service) => {
    const st = state.get(s.name);
    if (st === 'done') return;
    if (st === 'visiting') throw new ComposeError(`dependency cycle detected: ${s.name}`);
    state.set(s.name, 'visiting');
    for (const d of Object.keys(s.dependsOn)) visit(byName.get(d)!);
    state.set(s.name, 'done');
    out.push(s);
  };
  for (const s of services) visit(s);
  return out;
}

const cname = (p: Project, s: Service) => s.containerName ?? `${p.name}-${s.name}-1`;
const netName = (p: Project, n: string) => `${p.name}_${n}`;
const volName = (p: Project, n: string) => `${p.name}_${n}`;
const projectContainers = (state: DockerState, p: string) => state.containers.filter((c) => c.compose?.project === p);

function svcMounts(p: Project, s: Service): Mount[] {
  const mounts: Mount[] = [];
  for (const v of s.volumes) {
    const [src, target, mode] = v.split(':') as [string, string | undefined, string | undefined];
    if (target === undefined) {
      mounts.push({ type: 'volume', source: '', target: src, ro: false });
      continue;
    }
    if (p.volumes.includes(src)) mounts.push({ type: 'volume', source: volName(p, src), target, ro: mode === 'ro' });
    else mounts.push({ type: 'bind', source: labPath(src), target, ro: mode === 'ro' });
  }
  for (const t of s.tmpfs) mounts.push({ type: 'tmpfs', source: '', target: t, ro: false });
  return mounts;
}

const row = (kind: string, name: string, status: string, bad = false): TermLine => ({ text: ` ${bad ? '✘' : '✔'} ${kind} ${name}`.padEnd(40) + status, kind: bad ? 'err' : 'ok' });

function up(state: DockerState, p: Project, flags: Set<string>, only: string[]): Out {
  const detach = flags.has('-d') || flags.has('--detach');
  const pre: TermLine[] = p.warnings.map((w) => warn(`WARN[0000] ${w}`));
  const lines: TermLine[] = [];
  const keys: string[] = [];
  /** Compose v2 muestra una fila por objeto que se actualiza en el sitio (Created → Started → Healthy). */
  const setRow = (kind: string, name: string, status: string, bad = false) => {
    const key = `${kind} ${name}`;
    const i = keys.indexOf(key);
    if (i >= 0) lines[i] = row(kind, name, status, bad);
    else {
      keys.push(key);
      lines.push(row(kind, name, status, bad));
    }
  };
  const errors: string[] = [];
  let services = topo(p.services);
  if (only.length) {
    const wanted = new Set<string>();
    const add = (n: string) => {
      if (wanted.has(n)) return;
      wanted.add(n);
      for (const d of Object.keys(p.services.find((s) => s.name === n)?.dependsOn ?? {})) add(d);
    };
    for (const o of only) {
      if (!p.services.some((s) => s.name === o)) return fail([...pre, ...err(`no such service: ${o}`)]);
      add(o);
    }
    services = services.filter((s) => wanted.has(s.name));
  }

  // Imágenes: build o pull.
  for (const s of services) {
    const ref = s.image ?? `${p.name}-${s.name}`;
    if (s.build && (flags.has('--build') || !findImage(state, ref))) {
      const r = runBuild(state, { context: s.build.context, ...(s.build.dockerfile ? { file: s.build.dockerfile } : {}), tags: [ref], buildArgs: s.build.args, noCache: false, secrets: {}, load: true });
      pre.push(...r.lines);
      if (r.code !== 0) return fail([...pre, ...err(`failed to solve: service "${s.name}" failed to build`)]);
      setRow('Service', s.name, 'Built');
    } else if (!findImage(state, ref)) {
      const r = pullOutput(state, ref);
      if (r.code !== 0) {
        setRow('', s.name, 'Error', true);
        return fail([...pre, { text: `[+] Running 0/${services.length}` }, ...lines, ...err(r.lines.map((l) => l.text).join('\n'))]);
      }
      setRow('', s.name, `Pulled`);
    }
  }

  for (const n of ['default', ...p.networks]) {
    if (n === 'default' && !p.services.some((s) => s.networks.includes('default'))) continue;
    if (!findNetwork(state, netName(p, n))) {
      addNetwork(state, netName(p, n), { compose: p.name });
      setRow('Network', netName(p, n), 'Created');
    }
  }
  for (const v of p.volumes) {
    if (!state.volumes.some((x) => x.name === volName(p, v))) {
      ensureVolume(state, volName(p, v), p.name);
      setRow('Volume', `"${volName(p, v)}"`, 'Created');
    }
  }

  const failed = new Set<string>();
  for (const s of services) {
    const name = cname(p, s);
    const image = findImage(state, s.image ?? `${p.name}-${s.name}`)!;
    const hash = hashHex(JSON.stringify({ ...s, image: image.id }), 16);
    let c = state.containers.find((x) => x.name === name);

    // Dependencias: esperar a healthy si se pide.
    for (const [dep, cond] of Object.entries(s.dependsOn)) {
      const dc = state.containers.find((x) => x.compose?.project === p.name && x.compose.service === dep);
      if (!dc || failed.has(dep)) {
        errors.push(`dependency failed to start: container ${cname(p, p.services.find((x) => x.name === dep)!)} exited (1)`);
        failed.add(s.name);
        break;
      }
      if (cond === 'service_healthy') {
        if (!dc.health) {
          errors.push(`dependency failed to start: container ${dc.name} has no healthcheck configured`);
          failed.add(s.name);
          break;
        }
        const def = imageOf(state, dc)?.def;
        const tool = /\b(curl|wget|pg_isready|redis-cli)\b/.exec(dc.health.cmd)?.[1];
        const healthy = dc.status === 'running' && (def?.kind === 'app' || (tool !== undefined && (def?.healthTools ?? []).includes(tool)));
        if (!healthy) {
          dc.health.status = 'unhealthy';
          setRow('Container', dc.name, 'Error', true);
          errors.push(`dependency failed to start: container ${dc.name} is unhealthy`);
          failed.add(s.name);
          break;
        }
        dc.readyAt = Math.min(dc.readyAt, state.tick);
        dc.health.status = 'healthy';
        setRow('Container', dc.name, 'Healthy');
      }
      if (cond === 'service_completed_successfully' && !(dc.status === 'exited' && dc.exitCode === 0)) {
        errors.push(`service "${dep}" didn't complete successfully: exit ${dc.exitCode}`);
        failed.add(s.name);
        break;
      }
    }
    if (failed.has(s.name)) continue;

    let action = 'Started';
    if (c && c.compose?.hash === hash && !flags.has('--force-recreate')) {
      if (c.status === 'running') {
        setRow('Container', name, 'Running');
        continue;
      }
    } else {
      if (c) {
        removeContainer(state, c);
        action = 'Recreated';
      } else action = 'Created';
      const ports = s.ports.map(parsePort).filter((x): x is Port => Boolean(x));
      c = createContainer(state, {
        name,
        image,
        imageRef: s.image ?? `${p.name}-${s.name}`,
        ...(s.command ? { cmd: s.command } : {}),
        ...(s.entrypoint ? { entrypoint: s.entrypoint } : {}),
        env: s.environment,
        ports,
        mounts: svcMounts(p, s),
        network: netName(p, s.networks[0]!),
        aliases: [s.name],
        restart: s.restart ?? 'no',
        ...(s.user ? { user: s.user } : {}),
        ...(s.memLimit ? { memory: s.memLimit } : {}),
        readOnly: s.readOnly ?? false,
        ...(s.healthcheck ? { healthCmd: s.healthcheck } : {}),
        compose: { project: p.name, service: s.name, hash },
      });
      for (const n of s.networks.slice(1)) connect(state, c, netName(p, n), [s.name]);
    }
    const conflict = c.ports.find((pt) => state.containers.some((o) => o !== c && o.status === 'running' && o.ports.some((x) => x.host === pt.host && x.proto === pt.proto)));
    if (conflict) {
      setRow('Container', name, 'Error', true);
      errors.push(`Error response from daemon: driver failed programming external connectivity on endpoint ${name} (${hashHex(c.id, 64)}): Bind for ${conflict.hostIp}:${conflict.host} failed: port is already allocated`);
      failed.add(s.name);
      continue;
    }
    startContainer(state, c, { foreground: false });
    if (c.status !== 'running') failed.add(s.name);
    setRow('Container', name, action === 'Created' ? 'Started' : action);
  }

  const total = lines.length;
  const head: TermLine = { text: `[+] Running ${total - lines.filter((l) => l.kind === 'err').length}/${total}` };
  if (errors.length) return fail([...pre, head, ...lines, ...err(...errors)]);

  if (!detach) {
    const cs = projectContainers(state, p.name);
    const w = Math.max(...cs.map((c) => c.compose!.service.length + 2));
    const attached: TermLine[] = [{ text: `Attaching to ${cs.map((c) => c.name).join(', ')}` }];
    for (const c of cs) for (const l of c.logs) attached.push({ text: `${`${c.compose!.service}-1`.padEnd(w)}  | ${l}` });
    attached.push({ text: '^C' }, sim('con `up` en primer plano la terminal se queda enganchada a los logs; usa `docker compose up -d`.'), { text: 'Gracefully stopping... (press Ctrl+C again to force)' });
    for (const c of cs) {
      if (c.status === 'running') stopContainer(state, c, 'TERM');
      attached.push(row('Container', c.name, 'Stopped'));
    }
    emit(state, 'compose:up');
    return ok([...pre, head, ...lines, ...attached]);
  }
  emit(state, 'compose:up');
  return ok([...pre, head, ...lines]);
}

function down(state: DockerState, p: Project, flags: Set<string>): Out {
  const lines: TermLine[] = [];
  const cs = projectContainers(state, p.name).reverse();
  for (const c of cs) {
    if (c.status === 'running') stopContainer(state, c, 'TERM');
    lines.push(row('Container', c.name, 'Stopped'));
    removeContainer(state, c);
    lines[lines.length - 1] = row('Container', c.name, 'Removed');
  }
  if (flags.has('-v') || flags.has('--volumes')) {
    for (const v of p.volumes) {
      const name = volName(p, v);
      if (state.volumes.some((x) => x.name === name)) {
        state.volumes = state.volumes.filter((x) => x.name !== name);
        lines.push(row('Volume', name, 'Removed'));
      }
    }
  }
  for (const n of state.networks.filter((x) => x.compose === p.name)) {
    if (state.containers.some((c) => c.networks.includes(n.name))) continue;
    state.networks = state.networks.filter((x) => x !== n);
    lines.push(row('Network', n.name, 'Removed'));
  }
  if (flags.has('--rmi')) for (const s of p.services) if (s.build) state.images = state.images.filter((i) => !i.repoTags.includes(`${p.name}-${s.name}:latest`));
  emit(state, 'compose:down');
  return ok([{ text: `[+] Running ${lines.length}/${lines.length}` }, ...lines]);
}

function ps(state: DockerState, p: Project, flags: Set<string>): Out {
  let cs = projectContainers(state, p.name);
  if (!flags.has('-a') && !flags.has('--all')) cs = cs.filter((c) => c.status === 'running' || c.status === 'restarting');
  if (flags.has('-q')) return ok(cs.map((c) => ({ text: c.id.slice(0, 12) })));
  const rows = cs.map((c) => [c.name, c.image, commandText(c), c.compose!.service, `${statusText(state, { ...c, status: 'exited', finished: c.created } as Container).replace(/^Exited \(\d+\) /, '')}`, statusText(state, c), portsText(state, c)]);
  return ok(out(...formatTable(['NAME', 'IMAGE', 'COMMAND', 'SERVICE', 'CREATED', 'STATUS', 'PORTS'], rows)));
}

function logs(state: DockerState, p: Project, flags: Set<string>, only: string[]): Out {
  for (const o of only) if (!p.services.some((s) => s.name === o)) return fail(err(`no such service: ${o}`));
  const cs = projectContainers(state, p.name).filter((c) => !only.length || only.includes(c.compose!.service));
  const w = Math.max(0, ...cs.map((c) => c.compose!.service.length + 2));
  const lines: TermLine[] = [];
  for (const c of cs) for (const l of c.logs) lines.push({ text: `${`${c.compose!.service}-1`.padEnd(w)}  | ${l}` });
  if (flags.has('-f') || flags.has('--follow')) lines.push(sim('siguiendo los logs… Ctrl+C para salir'), { text: '^C' });
  return ok(lines);
}

function lifecycle(state: DockerState, p: Project, sub: 'stop' | 'start' | 'restart', only: string[]): Out {
  const cs = projectContainers(state, p.name).filter((c) => !only.length || only.includes(c.compose!.service));
  const lines: TermLine[] = [];
  for (const c of cs) {
    if (sub !== 'start' && c.status === 'running') stopContainer(state, c, 'TERM');
    if (sub !== 'stop' && c.status !== 'running') startContainer(state, c, { foreground: false });
    lines.push(row('Container', c.name, sub === 'stop' ? 'Stopped' : sub === 'start' ? 'Started' : 'Started'));
  }
  return ok([{ text: `[+] ${sub === 'stop' ? 'Stopping' : sub === 'start' ? 'Running' : 'Restarting'} ${lines.length}/${lines.length}` }, ...lines]);
}

const HELP = [
  'Usage:  docker compose [OPTIONS] COMMAND',
  '',
  'Define and run multi-container applications with Docker',
  '',
  'Options:',
  '  -f, --file stringArray     Compose configuration files',
  '  -p, --project-name string  Project name',
  '',
  'Commands:',
  '  build       Build or rebuild services',
  '  config      Parse, resolve and render compose file in canonical format',
  '  down        Stop and remove containers, networks',
  '  exec        Execute a command in a running container',
  '  logs        View output from containers',
  '  ls          List running compose projects',
  '  ps          List containers',
  '  pull        Pull service images',
  '  restart     Restart service containers',
  '  start       Start services',
  '  stop        Stop services',
  '  up          Create and start containers',
  '  version     Show the Docker Compose version information',
];

export function composeCommand(state: DockerState, args: string[]): Out {
  const files: string[] = [];
  let projectName: string | undefined;
  let i = 0;
  for (; i < args.length; i++) {
    const a = args[i]!;
    if (a === '-f' || a === '--file') files.push(args[++i] ?? '');
    else if (a.startsWith('--file=')) files.push(a.slice(7));
    else if (a === '-p' || a === '--project-name') projectName = args[++i];
    else break;
  }
  const [sub, ...rest] = args.slice(i);
  if (!sub || sub === '--help' || sub === 'help') return ok(out(...HELP));
  if (sub === 'version') return ok(out('Docker Compose version v2.29.7'));
  if (sub === 'ls') {
    const projects = [...new Set(state.containers.map((c) => c.compose?.project).filter(Boolean))] as string[];
    return ok(out(...formatTable(['NAME', 'STATUS', 'CONFIG FILES'], projects.map((pr) => [pr, `running(${projectContainers(state, pr).filter((c) => c.status === 'running').length})`, '/home/dev/lab/compose.yaml']))));
  }
  const flags = new Set(rest.filter((a) => a.startsWith('-')));
  const positionals = rest.filter((a) => !a.startsWith('-'));
  let p: Project;
  try {
    p = loadProject(state, files, projectName);
  } catch (e) {
    if (e instanceof ComposeError) return fail(err(e.message));
    throw e;
  }
  tickHealth(state);
  switch (sub) {
    case 'up':
      return up(state, p, flags, positionals);
    case 'down':
      return down(state, p, flags);
    case 'ps':
      return ps(state, p, flags);
    case 'logs':
      return logs(state, p, flags, positionals);
    case 'config': {
      const warnings = p.warnings.map((w) => warn(`WARN[0000] ${w}`));
      if (flags.has('--services')) return ok([...warnings, ...p.services.map((s) => ({ text: s.name }))]);
      const doc = { ...p.doc, networks: { ...((p.doc.networks as object) ?? {}), default: { name: `${p.name}_default` } } };
      return ok([...warnings, ...out(stringify(doc, { lineWidth: 0 }).replace(/\n$/, ''))]);
    }
    case 'exec': {
      const k = rest.findIndex((a) => !a.startsWith('-'));
      const svc = rest[k];
      const cmd = rest.slice(k + 1);
      if (!svc || !cmd.length) return fail(err('"docker compose exec" requires at least 2 arguments.'));
      if (!p.services.some((s) => s.name === svc)) return fail(err(`no such service: ${svc}`));
      const c = projectContainers(state, p.name).find((x) => x.compose!.service === svc);
      if (!c || c.status !== 'running') return fail(err(`service "${svc}" is not running`));
      if (cmd.length === 1 && /^(sh|bash|\/bin\/sh|\/bin\/bash)$/.test(cmd[0]!)) {
        state.session = { containerId: c.id, mode: 'exec', user: effectiveUser(state, c), cwd: c.workdir };
        return ok();
      }
      return execArgv(state, c, cmd, effectiveUser(state, c));
    }
    case 'stop':
    case 'start':
    case 'restart':
      return lifecycle(state, p, sub, positionals);
    case 'pull': {
      const lines: TermLine[] = [];
      for (const s of p.services) {
        if (!s.image) continue;
        const r = pullOutput(state, s.image);
        lines.push(row('', s.name, r.code === 0 ? 'Pulled' : 'Error', r.code !== 0));
      }
      return ok([{ text: `[+] Pulling ${lines.length}/${lines.length}` }, ...lines]);
    }
    case 'build': {
      const lines: TermLine[] = [];
      for (const s of p.services) {
        if (!s.build) continue;
        const r = runBuild(state, { context: s.build.context, ...(s.build.dockerfile ? { file: s.build.dockerfile } : {}), tags: [s.image ?? `${p.name}-${s.name}`], buildArgs: s.build.args, noCache: flags.has('--no-cache'), secrets: {}, load: true });
        lines.push(...r.lines);
        if (r.code !== 0) return fail(lines);
      }
      return ok(lines.length ? lines : [sim('ningún servicio tiene `build`.')]);
    }
    case 'rm': {
      const cs = projectContainers(state, p.name).filter((c) => c.status !== 'running');
      for (const c of cs) removeContainer(state, c);
      return ok(cs.length ? cs.map((c) => row('Container', c.name, 'Removed')) : out('No stopped containers'));
    }
    default:
      return fail(err(`unknown docker command: "compose ${sub}"`));
  }
}
