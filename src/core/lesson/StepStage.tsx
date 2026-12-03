import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { LessonKind, MascotConfig, Step } from '../content/types';
import { Echo, usePhrases } from '../mascot';
import {
  FillStepView,
  InterviewStepView,
  LabPreviewView,
  McqStepView,
  OrderStepView,
  PredictStepView,
  SpotBugStepView,
  TheoryStepView,
  TrueFalseStepView,
  type InterviewDraft,
} from '../steps';
import { Button, ButtonLink, Markdown } from '../ui';
import { displayOrder, isAnswerable, isComplete, isCorrect, type AnswerableStep, type Draft } from './answers';
import type { QueueItem, StepOutcome } from './engine';
import styles from './LessonPlayer.module.css';

interface StepStageProps {
  step: Step;
  item: QueueItem;
  lessonKind: LessonKind;
  diagrams: Record<string, string>;
  mascot: MascotConfig;
  exitTo: string;
  eyebrow: string;
  /** Registra el resultado (se guarda al instante) y, para pasos sin feedback, avanza. */
  onOutcome(outcome: StepOutcome): void;
  onContinue(): void;
  /** Esc o botón de cerrar: `dirty` si hay una respuesta a medias que se perdería. */
  onExitRequest(dirty: boolean): void;
  /** Se informa al reproductor para que el botón de cerrar sepa si hay algo a medias. */
  onDirtyChange(dirty: boolean): void;
}

const isTyping = (t: EventTarget | null) =>
  t instanceof HTMLElement && Boolean(t.closest('input, textarea, select, [contenteditable="true"], [data-keys="off"]'));

/**
 * Un paso de la lección con su pie de acciones. Se monta de nuevo en cada paso (key = posición),
 * así el borrador, el orden barajado y el feedback empiezan limpios.
 */
