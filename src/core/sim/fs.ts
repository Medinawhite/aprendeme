/**
 * Sistema de ficheros virtual mínimo: un mapa `ruta → contenido`. Las carpetas existen
 * implícitamente porque hay ficheros dentro (como en git). Rutas sin `/` inicial = relativas al lab.
 */
export type FileMap = Record<string, string>;

/** Normaliza una ruta: quita `./`, `//` y resuelve `..`. Conserva el `/` inicial si lo había. */
export function normalizePath(p: string): string {
  const abs = p.startsWith('/');
  const parts: string[] = [];
  for (const seg of p.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return (abs ? '/' : '') + parts.join('/');
}

export function joinPath(dir: string, p: string): string {
  if (p.startsWith('/')) return normalizePath(p);
  return normalizePath(`${dir}/${p}`);
}

/** Entradas directas de una carpeta: `{ name, dir }`, ordenadas. `undefined` si la carpeta no existe. */
export function listDir(files: FileMap, dir: string): { name: string; dir: boolean }[] | undefined {
  const base = normalizePath(dir);
  const prefix = base === '' || base === '/' ? base : `${base}/`;
  const seen = new Map<string, boolean>();
  for (const path of Object.keys(files)) {
    const p = normalizePath(path);
    if (!p.startsWith(prefix) || p === base) continue;
    const rest = p.slice(prefix.length);
    const [head, ...tail] = rest.split('/');
    if (!head) continue;
    seen.set(head, (seen.get(head) ?? false) || tail.length > 0);
  }
  if (seen.size === 0 && base !== '' && base !== '/') return undefined;
  return [...seen.entries()].map(([name, isDir]) => ({ name, dir: isDir })).sort((a, b) => a.name.localeCompare(b.name));
}

export function isDir(files: FileMap, path: string): boolean {
  const base = normalizePath(path);
  if (base === '' || base === '/') return true;
  return Object.keys(files).some((p) => normalizePath(p).startsWith(`${base}/`));
}

/** Glob sencillo (`*`, `?`) a regex anclada. */
export function globToRegExp(glob: string): RegExp {
  const re = glob
    .split('**')
    .map((part) => part.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]'))
    .join('.*');
  return new RegExp(`^${re}$`);
}
