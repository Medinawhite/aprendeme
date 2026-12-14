/** Shell del host (`dev@aprendeme:~/lab$`): ficheros, filtros, `curl` y el despacho de `kubectl`. */
import { listDir, normalizePath, parseLine, ShellSyntaxError, type TermLine } from '@core/sim';
import { requestFromHost } from '../net';
import { decode64, encode64, errLines, fail, ok, out, sim, simFail, type K8sState, type Out } from '../state';
import { git } from '../gitops';
import { curl } from './container';
import { helm } from './helm';
import { oc } from './oc';
import { kubectl } from './kubectl';

export const HELP = [
  'Comandos disponibles en este lab (simulados):',
  '',
  '  kubectl get …          lista recursos: pods, deploy, svc, nodes… (-n, -A, -l, -o wide|yaml)',
  '  kubectl describe …     detalle y eventos de un recurso',
  '  kubectl apply -f F     crea o actualiza lo que describe un fichero',
  '  kubectl logs / exec    mira dentro de un Pod (exec -it POD -- sh abre una terminal)',
  '  kubectl --help         el resto de comandos de kubectl',
  '  kubectl explain …      documentación de los campos: kubectl explain pod.spec',
  '  helm …                 instala y actualiza charts (helm --help)',
  '  git …                  status, diff, add, commit y push, en los labs con repositorio',
  '  curl URL               peticiones a la IP de un nodo o a un port-forward',
  '  ls, cat, echo, grep, head, tail, base64, history, clear, help',
  '',
  'Atajos: ↑/↓ historial · Tab autocompleta · Ctrl+L limpia · Ctrl+C cancela la línea.',
];

type Cmd = (s: K8sState, args: string[], stdin: string[] | undefined) => Out;
const inLab = (p: string): string => normalizePath(p.replace(/^~\/lab\/?/, '').replace(/^\/home\/dev\/lab\/?/, ''));

/** Entrada de un filtro: los ficheros indicados o lo que llega por la tubería. */
function input(s: K8sState, files: string[], stdin: string[] | undefined): string[] {
  return files.length ? files.flatMap((f) => (s.files[inLab(f)] ?? '').replace(/\n$/, '').split('\n')) : (stdin ?? []);
}
const count = (args: string[]): number => Number(args[args.indexOf('-n') + 1]) || Number(args.find((a) => /^-\d+$/.test(a))?.slice(1)) || 10;

