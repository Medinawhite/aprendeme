/** Argo CD simulado (kubernetes-spec §4.5) y el `git` mínimo para enviarle cambios. */
import { normalizePath } from '@core/sim';
import { applyObject, checkManifest, deleteObject, KubeError, merge3, parseManifest, type Checked } from './api';
import { rolloutStatus } from './controllers';
import { kustomizationIn, kustomize } from './kustomize';
import { clone, emit, fail, find, hashOf, list, ok, record, simFail, stable, type Json, type K8sState, type Obj, type Out } from './state';
import { eventLines, headLines, pad, type KindView } from './viewkit';

type Files = Record<string, string>;
export interface Repo {
  /** Carpeta del lab que es la copia de trabajo. */
  dir: string;
  commits: { id: string; message: string; files: Files }[];
  /** Cuántos commits están ya en el servidor. */
  pushed: number;
  staged: Files;
}
export interface AppRt {
  /** Último commit que el agente ha visto y el que ha aplicado. */
  seen?: string;
  synced?: string;
  sync: 'Synced' | 'OutOfSync' | 'Unknown';
  health: string;
  driftSince?: number;
  error?: string;
}

const commitId = (files: Files, message: string): string => (hashOf(stable(files) + message).toString(16) + hashOf(message + stable(files)).toString(16)).padStart(16, '0').slice(0, 16);
const working = (s: K8sState, r: Repo): Files => Object.fromEntries(Object.entries(s.files).filter(([p]) => !r.dir || p.startsWith(`${r.dir}/`)).map(([p, t]) => [r.dir ? p.slice(r.dir.length + 1) : p, t]));

export function addRepo(s: K8sState, url: string, dir: string): void {
  const r: Repo = { dir: normalizePath(dir), commits: [], pushed: 1, staged: {} };
  const files = working(s, r);
  r.commits.push({ id: commitId(files, 'Versión inicial'), message: 'Versión inicial', files });
  r.staged = files;
  s.git[url] = r;
}

// ------------------------------------------------------------------ agente

/** Cada cuánto mira el repositorio y cuánto tarda en deshacer un cambio a mano. */
const POLL = 20;
const HEAL = 5;

function desired(files: Files, path: string): Checked[] {
  const dir = normalizePath(path === '.' ? '' : path);
  const docs = kustomizationIn(files, dir) ? kustomize(files, dir) : Object.keys(files).filter((f) => /\.ya?ml$/.test(f) && (dir ? f.startsWith(`${dir}/`) : !f.includes('/'))).sort().flatMap((f) => parseManifest(files[f]!, f));
  return docs.map((d) => checkManifest(d, 'git'));
}
const nsOf = (app: Obj, c: Checked): string | undefined => (c.kind.namespaced ? (c.obj.metadata.namespace ?? app.spec.destination?.namespace ?? 'default') : undefined);
const tracked = (app: Obj): string => `${app.metadata.name}:`;
const TRACK = 'argocd.argoproj.io/tracking-id';

function drifted(s: K8sState, app: Obj, c: Checked): boolean {
  const live = find(s, c.kind.kind, nsOf(app, c), c.obj.metadata.name);
  if (!live) return true;
  const { apiVersion: _a, kind: _k, metadata: _m, ...want } = c.obj;
  const now = Object.fromEntries(Object.keys(want).map((k) => [k, live[k]]));
  return stable(merge3(now, want, want)) !== stable(now);
}

function health(s: K8sState, app: Obj, objs: Checked[]): string {
  let worst = 'Healthy';
  for (const c of objs) {
    const live = find(s, c.kind.kind, nsOf(app, c), c.obj.metadata.name);
    if (!live) return 'Missing';
    if (live.kind === 'Deployment' && !rolloutStatus(s, live).complete) worst = 'Progressing';
  }
  return worst;
}

