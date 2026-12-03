import styles from './LevelTag.module.css';

const LEVEL_NAMES: Record<string, string> = { J: 'Junior', 'J/M': 'Junior/Mid', M: 'Mid' };

/** Etiqueta de nivel (`J`, `J/M`, `M` o rangos como `J → J/M`). */
export function LevelTag({ level, className }: { level: string; className?: string }) {
  const label = level
    .split('→')
    .map((l) => LEVEL_NAMES[l.trim()] ?? l.trim())
    .join(' a ');
  return (
    <span className={[styles.tag, className].filter(Boolean).join(' ')} title={`Nivel ${label}`}>
      <span aria-hidden="true">{level}</span>
      <span className="visually-hidden">Nivel {label}</span>
    </span>
  );
}
