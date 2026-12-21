import type { ReactNode } from 'react';
import type { Color } from '../engine';
import type { Glyph } from '../lib/glyphs';
import { fireworkPaths, PLAIN_SUITS, SUIT } from '../lib/ink';

/** Shared SVG definitions. Mounted once, at the root of the app. */
export function InkDefs() {
  return (
    <svg className="ink-defs" width="0" height="0" aria-hidden="true">
      <defs>
        <linearGradient id="ink-rainbow" gradientUnits="userSpaceOnUse" x1="5" y1="0" x2="95" y2="142">
          {PLAIN_SUITS.slice(0, 4).map((suit, i) => (
            <stop key={suit} offset={i / 3} style={{ stopColor: `var(--suit-${suit})` }} />
          ))}
        </linearGradient>
        {/* Hemp leaf (asanoha) */}
        <pattern id="ink-asanoha" width="18" height="31.2" patternUnits="userSpaceOnUse" patternTransform="translate(5 8)">
          <path
            className="back-lines"
            d="M0 0L18 31.2M18 0L0 31.2M0 15.6H18M0 0H18M9 0V31.2M0 0V31.2M0 0L9 5.2L18 0M0 31.2L9 26L18 31.2M0 15.6L9 10.4L18 15.6L9 20.8ZM0 0L0 10.4L9 15.6M18 0V10.4L9 15.6M0 31.2V20.8L9 15.6M18 31.2V20.8L9 15.6"
          />
        </pattern>
        {/* Blue-ocean waves (seigaiha) */}
        <pattern id="ink-seigaiha" width="18" height="9" patternUnits="userSpaceOnUse" patternTransform="translate(5 8)">
          <path
            className="back-lines"
            d="M0 9A9 9 0 0 1 18 9M3 9A6 6 0 0 1 15 9M6 9A3 3 0 0 1 12 9M-9 4.5A9 9 0 0 1 9 4.5M-6 4.5A6 6 0 0 1 6 4.5M-3 4.5A3 3 0 0 1 3 4.5M9 4.5A9 9 0 0 1 27 4.5M12 4.5A6 6 0 0 1 24 4.5M15 4.5A3 3 0 0 1 21 4.5"
          />
        </pattern>
      </defs>
    </svg>
  );
}

const SYMBOL: Record<Color, ReactNode> = {
  // Sun disc
  red: <circle cx="12" cy="12" r="9" fill="currentColor" />,
  // Ginkgo leaf
  yellow: (
    <path
      fill="currentColor"
      d="M11.2 14.2C7.6 14.8 3.4 13 1.4 9.2C3.2 4.6 7.6 2 11 2.4L12 8.2L13 2.4C16.4 2 20.8 4.6 22.6 9.2C20.6 13 16.4 14.8 12.8 14.2C12.7 17 13.2 19.6 14.4 21.8L12.6 22.6C11.3 20 10.9 17.2 11.2 14.2Z"
    />
  ),
  // Pine sprig
  green: (
    <path
      fill="none"
      stroke="currentColor"
      strokeWidth="2.3"
      strokeLinecap="round"
      d="M12 22.5V3M12 7.5L8.4 3.8M12 7.5L15.6 3.8M12 12.2L6 6.8M12 12.2L18 6.8M12 17L3.8 10.6M12 17L20.2 10.6M12 21L4.6 16M12 21L19.4 16"
    />
  ),
  // Breaking wave
  blue: (
    <path
      fill="currentColor"
      d="M.8 20.5C1 10.4 7 3.4 14.6 3.4C19.4 3.4 22.6 6.4 23 10.2C21 8.2 17.8 7.8 16 9.4C13.8 11.4 14.8 14.8 18 16C19.8 16.6 21.6 16.4 23.2 15.6C22.4 18.8 20 20.5 16.4 20.5Z"
    />
  ),
  // Snowflake
  white: (
    <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
      {[0, 60, 120].map((a) => (
        <path key={a} transform={`rotate(${a} 12 12)`} d="M12 1.5V22.5M8.8 3.6L12 6.6L15.2 3.6M8.8 20.4L12 17.4L15.2 20.4" />
      ))}
    </g>
  ),
  // Rainbow arc
  rainbow: (
    <g fill="none" strokeWidth="2.7">
      <path style={{ stroke: 'var(--suit-red)' }} d="M2 19A10 10 0 0 1 22 19" />
      <path style={{ stroke: 'var(--suit-yellow)' }} d="M5.4 19A6.6 6.6 0 0 1 18.6 19" />
      <path style={{ stroke: 'var(--suit-blue)' }} d="M8.8 19A3.2 3.2 0 0 1 15.2 19" />
    </g>
  ),
};

/** The suit's symbol. Decorative: always pair it with the suit's name. */
export function SuitSymbol({ suit, ...place }: { suit: Color; x?: number; y?: number; width?: number; height?: number }) {
  return (
    <svg className={`suit-symbol suit-${suit}`} viewBox="0 0 24 24" aria-hidden="true" {...place}>
      {SYMBOL[suit]}
    </svg>
  );
}

/** "Red · 赤" */
export function SuitLabel({ suit }: { suit: Color }) {
  return (
    <span className="suit-label">
      {SUIT[suit].label}
      <span className="kanji" lang="ja">
        {SUIT[suit].kanji}
      </span>
    </span>
  );
}

