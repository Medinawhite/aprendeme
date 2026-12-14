import { describe, expect, it } from 'vitest';
import { buildCatalog } from './catalog';
import { loadRawContent } from './loader';
import type { RawContent } from './raw';
import { validateContent } from './validate';

const raw = loadRawContent();
const clone = (r: RawContent): RawContent => structuredClone(r);
const errors = (r: RawContent) => validateContent(r).filter((i) => i.severity === 'error');
/** Paso de una lección por su id (las posiciones cambian al añadir teoría). */
const stepById = (r: RawContent, id: string): Record<string, unknown> => {
  const modules = Object.entries(r.json).filter(([k]) => /^units\/docker\/m\d+-/.test(k));
  const steps = modules.flatMap(([, m]) => (m as { lessons: { steps: Record<string, unknown>[] }[] }).lessons.flatMap((l) => l.steps));
  const step = steps.find((s) => s.id === id);
  if (!step) throw new Error(`no existe el paso ${id}`);
  return step;
};

describe('contenido real', () => {
  it('valida sin errores ni avisos', () => {
    expect(validateContent(raw)).toEqual([]);
  });

  it('el catálogo de Docker tiene las cifras de docker-spec §1', () => {
    const docker = buildCatalog(raw).unit('docker')!;
    expect(docker.stats).toMatchObject({ modules: 9, lessons: 40, troubleshooting: 8, labs: 46, interviews: 2, levels: ['J', 'J/M', 'M'] });
    expect(Object.keys(docker.diagrams)).toHaveLength(14);
    expect(docker.interviews.junior.steps).toHaveLength(11);
    expect(docker.interviews.mid.steps).toHaveLength(12);
    expect(docker.achievements).toHaveLength(13);
    expect(docker.sim['images.json']).toBeDefined();
  });

  it('las unidades draft solo aparecen con includeDrafts', () => {
    const r = clone(raw);
    const units = r.json['units.json'] as { units: { id: string; status: string }[] };
    const all = units.units.map((u) => u.id);
    units.units.find((u) => u.id === 'docker')!.status = 'draft';
    expect(buildCatalog(r).unit('docker')).toBeUndefined();
    expect(buildCatalog(r, { includeDrafts: true }).units.map((u) => u.entry.id)).toEqual(all);
  });
});

describe('errores claros en contenido roto', () => {
  const m3 = 'units/docker/m3-ciclo-de-vida.json';
  type Mod = { lessons: { id: string; steps: Record<string, unknown>[] }[] };

  it('answer fuera de rango, anclado al id del paso', () => {
    const r = clone(raw);
    stepById(r, 'docker.m3.l1.s3').answer = 9;
    expect(errors(r)).toEqual([
      expect.objectContaining({ file: `content/${m3}`, where: 'docker.m3.l1.s3', message: expect.stringContaining('fuera de rango') }),
    ]);
  });

  it('clave mal escrita (objetos estrictos)', () => {
    const r = clone(raw);
    const step = stepById(r, 'docker.m3.l1.s3');
    step.explian = step.explain;
    delete step.explain;
    const msgs = errors(r).map((e) => `${e.where}: ${e.message}`);
    expect(msgs.some((m) => m === 'docker.m3.l1.s3: Llave desconocida: "explian"')).toBe(true);
  });

  it('diagrama inexistente, check desconocido y relatedLessons rota', () => {
    const r = clone(raw);
    stepById(r, 'docker.m3.l2.s1').diagram = 'no-existe.svg';
    const lab = stepById(r, 'docker.m3.l2.s6') as { goals: { check: unknown }[] };
    lab.goals[0]!.check = { contenedor: { name: 'web' } };
    const iv = r.json['units/docker/interview-junior.json'] as { steps: { relatedLessons: string[] }[] };
    iv.steps[0]!.relatedLessons = ['docker.m99.l1'];
    const msgs = errors(r).map((e) => e.message).join('\n');
    expect(msgs).toContain('no existe el diagrama');
    expect(msgs).toContain('check desconocido `contenedor`');
    expect(msgs).toContain('docker.m99.l1');
  });

  it('id de lección con formato inválido y duplicado', () => {
    const r = clone(raw);
    const mod = r.json[m3] as Mod;
    mod.lessons[1]!.id = 'docker.m3.l1';
    const msgs = errors(r).map((e) => e.message);
    expect(msgs).toContain('id de lección duplicado');
  });

  it('regex inválida en un check', () => {
    const r = clone(raw);
    const lab = stepById(r, 'docker.m3.l1.s7') as { goals: { check: unknown }[] };
    lab.goals[0]!.check = { ran: '([' };
    expect(errors(r).map((e) => e.message).join()).toContain('regex inválida');
  });
});

describe('sin errores en cascada', () => {
  it('un error de forma en un módulo no rompe las referencias de entrevistas y logros', () => {
    const r = clone(raw);
    const step = stepById(r, 'docker.m3.l1.s3');
    step.explian = step.explain;
    delete step.explain;
    expect(errors(r).every((e) => e.file === 'content/units/docker/m3-ciclo-de-vida.json')).toBe(true);
  });
});

describe('todos los errores de una vez', () => {
  it('un error de forma no oculta los errores de los demás pasos ni genera avisos falsos', () => {
    const r = clone(raw);
    stepById(r, 'docker.m3.l1.s1').explian = 'x';
    stepById(r, 'docker.m3.l1.s3').answer = 9;
    stepById(r, 'docker.m3.l2.s1').diagram = 'puertos.svg';
    const issues = validateContent(r);
    expect(issues.map((i) => `${i.severity} ${i.where}: ${i.message}`)).toEqual([
      'error docker.m3.l1.s1: Llave desconocida: "explian"',
      'error docker.m3.l1.s3: `answer` fuera de rango (0..3)',
      'error docker.m3.l2.s1: no existe el diagrama units/docker/diagrams/puertos.svg',
      'warning undefined: diagrama sin usar',
    ]);
  });
});

describe('preguntas abiertas solo en entrevistas', () => {
  it('un paso interview dentro de una lección es un error claro', () => {
    const r = clone(raw);
    const mod = r.json['units/docker/m3-ciclo-de-vida.json'] as { lessons: { steps: Record<string, unknown>[] }[] };
    mod.lessons[1]!.steps.push({ id: 'docker.m3.l2.s99', type: 'interview', prompt: 'p', modelAnswer: 'm', keyPoints: ['a', 'b'] });
    const msgs = errors(r).map((e) => `${e.where}: ${e.message}`);
    expect(msgs).toContain('docker.m3.l2.s99: las lecciones no admiten pasos `interview`: las preguntas abiertas van en las entrevistas Junior/Mid');
  });

  it('las entrevistas Junior y Mid siguen teniendo sus preguntas abiertas', () => {
    const docker = buildCatalog(raw).unit('docker')!;
    expect(docker.lessons.flatMap((x) => x.lesson.steps).some((s) => (s.type as string) === 'interview')).toBe(false);
    expect(docker.interviews.junior.steps.filter((s) => s.type === 'interview')).toHaveLength(4);
    expect(docker.interviews.mid.steps.filter((s) => s.type === 'interview')).toHaveLength(5);
  });
});
