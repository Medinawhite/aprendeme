import { useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { useCatalog, useUnit, type LessonRef, type UnitContent } from '@core/content';
import { LessonPlayer, restoreAttempt } from '@core/lesson';
import { lessonStatus, useProgress } from '@core/progress';
import { useUnitSimulator } from '@core/units';
import { paths } from '../../paths';
import { NotFoundPage } from '../placeholders';

/** `#/u/:unit/l/:lessonId`: reproductor de lecciones a pantalla completa (academia-spec §11.3). */
export function LessonPage() {
  const { unit: unitId, lessonId } = useParams();
  const unit = useUnit(unitId);
  const ref = lessonId ? unit?.lessonById.get(lessonId) : undefined;
  if (!unit || !ref) {
    return (
      <main style={{ padding: '48px 16px' }}>
        <NotFoundPage />
      </main>
    );
  }
  return <LessonRoute key={ref.lesson.id} unit={unit} lessonRef={ref} />;
}

function LessonRoute({ unit, lessonRef }: { unit: UnitContent; lessonRef: LessonRef }) {
  const { lesson } = lessonRef;
  const catalog = useCatalog();
  const lessons = useProgress((s) => s.lessons);
  const saveAttempt = useProgress((s) => s.saveAttempt);
  const finishLesson = useProgress((s) => s.finishLesson);
  const discardAttempt = useProgress((s) => s.discardAttempt);
  const setLastVisited = useProgress((s) => s.setLastVisited);
  const recordLab = useProgress((s) => s.recordLab);
  const hasLab = lesson.steps.some((s) => s.type === 'lab');
  const { simulator, loading } = useUnitSimulator(hasLab ? unit.entry.simulator : undefined);

  // El intento guardado se lee una sola vez, al abrir la lección.
  const [initialAttempt] = useState(() => restoreAttempt(lesson, useProgress.getState().lessons[lesson.id]?.attempt));

  useEffect(() => {
    setLastVisited(unit.entry.id, lesson.id);
    document.title = `${lesson.title} · Aprendeme`;
    return () => {
      document.title = 'Aprendeme';
    };
  }, [unit.entry.id, lesson.id, lesson.title, setLastVisited]);

  // Siguiente sugerida: la primera sin completar después de esta; si no hay, la siguiente en orden.
  const save = { ...useProgress.getState(), lessons };
  const idx = unit.lessons.findIndex((r) => r.lesson.id === lesson.id);
  const after = unit.lessons.slice(idx + 1);
  const nextRef = after.find((r) => lessonStatus(save, r.lesson.id) !== 'completed') ?? after[0];

  if (loading) return <p role="status" className="visually-hidden">Preparando la consola…</p>;
  return (
    <LessonPlayer
      lesson={lesson}
      unitTitle={unit.entry.title}
      unitColor={unit.entry.color}
      diagrams={unit.diagrams}
      mascot={catalog.academy.mascot}
      {...(initialAttempt ? { initialAttempt } : {})}
      exitTo={paths.unit(unit.entry.id)}
      {...(nextRef ? { next: { to: paths.lesson(unit.entry.id, nextRef.lesson.id), title: nextRef.lesson.title } } : {})}
      onSave={(a) => saveAttempt(lesson.id, a)}
      onFinish={(s) => finishLesson(lesson.id, s)}
      onRestart={() => discardAttempt(lesson.id)}
      {...(simulator ? { simulator } : {})}
      onLabResult={(stepId, r) => recordLab(lesson.id, stepId, r)}
    />
  );
}
