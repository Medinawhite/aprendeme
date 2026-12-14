/** `helm` (kubernetes-spec §4.6). Versión de referencia: Helm 4. */
import { parse } from 'yaml';
import { formatTable, normalizePath, type TermLine } from '@core/sim';
import { checkManifest, createObject } from '../api';
import { toYaml } from '../gotemplate';
import { deploy, HelmError, historyOf, latest, loadChart, mergeValues, parseSet, renderChart, rollback, templateMessage, uninstall, type Release } from '../helm';
import { emit, EPOCH, errLines, fail, find, ok, out, simFail, type Json, type K8sState, type Out } from '../state';

const VALUED: Record<string, string> = { '-n': 'namespace', '--namespace': 'namespace', '-f': 'values', '--values': 'values', '--set': 'set', '--set-string': 'set-string', '--timeout': 'timeout', '--revision': 'revision', '-o': 'output', '--output': 'output', '--version': 'version', '--description': 'description', '--history-max': 'x', '--kube-context': 'x', '--dry-run': 'dry-run' };
const FLAGS = ['--create-namespace', '--wait', '--install', '-i', '--rollback-on-failure', '--atomic', '--all-namespaces', '-A', '--all', '-a', '--reuse-values', '--reset-values', '--debug', '--keep-history', '--strict', '--force', '--cleanup-on-fail', '--no-hooks', '--failed', '--deployed', '--short', '-q', '--no-color'];

interface Args {
  pos: string[];
  flags: Map<string, string[]>;
}
function parseArgs(argv: string[]): Args {
  const pos: string[] = [];
  const flags = new Map<string, string[]>();
  const add = (k: string, v: string) => flags.set(k, [...(flags.get(k) ?? []), v]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith('-')) {
      pos.push(a);
      continue;
    }
    const eq = a.startsWith('--') ? a.indexOf('=') : -1;
    const name = eq > 0 ? a.slice(0, eq) : a;
    if (name === '--dry-run' && eq < 0) add('dry-run', 'client');
    else if (name === '--wait' && eq > 0) add('--wait', 'true');
    else if (VALUED[name]) {
      const v = eq > 0 ? a.slice(eq + 1) : argv[++i];
      if (v === undefined) throw new HelmError(`flag needs an argument: ${name}`);
      add(VALUED[name]!, v);
    } else if (FLAGS.includes(name)) {
      if (a.slice(eq + 1) !== 'false') add(name, 'true');
    } else throw new HelmError(`unknown ${a.startsWith('--') ? `flag: ${name}` : `shorthand flag: '${a[1]}' in ${a}`}`);
  }
  return { pos, flags };
}

const ansic = (clock: number): string => {
  const [, day, n, month, year, time] = /^(\w+), (\d+) (\w+) (\d+) ([\d:]+)/.exec(new Date(EPOCH + clock * 1000).toUTCString())!;
  return `${day} ${month} ${String(Number(n)).padStart(2)} ${time} ${year}`;
};
const when = (clock: number): string => `${new Date(EPOCH + clock * 1000).toISOString().replace('T', ' ').slice(0, 19)}.${String(100000000 + Math.abs(clock * 7919) % 899999999)} +0000 UTC`;
const chartText = (r: Release): string => `${r.chart.meta.name}-${r.chart.meta.version}`;

function statusLines(r: Release): TermLine[] {
  return out(`NAME: ${r.name}`, `LAST DEPLOYED: ${ansic(r.updated)}`, `NAMESPACE: ${r.namespace}`, `STATUS: ${r.status}`, `REVISION: ${r.revision}`, `DESCRIPTION: ${r.description}`, 'TEST SUITE: None', ...(r.notes ? ['NOTES:', r.notes] : []));
}

function valuesFrom(s: K8sState, a: Args): Json {
  let v: Json = {};
  for (const f of a.flags.get('values') ?? []) {
    const text = s.files[normalizePath(f)];
    if (text === undefined) throw new HelmError(`open ${f}: no such file or directory`);
    v = mergeValues(v, (parse(text) ?? {}) as Json);
  }
  // `null` quita un valor del chart, así que aquí se conserva.
  const set = { ...parseSet(a.flags.get('set') ?? []) };
  const merge = (x: Json, y: Json): Json => (y && typeof y === 'object' && !Array.isArray(y) && x && typeof x === 'object' ? Object.fromEntries([...new Set([...Object.keys(x), ...Object.keys(y)])].map((k) => [k, k in y ? merge(x[k], y[k]) : x[k]])) : y);
  return merge(merge(v, set), parseSet(a.flags.get('set-string') ?? [], true));
}

