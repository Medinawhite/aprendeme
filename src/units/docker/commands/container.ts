/** Comandos dentro de un contenedor (docker-spec §4.7): sesión interactiva, `docker exec` y CMD de imágenes de sistema. */
import { listDir, normalizePath, parseLine, ShellSyntaxError, type TermLine } from '@core/sim';
import {
  containerAbs,
  containerEnv,
  containerFiles,
  effectiveUser,
  httpTo,
  imageOf,
  isReady,
  isRootUser,
  readContainerFile,
  resolveHost,
  setExec,
  writeContainerFile,
} from '../runtime';
import type { Container, DockerState } from '../state';
import { emit, err, ok, out, sim, short, type Out } from '../util';

const isBusybox = (os: string) => os === 'alpine' || os === 'busybox';

function osOf(state: DockerState, c: Container): string {
  return imageOf(state, c)?.def.os ?? 'debian';
}

/** Usuario → `{ name, uid, gid }`. Los UID numéricos sin entrada en /etc/passwd no tienen nombre. */
function identity(user: string): { name?: string; uid: number; gid: number } {
  const [u = 'root', g] = user.split(':');
  const known: Record<string, number> = { root: 0, node: 1000, nonroot: 65532, nginx: 101, postgres: 999, redis: 999 };
  const uid = /^\d+$/.test(u) ? Number(u) : (known[u] ?? 1000);
  const name = /^\d+$/.test(u) ? Object.entries(known).find(([, id]) => id === uid)?.[0] : u;
  const gid = g !== undefined ? Number(g) || 0 : uid;
  return { ...(name ? { name } : {}), uid, gid };
}

export function sessionPrompt(state: DockerState, c: Container, user: string, cwd: string): string {
  const root = isRootUser(user);
  const os = osOf(state, c);
  const name = identity(user).name ?? 'I have no name!';
  if (isBusybox(os)) return root ? `${cwd} # ` : `${cwd} $ `;
  return `${name}@${short(c.id)}:${cwd}${root ? '#' : '$'} `;
}

interface Ctx {
  state: DockerState;
  c: Container;
  user: string;
  cwd: string;
  stdin?: string[];
}

type Cmd = (ctx: Ctx, args: string[]) => Out;

const notFound = (ctx: Ctx, path: string): TermLine[] =>
  err(isBusybox(osOf(ctx.state, ctx.c)) ? `cat: can't open '${path}': No such file or directory` : `cat: ${path}: No such file or directory`);

function resolveAt(ctx: Ctx, p: string): string {
  return p.startsWith('/') ? normalizePath(p) : normalizePath(`${ctx.cwd}/${p}`) || '/';
}

const PING_TIMES = ['0.061', '0.074', '0.058', '0.069', '0.071'];

