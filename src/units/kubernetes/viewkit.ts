/** Piezas comunes de las tablas y de `describe`, para los ficheros que añaden tipos. */
import { formatTable } from '@core/sim';
import { age, type Json, type K8sState, type Obj } from './state';

export const REVISION = 'deployment.kubernetes.io/revision';

/** Cómo se enseña un tipo: columnas, `status` calculado y texto de `describe`. */
export interface KindView {
  head: string[];
  wide?: string[];
  row(s: K8sState, o: Obj, wide: boolean): string[];
  status?(s: K8sState, o: Obj): Json;
  describe?(s: K8sState, o: Obj): string[];
}

export const since = (s: K8sState, o: Obj): string => age(s.clock - o.metadata.created);
export const selectorText = (sel: Record<string, string> | undefined): string => (sel && Object.keys(sel).length ? Object.entries(sel).map(([k, v]) => `${k}=${v}`).join(',') : '<none>');

export const pad = (k: string, w = 18): string => `${k}:`.padEnd(w);
export function mapLines(title: string, m: Record<string, string> | undefined, w = 18): string[] {
  const e = Object.entries(m ?? {}).filter(([k]) => k !== REVISION);
  return e.length ? e.map(([k, v], i) => `${i ? ' '.repeat(w) : pad(title, w)}${k}${title === 'Labels' ? '=' : ': '}${v}`) : [`${pad(title, w)}<none>`];
}

export function eventLines(s: K8sState, o: Obj): string[] {
  const ev = s.clusterEvents.filter((e) => e.uid === o.metadata.uid).sort((a, b) => a.first - b.first);
  if (!ev.length) return ['Events:            <none>'];
  const rows = ev.map((e) => [`  ${e.type}`, e.reason, e.count > 1 ? `${age(s.clock - e.last)} (x${e.count} over ${age(s.clock - e.first)})` : age(s.clock - e.first), e.from, e.message]);
  const t = formatTable(['  Type', 'Reason', 'Age', 'From', 'Message'], [['  ----', '------', '----', '----', '-------'], ...rows], 2);
  return ['Events:', ...t];
}

/** Cabecera habitual de `describe`. */
export const headLines = (o: Obj, w = 18): string[] => [`${pad('Name', w)}${o.metadata.name}`, ...(o.metadata.namespace ? [`${pad('Namespace', w)}${o.metadata.namespace}`] : []), ...mapLines('Labels', o.metadata.labels, w), ...mapLines('Annotations', o.metadata.annotations, w)];
