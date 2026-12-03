import type { ReactNode } from 'react';
import styles from './steps.module.css';

const cx = (...c: (string | false | undefined)[]) => c.filter(Boolean).join(' ');

export interface ChoiceOption<K> {
  key: K;
  content: ReactNode;
}

interface ChoicesProps<K> {
  options: ChoiceOption<K>[];
  selected: K | undefined;
  correct: K;
  revealed: boolean;
  onSelect(key: K): void;
  labelId: string;
  row?: boolean;
}

/** Grupo de opciones de respuesta única (mcq, predict, truefalse). Teclas 1–9 en el reproductor. */
export function Choices<K extends string | number | boolean>({ options, selected, correct, revealed, onSelect, labelId, row }: ChoicesProps<K>) {
  return (
    <ul className={cx(styles.options, row && styles.optionsRow)} role="radiogroup" aria-labelledby={labelId}>
      {options.map((o, i) => {
        const isSel = selected === o.key;
        const isRight = revealed && o.key === correct;
        const isWrong = revealed && isSel && o.key !== correct;
        return (
          <li key={String(o.key)}>
            <button
              type="button"
              role="radio"
              aria-checked={isSel}
              disabled={revealed}
              className={cx(styles.option, isSel && !revealed && styles.selected, isRight && styles.right, isWrong && styles.wrong, revealed && !isRight && !isWrong && styles.dim)}
              onClick={() => onSelect(o.key)}
            >
              <span className={styles.badge} aria-hidden="true">
                {isRight ? '✓' : isWrong ? '✗' : i + 1}
              </span>
              <span className={styles.optionText}>{o.content}</span>
              {isRight && <span className="visually-hidden"> (respuesta correcta)</span>}
              {isWrong && <span className="visually-hidden"> (tu respuesta, incorrecta)</span>}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
