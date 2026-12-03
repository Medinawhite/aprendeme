import { describe, expect, it } from 'vitest';
import { backupFileName, makeBackup, parseBackup } from './backup';
import { emptySave, type SaveV1 } from './types';

const save: SaveV1 = {
  ...emptySave(),
  lessons: { 'docker.m1.l1': { status: 'completed', bestScore: 1 }, 'docker.m1.l2': { status: 'in-progress', stepIndex: 2 } },
  achievements: { 'docker.first-container': { unlockedAt: '2026-12-01T00:00:00Z' } },
  lastVisited: { unit: 'docker', lessonId: 'docker.m1.l2' },
};

describe('exportar e importar el progreso', () => {
  it('lo exportado se vuelve a importar igual', () => {
    const file = makeBackup(save, new Date('2026-12-03T10:00:00Z'));
    expect(file.app).toBe('aprendeme');
    expect(parseBackup(JSON.stringify(file))).toEqual({ ok: true, save });
    expect(backupFileName(new Date('2026-12-03T10:00:00Z'))).toBe('aprendeme-progreso-2026-12-03.json');
  });

  it('acepta un SaveV1 suelto y el formato de localStorage', () => {
    expect(parseBackup(JSON.stringify(save))).toEqual({ ok: true, save });
    expect(parseBackup(JSON.stringify({ state: save, version: 1 }))).toEqual({ ok: true, save });
  });

  it('completa los campos que falten con los valores por defecto', () => {
    const r = parseBackup(JSON.stringify({ version: 1, lessons: {} }));
    expect(r).toEqual({ ok: true, save: emptySave() });
  });

  it('rechaza ficheros que no son un progreso válido, con un mensaje claro', () => {
    const err = (text: string) => {
      const r = parseBackup(text);
      return r.ok ? '' : r.error;
    };
    expect(err('{')).toBe('El fichero no es un JSON válido.');
    expect(err('[1,2]')).toBe('El fichero no contiene un progreso de Aprendeme.');
    expect(err('{"name":"otra cosa"}')).toBe('El fichero no contiene un progreso de Aprendeme.');
    expect(err('{"version":2,"lessons":{}}')).toBe('Versión de progreso no compatible (2).');
    expect(err('{"version":1}')).toBe('Falta la lista de lecciones.');
    expect(err('{"version":1,"lessons":{"x":{"status":"hecho"}}}')).toBe('La lección x tiene un estado inválido.');
  });
});