const seconds = (t: string | undefined): number => {
  const m = [...(t ?? '5m').matchAll(/(\d+)(s|m|h)/g)];
  if (!m.length) throw new HelmError(`invalid argument "${t}" for "--timeout" flag: time: missing unit in duration "${t}"`);
  return m.reduce((n, x) => n + Number(x[1]) * { s: 1, m: 60, h: 3600 }[x[2] as 's' | 'm' | 'h'], 0);
};

type Cmd = (s: K8sState, a: Args, ns: string) => Out;

function run(action: 'install' | 'upgrade'): Cmd {
  return (s, a, ns) => {
    const has = (f: string) => a.flags.has(f);
    const prefix = action === 'install' ? 'INSTALLATION FAILED' : 'UPGRADE FAILED';
    const [name, path] = a.pos;
    if (!name || !path) return fail(`Error: "helm ${action}" requires ${action === 'install' ? 'at least 1' : '2'} argument${action === 'install' ? '' : 's'}\n\nUsage:  helm ${action} ${action === 'install' ? '[NAME] [CHART]' : '[RELEASE] [CHART]'} [flags]`);
    const lines: TermLine[] = [];
    if (has('--atomic')) lines.push({ text: 'Flag --atomic has been deprecated, use --rollback-on-failure instead', kind: 'warn' });
    try {
      const prev = latest(s, ns, name);
      let act = action;
      if (action === 'upgrade' && (!prev || prev.status === 'uninstalled')) {
        if (!has('--install') && !has('-i')) throw new HelmError(`"${name}" has no deployed releases`);
        lines.push(...out(`Release "${name}" does not exist. Installing it now.`));
        act = 'install';
      }
      if (action === 'install' && prev && prev.status !== 'uninstalled') throw new HelmError('cannot reuse a name that is still in use');
      const chart = loadChart(s, path);
      const given = valuesFrom(s, a);
      // Sin valores nuevos, una actualización conserva los de la revisión anterior.
      const values = act === 'upgrade' && !has('--reset-values') && (has('--reuse-values') || !Object.keys(given).length) ? mergeValues(prev!.values, given) : given;
      if (has('dry-run')) {
        const r = renderChart(s, chart, values, { name, namespace: ns, revision: (prev?.revision ?? 0) + 1 });
        return { lines: [...lines, ...out(`NAME: ${name}`, `LAST DEPLOYED: ${ansic(s.clock)}`, `NAMESPACE: ${ns}`, 'STATUS: pending-install', `REVISION: ${(prev?.revision ?? 0) + 1}`, 'HOOKS:', 'MANIFEST:', r.manifest)], code: 0 };
      }
      if (!find(s, 'Namespace', undefined, ns)) {
        if (!has('--create-namespace')) throw new HelmError(`create: failed to create: namespaces "${ns}" not found`);
        createObject(s, checkManifest({ apiVersion: 'v1', kind: 'Namespace', metadata: { name: ns } }, ns), ns);
      }
      const undo = has('--atomic') || has('--rollback-on-failure');
      const r = deploy(s, chart, values, name, ns, { wait: undo || has('--wait'), timeout: seconds(a.flags.get('timeout')?.at(-1)), rollback: undo }, act);
      emit(s, `helm:${act}:${name}:${r.error ? 'failed' : 'ok'}`);
      if (r.error) return { lines: [...lines, ...errLines(`Error: ${act === 'install' ? 'INSTALLATION FAILED' : 'UPGRADE FAILED'}: ${r.error}`)], code: 1 };
      return { lines: [...lines, ...(act === 'upgrade' ? out(`Release "${name}" has been upgraded. Happy Helming!`) : []), ...statusLines(r.release)], code: 0 };
    } catch (e) {
      const m = templateMessage(e);
      if (m === undefined) throw e;
      emit(s, `helm:${action}:${name}:failed`);
      return { lines: [...lines, ...errLines(`Error: ${prefix}: ${m}`)], code: 1 };
    }
  };
}

const need = (s: K8sState, ns: string, name: string | undefined): Release => {
  const r = name ? latest(s, ns, name) : undefined;
  if (!r) throw new HelmError('release: not found');
  return r;
};

