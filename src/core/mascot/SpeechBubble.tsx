import type { ReactNode } from 'react';
import styles from './SpeechBubble.module.css';

/** Bocadillo de Echo. */
export function SpeechBubble({ children, small }: { children: ReactNode; small?: boolean }) {
  return <div className={[styles.bubble, small && styles.small].filter(Boolean).join(' ')}>{children}</div>;
}
