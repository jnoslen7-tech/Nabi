import type { PlayerView } from '../engine';

/**
 * Identity glyphs on your own card backs, so you can follow a card while
 * reordering. Assigned by the order cards entered your hand, which says nothing
 * about their color or number. Never reuse a suit symbol here.
 */
export const GLYPHS = [
  'lantern',
  'fan',
  'koi',
  'crane',
  'kite',
  'umbrella',
  'chime',
  'torii',
  'kettle',
  'daruma',
] as const;
export type Glyph = (typeof GLYPHS)[number];

/**
 * Glyph per card id for the viewer's hand. Replayed from the log rather than
 * stored, so a refresh or another device shows the same glyphs, and no two
 * cards held at once ever share one.
 */
export function assignGlyphs(view: Pick<PlayerView, 'ownHand' | 'log' | 'playerIndex'>): Map<number, Glyph> {
  const drawn = new Set<number>();
  const everHeld = new Set(view.ownHand.map((c) => c.id));
  for (const e of view.log) {
    if (!('actor' in e) || e.actor !== view.playerIndex) continue;
    if (e.type === 'draw') drawn.add(e.cardId);
    if (e.type === 'play' || e.type === 'discard') everHeld.add(e.card.id);
  }

  const held = new Map<number, Glyph>();
  let next = 0;
  const give = (id: number) => {
    const inUse = new Set(held.values());
    while (inUse.has(GLYPHS[next % GLYPHS.length])) next++;
    held.set(id, GLYPHS[next++ % GLYPHS.length]);
  };

  // The opening hand in dealt order (cards are dealt from the end of the deck).
  [...everHeld].filter((id) => !drawn.has(id)).sort((a, b) => b - a).forEach(give);
  for (const e of view.log) {
    if (!('actor' in e) || e.actor !== view.playerIndex) continue;
    if (e.type === 'play' || e.type === 'discard') held.delete(e.card.id);
    if (e.type === 'draw') give(e.cardId);
  }
  return held;
}
