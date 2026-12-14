/** Comandos dentro de un contenedor (`exec`, `run -it`) y `curl`, que comparte lógica con la shell del host. */
import { listDir, parseLine, ShellSyntaxError, type TermLine } from '@core/sim';
import { findImage, type ImageDef } from '../data';
import { setCommandRunner } from '../kubelet';
import { dnsAllowed, identity } from '../security';
import { lookup, parseUrl, requestFromPod, type Response, type Url } from '../net';
import { emit, EPOCH, errLines, fail, find, ok, out, sim, simFail, type ContainerRt, type K8sState, type Obj, type Out } from '../state';
import { absolute, containerFiles, inheritedFrom, isDir, mountPoints, removeFile, specOf, writeFile } from '../volumes';

// ------------------------------------------------------------------ curl

const STATUS: Record<number, string> = { 200: 'OK', 302: 'Found', 403: 'Forbidden', 404: 'Not Found', 500: 'Internal Server Error', 503: 'Service Unavailable', 504: 'Gateway Timeout' };

/** `curl` desde `origin` (el host o un Pod). `request` decide qué se alcanza desde ahí. */
export function curl(s: K8sState, args: string[], origin: string, request: (u: Url) => Response): Out {
  const valued = ['-o', '-X', '-H', '-d', '-m', '-w', '--max-time', '--connect-timeout', '--header', '--request', '--data', '--output'];
  const target = args.find((a, i) => !a.startsWith('-') && !valued.includes(args[i - 1] ?? ''));
  if (!target) return fail("curl: try 'curl --help' for more information", 2);
  const url = parseUrl(target);
  if (!url) return fail('curl: (3) URL rejected: Malformed input to a URL function', 3);
  const has = (short: string, long: string) => args.some((a) => a === long || (/^-[a-zA-Z]+$/.test(a) && a.includes(short)));
  const headers = Object.fromEntries(args.flatMap((a, i) => (['-H', '--header'].includes(args[i - 1] ?? '') ? [a] : [])).map((h) => [h.slice(0, h.indexOf(':')).trim().toLowerCase(), h.slice(h.indexOf(':') + 1).trim()]));
  url.headers = headers;
  if (headers.host) url.vhost = headers.host;
  const label = `${origin}>${url.vhost ?? url.host}${url.port === 80 ? '' : `:${url.port}`}${url.path === '/' ? '' : url.path}`;
  s.hits++;
  let r = request(url);
  // `-L` sigue la redirección.
  if (r.ok && r.location && has('L', '--location')) r = request({ ...url, ...parseUrl(r.location)! });
  if (r.ok && url.scheme === 'https' && url.port !== 80 && !has('k', '--insecure')) {
    emit(s, `curl:${label}:cert`);
    return fail('curl: (60) SSL certificate problem: self-signed certificate\nMore details here: https://curl.se/docs/sslcerts.html', 60);
  }
  if (!r.ok) {
    emit(s, `curl:${label}:${r.error}`);
    if (r.error === 'resolve') return fail(`curl: (6) Could not resolve host: ${url.host}`, 6);
    if (r.error === 'refused') return fail(`curl: (7) Failed to connect to ${url.host} port ${url.port} after 2 ms: Connection refused`, 7);
    if (r.error === 'empty') return fail('curl: (52) Empty reply from server', 52);
    return fail(`curl: (28) Failed to connect to ${url.host} port ${url.port} after 130452 ms: Connection timed out`, 28);
  }
  emit(s, `curl:${label}:${r.code}`);
  if (has('f', '--fail') && r.code >= 400) return fail(`curl: (22) The requested URL returned error: ${r.code}`, 22);
  const head = [`HTTP/1.1 ${r.code} ${STATUS[r.code] ?? ''}`.trim(), `Content-Type: ${r.body.startsWith('{') ? 'application/json' : 'text/html'}`, `Content-Length: ${r.body.length}`, ...(r.location ? [`Location: ${r.location}`] : []), ''];
  if (has('I', '--head')) return ok(...head);
  if (args.includes('-w') || has('o', '--output')) {
    const fmt = args[args.indexOf('-w') + 1] ?? '';
    return ok(...(args.includes('-w') ? [fmt.replace('%{http_code}', String(r.code)).replace(/\\n/g, '')] : []));
  }
  return ok(...(has('i', '--include') ? head : []), r.body);
}

// ------------------------------------------------------------------ ficheros

interface Ctx {
  s: K8sState;
  pod: Obj;
  c: ContainerRt;
  img: ImageDef;
}

