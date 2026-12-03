/**
 * Unidad Docker: simulador de consola (docker-spec §4) registrado como plugin.
 * Determinista: misma secuencia de comandos ⇒ misma salida (PRNG con semilla por lab).
 */
import { normalizePath, type SimResult, type UnitSimulator } from '@core/sim';
import type { UnitPlugin } from '@core/units';
import { dockerChecks } from './checks';
import { execLine, sessionPrompt } from './commands/container';
import { confirmPending } from './commands/docker';
import { hostCommands, runHostLine } from './commands/host';
import { catalogRefs } from './data';
import { createInitialState, findContainer, markExited, removeContainer, tickHealth } from './runtime';
import type { DockerState } from './state';
import { advanceClock, sim } from './util';


const PROMPT = 'dev@aprendeme:~/lab$ ';

function endSession(state: DockerState): void {
  const s = state.session;
  state.session = null;
  if (!s || s.mode !== 'run') return;
  const c = state.containers.find((x) => x.id === s.containerId);
  if (!c) return;
  markExited(state, c, 0);
  if (c.autoRemove) removeContainer(state, c);
}

function run(state: DockerState, line: string): SimResult {
  state.newEvents = [];
  const trimmed = line.trim();
  if (!trimmed) return { lines: [] };
  state.history.push(trimmed);
  state.tick++;
  advanceClock(state);
  tickHealth(state);

  if (state.pendingConfirm) {
    const r = confirmPending(state, trimmed);
    return { lines: r.lines, events: [...state.newEvents] };
  }

  if (state.session) {
    const s = state.session;
    const c = state.containers.find((x) => x.id === s.containerId);
    if (!c || c.status !== 'running') {
      state.session = null;
    } else {
      if (/^exit(\s+\d+)?$/.test(trimmed)) {
        endSession(state);
        return { lines: [{ text: 'exit', kind: 'dim' }], events: [...state.newEvents] };
      }
      if (/^cd(\s|$)/.test(trimmed)) {
        const target = trimmed.slice(2).trim() || '/';
        s.cwd = target.startsWith('/') ? normalizePath(target) || '/' : normalizePath(`${s.cwd}/${target}`) || '/';
        return { lines: [] };
      }
      if (trimmed === 'clear') return { lines: [], clear: true };
      if (/^docker\b/.test(trimmed)) return { lines: [{ text: `sh: docker: not found`, kind: 'err' }, sim('estás dentro del contenedor; escribe exit para volver al host.')] };
      const r = execLine(state, c, line, s.user, s.cwd);
      return { lines: r.lines, events: [...state.newEvents] };
    }
  }

  const r = runHostLine(state, line);
  return { lines: r.lines, ...(r.clear ? { clear: true } : {}), events: [...state.newEvents] };
}

const DOCKER_SUBS = ['run', 'ps', 'images', 'pull', 'build', 'exec', 'logs', 'inspect', 'stop', 'start', 'restart', 'rm', 'rmi', 'tag', 'push', 'login', 'logout', 'network', 'volume', 'system', 'buildx', 'compose', 'history', 'port', 'stats', 'update', 'kill', 'create', 'image', 'container', 'version', 'info'];
const COMPOSE_SUBS = ['up', 'down', 'ps', 'logs', 'config', 'exec', 'stop', 'start', 'restart', 'pull', 'build'];

function complete(state: DockerState, partial: string): string[] {
  const words = partial.split(/\s+/);
  const last = words[words.length - 1] ?? '';
  const prefix = partial.slice(0, partial.length - last.length);
  let pool: string[];
  if (state.session) pool = ['ls', 'cat', 'echo', 'whoami', 'env', 'ps', 'ping', 'curl', 'wget', 'exit', 'psql', 'pg_isready'];
  else if (words.length === 1) pool = hostCommands;
  else if (words[0] === 'docker' && words.length === 2) pool = DOCKER_SUBS;
  else if (words[0] === 'docker' && words[1] === 'compose' && words.length === 3) pool = COMPOSE_SUBS;
  else if (words[0] === 'docker' && ['network', 'volume'].includes(words[1] ?? '') && words.length === 3) pool = ['ls', 'create', 'rm', 'inspect', words[1] === 'network' ? 'connect' : 'prune'];
  else
    pool = [
      ...state.containers.map((c) => c.name),
      ...state.images.flatMap((i) => i.repoTags.map((t) => t.replace(/:latest$/, ''))),
      ...state.networks.map((n) => n.name),
      ...state.volumes.map((v) => v.name),
      ...Object.keys(state.files),
      ...catalogRefs,
    ];
  return [...new Set(pool)].filter((w) => w.startsWith(last) && w !== last).sort().map((w) => prefix + w);
}

export const dockerSimulator: UnitSimulator<DockerState> = {
  id: 'docker',
  createState(setup, files) {
    const seed = JSON.stringify({ setup, files: Object.keys(files).sort() });
    return createInitialState(setup, { ...files }, seed);
  },
  run,
  prompt(state) {
    const s = state.session;
    if (!s) return PROMPT;
    const c = findContainer(state, s.containerId);
    return c ? sessionPrompt(state, c, s.user, s.cwd) : PROMPT;
  },
  setFile(state, path, content) {
    state.files[normalizePath(path)] = content;
  },
  getFile(state, path) {
    return state.files[normalizePath(path)];
  },
  checks: dockerChecks,
  complete,
  welcome: () => [
    { text: 'Docker 27.3.1 (simulado) · tu directorio de trabajo es ~/lab', kind: 'dim' },
    { text: 'Escribe help para ver los comandos disponibles.', kind: 'dim' },
  ],
};

export const dockerUnit: UnitPlugin = {
  id: 'docker',
  simulator: dockerSimulator as UnitPlugin['simulator'],
};
