import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@core/ui/fonts';
import '@core/ui/tokens.css';
import '@core/ui/global.css';
import { buildCatalog, ContentErrors, loadRawContent, type ContentIssue } from '@core/content';
import { unitRegistry } from '@units/registry';
import { App } from '@app/App';

/** `?dev` antes del `#` muestra también las unidades en borrador (academia-spec §4.3). */
const includeDrafts = new URLSearchParams(window.location.search).has('dev');

async function boot() {
  const root = createRoot(document.getElementById('root')!);
  const raw = loadRawContent();

  // Validación completa solo en desarrollo: Zod y las comprobaciones cruzadas no van al bundle de producción.
  if (import.meta.env.DEV) {
    const { validateContent } = await import('@core/content/validate');
    const issues: ContentIssue[] = validateContent(raw);
    for (const w of issues.filter((i) => i.severity === 'warning'))
      console.warn(`[contenido] ${w.file}${w.where ? ` › ${w.where}` : ''}: ${w.message}`);
    if (issues.some((i) => i.severity === 'error')) {
      root.render(<ContentErrors issues={issues} />);
      return;
    }
  }

  try {
    const catalog = buildCatalog(raw, { includeDrafts });
    root.render(
      <StrictMode>
        <App catalog={catalog} registry={unitRegistry} />
      </StrictMode>,
    );
  } catch (e) {
    root.render(<ContentErrors issues={[]} fatal={(e as Error).message} />);
  }
}

void boot();
