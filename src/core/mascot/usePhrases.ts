import { useCallback, useRef } from 'react';
import type { EchoState, MascotConfig } from '../content/types';
import { pickPhrase } from './phrases';

/** Devuelve `say(state)`: una frase de Echo al azar para ese estado, sin repetir la anterior (academia-spec §10). */
export function usePhrases(mascot: MascotConfig): (state: EchoState) => string {
  const last = useRef<Partial<Record<EchoState, string>>>({});
  return useCallback(
    (state: EchoState) => {
      const phrase = pickPhrase(mascot, state, last.current[state]);
      last.current[state] = phrase;
      return phrase;
    },
    [mascot],
  );
}
