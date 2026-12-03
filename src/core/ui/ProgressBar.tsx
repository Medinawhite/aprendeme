import type { CSSProperties } from 'react';
import styles from './ProgressBar.module.css';

interface ProgressBarProps {
  value: number; // 0..1
  label: string; // nombre accesible
  color?: string;
  thin?: boolean;
  className?: string;
}

export function ProgressBar({ value, label, color, thin, className }: ProgressBarProps) {
  const pct = Math.round(Math.max(0, Math.min(1, value)) * 100);
  const style = color ? ({ '--bar-color': color } as CSSProperties) : undefined;
  return (
    <div
      className={[styles.track, thin && styles.thin, className].filter(Boolean).join(' ')}
      style={style}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
    >
      <span className={styles.fill} style={{ width: `${pct}%` }} />
    </div>
  );
}
