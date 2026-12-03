import type { ReactNode } from 'react';
import { useParams } from 'react-router';
import { AchievementBadge, achievementViews } from '@core/achievements';
import { useCatalog, useUnit, type EchoState, type InterviewKey } from '@core/content';
import { Echo } from '@core/mascot';
import { useSave } from '@core/progress';
import { ButtonLink, Card, CardHeader, LevelTag } from '@core/ui';
import { achievementColor } from '../colors';
import { plural } from '../format';
import { paths } from '../paths';
import styles from './placeholders.module.css';

/*
 * Pantallas que se construyen en fases posteriores (academia-spec §15). Ya enlazan con el contenido real,
 * para que la navegación de la Fase 1 se pueda recorrer de punta a punta.
 */

interface ShellProps {
  echo?: EchoState;
  eyebrow?: ReactNode;
  title: string;
  meta?: ReactNode;
  children?: ReactNode;
  back?: { to: string; label: string };
}

function Shell({ echo = 'idle', eyebrow, title, meta, children, back }: ShellProps) {
  return (
    <div className={styles.wrap}>
      <Card className={styles.card} aria-labelledby="ph-title">
        <Echo state={echo} size={110} decorative />
        <div className={styles.body}>
          {eyebrow && <p className={styles.eyebrow}>{eyebrow}</p>}
          <h1 id="ph-title" className={styles.title}>
            {title}
          </h1>
          {meta && <div className={styles.meta}>{meta}</div>}
          {children}
          {back && (
            <div className={styles.actions}>
              <ButtonLink to={back.to} variant="secondary">
                {back.label}
              </ButtonLink>
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}

export function NotFoundPage() {
  return (
    <Shell echo="fail" eyebrow="404" title="Aquí no hay nada" back={{ to: paths.home(), label: 'Volver al inicio' }}>
      <p className={styles.note}>
        <code>exit 1</code>. Esta ruta no existe o la unidad no está disponible.
      </p>
    </Shell>
  );
}

export function LessonPlaceholder() {
  const { unit: unitId, lessonId } = useParams();
  const unit = useUnit(unitId);
  const ref = lessonId ? unit?.lessonById.get(lessonId) : undefined;
  if (!unit || !ref) return <NotFoundPage />;
  const { lesson, module, moduleIndex } = ref;
  return (
    <Shell
      eyebrow={`${unit.entry.title} · M${moduleIndex + 1} ${module.title}`}
      title={lesson.title}
      meta={
        <>
          <LevelTag level={lesson.level} />
          <span>{lesson.minutes} min</span>
          <span>{plural(lesson.steps.length, 'paso', 'pasos')}</span>
          {lesson.kind === 'troubleshooting' && <span>Troubleshooting</span>}
        </>
      }
      back={{ to: paths.unit(unit.entry.id), label: `Volver al mapa de ${unit.entry.title}` }}
    >
      {lesson.context && <p>{lesson.context}</p>}
      <p className={styles.note}>El reproductor de lecciones está en construcción.</p>
    </Shell>
  );
}

export function SandboxPlaceholder() {
  const { unit: unitId } = useParams();
  const unit = useUnit(unitId);
  if (!unit) return <NotFoundPage />;
  return (
    <Shell
      echo="hint"
      eyebrow={unit.entry.title}
      title="Sandbox"
      back={{ to: paths.unit(unit.entry.id), label: `Volver al mapa de ${unit.entry.title}` }}
    >
      <p className={styles.note}>La consola libre llegará junto con los labs.</p>
    </Shell>
  );
}

const INTERVIEW_KEYS: readonly string[] = ['junior', 'mid'] satisfies InterviewKey[];

export function InterviewPlaceholder() {
  const { unit: unitId, level } = useParams();
  const unit = useUnit(unitId);
  if (!unit || !level || !INTERVIEW_KEYS.includes(level)) return <NotFoundPage />;
  const iv = unit.interviews[level as InterviewKey];
  return (
    <Shell
      echo="interviewer"
      eyebrow={unit.entry.title}
      title={iv.title}
      meta={
        <>
          <LevelTag level={iv.level} />
          <span>{plural(iv.steps.length, 'paso', 'pasos')}</span>
          <span>Se supera con un {iv.passMark} %</span>
        </>
      }
      back={{ to: paths.interviews(), label: 'Volver a entrevistas' }}
    >
      <p>{iv.intro}</p>
      <p className={styles.note}>El modo entrevista está en construcción.</p>
    </Shell>
  );
}

export function ReportPlaceholder() {
  return (
    <Shell echo="interviewer" title="Informe de entrevista" back={{ to: paths.interviews(), label: 'Volver a entrevistas' }}>
      <p className={styles.note}>Los informes aparecerán cuando completes una entrevista.</p>
    </Shell>
  );
}

export function SettingsPage() {
  return (
    <Shell title="Ajustes" back={{ to: paths.home(), label: 'Volver al inicio' }}>
      <p className={styles.note}>Aquí podrás exportar, importar y borrar tu progreso, y elegir el evaluador de las entrevistas.</p>
    </Shell>
  );
}

export function AchievementsPage() {
  const catalog = useCatalog();
  const save = useSave();
  const views = achievementViews(catalog, save);
  const unlocked = views.filter((v) => v.unlockedAt).length;
  return (
    <div className={styles.wrap}>
      <Card aria-labelledby="ach-title">
        <CardHeader level="h1" id="ach-title" title={`Logros · ${unlocked} de ${views.length}`} />
        <ul className={styles.badges}>
          {views.map((v) => (
            <AchievementBadge key={v.achievement.id} view={v} color={achievementColor(catalog, v.achievement.id)} />
          ))}
        </ul>
      </Card>
    </div>
  );
}
