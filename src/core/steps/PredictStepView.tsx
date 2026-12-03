import type { PredictStep } from '../content/types';
import { Markdown } from '../ui';
import { Choices } from './Choices';
import type { AnswerProps } from './types';
import styles from './steps.module.css';

export function PredictStepView({ step, draft, onChange, revealed, order, labelId }: AnswerProps<PredictStep>) {
  const idx = order ?? step.options.map((_, i) => i);
  return (
    <div className={styles.step}>
      <Markdown as="h1" inline text={step.prompt ?? '¿Qué muestra este comando?'} className={styles.prompt} id={labelId} />
      <div className={styles.terminal} aria-label="Comando">
        <span className={styles.promptUser}>dev@aprendeme</span>:<span className={styles.promptPath}>~/lab</span>$ {step.command}
      </div>
      <Choices
        labelId={labelId}
        options={idx.map((i) => ({ key: i, content: <pre className={styles.mono}>{step.options[i]}</pre> }))}
        selected={draft.choice}
        correct={step.answer}
        revealed={Boolean(revealed)}
        onSelect={(choice) => onChange({ choice })}
      />
    </div>
  );
}
