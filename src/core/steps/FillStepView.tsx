import { useEffect, useRef } from 'react';
import type { FillStep } from '../content/types';
import { Markdown } from '../ui';
import type { AnswerProps } from './types';
import styles from './steps.module.css';

/** Completar: el hueco `___` de la plantilla es un campo de texto real (Enter comprueba). */
export function FillStepView({ step, draft, onChange, revealed, labelId }: AnswerProps<FillStep>) {
  const [before = '', after = ''] = step.template.split('___');
  const input = useRef<HTMLInputElement>(null);
  const width = Math.max(4, ...step.answers.map((a) => a.length), (draft.text ?? '').length) + 2;

  useEffect(() => {
    input.current?.focus({ preventScroll: true });
  }, []);

  return (
    <div className={styles.step}>
      <Markdown as="h1" inline text={step.prompt ?? 'Completa el hueco'} className={styles.prompt} id={labelId} />
      <div className={styles.fillLine}>
        {before}
        <input
          ref={input}
          className={[styles.fillInput, revealed && (revealed.correct ? styles.right : styles.wrong)].filter(Boolean).join(' ')}
          style={{ width: `${width}ch` }}
          value={draft.text ?? ''}
          onChange={(e) => onChange({ text: e.target.value })}
          readOnly={Boolean(revealed)}
          aria-labelledby={labelId}
          aria-describedby={`${labelId}-tpl`}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          data-enter="check"
        />
        {after}
      </div>
      <p id={`${labelId}-tpl`} className="visually-hidden">
        Plantilla: {step.template.replace('___', 'hueco')}
      </p>
      {revealed && !revealed.correct && (
        <p className={styles.solution}>
          Respuesta correcta: <Markdown inline text={step.answers.map((a) => `\`${a}\``).join(' o ')} />
        </p>
      )}
    </div>
  );
}
