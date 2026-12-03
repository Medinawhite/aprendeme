/** Salidas tabulares y JSON de la CLI de Docker: `ps`, `images`, `inspect`… (docker-spec §4.5). */
import { formatTable } from '@core/sim';
import { argvOf, imageOf, listenPort } from '../runtime';
import type { Container, DockerState, Image, Network, Volume } from '../state';
import { duration, formatSize, parseMemory, parseRef, short } from '../util';

const BASE_DATE = Date.UTC(2026, 11, 3, 9, 14, 0);
export const isoAt = (t: number) => new Date(BASE_DATE + t * 1000).toISOString().replace('.000Z', `.${String(Math.abs(t * 7919) % 1e9).padStart(9, '0')}Z`);

export function portsText(state: DockerState, c: Container): string {
  if (c.status !== 'running' && c.status !== 'paused') return '';
  if (c.ports.length) return c.ports.map((p) => `${p.hostIp}:${p.host}->${p.container}/${p.proto}`).join(', ');
  const exposed = imageOf(state, c)?.def.expose ?? [];
  return exposed.map((p) => `${p}/tcp`).join(', ');
}

export function statusText(state: DockerState, c: Container): string {
  switch (c.status) {
    case 'created':
      return 'Created';
    case 'restarting':
      return `Restarting (${c.exitCode}) ${duration(Math.max(1, state.clock - c.started) % 50)} ago`;
    case 'exited':
      return `Exited (${c.exitCode}) ${duration(state.clock - c.finished)} ago`;
    case 'paused':
      return `Up ${duration(state.clock - c.started)} (Paused)`;
    default: {
      const health = c.health ? (c.health.status === 'starting' ? ' (health: starting)' : ` (${c.health.status})`) : '';
      return `Up ${duration(state.clock - c.started)}${health}`;
    }
  }
}

export function commandText(c: Container): string {
  const cmd = argvOf(c).join(' ');
  return `"${cmd.length > 20 ? `${cmd.slice(0, 20)}…` : cmd}"`;
}

const ago = (state: DockerState, t: number) => `${duration(state.clock - t)} ago`;

export function psTable(state: DockerState, list: Container[]): string[] {
  return formatTable(
    ['CONTAINER ID', 'IMAGE', 'COMMAND', 'CREATED', 'STATUS', 'PORTS', 'NAMES'],
    list.map((c) => [short(c.id), c.image, commandText(c), ago(state, c.created), statusText(state, c), portsText(state, c), c.name]),
  );
}

/** Plantilla Go mínima: `{{.Names}}`, `{{.ID}}`, `table …`. */
export function psFormat(state: DockerState, list: Container[], format: string): string[] {
  const fields = (c: Container): Record<string, string> => ({
    ID: short(c.id),
    Names: c.name,
    Image: c.image,
    Command: commandText(c),
    CreatedAt: isoAt(c.created),
    RunningFor: ago(state, c.created),
    Status: statusText(state, c),
    State: c.status,
    Ports: portsText(state, c),
    Networks: c.networks.join(','),
  });
  const table = format.startsWith('table ');
  const tpl = format.replace(/^table\s+/, '').replace(/\\t/g, '\t');
  const render = (map: Record<string, string>) => tpl.replace(/\{\{\s*\.(\w+)\s*\}\}/g, (_, k: string) => map[k] ?? '<no value>');
  const rows = list.map((c) => render(fields(c)));
  if (!table) return rows;
  const header = tpl.replace(/\{\{\s*\.(\w+)\s*\}\}/g, (_, k: string) => (k === 'ID' ? 'CONTAINER ID' : k.toUpperCase()));
  return [header, ...rows];
}

export function imagesTable(state: DockerState, opts: { digests: boolean }): string[] {
  const rows: string[][] = [];
  const sorted = [...state.images].sort((a, b) => b.created - a.created);
  for (const img of sorted) {
    const tags = img.repoTags.length ? img.repoTags : ['<none>:<none>'];
    for (const t of tags) {
      const { repo, tag, registry } = t === '<none>:<none>' ? { repo: '<none>', tag: '<none>', registry: 'docker.io' } : parseRef(t);
      const name = registry === 'docker.io' ? repo : `${registry}/${repo}`;
      const row = [name, tag];
      if (opts.digests) row.push(t === '<none>:<none>' ? '<none>' : `sha256:${img.digest}`);
      row.push(short(img.id), ago(state, img.created), formatSize(img.def.sizeMB));
      rows.push(row);
    }
  }
  return formatTable(['REPOSITORY', 'TAG', ...(opts.digests ? ['DIGEST'] : []), 'IMAGE ID', 'CREATED', 'SIZE'], rows);
}

