import { describe, expect, it } from 'vitest';
import { createGame } from '../game';
import { DEFAULT_SETTINGS, type Card, type GameState } from '../types';

/** Every card in a game, wherever it currently sits. */
function allCards(state: GameState): Card[] {
  return [...state.deck, ...state.hands.flat(), ...state.discard];
}

/**
 * A card id must carry no information about its color or number (see SPEC.md,
 * hidden information). If ids were assigned in deck-construction order, id 0
 * would always be a red 1, so a player could decode their own face-down cards
 * from the ids the server sends them.
 */
describe('card ids carry no identity information', () => {
  for (const suits of [4, 5, 6] as const) {
    it(`${suits} suits: across 250 seeded games every id maps to more than one card`, () => {
      const seen = new Map<number, Set<string>>();
      for (let seed = 1; seed <= 250; seed++) {
        const g = createGame({ ...DEFAULT_SETTINGS, suits }, seed);
        for (const c of allCards(g)) {
          if (!seen.has(c.id)) seen.set(c.id, new Set());
          seen.get(c.id)!.add(`${c.color}-${c.number}`);
        }
      }
      expect(seen.size).toBe(suits * 10);
      const decodable = [...seen].filter(([, pairs]) => pairs.size < 2).map(([id]) => id);
      expect(decodable).toEqual([]);
    });
  }

  it('ids are unique and every card has a knowledge entry', () => {
    for (const suits of [4, 5, 6] as const) {
      for (const playerCount of [2, 3] as const) {
        const g = createGame({ ...DEFAULT_SETTINGS, suits, playerCount }, 7);
        const ids = allCards(g).map((c) => c.id);
        expect(new Set(ids).size).toBe(ids.length);
        expect(ids.length).toBe(suits * 10);
        expect(Object.keys(g.knowledge).map(Number).sort((a, b) => a - b)).toEqual(
          [...ids].sort((a, b) => a - b),
        );
      }
    }
  });
});
