import type { EchoState } from '../content/types';

/**
 * Dibujos de Echo: se usan los SVG de referencia de `design/echo/` tal cual (academia-spec §10),
 * para no duplicar el dibujo en código. Se les quita el tamaño fijo y la etiqueta propia:
 * el componente <Echo> pone tamaño y nombre accesible.
 */
const raw = import.meta.glob<string>('/design/echo/echo-*.svg', {
  eager: true,
  query: '?raw',
  import: 'default',
});

function clean(svg: string): string {
  return svg
    .replace(/\s(width|height)="[^"]*"/g, '')
    .replace(/\srole="[^"]*"/, '')
    .replace(/\saria-label="[^"]*"/, '')
    .replace('<svg ', '<svg aria-hidden="true" focusable="false" width="100%" height="100%" ');
}

export const ECHO_STATES = ['idle', 'success', 'fail', 'hint', 'achievement', 'interviewer'] as const satisfies readonly EchoState[];

export const ECHO_SVGS: Partial<Record<EchoState, string>> = Object.fromEntries(
  Object.entries(raw).map(([path, svg]) => {
    const state = path.replace(/^.*echo-(.+)\.svg$/, '$1');
    return [state, clean(svg)];
  }),
);
