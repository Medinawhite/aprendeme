import {
  Anchor,
  Award,
  Badge,
  BadgeCheck,
  Box,
  Crown,
  Database,
  FileCode,
  Layers,
  LightbulbOff,
  Network,
  Rocket,
  RotateCcw,
  Search,
  Shield,
  Siren,
  Sparkles,
  TrendingUp,
  Wrench,
  type LucideIcon,
} from 'lucide-react';

/**
 * Traduce los nombres de icono del contenido (`units.json`, logros) a iconos de Lucide.
 * Un nombre desconocido cae en `Award`, así una unidad nueva nunca rompe la interfaz.
 */
const ICONS: Record<string, LucideIcon> = {
  anchor: Anchor,
  badge: Badge,
  'badge-star': BadgeCheck,
  'bulb-off': LightbulbOff,
  crown: Crown,
  cube: Box,
  database: Database,
  'file-code': FileCode,
  layers: Layers,
  magnifier: Search,
  network: Network,
  rocket: Rocket,
  rotate: RotateCcw,
  shield: Shield,
  siren: Siren,
  sparkle: Sparkles,
  'trend-up': TrendingUp,
  wrench: Wrench,
};

export function iconFor(name: string): LucideIcon {
  return ICONS[name] ?? Award;
}
