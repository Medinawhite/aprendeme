/** Opciones de línea de comandos de kubectl y oc. */
import type { K8sState } from '../state';

export const VALUE: Record<string, string> = {
  '-n': 'namespace', '-o': 'output', '-l': 'selector', '-f': 'filename', '-c': 'container', '-p': 'patch', '-k': 'kustomize',
  '--namespace': 'namespace', '--output': 'output', '--selector': 'selector', '--filename': 'filename', '--container': 'container', '--patch': 'patch', '--type': 'type',
  '--image': 'image', '--replicas': 'replicas', '--port': 'port', '--target-port': 'target-port', '--name': 'name', '--env': 'env', '--labels': 'labels', '--restart': 'restart',
  '--from-literal': 'from-literal', '--from-file': 'from-file', '--sort-by': 'sort-by', '--tail': 'tail', '--timeout': 'timeout', '--to-revision': 'to-revision', '--for': 'for',
  '--requests': 'requests', '--limits': 'limits', '--containers': 'containers', '--from': 'from', '--field-selector': 'field-selector', '--grace-period': 'grace-period', '--since': 'since', '--context': 'context', '--command-timeout': 'x', '--tcp': 'tcp', '--user': 'user', '--cluster': 'cluster', '--revision': 'revision', '--node-port': 'node-port', '--protocol': 'protocol', '--schedule': 'schedule',
  '--as': 'as', '--as-group': 'x', '--verb': 'verb', '--resource': 'resource', '--resource-name': 'resource-name', '--role': 'role', '--clusterrole': 'clusterrole', '--serviceaccount': 'serviceaccount', '--group': 'group', '--subresource': 'subresource', '--class': 'class', '--rule': 'rule', '--cert': 'cert', '--key': 'key', '--duration': 'x', '--min': 'min', '--min-available': 'min-available', '--max-unavailable': 'max-unavailable', '--max': 'max', '--cpu': 'cpu', '--cpu-percent': 'cpu-percent', '--memory': 'x',
};
const BOOL: Record<string, string> = {
  '-A': 'all-namespaces', '--all-namespaces': 'all-namespaces', '-w': 'watch', '--watch': 'watch', '--show-labels': 'show-labels', '--overwrite': 'overwrite', '--previous': 'previous', '-i': 'stdin', '-t': 'tty', '--stdin': 'stdin', '--tty': 'tty',
  '--rm': 'rm', '--current': 'current', '--force': 'force', '--all': 'all', '--all-containers': 'all-containers', '--follow': 'follow', '--client': 'client', '--recursive': 'recursive', '--wait': 'wait', '--save-config': 'save-config', '--no-headers': 'no-headers', '--ignore-not-found': 'ignore-not-found', '--command': 'command', '--prefix': 'prefix', '--timestamps': 'timestamps', '--expose': 'expose', '--quiet': 'quiet', '-q': 'quiet', '--list': 'list', '--containers-all': 'x', '--minify': 'minify', '--now': 'now', '-R': 'recursive', '--validate': 'validate', '--ignore-daemonsets': 'ignore-daemonsets', '--delete-emptydir-data': 'delete-emptydir-data', '--disable-eviction': 'x',
};

export interface Args {
  pos: string[];
  flags: Map<string, string[]>;
  /** Lo que va detrás de `--`. */
  rest?: string[];
}

export class UsageError extends Error {}

export function parseArgs(argv: string[], cmd: string): Args {
  const flags = new Map<string, string[]>();
  const pos: string[] = [];
  const add = (k: string, v: string) => flags.set(k, [...(flags.get(k) ?? []), v]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--') return { pos, flags, rest: argv.slice(i + 1) };
    if (!a.startsWith('-') || a === '-') {
      pos.push(a);
      continue;
    }
    const eq = a.startsWith('--') ? a.indexOf('=') : -1;
    const name = eq > 0 ? a.slice(0, eq) : a;
    if (name === '--dry-run') {
      add('dry-run', eq > 0 ? a.slice(eq + 1) : 'client');
      continue;
    }
    // `-f` y `-p` son booleanas en `logs`.
    if (cmd === 'logs' && (name === '-f' || name === '-p')) {
      add(name === '-f' ? 'follow' : 'previous', 'true');
      continue;
    }
    if (VALUE[name]) {
      const v = eq > 0 ? a.slice(eq + 1) : argv[++i];
      if (v === undefined) throw new UsageError(`error: flag needs an argument: ${name.startsWith('--') ? name : `'${name.slice(1)}' in ${name}`}\nSee 'kubectl ${cmd} --help' for usage.`);
      add(VALUE[name]!, v);
      continue;
    }
    if (BOOL[name]) {
      add(BOOL[name]!, eq > 0 ? a.slice(eq + 1) : 'true');
      continue;
    }
    // Cortas pegadas: `-it`, `-ntienda`, `-ojson`.
    if (/^-[a-zA-Z]./.test(a) && !a.startsWith('--')) {
      const first = a.slice(0, 2);
      if (VALUE[first] && !(cmd === 'logs' && (first === '-f' || first === '-p'))) {
        add(VALUE[first]!, a.slice(2).replace(/^=/, ''));
        continue;
      }
      const letters = [...a.slice(1)];
      if (letters.every((l) => BOOL[`-${l}`])) {
        for (const l of letters) add(BOOL[`-${l}`]!, 'true');
        continue;
      }
    }
    throw new UsageError(`error: unknown ${a.startsWith('--') ? `flag: ${name}` : `shorthand flag: '${a[1]}' in ${a}`}\nSee 'kubectl ${cmd} --help' for usage.`);
  }
  return { pos, flags };
}

export const one = (a: Args, k: string): string | undefined => a.flags.get(k)?.at(-1);
export const on = (a: Args, k: string): boolean => a.flags.has(k) && one(a, k) !== 'false';

export interface Ctx {
  s: K8sState;
  a: Args;
  ns: string;
  stdin?: string[];
}
