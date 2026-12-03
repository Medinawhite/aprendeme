/** CLI `docker` del simulador (docker-spec §4.5, §4.6, §4.10). */
import { formatTable, hashHex, nextInt, type TermLine } from '@core/sim';
import { simEnv } from '../data';
import {
  addNetwork,
  argvOf,
  connect,
  createContainer,
  effectiveUser,
  ensureVolume,
  findNetwork,
  imageOf,
  isShell,
  labPath,
  parsePort,
  parseVolumeSpec,
  pullOutput,
  removeContainer,
  startContainer,
  stopContainer,
  tagImage,
  untag,
  VOLUME_NAME,
} from '../runtime';
import type { Container, DockerState, Image, Mount, Port } from '../state';
import { emit, err, fail, findContainer, findImage, formatSize, formatMiB, normRef, ok, out, parseMemory, parseRef, registryOf, short, sim, warn, type Out } from '../util';
import { runBuild, type BuildOptions } from './build';
import { composeCommand } from './compose';
import { execArgv } from './container';
import { all, f, has, parseFlags, v, val, type ParsedFlags } from './flags';
import { containerJson, historyTable, imageJson, imagesTable, json, networkJson, psFormat, psTable, renderTemplate, volumeJson } from './format';

export interface HostIO {
  stdin?: string[];
}

const RUN_FLAGS = [
  f('detach', 'd'),
  f('interactive', 'i'),
  f('tty', 't'),
  f('rm'),
  v('name'),
  v('publish', 'p'),
  f('publish-all', 'P'),
  v('env', 'e'),
  v('env-file'),
  v('volume', 'v'),
  v('mount'),
  v('tmpfs'),
  v('network'),
  v('net'),
  v('network-alias'),
  v('restart'),
  v('user', 'u'),
  v('memory', 'm'),
  v('cpus'),
  f('read-only'),
  v('entrypoint'),
  v('workdir', 'w'),
  v('health-cmd'),
  v('health-interval'),
  v('health-timeout'),
  v('health-retries'),
  v('health-start-period'),
  f('init'),
  v('platform'),
  v('hostname', 'h'),
  v('pull'),
  v('label', 'l'),
  v('cpu-shares'),
  f('privileged'),
  v('cap-add'),
  v('cap-drop'),
  v('add-host'),
  v('log-driver'),
];

const usage = (cmd: string, min: number, what = 'argument') => fail(err(`"docker ${cmd}" requires ${min === 1 ? 'at least 1' : `at least ${min}`} ${what}${min === 1 ? '' : 's'}.\nSee 'docker ${cmd} --help'.`));
const noSuchContainer = (n: string) => err(`Error response from daemon: No such container: ${n}`);

// ---------------------------------------------------------------- run / create

function buildMounts(state: DockerState, p: ParsedFlags): { mounts: Mount[]; error?: string } {
  const mounts: Mount[] = [];
  for (const spec of all(p, 'volume')) {
    const m = parseVolumeSpec(spec);
    if (!m) return { mounts, error: `docker: Error response from daemon: invalid volume specification: '${spec}'.` };
    if (m.type === 'bind' && !m.source.startsWith('/')) {
      const exists = m.source === '.' || Object.keys(state.files).some((k) => k === m.source || k.startsWith(`${m.source}/`));
      if (!exists) state.files[`${m.source}/.keep`] = '';
    }
    mounts.push(m);
  }
  for (const spec of all(p, 'mount')) {
    const kv = Object.fromEntries(spec.split(',').map((x) => (x.includes('=') ? (x.split('=') as [string, string]) : [x, 'true'])));
    const type = (kv.type ?? 'volume') as Mount['type'];
    const target = kv.target ?? kv.destination ?? kv.dst;
    if (!target) return { mounts, error: `invalid argument "${spec}" for "--mount" flag: target is required` };
    const source = kv.source ?? kv.src ?? '';
    mounts.push({ type, source: type === 'bind' ? labPath(source) : source, target, ro: kv.readonly === 'true' || kv.ro === 'true' || 'readonly' in kv });
  }
  for (const t of all(p, 'tmpfs')) mounts.push({ type: 'tmpfs', source: '', target: t.split(':')[0]!, ro: false });
  return { mounts };
}

function nextFreePort(state: DockerState, start = 32768): number {
  let port = start;
  const used = new Set(state.containers.flatMap((c) => c.ports.map((x) => x.host)));
  while (used.has(port)) port++;
  return port;
}

function portConflict(state: DockerState, c: Container): Port | undefined {
  for (const p of c.ports) {
    const other = state.containers.find((o) => o !== c && (o.status === 'running' || o.status === 'restarting' || o.status === 'paused') && o.ports.some((x) => x.host === p.host && x.proto === p.proto));
    if (other) return p;
  }
  return undefined;
}

const bindError = (c: Container, p: Port) =>
  err(`docker: Error response from daemon: driver failed programming external connectivity on endpoint ${c.name} (${hashHex(c.id, 64)}): Bind for ${p.hostIp}:${p.host} failed: port is already allocated.`);

