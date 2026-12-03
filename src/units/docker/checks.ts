/** Checks propios de Docker (docker-spec §4.13, `content/units/docker/sim/checks.json`). */
import { normalizePath } from '@core/sim';
import { effectiveUser, imageOf, labPath } from './runtime';
import type { Container, DockerState } from './state';
import { envMap, findImage, normRef, parseMemory } from './util';

interface ContainerCheck {
  name: string;
  status?: Container['status'] | 'absent';
  image?: string;
  port?: string;
  network?: string;
  mount?: string;
  env?: string;
  user?: string;
  restart?: string;
  memory?: string;
  health?: 'starting' | 'healthy' | 'unhealthy';
}

interface ImageCheck {
  ref: string;
  exists?: boolean;
  base?: string;
  user?: string;
  maxSizeMB?: number;
  noFile?: string;
}

interface CountCheck {
  of: 'containers' | 'images' | 'volumes';
  where?: { status?: string; image?: string; dangling?: boolean };
  eq?: number;
  min?: number;
  max?: number;
}

const sameRef = (a: string, b: string) => normRef(a) === normRef(b);

function mountMatches(c: Container, spec: string): boolean {
  const [src = '', dst = ''] = spec.split(':');
  const wantBind = src.startsWith('.') || src.startsWith('/') || src.startsWith('~') || src.startsWith('$');
  return c.mounts.some((m) => {
    if (normalizePath(m.target) !== normalizePath(dst)) return false;
    if (wantBind) return m.type === 'bind' && m.source === labPath(src);
    return m.type === 'volume' && m.source === src;
  });
}

function container(state: DockerState, arg: ContainerCheck): boolean {
  const c = state.containers.find((x) => x.name === arg.name);
  if (arg.status === 'absent') return !c;
  if (!c) return false;
  if (arg.status && c.status !== arg.status) return false;
  if (arg.image && !sameRef(c.image, arg.image)) return false;
  if (arg.port) {
    const [h, ct] = arg.port.split(':').map(Number);
    if (!c.ports.some((p) => p.host === h && p.container === ct)) return false;
  }
  if (arg.network && !c.networks.includes(arg.network)) return false;
  if (arg.mount && !mountMatches(c, arg.mount)) return false;
  if (arg.env) {
    const env = envMap(c.env);
    const [k, ...rest] = arg.env.split('=');
    if (rest.length ? env[k!] !== rest.join('=') : !env[k!]) return false;
  }
  if (arg.user && effectiveUser(state, c) !== arg.user) return false;
  if (arg.restart && c.restart !== arg.restart) return false;
  if (arg.memory && (!c.memory || parseMemory(c.memory) !== parseMemory(arg.memory))) return false;
  if (arg.health && c.health?.status !== arg.health) return false;
  return true;
}

function image(state: DockerState, arg: ImageCheck): boolean {
  const img = findImage(state, arg.ref);
  const exists = Boolean(img && img.repoTags.includes(normRef(arg.ref)));
  if (arg.exists === false) return !exists;
  if (!exists || !img) return false;
  if (arg.base && !(img.def.base && sameRef(img.def.base, arg.base))) return false;
  if (arg.user && img.def.user !== arg.user) return false;
  if (arg.maxSizeMB !== undefined && img.def.sizeMB > arg.maxSizeMB) return false;
  if (arg.noFile && Object.prototype.hasOwnProperty.call(img.def.files, arg.noFile)) return false;
  return true;
}

function count(state: DockerState, arg: CountCheck): boolean {
  const w = arg.where ?? {};
  let n: number;
  if (arg.of === 'containers') {
    n = state.containers.filter((c) => (!w.status || c.status === w.status) && (!w.image || sameRef(c.image, w.image) || sameRef(imageOf(state, c)?.repoTags[0] ?? '', w.image))).length;
  } else if (arg.of === 'images') {
    n = state.images.filter((i) => (w.dangling === undefined || (i.repoTags.length === 0) === w.dangling) && (!w.image || i.repoTags.some((t) => sameRef(t, w.image!)))).length;
  } else n = state.volumes.length;
  if (arg.eq !== undefined && n !== arg.eq) return false;
  if (arg.min !== undefined && n < arg.min) return false;
  if (arg.max !== undefined && n > arg.max) return false;
  return true;
}

export const dockerChecks = {
  container,
  image,
  count,
  network: (state: DockerState, arg: { name: string; exists?: boolean }) => state.networks.some((n) => n.name === arg.name) === (arg.exists ?? true),
  volume: (state: DockerState, arg: { name: string; exists?: boolean }) => state.volumes.some((v) => v.name === arg.name) === (arg.exists ?? true),
  login: (state: DockerState, arg: string) => Boolean(state.logins[arg]),
  pushed: (state: DockerState, arg: { ref: string; platforms?: string[] }) =>
    state.pushed.some((p) => sameRef(p.ref, arg.ref) && (arg.platforms ?? []).every((pl) => p.platforms.includes(pl))),
};
