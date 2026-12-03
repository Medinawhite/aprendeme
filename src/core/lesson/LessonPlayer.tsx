import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { useNavigate } from 'react-router';
import { X } from 'lucide-react';
import type { Lesson, MascotConfig, Step } from '../content/types';
import { Echo, SpeechBubble } from '../mascot';
import { Button, ButtonLink, LevelTag, Markdown } from '../ui';
import {
  advance,
  currentItem,
  isFinished,
  recordOutcome,
  segments,
  startAttempt,
  stepById,
  summarize,
  type LessonAttempt,
  type LessonSummary,
  type StepOutcome,
} from './engine';
import { StepStage } from './StepStage';
import styles from './LessonPlayer.module.css';

export interface LessonPlayerProps {
  lesson: Lesson;
  unitTitle: string;
  unitColor: string;
  diagrams: Record<string, string>;
  mascot: MascotConfig;
  /** Intento guardado para retomar (ya validado con `restoreAttempt`). */
  initialAttempt?: LessonAttempt;
  /** Adónde lleva «cerrar» (el mapa de la unidad). */
  exitTo: string;
  /** Lección sugerida al terminar. */
  next?: { to: string; title: string };
  onSave(attempt: LessonAttempt): void;
  onFinish(summary: LessonSummary): void;
  /** «Repetir lección»: descarta el intento guardado. */
  onRestart(): void;
}

type Phase = 'context' | 'steps' | 'summary';

const stepLabel = (s: Step | undefined) =>
  !s ? '' : s.type === 'theory' || s.type === 'lab' ? s.title : 'prompt' in s && s.prompt ? s.prompt : s.type === 'fill' ? s.template : '';

/** Reproductor de lecciones (academia-spec §6 y §11.3). */
export function LessonPlayer(props: LessonPlayerProps) {
  const { lesson, unitTitle, unitColor, diagrams, mascot, initialAttempt, exitTo, next, onSave, onFinish, onRestart } = props;
  const navigate = useNavigate();
  const [attempt, setAttempt] = useState<LessonAttempt>(() => initialAttempt ?? startAttempt(lesson));
  const [phase, setPhase] = useState<Phase>(() => (lesson.context && !initialAttempt ? 'context' : 'steps'));
  const [summary, setSummary] = useState<LessonSummary>();
  const dirty = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);

  const item = currentItem(attempt);
  const step = item ? stepById(lesson, item.stepId) : undefined;
  const level = step?.level ?? lesson.level;

  const exit = useCallback(() => navigate(exitTo), [navigate, exitTo]);
  const requestExit = useCallback(
    (isDirty = dirty.current) => {
      if (isDirty) dialog.current?.showModal();
      else exit();
    },
    [exit],
  );
  const setDirty = useCallback((d: boolean) => {
    dirty.current = d;
  }, []);

  // El intento vigente, actualizado de forma síncrona: «registrar resultado» y «avanzar» pueden
  // encadenarse en el mismo clic, y los efectos (guardar, terminar) no deben ir dentro de setState.
  const latest = useRef(attempt);
  const commit = (next: LessonAttempt) => {
    latest.current = next;
    setAttempt(next);
  };

  const onOutcome = (outcome: StepOutcome) => {
    const next = recordOutcome(latest.current, outcome);
    commit(next);
    onSave(next);
  };

  const onContinue = () => {
    const next = advance(latest.current);
    commit(next);
    if (isFinished(next)) {
      const s = summarize(lesson, next);
      setSummary(s);
      setPhase('summary');
      onFinish(s);
    } else {
      onSave(next);
    }
  };

  const restart = () => {
    onRestart();
    commit(startAttempt(lesson));
    setSummary(undefined);
    setPhase(lesson.context ? 'context' : 'steps');
  };

  // Esc fuera de los pasos (contexto y resumen): salir directamente.
  useEffect(() => {
    if (phase === 'steps') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) exit();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [phase, exit]);

  const segs = segments(attempt);
  const done = Math.min(attempt.position, attempt.queue.length);

  return (
    <div className={styles.player} style={{ '--unit': unitColor } as CSSProperties}>
      <header className={styles.header}>
        <button type="button" className={styles.close} onClick={() => requestExit()} aria-label="Salir de la lección">
          <X size={22} aria-hidden="true" />
        </button>
        <div
          className={styles.bar}
          role="progressbar"
          aria-label="Progreso de la lección"
          aria-valuemin={0}
          aria-valuemax={segs.length}
          aria-valuenow={done}
          aria-valuetext={`Paso ${Math.min(done + 1, segs.length)} de ${segs.length}`}
        >
          {segs.map((s, i) => (
            <span key={i} className={styles.seg} data-state={phase === 'context' && s === 'current' ? 'pending' : s} />
          ))}
        </div>
        <span className={styles.tag}>
          {unitTitle} · {phase === 'steps' ? level : lesson.level}
        </span>
      </header>

      {phase === 'context' && (
        <main className={styles.main}>
          <div className={styles.intro}>
            <div className={styles.introHead}>
              <Echo state="idle" size={120} />
              <SpeechBubble>
                <Markdown inline text={lesson.context ?? ''} />
              </SpeechBubble>
            </div>
            <h1 className={styles.introTitle}>{lesson.title}</h1>
            <p className={styles.meta}>
              <LevelTag level={lesson.level} />
              <span>{lesson.minutes} min</span>
              <span>{lesson.steps.length} pasos</span>
            </p>
            <div className={styles.actions}>
              <Button autoFocus onClick={() => setPhase('steps')}>
                Empezar
              </Button>
            </div>
          </div>
        </main>
      )}

      {phase === 'steps' && step && item && (
        <StepStage
          key={attempt.position}
          step={step}
          item={item}
          lessonKind={lesson.kind ?? 'lesson'}
          diagrams={diagrams}
          mascot={mascot}
          exitTo={exitTo}
          eyebrow={`${lesson.title} · paso ${attempt.position + 1} de ${attempt.queue.length}`}
          onOutcome={onOutcome}
          onContinue={onContinue}
          onExitRequest={requestExit}
          onDirtyChange={setDirty}
        />
      )}

      {phase === 'summary' && summary && (
        <Summary lesson={lesson} summary={summary} exitTo={exitTo} next={next} onRestart={restart} />
      )}

      <dialog ref={dialog} className={styles.dialog} aria-labelledby="exit-title">
        <h2 id="exit-title" className={styles.dialogTitle}>
          ¿Salir de la lección?
        </h2>
        <p className={styles.dialogText}>Tienes una respuesta sin comprobar. Lo demás está guardado y podrás seguir donde lo dejaste.</p>
        <form method="dialog" className={styles.actions}>
          <Button type="submit" variant="secondary" autoFocus>
            Seguir aquí
          </Button>
          <Button type="button" onClick={exit}>
            Salir
          </Button>
        </form>
      </dialog>
    </div>
  );
}