function runLike(state: DockerState, args: string[], mode: 'run' | 'create'): Out {
  const p = parseFlags(args, RUN_FLAGS, mode, { stopAfter: 1 });
  if (p.error) return fail(err(p.error), 125);
  const [imageRef, ...cmd] = p.positionals;
  if (!imageRef) return fail(err(`"docker ${mode}" requires at least 1 argument.\nSee 'docker ${mode} --help'.\n\nUsage:  docker ${mode} [OPTIONS] IMAGE [COMMAND] [ARG...]`), 125);
  const lines: TermLine[] = [];

  const name = val(p, 'name');
  if (name) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(name)) return fail(err(`docker: Error response from daemon: Invalid container name (${name}), only [a-zA-Z0-9][a-zA-Z0-9_.-] are allowed.`), 125);
    const existing = findContainer(state, name);
    if (existing && existing.name === name)
      return fail(err(`docker: Error response from daemon: Conflict. The container name "/${name}" is already in use by container "${existing.id}". You have to remove (or rename) that container to be able to reuse that name.\nSee 'docker ${mode} --help'.`), 125);
  }
  const network = val(p, 'network') ?? val(p, 'net') ?? 'bridge';
  if (!findNetwork(state, network)) return fail(err(`docker: Error response from daemon: network ${network} not found.\nSee 'docker ${mode} --help'.`), 125);

  let image = findImage(state, imageRef);
  if (!image) {
    lines.push({ text: `Unable to find image '${normRef(imageRef)}' locally`, kind: 'dim' });
    const pulled = pullOutput(state, imageRef);
    if (pulled.code !== 0 || !pulled.image) {
      const msg = pulled.lines.map((l) => l.text).join('\n');
      return fail([...lines, ...err(`docker: ${msg}.\nSee 'docker ${mode} --help'.`)], 125);
    }
    lines.push(...pulled.lines.slice(0, -1));
    image = pulled.image;
  }

  const { mounts, error } = buildMounts(state, p);
  if (error) return fail([...lines, ...err(error)], 125);

  const ports: Port[] = [];
  for (const spec of all(p, 'publish')) {
    const port = parsePort(spec);
    if (!port) return fail([...lines, ...err(`docker: invalid port format: "${spec}"`)], 125);
    if (!/:/.test(spec)) port.host = nextFreePort(state);
    ports.push(port);
  }
  if (has(p, 'publish-all')) for (const e of image.def.expose) ports.push({ host: nextFreePort(state, Math.max(32768, ...ports.map((x) => x.host + 1))), hostIp: '0.0.0.0', container: e, proto: 'tcp' });
  if (network === 'host' && ports.length) {
    lines.push(warn('WARNING: Published ports are discarded when using host network mode'));
    ports.length = 0;
  }

  const env: string[] = [];
  const envFile = val(p, 'env-file');
  if (envFile) {
    const content = state.files[envFile.replace(/^\.\//, '')];
    if (content === undefined) return fail([...lines, ...err(`docker: open ${envFile}: no such file or directory.`)], 125);
    for (const l of content.split('\n')) if (l.trim() && !l.trim().startsWith('#') && l.includes('=')) env.push(l.trim());
  }
  for (const e of all(p, 'env')) env.push(e.includes('=') ? e : `${e}=${simEnv[e] ?? ''}`);

  const memory = val(p, 'memory');
  if (memory && parseMemory(memory) === undefined) return fail([...lines, ...err(`invalid argument "${memory}" for "-m, --memory" flag: invalid size: '${memory}'\nSee 'docker ${mode} --help'.`)], 125);
  const restart = val(p, 'restart') ?? 'no';
  if (!/^(no|always|unless-stopped|on-failure(:\d+)?)$/.test(restart)) return fail([...lines, ...err(`docker: invalid restart policy format: ${restart}`)], 125);
  if (has(p, 'rm') && restart !== 'no') return fail([...lines, ...err('docker: Conflicting options: --restart and --rm.')], 125);

  const entrypoint = val(p, 'entrypoint');
  const c = createContainer(state, {
    ...(name ? { name } : {}),
    image,
    imageRef,
    ...(cmd.length ? { cmd } : {}),
    ...(entrypoint !== undefined ? { entrypoint: entrypoint ? [entrypoint] : [], ...(cmd.length ? {} : { cmd: [] }) } : {}),
    env,
    ports,
    mounts,
    network,
    aliases: all(p, 'network-alias'),
    restart,
    ...(val(p, 'user') ? { user: val(p, 'user')! } : {}),
    ...(memory ? { memory } : {}),
    ...(val(p, 'cpus') ? { cpus: val(p, 'cpus')! } : {}),
    readOnly: has(p, 'read-only'),
    autoRemove: has(p, 'rm'),
    ...(val(p, 'workdir') ? { workdir: val(p, 'workdir')! } : {}),
    ...(val(p, 'health-cmd') ? { healthCmd: val(p, 'health-cmd')! } : {}),
  });
  if (val(p, 'platform')) image.platform = image.platform || val(p, 'platform')!;

  if (mode === 'create') return ok([...lines, { text: c.id }]);

  const conflict = portConflict(state, c);
  if (conflict) {
    if (has(p, 'detach')) lines.push({ text: c.id });
    return fail([...lines, ...bindError(c, conflict)], 125);
  }

  const interactive = has(p, 'interactive') && has(p, 'tty');
  const argv = argvOf(c);
  if (interactive && !has(p, 'detach') && isShell(argv[0]) && argv.length === 1 && image.def.shell !== null && image.def.kind !== 'server') {
    c.status = 'running';
    c.started = state.clock;
    state.session = { containerId: c.id, mode: 'run', user: effectiveUser(state, c), cwd: c.workdir };
    return ok(lines);
  }
  if (has(p, 'detach')) {
    const r = startContainer(state, c, { foreground: false });
    if (r.code !== undefined && r.code !== 0) return fail([...lines, ...r.lines], r.code);
    return ok([...lines, { text: c.id }]);
  }
  const r = startContainer(state, c, { foreground: true });
  return { lines: [...lines, ...r.lines], code: r.code ?? 0 };
}

// ---------------------------------------------------------------- ciclo de vida

function forEachContainer(state: DockerState, names: string[], cmd: string, fn: (c: Container) => TermLine[] | undefined): Out {
  if (!names.length) return usage(cmd, 1);
  const lines: TermLine[] = [];
  let code = 0;
  for (const n of names) {
    const c = findContainer(state, n);
    if (!c) {
      lines.push(...noSuchContainer(n));
      code = 1;
      continue;
    }
    const res = fn(c);
    if (res === undefined) lines.push({ text: n });
    else {
      lines.push(...res);
      if (res.some((l) => l.kind === 'err')) code = 1;
    }
  }
  return { lines, code };
}

function start(state: DockerState, args: string[]): Out {
  const p = parseFlags(args, [f('attach', 'a'), f('interactive', 'i')], 'start');
  if (p.error) return fail(err(p.error), 125);
  return forEachContainer(state, p.positionals, 'start', (c) => {
    if (c.status === 'running') return undefined;
    if (c.status === 'paused') return err(`Error response from daemon: cannot start a paused container, try unpause instead`);
    const conflict = portConflict(state, c);
    if (conflict) return bindError(c, conflict).map((l) => ({ ...l, text: l.text.replace('docker: ', '') }));
    const r = startContainer(state, c, { foreground: has(p, 'attach') });
    if (has(p, 'attach')) return r.lines;
    return undefined;
  });
}

function stop(state: DockerState, args: string[], kill = false): Out {
  const p = parseFlags(args, kill ? [v('signal', 's')] : [v('time', 't'), v('signal', 's')], kill ? 'kill' : 'stop');
  if (p.error) return fail(err(p.error), 125);
  return forEachContainer(state, p.positionals, kill ? 'kill' : 'stop', (c) => {
    if (c.status !== 'running' && c.status !== 'restarting' && c.status !== 'paused') {
      return kill ? err(`Error response from daemon: cannot kill container: ${c.name}: container ${c.id} is not running`) : undefined;
    }
    const signal = kill || val(p, 'time') === '0' ? 'KILL' : 'TERM';
    const wasRestarting = c.status === 'restarting';
    stopContainer(state, c, signal);
    if (wasRestarting) c.exitCode = c.exitCode || 1;
    if (signal === 'TERM' && c.exitCode !== 0) state.clock += 10;
    return undefined;
  });
}

function restart(state: DockerState, args: string[]): Out {
  const p = parseFlags(args, [v('time', 't')], 'restart');
  if (p.error) return fail(err(p.error), 125);
  return forEachContainer(state, p.positionals, 'restart', (c) => {
    c.status = 'exited';
    const conflict = portConflict(state, c);
    if (conflict) return bindError(c, conflict);
    startContainer(state, c, { foreground: false });
    return undefined;
  });
}

function rm(state: DockerState, args: string[]): Out {
  const p = parseFlags(args, [f('force', 'f'), f('volumes', 'v'), f('link', 'l')], 'rm');
  if (p.error) return fail(err(p.error), 125);
  return forEachContainer(state, p.positionals, 'rm', (c) => {
    const live = c.status === 'running' || c.status === 'restarting' || c.status === 'paused';
    if (live && !has(p, 'force')) return err(`Error response from daemon: cannot remove container "/${c.name}": container is ${c.status === 'restarting' ? 'restarting: stop the container before removing or force remove' : 'running: stop the container before removing or force remove'}`);
    removeContainer(state, c);
    if (has(p, 'volumes')) {
      for (const m of c.mounts) if (m.type === 'volume' && /^[0-9a-f]{64}$/.test(m.source)) state.volumes = state.volumes.filter((x) => x.name !== m.source);
    }
    return undefined;
  });
}

function ps(state: DockerState, args: string[]): Out {
  const p = parseFlags(args, [f('all', 'a'), f('quiet', 'q'), v('format'), v('filter', 'f'), f('no-trunc'), f('size', 's'), f('latest', 'l'), v('last', 'n')], 'ps');
  if (p.error) return fail(err(p.error), 125);
  let list = [...state.containers].sort((a, b) => b.created - a.created);
  if (!has(p, 'all')) list = list.filter((c) => c.status === 'running' || c.status === 'restarting' || c.status === 'paused');
  for (const flt of all(p, 'filter')) {
    const [k, value = ''] = flt.split('=') as [string, string];
    list = list.filter((c) => (k === 'status' ? c.status === value : k === 'name' ? c.name.includes(value) : k === 'ancestor' ? normRef(c.image) === normRef(value) : k === 'network' ? c.networks.includes(value) : true));
  }
  if (has(p, 'quiet')) return ok(list.map((c) => ({ text: short(c.id) })));
  const format = val(p, 'format');
  if (format) return ok(out(...psFormat(state, list, format)));
  return ok(out(...psTable(state, list)));
}

function logs(state: DockerState, args: string[]): Out {
  const p = parseFlags(args, [f('follow', 'f'), v('tail', 'n'), f('timestamps', 't'), v('since')], 'logs');
  if (p.error) return fail(err(p.error), 125);
  const name = p.positionals[0];
  if (!name) return usage('logs', 1);
  const c = findContainer(state, name);
  if (!c) return fail(noSuchContainer(name));
  let lines = c.logs;
  const tail = val(p, 'tail');
  if (tail && tail !== 'all') lines = lines.slice(-Math.max(0, Number(tail) || 0));
  const result: TermLine[] = lines.map((text) => ({ text: has(p, 'timestamps') ? `2026-12-03T09:14:0${lines.indexOf(text) % 10}.000000000Z ${text}` : text }));
  if (has(p, 'follow') && (c.status === 'running' || c.status === 'restarting')) result.push(sim('siguiendo el log… Ctrl+C para salir'), { text: '^C' });
  return ok(result);
}

function exec(state: DockerState, args: string[]): Out {
  const p = parseFlags(args, [f('interactive', 'i'), f('tty', 't'), f('detach', 'd'), v('user', 'u'), v('workdir', 'w'), v('env', 'e'), f('privileged')], 'exec', { stopAfter: 1 });
  if (p.error) return fail(err(p.error), 125);
  const [name, ...cmd] = p.positionals;
  if (!name || !cmd.length) return fail(err(`docker: 'docker exec' requires at least 2 arguments.\nSee 'docker exec --help'.\n\nUsage:  docker exec [OPTIONS] CONTAINER COMMAND [ARG...]`), 1);
  const c = findContainer(state, name);
  if (!c) return fail(noSuchContainer(name));
  if (c.status === 'restarting') return fail(err(`Error response from daemon: Container ${c.id} is restarting, wait until the container is running`));
  if (c.status === 'paused') return fail(err(`Error response from daemon: Container ${c.id} is paused, unpause the container before exec`));
  if (c.status !== 'running') return fail(err(`Error response from daemon: container ${c.id} is not running`));
  const def = imageOf(state, c)?.def;
  const user = val(p, 'user') ?? effectiveUser(state, c);
  if (isShell(cmd[0]) && def?.shell === null) return fail(err(`OCI runtime exec failed: exec failed: unable to start container process: exec: "${cmd[0]}": executable file not found in $PATH: unknown`), 126);
  if (isShell(cmd[0]) && cmd.length === 1) {
    if (!has(p, 'interactive')) return ok();
    state.session = { containerId: c.id, mode: 'exec', user, cwd: val(p, 'workdir') ?? c.workdir };
    return ok();
  }
  const extraEnv = all(p, 'env');
  const target = extraEnv.length ? { ...c, env: [...c.env, ...extraEnv] } : c;
  return execArgv(state, target as Container, cmd, user, val(p, 'workdir') ?? c.workdir);
}

function inspect(state: DockerState, args: string[], kind?: 'container' | 'image' | 'network' | 'volume'): Out {
  const p = parseFlags(args, [v('format', 'f'), v('type'), f('size', 's')], kind ? `${kind} inspect` : 'inspect');
  if (p.error) return fail(err(p.error), 125);
  if (!p.positionals.length) return usage(kind ? `${kind} inspect` : 'inspect', 1);
  const objs: unknown[] = [];
  const lines: TermLine[] = [];
  let code = 0;
  for (const name of p.positionals) {
    let obj: unknown;
    if (!kind || kind === 'container') {
      const c = findContainer(state, name);
      if (c) obj = containerJson(state, c);
    }
    if (!obj && (!kind || kind === 'image')) {
      const img = findImage(state, name);
      if (img) obj = imageJson(img);
    }
    if (!obj && (!kind || kind === 'network')) {
      const n = findNetwork(state, name);
      if (n) obj = networkJson(state, n);
    }
    if (!obj && (!kind || kind === 'volume')) {
      const vol = state.volumes.find((x) => x.name === name);
      if (vol) obj = volumeJson(vol);
    }
    if (!obj) {
      lines.push(...err(kind === 'image' ? `Error response from daemon: No such image: ${normRef(name)}` : kind === 'network' ? `Error response from daemon: network ${name} not found` : kind === 'volume' ? `Error response from daemon: get ${name}: no such volume` : `Error: No such object: ${name}`));
      code = 1;
      continue;
    }
    objs.push(obj);
  }
  const format = val(p, 'format');
  if (format) return { lines: [...objs.map((o) => ({ text: renderTemplate(o, format) })), ...lines], code };
  return { lines: [...(objs.length ? out(...json(objs)) : [{ text: '[]' }]), ...lines], code };
}

function stats(state: DockerState, args: string[]): Out {
  const p = parseFlags(args, [f('no-stream'), f('all', 'a'), v('format'), f('no-trunc')], 'stats');
  if (p.error) return fail(err(p.error), 125);
  let list = state.containers.filter((c) => c.status === 'running');
  if (p.positionals.length) list = list.filter((c) => p.positionals.includes(c.name) || p.positionals.some((x) => c.id.startsWith(x)));
  const rows = list.map((c) => {
    const limit = c.memory ? (parseMemory(c.memory) ?? 0) : 7.6 * 1024 ** 3;
    const used = Math.min(limit * 0.9, (nextInt(state.rng, 30, 120) / 10) * 1024 ** 2 * (imageOf(state, c)?.def.kind === 'app' ? 4 : 1));
    return [short(c.id), c.name, `${(nextInt(state.rng, 0, 90) / 100).toFixed(2)}%`, `${formatMiB(used)} / ${formatMiB(limit)}`, `${((used / limit) * 100).toFixed(2)}%`, `${nextInt(state.rng, 1, 9)}.${nextInt(state.rng, 0, 9)}kB / 0B`, `0B / 0B`, String(nextInt(state.rng, 1, 13))];
  });
  const lines = out(...formatTable(['CONTAINER ID', 'NAME', 'CPU %', 'MEM USAGE / LIMIT', 'MEM %', 'NET I/O', 'BLOCK I/O', 'PIDS'], rows));
  if (!has(p, 'no-stream')) lines.push(sim('docker stats se actualiza en directo; aquí ves una sola lectura (equivale a --no-stream).'));
  return ok(lines);
}

function update(state: DockerState, args: string[]): Out {
  const p = parseFlags(args, [v('restart'), v('memory', 'm'), v('cpus'), v('memory-swap')], 'update');
  if (p.error) return fail(err(p.error), 125);
  return forEachContainer(state, p.positionals, 'update', (c) => {
    const r = val(p, 'restart');
    if (r) {
      if (!/^(no|always|unless-stopped|on-failure(:\d+)?)$/.test(r)) return err(`invalid restart policy format: ${r}`);
      c.restart = r;
    }
    const m = val(p, 'memory');
    if (m) c.memory = m;
    const cpus = val(p, 'cpus');
    if (cpus) c.cpus = cpus;
    return undefined;
  });
}

function port(state: DockerState, args: string[]): Out {
  const name = args[0];
  if (!name) return usage('port', 1);
  const c = findContainer(state, name);
  if (!c) return fail(noSuchContainer(name));
  if (c.status !== 'running') return ok();
  return ok(c.ports.flatMap((p) => [{ text: `${p.container}/${p.proto} -> ${p.hostIp}:${p.host}` }, { text: `${p.container}/${p.proto} -> [::]:${p.host}` }]));
}

function pauseCmd(state: DockerState, args: string[], pause: boolean): Out {
  return forEachContainer(state, args, pause ? 'pause' : 'unpause', (c) => {
    if (pause && c.status !== 'running') return err(`Error response from daemon: container ${c.id} is not running`);
    if (!pause && c.status !== 'paused') return err(`Error response from daemon: Container ${c.id} is not paused`);
    c.status = pause ? 'paused' : 'running';
    return undefined;
  });
}

function confirmOrRun(state: DockerState, force: boolean, kind: NonNullable<DockerState['pendingConfirm']>['kind'], allFlag: boolean, volumes: boolean, warning: string): Out | undefined {
  if (force) return undefined;
  state.pendingConfirm = { kind, all: allFlag, volumes };
  return ok([...out(warning), { text: 'Are you sure you want to continue? [y/N] ', kind: 'warn' }]);
}

export function containerPrune(state: DockerState): Out {
  const dead = state.containers.filter((c) => c.status === 'exited' || c.status === 'created');
  state.containers = state.containers.filter((c) => !dead.includes(c));
  const lines = dead.length ? ['Deleted Containers:', ...dead.map((c) => c.id), ''] : [];
  return ok(out(...lines, `Total reclaimed space: ${dead.length ? formatSize(dead.length * 0.0023) : '0B'}`));
}

export function imagePrune(state: DockerState, allImages: boolean): Out {
  const used = new Set(state.containers.map((c) => c.imageId));
  const victims = state.images.filter((i) => !used.has(i.id) && (allImages || i.dangling || i.repoTags.length === 0));
  state.images = state.images.filter((i) => !victims.includes(i));
  const lines: string[] = [];
  if (victims.length) {
    lines.push('Deleted Images:');
    for (const i of victims) {
      for (const t of i.repoTags) lines.push(`untagged: ${t}`);
      lines.push(`deleted: sha256:${i.id}`);
    }
    lines.push('');
  }
  const size = victims.reduce((a, i) => a + i.def.sizeMB, 0);
  return ok(out(...lines, `Total reclaimed space: ${size ? formatSize(size) : '0B'}`));
}

function systemPrune(state: DockerState, allImages: boolean, volumes: boolean): Out {
  const a = containerPrune(state);
  const nets = state.networks.filter((n) => !n.builtin && !state.containers.some((c) => c.networks.includes(n.name)));
  state.networks = state.networks.filter((n) => !nets.includes(n));
  const b = imagePrune(state, allImages);
  const lines = [...a.lines.slice(0, -1)];
  if (nets.length) lines.push(...out('Deleted Networks:', ...nets.map((n) => n.name), ''));
  if (volumes) {
    const usedVols = new Set(state.containers.flatMap((c) => c.mounts.filter((m) => m.type === 'volume').map((m) => m.source)));
    const vols = state.volumes.filter((x) => !usedVols.has(x.name));
    state.volumes = state.volumes.filter((x) => !vols.includes(x));
    if (vols.length) lines.push(...out('Deleted Volumes:', ...vols.map((x) => x.name), ''));
  }
  const cache = Object.keys(state.buildCache).length;
  state.buildCache = {};
  if (cache) lines.push(...out('Deleted build cache objects:', ...Array.from({ length: Math.min(cache, 4) }, (_, i) => hashHex(`cache${i}`, 25)), ''));
  lines.push(...b.lines);
  return ok(lines);
}

export function confirmPending(state: DockerState, line: string): Out {
  const pending = state.pendingConfirm!;
  delete state.pendingConfirm;
  if (!/^y(es)?$/i.test(line.trim())) return ok();
  if (pending.kind === 'image-prune') return imagePrune(state, pending.all);
  if (pending.kind === 'container-prune') return containerPrune(state);
  return systemPrune(state, pending.all, pending.volumes);
}

function systemDf(state: DockerState): Out {
  const used = new Set(state.containers.map((c) => c.imageId));
  const imgSize = state.images.reduce((a, i) => a + i.def.sizeMB, 0);
  const reclaimImg = state.images.filter((i) => !used.has(i.id)).reduce((a, i) => a + i.def.sizeMB, 0);
  const running = state.containers.filter((c) => c.status === 'running').length;
  const cSize = state.containers.length * 0.0021;
  const stopped = state.containers.length - running;
  const pct = (a: number, b: number) => (b ? `(${Math.round((a / b) * 100)}%)` : '');
  const usedVols = new Set(state.containers.flatMap((c) => c.mounts.filter((m) => m.type === 'volume').map((m) => m.source)));
  const cache = Object.keys(state.buildCache).length;
  return ok(
    out(
      ...formatTable(
        ['TYPE', 'TOTAL', 'ACTIVE', 'SIZE', 'RECLAIMABLE'],
        [
          ['Images', String(state.images.length), String(used.size), formatSize(imgSize), `${formatSize(reclaimImg)} ${pct(reclaimImg, imgSize)}`.trim()],
          ['Containers', String(state.containers.length), String(running), formatSize(cSize), `${formatSize(stopped * 0.0021)} ${pct(stopped, state.containers.length)}`.trim()],
          ['Local Volumes', String(state.volumes.length), String(usedVols.size), state.volumes.length ? formatSize(state.volumes.length * 47) : '0B', '0B'],
          ['Build Cache', String(cache), '0', cache ? formatSize(cache * 12) : '0B', cache ? formatSize(cache * 12) : '0B'],
        ],
      ),
    ),
  );
}

// ---------------------------------------------------------------- imágenes

function images(state: DockerState, args: string[]): Out {
  const p = parseFlags(args, [f('all', 'a'), f('quiet', 'q'), f('digests'), v('filter', 'f'), v('format'), f('no-trunc')], 'images');
  if (p.error) return fail(err(p.error), 125);
  if (has(p, 'quiet')) return ok([...new Set(state.images.map((i) => short(i.id)))].map((text) => ({ text })));
  let saved: Image[] | undefined;
  const filter = val(p, 'filter');
  const repo = p.positionals[0];
  if (filter === 'dangling=true' || repo) {
    saved = state.images;
    state.images = state.images.filter((i) => (filter === 'dangling=true' ? i.repoTags.length === 0 : i.repoTags.some((t) => t.startsWith(`${normRef(repo!).split(':')[0]}:`))));
  }
  const lines = out(...imagesTable(state, { digests: has(p, 'digests') }));
  if (saved) state.images = saved;
  return ok(lines);
}

function rmi(state: DockerState, args: string[]): Out {
  const p = parseFlags(args, [f('force', 'f'), f('no-prune')], 'rmi');
  if (p.error) return fail(err(p.error), 125);
  if (!p.positionals.length) return usage('rmi', 1);
  const lines: TermLine[] = [];
  let code = 0;
  for (const ref of p.positionals) {
    const img = findImage(state, ref);
    if (!img) {
      lines.push(...err(`Error response from daemon: No such image: ${normRef(ref)}`));
      code = 1;
      continue;
    }
    const byTag = img.repoTags.includes(normRef(ref));
    if (byTag && img.repoTags.length > 1) {
      untag(state, normRef(ref));
      lines.push({ text: `Untagged: ${normRef(ref)}` });
      continue;
    }
    const user = state.containers.find((c) => c.imageId === img.id);
    if (user && !has(p, 'force')) {
      const running = user.status === 'running';
      lines.push(
        ...err(
          running
            ? `Error response from daemon: conflict: unable to delete ${short(img.id)} (cannot be forced) - image is being used by running container ${short(user.id)}`
            : `Error response from daemon: conflict: unable to remove repository reference "${ref}" (must force) - container ${short(user.id)} is using its referenced image ${short(img.id)}`,
        ),
      );
      code = 1;
      continue;
    }
    if (user?.status === 'running') {
      lines.push(...err(`Error response from daemon: conflict: unable to delete ${short(img.id)} (cannot be forced) - image is being used by running container ${short(user.id)}`));
      code = 1;
      continue;
    }
    for (const t of img.repoTags) lines.push({ text: `Untagged: ${t}` });
    if (user) {
      img.repoTags = [];
      img.dangling = true;
      continue;
    }
    state.images = state.images.filter((i) => i !== img);
    lines.push({ text: `Deleted: sha256:${img.id}` });
  }
  return { lines, code };
}

function tag(state: DockerState, args: string[]): Out {
  const [src, dst] = args;
  if (!src || !dst) return fail(err(`"docker tag" requires exactly 2 arguments.\nSee 'docker tag --help'.\n\nUsage:  docker tag SOURCE_IMAGE[:TAG] TARGET_IMAGE[:TAG]`));
  const img = findImage(state, src);
  if (!img) return fail(err(`Error response from daemon: No such image: ${normRef(src)}`));
  if (!/^[a-z0-9][a-z0-9._/-]*(:[\w][\w.-]{0,127})?$/.test(dst.replace(/^[a-z0-9.-]+(:\d+)?\//, 'r/'))) return fail(err(`Error parsing reference: "${dst}" is not a valid repository/tag: invalid reference format`));
  tagImage(img, dst, state);
  return ok();
}

function history(state: DockerState, args: string[]): Out {
  const p = parseFlags(args, [f('no-trunc'), f('quiet', 'q'), f('human', 'H'), v('format')], 'history');
  if (p.error) return fail(err(p.error), 125);
  const ref = p.positionals[0];
  if (!ref) return usage('history', 1);
  const img = findImage(state, ref);
  if (!img) return fail(err(`Error response from daemon: No such image: ${normRef(ref)}`));
  return ok(out(...historyTable(state, img, has(p, 'no-trunc'))));
}

function pull(state: DockerState, args: string[]): Out {
  const p = parseFlags(args, [f('all-tags', 'a'), f('quiet', 'q'), v('platform')], 'pull');
  if (p.error) return fail(err(p.error), 125);
  const ref = p.positionals[0];
  if (!ref) return fail(err(`"docker pull" requires exactly 1 argument.\nSee 'docker pull --help'.`));
  const r = pullOutput(state, ref);
  if (r.image && val(p, 'platform')) r.image.platform = val(p, 'platform')!;
  return { lines: r.lines, code: r.code };
}

// ---------------------------------------------------------------- build / buildx / registro

function buildCmd(state: DockerState, args: string[], buildx: boolean): Out {
  const p = parseFlags(
    args,
    [v('tag', 't'), v('file', 'f'), v('build-arg'), f('no-cache'), v('secret'), v('target'), v('platform'), f('push'), f('load'), f('pull'), f('quiet', 'q'), v('progress'), v('label'), v('cache-from'), v('cache-to'), v('output', 'o'), v('builder')],
    buildx ? 'buildx build' : 'build',
  );
  if (p.error) return fail(err(p.error), 1);
  if (p.positionals.length !== 1) return fail(err(`ERROR: "docker buildx build" requires exactly 1 argument.\nSee 'docker buildx build --help'.\n\nUsage:  docker buildx build [OPTIONS] PATH | URL | -\n\nStart a build`));
  const platforms = (val(p, 'platform') ?? '').split(',').filter(Boolean);
  const multi = platforms.length > 1;
  const customBuilder = state.builder?.active ?? false;
  const push = has(p, 'push') || /type=registry|push=true/.test(val(p, 'output') ?? '');
  if (multi && !customBuilder) {
    return fail(err('ERROR: Multi-platform build is not supported for the docker driver.\nSwitch to a different driver, or turn on the containerd image store, and try again.\nLearn more at https://docs.docker.com/go/build-multi-platform/'));
  }
  if (multi && has(p, 'load')) return fail(err('ERROR: docker exporter does not currently support exporting manifest lists'));
  const tags = all(p, 'tag');
  for (const t of tags) {
    const name = t.split(':')[0]!;
    if (!/^[a-z0-9][a-z0-9._/:-]*$/.test(t) || /[A-Z]/.test(name)) return fail(err(`ERROR: invalid tag "${t}": repository name must be lowercase`));
  }
  const secrets: Record<string, string> = {};
  for (const s of all(p, 'secret')) {
    const kv = Object.fromEntries(s.split(',').map((x) => x.split('=') as [string, string]));
    const src = kv.src ?? kv.source ?? kv.id ?? '';
    if (kv.id === undefined) return fail(err(`ERROR: failed to parse secret: id must be specified`));
    if (state.files[src.replace(/^\.\//, '')] === undefined && !kv.env) return fail(err(`ERROR: failed to stat ${src}: stat ${src}: no such file or directory`));
    secrets[kv.id] = src;
  }
  const buildArgs: Record<string, string> = {};
  for (const a of all(p, 'build-arg')) {
    const i = a.indexOf('=');
    if (i > 0) buildArgs[a.slice(0, i)] = a.slice(i + 1);
  }
  const opts: BuildOptions = {
    context: p.positionals[0]!,
    ...(val(p, 'file') ? { file: val(p, 'file')! } : {}),
    tags,
    buildArgs,
    noCache: has(p, 'no-cache'),
    secrets,
    ...(val(p, 'target') ? { target: val(p, 'target')! } : {}),
    ...(platforms.length === 1 ? { platform: platforms[0]! } : {}),
    load: !multi && (!customBuilder || has(p, 'load') || !buildx || !push),
    ...(buildx && customBuilder && state.builder ? { builder: state.builder.name } : {}),
  };
  if (push) {
    for (const t of tags) {
      const reg = registryOf(t);
      if (!state.logins[reg]) {
        const r = runBuild(state, { ...opts, load: false });
        if (r.code !== 0) return { lines: r.lines, code: r.code };
        const { repo } = parseRef(t);
        return fail([...r.lines.slice(0, -1), ...err(`ERROR: failed to solve: failed to push ${normRef(t)}: unexpected status from HEAD request to https://${reg === 'docker.io' ? 'registry-1.docker.io' : reg}/v2/${repo}/blobs/sha256:${hashHex(t, 64)}: 401 Unauthorized`)]);
      }
    }
  }
  const r = runBuild(state, opts);
  if (r.code !== 0 || !r.def) return { lines: r.lines, code: r.code };
  const lines = [...r.lines];
  if (push) {
    const plats = platforms.length ? platforms : ['linux/amd64'];
    for (const t of tags) {
      const digest = hashHex(`${t}|${plats.join(',')}|${r.def.sizeMB}|${state.pushed.length}`, 64);
      state.pushed.push({ ref: normRef(t), platforms: plats, digest, def: r.def });
      lines.push({ text: `${' => => pushing layers'.padEnd(66)} 2.1s`, kind: 'dim' }, { text: `${` => => pushing manifest for ${normRef(t)}@sha256:${digest.slice(0, 12)}…`.padEnd(66)} 0.6s`, kind: 'dim' });
      emit(state, `push:${normRef(t)}`);
    }
  } else if (buildx && customBuilder && !has(p, 'load') && multi) {
    lines.push(warn('WARNING: No output specified with docker-container driver. Build result will only remain in the build cache. To push result image into registry use --push or to load image into docker use --load'));
  }
  return { lines, code: 0 };
}

function login(state: DockerState, args: string[], io: HostIO): Out {
  const p = parseFlags(args, [v('username', 'u'), v('password', 'p'), f('password-stdin')], 'login');
  if (p.error) return fail(err(p.error), 125);
  const reg = p.positionals[0] ?? 'docker.io';
  const user = val(p, 'username');
  const lines: TermLine[] = [];
  let password = val(p, 'password');
  if (has(p, 'password-stdin')) {
    password = (io.stdin ?? []).join('\n').trim();
    if (!user) return fail(err('Must provide --username with --password-stdin'));
    if (!password) return fail(err('Error: Password Required'));
  } else if (password !== undefined) {
    lines.push(warn('WARNING! Using --password via the CLI is insecure. Use --password-stdin.'));
  }
  if (!password || !user) return fail(err('Error: Cannot perform an interactive login from a non TTY device'));
  state.logins[reg === 'index.docker.io' ? 'docker.io' : reg] = user;
  emit(state, `login:${reg}`);
  lines.push({ text: '' }, { text: 'Login Succeeded', kind: 'ok' });
  return ok(lines);
}

function logout(state: DockerState, args: string[]): Out {
  const reg = args[0] ?? 'docker.io';
  if (!state.logins[reg]) return ok(out(`Not logged in to ${reg === 'docker.io' ? 'https://index.docker.io/v1/' : reg}`));
  delete state.logins[reg];
  return ok(out(`Removing login credentials for ${reg === 'docker.io' ? 'https://index.docker.io/v1/' : reg}`));
}

function push(state: DockerState, args: string[]): Out {
  const ref = args.find((a) => !a.startsWith('-'));
  if (!ref) return fail(err(`"docker push" requires exactly 1 argument.\nSee 'docker push --help'.`));
  const n = normRef(ref);
  const img = findImage(state, n);
  const { registry, repo, tag: t } = parseRef(n);
  if (!img || !img.repoTags.includes(n)) return fail(err(`Error response from daemon: An image does not exist locally with the tag: ${n.replace(/:latest$/, '')}`));
  const head: TermLine[] = [{ text: `The push refers to repository [${registry === 'docker.io' ? `docker.io/${repo.includes('/') ? repo : `library/${repo}`}` : `${registry}/${repo}`}]` }];
  const layers = img.def.layers.filter((l) => l.sizeMB > 0).slice(-5);
  const ids = layers.map((l, i) => hashHex(`${n}${l.createdBy}${i}`, 12));
  if (!state.logins[registry] || (registry === 'docker.io' && !repo.includes('/'))) {
    head.push(...ids.map((id) => ({ text: `${id}: Preparing` })));
    return fail([...head, ...err(registry === 'ghcr.io' ? 'unauthorized: unauthenticated: User cannot be authenticated with the token provided.' : 'denied: requested access to the resource is denied')]);
  }
  head.push(...ids.map((id, i) => ({ text: `${id}: ${i % 2 ? 'Mounted from library/node' : 'Pushed'}` })));
  const digest = hashHex(`${n}|${img.id}`, 64);
  state.pushed.push({ ref: n, platforms: [img.platform], digest, def: img.def });
  emit(state, `push:${n}`);
  head.push({ text: `${t}: digest: sha256:${digest} size: 1572` });
  return ok(head);
}

function buildx(state: DockerState, args: string[]): Out {
  const [sub, ...rest] = args;
  switch (sub) {
    case 'build':
      return buildCmd(state, rest, true);
    case 'create': {
      const p = parseFlags(rest, [v('name'), f('use'), v('driver'), v('platform'), f('bootstrap')], 'buildx create');
      if (p.error) return fail(err(p.error), 1);
      const name = val(p, 'name') ?? `${['vibrant', 'eager', 'serene'][nextInt(state.rng, 0, 2)]}_${['turing', 'hopper', 'curie'][nextInt(state.rng, 0, 2)]}`;
      state.builder = { name, active: has(p, 'use') || state.builder?.active === true && state.builder.name === name };
      return ok(out(name));
    }
    case 'use': {
      const name = rest[0];
      if (!name) return fail(err('ERROR: "docker buildx use" requires exactly 1 argument.'));
      if (name === 'default') {
        if (state.builder) state.builder.active = false;
        return ok();
      }
      if (state.builder?.name !== name) return fail(err(`ERROR: run \`docker buildx create --name ${name}\` to create a builder`));
      state.builder.active = true;
      return ok();
    }
    case 'ls': {
      const rows: string[][] = [];
      if (state.builder) {
        rows.push([`${state.builder.name}${state.builder.active ? '*' : ''}`, 'docker-container', '', '', '']);
        rows.push([` \\_ ${state.builder.name}0`, ' \\_ unix:///var/run/docker.sock', 'running', 'v0.17.2', 'linux/amd64 (+3), linux/arm64, linux/arm (+2)']);
      }
      rows.push([`default${state.builder?.active ? '' : '*'}`, 'docker', '', '', '']);
      rows.push([' \\_ default', ' \\_ default', 'running', 'v0.16.0', 'linux/amd64 (+3), linux/386']);
      return ok(out(...formatTable(['NAME/NODE', 'DRIVER/ENDPOINT', 'STATUS', 'BUILDKIT', 'PLATFORMS'], rows)));
    }
    case 'rm': {
      if (state.builder && state.builder.name === rest[0]) {
        state.builder = null;
        return ok();
      }
      return fail(err(`ERROR: no builder "${rest[0] ?? ''}" found`));
    }
    case 'inspect': {
      const b = state.builder?.active ? state.builder : null;
      return ok(out(`Name:          ${b?.name ?? 'default'}`, `Driver:        ${b ? 'docker-container' : 'docker'}`, '', 'Nodes:', `Name:      ${b ? `${b.name}0` : 'default'}`, 'Status:    running', `Platforms: linux/amd64${b ? ', linux/arm64, linux/arm/v7' : ''}`));
    }
    case 'imagetools': {
      if (rest[0] !== 'inspect' || !rest[1]) return fail(err('ERROR: usage: docker buildx imagetools inspect NAME'));
      const n = normRef(rest[1]);
      const pushed = [...state.pushed].reverse().find((x) => x.ref === n);
      if (!pushed) return fail(err(`ERROR: ${rest[1]}: not found`));
      const lines = out(`Name:      ${n.includes('/') && n.split('/')[0]!.includes('.') ? n : `docker.io/library/${n}`}`, `MediaType: application/vnd.oci.image.index.v1+json`, `Digest:    sha256:${pushed.digest}`, '', 'Manifests:');
      for (const p of pushed.platforms) {
        lines.push(...out(`  Name:        ${n.split(':')[0]}@sha256:${hashHex(`${pushed.digest}${p}`, 64)}`, `  MediaType:   application/vnd.oci.image.manifest.v1+json`, `  Platform:    ${p}`, ''));
      }
      return ok(lines);
    }
    case 'version':
      return ok(out('github.com/docker/buildx v0.17.1 257815a'));
    case undefined:
    case '--help':
      return ok(out('Usage:  docker buildx [OPTIONS] COMMAND', '', 'Extended build capabilities with BuildKit', '', 'Commands:', '  build       Start a build', '  create      Create a new builder instance', '  imagetools  Commands to work on images in registry', '  ls          List builder instances', '  rm          Remove one or more builder instances', '  use         Set the current builder instance'));
    default:
      return fail(err(`docker: 'buildx ${sub}' is not a docker command.\nSee 'docker buildx --help'`));
  }
}

// ---------------------------------------------------------------- redes y volúmenes

function network(state: DockerState, args: string[]): Out {
  const [sub, ...rest] = args;
  switch (sub) {
    case 'ls':
    case 'list': {
      const p = parseFlags(rest, [f('quiet', 'q'), v('filter', 'f'), v('format'), f('no-trunc')], 'network ls');
      if (p.error) return fail(err(p.error), 125);
      if (has(p, 'quiet')) return ok(state.networks.map((n) => ({ text: short(n.id) })));
      return ok(out(...formatTable(['NETWORK ID', 'NAME', 'DRIVER', 'SCOPE'], [...state.networks].sort((a, b) => a.name.localeCompare(b.name)).map((n) => [short(n.id), n.name, n.driver, 'local']))));
    }
    case 'create': {
      const p = parseFlags(rest, [v('driver', 'd'), v('subnet'), f('internal'), f('attachable'), v('label')], 'network create');
      if (p.error) return fail(err(p.error), 125);
      const name = p.positionals[0];
      if (!name) return fail(err(`"docker network create" requires exactly 1 argument.\nSee 'docker network create --help'.`));
      if (findNetwork(state, name)?.name === name) return fail(err(`Error response from daemon: network with name ${name} already exists`));
      const driver = val(p, 'driver') ?? 'bridge';
      if (driver !== 'bridge') return fail([sim(`el driver ${driver} no está disponible en este lab; usa bridge.`)]);
      return ok(out(addNetwork(state, name).id));
    }
    case 'rm':
    case 'remove': {
      if (!rest.length) return usage('network rm', 1);
      const lines: TermLine[] = [];
      let code = 0;
      for (const name of rest) {
        const n = findNetwork(state, name);
        if (!n) {
          lines.push(...err(`Error response from daemon: network ${name} not found`));
          code = 1;
        } else if (n.builtin) {
          lines.push(...err(`Error response from daemon: ${n.name} is a pre-defined network and cannot be removed`));
          code = 1;
        } else if (state.containers.some((c) => c.networks.includes(n.name) && c.status === 'running')) {
          lines.push(...err(`Error response from daemon: error while removing network: network ${n.name} id ${n.id} has active endpoints`));
          code = 1;
        } else {
          state.networks = state.networks.filter((x) => x !== n);
          for (const c of state.containers) c.networks = c.networks.filter((x) => x !== n.name);
          lines.push({ text: name });
        }
      }
      return { lines, code };
    }
    case 'inspect':
      return inspect(state, rest, 'network');
    case 'connect':
    case 'disconnect': {
      const p = parseFlags(rest, [v('alias'), v('ip')], `network ${sub}`);
      if (p.error) return fail(err(p.error), 125);
      const [netName, cName] = p.positionals;
      if (!netName || !cName) return fail(err(`"docker network ${sub}" requires exactly 2 arguments.\nSee 'docker network ${sub} --help'.`));
      const n = findNetwork(state, netName);
      if (!n) return fail(err(`Error response from daemon: network ${netName} not found`));
      const c = findContainer(state, cName);
      if (!c) return fail(err(`Error response from daemon: No such container: ${cName}`));
      if (sub === 'connect') {
        if (c.networks.includes(n.name)) return fail(err(`Error response from daemon: endpoint with name ${c.name} already exists in network ${n.name}`));
        if (c.networks.includes('none') || n.name === 'none') return fail(err(`Error response from daemon: container cannot be disconnected from host network or connected to host network`));
        connect(state, c, n.name, all(p, 'alias'));
      } else {
        if (!c.networks.includes(n.name)) return fail(err(`Error response from daemon: container ${c.id} is not connected to network ${n.name}`));
        c.networks = c.networks.filter((x) => x !== n.name);
        delete c.ips[n.name];
      }
      return ok();
    }
    case 'prune': {
      const unused = state.networks.filter((n) => !n.builtin && !state.containers.some((c) => c.networks.includes(n.name)));
      state.networks = state.networks.filter((n) => !unused.includes(n));
      return ok(unused.length ? out('Deleted Networks:', ...unused.map((n) => n.name)) : []);
    }
    default:
      return ok(out('Usage:  docker network COMMAND', '', 'Manage networks', '', 'Commands:', '  connect     Connect a container to a network', '  create      Create a network', '  disconnect  Disconnect a container from a network', '  inspect     Display detailed information on one or more networks', '  ls          List networks', '  prune       Remove all unused networks', '  rm          Remove one or more networks'));
  }
}

function volume(state: DockerState, args: string[]): Out {
  const [sub, ...rest] = args;
  const usedBy = (name: string) => state.containers.filter((c) => c.mounts.some((m) => m.type === 'volume' && m.source === name));
  switch (sub) {
    case 'ls':
    case 'list': {
      if (rest.includes('-q') || rest.includes('--quiet')) return ok(state.volumes.map((x) => ({ text: x.name })));
      return ok(out(...formatTable(['DRIVER', 'VOLUME NAME'], [...state.volumes].sort((a, b) => a.name.localeCompare(b.name)).map((x) => ['local', x.name]), 4)));
    }
    case 'create': {
      const name = rest.find((a) => !a.startsWith('-')) ?? hashHex(`vol${state.volumes.length}${state.clock}`, 64);
      if (!VOLUME_NAME.test(name)) return fail(err(`Error response from daemon: create ${name}: "${name}" includes invalid characters for a local volume name, only "[a-zA-Z0-9][a-zA-Z0-9_.-]" are allowed. If you intended to pass a host directory, use absolute path`));
      ensureVolume(state, name);
      return ok(out(name));
    }
    case 'rm':
    case 'remove': {
      const names = rest.filter((a) => !a.startsWith('-'));
      if (!names.length) return usage('volume rm', 1);
      const lines: TermLine[] = [];
      let code = 0;
      for (const name of names) {
        const vol = state.volumes.find((x) => x.name === name);
        const users = usedBy(name);
        if (!vol) {
          lines.push(...err(`Error response from daemon: get ${name}: no such volume`));
          code = 1;
        } else if (users.length) {
          lines.push(...err(`Error response from daemon: remove ${name}: volume is in use - [${users.map((c) => c.id).join(', ')}]`));
          code = 1;
        } else {
          state.volumes = state.volumes.filter((x) => x !== vol);
          lines.push({ text: name });
        }
      }
      return { lines, code };
    }
    case 'inspect':
      return inspect(state, rest, 'volume');
    case 'prune': {
      const p = parseFlags(rest, [f('force', 'f'), f('all', 'a'), v('filter')], 'volume prune');
      if (p.error) return fail(err(p.error), 125);
      const victims = state.volumes.filter((x) => !usedBy(x.name).length && (has(p, 'all') || /^[0-9a-f]{64}$/.test(x.name)));
      state.volumes = state.volumes.filter((x) => !victims.includes(x));
      return ok(out(...(victims.length ? ['Deleted Volumes:', ...victims.map((x) => x.name), ''] : []), `Total reclaimed space: ${victims.length ? formatSize(victims.length * 47) : '0B'}`));
    }
    default:
      return ok(out('Usage:  docker volume COMMAND', '', 'Manage volumes', '', 'Commands:', '  create      Create a volume', '  inspect     Display detailed information on one or more volumes', '  ls          List volumes', '  prune       Remove unused local volumes', '  rm          Remove one or more volumes'));
  }
}

// ---------------------------------------------------------------- version, info, ayuda

const VERSION = [
  'Client: Docker Engine - Community',
  ' Version:           27.3.1',
  ' API version:       1.47',
  ' Go version:        go1.22.7',
  ' Git commit:        ce12230',
  ' Built:             Fri Sep 20 11:39:44 2024',
  ' OS/Arch:           linux/amd64',
  ' Context:           default',
  '',
  'Server: Docker Engine - Community',
  ' Engine:',
  '  Version:          27.3.1',
  '  API version:      1.47 (minimum version 1.24)',
  '  Go version:       go1.22.7',
  '  Git commit:       41ca978',
  '  Built:            Fri Sep 20 11:41:11 2024',
  '  OS/Arch:          linux/amd64',
  '  Experimental:     false',
  ' containerd:',
  '  Version:          1.7.22',
  ' runc:',
  '  Version:          1.1.14',
  ' docker-init:',
  '  Version:          0.19.0',
];

function info(state: DockerState): Out {
  const running = state.containers.filter((c) => c.status === 'running').length;
  const paused = state.containers.filter((c) => c.status === 'paused').length;
  return ok(
    out(
      'Client: Docker Engine - Community',
      ' Version:    27.3.1',
      ' Context:    default',
      ' Debug Mode: false',
      ' Plugins:',
      '  buildx: Docker Buildx (Docker Inc.)',
      '    Version:  v0.17.1',
      '  compose: Docker Compose (Docker Inc.)',
      '    Version:  v2.29.7',
      '',
      'Server:',
      ` Containers: ${state.containers.length}`,
      `  Running: ${running}`,
      `  Paused: ${paused}`,
      `  Stopped: ${state.containers.length - running - paused}`,
      ` Images: ${state.images.length}`,
      ' Server Version: 27.3.1',
      ' Storage Driver: overlay2',
      ' Logging Driver: json-file',
      ' Cgroup Driver: systemd',
      ' Cgroup Version: 2',
      ' Kernel Version: 6.10.14-linuxkit',
      ' Operating System: Ubuntu 24.04.1 LTS',
      ' OSType: linux',
      ' Architecture: x86_64',
      ' CPUs: 4',
      ' Total Memory: 7.6GiB',
      ` Name: aprendeme`,
      ' Docker Root Dir: /var/lib/docker',
    ),
  );
}

export const DOCKER_HELP = [
  'Usage:  docker [OPTIONS] COMMAND',
  '',
  'A self-sufficient runtime for containers',
  '',
  'Common Commands:',
  '  run         Create and run a new container from an image',
  '  exec        Execute a command in a running container',
  '  ps          List containers',
  '  build       Build an image from a Dockerfile',
  '  pull        Download an image from a registry',
  '  push        Upload an image to a registry',
  '  images      List images',
  '  login       Authenticate to a registry',
  '  logout      Log out from a registry',
  '  version     Show the Docker version information',
  '  info        Display system-wide information',
  '',
  'Management Commands:',
  '  buildx*     Docker Buildx',
  '  compose*    Docker Compose',
  '  container   Manage containers',
  '  image       Manage images',
  '  network     Manage networks',
  '  system      Manage Docker',
  '  volume      Manage volumes',
  '',
  'Commands:',
  '  create      Create a new container',
  '  history     Show the history of an image',
  '  inspect     Return low-level information on Docker objects',
  '  kill        Kill one or more running containers',
  '  logs        Fetch the logs of a container',
  '  pause       Pause all processes within one or more containers',
  '  port        List port mappings or a specific mapping for the container',
  '  restart     Restart one or more containers',
  '  rm          Remove one or more containers',
  '  rmi         Remove one or more images',
  '  start       Start one or more stopped containers',
  '  stats       Display a live stream of container(s) resource usage statistics',
  '  stop        Stop one or more running containers',
  '  tag         Create a tag TARGET_IMAGE that refers to SOURCE_IMAGE',
  '  unpause     Unpause all processes within one or more containers',
  '  update      Update configuration of one or more containers',
];

const SUB_HELP: Record<string, string> = {
  run: 'Usage:  docker run [OPTIONS] IMAGE [COMMAND] [ARG...]\n\nCreate and run a new container from an image\n\nOptions:\n  -d, --detach            Run container in background and print container ID\n  -e, --env list          Set environment variables\n      --env-file list     Read in a file of environment variables\n      --health-cmd string Command to run to check health\n  -i, --interactive       Keep STDIN open even if not attached\n  -m, --memory bytes      Memory limit\n      --cpus decimal      Number of CPUs\n      --mount mount       Attach a filesystem mount to the container\n      --name string       Assign a name to the container\n      --network network   Connect a container to a network\n  -p, --publish list      Publish a container\'s port(s) to the host\n  -P, --publish-all       Publish all exposed ports to random ports\n      --read-only         Mount the container\'s root filesystem as read only\n      --restart string    Restart policy to apply when a container exits (default "no")\n      --rm                Automatically remove the container when it exits\n  -t, --tty               Allocate a pseudo-TTY\n  -u, --user string       Username or UID (format: <name|uid>[:<group|gid>])\n  -v, --volume list       Bind mount a volume\n  -w, --workdir string    Working directory inside the container',
  ps: 'Usage:  docker ps [OPTIONS]\n\nList containers\n\nOptions:\n  -a, --all             Show all containers (default shows just running)\n  -f, --filter filter   Filter output based on conditions provided\n      --format string   Format output using a custom template\n  -q, --quiet           Only display container IDs',
  build: 'Usage:  docker buildx build [OPTIONS] PATH | URL | -\n\nStart a build\n\nOptions:\n      --build-arg stringArray   Set build-time variables\n  -f, --file string             Name of the Dockerfile (default: "PATH/Dockerfile")\n      --no-cache                Do not use cache when building the image\n      --platform stringArray    Set target platform for build\n      --push                    Shorthand for "--output=type=registry"\n      --secret stringArray      Secret to expose to the build (format: "id=mysecret[,src=/local/secret]")\n  -t, --tag stringArray         Name and optionally a tag (format: "name:tag")\n      --target string           Set the target build stage to build',
  exec: 'Usage:  docker exec [OPTIONS] CONTAINER COMMAND [ARG...]\n\nExecute a command in a running container\n\nOptions:\n  -d, --detach          Detached mode: run command in the background\n  -e, --env list        Set environment variables\n  -i, --interactive     Keep STDIN open even if not attached\n  -t, --tty             Allocate a pseudo-TTY\n  -u, --user string     Username or UID (format: "<name|uid>[:<group|gid>]")\n  -w, --workdir string  Working directory inside the container',
};

const ALIASES: Record<string, string> = {
  'container ls': 'ps',
  'container list': 'ps',
  'container ps': 'ps',
  'container run': 'run',
  'container create': 'create',
  'container start': 'start',
  'container stop': 'stop',
  'container restart': 'restart',
  'container kill': 'kill',
  'container rm': 'rm',
  'container remove': 'rm',
  'container logs': 'logs',
  'container exec': 'exec',
  'container port': 'port',
  'container stats': 'stats',
  'container update': 'update',
  'container pause': 'pause',
  'container unpause': 'unpause',
  'container prune': 'container-prune',
  'container inspect': 'container-inspect',
  'image ls': 'images',
  'image list': 'images',
  'image rm': 'rmi',
  'image remove': 'rmi',
  'image pull': 'pull',
  'image push': 'push',
  'image tag': 'tag',
  'image history': 'history',
  'image build': 'build',
  'image prune': 'image-prune',
  'image inspect': 'image-inspect',
  'system df': 'system-df',
  'system prune': 'system-prune',
  'system info': 'info',
  'builder prune': 'builder-prune',
};

export function dockerCommand(state: DockerState, args: string[], io: HostIO = {}): Out {
  let [sub, ...rest] = args;
  if (sub && rest[0] && ALIASES[`${sub} ${rest[0]}`]) {
    sub = ALIASES[`${sub} ${rest[0]}`]!;
    rest = rest.slice(1);
  }
  if (sub && sub !== 'compose' && sub !== 'buildx' && (rest.includes('--help') || (rest.length === 0 && sub === 'help'))) {
    return ok(out(SUB_HELP[sub] ?? `Usage:  docker ${sub} [OPTIONS]\n\n(simulación) consulta la ayuda completa en https://docs.docker.com/reference/cli/docker/`));
  }
  switch (sub) {
    case undefined:
    case '--help':
    case '-h':
    case 'help':
      return ok(out(...DOCKER_HELP));
    case '--version':
    case '-v':
      return ok(out('Docker version 27.3.1, build ce12230'));
    case 'version':
      return ok(out(...VERSION));
    case 'info':
      return info(state);
    case 'run':
      return runLike(state, rest, 'run');
    case 'create':
      return runLike(state, rest, 'create');
    case 'start':
      return start(state, rest);
    case 'stop':
      return stop(state, rest);
    case 'kill':
      return stop(state, rest, true);
    case 'restart':
      return restart(state, rest);
    case 'rm':
      return rm(state, rest);
    case 'ps':
      return ps(state, rest);
    case 'logs':
      return logs(state, rest);
    case 'exec':
      return exec(state, rest);
    case 'inspect':
      return inspect(state, rest);
    case 'container-inspect':
      return inspect(state, rest, 'container');
    case 'image-inspect':
      return inspect(state, rest, 'image');
    case 'port':
      return port(state, rest);
    case 'stats':
      return stats(state, rest);
    case 'update':
      return update(state, rest);
    case 'pause':
    case 'unpause':
      return pauseCmd(state, rest, sub === 'pause');
    case 'images':
      return images(state, rest);
    case 'rmi':
      return rmi(state, rest);
    case 'tag':
      return tag(state, rest);
    case 'history':
      return history(state, rest);
    case 'pull':
      return pull(state, rest);
    case 'push':
      return push(state, rest);
    case 'build':
      return buildCmd(state, rest, false);
    case 'buildx':
      return buildx(state, rest);
    case 'login':
      return login(state, rest, io);
    case 'logout':
      return logout(state, rest);
    case 'network':
      return network(state, rest);
    case 'volume':
      return volume(state, rest);
    case 'compose':
      return composeCommand(state, rest);
    case 'container-prune': {
      const force = rest.includes('-f') || rest.includes('--force');
      return confirmOrRun(state, force, 'container-prune', false, false, 'WARNING! This will remove all stopped containers.') ?? containerPrune(state);
    }
    case 'image-prune': {
      const force = rest.includes('-f') || rest.includes('--force');
      const allImages = rest.includes('-a') || rest.includes('--all');
      return (
        confirmOrRun(state, force, 'image-prune', allImages, false, allImages ? 'WARNING! This will remove all images without at least one container associated to them.' : 'WARNING! This will remove all dangling images.') ??
        imagePrune(state, allImages)
      );
    }
    case 'system-df':
      return systemDf(state);
    case 'system-prune': {
      const force = rest.includes('-f') || rest.includes('--force');
      const allImages = rest.includes('-a') || rest.includes('--all');
      const vols = rest.includes('--volumes');
      const warning = [
        'WARNING! This will remove:',
        '  - all stopped containers',
        '  - all networks not used by at least one container',
        ...(vols ? ['  - all anonymous volumes not used by at least one container'] : []),
        allImages ? '  - all images without at least one container associated to them' : '  - all dangling images',
        '  - unused build cache',
        '',
      ].join('\n');
      return confirmOrRun(state, force, 'system-prune', allImages, vols, warning) ?? systemPrune(state, allImages, vols);
    }
    case 'builder-prune': {
      const n = Object.keys(state.buildCache).length;
      state.buildCache = {};
      return ok(out(`Total:\t${n ? formatSize(n * 12) : '0B'}`));
    }
    case 'container':
    case 'image':
    case 'system':
      return ok(out(`Usage:  docker ${sub} COMMAND`, '', `Manage ${sub}s`, '', `Run 'docker ${sub} COMMAND --help' for more information on a command.`));
    case 'search':
    case 'save':
    case 'load':
    case 'export':
    case 'import':
    case 'commit':
    case 'cp':
    case 'diff':
    case 'events':
    case 'top':
    case 'rename':
    case 'wait':
    case 'attach':
    case 'context':
    case 'swarm':
    case 'service':
    case 'stack':
    case 'secret':
    case 'config':
    case 'node':
    case 'plugin':
    case 'trust':
    case 'scout':
    case 'manifest':
      return fail([sim(`docker ${sub} no está disponible en este lab.`)]);
    default:
      return fail(err(`docker: unknown command: docker ${sub}\n\nRun 'docker --help' for more information`));
  }
}

