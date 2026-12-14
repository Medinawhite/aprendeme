import { useEffect, useState, type CSSProperties } from 'react';
import { Link, useParams } from 'react-router';
import { Check, ChevronRight, Wrench } from 'lucide-react';
import { useCatalog, useUnit, type Lesson, type Module, type UnitContent } from '@core/content';
import { Echo, pickPhrase } from '@core/mascot';
import {
  currentLesson,
  lessonStatus,
  moduleStatus,
  unitProgress,
  useProgress,
  useSave,
  type SaveV1,
} from '@core/progress';
import { useUnitPlugin } from '@core/units';
import { Card, ContentIcon, LevelTag, ProgressBar } from '@core/ui';
import { InterviewRows } from '../../components/InterviewRows';
import { levelRange, plural } from '../../format';
import { paths } from '../../paths';
import { NotFoundPage } from '../placeholders';
import styles from './UnitMapPage.module.css';

const cx = (...c: (string | false | undefined)[]) => c.filter(Boolean).join(' ');

const STATUS_TEXT = { completed: 'Completado', 'in-progress': 'En curso', 'not-started': '' } as const;
const LESSON_STATUS_TEXT = { completed: 'completada', 'in-progress': 'a medias', 'not-started': 'pendiente' } as const;

function LessonDots({ module, save, currentId }: { module: Module; save: SaveV1; currentId: string | undefined }) {
  return (
    <span className={styles.dots} aria-hidden="true">
      {module.lessons.map((l) => (
        <span
          key={l.id}
          className={cx(
            styles.dot,
            l.kind === 'troubleshooting' && styles.dotTs,
            lessonStatus(save, l.id) === 'completed' && styles.dotDone,
            l.id === currentId && styles.dotCurrent,
          )}
        />
      ))}
    </span>
  );
}

function LessonItem({ unit, lesson, save, current }: { unit: string; lesson: Lesson; save: SaveV1; current: boolean }) {
  const status = lessonStatus(save, lesson.id);
  const ts = lesson.kind === 'troubleshooting';
  const showLevel = lesson.level !== 'J';
  return (
    <li className={cx(ts && styles.troubleshooting)}>
      <Link
        to={paths.lesson(unit, lesson.id)}
        className={cx(styles.lesson, status === 'completed' && styles.lessonDone, status === 'in-progress' && styles.lessonHalf, current && styles.lessonCurrent)}
        aria-current={current ? 'step' : undefined}
      >
        {ts ? (
          <Wrench className={styles.wrench} size={20} aria-hidden="true" />
        ) : (
          <span className={styles.lessonIcon} aria-hidden="true">
            {status === 'completed' && <Check size={14} strokeWidth={3} />}
          </span>
        )}
        <span className={styles.lessonTitle}>
          {ts ? lesson.title.replace(/^Troubleshooting:\s*/i, 'Troubleshooting · ') : lesson.title}
          <span className="visually-hidden">
            {' '}
            ({LESSON_STATUS_TEXT[status]}
            {current ? ', sigues aquí' : ''}, {lesson.minutes} minutos)
          </span>
        </span>
        {current ? (
          <span className={styles.here} aria-hidden="true">
            sigues aquí
          </span>
        ) : (
          status === 'in-progress' && (
            <span className={styles.half} aria-hidden="true">
              a medias
            </span>
          )
        )}
        {showLevel && <LevelTag level={lesson.level} />}
      </Link>
    </li>
  );
}

function ModuleBlock({
  unit,
  module,
  index,
  save,
  currentId,
  isCurrent,
  open,
  onToggle,
}: {
  unit: UnitContent;
  module: Module;
  index: number;
  save: SaveV1;
  currentId: string | undefined;
  isCurrent: boolean;
  open: boolean;
  onToggle(): void;
}) {
  const status = moduleStatus(save, module);
  const panelId = `module-${module.id}`;
  const lessonCount = module.lessons.filter((l) => l.kind !== 'troubleshooting').length;
  const label =
    status === 'completed'
      ? STATUS_TEXT.completed
      : isCurrent
        ? status === 'not-started'
          ? 'Empieza aquí'
          : 'En curso'
        : status === 'in-progress'
          ? STATUS_TEXT['in-progress']
          : plural(lessonCount, 'lección', 'lecciones');
  return (
    <li className={cx(styles.module, open && styles.moduleOpen)}>
      <button type="button" className={styles.moduleRow} aria-expanded={open} aria-controls={panelId} onClick={onToggle}>
        <ChevronRight className={styles.chevron} size={16} aria-hidden="true" />
        <span className={styles.moduleNum}>M{index + 1}</span>
        <span className={styles.moduleTitle}>{module.title}</span>
        <LevelTag level={module.level} />
        <LessonDots module={module} save={save} currentId={currentId} />
        <span
          className={cx(
            styles.status,
            status === 'completed' && styles.statusDone,
            isCurrent && status !== 'completed' && styles.statusCurrent,
          )}
        >
          {label}
        </span>
      </button>
      {open && (
        <div id={panelId}>
          <p className={styles.moduleSummary}>{module.summary}</p>
          <ul className={styles.lessons} aria-label={`Lecciones de ${module.title}`}>
            {module.lessons.map((l) => (
              <LessonItem key={l.id} unit={unit.entry.id} lesson={l} save={save} current={l.id === currentId} />
            ))}
          </ul>
        </div>
      )}
    </li>
  );
}

