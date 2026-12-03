import { highlightLine } from './highlight';
import styles from './CodeBlock.module.css';

interface CodeBlockProps {
  lang: string;
  text: string;
  lineNumbers?: boolean;
  label?: string;
}

/** Bloque de código de solo lectura con coloreado (Dockerfile, YAML, shell). */
export function CodeBlock({ lang, text, lineNumbers, label }: CodeBlockProps) {
  const lines = text.replace(/\n$/, '').split('\n');
  return (
    <figure className={styles.block} aria-label={label ?? `Código ${lang}`} style={{ margin: 0 }}>
      {lang && lang !== 'text' && (
        <span className={styles.lang} aria-hidden="true">
          {lang}
        </span>
      )}
      <pre className={styles.pre}>
        <code>
          {lines.map((line, i) => (
            <span key={i} className={styles.line}>
              {lineNumbers && (
                <span className={styles.lineNo} aria-hidden="true">
                  {i + 1}
                </span>
              )}
              <span className={styles.code}>
                <CodeLine lang={lang} line={line} />
                {'\n'}
              </span>
            </span>
          ))}
        </code>
      </pre>
    </figure>
  );
}

/** Una línea coloreada (también la usa el paso spot-bug). */
export function CodeLine({ lang, line }: { lang: string; line: string }) {
  return (
    <>
      {highlightLine(lang, line).map((t, i) =>
        t.kind === 'plain' ? <span key={i}>{t.text}</span> : <span key={i} className={styles[t.kind]}>{t.text}</span>,
      )}
    </>
  );
}

