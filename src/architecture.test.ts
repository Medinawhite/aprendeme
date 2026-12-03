import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, 'core');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(f) ? [p] : [];
  });
}

describe('regla de oro (academia-spec §4.1)', () => {
  it('src/core no importa nada de src/units ni de src/app', () => {
    const offenders = files(root).filter((f) =>
      /from\s+['"](@units|@app|[./]+(\.\.\/)*(units|app))\//.test(readFileSync(f, 'utf8')),
    );
    expect(offenders.map((f) => relative(root, f))).toEqual([]);
  });

  it('src/core no menciona ninguna unidad concreta', () => {
    const offenders = files(root).filter((f) => !f.endsWith('.test.ts') && /['"`]docker['"`.]/.test(readFileSync(f, 'utf8')));
    expect(offenders.map((f) => relative(root, f))).toEqual([]);
  });
});
