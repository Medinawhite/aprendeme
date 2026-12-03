import type { McqStep } from '../content/types';
import { CodeBlock, Markdown } from '../ui';
import { Choices } from './Choices';
import type { AnswerProps } from './types';
import styles from './steps.module.css';

export function McqStepView({ step, draft, onChange, revealed, order, labelId }: AnswerProps<McqStep>) {
  const idx = order ?? step.options.map((_, i) => i);
  return (
    <div className={styles.step}>
      <Markdown as="h1" inline text={step.prompt} className={styles.prompt} id={labelId} />
      {step.code && <CodeBlock lang={step.code.lang} text={step.code.text} />}
      <Choices
        labelId={labelId}
        options={idx.map((i) => ({ key: i, content: <Markdown inline text={step.options[i]!} /> }))}
        selected={draft.choice}
        correct={step.answer}
        revealed={Boolean(revealed)}
        onSelect={(choice) => onChange({ choice })}
      />
    </div>
  );
}
