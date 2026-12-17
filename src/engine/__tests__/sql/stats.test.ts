import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { GroupStats } from '../../../backend/types';
import { createDb, pgMessage, runMigration } from './db';

/**
 * Migration 004 (group stats) on PGlite: the group key, the backfill, get_stats
 * figures and the match_results lockdown.
 *
 * Most tests insert match_results rows directly (as the superuser, like the
 * SECURITY DEFINER submit_action does) so scores and outcomes can be chosen;
 * one test finishes a real game through the RPCs end to end.
 */

let db: PGlite;
beforeAll(async () => {
  db = await createDb();
}, 30_000);
afterAll(async () => {
  await db?.close();
});

interface Seat {
  roomCode: string;
  playerId: string;
  token: string;
}

interface Settings {
  playerCount: number;
  maxClues: number;
  errorsAllowed: number;
  suits: number;
  allowDiscardAtMaxClues: boolean;
}

const STANDARD: Settings = { playerCount: 2, maxClues: 8, errorsAllowed: 3, suits: 5, allowDiscardAtMaxClues: false };
const EASY: Settings = { playerCount: 2, maxClues: 10, errorsAllowed: 4, suits: 4, allowDiscardAtMaxClues: false };

async function one<T>(sql: string, params: unknown[] = []): Promise<T> {
  const res = await db.query<{ r: T }>(sql, params);
  return res.rows[0]?.r as T;
}

/** Seat the names in order: the first creates the room, the rest join. */
async function room(names: string[], settings: Settings = STANDARD): Promise<Seat[]> {
  const host = await one<Seat>('select public.create_room($1, $2::jsonb) as r', [names[0], JSON.stringify(settings)]);
  const seats = [host];
  for (const name of names.slice(1)) {
    seats.push(await one<Seat>('select public.join_room($1, $2) as r', [host.roomCode, name]));
  }
  return seats;
}

let clock = 0;
/** Record a finished game; each call is one minute after the previous one. */
async function result(
  names: string[],
  score: number,
  outcome: 'won' | 'lost' | 'finished',
  settings: Settings = STANDARD,
): Promise<void> {
  clock += 1;
  await db.query(
    `insert into public.match_results (room_code, player_names, settings, score, max_score, outcome, finished_at)
     values ('TST-000', $1::text[], $2::jsonb, $3, $4, $5, now() + make_interval(mins => $6))`,
    [names, JSON.stringify(settings), score, settings.suits * 5, outcome, clock],
  );
}

const stats = (s: Seat) =>
  one<GroupStats>('select public.get_stats($1, $2::uuid, $3) as r', [s.roomCode, s.playerId, s.token]);

describe('hanabi_group_key', () => {
  it('ignores seat order, capitalization and surrounding spaces', async () => {
    const a = await one<string>(`select public.hanabi_group_key(array['Maria', '  ken ']) as r`);
    const b = await one<string>(`select public.hanabi_group_key(array['KEN', 'maria']) as r`);
    expect(a).toBe(b);
    expect(JSON.parse(a)).toEqual(['ken', 'maria']);
  });

  it('keeps different player sets apart, including subsets and near-misses', async () => {
    const keys = await db.query<{ k: string }>(
      `select public.hanabi_group_key(n) as k from (values
         (array['maria', 'ken']), (array['maria', 'ken', 'jo']), (array['maria']),
         (array['maria', 'kenny']), (array['maria ken']), (array['maria', 'ken', 'ken'])) v(n)`,
    );
    expect(new Set(keys.rows.map((r) => r.k)).size).toBe(6);
  });
});

describe('get_stats grouping', () => {
  it('pools games across rooms, seat orders and capitalization', async () => {
    await result(['Ada', 'Bo'], 20, 'finished');
    await result(['bo', 'ADA '], 24, 'finished');
    await result([' ada', 'BO'], 10, 'lost');

    // A fresh room with Bo hosting and different capitalization still sees all three.
    const [bo, ada] = await room(['BO', 'ada']);
    for (const seat of [bo, ada]) {
      const s = await stats(seat);
      expect(s.overall.gamesPlayed).toBe(3);
      expect(s.overall.bestScore).toBe(24);
    }
    expect((await stats(bo)).players).toEqual(['BO', 'ada']);
  });

  it('never mixes different player sets', async () => {
    await result(['Cy', 'Di'], 15, 'finished');
    await result(['Cy', 'Di', 'Eve'], 22, 'finished');
    await result(['Cy', 'Di', 'Eve'], 23, 'finished');
    await result(['Cy', 'Dina'], 25, 'won');
    await result(['Cy'], 5, 'lost');

    const [pair] = await room(['Cy', 'Di']);
    const pairStats = await stats(pair);
    expect(pairStats.overall.gamesPlayed).toBe(1);
    expect(pairStats.overall.bestScore).toBe(15);
    expect(pairStats.overall.bombOuts).toBe(0);

    const [trio] = await room(['Eve', 'cy', 'DI']);
    const trioStats = await stats(trio);
    expect(trioStats.overall.gamesPlayed).toBe(2);
    expect(trioStats.overall.recentScores.map((g) => g.score)).toEqual([23, 22]);
  });

  it('follows the room as it fills: the group is whoever is seated now', async () => {
    await result(['Fay', 'Gus'], 12, 'finished');
    await result(['Fay', 'Gus', 'Hal'], 19, 'finished');
    const [fay] = await room(['Fay', 'Gus']);
    expect((await stats(fay)).overall.gamesPlayed).toBe(1);
    await db.query('select public.join_room($1, $2)', [fay.roomCode, 'Hal']);
    const now = await stats(fay);
    expect(now.overall.gamesPlayed).toBe(1);
    expect(now.overall.bestScore).toBe(19);
  });
});