const STARTER = (name: string): Record<string, string> => ({
  'Chart.yaml': `apiVersion: v2\nname: ${name}\ndescription: A Helm chart for Kubernetes\ntype: application\nversion: 0.1.0\nappVersion: "1.16.0"\n`,
  'values.yaml': 'replicaCount: 1\n\nimage:\n  repository: nginx\n  tag: "1.27"\n\nservice:\n  type: ClusterIP\n  port: 80\n\nresources: {}\n',
  'templates/deployment.yaml': `apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: {{ include "${name}.fullname" . }}\n  labels:\n    {{- include "${name}.labels" . | nindent 4 }}\nspec:\n  replicas: {{ .Values.replicaCount }}\n  selector:\n    matchLabels:\n      {{- include "${name}.labels" . | nindent 6 }}\n  template:\n    metadata:\n      labels:\n        {{- include "${name}.labels" . | nindent 8 }}\n    spec:\n      containers:\n        - name: {{ .Chart.Name }}\n          image: "{{ .Values.image.repository }}:{{ .Values.image.tag | default .Chart.AppVersion }}"\n          resources:\n            {{- toYaml .Values.resources | nindent 12 }}\n`,
  'templates/service.yaml': `apiVersion: v1\nkind: Service\nmetadata:\n  name: {{ include "${name}.fullname" . }}\nspec:\n  type: {{ .Values.service.type }}\n  selector:\n    {{- include "${name}.labels" . | nindent 4 }}\n  ports:\n    - port: {{ .Values.service.port }}\n`,
  'templates/_helpers.tpl': `{{- define "${name}.fullname" -}}\n{{ printf "%s-%s" .Release.Name .Chart.Name | trunc 63 | trimSuffix "-" }}\n{{- end }}\n{{- define "${name}.labels" -}}\napp.kubernetes.io/name: {{ .Chart.Name }}\napp.kubernetes.io/instance: {{ .Release.Name }}\n{{- end }}\n`,
});

