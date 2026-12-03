/**
 * Coloreado mínimo para los bloques de código de la teoría y las preguntas (academia-spec §12.1).
 * No es un parser: basta con distinguir instrucciones, cadenas, comentarios y flags. El editor
 * de los labs usa CodeMirror (`core/lab/Editor.tsx`).
 */
export type TokenKind = 'plain' | 'keyword' | 'string' | 'comment' | 'flag';
export interface Token {
  text: string;
  kind: TokenKind;
}

const DOCKERFILE = /^(\s*)(FROM|RUN|CMD|LABEL|EXPOSE|ENV|ADD|COPY|ENTRYPOINT|VOLUME|USER|WORKDIR|ARG|ONBUILD|STOPSIGNAL|HEALTHCHECK|SHELL|AS)\b/i;
const YAML_KEY = /^(\s*-?\s*)([\w.-]+)(:)(?=\s|$)/;

function splitRest(text: string, flags: boolean): Token[] {
  const out: Token[] = [];
  const rx = flags ? /("(?:[^"\\]|\\.)*"|'[^']*'|(?<=^|\s)--?[A-Za-z][\w-]*)/g : /("(?:[^"\\]|\\.)*"|'[^']*')/g;
  let last = 0;
  for (const m of text.matchAll(rx)) {
    if (m.index! > last) out.push({ text: text.slice(last, m.index), kind: 'plain' });
    out.push({ text: m[0], kind: m[0].startsWith('-') ? 'flag' : 'string' });
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), kind: 'plain' });
  return out;
}

function withComment(line: string, rest: (t: string) => Token[]): Token[] {
  const hash = line.search(/(^|\s)#/);
  if (hash === -1) return rest(line);
  const at = line[hash] === '#' ? hash : hash + 1;
  return [...rest(line.slice(0, at)), { text: line.slice(at), kind: 'comment' }];
}

export function highlightLine(lang: string, line: string): Token[] {
  const l = lang.toLowerCase();
  if (l === 'dockerfile') {
    if (/^\s*#/.test(line)) return [{ text: line, kind: 'comment' }];
    const m = DOCKERFILE.exec(line);
    if (m) return [{ text: m[1]!, kind: 'plain' }, { text: m[2]!, kind: 'keyword' }, ...splitRest(line.slice(m[0].length), true)];
    return splitRest(line, true);
  }
  if (l === 'yaml' || l === 'yml') {
    return withComment(line, (t) => {
      const m = YAML_KEY.exec(t);
      if (!m) return splitRest(t, false);
      return [{ text: m[1]!, kind: 'plain' }, { text: m[2]!, kind: 'keyword' }, { text: m[3]!, kind: 'plain' }, ...splitRest(t.slice(m[0].length), false)];
    });
  }
  if (l === 'bash' || l === 'sh' || l === 'shell' || l === 'console') return withComment(line, (t) => splitRest(t, true));
  return [{ text: line, kind: 'plain' }];
}
