import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { SimResult, TermLine } from '../sim/types';
import styles from './lab.module.css';

export interface TerminalHandle {
  /** Escribe un comando en el prompt sin ejecutarlo (líneas de la solución). */
  insert(text: string): void;
  focus(): void;
}

interface Entry {
  id: number;
  line: TermLine;
  /** Prompt con el que se escribió (líneas `cmd`). */
  prompt?: string;
}

interface TerminalProps {
  /** Ejecuta una línea en el simulador. */
  exec(line: string): SimResult;
  prompt: string;
  complete?(partial: string): string[];
  welcome?: TermLine[];
  label?: string;
}

const MAX_LINES = 2000;

/** Ids de las líneas pintadas (solo para las `key` de React). */
let nextId = 0;
const make = (line: TermLine, prompt?: string): Entry => ({ id: nextId++, line, ...(prompt !== undefined ? { prompt } : {}) });

/** Prompt coloreado: `usuario@host` en verde y la ruta en azul (academia-spec §7.2). */
function Prompt({ text }: { text: string }) {
  const m = /^([^@\s]+@[^:\s]+):(.*?)([$#] )$/.exec(text);
  if (!m) return <span className={styles.promptPlain}>{text}</span>;
  return (
    <>
      <span className={styles.promptUser}>{m[1]}</span>:<span className={styles.promptPath}>{m[2]}</span>
      {m[3]}
    </>
  );
}

/** Terminal simulada: historial con ↑/↓, Tab, Ctrl+L y Ctrl+C. No ejecuta nada real. */
export const Terminal = forwardRef<TerminalHandle, TerminalProps>(function Terminal({ exec, prompt, complete, welcome, label = 'terminal · simulada' }, ref) {
  const [entries, setEntries] = useState<Entry[]>(() => (welcome ?? []).map((l) => make(l)));
  const [value, setValue] = useState('');
  const history = useRef<string[]>([]);
  const cursor = useRef<number | null>(null);
  const draft = useRef('');
  const input = useRef<HTMLInputElement>(null);
  const scroller = useRef<HTMLDivElement>(null);

  useImperativeHandle(ref, () => ({
    insert(text) {
      // Foco síncrono: si se teclea justo después del clic, las teclas ya van al prompt.
      input.current?.focus({ preventScroll: true });
      setValue(text);
      requestAnimationFrame(() => input.current?.setSelectionRange(text.length, text.length));
    },
    focus: () => input.current?.focus(),
  }));

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [entries]);

  useEffect(() => {
    input.current?.focus({ preventScroll: true });
  }, []);

  const append = (list: Entry[]) => setEntries((prev) => [...prev, ...list].slice(-MAX_LINES));

  const submit = () => {
    const line = value;
    const echo = make({ text: line, kind: 'cmd' }, prompt);
    setValue('');
    cursor.current = null;
    if (line.trim()) {
      if (history.current[history.current.length - 1] !== line) history.current.push(line);
    }
    const res = exec(line);
    const out = res.lines.map((l) => make(l));
    if (res.clear) setEntries(out);
    else append([echo, ...out]);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submit();
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const h = history.current;
      if (!h.length) return;
      e.preventDefault();
      if (cursor.current === null) draft.current = value;
      let c = cursor.current ?? h.length;
      c = e.key === 'ArrowUp' ? Math.max(0, c - 1) : c + 1;
      if (c >= h.length) {
        cursor.current = null;
        setValue(draft.current);
      } else {
        cursor.current = c;
        setValue(h[c]!);
      }
    } else if (e.key === 'Tab') {
      e.preventDefault();
      if (!complete) return;
      const options = complete(value);
      if (options.length === 1) setValue(`${options[0]} `);
      else if (options.length > 1) {
        const words = options.map((o) => o.split(/\s+/).pop() ?? o);
        let common = options[0]!;
        for (const o of options) while (!o.startsWith(common)) common = common.slice(0, -1);
        if (common.length > value.length) setValue(common);
        else append([make({ text: value, kind: 'cmd' }, prompt), make({ text: words.join('  '), kind: 'dim' })]);
      }
    } else if (e.ctrlKey && (e.key === 'l' || e.key === 'L')) {
      e.preventDefault();
      setEntries([]);
    } else if (e.ctrlKey && (e.key === 'c' || e.key === 'C') && input.current?.selectionStart === input.current?.selectionEnd) {
      e.preventDefault();
      append([make({ text: `${value}^C`, kind: 'cmd' }, prompt)]);
      setValue('');
      cursor.current = null;
    }
  };

  return (
    <div className={styles.terminal} data-keys="off">
      <div className={styles.termBar} aria-hidden="true">
        <span className={styles.dot} style={{ background: '#F87171' }} />
        <span className={styles.dot} style={{ background: '#F5C542' }} />
        <span className={styles.dot} style={{ background: '#4ADE80' }} />
        <span className={styles.termLabel}>{label}</span>
      </div>
      {/* Clic en cualquier parte de la salida enfoca el prompt (sin robar una selección de texto). */}
      <div
        ref={scroller}
        className={styles.termBody}
        onMouseUp={() => {
          if (!window.getSelection()?.toString()) input.current?.focus({ preventScroll: true });
        }}
      >
        <div role="log" aria-label="Salida de la terminal" aria-live="polite">
          {entries.map((e) => (
            <div key={e.id} className={styles.termLine} data-kind={e.line.kind ?? 'out'}>
              {e.line.kind === 'cmd' ? (
                <>
                  <Prompt text={e.prompt ?? ''} />
                  {e.line.text}
                </>
              ) : (
                e.line.text || ' '
              )}
            </div>
          ))}
        </div>
        <div className={styles.termInputRow}>
          <label htmlFor="term-input" className={styles.termPrompt}>
            <Prompt text={prompt} />
          </label>
          <input
            id="term-input"
            ref={input}
            className={styles.termInput}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={onKeyDown}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            aria-label="Comando"
          />
        </div>
      </div>
    </div>
  );
});
