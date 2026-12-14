/**
 * Tipos del contenido de Aprendeme (academia-spec §5.2).
 * Claves en inglés, textos en español. Los esquemas Zod de `schema.ts` se comprueban
 * en tiempo de compilación contra estos tipos, así que no pueden divergir.
 */

export type Level = 'J' | 'J/M' | 'M';
export type ModuleLevel = Level | `${Level} → ${Level}`;

export interface Code {
  lang: string;
  text: string;
}

// ---------------------------------------------------------------- checks (§4.4)

export type FileCheckSpec = { path: string; flags?: string } & (
  | { regex: string }
  | { contains: string }
  | { absent: true }
);

/** Checks genéricos que resuelve el núcleo. */
export type CoreCheck =
  | { all: Check[] }
  | { any: Check[] }
  | { not: Check }
  | { ran: string }
  | { event: string }
  | { file: FileCheckSpec };

/**
 * Un check es un objeto con una sola clave: o un check del núcleo o uno propio de la unidad
 * (declarado en `content/units/<unidad>/sim/checks.json` e implementado por su simulador).
 */
export type Check = CoreCheck | { [unitCheck: string]: unknown };

export interface Goal {
  text: string;
  check: Check;
}

// ---------------------------------------------------------------- pasos

export interface StepBase {
  id: string;
  level?: Level;
}

export interface TheoryStep extends StepBase {
  type: 'theory';
  title: string;
  body: string;
  diagram?: string;
  code?: Code;
}

export interface McqStep extends StepBase {
  type: 'mcq';
  prompt: string;
  code?: Code;
  options: string[];
  answer: number;
  explain: string;
}

export interface TrueFalseStep extends StepBase {
  type: 'truefalse';
  prompt: string;
  code?: Code;
  answer: boolean;
  explain: string;
}

export interface FillStep extends StepBase {
  type: 'fill';
  prompt?: string;
  template: string;
  answers: string[];
  explain: string;
}

export interface OrderStep extends StepBase {
  type: 'order';
  prompt: string;
  /** En el orden correcto; la UI los baraja. */
  items: string[];
  explain: string;
}

export interface SpotBugStep extends StepBase {
  type: 'spot-bug';
  prompt: string;
  lang: string;
  code: string;
  /** Línea errónea, empezando en 1. */
  answerLine: number;
  explain: string;
}

export interface PredictStep extends StepBase {
  type: 'predict';
  prompt?: string;
  command: string;
  options: string[];
  answer: number;
  explain: string;
}

export type LabMode = 'guided' | 'editor' | 'troubleshoot';

export interface LabStep extends StepBase {
  type: 'lab';
  title: string;
  mode: LabMode;
  brief: string;
  /** Estado inicial del simulador; su forma la define cada unidad. */
  setup?: unknown;
  files?: Record<string, string>;
  editable?: string[];
  openFile?: string;
  goals: Goal[];
  hints: string[];
  solution: string[];
  solutionFiles?: Record<string, string>;
  outro?: string;
}

export interface InterviewQuestionStep extends StepBase {
  type: 'interview';
  prompt: string;
  modelAnswer: string;
  keyPoints: string[];
}

export type Step =
  | TheoryStep
  | McqStep
  | TrueFalseStep
  | FillStep
  | OrderStep
  | SpotBugStep
  | PredictStep
  | LabStep
  | InterviewQuestionStep;

export type StepType = Step['type'];

/** Pasos de una lección: todos salvo `interview`, que solo existe en las entrevistas Junior/Mid (academia-spec §6, §8). */
export type LessonStep = Exclude<Step, InterviewQuestionStep>;

/** Pasos que se responden y puntúan (academia-spec §6.1). */
export const ANSWERABLE_STEP_TYPES = ['mcq', 'truefalse', 'fill', 'order', 'spot-bug', 'predict'] as const satisfies readonly StepType[];

// ---------------------------------------------------------------- lecciones, módulos, track

export type LessonKind = 'lesson' | 'troubleshooting';

export interface Lesson {
  id: string;
  kind?: LessonKind;
  title: string;
  level: Level;
  minutes: number;
  tags: string[];
  /** Por qué importa (una frase). */
  context?: string;
  steps: LessonStep[];
}

export interface Module {
  id: string;
  unit: string;
  title: string;
  level: ModuleLevel;
  summary: string;
  lessons: Lesson[];
}

export interface Track {
  unit: string;
  title: string;
  description: string;
  /** Qué significa cada nivel en esta unidad. */
  levels: Record<Level, string>;
  /** Cabecera del mapa de la unidad (academia-spec §11.2), p. ej. `$ docker history aprendeme/docker:mid`. */
  mapHeader?: string;
  modules: { id: string; file: string }[];
  /** Opcional: sin entrevistas, la app no enseña nada de ellas. */
  interviews?: { junior: string; mid: string } | undefined;
  sandbox?: { setup: unknown; files?: Record<string, string> };
}

// ---------------------------------------------------------------- entrevistas

export type InterviewKey = 'junior' | 'mid';
export type InterviewStep = Step & { relatedLessons: string[] };

export interface Interview {
  id: string;
  unit: string;
  level: 'J' | 'M';
  title: string;
  intro: string;
  steps: InterviewStep[];
  /** % para considerarla superada. */
  passMark: number;
}

// ---------------------------------------------------------------- logros (§9.2)

export type AchievementRule =
  | { type: 'lesson-completed'; lesson: string }
  /** Lleva `lessons` **o** `module` (la validación exige exactamente uno). */
  | { type: 'lessons-completed'; lessons?: string[]; module?: string }
  | { type: 'module-completed'; module: string }
  | { type: 'unit-completed'; unit: string }
  | { type: 'labs-without-hints'; lessons: string[] }
  | { type: 'labs-without-hints-count'; count: number }
  | { type: 'troubleshooting-count'; unit: string; count: number }
  | { type: 'perfect-lesson'; count: number }
  | { type: 'interview-score'; interview: string; min: number }
  | { type: 'interview-improvement'; delta: number }
  | { type: 'comeback' };

export type AchievementRuleType = AchievementRule['type'];

export interface Achievement {
  id: string;
  title: string;
  description: string;
  icon: string;
  rule: AchievementRule;
}

export interface UnitAchievementsFile {
  unit: string;
  achievements: Achievement[];
}

// ---------------------------------------------------------------- academia y unidades

export type EchoState = 'idle' | 'success' | 'fail' | 'hint' | 'achievement' | 'interviewer';

export interface MascotConfig {
  name: string;
  phrases: Record<EchoState, string[]>;
}

export interface Academy {
  name: string;
  mascot: MascotConfig;
  achievements: Achievement[];
}

export type UnitStatus = 'available' | 'draft';

export interface UnitEntry {
  id: string;
  title: string;
  tagline: string;
  /** Color de la unidad (hex), se usa como `--unit`. */
  color: string;
  icon: string;
  /** Id del plugin de simulador en `src/units/registry.ts`, si la unidad tiene labs. */
  simulator?: string;
  status: UnitStatus;
}

export interface UnitsFile {
  units: UnitEntry[];
}

export interface SimChecksFile {
  checks: string[];
}