describe('get_stats figures', () => {
  it('computes average, best, perfect games, bomb-outs and the current streak', async () => {
    const names = ['Ivy', 'Jon'];
    await result(names, 20, 'finished');
    await result(names, 25, 'won');
    await result(names, 10, 'lost');
    await result(names, 18, 'finished');
    await result(names, 25, 'won');
    await result(names, 22, 'finished');

    const [ivy] = await room(names);
    const { overall } = await stats(ivy);
    expect(overall).toMatchObject({
      gamesPlayed: 6,
      averageScore: 20,
      bestScore: 25,
      perfectGames: 2,
      bombOuts: 1,
      currentStreak: 3,
    });
    expect(overall.recentScores.map((g) => g.score)).toEqual([22, 25, 18, 10, 25, 20]);
    expect(overall.recentScores[0]).toMatchObject({ maxScore: 25, outcome: 'finished' });
  });

  it('rounds the average to two places', async () => {
    const names = ['Kai', 'Lu'];
    await result(names, 20, 'finished');
    await result(names, 21, 'finished');
    await result(names, 21, 'finished');
    const [kai] = await room(names);
    expect((await stats(kai)).overall.averageScore).toBeCloseTo(20.67, 2);
  });

  it('streak is 0 right after a bomb-out and counts every game with no bomb-out at all', async () => {
    await result(['Mo', 'Ned'], 20, 'finished');
    await result(['Mo', 'Ned'], 7, 'lost');
    const [mo] = await room(['Mo', 'Ned']);
    expect((await stats(mo)).overall.currentStreak).toBe(0);

    await result(['Oz', 'Pia'], 20, 'finished');
    await result(['Oz', 'Pia'], 25, 'won');
    await result(['Oz', 'Pia'], 21, 'finished');
    const [oz] = await room(['Oz', 'Pia']);
    expect((await stats(oz)).overall.currentStreak).toBe(3);
  });

  it('keeps only the last 10 scores, newest first', async () => {
    const names = ['Quin', 'Rae'];
    for (let score = 1; score <= 12; score++) await result(names, score, 'finished');
    const [quin] = await room(names);
    const s = await stats(quin);
    expect(s.overall.gamesPlayed).toBe(12);
    expect(s.overall.recentScores.map((g) => g.score)).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3]);
  });

  it('breaks the same figures down by clue tokens, errors allowed and suits', async () => {
    const names = ['Sol', 'Tam'];
    await result(names, 20, 'won', EASY);
    await result(names, 21, 'finished');
    await result(names, 9, 'lost');
    await result(names, 17, 'finished', EASY);
    await result(names, 24, 'finished');
    await result(names, 23, 'finished', { ...STANDARD, errorsAllowed: 2 });

    const [sol] = await room(names);
    const s = await stats(sol);
    expect(s.overall.gamesPlayed).toBe(6);
    expect(s.overall.currentStreak).toBe(3);

    // Most-played combination first.
    expect(s.bySettings.map((b) => [b.maxClues, b.errorsAllowed, b.suits, b.gamesPlayed])).toEqual([
      [8, 3, 5, 3],
      [10, 4, 4, 2],
      [8, 2, 5, 1],
    ]);
    const [standard, easy] = s.bySettings;
    expect(standard).toMatchObject({ maxScore: 25, averageScore: 18, bestScore: 24, bombOuts: 1, currentStreak: 1, perfectGames: 0 });
    expect(standard.recentScores.map((g) => g.score)).toEqual([24, 9, 21]);
    expect(easy).toMatchObject({ maxScore: 20, averageScore: 18.5, bestScore: 20, perfectGames: 1, bombOuts: 0, currentStreak: 2 });
  });

  it('returns empty figures for a group with no games', async () => {
    const [uma] = await room(['Uma', 'Vic']);
    const s = await stats(uma);
    expect(s.overall).toMatchObject({
      gamesPlayed: 0,
      averageScore: null,
      bestScore: null,
      perfectGames: 0,
      bombOuts: 0,
      currentStreak: 0,
      recentScores: [],
    });
    expect(s.bySettings).toEqual([]);
  });
});

