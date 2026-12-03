import { createElement } from 'react';
import { iconFor } from './icons';

interface ContentIconProps {
  name: string;
  size?: number;
  color?: string;
  strokeWidth?: number;
}

/** Icono decorativo (aria-hidden) a partir de un nombre del contenido. */
export function ContentIcon({ name, size = 24, color = 'currentColor', strokeWidth = 2 }: ContentIconProps) {
  // Los iconos son componentes estáticos de Lucide elegidos por nombre, no se crean en cada render.
  return createElement(iconFor(name), { 'aria-hidden': true, focusable: 'false', size, color, strokeWidth });
}
