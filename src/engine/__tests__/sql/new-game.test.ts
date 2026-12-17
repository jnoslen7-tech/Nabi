import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GameError, createGame, validateSettings } from '../../game';
import { COPIES, suitsFor, type Card, type GameSettings, type GameState } from '../../types';
import { createDb, normalize, pgMessage } from './db';
import { settingsMatrix } from './parity';

let db: PGlite;
beforeAll(async () => {
  db = await createDb();
}, 30_000);
afterAll(async () => {
  await db?.close();
});

async function newGames(settings: GameSettings, count: number): Promise<GameState[]> {
  const res = await db.query<{ g: GameState }>(
    'select public.hanabi_new_game($1::jsonb) as g from generate_series(1, $2::int)',
    [JSON.stringify(settings), count],
  );
  return res.rows.map((r) => r.g);
}

const cardsOf = (g: GameState): Card[] => [...g.deck, ...g.hands.flat()];

describe('hanabi_new_game (SQL deal)', () => {
  for (const suits of [4, 5, 6] as const) {
    it(`${suits} suits: deck composition, unique ids, knowledge for every card, id invariant (200 deals)`, async () => {
      const settings: GameSettings = { playerCount: 3, maxClues: 8, errorsAllowed: 3, suits, allowDiscardAtMaxClues: false };
      const games = await newGames(settings, 200);
      const idToCards = new Map<number, Set<string>>();

      for (const g of games) {
        const cards = cardsOf(g);
        expect(cards).toHaveLength(suits * 10);
        expect(g.hands).toHaveLength(3);
        for (const hand of g.hands) expect(hand).toHaveLength(5);
        expect(g.deck).toHaveLength(suits * 10 - 15);

        for (const color of suitsFor(suits)) {
          for (const number of [1, 2, 3, 4, 5] as const) {
            expect(cards.filter((c) => c.color === color && c.number === number)).toHaveLength(COPIES[number]);
          }
        }

        const ids = cards.map((c) => c.id).sort((a, b) => a - b);
        expect(ids).toEqual([...Array(suits * 10).keys()]);
        expect(Object.keys(g.knowledge).map(Number).sort((a, b) => a - b)).toEqual(ids);
        for (const id of ids) {
          expect(g.knowledge[id]).toEqual({ cluedColors: [], cluedNumber: null, notColors: [], notNumbers: [] });
        }

        for (const c of cards) {
          if (!idToCards.has(c.id)) idToCards.set(c.id, new Set());
          idToCards.get(c.id)!.add(`${c.color}-${c.number}`);
        }
      }

      // A card id must carry no information about its color or number.
      const decodable = [...idToCards].filter(([, pairs]) => pairs.size < 2).map(([id]) => id);
      expect(decodable).toEqual([]);
      // And the deal is actually shuffled.
      expect(new Set(games.map((g) => JSON.stringify(g.deck))).size).toBe(200);
    });
  }

  it('matches createGame for every settings combination, apart from the shuffle itself', async () => {
    for (const suits of [4, 5, 6] as const) {
      for (const settings of settingsMatrix(suits)) {
        const [sql] = await newGames(settings, 1);
        const ts = createGame(settings, 1);
        const shape = (g: GameState) =>
          normalize({ ...JSON.parse(JSON.stringify(g)), deck: g.deck.length, hands: g.hands.map((h) => h.length) });
        expect(shape(sql)).toEqual(shape(ts));
      }
    }
  });

  it('rejects the same invalid settings as validateSettings, with the same messages', async () => {
    const base: GameSettings = { playerCount: 2, maxClues: 8, errorsAllowed: 3, suits: 5, allowDiscardAtMaxClues: false };
    const bad: Array<Partial<Record<keyof GameSettings, number>>> = [
      { playerCount: 1 }, { playerCount: 4 }, { maxClues: 1 }, { maxClues: 11 },
      { errorsAllowed: -1 }, { errorsAllowed: 5 }, { suits: 3 }, { suits: 7 },
    ];
    for (const patch of bad) {
      const settings = { ...base, ...patch } as GameSettings;
      let tsError = '';
      try {
        validateSettings(settings);
      } catch (e) {
        expect(e).toBeInstanceOf(GameError);
        tsError = (e as Error).message;
      }
      expect(tsError, JSON.stringify(patch)).not.toBe('');
      const sqlError = await newGames(settings, 1).then(
        () => '',
        (e) => pgMessage(e),
      );
      expect(sqlError, JSON.stringify(patch)).toBe(tsError);
    }
  });
});
