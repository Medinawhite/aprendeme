/** Parser de flags al estilo de la CLI de Docker (cobra): `--name=web`, `--name web`, `-dit`, `-p8080:80`. */

export interface FlagSpec {
  /** Nombre largo sin guiones. */
  name: string;
  short?: string;
  value: boolean;
}

export interface ParsedFlags {
  flags: Map<string, string[]>;
  positionals: string[];
  error?: string;
}

/**
 * `stopAtPositional`: en `docker run IMAGEN cmd…` todo lo que va después de la imagen es el comando.
 * `nPositional`: cuántos posicionales leer antes de parar (1 en run/exec/create).
 */
export function parseFlags(args: string[], specs: FlagSpec[], cmd: string, opts: { stopAfter?: number } = {}): ParsedFlags {
  const flags = new Map<string, string[]>();
  const positionals: string[] = [];
  const byLong = new Map(specs.map((s) => [s.name, s]));
  const byShort = new Map(specs.filter((s) => s.short).map((s) => [s.short!, s]));
  const set = (s: FlagSpec, v: string) => flags.set(s.name, [...(flags.get(s.name) ?? []), v]);
  const help = `See 'docker ${cmd} --help'.`;

  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (opts.stopAfter !== undefined && positionals.length >= opts.stopAfter) {
      positionals.push(...args.slice(i));
      break;
    }
    if (a === '--') {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const name = a.slice(2, eq > 0 ? eq : undefined);
      const s = byLong.get(name);
      if (!s) return { flags, positionals, error: `unknown flag: --${name}\n${help}` };
      if (!s.value) {
        set(s, eq > 0 ? a.slice(eq + 1) : 'true');
        continue;
      }
      const v = eq > 0 ? a.slice(eq + 1) : args[++i];
      if (v === undefined) return { flags, positionals, error: `flag needs an argument: --${name}\n${help}` };
      set(s, v);
      continue;
    }
    if (a.startsWith('-') && a.length > 1) {
      for (let k = 1; k < a.length; k++) {
        const ch = a[k]!;
        const s = byShort.get(ch);
        if (!s) return { flags, positionals, error: `unknown shorthand flag: '${ch}' in ${a}\n${help}` };
        if (!s.value) {
          set(s, 'true');
          continue;
        }
        let v = a.slice(k + 1).replace(/^=/, '');
        if (!v) v = args[++i] ?? '';
        if (!v) return { flags, positionals, error: `flag needs an argument: '${ch}' in -${ch}\n${help}` };
        set(s, v);
        break;
      }
      continue;
    }
    positionals.push(a);
  }
  return { flags, positionals };
}

export const has = (p: ParsedFlags, name: string) => p.flags.get(name)?.some((v) => v !== 'false') ?? false;
export const val = (p: ParsedFlags, name: string) => p.flags.get(name)?.at(-1);
export const all = (p: ParsedFlags, name: string) => p.flags.get(name) ?? [];

export const f = (name: string, short?: string, value = false): FlagSpec => ({ name, ...(short ? { short } : {}), value });
export const v = (name: string, short?: string): FlagSpec => f(name, short, true);
