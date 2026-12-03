/** Shell del host (`dev@aprendeme:~/lab$`): comandos comunes, curl, git, trivy y el despachador de `docker` (docker-spec §4.5). */
import { formatTable, hashHex, listDir, normalizePath, parseLine, ShellSyntaxError, type TermLine } from '@core/sim';
import { catalogImage, git, simEnv } from '../data';
import { httpFromHost } from '../runtime';
import type { DockerState } from '../state';
import { emit, err, fail, findImage, ok, out, parseRef, sim, type Out } from '../util';
import { dockerCommand } from './docker';

export const HELP = [
  'Comandos disponibles en este lab (simulados):',
  '',
  '  docker …              run, ps, images, pull, build, exec, logs, inspect, stop, start, rm, rmi,',
  '                        tag, push, login, network, volume, system, buildx, compose…',
  '  docker compose …      up, down, ps, logs, config, exec, stop, start',
  '  curl URL              peticiones HTTP a los puertos publicados (localhost:PUERTO)',
  '  trivy image REF       escanea una imagen en busca de vulnerabilidades',
  '  git rev-parse --short HEAD',
  '  ls, cat, pwd, echo, whoami, history, clear, help',
  '',
  'Dentro de un contenedor: ls, cat, echo, sh -c, whoami, id, env, ps, ping, curl, wget,',
  'nslookup, psql, pg_isready, apk, apt-get, exit.',
  '',
  'Atajos: ↑/↓ historial · Tab autocompleta · Ctrl+L limpia · Ctrl+C cancela la línea.',
];

interface Io {
  stdin?: string[];
}

type HostCmd = (state: DockerState, args: string[], io: Io) => Out;

function curl(state: DockerState, args: string[]): Out {
  const flags = args.filter((a) => a.startsWith('-'));
  const url = args.find((a, i) => !a.startsWith('-') && !['-o', '-X', '-H', '-d', '--max-time', '-m'].includes(args[i - 1] ?? ''));
  if (!url) return fail(err("curl: try 'curl --help' or 'curl --manual' for more information"), 2);
  const m = /^(?:(https?):\/\/)?([^/:]+)(?::(\d+))?(\/[^\s]*)?$/.exec(url);
  if (!m) return fail(err(`curl: (3) URL using bad/illegal format or missing URL`), 3);
  const host = m[2]!;
  const port = Number(m[3] ?? (m[1] === 'https' ? 443 : 80));
  const path = m[4] ?? '/';
  const include = flags.some((f) => /^-\w*i/.test(f) || f === '--include');
  const headOnly = flags.some((f) => /^-\w*I/.test(f) || f === '--head');
  const failFlag = flags.some((f) => /^-\w*f/.test(f) || f === '--fail');
  if (!['localhost', '127.0.0.1', '0.0.0.0', '[::1]'].includes(host)) {
    if (/^[\w-]+$/.test(host)) return fail(err(`curl: (6) Could not resolve host: ${host}`), 6);
    return fail([sim(`en este lab no hay acceso a Internet: solo responde lo que publiques en localhost.`)], 6);
  }
  const res = httpFromHost(state, port, path);
  if (!res.ok) {
    emit(state, `curl:${port}:fail`);
    if (res.error === 'empty') return fail(err('curl: (52) Empty reply from server'), 52);
    if (res.error === 'reset') return fail(err('curl: (56) Recv failure: Connection reset by peer'), 56);
    return fail(err(`curl: (7) Failed to connect to ${host} port ${port} after 0 ms: Connection refused`), 7);
  }
  const notFound = /404 Not Found|403 Forbidden/.test(res.body);
  const status = /403 Forbidden/.test(res.body) ? '403 Forbidden' : notFound ? '404 Not Found' : '200 OK';
  emit(state, `curl:${port}:ok`);
  emit(state, `curl:${port}:ok:${res.body.split('\n')[0] ?? ''}`);
  if (failFlag && status !== '200 OK') return fail(err(`curl: (22) The requested URL returned error: ${status.split(' ')[0]}`), 22);
  const isJson = res.body.trimStart().startsWith('{');
  const headers = [`HTTP/1.1 ${status}`, `Content-Type: ${isJson ? 'application/json; charset=utf-8' : 'text/html'}`, `Content-Length: ${res.body.length}`, 'Connection: keep-alive', ''];
  if (headOnly) return ok(out(...headers));
  return ok(out(...(include ? headers : []), res.body.replace(/\n$/, '')));
}