function Summary({
  lesson,
  summary,
  exitTo,
  next,
  onRestart,
}: {
  lesson: Lesson;
  summary: LessonSummary;
  exitTo: string;
  next?: { to: string; title: string };
  onRestart(): void;
}) {
  const pct = Math.round(summary.score * 100);
  const great = summary.score >= 0.7;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <main className={styles.main}>
      <div className={styles.intro}>
        <div className={styles.introHead}>
          <Echo state={great ? 'success' : 'idle'} size={120} />
          <div>
            <p className={styles.eyebrow}>Lección completada</p>
            <h1 ref={heading} tabIndex={-1} className={styles.introTitle}>
              {lesson.title}
            </h1>
          </div>
        </div>

        {summary.answerable > 0 && (
          <div className={styles.score}>
            <p className={styles.stat}>
              <span className={styles.statValue}>{pct} %</span>
              <span className={styles.statLabel}>de aciertos a la primera</span>
            </p>
            <p className={styles.stat}>
              <span className={styles.statValue}>
                {summary.firstTry} / {summary.answerable}
              </span>
              <span className={styles.statLabel}>preguntas acertadas a la primera</span>
            </p>
          </div>
        )}

        {summary.toReview.length > 0 && (
          <section aria-labelledby="sum-review">
            <h2 id="sum-review" className={styles.sectionTitle}>
              A repasar
            </h2>
            <ul className={styles.reviewList}>
              {summary.toReview.map((id) => (
                <li key={id}>
                  <Markdown inline text={stepLabel(stepById(lesson, id))} />
                </li>
              ))}
            </ul>
          </section>
        )}

        {summary.skippedLabs.length > 0 && (
          <p className={styles.meta}>
            {summary.skippedLabs.length === 1 ? 'El lab ha quedado pendiente' : `${summary.skippedLabs.length} labs han quedado pendientes`}: podrás
            hacerlo cuando la consola simulada esté lista.
          </p>
        )}

        <div className={styles.actions}>
          {next && <ButtonLink to={next.to}>Siguiente: {next.title}</ButtonLink>}
          <Button variant="secondary" onClick={onRestart}>
            Repetir lección
          </Button>
          <ButtonLink to={exitTo} variant="secondary">
            Volver al mapa
          </ButtonLink>
        </div>
      </div>
    </main>
  );
}
