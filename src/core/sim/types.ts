/** Contrato de los simuladores de consola (academia-spec §4.2). El núcleo solo conoce esta interfaz. */

export interface TermLine {
  text: string;
  kind?: 'out' | 'err' | 'ok' | 'dim' | 'warn' | 'cmd';
}

export interface SimResult {
  /** Salida a pintar. */
  lines: TermLine[];
  /** Limpiar la terminal (comando `clear`). */
  clear?: boolean;
  /** Eventos emitidos (academia-spec §4.4, check `event`). */
  events?: string[];
}

export interface UnitSimulator<State = unknown> {
  id: string;
  createState(setup: unknown, files: Record<string, string>): State;
  /** Muta el estado y devuelve la salida. Determinista. */
  run(state: State, line: string): SimResult;
  prompt(state: State): string;
  setFile(state: State, path: string, content: string): void;
  getFile(state: State, path: string): string | undefined;
  // `any`: cada unidad define la forma del argumento de sus checks (p. ej. docker-spec §4.13).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  checks: Record<string, (state: State, arg: any) => boolean>;
  complete?(state: State, partial: string): string[];
  welcome?(state: State): TermLine[];
}