const allFiles = ({ s, pod, c }: Ctx): Record<string, string> => containerFiles(s, pod, c);

// ------------------------------------------------------------------ comandos

type Cmd = (ctx: Ctx, args: string[], stdin: string[] | undefined) => Out;
const shellName = (c: Ctx) => (c.img.shell === 'bash' ? 'bash' : '/bin/sh');

const USERS: Record<number, string> = { 0: 'root', 999: 'postgres', 100: 'curl_user' };
const who = ({ pod, c, img }: Ctx) => identity(pod.spec, specOf(pod, c), img);
const uidOf = (ctx: Ctx): number => who(ctx).uid;
const groupText = (g: number): string => `${g}${USERS[g] ? `(${USERS[g]})` : ''}`;

const commands: Record<string, Cmd> = {
  ls(ctx, args) {
    const target = args.find((a) => !a.startsWith('-')) ?? '/';
    const path = absolute(target);
    const files = allFiles(ctx);
    if (files[path] !== undefined) return ok(target);
    if (!isDir(ctx.s, ctx.pod, ctx.c, path)) return fail(`ls: ${target}: No such file or directory`, 1);
    const base = path === '/' ? ['bin', 'dev', 'etc', 'home', 'proc', 'root', 'tmp', 'usr', 'var', ...mountPoints(ctx.s, ctx.pod, ctx.c).map((p) => p.split('/')[1]!)] : [];
    return ok(...[...new Set([...base, ...(listDir(files, path) ?? []).map((e) => e.name)])].sort());
  },
  cat({ s, pod, ...rest }, args, stdin) {
    const ctx = { s, pod, ...rest };
    if (!args.length) return ok(...(stdin ?? []));
    const lines: TermLine[] = [];
    let code = 0;
    for (const a of args) {
      const path = absolute(a);
      const text = allFiles(ctx)[path];
      emit(s, `fs-read:${pod.metadata.name}:${path}:${text === undefined ? 'miss' : 'ok'}`);
      if (text === undefined) {
        lines.push(...errLines(`cat: can't open '${a}': No such file or directory`));
        code = 1;
        continue;
      }
      const claim = inheritedFrom(s, pod, ctx.c, path);
      if (claim) emit(s, `persisted:${claim}:${path}`);
      if (text) lines.push(...out(text.replace(/\n$/, '')));
    }
    return { lines, code };
  },
  touch(ctx, args) {
    const errors = args.filter((a) => !a.startsWith('-')).map((a) => [a, write(ctx, absolute(a), '', true)]).filter(([, e]) => e);
    return errors.length ? fail(errors.map(([a, e]) => `touch: ${a}: ${e === 'nonexistent directory' ? 'No such file or directory' : e}`).join('\n')) : ok();
  },
  mkdir({ c }, args) {
    c.dirs.push(...args.filter((a) => !a.startsWith('-')).map(absolute));
    return ok();
  },
  rm(ctx, args) {
    const errors: string[] = [];
    for (const a of args.filter((x) => !x.startsWith('-'))) {
      // `rm /datos/*` y `rm -r carpeta`.
      const dir = absolute(a.replace(/\/\*$/, ''));
      const many = a.endsWith('/*') || args.some((x) => /^-\w*r/i.test(x)) ? Object.keys(allFiles(ctx)).filter((f) => f.startsWith(`${dir}/`)) : [];
      for (const f of many.length ? many : [absolute(a)]) {
        const e = removeFile(ctx.s, ctx.pod, ctx.c, f);
        if (e && !args.some((x) => /^-\w*f/.test(x))) errors.push(`rm: can't remove '${a}': ${e}`);
      }
    }
    return errors.length ? fail(errors.join('\n')) : ok();
  },
  df: ({ s, pod, c }) => ok('Filesystem           Use% Mounted on', 'overlay               21% /', ...mountPoints(s, pod, c).map((p) => `/dev/vda1              21% ${p}`)),
  echo: (_c, args) => ok((args[0] === '-n' ? args.slice(1) : args).join(' ')),
  env: ({ s, pod, c }) => ok('PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', `HOSTNAME=${pod.metadata.name}`, ...Object.entries(c.env).map(([k, v]) => `${k}=${v}`), ...(find(s, 'Service', 'default', 'kubernetes') ? [`KUBERNETES_SERVICE_HOST=${s.cluster.net.service}.0.1`, 'KUBERNETES_SERVICE_PORT=443'] : [])),
  printenv: ({ c }, args) => (args[0] ? (c.env[args[0]] === undefined ? { lines: [], code: 1 } : ok(c.env[args[0]]!)) : ok(...Object.entries(c.env).map(([k, v]) => `${k}=${v}`))),
  id: (ctx) => ok(`uid=${uidOf(ctx)}(${USERS[uidOf(ctx)] ?? uidOf(ctx)}) gid=${groupText(who(ctx).gid)} groups=${who(ctx).groups.map(groupText).join(',')}`),
  whoami: (ctx) => ok(USERS[uidOf(ctx)] ?? String(uidOf(ctx))),
  hostname: ({ pod }) => ok(pod.metadata.name),
  pwd: () => ok('/'),
  date({ s }) {
    const [, day, month, year, time] = /^(\w+, \d+) (\w+) (\d+) ([\d:]+)/.exec(new Date(EPOCH + s.clock * 1000).toUTCString())!;
    const [week, n] = day!.split(', ');
    return ok(`${week} ${month} ${n} ${time} UTC ${year}`);
  },
  true: () => ok(),
  false: () => ({ lines: [], code: 1 }),
  sleep: () => ok(),
  test: (ctx, args) => ({ lines: [], code: (args[0] === '-d' ? isDir(ctx.s, ctx.pod, ctx.c, absolute(args[1] ?? '')) : ['-f', '-e'].includes(args[0] ?? '') && allFiles(ctx)[absolute(args[1] ?? '')] !== undefined) ? 0 : 1 }),
  ps: ({ img }) => ok('PID   USER     COMMAND', `    1 ${USERS[img.uid] ?? 'app'}     ${img.ref.split('/').pop()!.split(':')[0]}`),
  grep(_c, args, stdin) {
    const pattern = args.find((a) => !a.startsWith('-')) ?? '';
    const hit = (stdin ?? []).filter((l) => (args.includes('-i') ? l.toLowerCase().includes(pattern.toLowerCase()) : l.includes(pattern)));
    return { lines: out(...hit), code: hit.length ? 0 : 1 };
  },
  curl: ({ s, pod }, args) => curl(s, args, pod.metadata.name, (u) => requestFromPod(s, u, pod.metadata.namespace!, pod)),
  wget({ s, pod }, args) {
    const target = args.find((a) => !a.startsWith('-') && a !== '-') ?? '';
    const url = parseUrl(target);
    if (!url) return fail(`wget: not an http or ftp url: ${target}`);
    const r = requestFromPod(s, url, pod.metadata.namespace!, pod);
    emit(s, `curl:${pod.metadata.name}>${url.host}${url.port === 80 ? '' : `:${url.port}`}:${r.ok ? r.code : r.error}`);
    if (!r.ok) return fail(r.error === 'resolve' ? `wget: bad address '${url.host}'` : r.error === 'timeout' ? 'wget: download timed out' : r.error === 'empty' ? 'wget: error getting response' : `wget: can't connect to remote host (${url.host}): Connection refused`);
    return r.code >= 400 ? fail(`wget: server returned error: HTTP/1.1 ${r.code} ${STATUS[r.code]}`) : ok(`Connecting to ${url.host}:${url.port}`, ...(args.some((a) => a.includes('O')) ? [r.body] : ['saving to \'index.html\'', "'index.html' saved"]));
  },
  nslookup({ s, pod }, args) {
    const host = args.find((a) => !a.startsWith('-')) ?? '';
    if (!dnsAllowed(s, pod)) {
      emit(s, `dns:${pod.metadata.name}>${host}:timeout`);
      return fail(';; connection timed out; no servers could be reached');
    }
    const hit = lookup(s, host, pod.metadata.namespace!);
    emit(s, `dns:${pod.metadata.name}>${host}:${hit ? 'ok' : 'fail'}`);
    const dns = `${s.cluster.net.service}.0.10`;
    const server = [`Server:\t\t${dns}`, `Address:\t${dns}:53`, ''];
    if (!hit) return { lines: [...out(...server), ...errLines(`** server can't find ${host.includes('.') ? host : `${host}.${pod.metadata.namespace}.svc.cluster.local`}: NXDOMAIN`)], code: 1 };
    return ok(...server, ...hit.ips.flatMap((ip) => [`Name:\t${hit.name}`, `Address: ${ip}`]));
  },
  nc({ s, pod }, args) {
    const [host, port] = args.filter((a) => !a.startsWith('-'));
    if (!host || !port) return fail('usage: nc -zv HOST PORT');
    const r = requestFromPod(s, { scheme: 'http', host, port: Number(port), path: '/' }, pod.metadata.namespace!, pod);
    const open = r.ok || r.error === 'empty';
    emit(s, `nc:${pod.metadata.name}>${host}:${port}:${open ? 'ok' : !r.ok && r.error === 'refused' ? 'refused' : !r.ok && r.error === 'resolve' ? 'resolve' : 'timeout'}`);
    if (open) return ok(`Connection to ${host} ${port} port [tcp/*] succeeded!`);
    return fail(!r.ok && r.error === 'resolve' ? `nc: bad address '${host}'` : `nc: connect to ${host} port ${port} (tcp) ${!r.ok && r.error === 'timeout' ? 'timed out: Operation in progress' : 'failed: Connection refused'}`);
  },
  psql: () => simFail('psql no está disponible en este lab.'),
  'redis-cli': () => simFail('redis-cli no está disponible en este lab. Para probar el disco, usa ficheros de /data.'),
};
const TOOLS = ['curl', 'wget', 'nslookup', 'nc', 'psql', 'redis-cli'];