describe('end to end', () => {
  it('a game finished through submit_action is recorded under the group key and counted', async () => {
    const seats = await room(['Wren', 'Xan'], { ...STANDARD, errorsAllowed: 0 });
    const [host] = seats;
    await db.query('select public.start_game($1, $2::uuid, $3)', [host.roomCode, host.playerId, host.token]);
    const roomId = await one<string>('select id as r from public.rooms where code = $1', [host.roomCode]);

    // Sudden death: misplay any card above 1 (giving clues until someone holds one).
    for (let i = 0; i < 20; i++) {
      const state = await one<{ hands: { id: number; number: number; color: string }[][]; currentPlayer: number; status: string }>(
        'select state as r from public.games where room_id = $1',
        [roomId],
      );
      if (state.status !== 'playing') break;
      const cp = state.currentPlayer;
      const seat = seats[cp];
      const bad = state.hands[cp].find((c) => c.number > 1);
      const target = (cp + 1) % 2;
      const first = state.hands[target][0];
      const action = bad
        ? { type: 'play', cardId: bad.id }
        : { type: 'clue', targetPlayer: target, clue: { kind: 'number', number: first.number } };
      await db.query('select public.submit_action($1, $2::uuid, $3, $4::jsonb)', [
        seat.roomCode,
        seat.playerId,
        seat.token,
        JSON.stringify(action),
      ]);
    }

    const row = await db.query<{ group_key: string; outcome: string }>(
      'select group_key, outcome from public.match_results where room_code = $1',
      [host.roomCode],
    );
    expect(row.rows).toEqual([{ group_key: '["wren", "xan"]', outcome: 'lost' }]);

    const s = await stats(seats[1]);
    expect(s.overall).toMatchObject({ gamesPlayed: 1, bombOuts: 1, currentStreak: 0 });
    expect(s.bySettings[0]).toMatchObject({ errorsAllowed: 0, maxClues: 8, suits: 5 });
  });
});

describe('access', () => {
  it('rejects a bad token', async () => {
    const [yu] = await room(['Yu', 'Zed']);
    await expect(
      db.query('select public.get_stats($1, $2::uuid, $3)', [yu.roomCode, yu.playerId, 'nope']),
    ).rejects.toSatisfy((e: unknown) => /Not authorized/.test(pgMessage(e)));
  });

  it('clients cannot read match_results directly, only through get_stats', async () => {
    const [yu] = await room(['Yu', 'Zed']);
    try {
      await db.exec('set role anon');
      await expect(db.query('select * from public.match_results')).rejects.toSatisfy((e: unknown) =>
        /permission denied/.test(pgMessage(e)),
      );
      await expect(db.query(`select public.hanabi_group_key(array['a'])`)).rejects.toSatisfy((e: unknown) =>
        /permission denied/.test(pgMessage(e)),
      );
      const s = await stats(yu);
      expect(s.overall.gamesPlayed).toBe(0);
    } finally {
      await db.exec('reset role');
    }
    const policies = await one<number>(
      `select count(*)::int as r from pg_policies where tablename = 'match_results'`,
    );
    expect(policies).toBe(0);
  });
});

describe('backfill', () => {
  it('fills group_key for rows recorded before 004, and 004 re-runs cleanly', async () => {
    const old = await createDb({ upTo: '003_push_turn_alerts.sql' });
    try {
      await old.query(
        `insert into public.match_results (room_code, player_names, settings, score, max_score, outcome)
         values ('OLD-001', array['Maria', 'Ken'], $1::jsonb, 18, 25, 'finished'),
                ('OLD-002', array['ken ', 'MARIA'], $1::jsonb, 25, 25, 'won')`,
        [JSON.stringify(STANDARD)],
      );
      await runMigration(old, '004_stats.sql');
      await runMigration(old, '004_stats.sql');
      const keys = await old.query<{ group_key: string }>('select group_key from public.match_results');
      expect(keys.rows.map((r) => r.group_key)).toEqual(['["ken", "maria"]', '["ken", "maria"]']);
      const idx = await old.query(`select 1 from pg_indexes where indexname = 'match_results_group_key_idx'`);
      expect(idx.rows).toHaveLength(1);
    } finally {
      await old.close();
    }
  }, 30_000);
});
