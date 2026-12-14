/** Ficheros y volúmenes de un contenedor: qué se ve en cada ruta, quién lo guarda y cuánto dura. */
import { normalizePath } from '@core/sim';
import { findImage } from './data';
import { identity } from './security';
import { decode64, find, type ContainerRt, type Json, type K8sState, type Obj } from './state';

export const specOf = (pod: Obj, c: ContainerRt): Json =>
  ((c.init ? pod.spec.initContainers : pod.spec.containers) as Json[]).find((x) => x.name === c.name);

interface Mount {
  path: string;
  readOnly: boolean;
  /** ConfigMaps y Secrets: ficheros que pone Kubernetes. */
  fixed?: Record<string, string>;
  /** Un solo fichero, por `subPath`. */
  single?: boolean;
  disk?: string;
  /** Carpeta del disco que se monta. */
  base: string;
  claim?: string;
}

export const absolute = (path: string): string => normalizePath(path.startsWith('/') ? path : `/${path}`);
const join = (base: string, rel: string): string => [base, rel].filter(Boolean).join('/');

function mountsOf(s: K8sState, pod: Obj, c: ContainerRt): Mount[] {
  const ns = pod.metadata.namespace;
  return ((specOf(pod, c)?.volumeMounts ?? []) as Json[])
    .map((m): Mount => {
      const v = ((pod.spec.volumes ?? []) as Json[]).find((x) => x.name === m.name) ?? {};
      const path = absolute(m.mountPath);
      const base = String(m.subPath ?? '').replace(/^\/|\/$/g, '');
      if (v.configMap || v.secret) {
        const data = Object.entries(find(s, v.secret ? 'Secret' : 'ConfigMap', ns, v.secret?.secretName ?? v.configMap?.name)?.data ?? {}).map(([k, t]) => [k, v.secret ? (decode64(t) ?? '') : t]);
        return { path, readOnly: true, base, single: Boolean(base), fixed: Object.fromEntries(data) };
      }
      const readOnly = Boolean(m.readOnly || v.persistentVolumeClaim?.readOnly);
      if (v.persistentVolumeClaim) {
        const claim = v.persistentVolumeClaim.claimName as string;
        return { path, readOnly, base, claim, disk: find(s, 'PersistentVolume', undefined, find(s, 'PersistentVolumeClaim', ns, claim)?.spec.volumeName)?.metadata.uid ?? `${claim}?` };
      }
      if (v.hostPath) return { path, readOnly, base: join(String(v.hostPath.path).replace(/^\/|\/$/g, ''), base), disk: `host/${pod.spec.nodeName}` };
      return { path, readOnly, base, disk: `${pod.metadata.uid}/${m.name}` };
    })
    .sort((a, b) => a.path.length - b.path.length);
}

function diskOf(s: K8sState, key: string): K8sState['disks'][string] {
  return (s.disks[key] ??= { files: key.startsWith('host/') ? Object.fromEntries(Object.entries(s.cluster.hostFiles).map(([p, t]) => [p.slice(1), t])) : {}, writers: {} });
}

const under = (path: string, dir: string): boolean => path === dir || path.startsWith(dir === '/' ? '/' : `${dir}/`);
const mountFor = (mounts: Mount[], path: string): Mount | undefined => mounts.filter((m) => (m.single ? m.path === path : under(path, m.path))).at(-1);
const keyIn = (m: Mount, path: string): string => join(m.base, path.slice(m.path.length + 1));

/** Todo lo que se ve desde dentro del contenedor, por ruta absoluta. */
export function containerFiles(s: K8sState, pod: Obj, c: ContainerRt): Record<string, string> {
  const img = findImage(specOf(pod, c).image);
  const own: Record<string, string> = {
    '/etc/hostname': `${pod.metadata.name}\n`,
    '/etc/resolv.conf': `search ${pod.metadata.namespace}.svc.cluster.local svc.cluster.local cluster.local\nnameserver ${s.cluster.net.service}.0.10\noptions ndots:5\n`,
    '/etc/os-release': `PRETTY_NAME="${img?.os === 'alpine' ? 'Alpine Linux v3.20' : img?.os === 'busybox' ? 'BusyBox 1.36' : 'Debian GNU/Linux 12 (bookworm)'}"\n`,
    '/etc/hosts': `127.0.0.1\tlocalhost\n${s.rt[pod.metadata.uid]?.ip ?? ''}\t${pod.metadata.name}\n`,
    ...img?.files, ...c.fs,
  };
  for (const p of c.removed) delete own[p];
  const mounts = mountsOf(s, pod, c);
  // Montar una carpeta tapa lo que la imagen tuviera en ella.
  const files = Object.fromEntries(Object.entries(own).filter(([p]) => !mountFor(mounts, p)));
  for (const m of mounts) {
    const source = m.fixed ?? diskOf(s, m.disk!).files;
    for (const [k, text] of Object.entries(source)) {
      if (m.single) {
        if (k === m.base) files[m.path] = text;
      } else if (!m.base || k.startsWith(`${m.base}/`)) {
        const path = `${m.path === '/' ? '' : m.path}/${m.base ? k.slice(m.base.length + 1) : k}`;
        if (mountFor(mounts, path) === m) files[path] = text;
      }
    }
  }
  return files;
}

