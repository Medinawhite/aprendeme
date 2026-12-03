import type { ReactNode } from 'react';
import { Link } from 'react-router';
import styles from './RowLink.module.css';

export type RowTone = 'meta' | 'ok' | 'muted' | 'warn' | 'brand';

export function RowList({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <ul className={styles.list} aria-label={label}>
      {children}
    </ul>
  );
}

/** Fila enlazada de las tarjetas (recomendaciones, entrevistas). */
export function RowLink({ to, label, aside, tone = 'meta' }: { to: string; label: ReactNode; aside: ReactNode; tone?: RowTone }) {
  return (
    <li>
      <Link to={to} className={styles.row}>
        <span>{label}</span>
        <span className={styles[tone]}>{aside}</span>
      </Link>
    </li>
  );
}
