import type { RouteObject } from 'react-router';
import { Layout } from './layout/Layout';
import { HomePage } from './routes/home/HomePage';
import { UnitMapPage } from './routes/unit/UnitMapPage';
import { InterviewsPage } from './routes/InterviewsPage';
import { LessonPage } from './routes/lesson/LessonPage';
import { AchievementsPage } from './routes/achievements/AchievementsPage';
import { SandboxPage } from './routes/sandbox/SandboxPage';
import { SettingsPage } from './routes/settings/SettingsPage';
import {
  InterviewPlaceholder,
  NotFoundPage,
  ReportPlaceholder,
} from './routes/placeholders';

/** Rutas de la academia (academia-spec §11), con hash router para despliegue estático. */
export const routes: RouteObject[] = [
  // La lección va a pantalla completa, sin la cabecera general.
  { path: 'u/:unit/l/:lessonId', element: <LessonPage /> },
  {
    element: <Layout />,
    children: [
      { index: true, element: <HomePage /> },
      { path: 'u/:unit', element: <UnitMapPage /> },
      { path: 'u/:unit/sandbox', element: <SandboxPage /> },
      { path: 'u/:unit/interview/:level', element: <InterviewPlaceholder /> },
      { path: 'u/:unit/interview/:level/report/:attempt', element: <ReportPlaceholder /> },
      { path: 'entrevistas', element: <InterviewsPage /> },
      { path: 'logros', element: <AchievementsPage /> },
      { path: 'ajustes', element: <SettingsPage /> },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
];
