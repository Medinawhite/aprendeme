import { lazy, Suspense } from 'react';
import { useParams } from 'react-router';
import { useUnit } from '@core/content';
import { useUnitSimulator } from '@core/units';
import { NotFoundPage, SandboxUnavailable } from '../placeholders';

// El sandbox usa el editor (CodeMirror): se carga bajo demanda, como los labs.
const SandboxView = lazy(() => import('@core/lab/SandboxView').then((m) => ({ default: m.SandboxView })));

/** Consola libre de una unidad (academia-spec §7.5, ruta `#/u/:unit/sandbox`). */
export function SandboxPage() {
  const { unit: unitId } = useParams();
  const unit = useUnit(unitId);
  const { simulator, loading } = useUnitSimulator(unit?.track.sandbox ? unit.entry.simulator : undefined);
  if (!unit) return <NotFoundPage />;
  if (loading) return <p role="status">Preparando la consola…</p>;
  if (!simulator || !unit.track.sandbox) return <SandboxUnavailable unit={unit} />;
  return (
    <Suspense fallback={<p role="status">Preparando la consola…</p>}>
      <SandboxView id={unit.entry.id} title={unit.entry.title} simulator={simulator} config={unit.track.sandbox} />
    </Suspense>
  );
}