export function historyTable(state: DockerState, img: Image, noTrunc: boolean): string[] {
  const layers = [...img.def.layers].reverse();
  const rows = layers.map((l, i) => {
    const by = noTrunc || l.createdBy.length <= 45 ? l.createdBy : `${l.createdBy.slice(0, 44)}…`;
    const fromBuild = l.createdBy.includes('# buildkit') || /^(ARG|ENV|USER|WORKDIR|EXPOSE|CMD|ENTRYPOINT) /.test(l.createdBy);
    return [i === 0 ? short(img.id) : '<missing>', img.def.built ? ago(state, img.created) : '2 weeks ago', by, formatSize(l.sizeMB).replace(/^0kB$/, '0B'), fromBuild ? 'buildkit.dockerfile.v0' : ''];
  });
  return formatTable(['IMAGE', 'CREATED', 'CREATED BY', 'SIZE', 'COMMENT'], rows);
}

// ---------------------------------------------------------------- inspect

export function containerJson(state: DockerState, c: Container): Record<string, unknown> {
  const def = imageOf(state, c)?.def;
  const argv = argvOf(c);
  const port = listenPort(state, c);
  const exposed = Object.fromEntries([...(def?.expose ?? []), ...(port ? [port] : [])].map((p) => [`${p}/tcp`, {}]));
  return {
    Id: c.id,
    Created: isoAt(c.created),
    Path: argv[0] ?? '',
    Args: argv.slice(1),
    State: {
      Status: c.status,
      Running: c.status === 'running' || c.status === 'paused',
      Paused: c.status === 'paused',
      Restarting: c.status === 'restarting',
      OOMKilled: c.oomKilled,
      Dead: false,
      Pid: c.status === 'running' ? 1000 + (parseInt(c.id.slice(0, 4), 16) % 9000) : 0,
      ExitCode: c.exitCode,
      Error: '',
      StartedAt: c.started ? isoAt(c.started) : '0001-01-01T00:00:00Z',
      FinishedAt: c.finished ? isoAt(c.finished) : '0001-01-01T00:00:00Z',
      ...(c.health ? { Health: { Status: c.health.status, FailingStreak: c.health.status === 'unhealthy' ? 3 : 0 } } : {}),
    },
    Image: `sha256:${c.imageId}`,
    Name: `/${c.name}`,
    RestartCount: c.status === 'restarting' ? 3 : 0,
    HostConfig: {
      Binds: c.mounts.filter((m) => m.type !== 'tmpfs' && m.type === 'bind').map((m) => `${hostSource(m.source)}:${m.target}${m.ro ? ':ro' : ''}`),
      NetworkMode: c.networks[0] ?? 'bridge',
      PortBindings: Object.fromEntries(c.ports.map((p) => [`${p.container}/${p.proto}`, [{ HostIp: '', HostPort: String(p.host) }]])),
      RestartPolicy: { Name: c.restart, MaximumRetryCount: 0 },
      AutoRemove: c.autoRemove,
      Memory: c.memory ? (parseMemory(c.memory) ?? 0) : 0,
      NanoCpus: c.cpus ? Math.round(Number(c.cpus) * 1e9) : 0,
      ReadonlyRootfs: c.readOnly,
      Tmpfs: Object.fromEntries(c.mounts.filter((m) => m.type === 'tmpfs').map((m) => [m.target, ''])),
    },
    Mounts: c.mounts
      .filter((m) => m.type !== 'tmpfs')
      .map((m) =>
        m.type === 'volume'
          ? { Type: 'volume', Name: m.source, Source: `/var/lib/docker/volumes/${m.source}/_data`, Destination: m.target, Driver: 'local', Mode: m.ro ? 'ro' : 'z', RW: !m.ro }
          : { Type: 'bind', Source: hostSource(m.source), Destination: m.target, Mode: m.ro ? 'ro' : '', RW: !m.ro },
      ),
    Config: {
      Hostname: short(c.id),
      User: c.user ?? (def?.user === 'root' ? '' : (def?.user ?? '')),
      ExposedPorts: exposed,
      Env: c.env,
      Cmd: c.cmd,
      Image: c.image,
      WorkingDir: c.workdir === '/' ? '' : c.workdir,
      Entrypoint: c.entrypoint.length ? c.entrypoint : null,
      ...(c.health ? { Healthcheck: { Test: ['CMD-SHELL', c.health.cmd] } } : {}),
    },
    NetworkSettings: {
      Ports: c.status === 'running' ? Object.fromEntries(c.ports.map((p) => [`${p.container}/${p.proto}`, [{ HostIp: p.hostIp, HostPort: String(p.host) }]])) : {},
      Networks: Object.fromEntries(
        c.networks.map((n) => [
          n,
          {
            Aliases: n === 'bridge' ? null : [c.name, ...c.aliases.filter((a) => a !== c.name)],
            IPAddress: c.status === 'running' ? (c.ips[n] ?? '') : '',
            Gateway: c.ips[n] ? c.ips[n]!.replace(/\.\d+$/, '.1') : '',
          },
        ]),
      ),
    },
  };
}

