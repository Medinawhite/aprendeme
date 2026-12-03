/**
 * Núcleo del simulador Docker: imágenes, redes, arranque de contenedores, DNS, HTTP y sistema de ficheros
 * de los contenedores (docker-spec §4.4, §4.6, §4.7).
 */
import { createRng, hashHex, joinPath, nextInt, normalizePath, type TermLine } from '@core/sim';
import { catalogImage, type ImageDef } from './data';
import type { Container, DockerState, Image, Mount, Network, Port, Volume } from './state';
import { emit, envMap, err, findContainer, findImage, mergeEnv, newId, normRef, parseMemory, parseRef, randomName, sim } from './util';

// ---------------------------------------------------------------- imágenes

/** Imagen de app «construida con el Dockerfile por defecto de Node» (docker-spec §4.3) para refs fuera del catálogo. */
export function defaultAppDef(ref: string): ImageDef {
  const base = catalogImage('node:20-alpine')!;
  return {
    ...base,
    ref,
    kind: 'app',
    sizeMB: 153,
    port: 3000,
    cmd: ['node', 'server.js'],
    entrypoint: [],
    base: 'node:20-alpine',
    http: { '/': '{"status":"ok"}' },
    logs: ['API escuchando en :3000'],
    process: 'node server.js',
    workdir: '/app',
    expose: [3000],
    cves: { critical: 0, high: 2 },
    layers: [
      ...base.layers,
      { createdBy: 'WORKDIR /app', sizeMB: 0 },
      { createdBy: 'COPY package*.json ./ # buildkit', sizeMB: 0.01 },
      { createdBy: 'RUN /bin/sh -c npm ci --omit=dev # buildkit', sizeMB: 18 },
      { createdBy: 'COPY . . # buildkit', sizeMB: 0.02 },
      { createdBy: 'EXPOSE map[3000/tcp:{}]', sizeMB: 0 },
      { createdBy: 'CMD ["node" "server.js"]', sizeMB: 0 },
    ],
  };
}

export function addImage(state: DockerState, def: ImageDef, tags: string[], opts: { platform?: string; created?: number; id?: string } = {}): Image {
  const normalized = tags.map(normRef);
  for (const t of normalized) untag(state, t);
  const img: Image = {
    id: opts.id ?? newId(state),
    repoTags: normalized,
    def,
    platform: opts.platform ?? 'linux/amd64',
    created: opts.created ?? state.clock,
    digest: hashHex(`${def.ref}|${normalized.join(',')}|${def.sizeMB}`),
  };
  state.images.push(img);
  return img;
}

/** Quita un tag de la imagen que lo tenga. Si se queda sin tags pasa a dangling (`<none>`). */
export function untag(state: DockerState, tag: string): void {
  for (const img of state.images) {
    const i = img.repoTags.indexOf(tag);
    if (i >= 0) {
      img.repoTags.splice(i, 1);
      if (img.repoTags.length === 0) img.dangling = true;
    }
  }
}

export function tagImage(img: Image, tag: string, state: DockerState): void {
  const n = normRef(tag);
  if (img.repoTags.includes(n)) return;
  untag(state, n);
  img.repoTags.push(n);
  img.dangling = false;
}

/** Definición descargable para un ref: catálogo o algo publicado con `push` en esta sesión. */
export function remoteDef(state: DockerState, ref: string): { def: ImageDef; platform?: string } | undefined {
  const n = normRef(ref);
  const pushed = [...state.pushed].reverse().find((p) => normRef(p.ref) === n);
  if (pushed) return { def: pushed.def, platform: pushed.platforms.includes('linux/amd64') ? 'linux/amd64' : pushed.platforms[0]! };
  const def = catalogImage(n);
  return def ? { def } : undefined;
}

