/** `docker build` y `docker buildx build` (docker-spec §4.8): parser de Dockerfile, contexto, caché y salida BuildKit. */
import { globToRegExp, hashHex, nextInt, normalizePath, type TermLine } from '@core/sim';
import { buildCosts, contextSizes, type ImageDef, type Layer } from '../data';
import { addImage, fullRef, remoteDef } from '../runtime';
import type { DockerState, Image } from '../state';
import { emit, err, findImage, normRef, warn } from '../util';


const INSTRUCTIONS = new Set([
  'FROM', 'RUN', 'CMD', 'LABEL', 'EXPOSE', 'ENV', 'ADD', 'COPY', 'ENTRYPOINT', 'VOLUME', 'USER', 'WORKDIR', 'ARG', 'ONBUILD', 'STOPSIGNAL', 'HEALTHCHECK', 'SHELL', 'MAINTAINER',
]);

interface Instruction {
  keyword: string;
  args: string;
  /** Texto original (una línea, sin continuaciones). */
  text: string;
  line: number;
}

export class BuildError extends Error {}

export function parseDockerfile(src: string): Instruction[] {
  const out: Instruction[] = [];
  const lines = src.replace(/\r\n/g, '\n').split('\n');
  let buf = '';
  let start = 0;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    const trimmed = raw.trim();
    if (!buf && (trimmed === '' || trimmed.startsWith('#'))) continue;
    if (buf && trimmed.startsWith('#')) continue;
    if (!buf) start = i + 1;
    if (/\\\s*$/.test(raw)) {
      buf += `${raw.replace(/\\\s*$/, '').trim()} `;
      continue;
    }
    buf += trimmed;
    const m = /^(\S+)\s*(.*)$/.exec(buf.trim());
    buf = '';
    if (!m) continue;
    const keyword = m[1]!.toUpperCase();
    if (!INSTRUCTIONS.has(keyword)) throw new BuildError(`dockerfile parse error on line ${start}: unknown instruction: ${m[1]}`);
    out.push({ keyword, args: m[2]!.trim(), text: `${keyword} ${m[2]!.trim()}`.trim(), line: start });
  }
  if (buf.trim()) throw new BuildError(`dockerfile parse error on line ${start}: unexpected end of file`);
  return out;
}

/** Sustituye `$VAR` y `${VAR}` (con `${VAR:-def}`). */
function subst(s: string, vars: Record<string, string | undefined>): string {
  return s.replace(/\$\{(\w+)(?::-([^}]*))?\}|\$(\w+)/g, (_, a: string | undefined, def: string | undefined, b: string | undefined) => {
    const v = vars[(a ?? b)!];
    return v !== undefined && v !== '' ? v : (def ?? '');
  });
}

function parseExecForm(args: string): string[] | undefined {
  if (!args.startsWith('[')) return undefined;
  try {
    const v = JSON.parse(args) as unknown;
    return Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : undefined;
  } catch {
    return undefined;
  }
}