const commands: Record<string, Cmd> = {
  ls(ctx, args) {
    const paths = args.filter((a) => !a.startsWith('-'));
    const long = args.some((a) => /^-\w*l/.test(a));
    const all = args.some((a) => /^-\w*a/.test(a));
    const files = containerFiles(ctx.state, ctx.c);
    const lines: TermLine[] = [];
    for (const p of paths.length ? paths : ['.']) {
      const abs = resolveAt(ctx, p);
      if (Object.prototype.hasOwnProperty.call(files, abs)) {
        lines.push({ text: p });
        continue;
      }
      const entries = listDir(files, abs)?.filter((e) => e.name !== '.' && (all || !e.name.startsWith('.')));
      if (!entries) return { lines: err(`ls: ${p}: No such file or directory`), code: isBusybox(osOf(ctx.state, ctx.c)) ? 1 : 2 };
      if (long) for (const e of entries) lines.push({ text: `${e.dir ? 'drwxr-xr-x' : '-rw-r--r--'}    1 root     root          ${e.dir ? '4096' : String((files[`${abs === '/' ? '' : abs}/${e.name}`] ?? '').length).padStart(4)} Dec  3 09:14 ${e.name}` });
      else if (entries.length) lines.push({ text: entries.map((e) => e.name).join('  ') });
    }
    return ok(lines);
  },
  cat(ctx, args) {
    const paths = args.filter((a) => !a.startsWith('-'));
    if (paths.length === 0) return ok((ctx.stdin ?? []).map((text) => ({ text })));
    const lines: TermLine[] = [];
    let code = 0;
    for (const p of paths) {
      const content = readContainerFile(ctx.state, ctx.c, resolveAt(ctx, p));
      if (content === undefined) {
        const files = containerFiles(ctx.state, ctx.c);
        if (listDir(files, resolveAt(ctx, p))) lines.push(...err(`cat: read error: Is a directory`));
        else lines.push(...notFound(ctx, p));
        code = 1;
      } else lines.push(...out(content.replace(/\n$/, '')));
    }
    return { lines, code };
  },
  echo(_ctx, args) {
    const noNl = args[0] === '-n';
    return ok(out((noNl ? args.slice(1) : args).join(' ')));
  },
  whoami(ctx) {
    const id = identity(ctx.user);
    emit(ctx.state, `whoami:${ctx.c.name}:${id.name ?? String(id.uid)}`);
    if (!id.name) return { lines: err(`whoami: cannot find name for user ID ${id.uid}`), code: 1 };
    return ok(out(id.name));
  },
  id(ctx) {
    const id = identity(ctx.user);
    const n = id.name ? `(${id.name})` : '';
    const g = id.gid === 0 ? '(root)' : n;
    return ok(out(`uid=${id.uid}${n} gid=${id.gid}${g} groups=${id.gid}${g}`));
  },
  hostname: (ctx) => ok(out(short(ctx.c.id))),
  env(ctx) {
    const env = { HOSTNAME: short(ctx.c.id), HOME: isRootUser(ctx.user) ? '/root' : `/home/${identity(ctx.user).name ?? 'user'}`, ...containerEnv(ctx.c) };
    return ok(out(...Object.entries(env).map(([k, v]) => `${k}=${v}`)));
  },
  printenv(ctx, args) {
    if (args.length === 0) return commands.env!(ctx, []);
    const env = containerEnv(ctx.c);
    const v = env[args[0]!];
    return v === undefined ? { lines: [], code: 1 } : ok(out(v));
  },
  pwd: (ctx) => ok(out(ctx.cwd)),
  ps(ctx) {
    const def = imageOf(ctx.state, ctx.c)?.def;
    const busy = isBusybox(osOf(ctx.state, ctx.c));
    const main = def?.process || ctx.c.cmd.join(' ') || 'sh';
    const user = identity(effectiveUser(ctx.state, ctx.c)).name ?? String(identity(effectiveUser(ctx.state, ctx.c)).uid);
    if (busy) return ok(out('PID   USER     TIME  COMMAND', `    1 ${user.padEnd(8)} 0:00 ${main}`, `    7 ${user.padEnd(8)} 0:00 ps`));
    return ok(out('  PID TTY          TIME CMD', `    1 ?        00:00:00 ${main.split(' ')[0]}`, `    7 pts/0    00:00:00 ps`));
  },
  ping(ctx, args) {
    let count = 4;
    const rest: string[] = [];
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '-c') count = Number(args[++i]) || 4;
      else if (/^-c\d+$/.test(args[i]!)) count = Number(args[i]!.slice(2));
      else if (!args[i]!.startsWith('-')) rest.push(args[i]!);
    }
    const host = rest[0];
    if (!host) return { lines: err('BusyBox v1.36.1 multi-call binary.', '', 'Usage: ping [OPTIONS] HOST'), code: 1 };
    count = Math.min(count, 5);
    const noNet = ctx.c.networks.length === 1 && ctx.c.networks[0] === 'none';
    const r = resolveHost(ctx.state, ctx.c, host);
    if (!r) {
      emit(ctx.state, `ping:${ctx.c.name}>${host}:fail`);
      if (noNet && /^\d+\.\d+\.\d+\.\d+$/.test(host)) return { lines: [{ text: `PING ${host} (${host}): 56 data bytes` }, ...err('ping: sendto: Network unreachable')], code: 1 };
      return { lines: err(`ping: bad address '${host}'`), code: 1 };
    }
    emit(ctx.state, `ping:${ctx.c.name}>${host}:ok`);
    const lines: TermLine[] = [{ text: `PING ${host} (${r.ip}): 56 data bytes` }];
    for (let i = 0; i < count; i++) lines.push({ text: `64 bytes from ${r.ip}: seq=${i} ttl=${r.kind === 'external' ? 117 : 64} time=${r.kind === 'external' ? '12.4' : PING_TIMES[i % 5]} ms` });
    lines.push({ text: '' }, { text: `--- ${host} ping statistics ---` }, { text: `${count} packets transmitted, ${count} packets received, 0% packet loss` });
    return ok(lines);
  },
  curl(ctx, args) {
    return httpCmd(ctx, args, 'curl');
  },
  wget(ctx, args) {
    return httpCmd(ctx, args, 'wget');
  },
  nslookup(ctx, args) {
    const host = args.find((a) => !a.startsWith('-'));
    if (!host) return { lines: err('Usage: nslookup HOST'), code: 1 };
    const r = resolveHost(ctx.state, ctx.c, host);
    const server = ctx.c.networks.some((n) => n !== 'bridge') ? '127.0.0.11' : '192.168.65.7';
    if (!r) return { lines: [{ text: `Server:\t\t${server}` }, { text: `Address:\t${server}:53` }, { text: '' }, ...err(`** server can't find ${host}: NXDOMAIN`)], code: 1 };
    return ok(out(`Server:\t\t${server}`, `Address:\t${server}:53`, '', 'Non-authoritative answer:', `Name:\t${host}`, `Address: ${r.ip}`));
  },
  psql(ctx, args) {
    const def = imageOf(ctx.state, ctx.c)?.def;
    if (!def?.psql) return { lines: err('sh: psql: not found'), code: 127 };
    if (!isReady(ctx.state, ctx.c))
      return { lines: err('psql: error: connection to server on socket "/var/run/postgresql/.s.PGSQL.5432" failed: No such file or directory', '\tIs the server running locally and accepting connections on that socket?'), code: 2 };
    const i = args.indexOf('-c');
    const sql = i >= 0 ? args[i + 1] : undefined;
    if (sql === undefined) return ok([sim('psql interactivo no está disponible; usa psql -U postgres -c "…"')]);
    return runSql(ctx, sql.trim());
  },
  pg_isready(ctx) {
    const def = imageOf(ctx.state, ctx.c)?.def;
    if (!def?.psql) return { lines: err('sh: pg_isready: not found'), code: 127 };
    return isReady(ctx.state, ctx.c) ? ok(out('/var/run/postgresql:5432 - accepting connections')) : { lines: out('/var/run/postgresql:5432 - no response'), code: 2 };
  },
  'redis-cli'(ctx, args) {
    if (!/redis/.test(imageOf(ctx.state, ctx.c)?.def.ref ?? '')) return { lines: err('sh: redis-cli: not found'), code: 127 };
    return ok(out(args.includes('ping') || args.length === 0 ? 'PONG' : 'OK'));
  },
  apk(ctx, args) {
    if (!isBusybox(osOf(ctx.state, ctx.c))) return { lines: err('sh: apk: not found'), code: 127 };
    if (!isRootUser(ctx.user)) return { lines: err('ERROR: Unable to lock database: Permission denied', 'ERROR: Failed to open apk database: Permission denied'), code: 99 };
    const pkgs = args.filter((a) => !a.startsWith('-') && a !== 'add' && a !== 'update');
    return ok(out('fetch https://dl-cdn.alpinelinux.org/alpine/v3.20/main/x86_64/APKINDEX.tar.gz', ...pkgs.map((p, i) => `(${i + 1}/${pkgs.length}) Installing ${p}`), 'OK: 12 MiB in 18 packages'));
  },
  'apt-get'(ctx, args) {
    if (isBusybox(osOf(ctx.state, ctx.c))) return { lines: err('sh: apt-get: not found'), code: 127 };
    if (!isRootUser(ctx.user)) return { lines: err('E: Could not open lock file /var/lib/dpkg/lock-frontend - open (13: Permission denied)'), code: 100 };
    if (args[0] === 'update') return ok(out('Get:1 http://deb.debian.org/debian bookworm InRelease [151 kB]', 'Reading package lists... Done'));
    return ok(out('Reading package lists... Done', 'Building dependency tree... Done', ...args.filter((a) => !a.startsWith('-') && a !== 'install').map((p) => `Setting up ${p} ...`)));
  },
  apt(ctx, args) {
    return commands['apt-get']!(ctx, args);
  },
  sleep: () => ok(),
  true: () => ok(),
  false: () => ({ lines: [], code: 1 }),
  date: () => ok(out('Thu Dec  3 09:15:00 UTC 2026')),
  uname: (ctx, args) => ok(out(args.includes('-a') ? `Linux ${short(ctx.c.id)} 6.10.14-linuxkit #1 SMP x86_64 GNU/Linux` : 'Linux')),
  mkdir(ctx, args) {
    for (const p of args.filter((a) => !a.startsWith('-'))) {
      const e = writeContainerFile(ctx.state, ctx.c, `${resolveAt(ctx, p)}/.`, '', false);
      if (e) return { lines: err(e.replace("can't create", "mkdir: can't create directory")), code: 1 };
    }
    return ok();
  },
  touch(ctx, args) {
    for (const p of args.filter((a) => !a.startsWith('-'))) {
      const abs = resolveAt(ctx, p);
      const e = writeContainerFile(ctx.state, ctx.c, abs, readContainerFile(ctx.state, ctx.c, abs, false) ?? '', false);
      if (e) return { lines: err(e.replace('sh: can\'t create', 'touch:')), code: 1 };
    }
    return ok();
  },
  rm(ctx, args) {
    for (const p of args.filter((a) => !a.startsWith('-'))) {
      const abs = resolveAt(ctx, p);
      if (readContainerFile(ctx.state, ctx.c, abs, false) === undefined) {
        if (!args.some((a) => /^-\w*f/.test(a))) return { lines: err(`rm: can't remove '${p}': No such file or directory`), code: 1 };
        continue;
      }
      delete ctx.c.fs[abs];
      if (!ctx.c.deleted.includes(abs)) ctx.c.deleted.push(abs);
    }
    return ok();
  },
  head: (ctx, args) => slice(ctx, args, 'head'),
  tail: (ctx, args) => slice(ctx, args, 'tail'),
  df: () => ok(out('Filesystem           1K-blocks      Used Available Use% Mounted on', 'overlay               61202244  18234112  39827748  31% /')),
  free: () => ok(out('              total        used        free', 'Mem:        7948352     1834212     6114140')),
  top: () => ok([sim('top es interactivo; usa ps o docker stats.')]),
  nc: () => ok([sim('nc no está disponible en este lab.')]),
};

