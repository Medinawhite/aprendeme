import { RotateCcw } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Echo } from '../mascot';
import type { UnitSimulator } from '../sim/types';
import { Button } from '../ui';
import { Editor } from './Editor';
import { Terminal } from './Terminal';
import labStyles from './lab.module.css';
import styles from './sandbox.module.css';

export interface SandboxConfig {
  setup: unknown;
  files?: Record<string, string>;
}

interface SandboxViewProps {
  /** Clave del estado guardado (la unidad): al volver al sandbox se recupera. */
  id: string;
  title: string;
  simulator: UnitSimulator;
  config: SandboxConfig;
}

/** Estado de cada sandbox mientras dure la sesión de la pestaña (academia-spec §7.5). No va al progreso. */
const sessions = new Map<string, { state: unknown; run: number }>();
const hidden = (p: string) => /(^|\/)(node_modules|\.git)\//.test(p) || p.endsWith('/.keep');

function openSession(id: string, simulator: UnitSimulator, config: SandboxConfig, fresh = false) {
  const prev = sessions.get(id);
  if (prev && !fresh) return prev;
  const s = { state: simulator.createState(config.setup ?? null, { ...(config.files ?? {}) }), run: (prev?.run ?? 0) + 1 };
  sessions.set(id, s);
  return s;
}

/** Consola libre, sin objetivos: el mismo simulador de los labs, para probar lo que quieras. */
export function SandboxView({ id, title, simulator, config }: SandboxViewProps) {
  const [session, setSession] = useState(() => openSession(id, simulator, config));
  const [, setVersion] = useState(0);
  const bump = () => setVersion((v) => v + 1);
  const { state, run } = session;

  const paths = useMemo(() => Object.keys(config.files ?? {}).filter((p) => !hidden(p)), [config.files]);
  const [active, setActive] = useState(() => paths.find((p) => /Dockerfile|compose\.ya?ml/.test(p)) ?? paths[0] ?? '');
  const files = Object.fromEntries(paths.map((p) => [p, simulator.getFile(state, p) ?? '']));

  const exec = (line: string) => {
    const res = simulator.run(state, line);
    bump();
    return res;
  };

  const reset = () => setSession(openSession(id, simulator, config, true));

  return (
    <div className={styles.sandbox}>
      <aside className={styles.side} aria-labelledby="sandbox-title">
        <p className={labStyles.eyebrow}>{title} · consola libre</p>
        <h1 id="sandbox-title" className={styles.title}>
          Sandbox
        </h1>
        <div className={labStyles.echo}>
          <Echo state="hint" size={64} decorative />
          <p className={labStyles.echoText}>
            Aquí no hay objetivos ni nota: rompe lo que quieras. Lo que hagas se mantiene mientras no cierres la pestaña, y nada cuenta para tu progreso.
          </p>
        </div>
        <ul className={styles.tips}>
          <li>
            Escribe <code>help</code> para ver los comandos disponibles.
          </li>
          <li>
            <kbd>↑</kbd> y <kbd>↓</kbd> recorren el historial; <kbd>Tab</kbd> completa.
          </li>
          {paths.length > 0 && <li>Los ficheros del editor son el directorio de trabajo de la consola.</li>}
        </ul>
        <div className={labStyles.sideActions}>
          <Button variant="secondary" onClick={reset}>
            <RotateCcw size={16} aria-hidden="true" /> Reiniciar
          </Button>
        </div>
      </aside>

      <section className={styles.work} aria-label="Consola del sandbox">
        {paths.length > 0 && (
          <Editor
            key={`ed-${run}`}
            files={files}
            paths={paths}
            editable={paths}
            active={active}
            onActive={setActive}
            onChange={(p, c) => {
              simulator.setFile(state, p, c);
              bump();
            }}
            onRestore={(p) => {
              simulator.setFile(state, p, config.files?.[p] ?? '');
              bump();
            }}
          />
        )}
        <Terminal
          key={`term-${run}`}
          exec={exec}
          prompt={simulator.prompt(state)}
          label="sandbox · simulado"
          {...(simulator.complete ? { complete: (p: string) => simulator.complete!(state, p) } : {})}
          {...(simulator.welcome ? { welcome: simulator.welcome(state) } : {})}
        />
      </section>
    </div>
  );
}
