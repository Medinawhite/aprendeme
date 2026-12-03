import { X } from 'lucide-react';
import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import { useCatalog } from '../content/context';
import type { Achievement } from '../content/types';
import { Echo } from '../mascot';
import { useProgress } from '../progress/store';
import type { SaveV1 } from '../progress/types';
import { ContentIcon } from '../ui/Icon';
import { pendingUnlocks } from './progress';
import styles from './AchievementToasts.module.css';

const VISIBLE_MS = 7000;
/** Si se desbloquean muchos a la vez (p. ej. al importar un progreso), se agrupan en un solo aviso. */
const MAX_TOASTS = 3;

interface ToastsProps {
  /** Color de la insignia de cada logro (el de su unidad). */
  colorFor(achievementId: string): string;
}

/**
 * Desbloquea los logros en cuanto el progreso los cumple y los anuncia con un aviso y Echo `achievement`
 * (academia-spec §9.2). Va montado una sola vez en la raíz de la app, así funciona en cualquier pantalla.
 */
export function AchievementToasts({ colorFor }: ToastsProps) {
  const catalog = useCatalog();
  const [queue, setQueue] = useState<Achievement[]>([]);

  // Escucha el progreso: cada cambio (lección, lab, importación…) puede cumplir logros nuevos.
  useEffect(() => {
    const check = (save: SaveV1) => {
      const fresh = pendingUnlocks(catalog, save);
      if (!fresh.length) return;
      useProgress.getState().unlockAchievements(fresh.map((a) => a.id));
      setQueue((q) => [...q, ...fresh.filter((a) => !q.some((x) => x.id === a.id))]);
    };
    // Al montar también: logros que ya se cumplían (progreso de antes de que existiera el logro, o importado).
    queueMicrotask(() => check(useProgress.getState()));
    return useProgress.subscribe(check);
  }, [catalog]);

  const dismiss = useCallback((id: string) => setQueue((q) => q.filter((a) => a.id !== id)), []);
  const shown = queue.slice(0, MAX_TOASTS);
  const extra = queue.length - shown.length;

  return (
    <div className={styles.region} role="status" aria-live="polite">
      {shown.map((a, i) => (
        <Toast key={a.id} achievement={a} color={colorFor(a.id)} extra={i === shown.length - 1 ? extra : 0} onClose={dismiss} />
      ))}
    </div>
  );
}

interface ToastProps {
  achievement: Achievement;
  color: string;
  extra: number;
  onClose(id: string): void;
}

function Toast({ achievement: a, color, extra, onClose }: ToastProps) {
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (paused) return;
    const t = window.setTimeout(() => onClose(a.id), VISIBLE_MS);
    return () => window.clearTimeout(t);
  }, [paused, onClose, a.id]);

  return (
    <div
      className={styles.toast}
      style={{ '--badge-color': color } as CSSProperties}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <Echo state="achievement" size={52} decorative className={styles.echo} />
      <span className={styles.icon} aria-hidden="true">
        <ContentIcon name={a.icon} size={24} />
      </span>
      <div className={styles.text}>
        <p className={styles.eyebrow}>¡Logro desbloqueado!</p>
        <p className={styles.title}>{a.title}</p>
        <p className={styles.desc}>{a.description}</p>
        <p className={styles.links}>
          <a href="#/logros">Ver logros</a>
          {extra > 0 && <span> · y {extra === 1 ? '1 más' : `${extra} más`}</span>}
        </p>
      </div>
      <button type="button" className={styles.close} onClick={() => onClose(a.id)} aria-label={`Cerrar el aviso del logro ${a.title}`}>
        <X size={16} aria-hidden="true" />
      </button>
    </div>
  );
}