const hostSource = (s: string) => (s.startsWith('/') ? s : `/home/dev/lab${s === '.' ? '' : `/${s}`}`);

export function imageJson(img: Image): Record<string, unknown> {
  const [os, arch] = img.platform.split('/') as [string, string];
  return {
    Id: `sha256:${img.id}`,
    RepoTags: img.repoTags,
    RepoDigests: img.repoTags.filter((t) => !t.startsWith('<')).map((t) => `${t.split(':')[0]}@sha256:${img.digest}`),
    Created: isoAt(img.created),
    Config: {
      User: img.def.user === 'root' ? '' : img.def.user,
      ExposedPorts: Object.fromEntries(img.def.expose.map((p) => [`${p}/tcp`, {}])),
      Env: ['PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', ...img.def.env],
      Cmd: img.def.cmd.length ? img.def.cmd : null,
      Entrypoint: img.def.entrypoint.length ? img.def.entrypoint : null,
      WorkingDir: img.def.workdir && img.def.workdir !== '/' ? img.def.workdir : '',
    },
    Architecture: arch,
    Os: os,
    Size: Math.round(img.def.sizeMB * 1e6),
  };
}

export function networkJson(state: DockerState, n: Network): Record<string, unknown> {
  const members = state.containers.filter((c) => c.networks.includes(n.name) && c.status === 'running');
  return {
    Name: n.name,
    Id: n.id,
    Created: isoAt(n.created),
    Scope: 'local',
    Driver: n.driver,
    IPAM: { Driver: 'default', Config: n.subnet !== undefined ? [{ Subnet: `172.${n.subnet}.0.0/16`, Gateway: `172.${n.subnet}.0.1` }] : [] },
    Internal: false,
    Containers: Object.fromEntries(members.map((c) => [c.id, { Name: c.name, IPv4Address: c.ips[n.name] ? `${c.ips[n.name]}/16` : '' }])),
    Labels: n.compose ? { 'com.docker.compose.network': n.name.replace(`${n.compose}_`, ''), 'com.docker.compose.project': n.compose } : {},
  };
}

export function volumeJson(v: Volume): Record<string, unknown> {
  return {
    CreatedAt: isoAt(v.created),
    Driver: 'local',
    Labels: v.compose ? { 'com.docker.compose.project': v.compose, 'com.docker.compose.volume': v.name.replace(`${v.compose}_`, '') } : null,
    Mountpoint: `/var/lib/docker/volumes/${v.name}/_data`,
    Name: v.name,
    Options: null,
    Scope: 'local',
  };
}

/** Plantilla `-f` de inspect: rutas con puntos y `json`. */
export function renderTemplate(obj: unknown, tpl: string): string {
  return tpl.replace(/\{\{\s*(json\s+)?\.([\w.]*)\s*\}\}/g, (_, json: string | undefined, path: string) => {
    let cur: unknown = obj;
    for (const k of path.split('.').filter(Boolean)) {
      if (cur && typeof cur === 'object' && k in (cur as Record<string, unknown>)) cur = (cur as Record<string, unknown>)[k];
      else return '<no value>';
    }
    if (json) return JSON.stringify(cur);
    if (cur === null || cur === undefined) return '<nil>';
    if (Array.isArray(cur)) return `[${cur.map((x) => (typeof x === 'object' ? JSON.stringify(x) : String(x))).join(' ')}]`;
    if (typeof cur === 'object') return `map[${Object.entries(cur as Record<string, unknown>).map(([k, v]) => `${k}:${typeof v === 'object' ? JSON.stringify(v) : String(v)}`).join(' ')}]`;
    return String(cur);
  });
}

export const json = (obj: unknown) => JSON.stringify(obj, null, 4).split('\n');
