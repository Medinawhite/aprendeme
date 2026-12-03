import type { OrderStep } from '../content/types';
import { Markdown } from '../ui';
import type { AnswerProps } from './types';
import styles from './steps.module.css';

const cx = (...c: (string | false | undefined)[]) => c.filter(Boolean).join(' ');

/** Ordenar: clic en «Disponibles» añade al final de «Tu orden»; clic en «Tu orden» lo devuelve (academia-spec §5.2). */
export function OrderStepView({ step, draft, onChange, revealed, order, labelId }: AnswerProps<OrderStep>) {
  const picked = draft.picked ?? [];
  const shown = order ?? step.items.map((_, i) => i);
  const available = shown.filter((i) => !picked.includes(i));
  const pick = (i: number) => onChange({ picked: [...picked, i] });
  const unpick = (i: number) => onChange({ picked: picked.filter((p) => p !== i) });
  const okAt = (pos: number, idx: number) => step.items[idx] === step.items[pos];

  return (
    <div className={styles.step}>
      <Markdown as="h1" inline text={step.prompt} className={styles.prompt} id={labelId} />
      <p className={styles.hint}>Pulsa los elementos en el orden correcto. Pulsa uno de «Tu orden» para devolverlo.</p>
      <div className={styles.orderCols} role="group" aria-labelledby={labelId}>
        <div>
          <h2 className={styles.colTitle} id={`${labelId}-mine`}>
            Tu orden ({picked.length}/{step.items.length})
          </h2>
          <ol className={styles.slots} aria-labelledby={`${labelId}-mine`}>
            {picked.length === 0 && <li className={styles.empty}>Aún no has elegido nada.</li>}
            {picked.map((idx, pos) => {
              const right = revealed && okAt(pos, idx);
              const wrong = revealed && !okAt(pos, idx);
              return (
                <li key={idx}>
                  <button
                    type="button"
                    className={cx(styles.option, !revealed && styles.selected, right && styles.right, wrong && styles.wrong)}
                    onClick={() => unpick(idx)}
                    disabled={Boolean(revealed)}
                    aria-label={`${pos + 1}. ${step.items[idx]}${revealed ? (right ? ' (bien colocado)' : ' (mal colocado)') : '. Pulsa para quitarlo'}`}
                  >
                    <span className={styles.badge} aria-hidden="true">
                      {right ? '✓' : wrong ? '✗' : pos + 1}
                    </span>
                    <Markdown inline text={step.items[idx]!} className={styles.optionText} />
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
        {!revealed ? (
          <div>
            <h2 className={styles.colTitle} id={`${labelId}-avail`}>
              Disponibles
            </h2>
            <ul className={styles.slots} aria-labelledby={`${labelId}-avail`}>
              {available.length === 0 && <li className={styles.empty}>Todo colocado. Comprueba tu orden.</li>}
              {available.map((idx, n) => (
                <li key={idx}>
                  <button type="button" className={styles.option} onClick={() => pick(idx)} aria-label={`${step.items[idx]}. Pulsa para añadirlo`}>
                    <span className={styles.badge} aria-hidden="true">
                      {n + 1}
                    </span>
                    <Markdown inline text={step.items[idx]!} className={styles.optionText} />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          !revealed.correct && (
            <div>
              <h2 className={styles.colTitle}>Orden correcto</h2>
              <ol className={styles.slots}>
                {step.items.map((item, i) => (
                  <li key={i} className={cx(styles.option, styles.right)}>
                    <span className={styles.badge} aria-hidden="true">
                      {i + 1}
                    </span>
                    <Markdown inline text={item} className={styles.optionText} />
                  </li>
                ))}
              </ol>
            </div>
          )
        )}
      </div>
    </div>
  );
}
