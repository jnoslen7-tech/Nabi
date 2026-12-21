import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { applyAction, createGame } from '../../game';
import { DEFAULT_SETTINGS, type GameState } from '../../types';
import { createDb, runMigration } from './db';
import { defineParitySuite } from './parity';

describe('TS/SQL engine parity, Replenishing Clues', () => {
  defineParitySuite(5, 3, () => createDb(), true);
});

describe('migration 005 on a database that is already in use', () => {
  let db: PGlite;
  beforeAll(async () => {
    db = await createDb({ upTo: '004_stats.sql' });
  }, 30_000);
  afterAll(() => db.close());

  /** Clue tokens after the player to move plays a playable 1, according to SQL. */
  const cluesAfterPlay = async (g: GameState) => {
    const one = g.hands[0].find((c) => c.number === 1)!;
    const res = await db.query<{ clues: number }>(
      `select (public.hanabi_apply_action($1::jsonb, 0, $2::jsonb)->>'clues')::int as clues`,
      [JSON.stringify(g), JSON.stringify({ type: 'play', cardId: one.id })],
    );
    return res.rows[0].clues;
  };
  const midGame = (replenishClues?: boolean): GameState => {
    const { replenishClues: _, ...before } = DEFAULT_SETTINGS;
    const g = createGame(replenishClues === undefined ? before : { ...before, replenishClues }, 1);
    g.hands[0][0] = { ...g.hands[0][0], color: 'red', number: 1 };
    return applyAction(applyAction(g, 0, { type: 'clue', targetPlayer: 1, clue: { kind: 'number', number: g.hands[1][0].number } }), 1, {
      type: 'clue',
      targetPlayer: 0,
      clue: { kind: 'number', number: 1 },
    });
  };

  it('leaves a game in progress on the usual rules, re-runs cleanly, and keeps clients out', async () => {
    expect(await cluesAfterPlay(midGame())).toBe(6);
    expect(await cluesAfterPlay(midGame(true))).toBe(6); // the old function ignores the setting
    await runMigration(db, '005_replenishing_clues.sql');
    await runMigration(db, '005_replenishing_clues.sql');
    expect(await cluesAfterPlay(midGame())).toBe(6);
    expect(await cluesAfterPlay(midGame(false))).toBe(6);
    expect(await cluesAfterPlay(midGame(true))).toBe(7);
    const res = await db.query<{ ok: boolean }>(
      `select has_function_privilege('anon', 'public.hanabi_apply_action(jsonb, int, jsonb)', 'execute') as ok`,
    );
    expect(res.rows[0].ok).toBe(false);
  });
});