export function applications(s: K8sState): void {
  for (const app of list(s, 'Application')) {
    const rt = (s.apps[app.metadata.uid] ??= { sync: 'Unknown', health: 'Unknown' });
    const repo = s.git[app.spec.source?.repoURL];
    if (!repo) {
      rt.error = `rpc error: code = Unknown desc = failed to list refs: repository not found`;
      continue;
    }
    const head = repo.commits[repo.pushed - 1]!;
    if (!rt.seen || s.clock % POLL === 0) rt.seen = head.id;
    const commit = repo.commits.find((c) => c.id === rt.seen)!;
    let objs: Checked[];
    try {
      objs = desired(commit.files, app.spec.source.path ?? '.');
      delete rt.error;
    } catch (e) {
      if (!(e instanceof KubeError)) throw e;
      rt.error = e.message;
      rt.sync = 'Unknown';
      continue;
    }
    const extra = s.objs.filter((o) => o.metadata.annotations?.[TRACK]?.startsWith(tracked(app)) && !objs.some((c) => c.kind.kind === o.kind && c.obj.metadata.name === o.metadata.name && nsOf(app, c) === o.metadata.namespace));
    const changed = objs.filter((c) => drifted(s, app, c));
    rt.health = health(s, app, objs);
    const auto = app.spec.syncPolicy?.automated;
    const fresh = rt.synced !== commit.id;
    if (!changed.length && !(extra.length && auto?.prune)) {
      rt.sync = 'Synced';
      if (fresh) rt.synced = commit.id;
      delete rt.driftSince;
      continue;
    }
    rt.sync = 'OutOfSync';
    rt.driftSince ??= s.clock;
    if (!auto || (!fresh && (!auto.selfHeal || s.clock - rt.driftSince < HEAL))) continue;
    for (const c of fresh ? objs : changed) {
      const obj = clone(c.obj);
      obj.metadata.annotations = { ...obj.metadata.annotations, [TRACK]: `${tracked(app)}${c.kind.group}/${c.kind.kind}:${nsOf(app, c) ?? ''}/${obj.metadata.name}` };
      applyObject(s, { kind: c.kind, obj }, nsOf(app, c) ?? 'default', 'git');
    }
    if (auto.prune) for (const o of extra) deleteObject(s, o);
    if (!fresh) emit(s, `gitops:${app.metadata.name}:reverted`);
    else emit(s, `gitops:${app.metadata.name}:synced`);
    record(s, app, 'Normal', 'OperationCompleted', fresh ? `Initiated automated sync to '${commit.id}'. Sync operation succeeded` : `Self-heal: ${changed.map((c) => `${c.kind.kind}/${c.obj.metadata.name}`).join(', ')} reverted to '${commit.id}'`, 'argocd-application-controller');
    rt.synced = commit.id;
    rt.sync = 'Synced';
    delete rt.driftSince;
  }
}

// ------------------------------------------------------------------ tablas

export const gitopsViews: Record<string, KindView> = {
  Application: {
    head: ['NAME', 'SYNC STATUS', 'HEALTH STATUS'], wide: ['REVISION', 'PROJECT'],
    row: (s, o, wide) => [o.metadata.name, s.apps[o.metadata.uid]?.sync ?? '', s.apps[o.metadata.uid]?.health ?? '', ...(wide ? [s.apps[o.metadata.uid]?.synced ?? '', o.spec.project ?? 'default'] : [])],
    status: (s, o) => ({ health: { status: s.apps[o.metadata.uid]?.health ?? 'Unknown' }, sync: { revision: s.apps[o.metadata.uid]?.synced, status: s.apps[o.metadata.uid]?.sync ?? 'Unknown' } }),
    describe(s, o) {
      const rt = s.apps[o.metadata.uid];
      const a = o.spec.syncPolicy?.automated;
      const { source, destination } = o.spec as Json;
      return [...headLines(o, 14), 'Spec:', '  Destination:', `    Namespace:  ${destination?.namespace}`, `    Server:     ${destination?.server ?? destination?.name}`, '  Source:', `    Path:             ${source?.path}`, `    Repo URL:         ${source?.repoURL}`, `    Target Revision:  ${source?.targetRevision ?? 'HEAD'}`, '  Sync Policy:', `    Automated:  ${a ? `Prune: ${Boolean(a.prune)}, Self Heal: ${Boolean(a.selfHeal)}` : '<none>'}`, 'Status:', `  ${pad('Health', 10)}${rt?.health ?? 'Unknown'}`, `  ${pad('Sync', 10)}${rt?.sync ?? 'Unknown'}`, `  ${pad('Revision', 10)}${rt?.synced ?? ''}`, ...(rt?.error ? [`  ${pad('Error', 10)}${rt.error}`] : []), ...eventLines(s, o)];
    },
  },
};