const commands: Record<string, Cmd> = {
  install: run('install'),
  upgrade: run('upgrade'),
  create(s, a) {
    const name = a.pos[0];
    if (!name) return fail('Error: "helm create" requires 1 argument\n\nUsage:  helm create NAME [flags]');
    for (const [f, t] of Object.entries(STARTER(name.split('/').pop()!))) s.files[normalizePath(`${name}/${f}`)] = t;
    return ok(`Creating ${name}`);
  },
  template(s, a, ns) {
    const path = a.pos.at(-1);
    if (!path) return fail('Error: "helm template" requires at least 1 argument\n\nUsage:  helm template [NAME] [CHART] [flags]');
    return ok(renderChart(s, loadChart(s, path), valuesFrom(s, a), { name: a.pos.length > 1 ? a.pos[0]! : 'release-name', namespace: ns, revision: 1 }, false).manifest);
  },
  lint(s, a, ns) {
    const path = a.pos[0] ?? '.';
    const lines = [`==> Linting ${path}`, '[INFO] Chart.yaml: icon is recommended'];
    try {
      renderChart(s, loadChart(s, path), valuesFrom(s, a), { name: 'test-release', namespace: ns, revision: 1 });
    } catch (e) {
      const m = templateMessage(e);
      if (m === undefined) throw e;
      return { lines: [...out(...lines, `[ERROR] templates/: ${m}`, ''), ...errLines('Error: 1 chart(s) linted, 1 chart(s) failed')], code: 1 };
    }
    return ok(...lines, '', '1 chart(s) linted, 0 chart(s) failed');
  },
  list(s, a, ns) {
    const all = a.flags.has('-A') || a.flags.has('--all-namespaces');
    const names = new Map(s.releases.filter((r) => all || r.namespace === ns).map((r) => [`${r.namespace}/${r.name}`, r]));
    const rows = [...names.values()].map((r) => latest(s, r.namespace, r.name)!).filter((r) => r.status !== 'uninstalled' || a.flags.has('--all') || a.flags.has('-a')).sort((x, y) => x.name.localeCompare(y.name));
    if (a.flags.has('-q') || a.flags.has('--short')) return ok(...rows.map((r) => r.name));
    return ok(...formatTable(['NAME', 'NAMESPACE', 'REVISION', 'UPDATED', 'STATUS', 'CHART', 'APP VERSION'], rows.map((r) => [r.name, r.namespace, String(r.revision), when(r.updated), r.status, chartText(r), String(r.chart.meta.appVersion ?? '')])));
  },
  status(s, a, ns) {
    const rev = a.flags.get('revision')?.[0];
    const r = need(s, ns, a.pos[0]);
    return { lines: statusLines(rev ? (historyOf(s, ns, r.name).find((x) => String(x.revision) === rev) ?? r) : r), code: 0 };
  },
  history(s, a, ns) {
    const r = need(s, ns, a.pos[0]);
    return ok(...formatTable(['REVISION', 'UPDATED', 'STATUS', 'CHART', 'APP VERSION', 'DESCRIPTION'], historyOf(s, ns, r.name).map((x) => [String(x.revision), ansic(x.updated), x.status, chartText(x), String(x.chart.meta.appVersion ?? ''), x.description])));
  },
  rollback(s, a, ns) {
    const [name, rev] = a.pos;
    if (!name) return fail('Error: "helm rollback" requires at least 1 argument\n\nUsage:  helm rollback <RELEASE> [REVISION] [flags]');
    if (rev && !/^\d+$/.test(rev)) throw new HelmError(`could not convert revision to a number: strconv.Atoi: parsing "${rev}": invalid syntax`);
    rollback(s, ns, name, rev ? Number(rev) : undefined);
    emit(s, `helm:rollback:${name}:ok`);
    return ok('Rollback was a success! Happy Helming!');
  },
  uninstall(s, a, ns) {
    if (!a.pos.length) return fail('Error: "helm uninstall" requires at least 1 argument\n\nUsage:  helm uninstall RELEASE_NAME [...] [flags]');
    return ok(...a.pos.map((n) => {
      uninstall(s, ns, n, a.flags.has('--keep-history'));
      emit(s, `helm:uninstall:${n}:ok`);
      return `release "${n}" uninstalled`;
    }));
  },
  get(s, a, ns) {
    const [what, name] = a.pos;
    if (!what || !['values', 'manifest', 'notes', 'all'].includes(what)) return what ? simFail(`helm get ${what} no está disponible en este lab.`) : fail("Error: must specify a subcommand. Available: all, manifest, notes, values");
    const rev = a.flags.get('revision')?.[0];
    const last = need(s, ns, name);
    const r = rev ? historyOf(s, ns, last.name).find((x) => String(x.revision) === rev) : last;
    if (!r) throw new HelmError('release: not found');
    if (what === 'values') return a.flags.has('--all') || a.flags.has('-a') ? ok('COMPUTED VALUES:', toYaml(mergeValues(r.chart.values, r.values))) : ok('USER-SUPPLIED VALUES:', Object.keys(r.values).length ? toYaml(r.values) : 'null');
    return what === 'notes' ? ok('NOTES:', r.notes) : what === 'manifest' ? ok(r.manifest) : { lines: [...statusLines(r), ...out('MANIFEST:', r.manifest)], code: 0 };
  },
  show(s, a) {
    const [what, path] = a.pos;
    if (!path || !['values', 'chart', 'all'].includes(what!)) return fail('Error: "helm show" requires a subcommand and a chart. Available: all, chart, values');
    const c = loadChart(s, path);
    return ok(...(what !== 'values' ? [toYaml(c.meta)] : []), ...(what === 'all' ? ['---'] : []), ...(what !== 'chart' ? [(s.files[`${c.path ? `${c.path}/` : ''}values.yaml`] ?? '').replace(/\n$/, '')] : []));
  },
  version: () => ok('version.BuildInfo{Version:"v4.0.4", GitCommit:"8650e1d", GitTreeState:"clean", GoVersion:"go1.25.5"}'),
};
commands.ls = commands.list!;
commands.delete = commands.uninstall!;
commands.del = commands.uninstall!;

export const helmCommands = Object.keys(commands).filter((c) => !['ls', 'del', 'delete'].includes(c)).sort();

export function helm(s: K8sState, argv: string[]): Out {
  const i = argv.findIndex((x) => !x.startsWith('-'));
  const cmd = argv[i];
  if (!cmd || cmd === 'help') return ok('The Kubernetes package manager', '', 'Comandos disponibles en esta consola:', `  ${helmCommands.join(', ')}`, '', 'El chart puede ser cualquier carpeta del lab: helm install web ./chart');
  const fn = commands[cmd];
  if (!fn) return ['repo', 'search', 'pull', 'push', 'package', 'dependency', 'dep', 'registry', 'test', 'plugin', 'env'].includes(cmd) ? simFail(`helm ${cmd} no está disponible en este lab: usa los charts de la carpeta.`) : fail(`Error: unknown command "${cmd}" for "helm"\nRun 'helm --help' for usage.`);
  try {
    const a = parseArgs([...argv.slice(0, i), ...argv.slice(i + 1)]);
    return fn(s, a, a.flags.get('namespace')?.at(-1) ?? s.namespace);
  } catch (e) {
    const m = templateMessage(e);
    if (m === undefined) throw e;
    return fail(`Error: ${m}`);
  }
}
