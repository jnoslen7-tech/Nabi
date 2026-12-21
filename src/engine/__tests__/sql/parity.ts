import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { makeRng } from '../../deck';
import { applyAction, createGame, deadStacks, getScore, reorderHand } from '../../game';
import type { GameAction, GameSettings, GameState, PlayerView } from '../../types';
import { getPlayerView } from '../../view';
import { Bot, type Step } from './bot';
import { normalize, pgMessage } from './db';

interface SqlStep {
  s: GameState;
  score: number;
  dead: string[];
  views: PlayerView[];
}

/** Apply one action (or reorder) in SQL and fetch everything we compare, in one round trip. */
const ACTION_SQL = `
  with r as (select public.hanabi_apply_action($1::jsonb, $2::int, $3::jsonb) as s)
  select s, public.hanabi_score(s) as score, public.hanabi_dead_stacks(s) as dead,
    (select jsonb_agg(public.hanabi_view(s, i) order by i) from generate_series(0, $4::int - 1) i) as views
  from r`;
const REORDER_SQL = ACTION_SQL.replace('hanabi_apply_action', 'hanabi_reorder');
const SNAPSHOT_SQL = `
  with r as (select $1::jsonb as s)
  select s, public.hanabi_score(s) as score, public.hanabi_dead_stacks(s) as dead,
    (select jsonb_agg(public.hanabi_view(s, i) order by i) from generate_series(0, $2::int - 1) i) as views
  from r`;

const json = <T>(v: T): T => JSON.parse(JSON.stringify(v));

export interface GameStats {
  outcome: string;
  steps: number;
  rejected: Map<string, number>;
  accepted: Map<string, number>;
}

function bump(m: Map<string, number>, k: string): void {
  m.set(k, (m.get(k) ?? 0) + 1);
}

/**
 * Deep equality after key-order normalization. Compares canonical JSON strings
 * first (fast), and only on a mismatch runs toEqual for a readable diff.
 */
function expectSame(actual: unknown, expected: unknown, message: string): void {
  const a = normalize(actual);
  const b = normalize(json(expected));
  if (JSON.stringify(a) !== JSON.stringify(b)) expect(a, message).toEqual(b);
}

/** Assert that the TS state and the SQL state (plus every seat's view, score, dead stacks) agree. */
function assertSame(ts: GameState, sql: SqlStep, where: string): void {
  expectSame(sql.s, ts, `${where}: state`);
  expect(sql.score, `${where}: score`).toBe(getScore(ts));
  expect(sql.dead, `${where}: dead stacks`).toEqual(deadStacks(ts));
  for (let seat = 0; seat < ts.settings.playerCount; seat++) {
    expectSame(sql.views[seat], getPlayerView(ts, seat), `${where}: view for seat ${seat}`);
  }
}

async function sqlApply(db: PGlite, state: GameState, step: Step): Promise<SqlStep> {
  const n = state.settings.playerCount;
  const payload = step.kind === 'action' ? step.action : step.order;
  const res = await db.query<SqlStep>(step.kind === 'action' ? ACTION_SQL : REORDER_SQL, [
    JSON.stringify(state),
    step.player,
    JSON.stringify(payload),
    n,
  ]);
  return res.rows[0];
}

function tsApply(state: GameState, step: Step): GameState {
  return step.kind === 'action'
    ? applyAction(state, step.player, step.action as GameAction)
    : reorderHand(state, step.player, step.order as number[]);
}

/**
 * Play one full game through both engines in lockstep. The initial state is
 * dealt by the TypeScript engine and handed to SQL verbatim, so both engines
 * start from the identical deck; after that each engine only ever sees its
 * own output.
 */