/** Mapa de una unidad (academia-spec §11.2). */
export function UnitMapPage() {
  const { unit: unitId } = useParams();
  const unit = useUnit(unitId);
  if (!unit) return <NotFoundPage />;
  return <UnitMap key={unit.entry.id} unit={unit} />;
}

function UnitMap({ unit }: { unit: UnitContent }) {
  const catalog = useCatalog();
  const save = useSave();
  const setLastVisited = useProgress((s) => s.setLastVisited);
  const plugin = useUnitPlugin(unit.entry.simulator);
  const { entry, stats, track } = unit;

  const current = currentLesson(unit, save);
  const progress = unitProgress(unit, save);
  const [open, setOpen] = useState<Set<string>>(() => new Set(current ? [current.module.id] : []));
  const [tip] = useState(() => current?.lesson.context ?? pickPhrase(catalog.academy.mascot, 'hint'));

  useEffect(() => {
    setLastVisited(entry.id);
    document.title = `${entry.title} · Aprendeme`;
    return () => {
      document.title = 'Aprendeme';
    };
  }, [entry.id, entry.title, setLastVisited]);

  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const header = track.mapHeader ?? `$ aprendeme ${entry.id}`;

  return (
    <div className={styles.page} style={{ '--unit': entry.color } as CSSProperties}>
      <section className={styles.mainCol} aria-labelledby="unit-title">
        <div className={styles.head}>
          <div>
            <div className={styles.titleRow}>
              <ContentIcon name={entry.icon} size={34} />
              <h1 id="unit-title" className={styles.title}>
                {entry.title}
              </h1>
            </div>
            <p className={styles.summary}>
              {plural(stats.modules, 'módulo', 'módulos')} · {plural(stats.lessons, 'lección', 'lecciones')} ·{' '}
              <span className={styles.mono}>{levelRange([stats.levels[0]!, stats.levels[stats.levels.length - 1]!])}</span>
            </p>
          </div>
          <div className={styles.progress}>
            <div className={styles.progressLabel}>
              <span>Progreso</span>
              <span className={styles.mono}>
                {progress.completed} / {progress.total}
              </span>
            </div>
            <ProgressBar value={progress.ratio} label={`Progreso en ${entry.title}`} />
          </div>
        </div>

        <div className={styles.terminal}>
          <p className={styles.termHead}>
            {header.startsWith('$') ? (
              <>
                <span className={styles.prompt}>$</span>
                {header.slice(1)}
              </>
            ) : (
              header
            )}
          </p>
          <ol className={styles.modules} aria-label={`Módulos de ${entry.title}`}>
            {unit.modules.map((m, i) => (
              <ModuleBlock
                key={m.id}
                unit={unit}
                module={m}
                index={i}
                save={save}
                currentId={current?.lesson.id}
                isCurrent={current?.module.id === m.id}
                open={open.has(m.id)}
                onToggle={() => toggle(m.id)}
              />
            ))}
          </ol>
        </div>
      </section>

      <aside className={styles.aside} aria-label={`Más sobre ${entry.title}`}>
        <Card as="div" className={styles.tip}>
          <Echo state="hint" size={76} decorative />
          <p>{tip}</p>
        </Card>

        {unit.stats.interviews > 0 && (
          <Card aria-labelledby="unit-interviews">
            <h2 id="unit-interviews" className={styles.cardTitle}>
              Entrevistas {entry.title}
            </h2>
            <InterviewRows unit={unit} save={save} prefix="" />
          </Card>
        )}

        {track.sandbox && (
          <Card aria-labelledby="unit-sandbox">
            <h2 id="unit-sandbox" className={styles.cardTitle}>
              Sandbox
            </h2>
            <p className={styles.muted}>
              {plugin?.simulator
                ? `Una consola de ${entry.title} libre, sin objetivos, para trastear. Llegará pronto; de momento, practica en los labs.`
                : `Esta unidad no tiene consola simulada.`}
            </p>
            <Link to={paths.sandbox(entry.id)} className={styles.sandbox}>
              $ abrir consola_
            </Link>
          </Card>
        )}

        <Card aria-labelledby="unit-legend">
          <h2 id="unit-legend" className={styles.cardTitle}>
            Leyenda
          </h2>
          <ul className={styles.legend}>
            <li>
              <span className={cx(styles.dot, styles.dotDone)} aria-hidden="true" />
              Lección completada
            </li>
            <li>
              <span className={cx(styles.dot, styles.dotTs, styles.dotDone)} aria-hidden="true" />
              Troubleshooting superado
            </li>
            <li>
              <span className={cx(styles.dot, styles.dotCurrent)} aria-hidden="true" />
              Donde sigues
            </li>
            <li>
              <LevelTag level="J/M" />
              Nivel de dificultad
            </li>
          </ul>
        </Card>
      </aside>
    </div>
  );
}
