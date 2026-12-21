import { describe, expect, it } from 'vitest';
import { applyAction, createGame, DEFAULT_SETTINGS, getPlayerView, reorderHand } from '../../engine';
import { assignGlyphs } from '../glyphs';

describe('card back glyphs', () => {
  it('stay with a card for as long as it is held, and never repeat within a hand', () => {
    let g = createGame({ ...DEFAULT_SETTINGS, errorsAllowed: 4, allowDiscardAtMaxClues: true }, 11);
    let before = assignGlyphs(getPlayerView(g, 0));
    while (g.status === 'playing') {
      const seat = g.currentPlayer;
      g = applyAction(g, seat, { type: 'discard', cardId: g.hands[seat][g.turn % g.hands[seat].length].id });
      const view = getPlayerView(g, 0);
      const now = assignGlyphs(view);
      expect([...now.keys()].sort()).toEqual(view.ownHand.map((c) => c.id).sort());
      expect(new Set(now.values()).size).toBe(now.size);
      for (const [id, glyph] of now) if (before.has(id)) expect(glyph).toBe(before.get(id));
      before = now;
    }
  });

  it('do not change when the hand is reordered', () => {
    const g = createGame(DEFAULT_SETTINGS, 3);
    const flipped = reorderHand(g, 0, g.hands[0].map((c) => c.id).reverse());
    const a = assignGlyphs(getPlayerView(g, 0));
    const b = assignGlyphs(getPlayerView(flipped, 0));
    for (const [id, glyph] of a) expect(b.get(id)).toBe(glyph);
  });
});
