import type { CSSProperties } from 'react';
import { Link } from 'react-router';
import { Plus } from 'lucide-react';
import type { UnitContent } from '@core/content';
import type { UnitProgress } from '@core/progress';
import { ContentIcon, ProgressBar } from '@core/ui';
import { levelRange, percent, unitSummary } from '../format';
import { paths } from '../paths';
import styles from './UnitCard.module.css';

/** Tarjeta grande de una unidad en Inicio (academia-spec §11.1). */
export function UnitCard({ unit, progress }: { unit: UnitContent; progress: UnitProgress }) {
  const { entry, stats } = unit;
  const where =
    progress.currentModuleIndex === undefined
      ? 'Unidad completada'
      : progress.started
        ? `vas por el Módulo ${progress.currentModuleIndex + 1}`
        : 'sin empezar';
  return (
    <Link to={paths.unit(entry.id)} className={styles.card} style={{ '--unit': entry.color } as CSSProperties}>
      <span className={styles.iconBox}>
        <ContentIcon name={entry.icon} size={46} strokeWidth={1.8} />
      </span>
      <span className={styles.body}>
        <span className={styles.titleRow}>
          <span className={styles.title}>{entry.title}</span>
          <span className={styles.meta}>{unitSummary(stats)}</span>
        </span>
        <span className={styles.tagline}>{entry.tagline}</span>
        <ProgressBar value={progress.ratio} label={`Progreso en ${entry.title}`} />
        <span className={styles.foot}>
          <span>
            {percent(progress.ratio)} · {where}
          </span>
          <span className={styles.levels}>
            <span aria-hidden="true">{levelRange(stats.levels)}</span>
            <span className="visually-hidden">Niveles: {stats.levels.join(', ')}</span>
          </span>
        </span>
      </span>
    </Link>
  );
}

/** Hueco para la siguiente unidad que se añada. */
export function NextUnitCard() {
  return (
    <div className={styles.next}>
      <span className={styles.nextIcon} aria-hidden="true">
        <Plus size={24} />
      </span>
      <span className={styles.nextTitle}>Próxima unidad</span>
      <span>Cuando añadas una tecnología nueva aparecerá aquí, con su propio color.</span>
    </div>
  );
}