function slice(ctx: Ctx, args: string[], which: 'head' | 'tail'): Out {
  let n = 10;
  const files: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '-n') n = Number(args[++i]) || 10;
    else if (/^-\d+$/.test(args[i]!)) n = Number(args[i]!.slice(1));
    else if (args[i] === '-f') return ok([sim(`${which} -f seguiría el fichero sin terminar.`)]);
    else files.push(args[i]!);
  }
  const text = files.length ? readContainerFile(ctx.state, ctx.c, resolveAt(ctx, files[0]!)) : (ctx.stdin ?? []).join('\n');
  if (text === undefined) return { lines: err(`${which}: can't open '${files[0]}': No such file or directory`), code: 1 };
  const lines = text.replace(/\n$/, '').split('\n');
  return ok(out(...(which === 'head' ? lines.slice(0, n) : lines.slice(-n))));
}

function httpCmd(ctx: Ctx, args: string[], tool: 'curl' | 'wget'): Out {
  const url = args.find((a) => !a.startsWith('-') && a !== '-O');
  if (!url) return { lines: err(tool === 'curl' ? "curl: try 'curl --help' for more information" : 'BusyBox v1.36.1 multi-call binary.\n\nUsage: wget [OPTIONS] URL'), code: 2 };
  const m = /^(?:https?:\/\/)?([^/:]+)(?::(\d+))?(\/.*)?$/.exec(url);
  const host = m?.[1] ?? url;
  const port = Number(m?.[2] ?? 80);
  const path = m?.[3] ?? '/';
  const failFlag = args.some((a) => /^-\w*f/.test(a));
  const r = resolveHost(ctx.state, ctx.c, host);
  if (!r) return { lines: err(tool === 'curl' ? `curl: (6) Could not resolve host: ${host}` : `wget: bad address '${host}'`), code: tool === 'curl' ? 6 : 1 };
  if (r.kind === 'external') return { lines: err(tool === 'curl' ? `curl: (7) Failed to connect to ${host} port ${port} after 12 ms: Couldn't connect to server` : `wget: can't connect to remote host (${r.ip}): Connection refused`), code: tool === 'curl' ? 7 : 1 };
  const target = r.kind === 'self' ? ctx.c : r.container;
  const res = httpTo(ctx.state, target, port, path);
  if (!res.ok) {
    const msg =
      res.error === 'empty'
        ? tool === 'curl' ? 'curl: (52) Empty reply from server' : 'wget: error getting response'
        : tool === 'curl' ? `curl: (7) Failed to connect to ${host} port ${port} after 0 ms: Couldn't connect to server` : `wget: can't connect to remote host (${r.ip}): Connection refused`;
    return { lines: err(msg), code: tool === 'curl' ? (res.error === 'empty' ? 52 : 7) : 1 };
  }
  if (tool === 'wget') {
    const toStdout = args.some((a, i) => (a === '-O' && args[i + 1] === '-') || a === '-qO-' || a === '-O-');
    if (toStdout) return ok(out(res.body.replace(/\n$/, '')));
    return ok(out(`Connecting to ${host}:${port} (${r.ip}:${port})`, "saving to 'index.html'", "'index.html' saved"));
  }
  void failFlag;
  return ok(out(res.body.replace(/\n$/, '')));
}

