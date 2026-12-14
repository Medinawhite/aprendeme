/**
 * Esquemas Zod del contenido (solo se cargan en desarrollo, ver `validate.ts`).
 * Los objetos son estrictos: una clave mal escrita (`explian`) es un error, no un campo ignorado.
 * Al final del fichero se comprueba en compilación que cada esquema coincide con su tipo de `types.ts`.
 */
import { z } from 'zod';
import type * as T from './types';

const id = z.string().min(1);
const text = z.string().min(1);
const level = z.enum(['J', 'J/M', 'M']);
const moduleLevel = z.union([level, z.templateLiteral([level, ' → ', level])]);
const strMap = z.record(z.string(), z.string());

const code = z.strictObject({ lang: text, text: z.string() });

/** Forma superficial: un objeto con una sola clave. La recursión y las claves se validan en `validate.ts`. */
const check = z
  .record(z.string(), z.unknown())
  .refine((c) => Object.keys(c).length === 1, { message: 'un check debe ser un objeto con una sola clave' });

const goal = z.strictObject({ text, check });

const base = { id, level: level.optional() };

/** Variantes de paso válidas en una lección (todas menos `interview`). */
function lessonStepVariants<E extends z.ZodRawShape>(extra: E) {
  return [
    z.strictObject({ ...base, ...extra, type: z.literal('theory'), title: text, body: text, diagram: text.optional(), code: code.optional() }),
    z.strictObject({ ...base, ...extra, type: z.literal('mcq'), prompt: text, code: code.optional(), options: z.array(text).min(2), answer: z.number().int().nonnegative(), explain: text }),
    z.strictObject({ ...base, ...extra, type: z.literal('truefalse'), prompt: text, code: code.optional(), answer: z.boolean(), explain: text }),
    z.strictObject({ ...base, ...extra, type: z.literal('fill'), prompt: text.optional(), template: text, answers: z.array(text).min(1), explain: text }),
    z.strictObject({ ...base, ...extra, type: z.literal('order'), prompt: text, items: z.array(text).min(2), explain: text }),
    z.strictObject({ ...base, ...extra, type: z.literal('spot-bug'), prompt: text, lang: text, code: text, answerLine: z.number().int().positive(), explain: text }),
    z.strictObject({ ...base, ...extra, type: z.literal('predict'), prompt: text.optional(), command: text, options: z.array(text).min(2), answer: z.number().int().nonnegative(), explain: text }),
    z.strictObject({
      ...base,
      ...extra,
      type: z.literal('lab'),
      title: text,
      mode: z.enum(['guided', 'editor', 'troubleshoot']),
      brief: text,
      setup: z.unknown().optional(),
      files: strMap.optional(),
      editable: z.array(text).optional(),
      openFile: text.optional(),
      goals: z.array(goal).min(1),
      hints: z.array(text),
      solution: z.array(text).min(1),
      solutionFiles: strMap.optional(),
      outro: text.optional(),
    }),
  ] as const;
}

/** Todas las variantes de paso: las de lección más la pregunta abierta, que solo vive en las entrevistas. */
function stepVariants<E extends z.ZodRawShape>(extra: E) {
  return [
    ...lessonStepVariants(extra),
    z.strictObject({ ...base, ...extra, type: z.literal('interview'), prompt: text, modelAnswer: text, keyPoints: z.array(text).min(1) }),
  ] as const;
}

export const StepSchema = z.discriminatedUnion('type', stepVariants({}));
/** En las lecciones no hay preguntas abiertas de entrevista: solo en interview-junior/mid. */
export const LessonStepSchema = z.discriminatedUnion('type', lessonStepVariants({}));
export const InterviewStepSchema = z.discriminatedUnion('type', stepVariants({ relatedLessons: z.array(id).min(1) }));

export const LessonSchema = z.strictObject({
  id,
  kind: z.enum(['lesson', 'troubleshooting']).optional(),
  title: text,
  level,
  minutes: z.number().positive(),
  tags: z.array(z.string()),
  context: text.optional(),
  steps: z.array(LessonStepSchema).min(1, 'la lección no tiene pasos'),
});

export const ModuleSchema = z.strictObject({
  id,
  unit: id,
  title: text,
  level: moduleLevel,
  summary: text,
  lessons: z.array(LessonSchema).min(1),
});

