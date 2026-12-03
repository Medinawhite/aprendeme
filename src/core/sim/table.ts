/**
 * Tablas de texto al estilo de las CLI (docker ps, kubectl get…): columnas alineadas a la izquierda,
 * separadas por `gap` espacios. La última columna no se rellena.
 */
export function formatTable(headers: string[], rows: string[][], gap = 3): string[] {
  const all = [headers, ...rows];
  const widths = headers.map((_, c) => Math.max(...all.map((r) => (r[c] ?? '').length)));
  return all.map((r) =>
    r
      .map((cell, c) => (c === r.length - 1 ? cell : cell.padEnd((widths[c] ?? 0) + gap)))
      .join('')
      .trimEnd(),
  );
}