/** Escribe un fichero y lo cuenta al motor de checks. */
function write({ s, pod, c }: Ctx, path: string, text: string, append: boolean): string | undefined {
  const error = writeFile(s, pod, c, path, text, append);
  if (!error) emit(s, `fs-write:${pod.metadata.name}:${path}`);
  return error;
}

export function execArgv(ctx: Ctx, argv: string[], stdin?: string[]): Out {
  const [cmd, ...args] = argv;
  if (!cmd) return ok();
  const name = cmd.replace(/^(\/usr)?\/bin\//, '');
  if ((name === 'sh' || name === 'bash') && ctx.img.shell) {
    if (args[0] === '-c') return execLine(ctx, args[1] ?? '');
    return ok();
  }
  const fn = commands[name];
  if (!fn || (TOOLS.includes(name) && !ctx.img.tools.includes(name))) return fail(`${shellName(ctx)}: ${cmd}: not found`, 127);
  return fn(ctx, args, stdin);
}

/** Línea escrita en una shell abierta dentro del contenedor. */
export function execLine(ctx: Ctx, line: string): Out {
  let chain;
  try {
    chain = parseLine(line, { env: (n) => (n === 'HOSTNAME' ? ctx.pod.metadata.name : ctx.c.env[n]), subst: (inner) => execLine(ctx, inner).lines.filter((l) => l.kind !== 'err').map((l) => l.text).join('\n') });
  } catch (e) {
    if (e instanceof ShellSyntaxError) return fail(e.message.replace(/^bash/, 'sh'), 2);
    throw e;
  }
  const lines: TermLine[] = [];
  let code = 0;
  for (const link of chain) {
    if ((link.op === '&&' && code) || (link.op === '||' && !code)) continue;
    let stdin: string[] | undefined;
    link.pipeline.forEach((cmd, i) => {
      if (cmd.argv[0] === 'exit') {
        code = Number(cmd.argv[1] ?? 0);
        return;
      }
      const r = execArgv(ctx, cmd.argv, stdin);
      code = r.code;
      const good = r.lines.filter((l) => l.kind !== 'err');
      if (cmd.redirect) {
        lines.push(...r.lines.filter((l) => l.kind === 'err'));
        const path = absolute(cmd.redirect.target);
        const error = path === '/dev/null' ? undefined : write(ctx, path, good.map((l) => `${l.text}\n`).join(''), cmd.redirect.op === '>>');
        if (error) {
          lines.push(...errLines(`${shellName(ctx)}: can't create ${cmd.redirect.target}: ${error}`));
          code = 1;
        }
      } else if (i === link.pipeline.length - 1) lines.push(...r.lines);
      else {
        lines.push(...r.lines.filter((l) => l.kind === 'err'));
        stdin = good.map((l) => l.text);
      }
    });
  }
  return { lines, code };
}

export function contextFor(s: K8sState, pod: Obj, c: ContainerRt): Ctx {
  return { s, pod, c, img: findImage(specOf(pod, c).image)! };
}

// Los comandos cortos de un Pod (`command: [...]`) usan la misma shell.
setCommandRunner((s, pod, c, argv) => {
  const r = execArgv(contextFor(s, pod, c), argv);
  return { logs: r.lines.map((l) => l.text), code: r.code };
});

/** Prompt de la shell abierta con `exec -it`. */
export function sessionPrompt(ctx: Ctx): string {
  return ctx.img.shell === 'bash' && uidOf(ctx) === 0 ? `root@${ctx.pod.metadata.name}:/# ` : uidOf(ctx) === 0 ? '/ # ' : '/ $ ';
}
export const leaveHint = sim('estás dentro del contenedor; escribe exit para volver.');
