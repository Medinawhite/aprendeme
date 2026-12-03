/** Contenido tal cual sale de `content/`, con rutas relativas a esa carpeta (`units/docker/track.json`). */
export interface RawContent {
  json: Record<string, unknown>;
  /** Diagramas SVG: ruta relativa → URL servida por Vite. */
  diagrams: Record<string, string>;
}

export const unitDir = (unit: string) => `units/${unit}`;
