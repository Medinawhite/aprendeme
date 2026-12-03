import type { HTMLAttributes, ReactNode } from 'react';
import { Link } from 'react-router';
import styles from './Card.module.css';

interface CardProps extends HTMLAttributes<HTMLElement> {
  as?: 'section' | 'div' | 'aside' | 'article';
}

export function Card({ as: Tag = 'section', className, ...rest }: CardProps) {
  return <Tag className={[styles.card, className].filter(Boolean).join(' ')} {...rest} />;
}

interface CardHeaderProps {
  title: ReactNode;
  /** Nivel del título: `h1` si la tarjeta es lo principal de la página. */
  level?: 'h1' | 'h2';
  id?: string;
  link?: { to: string; label: string };
}

export function CardHeader({ title, id, link, level: Heading = 'h2' }: CardHeaderProps) {
  return (
    <div className={styles.header}>
      <Heading className={styles.title} id={id}>
        {title}
      </Heading>
      {link && (
        <Link className={styles.headerLink} to={link.to}>
          {link.label}
        </Link>
      )}
    </div>
  );
}
