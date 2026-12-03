import type { TrueFalseStep } from '../content/types';
import { CodeBlock, Markdown } from '../ui';
import { Choices } from './Choices';
import type { AnswerProps } from './types';
import styles from './steps.module.css';

export function TrueFalseStepView({ step, draft, onChange, revealed, labelId }: AnswerProps<TrueFalseStep>) {
  return (
    <div className={styles.step}>
      <Markdown as="h1" inline text={step.prompt} className={styles.prompt} id={labelId} />
      {step.code && <CodeBlock lang={step.code.lang} text={step.code.text} />}
      <Choices
        row
        labelId={labelId}
        options={[
          { key: true, content: 'Verdadero' },
          { key: false, content: 'Falso' },
        ]}
        selected={draft.value}
        correct={step.answer}
        revealed={Boolean(revealed)}
        onSelect={(value) => onChange({ value })}
      />
    </div>
  );
}