export function pullOutput(state: DockerState, ref: string): { lines: TermLine[]; image?: Image; code: number } {
  const n = normRef(ref);
  const { repo, tag, registry } = parseRef(n);
  const existing = findImage(state, n);
  const remote = remoteDef(state, n);
  const display = registry === 'docker.io' ? (repo.includes('/') ? repo : `library/${repo}`) : `${registry}/${repo}`;
  if (!remote) {
    if (existing) return { lines: [{ text: `${tag}: Pulling from ${display}` }, { text: `Status: Image is up to date for ${n}` }, { text: fullRef(n) }], image: existing, code: 0 };
    const msg =
      registry === 'docker.io'
        ? `Error response from daemon: pull access denied for ${repo}, repository does not exist or may require 'docker login': denied: requested access to the resource is denied`
        : `Error response from daemon: manifest unknown`;
    return { lines: err(msg), code: 1 };
  }
  if (existing && existing.def === remote.def) {
    return { lines: [{ text: `${tag}: Pulling from ${display}` }, { text: `Digest: sha256:${existing.digest}` }, { text: `Status: Image is up to date for ${n}` }, { text: fullRef(n) }], image: existing, code: 0 };
  }
  const layers = Math.max(1, Math.min(6, remote.def.layers.filter((l) => l.sizeMB > 0).length || 3));
  const lines: TermLine[] = [{ text: `${tag}: Pulling from ${display}` }];
  for (let i = 0; i < layers; i++) lines.push({ text: `${hashHex(`${n}#${i}`, 12)}: Pull complete` });
  const image = addImage(state, remote.def, [n], { ...(remote.platform ? { platform: remote.platform } : {}), created: -nextInt(state.rng, 3, 30) * 86400 });
  lines.push({ text: `Digest: sha256:${image.digest}` }, { text: `Status: Downloaded newer image for ${n}` }, { text: fullRef(n) });
  return { lines, image, code: 0 };
}

export function fullRef(n: string): string {
  const { registry, repo, tag } = parseRef(n);
  return registry === 'docker.io' ? `docker.io/${repo.includes('/') ? repo : `library/${repo}`}:${tag}` : `${registry}/${repo}:${tag}`;
}

export const imageOf = (state: DockerState, c: Container): Image | undefined => state.images.find((i) => i.id === c.imageId);

// ---------------------------------------------------------------- redes

export function addNetwork(state: DockerState, name: string, opts: { builtin?: boolean; driver?: Network['driver']; compose?: string } = {}): Network {
  const driver = opts.driver ?? 'bridge';
  const used = state.networks.map((n) => n.subnet ?? 0);
  const subnet = driver === 'bridge' ? (name === 'bridge' ? 17 : Math.max(17, ...used) + 1) : undefined;
  const net: Network = {
    name,
    id: newId(state),
    driver,
    ...(subnet !== undefined ? { subnet } : {}),
    builtin: opts.builtin ?? false,
    created: state.clock,
    nextIp: 2,
    ...(opts.compose ? { compose: opts.compose } : {}),
  };
  state.networks.push(net);
  return net;
}

export const findNetwork = (state: DockerState, name: string) => state.networks.find((n) => n.name === name || (name.length >= 4 && n.id.startsWith(name)));

/** Conecta un contenedor a una red y le da IP. */
export function connect(state: DockerState, c: Container, netName: string, aliases: string[] = []): void {
  const net = findNetwork(state, netName);
  if (!net || c.networks.includes(net.name)) return;
  c.networks.push(net.name);
  if (net.subnet !== undefined) c.ips[net.name] = `172.${net.subnet}.0.${net.nextIp++}`;
  for (const a of aliases) if (!c.aliases.includes(a)) c.aliases.push(a);
}

export const isUserNetwork = (state: DockerState, name: string) => {
  const n = findNetwork(state, name);
  return Boolean(n && !n.builtin && n.driver === 'bridge');
};

// ---------------------------------------------------------------- volúmenes

export function ensureVolume(state: DockerState, name: string, compose?: string): Volume {
  let v = state.volumes.find((x) => x.name === name);
  if (!v) {
    v = { name, data: {}, tables: [], created: state.clock, ...(compose ? { compose } : {}) };
    state.volumes.push(v);
  }
  return v;
}

export const VOLUME_NAME = /^[A-Za-z0-9][\w.-]*$/;

/** `-v origen:destino[:ro]` → montaje. `undefined` si la sintaxis no es válida. */
export function parseVolumeSpec(spec: string): Mount | undefined {
  const parts = spec.split(':');
  if (parts.length === 1) return { type: 'volume', source: '', target: parts[0]!, ro: false };
  const [src, target, mode] = parts as [string, string, string | undefined];
  if (!target || !target.startsWith('/')) return undefined;
  const ro = mode === 'ro';
  if (VOLUME_NAME.test(src)) return { type: 'volume', source: src, target: normalizePath(target), ro };
  return { type: 'bind', source: labPath(src), target: normalizePath(target), ro };
}

/** Ruta del host → ruta dentro de ~/lab (`./web`, `$(pwd)/web`, `~/lab/web` → `web`). */
export function labPath(src: string): string {
  let p = src.replace(/^\$\(pwd\)/, '.').replace(/^\$PWD/, '.').replace(/^~\/lab/, '.').replace(/^\/home\/dev\/lab/, '.');
  if (p.startsWith('~')) p = p.replace(/^~/, '/home/dev');
  return p.startsWith('/') ? normalizePath(p) : normalizePath(p) || '.';
}

// ---------------------------------------------------------------- contenedores

export interface NewContainer {
  name?: string;
  image: Image;
  imageRef: string;
  cmd?: string[];
  entrypoint?: string[];
  env?: string[];
  ports?: Port[];
  mounts?: Mount[];
  network?: string;
  aliases?: string[];
  restart?: string;
  user?: string;
  memory?: string;
  cpus?: string;
  readOnly?: boolean;
  autoRemove?: boolean;
  workdir?: string;
  healthCmd?: string;
  compose?: Container['compose'];
}

export function createContainer(state: DockerState, o: NewContainer): Container {
  const def = o.image.def;
  const c: Container = {
    id: newId(state),
    name: o.name ?? randomName(state),
    image: o.imageRef,
    imageId: o.image.id,
    status: 'created',
    exitCode: 0,
    oomKilled: false,
    ports: o.ports ?? [],
    env: mergeEnv(['PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'], def.env, o.env ?? []),
    mounts: o.mounts ?? [],
    networks: [],
    aliases: [],
    ips: {},
    restart: o.restart ?? 'no',
    ...(o.user ? { user: o.user } : {}),
    ...(o.memory ? { memory: o.memory } : {}),
    ...(o.cpus ? { cpus: o.cpus } : {}),
    readOnly: o.readOnly ?? false,
    ...(o.healthCmd ? { health: { cmd: o.healthCmd, status: 'starting' as const, at: state.tick } } : {}),
    fs: {},
    deleted: [],
    logs: [],
    cmd: o.cmd ?? def.cmd,
    entrypoint: o.entrypoint ?? def.entrypoint,
    workdir: o.workdir ?? def.workdir ?? '/',
    autoRemove: o.autoRemove ?? false,
    created: state.clock,
    started: 0,
    finished: 0,
    readyAt: 0,
    pgTables: [],
    ...(o.compose ? { compose: o.compose } : {}),
  };
  connect(state, c, o.network ?? 'bridge', o.aliases ?? []);
  // Un volumen vacío montado donde la imagen tiene ficheros se rellena con ellos (comportamiento real de Docker).
  for (const m of c.mounts) {
    if (m.type !== 'volume') continue;
    if (!m.source) m.source = newId(state);
    const vol = ensureVolume(state, m.source);
    if (Object.keys(vol.data).length === 0) {
      for (const [p, content] of Object.entries(def.files)) {
        if (p.startsWith(`${m.target}/`)) vol.data[p.slice(m.target.length)] = content;
      }
    }
  }
  state.containers.push(c);
  emit(state, `run:${c.name}`);
  return c;
}

export function removeContainer(state: DockerState, c: Container): void {
  state.containers = state.containers.filter((x) => x !== c);
}

export const effectiveUser = (state: DockerState, c: Container) => c.user ?? imageOf(state, c)?.def.user ?? 'root';

export function isRootUser(user: string): boolean {
  const name = user.split(':')[0]!;
  return name === 'root' || name === '0' || name === '';
}

export const argvOf = (c: Container) => [...c.entrypoint, ...c.cmd];

export const containerEnv = (c: Container) => envMap(c.env);

/** Puerto en el que escucha el proceso principal, o `null`. */
export function listenPort(state: DockerState, c: Container): number | null {
  const def = imageOf(state, c)?.def;
  if (!def) return null;
  if (def.kind === 'app') {
    const p = Number(containerEnv(c).PORT);
    return Number.isInteger(p) && p > 0 ? p : def.port;
  }
  if (def.kind === 'server') return def.port;
  return null;
}

export function isReady(state: DockerState, c: Container): boolean {
  return c.status === 'running' && state.tick >= c.readyAt;
}

export function hostOfUrl(url: string): string | undefined {
  const m = /^[a-z][\w+.-]*:\/\/(?:[^@/]*@)?([^:/?#]+)/i.exec(url);
  return m?.[1];
}

export type Resolution = { kind: 'container'; container: Container; ip: string } | { kind: 'external'; ip: string; ready: boolean } | { kind: 'self'; ip: string };

/** Resuelve un nombre desde un contenedor (docker-spec §4.6, §4.7). `undefined` = no resuelve. */
export function resolveHost(state: DockerState, from: Container, host: string): Resolution | undefined {
  if (from.networks.length === 1 && from.networks[0] === 'none') return undefined;
  if (host === 'localhost' || host === '127.0.0.1' || host === from.name || host === from.id.slice(0, 12)) return { kind: 'self', ip: '127.0.0.1' };
  const shared = from.networks.filter((n) => isUserNetwork(state, n));
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    for (const c of state.containers) {
      if (c === from || c.status !== 'running') continue;
      for (const n of from.networks) if (c.ips[n] === host) return { kind: 'container', container: c, ip: host };
    }
    return host.startsWith('172.') ? undefined : { kind: 'external', ip: host, ready: true };
  }
  for (const c of state.containers) {
    if (c === from || c.status !== 'running') continue;
    const net = shared.find((n) => c.networks.includes(n));
    if (!net) continue;
    if (c.name === host || c.aliases.includes(host) || (host.length >= 12 && c.id.startsWith(host))) return { kind: 'container', container: c, ip: c.ips[net] ?? '172.18.0.2' };
  }
  if (state.hosts.includes(host)) return { kind: 'external', ip: `10.0.${(hashHex(host, 2).charCodeAt(0) % 200) + 10}.${(hashHex(host, 2).charCodeAt(1) % 200) + 10}`, ready: true };
  if (host.includes('.') && !/\.(local|internal|interno|svc)$/.test(host)) {
    const h = hashHex(host, 4);
    return { kind: 'external', ip: `${(parseInt(h.slice(0, 2), 16) % 150) + 50}.${parseInt(h.slice(2, 4), 16)}.${(h.charCodeAt(0) % 200) + 1}.${(h.charCodeAt(3) % 200) + 1}`, ready: false };
  }
  return undefined;
}

// ---------------------------------------------------------------- arranque

export interface StartResult {
  /** Lo que se imprime en primer plano. */
  lines: TermLine[];
  /** El arranque falló de forma que `docker run/start` devuelve error. */
  code?: number;
}

/** Comprueba si el proceso principal puede arrancar. Devuelve el error (logs + exit) o `undefined`. */
export function diagnose(state: DockerState, c: Container): { logs: string[]; code: number; oom?: boolean } | undefined {
  const img = imageOf(state, c);
  if (!img) return undefined;
  const def = img.def;
  const env = containerEnv(c);
  for (const [name, lines] of Object.entries(def.requiredEnv)) {
    if (!env[name]) return { logs: lines, code: 1 };
  }
  if (def.minMemoryMB && c.memory) {
    const bytes = parseMemory(c.memory);
    if (bytes !== undefined && bytes < def.minMemoryMB * 1024 ** 2) return { logs: def.oomLogs, code: 137, oom: true };
  }
  const user = effectiveUser(state, c);
  const port = listenPort(state, c);
  if (def.kind === 'app' && !isRootUser(user) && port !== null && port < 1024 && isServerArgv(argvOf(c))) {
    return { logs: [`Error: listen EACCES: permission denied 0.0.0.0:${port}`], code: 1 };
  }
  if (def.built && state.appWritesTo && !isRootUser(user) && isServerArgv(argvOf(c))) {
    const target = state.appWritesTo;
    const uid = user.split(':')[0]!;
    const writable = def.groupWritable.some((p) => target === p || target.startsWith(`${p}/`)) || def.user.split(':')[0] === uid;
    if (!writable) return { logs: [`Error: EACCES: permission denied, mkdir '${target}'`], code: 1 };
  }
  if (def.dependsOn) {
    const url = env[def.dependsOn.urlFromEnv] ?? '';
    const host = hostOfUrl(url) ?? '';
    const r = resolveHost(state, c, host);
    const fill = (s: string | undefined) => (s ?? '').replace('{host}', host);
    if (!r) return { logs: [fill(def.errors.dnsFail ?? `Error: getaddrinfo ENOTFOUND {host}`)], code: 1 };
    if (r.kind === 'container' && !isReady(state, r.container)) {
      return { logs: [fill(def.errors.notReady ?? `Error: connect ECONNREFUSED {host}:5432`).replace(host, r.ip)], code: 1 };
    }
  }
  return undefined;
}

const SHELLS = new Set(['sh', 'bash', 'ash', '/bin/sh', '/bin/bash', '/bin/ash']);
export const isShell = (cmd: string | undefined) => cmd !== undefined && SHELLS.has(cmd);

/** Comandos que el simulador ejecuta dentro de un contenedor (y que, como CMD, terminan). */
export const BUILTINS = new Set([
  'ls', 'cat', 'echo', 'sh', 'bash', 'ash', 'whoami', 'id', 'hostname', 'env', 'printenv', 'pwd', 'ps', 'ping', 'curl', 'wget', 'nslookup',
  'psql', 'pg_isready', 'apk', 'apt-get', 'apt', 'sleep', 'exit', 'true', 'false', 'mkdir', 'touch', 'rm', 'date', 'uname', 'df', 'tail', 'head',
  'redis-cli', 'nc', 'top', 'free',
]);

/** El proceso principal es un servidor (node, nginx, un binario de la app…) y no un comando del simulador. */
export function isServerArgv(argv: string[]): boolean {
  let a = argv;
  if (isShell(a[0]) && a[1] === '-c') a = (a[2] ?? '').split(/\s+/);
  const bin = (a[0] ?? '').split('/').pop() ?? '';
  return bin !== '' && !BUILTINS.has(bin);
}

/** Proceso que nunca termina (`sleep infinity`, `tail -f /dev/null`). */
export function isLongRunning(argv: string[]): boolean {
  let a = argv;
  if (isShell(a[0]) && a[1] === '-c') a = (a[2] ?? '').split(/\s+/);
  if (a[0] === 'sleep') return a[1] === 'infinity' || Number(a[1]) >= 30;
  if (a[0] === 'tail' && a.includes('-f')) return true;
  if (a[0] === 'top') return true;
  return false;
}

export function markExited(state: DockerState, c: Container, code: number, oom = false): void {
  c.status = 'exited';
  c.exitCode = code;
  c.oomKilled = oom;
  c.finished = state.clock;
  if (c.health) c.health.status = 'unhealthy';
}

const restartsOnFailure = (c: Container) => c.restart === 'always' || c.restart === 'unless-stopped' || c.restart.startsWith('on-failure');

/** Ejecuta un comando dentro del contenedor: lo inyecta `commands/container.ts` para evitar un ciclo de imports. */
export type ExecFn = (state: DockerState, c: Container, argv: string[], user: string) => { lines: TermLine[]; code: number };
let execImpl: ExecFn | undefined;
export function setExec(fn: ExecFn): void {
  execImpl = fn;
}

/**
 * Arranca un contenedor ya creado. `foreground`: `docker run` sin `-d` (imprime la salida).
 * Devuelve lo que hay que pintar; el estado del contenedor queda actualizado.
 */
export function startContainer(state: DockerState, c: Container, opts: { foreground: boolean }): StartResult {
  const img = imageOf(state, c);
  if (!img) return { lines: err(`Error response from daemon: No such image: ${c.image}`), code: 1 };
  const def = img.def;
  c.status = 'running';
  c.exitCode = 0;
  c.oomKilled = false;
  c.started = state.clock;
  c.readyAt = state.tick + def.startupDelay;
  if (c.health) c.health = { ...c.health, status: 'starting', at: state.tick };
  const argv = argvOf(c);

  if (argv.length === 0) {
    removeContainerIfAuto(state, c);
    c.status = 'created';
    return { lines: err('docker: Error response from daemon: no command specified.'), code: 125 };
  }
  if (def.shellForm && def.shell === null) {
    markExited(state, c, 127);
    return {
      lines: err(
        `docker: Error response from daemon: failed to create task for container: failed to create shim task: OCI runtime create failed: runc create failed: unable to start container process: exec: "/bin/sh": stat /bin/sh: no such file or directory: unknown.`,
      ),
      code: 127,
    };
  }

  const problem = diagnose(state, c);
  if (problem) {
    c.logs.push(...problem.logs);
    if (restartsOnFailure(c) && !problem.oom) {
      c.logs.push(...problem.logs, ...problem.logs);
      c.status = 'restarting';
      c.exitCode = problem.code;
      return { lines: opts.foreground ? err(...problem.logs) : [] };
    }
    markExited(state, c, problem.code, problem.oom);
    const lines = opts.foreground ? err(...problem.logs) : [];
    removeContainerIfAuto(state, c);
    return { lines, ...(opts.foreground ? { code: problem.code } : {}) };
  }

  if (def.kind === 'oneshot') {
    c.logs.push(...def.output);
    markExited(state, c, def.exitCode);
    removeContainerIfAuto(state, c);
    return { lines: opts.foreground ? def.output.map((text) => ({ text })) : [], ...(opts.foreground && def.exitCode ? { code: def.exitCode } : {}) };
  }

  const server = def.kind === 'server' || (def.kind === 'app' && isServerArgv(argv));
  if (server) {
    const logs = def.kind === 'app' && def.built ? appLogs(state, c) : def.logs;
    c.logs.push(...logs);
    if (!opts.foreground) return { lines: [] };
    const lines: TermLine[] = logs.map((text) => ({ text }));
    lines.push({ text: '^C' }, sim('en primer plano la terminal quedaría enganchada a los logs; usa -d para dejarlo en segundo plano.'));
    markExited(state, c, 0);
    removeContainerIfAuto(state, c);
    return { lines };
  }

  // Imagen de sistema (o app cuyo proceso es un comando): se ejecuta el comando.
  if (isLongRunning(argv)) return { lines: [] };
  const bin = argv[0]!.split('/').pop()!;
  if (isShell(argv[0]) && argv.length === 1) {
    // `sh` sin -it: sin TTY ni stdin termina al instante.
    markExited(state, c, 0);
    removeContainerIfAuto(state, c);
    return { lines: [] };
  }
  let res: { lines: TermLine[]; code: number };
  if (BUILTINS.has(bin) && execImpl) res = execImpl(state, c, argv, effectiveUser(state, c));
  else res = { lines: [sim(`${argv.join(' ')} no está disponible en este lab.`)], code: 0 };
  c.logs.push(...res.lines.map((l) => l.text));
  if (c.status === 'running') markExited(state, c, res.code);
  removeContainerIfAuto(state, c);
  return { lines: opts.foreground ? res.lines : [], ...(opts.foreground && res.code ? { code: res.code } : {}) };
}

function appLogs(state: DockerState, c: Container): string[] {
  const port = listenPort(state, c);
  const def = imageOf(state, c)!.def;
  const argv = argvOf(c).join(' ');
  const lines: string[] = [];
  if (/npm (run )?start/.test(argv)) lines.push('> api-pedidos@1.0.0 start', '> node server.js');
  if (/node\b/.test(argv) || /npm/.test(argv)) lines.push(`API escuchando en :${port ?? def.port ?? 3000}`);
  else lines.push(`Servidor escuchando en :${port ?? def.port ?? 8080}`);
  return lines;
}

function removeContainerIfAuto(state: DockerState, c: Container): void {
  if (c.autoRemove && c.status !== 'running' && c.status !== 'restarting') removeContainer(state, c);
}

export function stopContainer(state: DockerState, c: Container, signal: 'TERM' | 'KILL'): void {
  const def = imageOf(state, c)?.def;
  // Un CMD en forma shell no reenvía SIGTERM (143); un `sleep` como PID 1 lo ignora y acaba con SIGKILL (137).
  const shellForm = def?.shellForm || (isShell(c.cmd[0]) && c.cmd[1] === '-c');
  const code = signal === 'KILL' || def?.kind === 'os' ? 137 : shellForm ? 143 : 0;
  markExited(state, c, code);
  if (c.autoRemove) removeContainer(state, c);
}

/** Avanza lo que depende del paso de los comandos: health checks (docker-spec §4.6). */
export function tickHealth(state: DockerState): void {
  for (const c of state.containers) {
    if (!c.health || c.status !== 'running' || c.health.status !== 'starting') continue;
    if (state.tick <= c.health.at) continue;
    const def = imageOf(state, c)?.def;
    const tool = /\b(curl|wget|pg_isready|redis-cli)\b/.exec(c.health.cmd)?.[1];
    const healthy = def?.kind === 'app' || (tool !== undefined && (def?.healthTools ?? []).includes(tool));
    c.health.status = healthy && isReady(state, c) ? 'healthy' : healthy ? 'starting' : 'unhealthy';
  }
}

// ---------------------------------------------------------------- sistema de ficheros del contenedor

const OS_RELEASE: Record<string, string[]> = {
  debian: ['PRETTY_NAME="Debian GNU/Linux 12 (bookworm)"', 'NAME="Debian GNU/Linux"', 'VERSION_ID="12"', 'ID=debian'],
  ubuntu: ['PRETTY_NAME="Ubuntu 24.04.1 LTS"', 'NAME="Ubuntu"', 'VERSION_ID="24.04"', 'ID=ubuntu', 'ID_LIKE=debian'],
  alpine: ['NAME="Alpine Linux"', 'ID=alpine', 'VERSION_ID=3.20.3', 'PRETTY_NAME="Alpine Linux v3.20"'],
  distroless: ['PRETTY_NAME="Distroless"', 'NAME="Debian GNU/Linux"', 'ID="debian"', 'VERSION_ID="12"'],
};

/** Ficheros que toda imagen tiene aunque el catálogo no los liste (`/etc/os-release`, `/etc/hostname`). */
function baseFiles(state: DockerState, c: Container): Record<string, string> {
  const def = imageOf(state, c)?.def;
  const os = OS_RELEASE[def?.os ?? ''];
  return { ...(os ? { '/etc/os-release': `${os.join('\n')}\n` } : {}), '/etc/hostname': `${c.id.slice(0, 12)}\n`, ...(def?.files ?? {}) };
}

type Located = { kind: 'volume'; volume: Volume; rel: string; mount: Mount } | { kind: 'bind'; path: string; mount: Mount } | { kind: 'tmpfs'; mount: Mount } | { kind: 'layer' };

function locate(state: DockerState, c: Container, path: string): Located {
  const p = normalizePath(path);
  const m = [...c.mounts].sort((a, b) => b.target.length - a.target.length).find((x) => p === x.target || p.startsWith(`${x.target}/`));
  if (!m) return { kind: 'layer' };
  const rel = p.slice(m.target.length) || '/';
  if (m.type === 'volume') return { kind: 'volume', volume: ensureVolume(state, m.source), rel, mount: m };
  if (m.type === 'bind') return { kind: 'bind', path: joinPath(m.source === '.' ? '' : m.source, rel.replace(/^\//, '')).replace(/^\//, ''), mount: m };
  return { kind: 'tmpfs', mount: m };
}

export function containerAbs(c: Container, path: string): string {
  return path.startsWith('/') ? normalizePath(path) : joinPath(c.workdir, path);
}

export function readContainerFile(state: DockerState, c: Container, path: string, emitEvents = true): string | undefined {
  const p = containerAbs(c, path);
  const loc = locate(state, c, p);
  let content: string | undefined;
  if (loc.kind === 'volume') content = loc.volume.data[loc.rel];
  else if (loc.kind === 'bind') content = state.files[loc.path];
  else if (c.deleted.includes(p)) content = undefined;
  else content = c.fs[p] ?? baseFiles(state, c)[p];
  if (emitEvents) {
    const tag = loc.kind === 'volume' ? `volume:${loc.volume.name}:${loc.rel}` : `container:${c.name}:${p}`;
    emit(state, `fs-read:${tag}:${content === undefined ? 'miss' : 'ok'}`);
  }
  return content;
}

/** Escribe un fichero. Devuelve el error de shell si no se puede. */
export function writeContainerFile(state: DockerState, c: Container, path: string, content: string, append: boolean): string | undefined {
  const p = containerAbs(c, path);
  const loc = locate(state, c, p);
  if ((loc.kind !== 'layer' && loc.mount.ro) || (c.readOnly && loc.kind === 'layer')) return `sh: can't create ${p}: Read-only file system`;
  const prev = append ? (readContainerFile(state, c, p, false) ?? '') : '';
  if (loc.kind === 'volume') {
    loc.volume.data[loc.rel] = prev + content;
    emit(state, `fs-write:volume:${loc.volume.name}:${loc.rel}`);
  } else if (loc.kind === 'bind') {
    state.files[loc.path] = prev + content;
    emit(state, `fs-write:container:${c.name}:${p}`);
  } else {
    c.fs[p] = prev + content;
    c.deleted = c.deleted.filter((d) => d !== p);
    emit(state, `fs-write:container:${c.name}:${p}`);
  }
  return undefined;
}

/** Ficheros visibles en el contenedor (para `ls`): imagen + capa + montajes. */
export function containerFiles(state: DockerState, c: Container): Record<string, string> {
  const all: Record<string, string> = { ...baseFiles(state, c), ...c.fs };
  for (const d of c.deleted) delete all[d];
  for (const m of c.mounts) {
    for (const k of Object.keys(all)) if (k.startsWith(`${m.target}/`)) delete all[k];
    if (m.type === 'volume') {
      const v = state.volumes.find((x) => x.name === m.source);
      for (const [rel, content] of Object.entries(v?.data ?? {})) all[normalizePath(`${m.target}/${rel}`)] = content;
      all[`${m.target}/.`] = '';
    } else if (m.type === 'bind') {
      const prefix = m.source === '.' ? '' : `${m.source}/`;
      for (const [p, content] of Object.entries(state.files)) if (p.startsWith(prefix)) all[normalizePath(`${m.target}/${p.slice(prefix.length)}`)] = content;
      all[`${m.target}/.`] = '';
    }
  }
  for (const dir of ['/bin', '/etc', '/home', '/root', '/tmp', '/usr', '/var']) all[`${dir}/.`] = '';
  return all;
}

// ---------------------------------------------------------------- HTTP

export type HttpResult = { ok: true; body: string } | { ok: false; error: 'refused' | 'empty' | 'reset' | 'resolve' };

/** Respuesta HTTP de un contenedor en `port` (puerto interno). */
export function httpTo(state: DockerState, c: Container, port: number, path = '/'): HttpResult {
  if (c.status !== 'running') return { ok: false, error: 'refused' };
  const def = imageOf(state, c)?.def;
  if (!def) return { ok: false, error: 'refused' };
  const listening = listenPort(state, c);
  if (listening === null) return { ok: false, error: 'refused' };
  if (listening !== port) return { ok: false, error: 'reset' };
  if (def.kind === 'app') return { ok: true, body: def.http?.[path] ?? def.http?.['/'] ?? '{"status":"ok"}' };
  if (!def.http) return { ok: false, error: 'empty' };
  if (def.docroot && (path === '/' || path.endsWith('.html'))) {
    const body = readContainerFile(state, c, `${def.docroot}${path === '/' ? '/index.html' : path}`, false);
    return { ok: true, body: body ?? '<html>\r\n<head><title>403 Forbidden</title></head>\r\n<body>\r\n<center><h1>403 Forbidden</h1></center>\r\n</body>\r\n</html>\n' };
  }
  const body = def.http[path];
  return { ok: true, body: body ?? '<html><head><title>404 Not Found</title></head><body><center><h1>404 Not Found</h1></center></body></html>\n' };
}

/** `curl localhost:PUERTO` desde el host: busca el contenedor que publica ese puerto. */
export function httpFromHost(state: DockerState, port: number, path = '/'): HttpResult {
  for (const c of state.containers) {
    if (c.status !== 'running') continue;
    if (c.networks.includes('host')) {
      if (listenPort(state, c) === port) return httpTo(state, c, port, path);
      continue;
    }
    const p = c.ports.find((x) => x.host === port && x.proto === 'tcp');
    if (p) return httpTo(state, c, p.container, path);
  }
  return { ok: false, error: 'refused' };
}

// ---------------------------------------------------------------- estado inicial

interface SetupContainer {
  name: string;
  image: string;
  status?: Container['status'];
  exitCode?: number;
  ports?: string[];
  env?: string[];
  mounts?: string[];
  network?: string;
  restart?: string;
  memory?: string;
  oomKilled?: boolean;
  user?: string;
}

export interface DockerSetup {
  images?: string[];
  containers?: SetupContainer[];
  networks?: string[];
  volumes?: string[];
  hosts?: string[];
  logins?: Record<string, string>;
  appWritesTo?: string;
}

export function emptyState(files: Record<string, string>, seed: string): DockerState {
  return {
    images: [],
    containers: [],
    networks: [],
    volumes: [],
    files,
    history: [],
    events: [],
    logins: {},
    pushed: [],
    buildCache: {},
    builder: null,
    session: null,
    clock: 0,
    rng: createRng(seed),
    hosts: [],
    tick: 0,
    newEvents: [],
  };
}

function setupImage(state: DockerState, spec: string): void {
  if (spec === '<none>') {
    const base = catalogImage('node:20')!;
    const img = addImage(state, { ...base, ref: '<none>', sizeMB: nextInt(state.rng, 120, 480) }, [], { created: -nextInt(state.rng, 2, 20) * 86400 });
    img.dangling = true;
    return;
  }
  const [left, right] = spec.split('=') as [string, string | undefined];
  const [ref, platformTag] = left.split('@') as [string, string | undefined];
  const platform = platformTag ? `linux/${platformTag}` : 'linux/amd64';
  if (right) {
    if (!findImage(state, right)) setupImage(state, right);
    const target = findImage(state, right)!;
    tagImage(target, ref, state);
    return;
  }
  const def = catalogImage(normRef(ref)) ?? defaultAppDef(normRef(ref));
  addImage(state, def, [ref], { platform, created: -nextInt(state.rng, 2, 20) * 86400 });
}

function parsePort(spec: string): Port | undefined {
  const m = /^(?:(\d+\.\d+\.\d+\.\d+):)?(?:(\d+):)?(\d+)(?:\/(tcp|udp))?$/.exec(spec);
  if (!m) return undefined;
  return { hostIp: m[1] ?? '0.0.0.0', host: Number(m[2] ?? m[3]), container: Number(m[3]), proto: (m[4] as 'tcp' | 'udp') ?? 'tcp' };
}
export { parsePort };

export function createInitialState(setup: unknown, files: Record<string, string>, seed: string): DockerState {
  const s = (setup ?? {}) as DockerSetup;
  const state = emptyState(files, seed);
  state.clock = 0;
  addNetwork(state, 'bridge', { builtin: true });
  addNetwork(state, 'host', { builtin: true, driver: 'host' });
  addNetwork(state, 'none', { builtin: true, driver: 'null' });
  for (const n of s.networks ?? []) addNetwork(state, n);
  for (const v of s.volumes ?? []) ensureVolume(state, v);
  for (const i of s.images ?? []) setupImage(state, i);
  state.hosts = [...(s.hosts ?? [])];
  state.logins = { ...(s.logins ?? {}) };
  if (s.appWritesTo) state.appWritesTo = s.appWritesTo;

  for (const sc of s.containers ?? []) {
    const image = findImage(state, sc.image) ?? (setupImage(state, sc.image), findImage(state, sc.image)!);
    const mounts = (sc.mounts ?? []).map((m) => parseVolumeSpec(m)).filter((m): m is Mount => Boolean(m));
    const c = createContainer(state, {
      name: sc.name,
      image,
      imageRef: sc.image,
      env: sc.env ?? [],
      ports: (sc.ports ?? []).map(parsePort).filter((p): p is Port => Boolean(p)),
      mounts,
      network: sc.network ?? 'bridge',
      restart: sc.restart ?? 'no',
      ...(sc.memory ? { memory: sc.memory } : {}),
      ...(sc.user ? { user: sc.user } : {}),
    });
    const minutes = nextInt(state.rng, 20, 90);
    c.created = -minutes * 60;
    c.started = c.created + 2;
    const status = sc.status ?? 'running';
    const def = image.def;
    if (status === 'running') {
      c.status = 'running';
      c.logs.push(...(def.kind === 'oneshot' ? def.output : def.logs));
      c.readyAt = 0;
      continue;
    }
    c.status = status;
    c.exitCode = sc.exitCode ?? 0;
    c.oomKilled = sc.oomKilled ?? false;
    c.finished = -nextInt(state.rng, 2, 15) * 60;
    if (c.oomKilled) c.logs.push(...def.oomLogs);
    else {
      const problem = diagnose(state, c);
      if (problem) c.logs.push(...(status === 'restarting' ? [...problem.logs, ...problem.logs, ...problem.logs] : problem.logs));
      else if (def.kind === 'oneshot') c.logs.push(...def.output);
    }
  }
  state.events = [];
  state.newEvents = [];
  return state;
}

export { findContainer };