function runSql(ctx: Ctx, sql: string): Out {
  const def = imageOf(ctx.state, ctx.c)!.def;
  const vol = ctx.c.mounts.find((m) => m.type === 'volume' && m.target === def.dataDir);
  const store = vol ? ctx.state.volumes.find((v) => v.name === vol.source)?.tables : undefined;
  const tables = store ?? ctx.c.pgTables;
  const create = /^create\s+table\s+(?:if\s+not\s+exists\s+)?"?(\w+)"?/i.exec(sql);
  if (create) {
    const name = create[1]!.toLowerCase();
    if (tables.includes(name)) return { lines: err(`ERROR:  relation "${name}" already exists`), code: 1 };
    tables.push(name);
    emit(ctx.state, `psql:${ctx.c.name}:create:${name}`);
    return ok(out('CREATE TABLE'));
  }
  if (/^\\dt\b/.test(sql)) {
    const wanted = /^\\dt\s+(\w+)/.exec(sql)?.[1];
    const list = wanted ? tables.filter((t) => t === wanted) : tables;
    if (wanted && list.length === 0) emit(ctx.state, `psql:${ctx.c.name}:missing:${wanted}`);
    if (list.length === 0) return ok(out(wanted ? `Did not find any relation named "${wanted}".` : 'Did not find any relations.'));
    const w = Math.max(4, ...list.map((t) => t.length));
    for (const t of list) emit(ctx.state, `psql:${ctx.c.name}:found:${t}`);
    return ok(
      out(
        `${' '.repeat(Math.floor((w + 30) / 2) - 8)}List of relations`,
        ` Schema | ${'Name'.padEnd(w)} | Type  |  Owner`,
        `--------+-${'-'.repeat(w)}-+-------+----------`,
        ...list.map((t) => ` public | ${t.padEnd(w)} | table | postgres`),
        `(${list.length} row${list.length === 1 ? '' : 's'})`,
        '',
      ),
    );
  }
  const select = /^select\s+(?:count\(\*\)\s+from\s+(\w+)|(\d+))/i.exec(sql);
  if (select?.[2]) return ok(out(' ?column? ', '----------', `        ${select[2]}`, '(1 row)', ''));
  if (select?.[1]) {
    const t = select[1].toLowerCase();
    if (!tables.includes(t)) {
      emit(ctx.state, `psql:${ctx.c.name}:missing:${t}`);
      return { lines: err(`ERROR:  relation "${t}" does not exist`, `LINE 1: ${sql}`), code: 1 };
    }
    return ok(out(' count ', '-------', '     0', '(1 row)', ''));
  }
  if (/^insert\b/i.test(sql)) return ok(out('INSERT 0 1'));
  if (/^drop\s+table\s+(\w+)/i.test(sql)) {
    const t = /^drop\s+table\s+(\w+)/i.exec(sql)![1]!.toLowerCase();
    const i = tables.indexOf(t);
    if (i < 0) return { lines: err(`ERROR:  table "${t}" does not exist`), code: 1 };
    tables.splice(i, 1);
    return ok(out('DROP TABLE'));
  }
  return ok([sim('esta consulta SQL no está disponible; prueba CREATE TABLE, \\dt o SELECT 1;')]);
}

