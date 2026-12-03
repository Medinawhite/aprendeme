import { Check, Eye, Lightbulb, RotateCcw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { LabStep, MascotConfig } from '../content/types';
import { Echo, usePhrases } from '../mascot';
import type { UnitSimulator } from '../sim/types';
import { Button, LevelTag, Markdown } from '../ui';
import { Editor } from './Editor';
import { createLabSession, evaluateGoals, runCommand, writeFile, type LabSession } from './session';
import { Terminal, type TerminalHandle } from './Terminal';
import styles from './lab.module.css';

export interface LabResult {
  usedHints: number;
  usedSolution: boolean;
}

interface LabViewProps {
  step: LabStep;
  simulator: UnitSimulator;
  mascot: MascotConfig;
  labelId: string;
  eyebrow: string;
  /** Lab de una lección normal: se puede dejar para más tarde. En un troubleshooting, no. */
  skippable: boolean;
  onComplete(result: LabResult): void;
  onSkip(): void;
  /** Hay trabajo en la consola que se perdería al salir. */
  onDirtyChange(dirty: boolean): void;
}

const MODES = { guided: 'Lab guiado', editor: 'Editor + consola', troubleshoot: 'Troubleshooting' } as const;
const hidden = (p: string) => /(^|\/)(node_modules|\.git)\//.test(p) || p.endsWith('/.keep');

/** Lab con consola simulada (academia-spec §7): enunciado, objetivos, pistas, editor y terminal. */
export function LabView({ step, simulator, mascot, labelId, eyebrow, skippable, onComplete, onSkip, onDirtyChange }: LabViewProps) {
  const say = usePhrases(mascot);
  // La sesión es un objeto mutable (el simulador muta su estado); `version` fuerza el repintado.
  const [session, setSession] = useState<LabSession>(() => createLabSession(simulator, step));
  const terminal = useRef<TerminalHandle>(null);
  const [run, setRun] = useState(0);
  const [, setVersion] = useState(0);
  const bump = () => setVersion((v) => v + 1);
  const [hintsUsed, setHintsUsed] = useState(0);
  const [usedSolution, setUsedSolution] = useState(false);
  const [showSolution, setShowSolution] = useState(false);
  const [celebration, setCelebration] = useState<string>();
  const [announce, setAnnounce] = useState('');
  const confirmDialog = useRef<HTMLDialogElement>(null);

  const s = session;
  const done = [...s.done];
  const total = step.goals.length;
  const completed = done.filter(Boolean).length;
  const complete = completed === total;

  const editable = useMemo(() => step.editable ?? [], [step.editable]);
  const paths = useMemo(() => {
    const all = Object.keys(step.files ?? {}).filter((p) => !hidden(p));
    return [...editable.filter((p) => all.includes(p)), ...all.filter((p) => !editable.includes(p))];
  }, [step.files, editable]);
  const showEditor = editable.length > 0;
  const [active, setActive] = useState(() => step.openFile ?? editable[0] ?? paths[0] ?? '');
  const files = Object.fromEntries(paths.map((p) => [p, simulator.getFile(s.state, p) ?? '']));

  const afterChange = useCallback((sess: LabSession) => {
    const fresh = evaluateGoals(sess);
    if (fresh.length) {
      setAnnounce(`Objetivo cumplido: ${fresh.map((i) => step.goals[i]!.text.replace(/`/g, '')).join('; ')}`);
      if (sess.done.every(Boolean)) setCelebration(say('success'));
    }
    bump();
  }, [say, step.goals]);

  useEffect(() => {
    onDirtyChange(false);
  }, [onDirtyChange]);

  const exec = (line: string) => {
    const res = runCommand(session, line);
    if (line.trim()) onDirtyChange(!session.done.every(Boolean));
    afterChange(session);
    return res;
  };

  // Cambios en el editor: los objetivos se evalúan con un pequeño retardo (academia-spec §4.4).
  const debounce = useRef<number | undefined>(undefined);
  const onEdit = (path: string, content: string) => {
    writeFile(session, path, content);
    onDirtyChange(!session.done.every(Boolean));
    window.clearTimeout(debounce.current);
    debounce.current = window.setTimeout(() => afterChange(session), 300);
  };
  useEffect(() => () => window.clearTimeout(debounce.current), []);

  const restoreFile = (path: string) => {
    writeFile(session, path, step.files?.[path] ?? '');
    afterChange(session);
  };

  const resetLab = () => {
    window.clearTimeout(debounce.current);
    setSession(createLabSession(simulator, step));
    setCelebration(undefined);
    setRun((r) => r + 1);
    onDirtyChange(false);
  };

  const nextHint = () => setHintsUsed((n) => Math.min(step.hints.length, n + 1));

  const revealSolution = () => {
    confirmDialog.current?.close();
    setUsedSolution(true);
    setShowSolution(true);
  };

  const applySolutionFile = (path: string, content: string) => {
    writeFile(session, path, content);
    setActive(path);
    afterChange(session);
  };

  const bubble = celebration
    ? celebration
    : hintsUsed > 0
      ? step.hints[hintsUsed - 1]!
      : 'Los objetivos se marcan solos en cuanto el estado de la consola los cumple. Si te atascas, pídeme una pista.';
  const echoState = celebration ? 'success' : hintsUsed > 0 ? 'hint' : 'idle';

  return (
    <>
      <div className={styles.lab}>
        <aside className={styles.side} aria-labelledby={labelId}>
          <p className={styles.eyebrow}>
            {eyebrow} · {MODES[step.mode]} {step.level && <LevelTag level={step.level} />}
          </p>
          <h1 id={labelId} className={styles.title}>
            {step.title}
          </h1>
          <Markdown text={step.brief} className={styles.brief} />

          <section aria-labelledby="lab-goals">
            <h2 id="lab-goals" className={styles.goalsTitle}>
              Objetivos · {completed} de {total}
            </h2>
            <ol className={styles.goals}>
              {step.goals.map((g, i) => (
                <li key={i} className={styles.goal} data-done={done[i] || undefined}>
                  <span className={styles.goalMark} aria-hidden="true">
                    {done[i] && <Check size={14} strokeWidth={3} />}
                  </span>
                  <span>
                    <span className="visually-hidden">{done[i] ? 'Cumplido: ' : 'Pendiente: '}</span>
                    <Markdown inline text={g.text} />
                  </span>
                </li>
              ))}
            </ol>
            <p className="visually-hidden" aria-live="polite">
              {announce}
            </p>
          </section>

          <div className={styles.echo} aria-live="polite">
            <Echo state={echoState} size={64} decorative />
            <p className={styles.echoText}>
              {hintsUsed > 0 && !celebration && (
                <span className={styles.hintCount}>
                  Pista {hintsUsed} de {step.hints.length}:{' '}
                </span>
              )}
              <Markdown inline text={bubble} />
            </p>
          </div>

          <div className={styles.sideActions}>
            {step.hints.length > 0 && (
              <Button variant="secondary" onClick={nextHint} disabled={hintsUsed >= step.hints.length || complete}>
                <Lightbulb size={16} aria-hidden="true" /> {hintsUsed === 0 ? 'Pista' : hintsUsed >= step.hints.length ? 'No hay más pistas' : 'Otra pista'}
              </Button>
            )}
            {!showSolution && (
              <Button variant="secondary" onClick={() => confirmDialog.current?.showModal()}>
                <Eye size={16} aria-hidden="true" /> Ver solución
              </Button>
            )}
            <Button variant="secondary" onClick={resetLab}>
              <RotateCcw size={16} aria-hidden="true" /> Reiniciar lab
            </Button>
          </div>

          {showSolution && (
            <section className={styles.solution} aria-labelledby="lab-solution">
              <h2 id="lab-solution" className={styles.goalsTitle}>
                Solución
              </h2>
              {Object.entries(step.solutionFiles ?? {}).map(([path, content]) => (
                <div key={path} className={styles.solFile}>
                  <div className={styles.solFileHead}>
                    <code>{path}</code>
                    {editable.includes(path) && (
                      <button type="button" className={styles.linkBtn} onClick={() => applySolutionFile(path, content)}>
                        Usar en el editor
                      </button>
                    )}
                  </div>
                  <pre className={styles.solCode}>{content}</pre>
                </div>
              ))}
              <p className={styles.solNote}>Pulsa un comando para escribirlo en la terminal (no se ejecuta solo):</p>
              <ul className={styles.solCmds}>
                {step.solution.map((cmd, i) => (
                  <li key={i}>
                    <button type="button" className={styles.solCmd} onClick={() => terminal.current?.insert(cmd)}>
                      <span aria-hidden="true">$ </span>
                      {cmd}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </aside>

        <section className={styles.work} aria-label="Consola del lab">
          {showEditor && (
            <Editor
              key={`ed-${run}`}
              files={files}
              paths={paths}
              editable={editable}
              active={active}
              onActive={setActive}
              onChange={onEdit}
              onRestore={restoreFile}
            />
          )}
          <Terminal
            key={`term-${run}`}
            ref={terminal}
            exec={exec}
            prompt={simulator.prompt(s.state)}
            {...(simulator.complete ? { complete: (p: string) => simulator.complete!(s.state, p) } : {})}
            {...(simulator.welcome ? { welcome: simulator.welcome(s.state) } : {})}
          />
        </section>
      </div>

      <footer className={styles.footer}>
        <div className={styles.footerInner}>
          <p className={styles.footerNote} data-complete={complete || undefined}>
            {complete ? (step.outro ? <Markdown inline text={step.outro} /> : '¡Lab completado!') : 'Los objetivos se marcan solos en cuanto el estado de la consola los cumple.'}
          </p>
          {skippable && !complete && (
            <Button variant="secondary" onClick={onSkip}>
              Saltar el lab
            </Button>
          )}
          <Button disabled={!complete} onClick={() => onComplete({ usedHints: hintsUsed, usedSolution })}>
            {complete ? 'Continuar' : `Completar lab · ${completed}/${total}`}
          </Button>
        </div>
      </footer>

      <dialog ref={confirmDialog} className={styles.dialog} aria-labelledby="sol-title">
        <h2 id="sol-title" className={styles.dialogTitle}>
          ¿Seguro? Echo suspirará
        </h2>
        <p className={styles.dialogText}>Verás los comandos y ficheros de la solución. Podrás completar el lab igualmente, pero quedará registrado que la miraste.</p>
        <form method="dialog" className={styles.dialogActions}>
          <Button type="submit" variant="secondary" autoFocus>
            Mejor no
          </Button>
          <Button type="button" onClick={revealSolution}>
            Ver solución
          </Button>
        </form>
      </dialog>
    </>
  );
}