function gitCmd(_state: DockerState, args: string[]): Out {
  const a = args.join(' ');
  if (a === 'rev-parse --short HEAD') return ok(out(git.shortSha));
  if (a === 'rev-parse HEAD') return ok(out(`${git.shortSha}${hashHex(git.shortSha, 33)}`));
  if (a === 'rev-parse --abbrev-ref HEAD' || a === 'branch --show-current') return ok(out(git.branch));
  if (a === 'status') return ok(out(`On branch ${git.branch}`, 'nothing to commit, working tree clean'));
  if (/^log\b/.test(a)) return ok(out(`${git.shortSha} (HEAD -> ${git.branch}) feat: api de pedidos`));
  if (a === 'branch') return ok(out(`* ${git.branch}`));
  return fail([sim(`git ${args[0] ?? ''} no está disponible en este lab; prueba git rev-parse --short HEAD.`)]);
}

const CVE_POOL = [
  ['openssl', 'CVE-2024-5535', '3.0.13-1', '3.0.14-1'],
  ['libexpat1', 'CVE-2024-45491', '2.5.0-1', '2.5.0-1+deb12u1'],
  ['zlib1g', 'CVE-2023-45853', '1:1.2.13', ''],
  ['libc6', 'CVE-2024-2961', '2.36-9', '2.36-9+deb12u7'],
  ['curl', 'CVE-2024-6197', '7.88.1-10', '7.88.1-10+deb12u6'],
  ['perl-base', 'CVE-2023-31484', '5.36.0-7', '5.36.0-7+deb12u1'],
  ['libxml2', 'CVE-2024-25062', '2.9.14', '2.9.14+dfsg-1.3'],
  ['busybox', 'CVE-2023-42366', '1.36.1-r29', '1.36.1-r30'],
];

