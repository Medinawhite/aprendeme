import { AchievementBadge, achievementViews, type AchievementView } from '@core/achievements';
import { useCatalog } from '@core/content';
import { Echo, SpeechBubble } from '@core/mascot';
import { useSave } from '@core/progress';
import { Card, ProgressBar } from '@core/ui';
import { achievementColor } from '../../colors';
import styles from './AchievementsPage.module.css';

/** Pantalla Logros (academia-spec §9.2): desbloqueados a color, pendientes en gris con su progreso. */
export function AchievementsPage() {
  const catalog = useCatalog();
  const save = useSave();
  const views = achievementViews(catalog, save);
  const unlocked = views.filter((v) => v.unlockedAt).length;

  // Primero los de la academia; luego, cada unidad con su color.
  const groups: { id: string; title: string; views: AchievementView[] }[] = [
    { id: 'academy', title: 'Academia', views: views.filter((v) => v.achievement.id.startsWith('academy.')) },
    ...catalog.units.map((u) => ({ id: u.entry.id, title: u.entry.title, views: views.filter((v) => v.achievement.id.startsWith(`${u.entry.id}.`)) })),
  ].filter((g) => g.views.length);

  // Dentro de cada grupo: desbloqueados (más recientes primero) y luego pendientes, por cercanía.
  const order = (a: AchievementView, b: AchievementView) => {
    if (a.unlockedAt || b.unlockedAt) return (b.unlockedAt ?? '').localeCompare(a.unlockedAt ?? '');
    const r = (v: AchievementView) => (v.progress?.target ? v.progress.current / v.progress.target : 0);
    return r(b) - r(a);
  };

  const bubble =
    unlocked === 0
      ? 'Aún no hay insignias en la vitrina. La primera cae al terminar «Tu primer contenedor».'
      : unlocked === views.length
        ? 'Vitrina completa. Ya no sé qué más enseñarte… de momento.'
        : `${unlocked} de ${views.length}. Las grises te dicen cuánto te falta.`;

  return (
    <div className={styles.wrap}>
      <div className={styles.intro}>
        <Echo state="achievement" size={110} />
        <div className={styles.introBody}>
          <h1 className={styles.title}>Logros</h1>
          <SpeechBubble small>{bubble}</SpeechBubble>
          <ProgressBar value={views.length ? unlocked / views.length : 0} label={`Logros desbloqueados: ${unlocked} de ${views.length}`} />
        </div>
      </div>
      {groups.map((g) => {
        const got = g.views.filter((v) => v.unlockedAt).length;
        return (
          <Card key={g.id} aria-labelledby={`ach-${g.id}`}>
            <h2 id={`ach-${g.id}`} className={styles.groupTitle}>
              {g.title} <span className={styles.count}>{got} de {g.views.length}</span>
            </h2>
            <ul className={styles.list}>
              {[...g.views].sort(order).map((v) => (
                <AchievementBadge key={v.achievement.id} view={v} color={achievementColor(catalog, v.achievement.id)} detailed />
              ))}
            </ul>
          </Card>
        );
      })}
    </div>
  );
}