const commands: Record<string, Cmd> = {
  kubectl: (s, args, stdin) => kubectl(s, args, stdin),
  k: (s, args, stdin) => kubectl(s, args, stdin),
  curl: (s, args) => curl(s, args, 'host', (u) => requestFromHost(s, u)),
  help: (s) => ok(...(s.kind === 'openshift' ? HELP.map((l) => l.replace(/kubectl/g, 'oc')).concat('', 'Además, lo propio de OpenShift: oc login, new-project, new-app, expose, start-build… (oc --help)') : HELP)),
  clear: () => ({ lines: [], code: 0, clear: true }),
  pwd: () => ok('/home/dev/lab'),
  whoami: () => ok('dev'),
  hostname: () => ok('aprendeme'),
  echo: (_s, args) => ok((args[0] === '-n' ? args.slice(1) : args).join(' ')),
  true: () => ok(),
  false: () => ({ lines: [], code: 1 }),
  sleep: () => ok(),
  history: (s) => ok(...s.history.map((l, i) => `${String(i + 1).padStart(5)}  ${l}`)),
  ls(s, args) {
    const target = args.find((a) => !a.startsWith('-')) ?? '.';
    const path = inLab(target);
    if (s.files[path] !== undefined) return ok(target);
    const entries = listDir(s.files, path);
    if (!entries) return fail(`ls: cannot access '${target}': No such file or directory`, 2);
    return ok(...(entries.length ? [entries.map((e) => (e.dir ? `${e.name}/` : e.name)).join('  ')] : []));
  },
  cat(s, args, stdin) {
    const files = args.filter((a) => !a.startsWith('-'));
    if (!files.length) return ok(...(stdin ?? []));
    const lines: TermLine[] = [];
    let code = 0;
    for (const f of files) {
      const t = s.files[inLab(f)];
      if (t === undefined) {
        lines.push(...errLines(`cat: ${f}: No such file or directory`));
        code = 1;
      } else if (t) lines.push(...out(t.replace(/\n$/, '')));
    }
    return { lines, code };
  },
  grep(s, args, stdin) {
    const [pattern, ...files] = args.filter((a) => !a.startsWith('-'));
    if (pattern === undefined) return fail('Usage: grep [OPTION]... PATTERNS [FILE]...', 2);
    const flags = args.filter((a) => /^-[a-zA-Z]+$/.test(a)).join('');
    let re: RegExp;
    try {
      re = new RegExp(flags.includes('E') ? pattern : pattern.replace(/\\\|/g, '|'), flags.includes('i') ? 'i' : '');
    } catch {
      return fail('grep: Invalid regular expression', 2);
    }
    const hit = input(s, files, stdin).filter((l) => re.test(l) !== flags.includes('v'));
    return flags.includes('c') ? ok(String(hit.length)) : { lines: out(...hit), code: hit.length ? 0 : 1 };
  },
  head: (s, args, stdin) => ok(...input(s, args.filter((a, i) => !a.startsWith('-') && args[i - 1] !== '-n'), stdin).slice(0, count(args))),
  tail: (s, args, stdin) => ok(...input(s, args.filter((a, i) => !a.startsWith('-') && args[i - 1] !== '-n'), stdin).slice(-count(args))),
  wc: (s, args, stdin) => ok(String(input(s, args.filter((a) => !a.startsWith('-')), stdin).length)),
  sort: (s, args, stdin) => ok(...[...input(s, args.filter((a) => !a.startsWith('-')), stdin)].sort()),
  base64(s, args, stdin) {
    const t = input(s, args.filter((a) => !a.startsWith('-')), stdin).join('\n');
    if (!args.some((a) => ['-d', '--decode', '-D'].includes(a))) return ok(encode64(t));
    const d = decode64(t);
    return d === undefined ? fail('base64: invalid input') : ok(d);
  },
  cd: (_s, args) => (args[0] && !['.', '~/lab', '~'].includes(args[0]) ? simFail('en este lab trabajas siempre en ~/lab.') : ok()),
  exit: () => ({ lines: [sim('ya estás en tu terminal; exit solo sale de un contenedor.')], code: 0 }),
  nano: () => simFail('edita los ficheros en el editor del lab.'),
  vim: () => simFail('edita los ficheros en el editor del lab.'),
  vi: () => simFail('edita los ficheros en el editor del lab.'),
  docker: () => simFail('docker no está disponible en este lab: aquí los contenedores los gestiona Kubernetes.'),
  helm: (s, args) => helm(s, args),
  oc: (s, args, stdin) => (s.kind === 'openshift' ? oc(s, args, stdin) : fail('bash: oc: command not found', 127)),
  git: (s, args) => git(s, args),
  nslookup: () => simFail('el DNS del clúster solo funciona desde dentro: kubectl exec <pod> -- nslookup <nombre>'),
  rm(s, args) {
    for (const p of args.filter((a) => !a.startsWith('-'))) {
      if (s.files[inLab(p)] === undefined) return fail(`rm: cannot remove '${p}': No such file or directory`);
      delete s.files[inLab(p)];
    }
    return ok();
  },
};
export const hostCommands = Object.keys(commands);

export function runLine(s: K8sState, line: string): Out {
  let chain;
  try {
    // `kubectl run … \` con salto de línea llega como una sola línea.
    chain = parseLine(line.replace(/\\\n/g, ' '), { env: (n) => ({ HOME: '/home/dev', PWD: '/home/dev/lab', USER: 'dev' })[n], subst: (inner) => runLine(s, inner).lines.filter((l) => l.kind !== 'err').map((l) => l.text).join('\n') });
  } catch (e) {
    if (e instanceof ShellSyntaxError) return fail(e.message, 2);
    throw e;
  }
  const lines: TermLine[] = [];
  let code = 0;
  let clear = false;
  for (const link of chain) {
    if ((link.op === '&&' && code) || (link.op === '||' && !code)) continue;
    let stdin: string[] | undefined;
    link.pipeline.forEach((cmd, i) => {
      const [name, ...args] = cmd.argv;
      const fn = commands[name!];
      const r = fn ? fn(s, args, stdin) : fail(`bash: ${name}: command not found`, 127);
      code = r.code;
      if (r.clear) clear = true;
      const good = r.lines.filter((l) => l.kind !== 'err');
      if (cmd.redirect) {
        lines.push(...r.lines.filter((l) => l.kind === 'err'));
        const key = inLab(cmd.redirect.target);
        const t = good.map((l) => `${l.text}\n`).join('');
        s.files[key] = cmd.redirect.op === '>>' ? (s.files[key] ?? '') + t : t;
        stdin = [];
      } else if (i === link.pipeline.length - 1) lines.push(...r.lines);
      else {
        // Por la tubería pasa la salida normal; errores y avisos del simulador van a la pantalla.
        lines.push(...r.lines.filter((l) => l.kind === 'err'));
        stdin = good.filter((l) => l.kind !== 'dim' && l.kind !== 'warn').map((l) => l.text);
      }
    });
  }
  return { lines, code, ...(clear ? { clear } : {}) };
}
