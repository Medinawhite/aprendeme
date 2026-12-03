import type { Draft } from '../lesson/answers';

/** Props comunes de los pasos con respuesta. Los componentes son controlados: el reproductor guarda el borrador. */
export interface AnswerProps<S> {
  step: S;
  draft: Draft;
  onChange(d: Draft): void;
  /** Tras «Comprobar»: se bloquea la respuesta y se resalta la correcta. */
  revealed?: { correct: boolean };
  /** Orden de presentación (índices originales), para mcq, predict y order. */
  order?: number[];
  /** id del título del paso, para etiquetar el grupo de respuestas. */
  labelId: string;
}
