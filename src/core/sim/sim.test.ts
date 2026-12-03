import { describe, expect, it } from 'vitest';
import { createRng, nextHex } from './rng';
import { listDir, normalizePath, globToRegExp } from './fs';
import { parseLine, ShellSyntaxError, splitCommands } from './shell';
import { formatTable } from './table';

const env = { env: (n: string) => ({ USER: 'dev', TAG: '1.0' })[n], subst: (c: string) => (c === 'git rev-parse --short HEAD' ? '3f9c2e1\n' : '') };

describe('tokenizer de shell', () => {
  it('respeta comillas simples y dobles', () => {
    const [link] = parseLine(`docker exec temp sh -c "echo hola > /tmp/nota.txt" 'a b'`, env);
    expect(link!.pipeline[0]!.argv).toEqual(['docker', 'exec', 'temp', 'sh', '-c', 'echo hola > /tmp/nota.txt', 'a b']);
  });

  it('expande variables y $(…), pero no dentro de comillas simples', () => {
    const [link] = parseLine(`echo $USER "\${TAG}" '$USER' ghcr.io/acme/api:sha-$(git rev-parse --short HEAD)`, env);
    expect(link!.pipeline[0]!.argv).toEqual(['echo', 'dev', '1.0', '$USER', 'ghcr.io/acme/api:sha-3f9c2e1']);
  });

  it('separa tuberías, encadenados y redirecciones', () => {
    const chain = parseLine('echo $CR_PAT | docker login ghcr.io --password-stdin && echo ok > out.txt; ls', env);
    expect(chain.map((l) => l.op)).toEqual([undefined, '&&', ';']);
    expect(chain[0]!.pipeline).toHaveLength(2);
    expect(chain[1]!.pipeline[0]!.redirect).toEqual({ op: '>', target: 'out.txt' });
  });

  it('da errores de sintaxis como bash', () => {
    expect(() => parseLine('echo "sin cerrar', env)).toThrow(ShellSyntaxError);
    expect(() => parseLine('| ls', env)).toThrow(/syntax error/);
  });

  it('splitCommands parte por operadores fuera de comillas', () => {
    expect(splitCommands(`docker build . && docker run -d x | grep "a && b"`)).toEqual(['docker build .', 'docker run -d x', 'grep "a && b"']);
  });
});

describe('utilidades', () => {
  it('PRNG determinista', () => {
    expect(nextHex(createRng('lab'), 12)).toBe(nextHex(createRng('lab'), 12));
    expect(nextHex(createRng('lab'), 12)).not.toBe(nextHex(createRng('otro'), 12));
  });

  it('FS virtual: rutas y carpetas implícitas', () => {
    expect(normalizePath('./web/../web//index.html')).toBe('web/index.html');
    expect(listDir({ 'web/index.html': '', 'a.txt': '', '.env': '' }, '')).toEqual([
      { name: '.env', dir: false },
      { name: 'a.txt', dir: false },
      { name: 'web', dir: true },
    ]);
    expect(globToRegExp('package*.json').test('package-lock.json')).toBe(true);
  });

  it('tablas alineadas', () => {
    expect(formatTable(['A', 'BB'], [['xxx', 'y']])).toEqual(['A     BB', 'xxx   y']);
  });
});
