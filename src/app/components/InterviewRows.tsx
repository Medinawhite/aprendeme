import type { InterviewKey, UnitContent } from '@core/content';
import { lastAttempt, type SaveV1 } from '@core/progress';
import { paths } from '../paths';
import { RowLink, RowList } from './RowLink';

const KEYS: InterviewKey[] = ['junior', 'mid'];
const NAMES: Record<InterviewKey, string> = { junior: 'Junior', mid: 'Mid' };

/** Entrevistas Junior y Mid de una unidad con su último intento (academia-spec §11.1, §11.2). */
export function InterviewRows({ unit, save, prefix = 'Entrevista ' }: { unit: UnitContent; save: SaveV1; prefix?: string }) {
  return (
    <RowList label={`Entrevistas de ${unit.entry.title}`}>
      {KEYS.map((key) => {
        const iv = unit.interviews[key];
        if (!iv) return null;
        const last = lastAttempt(save, iv);
        const passed = last && last.score >= iv.passMark;
        return (
          <RowLink
            key={key}
            to={paths.interview(unit.entry.id, key)}
            label={`${prefix}${NAMES[key]}`}
            aside={last ? `Último intento ${Math.round(last.score)} %` : 'Sin intentar'}
            tone={last ? (passed ? 'ok' : 'warn') : 'muted'}
          />
        );
      })}
    </RowList>
  );
}
