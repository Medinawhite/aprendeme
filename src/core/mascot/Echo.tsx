import { useEffect, useRef, useState } from 'react';
import type { EchoState } from '../content/types';
import { ECHO_SVGS } from './echoSvgs';
import styles from './Echo.module.css';

const STATE_LABELS: Record<EchoState, string> = {
  idle: 'tranquilo, con su portátil',
  success: 'celebrando un acierto',
  fail: 'preocupado por un error',
  hint: 'pensando en una pista',
  achievement: 'asombrado por un logro',
  interviewer: 'con corbata, haciendo de entrevistador',
};

interface EchoProps {
  state?: EchoState;
  /** Ancho en píxeles; el alto se calcula con la proporción del dibujo. */
  size?: number;
  /** `true` si Echo es solo decoración y el texto de al lado ya lo explica todo. */
  decorative?: boolean;
  className?: string;
}

/** Echo, la mascota de Aprendeme (academia-spec §10). Rebota 200 ms al cambiar de estado. */
export function Echo({ state = 'idle', size = 96, decorative = false, className }: EchoProps) {
  const [bounce, setBounce] = useState(false);
  const prev = useRef(state);

  useEffect(() => {
    if (prev.current === state) return;
    prev.current = state;
    setBounce(true);
    const t = window.setTimeout(() => setBounce(false), 220);
    return () => window.clearTimeout(t);
  }, [state]);

  const svg = ECHO_SVGS[state] ?? ECHO_SVGS.idle ?? '';
  const a11y = decorative
    ? { 'aria-hidden': true as const }
    : { role: 'img', 'aria-label': `Echo, la mascota, ${STATE_LABELS[state]}` };

  return (
    <span
      {...a11y}
      data-state={state}
      className={[styles.echo, bounce && styles.bounce, className].filter(Boolean).join(' ')}
      style={{ width: size }}
      // SVG propio del proyecto (design/echo), de confianza.
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
