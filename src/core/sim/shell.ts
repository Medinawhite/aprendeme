/**
 * Tokenizer de shell compartido por los simuladores (academia-spec §4.2).
 * Soporta comillas simples y dobles, escapes, `$VAR`, `${VAR}`, `$(…)`, tuberías `|`,
 * redirecciones `>`/`>>` y encadenado con `&&`, `||` y `;`. No ejecuta nada: la expansión
 * de variables y de `$(…)` la resuelve quien llama.
 */

export interface Redirect {
  op: '>' | '>>';
  target: string;
}

export interface SimpleCommand {
  argv: string[];
  redirect?: Redirect;
}

export type ChainOp = '&&' | '||' | ';';

export interface ChainLink {
  /** Operador que une este eslabón con el anterior (`undefined` en el primero). */
  op?: ChainOp;
  pipeline: SimpleCommand[];
}

export interface ExpandContext {
  env(name: string): string | undefined;
  /** Ejecuta `$(…)` y devuelve su salida. */
  subst?(command: string): string;
}

export class ShellSyntaxError extends Error {}

type Tok = { t: 'word'; v: string } | { t: 'op'; v: '|' | '&&' | '||' | ';' | '>' | '>>' };

const NAME = /[A-Za-z_][A-Za-z0-9_]*/y;

/** Lee `$(…)` equilibrando paréntesis y respetando comillas. Devuelve el índice tras el `)`. */
function readSubst(src: string, start: number): [string, number] {
  let depth = 1;
  let i = start;
  let quote: string | null = null;
  while (i < src.length) {
    const c = src[i]!;
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === "'" || c === '"') quote = c;
    else if (c === '(') depth++;
    else if (c === ')') {
      depth--;
      if (depth === 0) return [src.slice(start, i), i + 1];
    }
    i++;
  }
  throw new ShellSyntaxError('bash: unexpected EOF while looking for matching `)`');
}

function expandDollar(src: string, i: number, ctx: ExpandContext): [string, number] {
  const next = src[i + 1];
  if (next === '(') {
    const [inner, end] = readSubst(src, i + 2);
    return [(ctx.subst?.(inner) ?? '').replace(/\n+$/, ''), end];
  }
  if (next === '{') {
    const close = src.indexOf('}', i + 2);
    if (close < 0) throw new ShellSyntaxError('bash: bad substitution');
    const name = src.slice(i + 2, close);
    return [ctx.env(name) ?? '', close + 1];
  }
  NAME.lastIndex = i + 1;
  const m = NAME.exec(src);
  if (m) return [ctx.env(m[0]) ?? '', i + 1 + m[0].length];
  if (next === '?') return [ctx.env('?') ?? '0', i + 2];
  return ['$', i + 1];
}

function tokenize(src: string, ctx: ExpandContext): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  let word = '';
  let inWord = false;
  const flush = () => {
    if (inWord) out.push({ t: 'word', v: word });
    word = '';
    inWord = false;
  };
  while (i < src.length) {
    const c = src[i]!;
    if (c === ' ' || c === '\t') {
      flush();
      i++;
    } else if (c === "'") {
      const close = src.indexOf("'", i + 1);
      if (close < 0) throw new ShellSyntaxError("bash: unexpected EOF while looking for matching `''");
      word += src.slice(i + 1, close);
      inWord = true;
      i = close + 1;
    } else if (c === '"') {
      inWord = true;
      i++;
      for (;;) {
        if (i >= src.length) throw new ShellSyntaxError('bash: unexpected EOF while looking for matching `"\'');
        const d = src[i]!;
        if (d === '"') {
          i++;
          break;
        }
        if (d === '\\' && i + 1 < src.length && '"\\$`'.includes(src[i + 1]!)) {
          word += src[i + 1];
          i += 2;
        } else if (d === '$') {
          const [v, end] = expandDollar(src, i, ctx);
          word += v;
          i = end;
        } else {
          word += d;
          i++;
        }
      }
    } else if (c === '\\') {
      if (i + 1 < src.length) word += src[i + 1];
      inWord = true;
      i += 2;
    } else if (c === '$') {
      const [v, end] = expandDollar(src, i, ctx);
      word += v;
      inWord = true;
      i = end;
    } else if (c === '|' || c === '&' || c === ';' || c === '>') {
      flush();
      const two = src.slice(i, i + 2);
      if (two === '&&' || two === '||' || two === '>>') {
        out.push({ t: 'op', v: two });
        i += 2;
      } else if (c === '&') {
        throw new ShellSyntaxError('(simulación) los procesos en segundo plano con `&` no están disponibles; usa `-d` en docker run');
      } else {
        out.push({ t: 'op', v: c as '|' | ';' | '>' });
        i++;
      }
    } else {
      word += c;
      inWord = true;
      i++;
    }
  }
  flush();
  return out;
}

/** Parte una línea en eslabones (`&&`, `||`, `;`) de tuberías (`|`). */
export function parseLine(line: string, ctx: ExpandContext): ChainLink[] {
  const toks = tokenize(line, ctx);
  const links: ChainLink[] = [];
  let pipeline: SimpleCommand[] = [];
  let cmd: SimpleCommand = { argv: [] };
  let op: ChainOp | undefined;

  const endCmd = (sym: string) => {
    if (cmd.argv.length === 0) throw new ShellSyntaxError(`bash: syntax error near unexpected token \`${sym}'`);
    pipeline.push(cmd);
    cmd = { argv: [] };
  };

  for (let k = 0; k < toks.length; k++) {
    const tok = toks[k]!;
    if (tok.t === 'word') {
      cmd.argv.push(tok.v);
      continue;
    }
    switch (tok.v) {
      case '>':
      case '>>': {
        const target = toks[k + 1];
        if (!target || target.t !== 'word') throw new ShellSyntaxError("bash: syntax error near unexpected token `newline'");
        cmd.redirect = { op: tok.v, target: target.v };
        k++;
        break;
      }
      case '|':
        endCmd('|');
        break;
      default:
        endCmd(tok.v);
        links.push({ ...(op ? { op } : {}), pipeline });
        pipeline = [];
        op = tok.v;
    }
  }
  if (cmd.argv.length > 0) pipeline.push(cmd);
  else if (pipeline.length > 0 || (op && op !== ';')) throw new ShellSyntaxError("bash: syntax error: unexpected end of file");
  if (pipeline.length > 0) links.push({ ...(op ? { op } : {}), pipeline });
  return links;
}

/**
 * Divide una línea en sus comandos de primer nivel (por `&&`, `||`, `;` y `|`) sin expandir nada,
 * para el check `ran`: `docker build . && docker run x` cuenta como dos comandos.
 */
export function splitCommands(line: string): string[] {
  const parts: string[] = [];
  let quote: string | null = null;
  let depth = 0;
  let cur = '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quote) {
      if (c === quote) quote = null;
      cur += c;
      continue;
    }
    if (c === "'" || c === '"') quote = c;
    else if (c === '(') depth++;
    else if (c === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0 && (c === ';' || c === '|' || c === '&')) {
      if ((c === '|' || c === '&') && line[i + 1] === c) i++;
      parts.push(cur);
      cur = '';
      continue;
    }
    cur += c;
  }
  parts.push(cur);
  return parts.map((p) => p.trim()).filter(Boolean);
}

/** Comillas simples cuando hace falta, para volver a mostrar un argv. */
export function quoteArg(a: string): string {
  return /^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`;
}
