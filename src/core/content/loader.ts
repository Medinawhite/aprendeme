import type { RawContent } from './raw';

/**
 * Carga todo `content/` en tiempo de build (academia-spec §3): los JSON se empaquetan con la app
 * y los SVG de diagramas se sirven como assets. Editar un JSON en `npm run dev` recarga la app.
 */
const jsonModules = import.meta.glob<unknown>('/content/**/*.json', { eager: true, import: 'default' });
const diagramUrls = import.meta.glob<string>('/content/units/*/diagrams/*.svg', {
  eager: true,
  query: '?url',
  import: 'default',
});

const strip = (path: string) => path.replace(/^\/content\//, '');

export function loadRawContent(): RawContent {
  const json: Record<string, unknown> = {};
  for (const [path, data] of Object.entries(jsonModules)) json[strip(path)] = data;
  const diagrams: Record<string, string> = {};
  for (const [path, url] of Object.entries(diagramUrls)) diagrams[strip(path)] = url;
  return { json, diagrams };
}