/** An ink firework, drawn inside another SVG. */
export function Firework({ suit, level, ...size }: { suit: Color; level: number } & Parameters<typeof fireworkPaths>[2]) {
  const paths = fireworkPaths(suit, level, size);
  return (
    <g className={`firework suit-${suit}`}>
      {paths.map((d, i) => (
        <path key={i} d={d} style={paths.length > 1 ? { stroke: `var(--suit-${PLAIN_SUITS[i]})` } : undefined} />
      ))}
    </g>
  );
}

const GLYPH_ART: Record<Glyph, ReactNode> = {
  lantern: (
    <path d="M18 7.5H30M16 12H32M16 36H32M18 40.5H30M16 12C8.5 18 8.5 30 16 36M32 12C39.5 18 39.5 30 32 36M11.6 18H36.4M10.4 24H37.6M11.6 30H36.4M24 3V7.5M24 40.5V46" />
  ),
  fan: (
    <path d="M4 20C14 8 34 8 44 20L24 41ZM14.5 31C20 25.5 28 25.5 33.5 31M12.5 13.8L24 41L35.5 13.8M20 11.3L24 41L28 11.3" />
  ),
  koi: (
    <>
      <path d="M13 31C10 19 22 7 39 8C43 22 33 36 20 35C17 40 12 43 5 43C9 39 9 35 13 31ZM29 8.6C27 13 31 19 40 18M22 15L17 9L27 10.5M30 33L34 40L36 29M17 22C20 22 22 24 22 27M22 18C25 18 27 20 27 23M23 26C26 26 28 28 28 31" />
      <circle cx="35" cy="12.6" r="1.2" fill="currentColor" />
    </>
  ),
  crane: <path d="M3 21L8 10L15 29L24 37L33 29L45 12L30 24L27 5L18 24L15 29M18 24L24 37L30 24M18 24H30" />,
  kite: <path d="M29 3L43 18L24 33L12 14ZM29 3L24 33M12 14L43 18M24 33C18 36 27 39 21 45M18.5 37L25 35.5M20 42.5L27 41" />,
  umbrella: <path d="M4 25C7 10 41 10 44 25ZM14 25C15 17 20 13.6 24 13.6C28 13.6 33 17 34 25M24 8V39C24 45 16 45 16 39" />,
  chime: <path d="M24 2V8M11 24C11 3 37 3 37 24ZM24 24V31M19 31H29V46H19ZM16 18C20 21 28 21 32 18" />,
  torii: <path d="M4 8C15 12 33 12 44 8M7 13H41M9 21H39M14 13L12 44M34 13L36 44M24 13V21" />,
  kettle: <path d="M11 24C11 16 33 16 33 24C40 36 34 41 22 41C10 41 4 36 11 24ZM12 21C10 2 34 2 32 21M35 28L44 20M18 17.6H26M9 30H35" />,
  daruma: (
    <>
      <path d="M24 4C38 4 43 17 42 28C41 39 34 44 24 44C14 44 7 39 6 28C5 17 10 4 24 4ZM24 14C34 9 38 17 35 25C33 31 15 31 13 25C10 17 14 9 24 14ZM21 26H27M17 36C21 39 27 39 31 36" />
      <circle cx="18.6" cy="20" r="2" fill="currentColor" />
      <circle cx="29.4" cy="20" r="2" fill="currentColor" />
    </>
  ),
};

/** A card back: pattern, medallion, and the card's identity glyph (or 花 when it has none). */
export function CardBackArt({ glyph, suit }: { glyph?: Glyph; suit?: Color }) {
  const seigaiha = glyph && ['fan', 'crane', 'umbrella', 'torii', 'daruma'].includes(glyph);
  return (
    <svg className={`card-art ${suit ? `suit-${suit}` : ''}`} viewBox="0 0 100 142" aria-hidden="true">
      <rect x="8" y="8" width="84" height="126" rx="5" fill={`url(#${seigaiha ? 'ink-seigaiha' : 'ink-asanoha'})`} />
      <rect className={`back-frame ${suit ? 'clued' : ''}`} x="6" y="6" width="88" height="130" rx="7" />
      <circle className="back-medallion" cx="50" cy="66" r="26" />
      <circle className="back-medallion-line" cx="50" cy="66" r="22.8" />
      {glyph ? (
        <svg className="back-glyph" x="33" y="49" width="34" height="34" viewBox="0 0 48 48">
          {GLYPH_ART[glyph]}
        </svg>
      ) : (
        <text className="back-kanji" x="50" y="77" lang="ja">
          花
        </text>
      )}
      {suit && (
        <>
          <rect className="back-tag" x="13" y="106" width="74" height="21" rx="2" />
          <text className="card-label" x="50" y="121.5">
            {SUIT[suit].label.toUpperCase()}
            <tspan dx="4" className="kanji">{SUIT[suit].kanji}</tspan>
          </text>
        </>
      )}
    </svg>
  );
}

/** The red seal beside the wordmark. */
export function Seal() {
  return (
    <span className="seal" lang="ja" aria-hidden="true">
      <span>花</span>
      <span>火</span>
    </span>
  );
}

export function Wordmark({ as: Tag = 'h1' }: { as?: 'h1' | 'p' }) {
  return (
    <Tag className="wordmark">
      <span className="wordmark-latin">Hanabi</span>
      <span className="wordmark-dot" aria-hidden="true">
        ·
      </span>
      <span className="kanji" lang="ja">
        花火
      </span>
      <Seal />
    </Tag>
  );
}

/** A section heading held in small brackets. */
export function Bracket({ children, active }: { children: ReactNode; active?: boolean }) {
  return (
    <h2 className={`bracket ${active ? 'active' : ''}`}>
      <span>{children}</span>
    </h2>
  );
}