/** Ejecuta un argv ya separado dentro del contenedor. */
export function execArgv(state: DockerState, c: Container, argv: string[], user: string, cwd = c.workdir, stdin?: string[]): Out {
  const [cmd, ...args] = argv;
  if (!cmd) return ok();
  const bin = cmd.split('/').pop()!;
  if (bin === 'sh' || bin === 'bash' || bin === 'ash') {
    if (args[0] === '-c') return execLine(state, c, args[1] ?? '', user, cwd);
    if (args.length === 0) return ok();
    return { lines: err(`${bin}: can't open '${args[0]}': No such file or directory`), code: 2 };
  }
  if (bin === 'exit') return { lines: [], code: Number(args[0] ?? 0) || 0 };
  const shell = imageOf(state, c)?.def.shell;
  const fn = commands[bin];
  if (!fn) {
    if (shell === null) return { lines: err(`OCI runtime exec failed: exec failed: unable to start container process: exec: "${cmd}": executable file not found in $PATH: unknown`), code: 126 };
    return { lines: err(`${isBusybox(osOf(state, c)) ? 'sh' : 'bash'}: ${cmd}: ${isBusybox(osOf(state, c)) ? 'not found' : 'command not found'}`), code: 127 };
  }
  return fn({ state, c, user, cwd, ...(stdin ? { stdin } : {}) }, args);
}

