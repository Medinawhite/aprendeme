import type { LabStep } from '../content/types';
import { Echo } from '../mascot';
import { LevelTag, Markdown } from '../ui';
import styles from './steps.module.css';

const MODES = { guided: 'Lab guiado', editor: 'Lab con editor', troubleshoot: 'Troubleshooting' } as const;

/** Vista previa de un lab mientras no existe la consola simulada: enunciado y objetivos. */
export function LabPreviewView({ step, labelId, skippable }: { step: LabStep; labelId: string; skippable: boolean }) {
  return (
    <div className={styles.step}>
      <div className={styles.lab}>
        <p className={styles.hint} style={{ margin: 0 }}>
          {MODES[step.mode]} {step.level && <LevelTag level={step.level} />}
        </p>
        <h1 className={styles.theoryTitle} id={labelId}>
          {step.title}
        </h1>
        <Markdown text={step.brief} className={styles.body} />
        <h2 className={styles.colTitle}>Objetivos</h2>
        <ol className={styles.goals}>
          {step.goals.map((g, i) => (
            <li key={i}>
              <Markdown inline text={g.text} />
            </li>
          ))}
        </ol>
      </div>
      <div className={styles.notice}>
        <Echo state="hint" size={64} decorative />
        <p>
          {skippable
            ? 'La consola simulada todavía no está lista. Lee el enunciado y sigue: el lab quedará pendiente.'
            : 'La consola simulada todavía no está lista. Este troubleshooting se podrá completar cuando llegue.'}
        </p>
      </div>
    </div>
  );
}