function trivy(state: DockerState, args: string[]): Out {
  if (args[0] !== 'image' || args.length < 2) return fail(err("trivy: usage: trivy image [flags] IMAGE_NAME\nRun 'trivy image --help' for usage."), 1);
  let severities = ['UNKNOWN', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
  let exitCode = 0;
  let ref: string | undefined;
  for (let i = 1; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--severity' || a === '-s') severities = (args[++i] ?? '').toUpperCase().split(',');
    else if (a.startsWith('--severity=')) severities = a.slice(11).toUpperCase().split(',');
    else if (a === '--exit-code') exitCode = Number(args[++i]) || 0;
    else if (a.startsWith('--exit-code=')) exitCode = Number(a.slice(12)) || 0;
    else if (a === '-q' || a === '--quiet' || a === '--ignore-unfixed' || a === '--no-progress') continue;
    else if (a === '--format' || a === '-f') i++;
    else if (!a.startsWith('-')) ref = a;
  }
  if (!ref) return fail(err('trivy: image name is required'), 1);
  const img = findImage(state, ref);
  const def = img?.def ?? catalogImage(parseRef(ref).registry === 'docker.io' ? ref.replace(/^docker\.io\/(library\/)?/, '').replace(/^([^:]+)$/, '$1:latest') : ref);
  if (!def) return fail(err(`${new Date(Date.UTC(2026, 11, 3, 9, 15)).toISOString().slice(0, 19)}Z\tFATAL\tFatal error\timage scan error: scan error: unable to initialize a scan service: unable to initialize an image scan service: unable to find the specified image "${ref}"`), 1);
  const critical = def.cves.critical;
  const high = def.cves.high;
  const { registry, repo, tag } = parseRef(ref);
  const label = `${registry === 'docker.io' ? '' : ''}${repo}${tag === 'latest' ? '' : `:${tag}`}`;
  emit(state, `trivy:${label}:critical=${critical}`);
  const os = def.os === 'alpine' ? 'alpine 3.20.3' : def.os === 'ubuntu' ? 'ubuntu 24.04' : def.os === 'busybox' ? 'busybox 1.36.1' : 'debian 12.8';
  const shownCrit = severities.includes('CRITICAL') ? critical : 0;
  const shownHigh = severities.includes('HIGH') ? high : 0;
  const total = shownCrit + shownHigh;
  const parts = [severities.includes('HIGH') ? `HIGH: ${high}` : '', severities.includes('CRITICAL') ? `CRITICAL: ${critical}` : ''].filter(Boolean).join(', ');
  const lines: TermLine[] = [
    { text: '2026-12-03T09:15:00Z\tINFO\t[vuln] Vulnerability scanning is enabled', kind: 'dim' },
    { text: `2026-12-03T09:15:02Z\tINFO\tDetected OS\tfamily="${os.split(' ')[0]}" version="${os.split(' ')[1]}"`, kind: 'dim' },
    { text: `2026-12-03T09:15:02Z\tINFO\t[${os.split(' ')[0]}] Detecting vulnerabilities...\tos_version="${os.split(' ')[1]}" pkg_num=${def.os === 'alpine' ? 17 : 126}`, kind: 'dim' },
    { text: '' },
    { text: `${ref} (${os})` },
    { text: '='.repeat(`${ref} (${os})`.length) },
    { text: `Total: ${total} (${parts})`, kind: shownCrit ? 'err' : total ? 'warn' : 'ok' },
  ];
  const rows: string[][] = [];
  const seed = parseInt(hashHex(ref, 4), 16);
  const pool = CVE_POOL.filter(([lib]) => (def.os === 'alpine' ? lib === 'busybox' || lib === 'openssl' || lib === 'libexpat1' : lib !== 'busybox'));
  const add = (sev: string, n: number) => {
    for (let i = 0; i < Math.min(n, 3); i++) {
      const c = pool[(seed + i + (sev === 'HIGH' ? 3 : 0)) % pool.length]!;
      rows.push([c[0]!, c[1]!, sev, c[2]!, c[3] || '']);
    }
  };
  add('CRITICAL', shownCrit);
  add('HIGH', shownHigh);
  if (rows.length) {
    lines.push({ text: '' });
    lines.push(...out(...formatTable(['Library', 'Vulnerability', 'Severity', 'Installed Version', 'Fixed Version'], rows)));
    if (total > rows.length) lines.push({ text: `… y ${total - rows.length} más`, kind: 'dim' });
  }
  return { lines, code: exitCode && total > 0 ? exitCode : 0 };
}

const commands: Record<string, HostCmd> = {
  docker: (state, args, io) => dockerCommand(state, args, io),
  'docker-compose': (state, args) => dockerCommand(state, ['compose', ...args]),
  help: () => ok(out(...HELP)),
  clear: () => ({ lines: [], code: 0, clear: true }),
  pwd: () => ok(out('/home/dev/lab')),
  whoami: () => ok(out('dev')),
  id: () => ok(out('uid=1000(dev) gid=1000(dev) groups=1000(dev),999(docker)')),
  hostname: () => ok(out('aprendeme')),
  echo: (_s, args) => ok(out((args[0] === '-n' ? args.slice(1) : args).join(' '))),
  true: () => ok(),
  false: () => ({ lines: [], code: 1 }),
  date: () => ok(out('Thu Dec  3 09:15:00 UTC 2026')),
  uname: (_s, args) => ok(out(args.includes('-m') ? 'x86_64' : args.includes('-a') ? 'Linux aprendeme 6.10.14-linuxkit #1 SMP x86_64 GNU/Linux' : 'Linux')),
  sleep: () => ok(),
  env: () => ok(out(...Object.entries(simEnv).map(([k, v]) => `${k}=${v}`), 'PWD=/home/dev/lab')),
  history: (state) => ok(state.history.map((l, i) => ({ text: `${String(i + 1).padStart(5)}  ${l}` }))),
  ls(state, args) {
    const all = args.some((a) => /^-\w*a/.test(a));
    const long = args.some((a) => /^-\w*l/.test(a));
    const target = args.find((a) => !a.startsWith('-')) ?? '.';
    const path = normalizePath(target.replace(/^~\/lab\/?/, '').replace(/^\/home\/dev\/lab\/?/, ''));
    if (state.files[path] !== undefined) return ok(out(target));
    const entries = listDir(state.files, path)?.filter((e) => e.name !== '.keep' && (all || !e.name.startsWith('.')));
    if (!entries) return fail(err(`ls: cannot access '${target}': No such file or directory`), 2);
    if (long) return ok(out(`total ${entries.length * 4}`, ...entries.map((e) => `${e.dir ? 'drwxr-xr-x' : '-rw-r--r--'} 1 dev dev ${String(e.dir ? 4096 : (state.files[path ? `${path}/${e.name}` : e.name] ?? '').length).padStart(5)} Dec  3 09:14 ${e.name}`)));
    return ok(entries.length ? [{ text: entries.map((e) => (e.dir ? `${e.name}/` : e.name)).join('  ') }] : []);
  },
  cat(state, args, io) {
    const paths = args.filter((a) => !a.startsWith('-'));
    if (!paths.length) return ok(out(...(io.stdin ?? [])));
    const lines: TermLine[] = [];
    let code = 0;
    for (const p of paths) {
      const key = normalizePath(p.replace(/^~\/lab\/?/, '').replace(/^\/home\/dev\/lab\/?/, ''));
      const content = state.files[key];
      if (content === undefined) {
        lines.push(...err(listDir(state.files, key) ? `cat: ${p}: Is a directory` : `cat: ${p}: No such file or directory`));
        code = 1;
      } else if (content.length) lines.push(...out(content.replace(/\n$/, '')));
    }
    return { lines, code };
  },
  touch(state, args) {
    for (const p of args.filter((a) => !a.startsWith('-'))) state.files[normalizePath(p)] ??= '';
    return ok();
  },
  mkdir(state, args) {
    for (const p of args.filter((a) => !a.startsWith('-'))) state.files[`${normalizePath(p)}/.keep`] = '';
    return ok();
  },
  rm(state, args) {
    for (const p of args.filter((a) => !a.startsWith('-'))) {
      const key = normalizePath(p);
      if (state.files[key] === undefined) {
        if (!args.some((a) => /^-\w*f/.test(a))) return fail(err(`rm: cannot remove '${p}': No such file or directory`));
        continue;
      }
      delete state.files[key];
    }
    return ok();
  },
  curl: (state, args) => curl(state, args),
  wget: () => fail([sim('usa curl en el host.')]),
  git: (state, args) => gitCmd(state, args),
  trivy: (state, args) => trivy(state, args),
  cd: (_s, args) => (args[0] && !['.', '~/lab', '/home/dev/lab', '~'].includes(args[0]) ? fail([sim('en este lab trabajas siempre en ~/lab.')]) : ok()),
  exit: () => ok([sim('ya estás en la terminal del host; exit solo sale de un contenedor.')]),
  nano: () => fail([sim('edita los ficheros en el editor del lab.')]),
  vim: () => fail([sim('edita los ficheros en el editor del lab.')]),
  vi: () => fail([sim('edita los ficheros en el editor del lab.')]),
  sudo: (state, args, io) => (args.length ? run(state, args, io) : fail(err('usage: sudo command'))),
  kubectl: () => fail([sim('kubectl no está disponible en este lab.')]),
  podman: () => fail([sim('podman no está disponible en este lab; usa docker.')]),
  ping: () => fail([sim('haz ping desde dentro de un contenedor: docker exec <nombre> ping …')]),
  node: () => fail([sim('node no está instalado en el host; ejecútalo dentro de un contenedor.')]),
  npm: () => fail([sim('npm no está instalado en el host; usa una imagen de node.')]),
  python3: () => fail([sim('python3 no está instalado en el host; usa una imagen de python.')]),
  grep(_s, args, io) {
    const pattern = args.find((a) => !a.startsWith('-'));
    if (!pattern) return fail(err('Usage: grep [OPTION]... PATTERNS [FILE]...'), 2);
    const insensitive = args.includes('-i');
    const lines = (io.stdin ?? []).filter((l) => (insensitive ? l.toLowerCase().includes(pattern.toLowerCase()) : l.includes(pattern)));
    return { lines: out(...lines).filter((l) => l.text !== '' || lines.length), code: lines.length ? 0 : 1 };
  },
  head: (_s, args, io) => ok(out(...(io.stdin ?? []).slice(0, Number(args[args.indexOf('-n') + 1]) || 10))),
  tail: (_s, args, io) => ok(out(...(io.stdin ?? []).slice(-(Number(args[args.indexOf('-n') + 1]) || 10)))),
  wc: (_s, args, io) => ok(out(args.includes('-l') ? String((io.stdin ?? []).length) : `${(io.stdin ?? []).length}`)),
};

function run(state: DockerState, argv: string[], io: Io): Out {
  const [cmd, ...args] = argv;
  if (!cmd) return ok();
  const fn = commands[cmd];
  if (!fn) return fail(err(`bash: ${cmd}: command not found`), 127);
  return fn(state, args, io);
}

/** Ejecuta una línea en el host (con `&&`, `|`, `>` y `$(…)`). */
export function runHostLine(state: DockerState, line: string): Out {
  let chain;
  try {
    chain = parseLine(line, {
      env: (n) => (n === 'PWD' ? '/home/dev/lab' : simEnv[n]),
      subst: (inner) => runHostLine(state, inner).lines.filter((l) => l.kind !== 'err').map((l) => l.text).join('\n'),
    });
  } catch (e) {
    if (e instanceof ShellSyntaxError) return fail(err(e.message), 2);
    throw e;
  }
  const lines: TermLine[] = [];
  let code = 0;
  let clear = false;
  for (const link of chain) {
    if ((link.op === '&&' && code !== 0) || (link.op === '||' && code === 0)) continue;
    let stdin: string[] | undefined;
    for (let i = 0; i < link.pipeline.length; i++) {
      const cmd = link.pipeline[i]!;
      const res = run(state, cmd.argv, stdin ? { stdin } : {});
      code = res.code;
      if (res.clear) {
        clear = true;
        lines.length = 0;
      }
      const outLines = res.lines.filter((l) => l.kind !== 'err');
      if (i === link.pipeline.length - 1 && !cmd.redirect) {
        lines.push(...res.lines);
        continue;
      }
      lines.push(...res.lines.filter((l) => l.kind === 'err'));
      if (cmd.redirect) {
        const key = normalizePath(cmd.redirect.target.replace(/^~\/lab\/?/, ''));
        const text = outLines.map((l) => l.text).join('\n') + (outLines.length ? '\n' : '');
        state.files[key] = cmd.redirect.op === '>>' ? (state.files[key] ?? '') + text : text;
        stdin = [];
      } else stdin = outLines.map((l) => l.text);
    }
  }
  return { lines, code, ...(clear ? { clear } : {}) };
}

export const hostCommands = Object.keys(commands);