/** Ejecuta una línea de shell (con `&&`, `|`, `>`) dentro del contenedor. */
export function execLine(state: DockerState, c: Container, line: string, user: string, cwd = c.workdir): Out {
  let chain;
  try {
    chain = parseLine(line, { env: (n) => containerEnv(c)[n] ?? (n === 'HOSTNAME' ? short(c.id) : undefined) });
  } catch (e) {
    if (e instanceof ShellSyntaxError) return { lines: err(e.message.replace(/^bash:/, 'sh:')), code: 2 };
    throw e;
  }
  const lines: TermLine[] = [];
  let code = 0;
  for (const link of chain) {
    if ((link.op === '&&' && code !== 0) || (link.op === '||' && code === 0)) continue;
    let stdin: string[] | undefined;
    for (let i = 0; i < link.pipeline.length; i++) {
      const cmd = link.pipeline[i]!;
      const res = execArgv(state, c, cmd.argv, user, cwd, stdin);
      code = res.code;
      const isLast = i === link.pipeline.length - 1;
      const outLines = res.lines.filter((l) => l.kind !== 'err');
      const errLines = res.lines.filter((l) => l.kind === 'err');
      if (isLast && !cmd.redirect) {
        lines.push(...res.lines);
        continue;
      }
      lines.push(...errLines);
      if (cmd.redirect) {
        const text = outLines.map((l) => l.text).join('\n') + (outLines.length ? '\n' : '');
        const e = writeContainerFile(state, c, containerAbs({ ...c, workdir: cwd }, cmd.redirect.target), text, cmd.redirect.op === '>>');
        if (e) {
          lines.push(...err(e));
          code = 1;
        }
        stdin = [];
      } else stdin = outLines.map((l) => l.text);
    }
  }
  return { lines, code };
}

setExec((state, c, argv, user) => execArgv(state, c, argv, user));

export { identity };