export const mountPoints = (s: K8sState, pod: Obj, c: ContainerRt): string[] => mountsOf(s, pod, c).map((m) => m.path);

const DIRS = ['/', '/bin', '/dev', '/etc', '/home', '/proc', '/root', '/tmp', '/usr', '/var', '/var/log', '/var/tmp', '/opt', '/srv', '/mnt'];
export function isDir(s: K8sState, pod: Obj, c: ContainerRt, path: string): boolean {
  return DIRS.includes(path) || c.dirs.includes(path) || (path === '/data' && specOf(pod, c).image.startsWith('redis')) || mountsOf(s, pod, c).some((m) => !m.single && under(m.path, path)) || Object.keys(containerFiles(s, pod, c)).some((f) => f.startsWith(`${path}/`));
}

/** Escribe un fichero donde toque. Devuelve el error, si no se puede. */
export function writeFile(s: K8sState, pod: Obj, c: ContainerRt, path: string, text: string, append: boolean): string | undefined {
  if (isDir(s, pod, c, path)) return 'Is a directory';
  if (!isDir(s, pod, c, path.slice(0, path.lastIndexOf('/')) || '/')) return 'nonexistent directory';
  const m = mountFor(mountsOf(s, pod, c), path);
  const full = (append ? (containerFiles(s, pod, c)[path] ?? '') : '') + text;
  if (m?.readOnly) return 'Read-only file system';
  if (m) {
    const disk = diskOf(s, m.disk!);
    disk.files[keyIn(m, path)] = full;
    disk.writers[keyIn(m, path)] = pod.metadata.uid;
  } else {
    const spec = specOf(pod, c);
    if (spec.securityContext?.readOnlyRootFilesystem) return 'Read-only file system';
    const img = findImage(spec.image);
    const { uid, gid } = identity(pod.spec, spec, img);
    if (uid !== 0 && !(gid === 0 && img?.groupWritable) && !/^\/(tmp|var\/tmp|home|data|dev)\//.test(path)) return 'Permission denied';
    c.fs[path] = full;
    c.removed = c.removed.filter((p) => p !== path);
  }
  return undefined;
}

export function removeFile(s: K8sState, pod: Obj, c: ContainerRt, path: string): string | undefined {
  if (containerFiles(s, pod, c)[path] === undefined) return 'No such file or directory';
  const m = mountFor(mountsOf(s, pod, c), path);
  if (m?.readOnly) return 'Read-only file system';
  if (m) delete diskOf(s, m.disk!).files[keyIn(m, path)];
  else {
    delete c.fs[path];
    c.removed.push(path);
  }
  return undefined;
}

/** Primera ruta en la que la imagen necesita escribir y no puede: disco de solo lectura o falta de permisos. */
export function writeProblem(s: K8sState, pod: Obj, c: ContainerRt): { path: string; reason: string } | undefined {
  const spec = specOf(pod, c);
  const img = findImage(spec.image);
  const { uid, gid } = identity(pod.spec, spec, img);
  const mounts = mountsOf(s, pod, c);
  for (const path of img?.writesTo ?? []) {
    const m = mountFor(mounts, path);
    if (m && !m.readOnly) continue;
    if (m?.readOnly || spec.securityContext?.readOnlyRootFilesystem) return { path, reason: '30: Read-only file system' };
    if (uid !== 0 && uid !== img!.uid && !(gid === 0 && img!.groupWritable) && !path.startsWith('/tmp')) return { path, reason: '13: Permission denied' };
  }
  return undefined;
}

/** PVC en el que está un fichero que escribió otro Pod: la prueba de que el disco sobrevive. */
export function inheritedFrom(s: K8sState, pod: Obj, c: ContainerRt, path: string): string | undefined {
  const m = mountFor(mountsOf(s, pod, c), path);
  if (!m?.claim) return undefined;
  const writer = diskOf(s, m.disk!).writers[keyIn(m, path)];
  return writer && writer !== pod.metadata.uid ? m.claim : undefined;
}
