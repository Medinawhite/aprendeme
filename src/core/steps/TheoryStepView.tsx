import type { TheoryStep } from '../content/types';
import { CodeBlock, Markdown } from '../ui';
import styles from './steps.module.css';

export function TheoryStepView({ step, diagramUrl, labelId }: { step: TheoryStep; diagramUrl?: string; labelId: string }) {
  return (
    <div className={styles.step}>
      <h1 className={styles.theoryTitle} id={labelId}>
        {step.title}
      </h1>
      <Markdown text={step.body} className={styles.body} />
      {step.diagram && diagramUrl && (
        <figure className={styles.diagram}>
          <img src={diagramUrl} alt={`Diagrama: ${step.title}`} />
        </figure>
      )}
      {step.code && <CodeBlock lang={step.code.lang} text={step.code.text} />}
    </div>
  );
}