// ------------------------------------------------------------------ git

export function git(s: K8sState, argv: string[]): Out {
  const url = Object.keys(s.git)[0];
  const repo = url && s.git[url];
  if (!repo) return fail('fatal: not a git repository (or any of the parent directories): .git', 128);
  const [cmd, ...args] = argv;
  const now = working(s, repo);
  const base = repo.commits.at(-1)!.files;
  const diff = (x: Files, y: Files) => [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((p) => x[p] !== y[p]).sort();
  const shown = (p: string) => (repo.dir ? `${repo.dir}/${p}` : p);
  switch (cmd) {
    case 'status': {
      const staged = diff(base, repo.staged);
      const loose = diff(repo.staged, now);
      const ahead = repo.commits.length - repo.pushed;
      return ok('On branch main', ahead ? `Your branch is ahead of 'origin/main' by ${ahead} commit${ahead > 1 ? 's' : ''}.` : "Your branch is up to date with 'origin/main'.", ...(staged.length ? ['', 'Changes to be committed:', ...staged.map((p) => `\tmodified:   ${shown(p)}`)] : []), ...(loose.length ? ['', 'Changes not staged for commit:', ...loose.map((p) => `\tmodified:   ${shown(p)}`)] : []), ...(staged.length || loose.length ? [] : ['', 'nothing to commit, working tree clean']));
    }
    case 'diff':
      return ok(...diff(repo.staged, now).flatMap((p) => {
        const [x, y] = [(repo.staged[p] ?? '').split('\n'), (now[p] ?? '').split('\n')];
        return [`--- a/${shown(p)}`, `+++ b/${shown(p)}`, ...x.filter((l) => !y.includes(l)).map((l) => `-${l}`), ...y.filter((l) => !x.includes(l)).map((l) => `+${l}`)];
      }));
    case 'add':
      if (!args.length) return ok('Nothing specified, nothing added.');
      repo.staged = now;
      return ok();
    case 'commit': {
      if (args.some((a) => /^-\w*a/.test(a) && !a.startsWith('--'))) repo.staged = now;
      const at = args.findIndex((a) => /^-\w*m$/.test(a) || a === '--message');
      const message = at >= 0 ? args[at + 1] : undefined;
      if (!message) return fail('Aborting commit due to empty commit message. Usa git commit -m "mensaje".');
      const files = diff(base, repo.staged);
      if (!files.length) return fail(diff(repo.staged, now).length ? 'no changes added to commit (use "git add" and/or "git commit -a")' : 'nothing to commit, working tree clean');
      const id = commitId(repo.staged, message);
      repo.commits.push({ id, message, files: { ...repo.staged } });
      return ok(`[main ${id.slice(0, 7)}] ${message}`, ` ${files.length} file${files.length > 1 ? 's' : ''} changed`);
    }
    case 'push': {
      if (repo.pushed === repo.commits.length) return ok('Everything up-to-date');
      const [from, to] = [repo.commits[repo.pushed - 1]!.id, repo.commits.at(-1)!.id];
      repo.pushed = repo.commits.length;
      emit(s, 'git:push');
      return ok(`To ${url}`, `   ${from.slice(0, 7)}..${to.slice(0, 7)}  main -> main`);
    }
    case 'log':
      return ok(...[...repo.commits].reverse().map((c) => `${c.id.slice(0, 7)} ${c.message}`));
    case 'revert':
    case 'checkout':
    case 'pull':
    default:
      return cmd ? simFail(`git ${cmd} no está disponible en este lab: usa status, diff, add, commit, push o log.`) : fail('usage: git <command> [<args>]');
  }
}