export async function runParityGame(db: PGlite, settings: GameSettings, seed: number, rotation = seed): Promise<GameStats> {
  const rng = makeRng(seed * 7919 + 17);
  const skill = [0.35, 0.8, 1][seed % 3];
  const bot = new Bot(rng, skill, rotation);
  const tag = `seed ${seed} ${JSON.stringify(settings)}`;
  const stats: GameStats = { outcome: '', steps: 0, rejected: new Map(), accepted: new Map() };

  let ts = createGame(settings, seed);
  const init = await db.query<SqlStep>(SNAPSHOT_SQL, [JSON.stringify(ts), settings.playerCount]);
  assertSame(ts, init.rows[0], `${tag} initial`);
  let sql: GameState = init.rows[0].s;

  const tryStep = async (step: Step): Promise<void> => {
    const where = `${tag} step ${stats.steps} (${step.label}, player ${step.player}, ${JSON.stringify(step.kind === 'action' ? step.action : step.order)})`;
    stats.steps++;
    let tsNext: GameState | null = null;
    let tsError: string | null = null;
    try {
      tsNext = tsApply(ts, step);
    } catch (e) {
      tsError = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    }
    let sqlNext: SqlStep | null = null;
    let sqlError: string | null = null;
    try {
      sqlNext = await sqlApply(db, sql, step);
    } catch (e) {
      sqlError = pgMessage(e);
    }

    expect({ ts: tsError !== null, sql: sqlError !== null }, `${where}: accept/reject mismatch (ts: ${tsError}, sql: ${sqlError})`).toEqual({
      ts: sqlError !== null,
      sql: tsError !== null,
    });
    if (step.illegal) {
      expect(tsError, `${where}: illegal move was accepted`).not.toBeNull();
    }
    if (tsError !== null) {
      expect(tsError, `${where}: TS threw a non-GameError`).toMatch(/^GameError: /);
      expect(sqlError, `${where}: error messages differ`).toBe(tsError.replace(/^GameError: /, ''));
      bump(stats.rejected, step.label);
      return;
    }
    assertSame(tsNext!, sqlNext!, where);
    bump(stats.accepted, step.label);
    ts = tsNext!;
    sql = sqlNext!.s;
  };

  while (ts.status === 'playing') {
    if (stats.steps > 2000) throw new Error(`${tag}: game did not terminate`);
    for (const step of bot.nextSteps(ts)) {
      await tryStep(step);
      if (ts.status !== 'playing') break;
    }
  }

  // Once the game is over, both engines must refuse everything.
  await tryStep({ kind: 'action', player: ts.currentPlayer, label: 'action after game over', illegal: true, action: { type: 'play', cardId: ts.hands[ts.currentPlayer][0]?.id ?? 0 } });
  await tryStep({ kind: 'reorder', player: 0, label: 'reorder after game over', illegal: true, order: ts.hands[0].map((c) => c.id) });

  stats.outcome = ts.status;
  return stats;
}

/**
 * Every settings combination the parity suite covers for one suit count. Without
 * `replenishClues` the setting is absent, as in rooms made before the rule existed.
 */
export function settingsMatrix(suits: 4 | 5 | 6, replenishClues?: boolean): GameSettings[] {
  const out: GameSettings[] = [];
  for (const playerCount of [2, 3] as const)
    for (const maxClues of [2, 8, 10])
      for (const errorsAllowed of [0, 3])
        for (const allowDiscardAtMaxClues of [false, true])
          out.push({ playerCount, maxClues, errorsAllowed, suits, allowDiscardAtMaxClues, ...(replenishClues === undefined ? {} : { replenishClues }) });
  return out;
}

/**
 * Register the parity suite for one suit count. Split per suit count so vitest
 * runs the three files (each with its own PGlite instance) in parallel.
 */
export function defineParitySuite(
  suits: 4 | 5 | 6,
  seedsPerCombo: number,
  createDb: () => Promise<PGlite>,
  replenishClues?: boolean,
): void {
  const matrix = settingsMatrix(suits, replenishClues);
  let db: PGlite;
  const outcomes = new Map<string, number>();
  const rejected = new Map<string, number>();
  let games = 0;

  beforeAll(async () => {
    db = await createDb();
  }, 30_000);
  afterAll(async () => {
    await db?.close();
  });

  matrix.forEach((settings, comboIndex) => {
    const name = `${settings.playerCount}p clues=${settings.maxClues} errors=${settings.errorsAllowed} discardAtMax=${settings.allowDiscardAtMaxClues}`;
    it(name, async () => {
      for (let i = 0; i < seedsPerCombo; i++) {
        const gameIndex = comboIndex * seedsPerCombo + i;
        const stats = await runParityGame(db, settings, suits * 100_000 + gameIndex + 1, gameIndex);
        games++;
        bump(outcomes, stats.outcome);
        for (const [k, v] of stats.rejected) rejected.set(k, (rejected.get(k) ?? 0) + v);
      }
    }, 60_000);
  });

  it('exercised every ending and every kind of illegal move', () => {
    expect(games).toBe(matrix.length * seedsPerCombo);
    for (const outcome of ['won', 'lost', 'finished']) {
      expect(outcomes.get(outcome) ?? 0, `games ending ${outcome}`).toBeGreaterThan(0);
    }
    const labels = [
      'wrong turn', 'self clue', 'empty clue', 'clue at 0 tokens', 'discard at max clues',
      'play card not in hand', 'discard card not in hand', 'clue negative target',
      'clue out-of-range target', 'clue fractional target', 'clue string target', 'clue color rainbow', 'clue unknown color',
      'clue number 0', 'clue bad kind', 'play string card id', 'unknown action', 'action not an object',
      'reorder: too short', 'reorder: duplicate id', 'reorder: foreign card', 'reorder: string id',
      'reorder: string id aliasing a numeric id', 'reorder: not an array',
      'action after game over', 'reorder after game over',
    ];
    for (const label of labels) {
      expect(rejected.get(label) ?? 0, `rejections of "${label}"`).toBeGreaterThan(0);
    }
  });
}
