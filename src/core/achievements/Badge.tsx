import type { CSSProperties } from 'react';
import { ContentIcon } from '../ui/Icon';
import type { AchievementView } from './progress';
import styles from './Badge.module.css';

interface BadgeProps {
  view: AchievementView;
  /** Color de la insignia desbloqueada (el de su unidad o el de marca). */
  color: string;
  /** Fila con descripción y estado visibles (pantalla Logros), en vez de solo la insignia. */
  detailed?: boolean;
}

const dateFmt = new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'short', year: 'numeric' });

/** Insignia de logro: a color si está desbloqueada; gris y con progreso n/m si está pendiente (academia-spec §9.2). */
export function AchievementBadge({ view, color, detailed = false }: BadgeProps) {
  const { achievement: a, unlockedAt, progress } = view;
  const unlocked = Boolean(unlockedAt);
  const status = unlocked
    ? 'desbloqueado'
    : progress
      ? `pendiente, ${progress.current} de ${progress.target}`
      : 'pendiente';
  if (detailed) {
    return (
      <li className={[styles.row, !unlocked && styles.pending].filter(Boolean).join(' ')} style={{ '--badge-color': color } as CSSProperties}>
        <span className={styles.icon} aria-hidden="true">
          {unlocked || !progress ? <ContentIcon name={a.icon} size={30} /> : `${progress.current}/${progress.target}`}
        </span>
        <span className={styles.rowText}>
          <span className={styles.rowTitle}>{a.title}</span>
          <span className={styles.rowDesc}>{a.description}</span>
          <span className={styles.rowStatus}>
            {unlocked ? (
              <>
                <span aria-hidden="true">✓ </span>Desbloqueado el {dateFmt.format(new Date(unlockedAt!))}
              </>
            ) : progress ? (
              <>
                <span className="visually-hidden">Pendiente: </span>
                {progress.current} de {progress.target}
              </>
            ) : (
              'Pendiente'
            )}
          </span>
        </span>
      </li>
    );
  }
  return (
    <li
      className={[styles.badge, !unlocked && styles.pending].filter(Boolean).join(' ')}
      style={{ '--badge-color': color } as CSSProperties}
      title={a.description}
    >
      <span className={styles.icon} aria-hidden="true">
        {unlocked || !progress ? <ContentIcon name={a.icon} size={30} /> : `${progress.current}/${progress.target}`}
      </span>
      <span className={styles.title}>
        {a.title}
        <span className="visually-hidden">
          {' '}
          ({status}). {a.description}
        </span>
      </span>
    </li>
  );
}
