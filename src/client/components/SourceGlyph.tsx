import type { CSSProperties } from 'react';
import {
  Activity,
  Building2,
  FileJson,
  Landmark,
  Leaf,
  LineChart,
  Rss,
  ScrollText,
  ShieldAlert,
} from 'lucide-react';

const GLYPHS: Record<string, typeof Activity> = {
  activity: Activity,
  scroll: ScrollText,
  shield: ShieldAlert,
  building: Building2,
  landmark: Landmark,
  leaf: Leaf,
  chart: LineChart,
  feed: Rss,
  json: FileJson,
};

interface SourceGlyphProps {
  glyph: string;
  color: string;
  size?: 'xs' | 'sm' | 'md' | 'lg';
}

export function SourceGlyph({ glyph, color, size = 'md' }: SourceGlyphProps) {
  const Icon = GLYPHS[glyph] ?? Rss;
  return (
    <span
      className={`source-glyph source-glyph-${size}`}
      style={{ '--glyph-color': color } as CSSProperties}
      aria-hidden="true"
    >
      <Icon strokeWidth={1.8} />
    </span>
  );
}

export function BrandMark({ size = 38 }: { size?: number }) {
  return (
    <svg
      className="brand-mark"
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
    >
      <circle
        cx="32"
        cy="32"
        r="21"
        stroke="currentColor"
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeDasharray="84 48"
        transform="rotate(-38 32 32)"
      />
      <circle cx="32" cy="32" r="11.5" stroke="#0B6BFF" strokeWidth="3.4" />
      <circle cx="32" cy="32" r="4.4" fill="currentColor" />
      <circle cx="50.5" cy="15.5" r="3.4" fill="#0B6BFF" />
    </svg>
  );
}
