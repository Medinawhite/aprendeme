import { Echo } from '../mascot';
import type { ContentIssue } from './validate';
import styles from './ContentErrors.module.css';

interface Props {
  issues: ContentIssue[];
  /** Error inesperado al construir el catálogo (p. ej. en producción, sin validación previa). */
  fatal?: string;
}

/** Pantalla que sustituye a la app cuando el contenido no es válido (solo en desarrollo, salvo fallo fatal). */
export function ContentErrors({ issues, fatal }: Props) {
  const errors = issues.filter((i) => i.severity === 'error');
  const byFile = new Map<string, ContentIssue[]>();
  for (const i of [...errors, ...issues.filter((x) => x.severity === 'warning')]) {
    byFile.set(i.file, [...(byFile.get(i.file) ?? []), i]);
  }

  return (
    <main className={styles.screen}>
      <div className={styles.head}>
        <Echo state="fail" size={110} decorative />
        <div>
          <h1 className={styles.title}>El contenido tiene errores</h1>
          <p className={styles.lead}>
            {fatal
              ? 'No se ha podido cargar el contenido.'
              : `${errors.length} ${errors.length === 1 ? 'error' : 'errores'} en content/. Corrígelos y la app se recargará sola.`}{' '}
            Comprueba también con <code className={styles.cmd}>npm run validate:content</code>.
          </p>
        </div>
      </div>

      {fatal && (
        <section className={styles.file} aria-label="Error">
          <p className={styles.fileName}>Error</p>
          <p className={styles.item}>{fatal}</p>
        </section>
      )}

      {[...byFile].map(([file, list]) => (
        <section key={file} className={styles.file} aria-label={file}>
          <h2 className={styles.fileName}>{file}</h2>
          <ul className={styles.list}>
            {list.map((i, n) => (
              <li key={n} className={styles.item}>
                <span className={`${styles.badge} ${styles[i.severity]}`}>{i.severity === 'error' ? 'error' : 'aviso'}</span>
                {i.where ? <span className={styles.where}>{i.where}</span> : <span />}
                <span className={styles.message}>{i.message}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </main>
  );
}
