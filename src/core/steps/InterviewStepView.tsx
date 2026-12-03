import type { InterviewQuestionStep } from '../content/types';
import { Markdown } from '../ui';
import styles from './steps.module.css';

export interface InterviewDraft {
  answer: string;
  revealed: boolean;
  covered: boolean[];
}

interface Props {
  step: InterviewQuestionStep;
  draft: InterviewDraft;
  onChange(d: InterviewDraft): void;
  labelId: string;
}

/**
 * Pregunta abierta (academia-spec §8.2): escribe (opcional) → «Ver respuesta modelo» → marca los puntos clave cubiertos.
 * Solo existe en las entrevistas Junior/Mid (modo entrevista, Fase 4); las lecciones no la usan.
 */
export function InterviewStepView({ step, draft, onChange, labelId }: Props) {
  return (
    <div className={styles.step}>
      <Markdown as="h1" inline text={step.prompt} className={styles.prompt} id={labelId} />
      <div>
        <label className={styles.label} htmlFor={`${labelId}-answer`}>
          Tu respuesta (opcional)
        </label>
        <textarea
          id={`${labelId}-answer`}
          className={styles.textarea}
          value={draft.answer}
          onChange={(e) => onChange({ ...draft, answer: e.target.value })}
          readOnly={draft.revealed}
          placeholder="Responde como lo harías en voz alta en la entrevista…"
        />
      </div>
      {draft.revealed && (
        <section className={styles.model} aria-labelledby={`${labelId}-model`} aria-live="polite">
          <h2 className={styles.modelTitle} id={`${labelId}-model`}>
            Respuesta modelo
          </h2>
          <Markdown text={step.modelAnswer} />
          <fieldset className={styles.keyPoints}>
            <legend>Marca los puntos clave que has cubierto</legend>
            {step.keyPoints.map((kp, i) => (
              <label key={i} className={styles.check}>
                <input
                  type="checkbox"
                  checked={draft.covered[i] ?? false}
                  onChange={(e) => {
                    const covered = step.keyPoints.map((_, k) => (k === i ? e.target.checked : (draft.covered[k] ?? false)));
                    onChange({ ...draft, covered });
                  }}
                />
                <Markdown inline text={kp} />
              </label>
            ))}
          </fieldset>
        </section>
      )}
    </div>
  );
}
