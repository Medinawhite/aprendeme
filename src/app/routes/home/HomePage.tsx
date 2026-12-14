import { useState } from 'react';
import { AchievementBadge, recentAchievements } from '@core/achievements';
import { useCatalog } from '@core/content';
import { Echo, pickPhrase, SpeechBubble } from '@core/mascot';
import { currentLesson, recommendations, unitProgress, useSave, type Recommendation } from '@core/progress';
import { ButtonLink, Card, CardHeader } from '@core/ui';
import { achievementColor } from '../../colors';
import { InterviewRows } from '../../components/InterviewRows';
import { RowLink, RowList, type RowTone } from '../../components/RowLink';
import { NextUnitCard, UnitCard } from '../../components/UnitCard';
import { plural } from '../../format';
import { paths } from '../../paths';
import styles from './HomePage.module.css';

function recRow(r: Recommendation): { to: string; label: string; aside: string; tone: RowTone } {
  const unit = r.unit.entry.title;
  switch (r.kind) {
    case 'resume':
      return { to: paths.lesson(r.unit.entry.id, r.ref.lesson.id), label: `${unit} · ${r.ref.lesson.title}`, aside: 'a medias', tone: 'brand' };
    case 'review':
      return { to: paths.lesson(r.unit.entry.id, r.ref.lesson.id), label: `Repaso · ${r.ref.lesson.title}`, aside: plural(r.steps, 'paso a repasar', 'pasos a repasar'), tone: 'brand' };
    case 'next':
      return {
        to: paths.lesson(r.unit.entry.id, r.ref.lesson.id),
        label: `${unit} · ${r.ref.lesson.title}`,
        aside: `${r.ref.lesson.level} · ${r.ref.lesson.minutes} min`,
        tone: 'meta',
      };
    case 'interview':
      return { to: paths.interview(r.unit.entry.id, r.key), label: r.interview.title, aside: 'lista para ti', tone: 'ok' };
  }
}

/** Inicio (academia-spec §11.1). */
export function HomePage() {
  const catalog = useCatalog();
  const save = useSave();
  const [greeting] = useState(() => pickPhrase(catalog.academy.mascot, 'idle'));

  const focusUnit = catalog.unit(save.lastVisited?.unit ?? '') ?? catalog.units[0];
  const current = focusUnit ? currentLesson(focusUnit, save) : undefined;
  const resuming = current && save.lessons[current.lesson.id]?.status === 'in-progress';
  const recs = recommendations(catalog, save);
  const recent = recentAchievements(catalog, save);
  const withInterviews = catalog.units.filter((u) => u.stats.interviews > 0);

  return (
    <div className={styles.page}>
      <div className={styles.row}>
        <Card className={styles.hero} aria-labelledby="home-echo">
          <Echo state="idle" size={150} />
          <div className={styles.heroBody}>
            <h1 id="home-echo" className="visually-hidden">
              Inicio
            </h1>
            <SpeechBubble>
              {greeting}{' '}
              {current &&
                (resuming ? (
                  <>
                    Dejaste a medias <strong>{current.lesson.title}</strong>. Son unos {current.lesson.minutes} minutos.
                  </>
                ) : (
                  <>
                    Te toca <strong>{current.lesson.title}</strong>, unos {current.lesson.minutes} minutos.
                  </>
                ))}
            </SpeechBubble>
            {focusUnit && (
              <div className={styles.actions}>
                {current && (
                  <ButtonLink to={paths.lesson(focusUnit.entry.id, current.lesson.id)}>
                    {resuming ? 'Continuar lección' : 'Empezar lección'}
                  </ButtonLink>
                )}
                {focusUnit.interviews.junior && (
                  <ButtonLink to={paths.interview(focusUnit.entry.id, 'junior')} variant="secondary">
                    Simular entrevista
                  </ButtonLink>
                )}
              </div>
            )}
          </div>
        </Card>

        <Card className={styles.side} aria-labelledby="home-ach">
          <CardHeader id="home-ach" title="Logros recientes" link={{ to: paths.achievements(), label: 'Ver todos' }} />
          <ul className={styles.badges}>
            {recent.map((v) => (
              <AchievementBadge key={v.achievement.id} view={v} color={achievementColor(catalog, v.achievement.id)} />
            ))}
          </ul>
        </Card>
      </div>

      <section aria-labelledby="home-units">
        <div className={styles.sectionHead}>
          <h2 id="home-units">Tus unidades</h2>
          <p>Cada tecnología es una unidad independiente, de Junior a Mid. Empieza por la que quieras.</p>
        </div>
        <div className={styles.units}>
          {catalog.units.map((u) => (
            <UnitCard key={u.entry.id} unit={u} progress={unitProgress(u, save)} />
          ))}
          <NextUnitCard />
        </div>
      </section>

      <div className={styles.row}>
        <Card className={styles.half} aria-labelledby="home-recs">
          <CardHeader id="home-recs" title="Recomendado hoy" />
          {recs.length ? (
            <RowList>
              {recs.map((r) => {
                const row = recRow(r);
                return <RowLink key={row.to} {...row} />;
              })}
            </RowList>
          ) : (
            <p className={styles.empty}>Lo has completado todo. Echo está impresionado (aunque no lo diga).</p>
          )}
        </Card>
        {withInterviews.length > 0 && (
          <Card className={styles.half} aria-labelledby="home-interviews">
            <CardHeader id="home-interviews" title="Entrevistas" link={{ to: paths.interviews(), label: 'Ver todas' }} />
            <RowList>
              {withInterviews.map((u) => (
                <li key={u.entry.id}>
                  <InterviewRows unit={u} save={save} prefix={withInterviews.length > 1 ? `${u.entry.title} · ` : 'Entrevista '} />
                </li>
              ))}
            </RowList>
          </Card>
        )}
      </div>
    </div>
  );
}
