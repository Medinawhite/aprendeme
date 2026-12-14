/** Subconjunto de las plantillas de Go que usa Helm (kubernetes-spec §4.6). */
import { parse, stringify } from 'yaml';
import { encode64, type Json } from './state';

export class TemplateError extends Error {}

type Node =
  | { t: 'text'; v: string }
  | { t: 'out'; e: string; line: number }
  | { t: 'set'; name: string; e: string; line: number }
  | { t: 'if'; branches: { e?: string; body: Node[] }[]; line: number }
  | { t: 'with'; e: string; body: Node[]; other: Node[]; line: number }
  | { t: 'range'; vars: string[]; e: string; body: Node[]; other: Node[]; line: number };

interface Scope {
  dot: Json;
  vars: Record<string, Json>;
}

/** Trozos de texto y acciones, con los guiones que se comen los espacios ya aplicados. */
function lex(src: string): ({ text: string } | { action: string; line: number })[] {
  const out: ({ text: string } | { action: string; line: number })[] = [];
  const re = /\{\{(-)?\s*(\/\*[\s\S]*?\*\/|(?:"(?:\\.|[^"])*"|`[^`]*`|[^}"`]|\}(?!\}))*?)\s*(-)?\}\}/g;
  let last = 0;
  let trim = false;
  for (let m = re.exec(src); m; m = re.exec(src)) {
    let text = src.slice(last, m.index);
    if (trim) text = text.replace(/^\s+/, '');
    if (m[1]) text = text.replace(/\s+$/, '');
    out.push({ text });
    if (!m[2]!.startsWith('/*')) out.push({ action: m[2]!.trim(), line: src.slice(0, m.index).split('\n').length });
    trim = Boolean(m[3]);
    last = m.index + m[0].length;
  }
  const tail = src.slice(last);
  if (tail.includes('{{')) throw new TemplateError(`${src.slice(0, last + tail.indexOf('{{')).split('\n').length}: unclosed action`);
  out.push({ text: trim ? tail.replace(/^\s+/, '') : tail });
  return out;
}

export class Templates {
  private defs = new Map<string, Node[]>();

  constructor(private readonly root: Json, files: { name: string; text: string }[]) {
    for (const f of files) this.defs.set(f.name, this.parse(f.name, f.text));
  }

  private parse(name: string, src: string): Node[] {
    let toks: ReturnType<typeof lex>;
    const bad = (line: number | string, msg: string) => new TemplateError(`parse error at (${name}:${line}): ${msg}`);
    try {
      toks = lex(src);
    } catch (e) {
      throw bad((e as Error).message.split(':')[0]!, 'unclosed action');
    }
    let i = 0;
    const block = (stops: string[]): { body: Node[]; stop: string } => {
      const body: Node[] = [];
      while (i < toks.length) {
        const k = toks[i++]!;
        if ('text' in k) {
          if (k.text) body.push({ t: 'text', v: k.text });
          continue;
        }
        const [word, rest] = [/^\S+/.exec(k.action)?.[0] ?? '', k.action.replace(/^\S+\s*/, '')];
        if (stops.includes(word)) return { body, stop: k.action };
        if (word === 'if') {
          const branches: { e?: string; body: Node[] }[] = [];
          let cond: string | undefined = rest;
          for (;;) {
            const b = block(['else', 'end']);
            branches.push({ ...(cond === undefined ? {} : { e: cond }), body: b.body });
            if (b.stop === 'end') break;
            cond = /^else\s+if\s+(.*)$/s.exec(b.stop)?.[1];
          }
          body.push({ t: 'if', branches, line: k.line });
        } else if (word === 'with' || word === 'range') {
          const b = block(['else', 'end']);
          const other = b.stop === 'end' ? [] : block(['end']).body;
          const v = /^((?:\$\w+)(?:\s*,\s*\$\w+)?)\s*:=\s*(.*)$/s.exec(rest);
          const vars = v ? v[1]!.split(',').map((x) => x.trim()) : [];
          body.push(word === 'with' ? { t: 'with', e: v?.[2] ?? rest, body: b.body, other, line: k.line } : { t: 'range', vars, e: v?.[2] ?? rest, body: b.body, other, line: k.line });
        } else if (word === 'define') {
          const key = /"([^"]+)"/.exec(rest)?.[1] ?? '';
          this.defs.set(key, block(['end']).body);
        } else if (word === 'end' || word === 'else') throw bad(k.line, `unexpected {{${word}}}`);
        else {
          const set = /^(\$\w+)\s*:?=\s*(.*)$/s.exec(k.action);
          body.push(set ? { t: 'set', name: set[1]!, e: set[2]!, line: k.line } : { t: 'out', e: word === 'template' ? `include ${rest}` : k.action, line: k.line });
        }
      }
      if (stops.length) throw bad(src.split('\n').length, 'unexpected EOF');
      return { body, stop: '' };
    };
    return block([]).body;
  }

  render(name: string): string {
    return this.run(this.defs.get(name)!, { dot: this.root, vars: { $: this.root } }, name);
  }

  private run(nodes: Node[], sc: Scope, name: string): string {
    let out = '';
    for (const n of nodes) {
      if (n.t === 'text') {
        out += n.v;
        continue;
      }
      const ev = (e: string) => this.eval(e, sc, name, n.line);
      if (n.t === 'out') out += text(ev(n.e));
      else if (n.t === 'set') sc.vars[n.name] = ev(n.e);
      else if (n.t === 'if') {
        const b = n.branches.find((x) => x.e === undefined || truthy(ev(x.e)));
        if (b) out += this.run(b.body, { dot: sc.dot, vars: { ...sc.vars } }, name);
      } else if (n.t === 'with') {
        const v = ev(n.e);
        out += truthy(v) ? this.run(n.body, { dot: v, vars: { ...sc.vars } }, name) : this.run(n.other, sc, name);
      } else {
        const v = ev(n.e);
        const items: [Json, Json][] = Array.isArray(v) ? v.map((x, i) => [i, x]) : v && typeof v === 'object' ? Object.keys(v).sort().map((k) => [k, v[k]]) : typeof v === 'number' ? Array.from({ length: v }, (_, i) => [i, i]) : [];
        if (!items.length) out += this.run(n.other, sc, name);
        for (const [k, x] of items) {
          const vars = { ...sc.vars };
          if (n.vars.length === 2) Object.assign(vars, { [n.vars[0]!]: k, [n.vars[1]!]: x });
          else if (n.vars[0]) vars[n.vars[0]] = x;
          out += this.run(n.body, { dot: x, vars }, name);
        }
      }
    }
    return out;
  }

  // ---------------------------------------------------------------- expresiones

  private eval(src: string, sc: Scope, name: string, line: number): Json {
    const toks = src.match(/"(?:\\.|[^"\\])*"|`[^`]*`|\(|\)|\||[^\s()|]+/g) ?? [];
    let i = 0;
    const fail = (at: string, msg: string) => new TemplateError(`template: ${name}:${line}:${Math.max(1, src.indexOf(at) + 4)}: executing "${name}" at <${at}>: ${msg}`);
    const field = (base: Json, path: string, at: string): Json => {
      let v = base;
      for (const k of path.split('.').filter(Boolean)) {
        if (v === undefined || v === null) throw fail(at, `nil pointer evaluating interface {}.${k}`);
        v = typeof v === 'object' ? v[k] : undefined;
      }
      return v;
    };
    const atom = (): Json => {
      const t = toks[i++]!;
      if (t === '(') {
        const v = pipe();
        const close = toks[i++] ?? '';
        if (!close.startsWith(')')) throw fail(src, 'unclosed left paren');
        const next = toks[i];
        if (next && /^\.\w/.test(next) && src.includes(`)${next}`)) {
          i++;
          return field(v, next, next);
        }
        return v;
      }
      if (t[0] === '"') return JSON.parse(t) as string;
      if (t[0] === '`') return t.slice(1, -1);
      if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
      if (t === 'true' || t === 'false') return t === 'true';
      if (t === 'nil') return undefined;
      if (t === '.') return sc.dot;
      if (t.startsWith('.')) return field(sc.dot, t, t);
      if (t.startsWith('$')) {
        const [v, ...rest] = t.split('.');
        if (!(v! in sc.vars)) throw new TemplateError(`parse error at (${name}:${line}): undefined variable "${v}"`);
        return field(sc.vars[v!], rest.join('.'), t);
      }
      return call(t, []);
    };
    const call = (fn: string, args: Json[]): Json => {
      if (fn === 'include') {
        const body = this.defs.get(String(args[0]));
        if (!body) throw fail(src, `error calling include: template: no template "${args[0]}" associated with template "gotpl"`);
        return this.run(body, { dot: args[1], vars: { $: args[1] } }, name);
      }
      const f = FUNCS[fn];
      if (!f) throw new TemplateError(`parse error at (${name}:${line}): function "${fn}" not defined`);
      try {
        return f(args);
      } catch (e) {
        throw e instanceof TemplateError ? e : fail(src, (e as Error).message);
      }
    };
    const command = (piped?: { v: Json }): Json => {
      const t = toks[i]!;
      if (/^[a-zA-Z]\w*$/.test(t) && !['true', 'false', 'nil'].includes(t)) {
        i++;
        const args: Json[] = [];
        while (i < toks.length && toks[i] !== '|' && toks[i] !== ')') args.push(atom());
        if (piped) args.push(piped.v);
        return call(t, args);
      }
      return atom();
    };
    const pipe = (): Json => {
      let v = command();
      while (toks[i] === '|') {
        i++;
        v = command({ v });
      }
      return v;
    };
    if (!toks.length) throw new TemplateError(`parse error at (${name}:${line}): missing value for command`);
    return pipe();
  }
}

const truthy = (v: Json): boolean => Boolean(v) && !(Array.isArray(v) && !v.length) && !(typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length);
const text = (v: Json): string => (v === undefined || v === null ? '' : typeof v === 'object' ? (Array.isArray(v) ? `[${v.map(text).join(' ')}]` : `map[${Object.keys(v).sort().map((k) => `${k}:${text(v[k])}`).join(' ')}]`) : String(v));
export const toYaml = (v: Json): string => stringify(v ?? null, { lineWidth: 0, aliasDuplicateObjects: false }).replace(/\n$/, '');
const pad = (n: number, t: string): string => t.split('\n').map((l) => ' '.repeat(n) + l).join('\n');
const pairwise = (a: Json[], f: (x: Json, y: Json) => boolean): boolean => f(a[0], a[1]);

// Los argumentos llegan sin tipo, como en las plantillas.
const FUNCS: Record<string, (a: Json) => Json> = {
  default: ([d, v]) => (truthy(v) ? v : d),
  quote: (a: Json[]) => a.filter((x) => x !== undefined && x !== null).map((x) => JSON.stringify(text(x))).join(' '),
  squote: (a: Json[]) => a.map((x) => `'${text(x)}'`).join(' '),
  toYaml: ([v]) => toYaml(v),
  toJson: ([v]) => JSON.stringify(v),
  fromYaml: ([v]) => parse(String(v)) as Json,
  indent: ([n, t]) => pad(Number(n), text(t)),
  nindent: ([n, t]) => `\n${pad(Number(n), text(t))}`,
  eq: ([x, ...ys]: Json[]) => ys.some((y) => x === y),
  ne: (a) => pairwise(a, (x, y) => x !== y),
  lt: (a) => pairwise(a, (x, y) => x < y),
  le: (a) => pairwise(a, (x, y) => x <= y),
  gt: (a) => pairwise(a, (x, y) => x > y),
  ge: (a) => pairwise(a, (x, y) => x >= y),
  and: (a: Json[]) => a.find((x) => !truthy(x)) ?? a.at(-1),
  or: (a: Json[]) => a.find(truthy) ?? a.at(-1),
  not: ([x]) => !truthy(x),
  empty: ([x]) => !truthy(x),
  coalesce: (a: Json[]) => a.find(truthy),
  ternary: ([yes, no, c]) => (c ? yes : no),
  required: ([msg, v]) => {
    if (v === undefined || v === null || v === '') throw new Error(`error calling required: ${msg}`);
    return v;
  },
  fail: ([msg]) => {
    throw new Error(`error calling fail: ${msg}`);
  },
  printf: ([f, ...a]) => String(f).replace(/%(\.\d+)?[svdq]/g, (m) => (m.endsWith('q') ? JSON.stringify(text(a.shift())) : text(a.shift()))),
  upper: ([t]) => text(t).toUpperCase(),
  lower: ([t]) => text(t).toLowerCase(),
  trim: ([t]) => text(t).trim(),
  trunc: ([n, t]) => text(t).slice(0, Number(n)),
  trimSuffix: ([x, t]) => (text(t).endsWith(text(x)) ? text(t).slice(0, -text(x).length) : text(t)),
  trimPrefix: ([x, t]) => (text(t).startsWith(text(x)) ? text(t).slice(text(x).length) : text(t)),
  replace: ([from, to, t]) => text(t).split(text(from)).join(text(to)),
  contains: ([x, t]) => text(t).includes(text(x)),
  b64enc: ([t]) => encode64(text(t)),
  toString: ([t]: Json[]) => text(t),
  int: ([t]) => Math.trunc(Number(t)) || 0,
  add: (a: Json[]) => a.reduce((x: number, y) => x + Number(y), 0),
  mul: (a: Json[]) => a.reduce((x: number, y) => x * Number(y), 1),
  len: ([v]) => (v && typeof v === 'object' ? Object.keys(v).length : text(v).length),
  list: (a: Json[]) => a,
  dict: (a: Json[]) => Object.fromEntries(Array.from({ length: a.length / 2 }, (_, i) => [a[i * 2], a[i * 2 + 1]])),
  hasKey: ([o, k]) => Boolean(o && k in o),
  join: ([sep, l]) => (l as Json[]).map(text).join(text(sep)),
};
