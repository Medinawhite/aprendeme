// Ejecuta tools/validate_content.py con el intérprete de Python disponible
// (en Windows `python3` suele ser el atajo de la Microsoft Store; probamos `py` y `python`).
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./validate_content.py', import.meta.url));
const candidates = process.platform === 'win32' ? [['py', ['-3']], ['python', []], ['python3', []]] : [['python3', []], ['python', []]];

for (const [cmd, pre] of candidates) {
  const probe = spawnSync(cmd, [...pre, '--version'], { encoding: 'utf8' });
  if (probe.status !== 0 || !/Python 3/.test(`${probe.stdout}${probe.stderr}`)) continue;
  const run = spawnSync(cmd, [...pre, script, ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
  });
  process.exit(run.status ?? 1);
}
console.error('No se encontró Python 3 (probé py, python y python3).');
process.exit(1);