export function StepStage(props: StepStageProps) {
  const { step, item, lessonKind, diagrams, mascot, exitTo, eyebrow, onOutcome, onContinue, onExitRequest, onDirtyChange } = props;
  const labelId = `step-${step.id.replace(/\W/g, '-')}`;
  const say = usePhrases(mascot);

  const [order] = useState(() => displayOrder(step));
  const [draft, setDraft] = useState<Draft>({});
  const [revealed, setRevealed] = useState<{ correct: boolean; phrase: string } | undefined>();
  const [iv, setIv] = useState<InterviewDraft>({ answer: '', revealed: false, covered: [] });
  const stage = useRef<HTMLDivElement>(null);

  const answerable = isAnswerable(step) ? step : undefined;
  const complete = answerable ? isComplete(answerable, draft) : true;
  const dirty =
    (answerable && !revealed && Object.keys(draft).length > 0 && (draft.text === undefined || draft.text.trim() !== '')) ||
    (step.type === 'interview' && !iv.revealed && iv.answer.trim() !== '');

  useEffect(() => onDirtyChange(Boolean(dirty)), [dirty, onDirtyChange]);

  // Foco al principio del paso (lectores de pantalla y teclado). El fill enfoca su propio campo.
  useEffect(() => {
    if (step.type !== 'fill') stage.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [step.type]);

  const check = () => {
    if (!answerable || revealed || !complete) return;
    const correct = isCorrect(answerable, draft);
    setRevealed({ correct, phrase: say(correct ? 'success' : 'fail') });
    onOutcome(correct ? 'ok' : 'fail');
  };

  const finishNonAnswerable = (outcome: StepOutcome) => {
    onOutcome(outcome);
    onContinue();
  };

  const skippableLab = lessonKind !== 'troubleshooting';

  /** Acción principal del pie (Enter). */
  const primary = () => {
    if (answerable) return revealed ? onContinue() : check();
    if (step.type === 'theory') return finishNonAnswerable('done');
    if (step.type === 'interview') return iv.revealed ? finishNonAnswerable('done') : setIv({ ...iv, revealed: true });
    if (step.type === 'lab' && skippableLab) return finishNonAnswerable('skipped');
  };

  const applyDigit = (n: number) => {
    if (!answerable || revealed) return;
    switch (answerable.type) {
      case 'mcq':
      case 'predict': {
        const choice = (order ?? [])[n - 1];
        if (choice !== undefined) setDraft({ choice });
        break;
      }
      case 'truefalse':
        if (n === 1 || n === 2) setDraft({ value: n === 1 });
        break;
      case 'spot-bug':
        if (n <= answerable.code.split('\n').length) setDraft({ line: n });
        break;
      case 'order': {
        const picked = draft.picked ?? [];
        const available = (order ?? []).filter((i) => !picked.includes(i));
        const next = available[n - 1];
        if (next !== undefined) setDraft({ picked: [...picked, next] });
        break;
      }
      default:
        break;
    }
  };

  // Teclado (academia-spec §6.4): 1–9 eligen, Enter comprueba/continúa, Esc sale. Nunca mientras se escribe.
  const keys = useRef({ primary, applyDigit, onExitRequest, dirty });
  useLayoutEffect(() => {
    keys.current = { primary, applyDigit, onExitRequest, dirty };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || document.querySelector('dialog[open]')) return;
      const k = keys.current;
      if (e.key === 'Escape') {
        e.preventDefault();
        k.onExitRequest(Boolean(k.dirty));
        return;
      }
      const target = e.target as HTMLElement | null;
      if (isTyping(target)) {
        if (e.key === 'Enter' && target?.dataset.enter === 'check') {
          e.preventDefault();
          k.primary();
        }
        return;
      }
      if (e.key === 'Enter') {
        if (target?.closest('button, a, summary, label')) return; // el botón enfocado ya actúa solo
        e.preventDefault();
        k.primary();
        return;
      }
      if (/^[1-9]$/.test(e.key)) {
        e.preventDefault();
        k.applyDigit(Number(e.key));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const answerProps = { draft, onChange: setDraft, revealed, order, labelId };

  return (
    <>
      <div ref={stage} tabIndex={-1} className={styles.main} aria-labelledby={labelId} role="region">
        <p className={styles.eyebrow}>
          {eyebrow}
          {item.retry && <span className={styles.retry}> · segundo intento</span>}
        </p>
        {step.type === 'mcq' && <McqStepView step={step} {...answerProps} />}
        {step.type === 'predict' && <PredictStepView step={step} {...answerProps} />}
        {step.type === 'truefalse' && <TrueFalseStepView step={step} {...answerProps} />}
        {step.type === 'fill' && <FillStepView step={step} {...answerProps} />}
        {step.type === 'order' && <OrderStepView step={step} {...answerProps} />}
        {step.type === 'spot-bug' && <SpotBugStepView step={step} {...answerProps} />}
        {step.type === 'theory' && <TheoryStepView step={step} labelId={labelId} {...(step.diagram ? { diagramUrl: diagrams[step.diagram] } : {})} />}
        {step.type === 'interview' && <InterviewStepView step={step} draft={iv} onChange={setIv} labelId={labelId} />}
        {step.type === 'lab' && <LabPreviewView step={step} labelId={labelId} skippable={skippableLab} />}
      </div>

      {answerable && revealed ? (
        <Feedback step={answerable} item={item} correct={revealed.correct} phrase={revealed.phrase} onContinue={onContinue} />
      ) : (
        <footer className={styles.footer}>
          <div className={styles.footerInner}>
            {answerable && (
              <>
                <p className={styles.footerNote}>{complete ? 'Pulsa Enter para comprobar.' : 'Elige tu respuesta (teclas 1–9).'}</p>
                <Button onClick={check} disabled={!complete}>
                  Comprobar
                </Button>
              </>
            )}
            {step.type === 'theory' && <Button onClick={() => finishNonAnswerable('done')}>Continuar</Button>}
            {step.type === 'interview' &&
              (iv.revealed ? (
                <>
                  <p className={styles.footerNote}>
                    Has cubierto {iv.covered.filter(Boolean).length} de {step.keyPoints.length} puntos clave.
                  </p>
                  <Button onClick={() => finishNonAnswerable('done')}>Continuar</Button>
                </>
              ) : (
                <Button onClick={() => setIv({ ...iv, revealed: true })}>Ver respuesta modelo</Button>
              ))}
            {step.type === 'lab' &&
              (skippableLab ? (
                <Button onClick={() => finishNonAnswerable('skipped')}>Continuar sin el lab</Button>
              ) : (
                <ButtonLink to={exitTo} variant="secondary">
                  Volver al mapa
                </ButtonLink>
              ))}
          </div>
        </footer>
      )}
    </>
  );
}

function Feedback({ step, item, correct, phrase, onContinue }: { step: AnswerableStep; item: QueueItem; correct: boolean; phrase: string; onContinue(): void }) {
  const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => btn.current?.focus({ preventScroll: true }), []);
  const followUp = correct ? undefined : item.retry ? 'Queda marcada para repasar.' : 'Volverá a salir al final de la lección.';
  return (
    <footer className={`${styles.footer} ${correct ? styles.ok : styles.fail}`} role="status" aria-live="polite">
      <div className={styles.feedback}>
        <Echo state={correct ? 'success' : 'fail'} size={88} decorative />
        <div className={styles.feedbackBody}>
          <p className={styles.feedbackTitle}>{correct ? '¡Correcto!' : 'No es correcto'}</p>
          <Markdown text={step.explain} className={styles.explain} />
          {followUp && <p className={styles.explain}>{followUp}</p>}
          {phrase && <p className={styles.phrase}>Echo: «{phrase}»</p>}
        </div>
        <Button ref={btn} onClick={onContinue} className={correct ? styles.continueOk : styles.continueFail}>
          {correct ? 'Continuar' : 'Entendido'}
        </Button>
      </div>
    </footer>
  );
}
