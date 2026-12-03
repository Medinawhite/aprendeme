import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { yaml } from '@codemirror/lang-yaml';
import { HighlightStyle, StreamLanguage, syntaxHighlighting, type LanguageSupport } from '@codemirror/language';
import { dockerFile } from '@codemirror/legacy-modes/mode/dockerfile';
import { properties } from '@codemirror/legacy-modes/mode/properties';
import { shell } from '@codemirror/legacy-modes/mode/shell';
import { Compartment, EditorState, type Extension } from '@codemirror/state';
import { EditorView, highlightActiveLine, keymap, lineNumbers } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import { RotateCcw } from 'lucide-react';
import { useEffect, useRef } from 'react';
import styles from './lab.module.css';

/** Modo de CodeMirror según el nombre del fichero (academia-spec §7.3). */
function languageFor(path: string): Extension {
  const name = path.split('/').pop() ?? path;
  if (/^(Dockerfile|Containerfile)(\..*)?$|\.dockerfile$/i.test(name)) return StreamLanguage.define(dockerFile);
  if (/\.ya?ml$/i.test(name)) return yaml() as LanguageSupport;
  if (/\.json$/i.test(name)) return json();
  if (/\.(m?js|cjs|ts)$/i.test(name)) return javascript({ typescript: name.endsWith('.ts') });
  if (/^\.env|\.env$|\.(properties|ini)$/i.test(name)) return StreamLanguage.define(properties);
  if (/\.sh$/i.test(name)) return StreamLanguage.define(shell);
  return [];
}

const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.definitionKeyword, t.modifier, t.controlKeyword, t.operatorKeyword], color: 'var(--syn-keyword)' },
  { tag: [t.string, t.special(t.string), t.regexp], color: 'var(--syn-string)' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: 'var(--syn-comment)', fontStyle: 'italic' },
  { tag: [t.number, t.bool, t.null, t.atom], color: '#F5C542' },
  { tag: [t.propertyName, t.attributeName, t.definition(t.propertyName)], color: '#9CC7FF' },
  { tag: [t.variableName, t.typeName], color: 'var(--ink)' },
]);

const theme = EditorView.theme(
  {
    '&': { backgroundColor: 'transparent', color: 'var(--ink)', fontSize: '15px', height: '100%' },
    '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '24px' },
    '.cm-content': { caretColor: 'var(--brand)', padding: '10px 0' },
    '.cm-gutters': { backgroundColor: 'transparent', color: 'var(--syn-lineno)', border: 'none' },
    '.cm-activeLine': { backgroundColor: 'rgba(255,255,255,0.03)' },
    '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--ink-2)' },
    '&.cm-focused': { outline: 'none' },
    '&.cm-focused .cm-cursor': { borderLeftColor: 'var(--brand)' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': { backgroundColor: 'rgba(163,230,53,0.25)' },
  },
  { dark: true },
);

interface EditorProps {
  files: Record<string, string>;
  /** Pestañas en orden. */
  paths: string[];
  editable: string[];
  active: string;
  onActive(path: string): void;
  onChange(path: string, content: string): void;
  /** Devuelve el fichero a su contenido inicial. */
  onRestore(path: string): void;
}

/** Editor de ficheros del lab con pestañas (CodeMirror 6). Los ficheros no editables se abren en solo lectura. */
export function Editor({ files, paths, editable, active, onActive, onChange, onRestore }: EditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const lang = useRef(new Compartment());
  const ro = useRef(new Compartment());
  const activeRef = useRef(active);
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  });
  const readOnly = !editable.includes(active);

  // Crear la vista una vez.
  useEffect(() => {
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: '',
        extensions: [
          lineNumbers(),
          history(),
          highlightActiveLine(),
          keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
          syntaxHighlighting(highlight),
          theme,
          EditorView.lineWrapping,
          lang.current.of([]),
          ro.current.of(EditorState.readOnly.of(true)),
          EditorView.contentAttributes.of({ 'aria-label': 'Editor de ficheros del lab' }),
          EditorView.updateListener.of((u) => {
            if (u.docChanged && u.transactions.some((tr) => tr.isUserEvent('input') || tr.isUserEvent('delete') || tr.isUserEvent('undo') || tr.isUserEvent('redo'))) {
              onChangeRef.current(activeRef.current, u.state.doc.toString());
            }
          }),
        ],
      }),
    });
    view.current = v;
    return () => v.destroy();
  }, []);

  // Cambiar de pestaña o sincronizar cambios externos (Restaurar, solución, `echo > fichero`).
  const content = files[active] ?? '';
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    const switched = activeRef.current !== active;
    activeRef.current = active;
    const effects = [lang.current.reconfigure(languageFor(active)), ro.current.reconfigure([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)])];
    if (switched || v.state.doc.toString() !== content) {
      v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: content }, effects, ...(switched ? { selection: { anchor: 0 } } : {}) });
    } else v.dispatch({ effects });
  }, [active, content, readOnly]);

  return (
    <div className={styles.editor} data-keys="off">
      <div className={styles.tabs} role="tablist" aria-label="Ficheros del lab">
        {paths.map((p) => (
          <button key={p} type="button" role="tab" aria-selected={p === active} className={styles.tab} onClick={() => onActive(p)}>
            {p}
            {!editable.includes(p) && <span className={styles.tabRo}> · solo lectura</span>}
          </button>
        ))}
        {!readOnly && (
          <button type="button" className={styles.restoreFile} onClick={() => onRestore(active)} title="Devolver el fichero a su contenido inicial">
            <RotateCcw size={14} aria-hidden="true" /> Restaurar
          </button>
        )}
      </div>
      <div ref={host} className={styles.cm} role="tabpanel" />
    </div>
  );
}
