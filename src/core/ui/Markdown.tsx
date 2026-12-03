import { useMemo } from 'react';
import { marked } from 'marked';
import styles from './Markdown.module.css';

marked.use({ gfm: true, breaks: false });

interface MarkdownProps {
  text: string;
  /** En línea (`code`, **negrita**, enlaces) sin párrafos: para enunciados, opciones y objetivos. */
  inline?: boolean;
  className?: string;
  as?: 'div' | 'span' | 'p' | 'h1' | 'h2';
  id?: string;
}

/**
 * Markdown del contenido (academia-spec §5): `body`, `explain`, `prompt`, `modelAnswer`… El contenido
 * es nuestro y de confianza (academia-spec §3), así que se inserta como HTML sin sanear.
 */
export function Markdown({ text, inline, className, as, id }: MarkdownProps) {
  const html = useMemo(() => (inline ? marked.parseInline(text, { async: false }) : marked.parse(text, { async: false })), [text, inline]);
  const Tag = as ?? (inline ? 'span' : 'div');
  return <Tag id={id} className={[styles.md, className].filter(Boolean).join(' ')} dangerouslySetInnerHTML={{ __html: html }} />;
}