function parseKeyValues(args: string): [string, string][] {
  const pairs: [string, string][] = [];
  if (!args.includes('=')) {
    const [k, ...rest] = args.split(/\s+/);
    if (k) pairs.push([k, rest.join(' ')]);
    return pairs;
  }
  const re = /(\w+)=("(?:[^"\\]|\\.)*"|'[^']*'|\S*)/g;
  let m;
  while ((m = re.exec(args))) pairs.push([m[1]!, m[2]!.replace(/^["']|["']$/g, '')]);
  return pairs;
}

// ---------------------------------------------------------------- contexto y .dockerignore

export function dockerignore(files: Record<string, string>, dir: string): (path: string) => boolean {
  const src = files[dir ? `${dir}/.dockerignore` : '.dockerignore'] ?? '';
  const rules = src
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => {
      const neg = l.startsWith('!');
      const pat = normalizePath((neg ? l.slice(1) : l).replace(/^\//, '').replace(/\/$/, ''));
      return { neg, re: globToRegExp(pat) };
    });
  return (path: string) => {
    const parts = path.split('/');
    let ignored = false;
    for (const r of rules) {
      for (let i = 1; i <= parts.length; i++) {
        if (r.re.test(parts.slice(0, i).join('/'))) {
          ignored = !r.neg;
          break;
        }
      }
    }
    return ignored;
  };
}

interface Context {
  files: Record<string, string>;
  ignored: string[];
  sizeMB: number;
}

function loadContext(state: DockerState, dir: string, dockerfilePath: string): Context {
  const prefix = dir ? `${dir}/` : '';
  const isIgnored = dockerignore(state.files, dir);
  const files: Record<string, string> = {};
  const ignored: string[] = [];
  for (const [p, content] of Object.entries(state.files)) {
    if (!p.startsWith(prefix)) continue;
    const rel = p.slice(prefix.length);
    if (isIgnored(rel) && rel !== dockerfilePath) ignored.push(rel);
    else files[rel] = content;
  }
  const tops = new Set(Object.keys(files).map((p) => p.split('/')[0]!));
  let sizeMB = contextSizes.default ?? 0.02;
  for (const t of tops) sizeMB += contextSizes[t] ?? 0;
  return { files, ignored, sizeMB };
}

const fmtBytes = (mb: number) => (mb >= 1 ? `${mb.toFixed(2)}MB` : `${Math.max(2, Math.round(mb * 1e6))}B`.replace(/^(\d+)(\d{3})B$/, (_, a: string, b: string) => `${a}.${b.slice(0, 2)}kB`));

// ---------------------------------------------------------------- build

export interface BuildOptions {
  context: string;
  file?: string;
  tags: string[];
  buildArgs: Record<string, string>;
  noCache: boolean;
  secrets: Record<string, string>;
  target?: string;
  platform?: string;
  /** buildx con varias plataformas: no carga la imagen local salvo `--load`. */
  load: boolean;
  /** Builder de buildx activo (`docker-container`), para la cabecera de la salida. */
  builder?: string;
}

export interface BuildResult {
  lines: TermLine[];
  code: number;
  def?: ImageDef;
  image?: Image;
}

interface StageState {
  name: string;
  index: number;
  baseRef: string;
  baseDef: ImageDef;
  files: Record<string, string>;
  env: Record<string, string>;
  args: Record<string, string>;
  workdir: string;
  user: string;
  cmd: string[];
  entrypoint: string[];
  cmdSet: boolean;
  shellForm: boolean;
  expose: number[];
  layers: Layer[];
  sizeMB: number;
  groupWritable: string[];
  cacheKey: string;
}

/** Ficheros que deja un `RUN` (simulado): binarios de `go build -o`, `mkdir`, `echo > fichero`, `node_modules`… */
function applyRun(st: StageState, cmd: string): void {
  const abs = (p: string) => (p.startsWith('/') ? normalizePath(p) : normalizePath(`${st.workdir}/${p}`));
  for (const m of cmd.matchAll(/go build\b[^&;|]*?-o\s+(\S+)/g)) st.files[abs(m[1]!)] = '\u007fELF (binario simulado)';
  for (const m of cmd.matchAll(/mkdir\s+(?:-p\s+)?([^&;|]+)/g)) for (const d of m[1]!.trim().split(/\s+/)) if (!d.startsWith('-')) st.files[`${abs(d)}/.`] = '';
  for (const m of cmd.matchAll(/>\s*(\S+)/g)) if (!m[1]!.startsWith('&') && m[1] !== '/dev/null') st.files[abs(m[1]!)] = '';
  for (const m of cmd.matchAll(/\brm\s+(?:-\w+\s+)*([^&;|]+)/g)) for (const f of m[1]!.trim().split(/\s+/)) delete st.files[abs(f)];
  if (/npm (ci|install)/.test(cmd)) st.files[abs('node_modules/.package-lock.json')] = '{}';
  const chgrp = [...cmd.matchAll(/chgrp\s+-R\s+0\s+(\S+)/g)].map((m) => abs(m[1]!));
  const chmod = [...cmd.matchAll(/chmod\s+-R\s+g=u\s+(\S+)/g)].map((m) => abs(m[1]!));
  for (const p of chgrp) if (chmod.includes(p) && !st.groupWritable.includes(p)) st.groupWritable.push(p);
}

function costOf(text: string, ctx: Context): number {
  for (const c of buildCosts) {
    if (c.match.test(text)) return c.sizeMB === 'context' ? ctx.sizeMB : c.sizeMB;
  }
  return 0;
}

function copySources(srcs: string[], from: Record<string, string>, fromCtx: boolean): { files: [string, string][]; missing?: string } {
  const result: [string, string][] = [];
  for (const raw of srcs) {
    if (fromCtx && (raw.startsWith('../') || raw === '..')) return { files: [], missing: raw };
    const src = normalizePath(fromCtx ? raw.replace(/^\//, '') : raw);
    const keys = Object.keys(from);
    if (src === '' || src === '.' || src === '/') {
      for (const k of keys) result.push([k.replace(/^\//, ''), from[k]!]);
      continue;
    }
    if (/[*?]/.test(src)) {
      const re = globToRegExp(src);
      const matches = keys.filter((k) => re.test(k));
      if (!matches.length) return { files: [], missing: raw };
      for (const k of matches) result.push([k.split('/').pop()!, from[k]!]);
      continue;
    }
    if (from[src] !== undefined) {
      result.push([src.split('/').pop()!, from[src]!]);
      continue;
    }
    const under = keys.filter((k) => k.startsWith(`${src}/`));
    if (!under.length) return { files: [], missing: raw };
    for (const k of under) result.push([k.slice(src.length + 1), from[k]!]);
  }
  return { files: result };
}

export function runBuild(state: DockerState, o: BuildOptions): BuildResult {
  const dir = o.context === '.' || o.context === './' ? '' : normalizePath(o.context.replace(/^\.\//, ''));
  const dfPath = o.file ? normalizePath(o.file.replace(/^\.\//, '')) : dir ? `${dir}/Dockerfile` : 'Dockerfile';
  const dfName = o.file ?? 'Dockerfile';
  const src = state.files[dfPath];
  const fail = (msg: string, pre: TermLine[] = []): BuildResult => ({ lines: [...pre, ...err(`ERROR: failed to solve: ${msg}`)], code: 1 });
  if (dir && !Object.keys(state.files).some((p) => p.startsWith(`${dir}/`))) {
    return { lines: err(`ERROR: unable to prepare context: path "${o.context}" not found`), code: 1 };
  }
  if (src === undefined) return fail(`failed to read dockerfile: open ${dfName}: no such file or directory`);

  let instructions: Instruction[];
  try {
    instructions = parseDockerfile(src);
  } catch (e) {
    if (e instanceof BuildError) return fail(e.message);
    throw e;
  }
  if (!instructions.length) return fail('the Dockerfile cannot be empty');
  if (instructions[0]!.keyword !== 'FROM' && instructions.findIndex((i) => i.keyword === 'FROM') < 0) {
    return fail(`dockerfile parse error on line ${instructions[0]!.line}: no build stage in current context`);
  }

  const ctx = loadContext(state, dir, dfPath);
  const warnings: string[] = [];
  const globalArgs: Record<string, string> = {};
  const stages: { name: string; from: Instruction; body: Instruction[] }[] = [];
  for (const ins of instructions) {
    if (ins.keyword === 'FROM') {
      const m = /^(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+(\S+))?$/i.exec(ins.args);
      if (!m) return fail(`dockerfile parse error on line ${ins.line}: FROM requires either one or three arguments`);
      stages.push({ name: m[2]?.toLowerCase() ?? `stage-${stages.length}`, from: ins, body: [] });
    } else if (!stages.length) {
      if (ins.keyword !== 'ARG') return fail(`dockerfile parse error on line ${ins.line}: no build stage in current context`);
      for (const [k, v] of parseKeyValues(ins.args)) globalArgs[k] = o.buildArgs[k] ?? v;
      if (/TOKEN|PASSWORD|SECRET|KEY/i.test(ins.args)) warnings.push(`SecretsUsedInArgOrEnv: Do not use ARG or ENV instructions for sensitive data (ARG "${ins.args.split('=')[0]}") (line ${ins.line})`);
    } else stages[stages.length - 1]!.body.push(ins);
  }

  let targetIdx = stages.length - 1;
  if (o.target) {
    targetIdx = stages.findIndex((s) => s.name === o.target!.toLowerCase());
    if (targetIdx < 0) return fail(`target stage "${o.target}" could not be found`);
  }

  // Etapas necesarias para la final (FROM <etapa> y COPY --from=<etapa>).
  const needed = new Set<number>();
  const visit = (i: number) => {
    if (needed.has(i)) return;
    needed.add(i);
    const s = stages[i]!;
    const deps = [subst(/^(?:--platform=\S+\s+)?(\S+)/.exec(s.from.args)![1]!, globalArgs).toLowerCase(), ...s.body.flatMap((b) => [/--from=(\S+)/.exec(b.args)?.[1]?.toLowerCase() ?? ''])];
    for (const d of deps) {
      const j = stages.findIndex((x, k) => k < i && (x.name === d || String(k) === d));
      if (j >= 0) visit(j);
    }
  };
  visit(targetIdx);

  const built: StageState[] = [];
  const steps: { label: string; text: string; cached: boolean; time: string }[] = [];
  const metadata = new Set<string>();
  const secretIdsUsed: string[] = [];

  for (let i = 0; i <= targetIdx; i++) {
    if (!needed.has(i)) continue;
    const stage = stages[i]!;
    const baseRaw = subst(/^(?:--platform=\S+\s+)?(\S+)/.exec(stage.from.args)![1]!, globalArgs);
    const prev = built.find((b) => b.name === baseRaw.toLowerCase());
    let st: StageState;
    const total = 1 + stage.body.filter((b) => ['RUN', 'COPY', 'ADD', 'WORKDIR'].includes(b.keyword)).length;
    const label = (n: number) => (stages.length > 1 ? `[${stage.name} ${n}/${total}]` : `[${n}/${total}]`);
    if (prev) {
      st = { ...prev, name: stage.name, index: i, files: { ...prev.files }, env: { ...prev.env }, args: {}, layers: [...prev.layers], expose: [...prev.expose], groupWritable: [...prev.groupWritable] };
      steps.push({ label: label(1), text: `FROM ${baseRaw}`, cached: true, time: '0.0s' });
    } else {
      if (!baseRaw || /\$/.test(baseRaw)) return fail(`failed to parse stage name "${baseRaw}": invalid reference format`);
      const n = normRef(baseRaw);
      const local = findImage(state, n);
      const remote = local ? { def: local.def } : remoteDef(state, n);
      if (!remote) {
        return fail(`${baseRaw}: failed to resolve source metadata for ${fullRef(n)}: ${fullRef(n)}: not found`, [{ text: '[+] Building 1.4s (3/3) FINISHED' }, { text: ` => ERROR [internal] load metadata for ${fullRef(n)}` }]);
      }
      metadata.add(fullRef(n));
      const def = remote.def;
      st = {
        name: stage.name,
        index: i,
        baseRef: n,
        baseDef: def,
        files: { ...def.files },
        env: Object.fromEntries(def.env.map((kv) => [kv.split('=')[0]!, kv.slice(kv.indexOf('=') + 1)])),
        args: {},
        workdir: def.workdir ?? '/',
        user: def.user,
        cmd: def.cmd,
        entrypoint: def.entrypoint,
        cmdSet: false,
        shellForm: false,
        expose: [...def.expose],
        layers: [...def.layers],
        sizeMB: def.sizeMB,
        groupWritable: [...def.groupWritable],
        cacheKey: `FROM ${n}@${local?.id ?? def.ref}`,
      };
      steps.push({ label: label(1), text: `FROM ${fullRef(n)}@sha256:${hashHex(n, 12)}…`, cached: false, time: `${(nextInt(state.rng, 4, 30) / 10).toFixed(1)}s` });
    }
    st.cacheKey = hashHex(`${st.cacheKey}|${i}`, 16);

    let n = 1;
    for (const ins of stage.body) {
      if (['RUN', 'COPY', 'ADD', 'WORKDIR'].includes(ins.keyword)) n++;
      const vars = { ...st.args, ...st.env };
      const args = ins.keyword === 'RUN' ? ins.args : subst(ins.args, vars);
      let contentHash = '';
      const layerCreatedBy = (t: string) => t;
      switch (ins.keyword) {
        case 'ARG': {
          for (const [k, v] of parseKeyValues(args)) st.args[k] = o.buildArgs[k] ?? globalArgs[k] ?? v;
          if (/TOKEN|PASSWORD|SECRET|KEY/i.test(args)) warnings.push(`SecretsUsedInArgOrEnv: Do not use ARG or ENV instructions for sensitive data (ARG "${args.split('=')[0]}") (line ${ins.line})`);
          const desc = parseKeyValues(args).map(([k]) => `${k}${st.args[k] ? `=${st.args[k]}` : ''}`).join(' ');
          st.layers.push({ createdBy: `ARG ${desc}`, sizeMB: 0 });
          continue;
        }
        case 'ENV':
          for (const [k, v] of parseKeyValues(args)) st.env[k] = v;
          if (/TOKEN|PASSWORD|SECRET|KEY/i.test(args.split('=')[0] ?? '')) warnings.push(`SecretsUsedInArgOrEnv: Do not use ARG or ENV instructions for sensitive data (ENV "${args.split('=')[0]}") (line ${ins.line})`);
          st.layers.push({ createdBy: `ENV ${args}`, sizeMB: 0 });
          break;
        case 'WORKDIR':
          st.workdir = args.startsWith('/') ? normalizePath(args) : normalizePath(`${st.workdir}/${args}`);
          st.files[`${st.workdir}/.`] = st.files[`${st.workdir}/.`] ?? '';
          st.layers.push({ createdBy: `WORKDIR ${st.workdir}`, sizeMB: 0 });
          break;
        case 'USER':
          st.user = args.trim();
          st.layers.push({ createdBy: `USER ${st.user}`, sizeMB: 0 });
          break;
        case 'EXPOSE':
          for (const p of args.split(/\s+/)) {
            const port = Number(p.split('/')[0]);
            if (port) st.expose = [...st.expose.filter((x) => x !== port), port];
          }
          st.layers.push({ createdBy: `EXPOSE map[${args.split(/\s+/).map((p) => `${p.includes('/') ? p : `${p}/tcp`}:{}`).join(' ')}]`, sizeMB: 0 });
          break;
        case 'CMD':
        case 'ENTRYPOINT': {
          const exec = parseExecForm(args);
          const argv = exec ?? ['/bin/sh', '-c', args];
          if (!exec) warnings.push(`JSONArgsRecommended: JSON arguments recommended for ${ins.keyword} to prevent unintended behavior related to OS signals (line ${ins.line})`);
          if (ins.keyword === 'CMD') {
            st.cmd = argv;
            st.cmdSet = true;
          } else {
            st.entrypoint = argv;
            if (!st.cmdSet) st.cmd = [];
            st.cmdSet = true;
          }
          st.shellForm = !exec;
          st.layers.push({ createdBy: `${ins.keyword} [${argv.map((a) => JSON.stringify(a)).join(' ')}]`, sizeMB: 0 });
          break;
        }
        case 'COPY':
        case 'ADD': {
          const flags: Record<string, string> = {};
          let rest = args;
          for (;;) {
            const m = /^--(\w+)=(\S+)\s+/.exec(rest);
            if (!m) break;
            flags[m[1]!] = m[2]!;
            rest = rest.slice(m[0].length);
          }
          const exec = parseExecForm(rest);
          const parts = exec ?? rest.split(/\s+/).filter(Boolean);
          if (parts.length < 2) return fail(`dockerfile parse error on line ${ins.line}: ${ins.keyword} requires at least two arguments, but only one was provided. Destination could not be determined`);
          const dest = parts[parts.length - 1]!;
          const srcs = parts.slice(0, -1);
          let source: Record<string, string> = ctx.files;
          const fromName = flags.from?.toLowerCase();
          if (fromName) {
            const fromStage = built.find((b) => b.name === fromName || String(b.index) === fromName);
            if (fromStage) source = fromStage.files;
            else {
              const img = findImage(state, fromName) ?? undefined;
              const r = img ? { def: img.def } : remoteDef(state, fromName);
              if (!r) return fail(`invalid from flag value ${flags.from}: pull access denied, repository does not exist or may require authorization: server message: insufficient_scope: authorization failed`, header(steps, ctx));
              source = r.def.files;
            }
          }
          const { files, missing } = copySources(srcs, source, !fromName);
          if (missing !== undefined) {
            const where = fromName ? `` : '';
            return fail(`failed to compute cache key: failed to calculate checksum of ref ${hashHex(missing, 24)}::${hashHex(`${missing}x`, 25)}: "/${normalizePath(missing.replace(/^\//, ''))}": not found${where}`, header(steps, ctx));
          }
          const destIsDir = dest.endsWith('/') || dest === '.' || srcs.length > 1 || files.length !== 1 || srcs.some((s) => s === '.' || /[*?]/.test(s));
          const destAbs = dest.startsWith('/') ? normalizePath(dest) : normalizePath(`${st.workdir}/${dest}`);
          for (const [rel, content] of files) st.files[destIsDir ? normalizePath(`${destAbs}/${rel}`) : destAbs] = content;
          contentHash = hashHex(files.map(([p, c]) => `${p}\u0000${c}`).join('\u0001'), 16);
          const cost = costOf(ins.text, ctx);
          st.sizeMB += cost;
          st.layers.push({ createdBy: layerCreatedBy(`${ins.keyword} ${rest} # buildkit`), sizeMB: cost });
          break;
        }
        case 'RUN': {
          const mounts = [...args.matchAll(/--mount=(\S+)/g)].map((m) => Object.fromEntries(m[1]!.split(',').map((kv) => kv.split('=') as [string, string])));
          for (const m of mounts) {
            if (m.type === 'secret') {
              const id = m.id ?? (m.target ?? '').split('/').pop() ?? '';
              secretIdsUsed.push(id);
              if (!(id in o.secrets)) return fail(`secret ${id} not found`, header(steps, ctx));
            }
          }
          const cmd = args.replace(/--mount=\S+\s*/g, '').replace(/--network=\S+\s*/g, '');
          applyRun(st, subst(cmd, { ...st.args, ...st.env }));
          const cost = costOf(ins.text, ctx);
          st.sizeMB += cost;
          const argList = Object.entries(st.args);
          const prefix = argList.length ? `|${argList.length} ${argList.map(([k, v]) => `${k}=${v}`).join(' ')} ` : '';
          st.layers.push({ createdBy: `RUN ${prefix}/bin/sh -c ${cmd} # buildkit`, sizeMB: cost });
          break;
        }
        default:
          st.layers.push({ createdBy: `${ins.keyword} ${args}`, sizeMB: 0 });
      }
      const key = hashHex(`${st.cacheKey}|${ins.text}|${contentHash}|${JSON.stringify(st.args)}`, 16);
      const cached = !o.noCache && Boolean(state.buildCache[key]);
      state.buildCache[key] = true;
      st.cacheKey = key;
      if (cached) emit(state, `cache-hit:${ins.text}`);
      if (['RUN', 'COPY', 'ADD', 'WORKDIR'].includes(ins.keyword)) {
        steps.push({ label: label(n), text: ins.text, cached, time: cached ? '0.0s' : ins.keyword === 'RUN' ? `${(nextInt(state.rng, 8, 60) / 10).toFixed(1)}s` : '0.1s' });
      }
    }
    built.push(st);
  }

  const final = built.find((b) => b.index === targetIdx)!;
  // Las etapas sin pasos que la final no usa quedan fuera; los pasos de las demás se numeran por etapa.
  const root = (b: StageState): string => b.baseRef;
  const isServerBase = final.baseDef.kind === 'server' && !final.cmdSet;
  const argv = [...final.entrypoint, ...final.cmd];
  const def: ImageDef = {
    ...final.baseDef,
    ref: o.tags[0] ? normRef(o.tags[0]) : '<none>',
    kind: isServerBase ? 'server' : final.cmdSet || final.baseDef.kind === 'app' ? 'app' : final.baseDef.kind,
    sizeMB: Math.round(final.sizeMB * 100) / 100,
    base: root(final),
    user: final.user,
    port: final.expose[final.expose.length - 1] ?? final.baseDef.port,
    expose: final.expose,
    cmd: final.cmd,
    entrypoint: final.entrypoint,
    env: Object.entries(final.env).map(([k, v]) => `${k}=${v}`),
    files: final.files,
    workdir: final.workdir,
    layers: final.layers,
    groupWritable: final.groupWritable,
    shellForm: final.shellForm,
    http: isServerBase ? final.baseDef.http : (final.baseDef.http ?? { '/': '{"status":"ok"}' }),
    logs: isServerBase ? final.baseDef.logs : [],
    process: argv.join(' '),
    built: true,
    requiredEnv: {},
    errors: {},
  };
  delete def.dependsOn;

  const lines: TermLine[] = [];
  const totalSteps = steps.length + 4 + metadata.size;
  const secs = (steps.reduce((a, s) => a + Number(s.time.replace('s', '')), 0) + 0.8).toFixed(1);
  lines.push({ text: `[+] Building ${secs}s (${totalSteps}/${totalSteps}) FINISHED${' '.repeat(4)}${o.builder ? `docker-container:${o.builder}` : 'docker:default'}` });
  const row = (t: string, time = '0.0s') => {
    const text = ` => ${t}`;
    return { text: `${text.length > 66 ? `${text.slice(0, 65)}…` : text.padEnd(66)} ${time}`, kind: 'dim' as const };
  };
  lines.push(row(`[internal] load build definition from ${dfName}`), row(`=> transferring dockerfile: ${src.length}B`));
  for (const m of metadata) lines.push(row(`[internal] load metadata for ${m}`, `${(nextInt(state.rng, 5, 15) / 10).toFixed(1)}s`));
  lines.push(row('[internal] load .dockerignore'), row(`=> transferring context: ${(state.files['.dockerignore'] ?? '').length || 2}B`));
  let ctxShown = false;
  for (const s of steps) {
    if (!ctxShown && !s.text.startsWith('FROM')) {
      lines.push(row('[internal] load build context', '0.1s'), row(`=> transferring context: ${fmtBytes(ctx.sizeMB)}`, ctx.sizeMB > 10 ? '4.8s' : '0.0s'));
      ctxShown = true;
    }
    lines.push(row(`${s.cached ? 'CACHED ' : ''}${s.label} ${s.text}`, s.time));
  }
  const id = hashHex(`${final.cacheKey}|${def.sizeMB}`, 64);
  lines.push(row('exporting to image', '0.2s'), row('=> exporting layers', '0.1s'), row(`=> writing image sha256:${id}`));
  for (const t of o.tags) lines.push(row(`=> naming to ${fullRef(normRef(t))}`));
  if (warnings.length) {
    lines.push({ text: '' }, warn(` ${warnings.length} warning${warnings.length > 1 ? 's' : ''} found (use docker --debug to expand):`));
    for (const w of warnings) lines.push(warn(` - ${w}`));
  }

  let image: Image | undefined;
  if (o.load) {
    const existing = state.images.find((i) => i.id === id);
    if (existing) {
      for (const t of o.tags) {
        const n = normRef(t);
        for (const img of state.images) if (img !== existing) img.repoTags = img.repoTags.filter((x) => x !== n);
        if (!existing.repoTags.includes(n)) existing.repoTags.push(n);
      }
      image = existing;
    } else {
      image = addImage(state, def, o.tags, { id, ...(o.platform ? { platform: o.platform } : {}) });
      if (!o.tags.length) image.dangling = true;
    }
    for (const img of state.images) if (img.repoTags.length === 0) img.dangling = true;
  }
  for (const t of o.tags) emit(state, `build:${normRef(t)}`);
  void secretIdsUsed;
  return { lines, code: 0, def, ...(image ? { image } : {}) };
}

function header(steps: { label: string; text: string }[], ctx: Context): TermLine[] {
  void ctx;
  const last = steps[steps.length - 1];
  return [{ text: `[+] Building 0.9s (${steps.length + 3}/${steps.length + 4}) FINISHED` }, ...(last ? [{ text: ` => ${last.label} ${last.text}`, kind: 'dim' as const }] : [])];
}