export const TrackSchema = z.strictObject({
  unit: id,
  title: text,
  description: text,
  levels: z.strictObject({ J: text, 'J/M': text, M: text }),
  mapHeader: text.optional(),
  modules: z.array(z.strictObject({ id, file: text })).min(1),
  interviews: z.strictObject({ junior: text, mid: text }).optional(),
  sandbox: z.strictObject({ setup: z.unknown(), files: strMap.optional() }).optional(),
});

export const InterviewSchema = z.strictObject({
  id,
  unit: id,
  level: z.enum(['J', 'M']),
  title: text,
  intro: text,
  steps: z.array(InterviewStepSchema).min(1),
  passMark: z.number().min(0).max(100),
});

const count = z.number().int().positive();
const AchievementRuleSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('lesson-completed'), lesson: id }),
  z
    .strictObject({ type: z.literal('lessons-completed'), lessons: z.array(id).min(1).optional(), module: id.optional() })
    .refine((r) => (r.lessons ? 1 : 0) + (r.module ? 1 : 0) === 1, { message: '`lessons-completed` necesita `lessons` o `module` (solo uno)' }),
  z.strictObject({ type: z.literal('module-completed'), module: id }),
  z.strictObject({ type: z.literal('unit-completed'), unit: id }),
  z.strictObject({ type: z.literal('labs-without-hints'), lessons: z.array(id).min(1) }),
  z.strictObject({ type: z.literal('labs-without-hints-count'), count }),
  z.strictObject({ type: z.literal('troubleshooting-count'), unit: id, count }),
  z.strictObject({ type: z.literal('perfect-lesson'), count }),
  z.strictObject({ type: z.literal('interview-score'), interview: id, min: z.number().min(0).max(100) }),
  z.strictObject({ type: z.literal('interview-improvement'), delta: z.number().positive() }),
  z.strictObject({ type: z.literal('comeback') }),
]);

export const AchievementSchema = z.strictObject({ id, title: text, description: text, icon: text, rule: AchievementRuleSchema });

export const UnitAchievementsFileSchema = z.strictObject({ unit: id, achievements: z.array(AchievementSchema) });

const phrases = z.array(text).min(1);
export const AcademySchema = z.strictObject({
  name: text,
  mascot: z.strictObject({
    name: text,
    phrases: z.strictObject({ idle: phrases, success: phrases, fail: phrases, hint: phrases, achievement: phrases, interviewer: phrases }),
  }),
  achievements: z.array(AchievementSchema),
});

export const UnitsFileSchema = z.strictObject({
  units: z.array(
    z.strictObject({
      id: z.string().regex(/^[a-z][a-z0-9-]*$/, 'el id de unidad debe ser minúsculas, números y guiones'),
      title: text,
      tagline: text,
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'el color debe ser un hex #RRGGBB'),
      icon: text,
      simulator: id.optional(),
      status: z.enum(['available', 'draft']),
    }),
  ),
});

/** `cli`: comandos de la unidad y sus grupos (`kubectl rollout …`); los usa `tools/validate_content.py`. */
export const SimChecksFileSchema = z.strictObject({ checks: z.array(id), cli: z.record(id, z.array(id)).optional() });

// ---------------------------------------------------------------- esquemas ⇄ tipos (comprobación en compilación)

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Assert<_T extends true> = never;

export type _SchemaMatchesTypes = [
  Assert<Same<z.infer<typeof StepSchema>, T.Step>>,
  Assert<Same<z.infer<typeof LessonStepSchema>, T.LessonStep>>,
  Assert<Same<z.infer<typeof LessonSchema>, T.Lesson>>,
  Assert<Same<z.infer<typeof ModuleSchema>, T.Module>>,
  Assert<Same<z.infer<typeof TrackSchema>, T.Track>>,
  Assert<Same<z.infer<typeof InterviewSchema>, T.Interview>>,
  Assert<Same<z.infer<typeof AchievementSchema>, T.Achievement>>,
  Assert<Same<z.infer<typeof AcademySchema>, T.Academy>>,
  Assert<Same<z.infer<typeof UnitsFileSchema>, T.UnitsFile>>,
  Assert<Same<z.infer<typeof UnitAchievementsFileSchema>, T.UnitAchievementsFile>>,
];
