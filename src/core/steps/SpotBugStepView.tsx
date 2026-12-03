import type { SpotBugStep } from '../content/types';
import { CodeLine, Markdown } from '../ui';
import type { AnswerProps } from './types';
import styles from './steps.module.css';

const cx = (...c: (string | false | undefined)[]) => c.filter(Boolean).join(' ');

/** Encontrar el error: cada línea del código es un botón (academia-spec §5.2). */
export function SpotBugStepView({ step, draft, onChange, revealed, labelId }: AnswerProps<SpotBugStep>) {
  const lines = step.code.split('\n');
  return (
    <div className={styles.step}>
      <Markdown as="h1" inline text={step.prompt} className={styles.prompt} id={labelId} />
      <p className={styles.hint}>Pulsa la línea que tiene el error.</p>
      <ol className={styles.codeLines} role="radiogroup" aria-labelledby={labelId}>
        {lines.map((line, i) => {
          const n = i + 1;
          const isSel = draft.line === n;
          const right = revealed && n === step.answerLine;
          const wrong = revealed && isSel && n !== step.answerLine;
          return (
            <li key={n}>
              <button
                type="button"
                role="radio"
                aria-checked={isSel}
                disabled={Boolean(revealed)}
                className={cx(styles.codeLineBtn, isSel && !revealed && styles.selected, right && styles.right, wrong && styles.wrong)}
                onClick={() => onChange({ line: n })}
                aria-label={`Línea ${n}: ${line.trim() || '(vacía)'}${right ? ' (la del error)' : wrong ? ' (tu respuesta, incorrecta)' : ''}`}
              >
                <span className={styles.lineNo} aria-hidden="true">
                  {n}
                </span>
                <span aria-hidden="true">
                  <CodeLine lang={step.lang} line={line} />
                </span>
                {(right || wrong) && (
                  <span className={styles.lineMark} aria-hidden="true">
                    {right ? '✓ aquí' : '✗'}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
