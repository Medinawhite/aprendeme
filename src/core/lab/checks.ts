/**
 * Motor de checks de los objetivos de un lab (academia-spec §4.4). Resuelve los genéricos
 * (`all`, `any`, `not`, `ran`, `event`, `file`) y delega el resto en los checks del simulador.
 */
import type { Check, FileCheckSpec } from '../content/types';
import type { UnitSimulator } from '../sim/types';

export interface CheckContext<S> {
  sim: UnitSimulator<S>;
  state: S;
  /** Comandos ejecutados (también los de dentro de un contenedor), ya partidos por `&&`, `|`… */
  ran: readonly string[];
  events: readonly string[];
}

const regexCache = new Map<string, RegExp>();
function re(source: string, flags: string): RegExp {
  const key = `${flags}/${source}`;
  let r = regexCache.get(key);
  if (!r) {
    r = new RegExp(source, flags);
    regexCache.set(key, r);
  }
  return r;
}

function fileCheck<S>(spec: FileCheckSpec, ctx: CheckContext<S>): boolean {
  const content = ctx.sim.getFile(ctx.state, spec.path);
  if ('absent' in spec) return content === undefined;
  if (content === undefined) return false;
  if ('contains' in spec) return content.includes(spec.contains);
  return re(spec.regex, spec.flags ?? '').test(content);
}

export function evaluateCheck<S>(check: Check, ctx: CheckContext<S>): boolean {
  const [key, arg] = Object.entries(check)[0] ?? [];
  switch (key) {
    case undefined:
      return false;
    case 'all':
      return (arg as Check[]).every((c) => evaluateCheck(c, ctx));
    case 'any':
      return (arg as Check[]).some((c) => evaluateCheck(c, ctx));
    case 'not':
      return !evaluateCheck(arg as Check, ctx);
    case 'ran': {
      const r = re(arg as string, 'i');
      return ctx.ran.some((line) => r.test(line));
    }
    case 'event': {
      const r = re(arg as string, 'i');
      return ctx.events.some((e) => r.test(e));
    }
    case 'file':
      return fileCheck(arg as FileCheckSpec, ctx);
    default: {
      const unitCheck = ctx.sim.checks[key];
      return unitCheck ? unitCheck(ctx.state, arg) : false;
    }
  }
}
