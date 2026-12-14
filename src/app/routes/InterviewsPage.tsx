import { useCatalog } from '@core/content';
import { Echo, SpeechBubble } from '@core/mascot';
import { useSave } from '@core/progress';
import { Card } from '@core/ui';
import { InterviewRows } from '../components/InterviewRows';
import { NotFoundPage } from './placeholders';
import styles from './placeholders.module.css';

/** Entrevistas de todas las unidades (enlace «Entrevistas» de la cabecera). */
export function InterviewsPage() {
  const catalog = useCatalog();
  const save = useSave();
  const units = catalog.units.filter((u) => u.stats.interviews > 0);
  if (!units.length) return <NotFoundPage />;
  return (
    <div className={styles.wrap}>
      <div className={styles.card}>
        <Echo state="interviewer" size={110} />
        <div className={styles.body}>
          <h1 className={styles.title}>Entrevistas</h1>
          <SpeechBubble small>
            Dos por unidad: Junior y Mid. Sin reloj, pero con preguntas abiertas, rápidas y algún problema real en la consola.
          </SpeechBubble>
        </div>
      </div>
      {units.map((u) => (
        <Card key={u.entry.id} aria-labelledby={`iv-${u.entry.id}`}>
          <h2 id={`iv-${u.entry.id}`} className={styles.title} style={{ fontSize: 'var(--fs-h4)', marginBottom: 'var(--space-3)' }}>
            {u.entry.title}
          </h2>
          <InterviewRows unit={u} save={save} />
        </Card>
      ))}
    </div>
  );
}
