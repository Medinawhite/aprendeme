import { Download, Trash2, Upload } from 'lucide-react';
import { useRef, useState, type ChangeEvent } from 'react';
import { useCatalog, type Catalog } from '@core/content';
import { Echo, SpeechBubble } from '@core/mascot';
import { backupFileName, makeBackup, parseBackup, unitProgress, useProgress, useSave, type SaveV1 } from '@core/progress';
import { Button, Card } from '@core/ui';
import { plural } from '../../format';
import styles from './SettingsPage.module.css';

/** Resumen corto de un progreso, para comparar antes de importar o borrar. */
function summary(catalog: Catalog, save: SaveV1): string {
  const done = catalog.units.reduce((n, u) => n + unitProgress(u, save).completed, 0);
  const total = catalog.units.reduce((n, u) => n + u.lessons.length, 0);
  const ach = Object.values(save.achievements).filter((a) => 'unlockedAt' in a).length;
  return `${done} de ${total} lecciones completadas · ${plural(ach, 'logro', 'logros')}`;
}

type Status = { kind: 'ok' | 'err'; text: string } | undefined;

/** Ajustes (academia-spec §9.1): exportar, importar y borrar el progreso. */
export function SettingsPage() {
  const catalog = useCatalog();
  const save = useSave();
  const replace = useProgress((s) => s.replace);
  const reset = useProgress((s) => s.reset);
  const [status, setStatus] = useState<Status>();
  const [incoming, setIncoming] = useState<{ name: string; save: SaveV1 }>();
  const fileInput = useRef<HTMLInputElement>(null);
  const importDialog = useRef<HTMLDialogElement>(null);
  const resetDialog = useRef<HTMLDialogElement>(null);

  const exportProgress = () => {
    const now = new Date();
    const blob = new Blob([JSON.stringify(makeBackup(save, now), null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = backupFileName(now);
    a.click();
    URL.revokeObjectURL(url);
    setStatus({ kind: 'ok', text: `Progreso exportado: ${a.download}` });
  };

  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const result = parseBackup(await file.text());
    if (!result.ok) {
      setStatus({ kind: 'err', text: `No se ha importado ${file.name}: ${result.error}` });
      return;
    }
    setStatus(undefined);
    setIncoming({ name: file.name, save: result.save });
    importDialog.current?.showModal();
  };

  const confirmImport = () => {
    if (!incoming) return;
    replace(incoming.save);
    importDialog.current?.close();
    setStatus({ kind: 'ok', text: `Progreso importado desde ${incoming.name}.` });
    setIncoming(undefined);
  };

  const confirmReset = () => {
    reset();
    resetDialog.current?.close();
    setStatus({ kind: 'ok', text: 'Progreso borrado. Empiezas de cero.' });
  };

  return (
    <div className={styles.wrap}>
      <div className={styles.intro}>
        <Echo state="idle" size={110} />
        <div className={styles.introBody}>
          <h1 className={styles.title}>Ajustes</h1>
          <SpeechBubble small>Tu progreso vive solo en este navegador. Exporta una copia de vez en cuando: los backups no se hacen solos.</SpeechBubble>
        </div>
      </div>

      <Card aria-labelledby="set-progress">
        <h2 id="set-progress" className={styles.cardTitle}>
          Tu progreso
        </h2>
        <p className={styles.summary}>{summary(catalog, save)}</p>

        <div className={styles.rows}>
          <div className={styles.row}>
            <div>
              <h3 className={styles.rowTitle}>Exportar</h3>
              <p className={styles.rowText}>Descarga un fichero JSON con tus lecciones, labs, entrevistas y logros.</p>
            </div>
            <Button variant="secondary" onClick={exportProgress}>
              <Download size={16} aria-hidden="true" /> Exportar progreso
            </Button>
          </div>
          <div className={styles.row}>
            <div>
              <h3 className={styles.rowTitle}>Importar</h3>
              <p className={styles.rowText}>Carga un fichero exportado antes, en este u otro navegador. Sustituye el progreso actual.</p>
            </div>
            <Button variant="secondary" onClick={() => fileInput.current?.click()}>
              <Upload size={16} aria-hidden="true" /> Importar progreso
            </Button>
            <input ref={fileInput} type="file" accept="application/json,.json" className="visually-hidden" tabIndex={-1} aria-hidden="true" onChange={onFile} />
          </div>
          <div className={styles.row}>
            <div>
              <h3 className={styles.rowTitle}>Borrar todo</h3>
              <p className={styles.rowText}>Vuelve a empezar de cero: lecciones, labs, entrevistas y logros.</p>
            </div>
            <Button variant="secondary" className={styles.danger} onClick={() => resetDialog.current?.showModal()}>
              <Trash2 size={16} aria-hidden="true" /> Borrar progreso
            </Button>
          </div>
        </div>

        <p className={styles.status} data-kind={status?.kind} role="status" aria-live="polite">
          {status?.text}
        </p>
      </Card>

      <dialog ref={importDialog} className={styles.dialog} aria-labelledby="imp-title" onClose={() => setIncoming(undefined)}>
        <h2 id="imp-title" className={styles.dialogTitle}>
          ¿Importar este progreso?
        </h2>
        {incoming && (
          <dl className={styles.compare}>
            <dt>Ahora</dt>
            <dd>{summary(catalog, save)}</dd>
            <dt>{incoming.name}</dt>
            <dd>{summary(catalog, incoming.save)}</dd>
          </dl>
        )}
        <p className={styles.dialogText}>El progreso actual se sustituye por el del fichero. Si quieres conservarlo, expórtalo antes.</p>
        <form method="dialog" className={styles.dialogActions}>
          <Button type="submit" variant="secondary" autoFocus>
            Cancelar
          </Button>
          <Button type="button" onClick={confirmImport}>
            Importar
          </Button>
        </form>
      </dialog>

      <dialog ref={resetDialog} className={styles.dialog} aria-labelledby="reset-title">
        <h2 id="reset-title" className={styles.dialogTitle}>
          ¿Borrar todo el progreso?
        </h2>
        <p className={styles.dialogText}>
          Se borran tus lecciones, labs, intentos de entrevista y logros (ahora: {summary(catalog, save)}). <strong>No se puede deshacer</strong>, salvo que tengas una copia exportada.
        </p>
        <form method="dialog" className={styles.dialogActions}>
          <Button type="submit" variant="secondary" autoFocus>
            Cancelar
          </Button>
          <Button type="button" className={styles.dangerSolid} onClick={confirmReset}>
            Borrar todo
          </Button>
        </form>
      </dialog>
    </div>
  );
}
