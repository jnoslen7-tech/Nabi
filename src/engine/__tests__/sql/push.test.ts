import type { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, pgMessage } from './db';

/**
 * Migration 003 (turn alerts) on PGlite. PGlite has neither pg_net nor Vault,
 * so 003 must load cleanly without them (the trigger then does nothing). The
 * trigger tests below install tiny stand-ins for `vault.decrypted_secrets` and
 * `net.http_post` to observe what would be sent, and to prove a failing push
 * call never blocks a move.
 */

let db: PGlite;
beforeAll(async () => {
  db = await createDb();
}, 30_000);
afterAll(async () => {
  await db?.close();
});

const ENDPOINT = 'https://web.push.apple.com/QGx0ZXN0LWVuZHBvaW50';
const P256DH = 'B' + 'A'.repeat(86); // 87 base64url chars, like a real 65-byte key
const AUTH = 'a'.repeat(22);
const SETTINGS = { playerCount: 2, maxClues: 8, errorsAllowed: 3, suits: 5, allowDiscardAtMaxClues: false };

interface Seat {
  roomCode: string;
  playerId: string;
  token: string;
}

async function rpc<T = unknown>(sql: string, params: unknown[]): Promise<T> {
  const res = await db.query<{ r: T }>(sql, params);
  return res.rows[0]?.r as T;
}

async function newRoom(): Promise<{ host: Seat; guest: Seat; roomId: string }> {
  const host = await rpc<Seat>('select public.create_room($1, $2::jsonb) as r', ['Maria', JSON.stringify(SETTINGS)]);
  const guest = await rpc<Seat>('select public.join_room($1, $2) as r', [host.roomCode, 'Ken']);
  const roomId = await rpc<string>('select id as r from public.rooms where code = $1', [host.roomCode]);
  return { host, guest, roomId };
}

async function startGame(host: Seat): Promise<void> {
  await db.query('select public.start_game($1, $2::uuid, $3)', [host.roomCode, host.playerId, host.token]);
}

/** A legal move for whoever's turn it is: clue the partner with the color of their first card. */
async function moveAs(seat: Seat, roomId: string): Promise<void> {
  const state = await rpc<{ hands: { color: string; number: number }[][]; currentPlayer: number }>(
    'select state as r from public.games where room_id = $1',
    [roomId],
  );
  const target = (state.currentPlayer + 1) % state.hands.length;
  const card = state.hands[target][0];
  const clue = card.color === 'rainbow' ? { kind: 'number', number: card.number } : { kind: 'color', color: card.color };
  await db.query('select public.submit_action($1, $2::uuid, $3, $4::jsonb)', [
    seat.roomCode,
    seat.playerId,
    seat.token,
    JSON.stringify({ type: 'clue', targetPlayer: target, clue }),
  ]);
}

const register = (s: Seat, endpoint = ENDPOINT, p256dh = P256DH, auth = AUTH) =>
  db.query('select public.register_push($1, $2::uuid, $3, $4, $5, $6)', [
    s.roomCode,
    s.playerId,
    s.token,
    endpoint,
    p256dh,
    auth,
  ]);

const subsOf = async (playerId: string) =>
  (await db.query<{ endpoint: string; p256dh: string }>(
    'select endpoint, p256dh from public.push_subscriptions where player_id = $1::uuid order by created_at',
    [playerId],
  )).rows;

describe('migration 003: push subscriptions', () => {
  it('register_push stores, upserts, and unregister_push removes', async () => {
    const { host } = await newRoom();
    await register(host);
    await register(host, ENDPOINT, 'C' + 'A'.repeat(86)); // same endpoint, rotated keys
    let rows = await subsOf(host.playerId);
    expect(rows).toHaveLength(1);
    expect(rows[0].p256dh).toBe('C' + 'A'.repeat(86));

    await db.query('select public.unregister_push($1, $2::uuid, $3, $4)', [host.roomCode, host.playerId, host.token, ENDPOINT]);
    rows = await subsOf(host.playerId);
    expect(rows).toHaveLength(0);
  });

  it('rejects a bad token, foreign endpoints and malformed keys', async () => {
    const { host } = await newRoom();
    await expect(register({ ...host, token: 'nope' })).rejects.toSatisfy((e) => /Not authorized/.test(pgMessage(e)));
    for (const bad of [
      'http://web.push.apple.com/x',
      'https://evil.example.com/push',
      'https://fcm.googleapis.com.evil.com/x',
      'https://evil.com/?https://fcm.googleapis.com/',
    ]) {
      await expect(register(host, bad)).rejects.toSatisfy((e) => /Unsupported push endpoint/.test(pgMessage(e)));
    }
    await expect(register(host, ENDPOINT, 'short')).rejects.toSatisfy((e) => /Invalid push subscription keys/.test(pgMessage(e)));
    await expect(register(host, ENDPOINT, P256DH, 'x;drop')).rejects.toSatisfy((e) => /Invalid push subscription keys/.test(pgMessage(e)));
    expect(await subsOf(host.playerId)).toHaveLength(0);
  });

  it('accepts the major browser push services', async () => {
    const { host } = await newRoom();
    for (const ep of [
      'https://fcm.googleapis.com/fcm/send/abc:def',
      'https://updates.push.services.mozilla.com/wpush/v2/abc',
      'https://web.push.apple.com/QGx0',
      'https://wns2-by3p.notify.windows.com/w/?token=abc',
    ]) {
      await register(host, ep);
    }
    expect(await subsOf(host.playerId)).toHaveLength(4);
  });

  it('keeps at most 5 subscriptions per player', async () => {
    const { host } = await newRoom();
    for (let i = 0; i < 7; i++) await register(host, `https://fcm.googleapis.com/fcm/send/device-${i}`);
    expect(await subsOf(host.playerId)).toHaveLength(5);
  });

  it('subscriptions are deleted with their player (room sweep cascades)', async () => {
    const { host, roomId } = await newRoom();
    await register(host);
    await db.query('delete from public.rooms where id = $1', [roomId]);
    expect(await subsOf(host.playerId)).toHaveLength(0);
  });

  it('anon cannot touch push_subscriptions or read last_seen_at', async () => {
    const privs = await db.query<{ t: boolean; c: boolean; n: boolean }>(`
      select has_table_privilege('anon', 'public.push_subscriptions', 'select') as t,
             has_column_privilege('anon', 'public.players', 'last_seen_at', 'select') as c,
             has_column_privilege('anon', 'public.players', 'name', 'select') as n`);
    expect(privs.rows[0]).toEqual({ t: false, c: false, n: true });
  });
});

describe('migration 003: last_seen_at', () => {
  it('get_snapshot sets last_seen_at, but only rewrites it when older than ~10 s', async () => {
    const { host } = await newRoom();
    const seen = async () =>
      (await db.query<{ s: Date | null }>('select last_seen_at as s from public.players where id = $1::uuid', [host.playerId])).rows[0].s;
    const snap = () => db.query('select public.get_snapshot($1, $2::uuid, $3)', [host.roomCode, host.playerId, host.token]);

    expect(await seen()).toBeNull();
    await snap();
    const first = await seen();
    expect(first).not.toBeNull();

    // Fresh: not rewritten.
    await db.query(`update public.players set last_seen_at = now() - interval '5 seconds' where id = $1::uuid`, [host.playerId]);
    const fiveAgo = await seen();
    await snap();
    expect(await seen()).toEqual(fiveAgo);

    // Stale: rewritten.
    await db.query(`update public.players set last_seen_at = now() - interval '15 seconds' where id = $1::uuid`, [host.playerId]);
    const fifteenAgo = (await seen())!;
    await snap();
    expect((await seen())!.getTime()).toBeGreaterThan(fifteenAgo.getTime());
  });
});

describe('migration 003: hanabi_push_event', () => {
  const ev = (oldState: object, newState: object) =>
    rpc<Record<string, unknown> | null>('select public.hanabi_push_event($1::jsonb, $2::jsonb) as r', [
      JSON.stringify(oldState),
      JSON.stringify(newState),
    ]);
  const base = { settings: SETTINGS, hands: [[], [], []], stacks: { red: 2, blue: 1 }, status: 'playing', currentPlayer: 0 };

  it('turn passes: alert the next player, naming the mover', async () => {
    expect(await ev(base, { ...base, currentPlayer: 1 })).toEqual({ kind: 'turn', recipientSeats: [1], actorSeat: 0 });
  });

  it('same player (e.g. a reorder): nothing', async () => {
    expect(await ev(base, { ...base, stacks: { red: 3 } })).toBeNull();
  });

  it('game ends: everyone, with the score and no card details', async () => {
    const e = await ev({ ...base, currentPlayer: 2 }, { ...base, currentPlayer: 0, status: 'lost' });
    expect(e).toEqual({ kind: 'gameEnd', recipientSeats: [0, 1, 2], actorSeat: 2, outcome: 'lost', score: 3, maxScore: 25 });
  });

  it('fresh deal after a finished game (rematch): turn alert with no mover', async () => {
    const e = await ev({ ...base, status: 'finished', currentPlayer: 1 }, { ...base, currentPlayer: 0 });
    expect(e).toEqual({ kind: 'turn', recipientSeats: [0], actorSeat: null });
  });

  it('ended → ended: nothing', async () => {
    expect(await ev({ ...base, status: 'won' }, { ...base, status: 'won', currentPlayer: 1 })).toBeNull();
  });
});

describe('migration 003: trigger', () => {
  it('without Vault / pg_net (plain PGlite): moves still go through', async () => {
    const { host, guest, roomId } = await newRoom();
    await startGame(host);
    await moveAs(host, roomId);
    await moveAs(guest, roomId);
    const cp = await rpc<number>(`select (state->>'currentPlayer')::int as r from public.games where room_id = $1`, [roomId]);
    expect(cp).toBe(0);
  });

  describe('with stand-in Vault and pg_net', () => {
    beforeAll(async () => {
      await db.exec(`
        create schema if not exists vault;
        create table if not exists vault.decrypted_secrets (name text primary key, decrypted_secret text);
        create schema if not exists net;
        create table if not exists net.calls (url text, body jsonb, headers jsonb);
        create table if not exists net.mode (fail boolean);
        create or replace function net.http_post(
          url text, body jsonb default '{}', params jsonb default '{}',
          headers jsonb default '{}', timeout_milliseconds int default 5000)
        returns bigint language plpgsql as $$
        begin
          if exists (select 1 from net.mode where fail) then
            raise exception 'pg_net exploded';
          end if;
          insert into net.calls values (url, body, headers);
          return 1;
        end $$;
      `);
    });
    afterAll(async () => {
      await db.exec('drop schema vault cascade; drop schema net cascade;');
    });
    beforeEach(async () => {
      await db.exec('delete from net.calls; delete from net.mode; delete from vault.decrypted_secrets;');
    });

    const calls = async () => (await db.query<{ url: string; body: Record<string, unknown>; headers: Record<string, string> }>('select * from net.calls')).rows;
    const configure = () =>
      db.exec(`insert into vault.decrypted_secrets values
        ('send_turn_push_url', 'https://ref.supabase.co/functions/v1/send-turn-push'),
        ('send_turn_push_secret', 's3cret');`);

    it('missing Vault entries: skips silently', async () => {
      const { host, roomId } = await newRoom();
      await startGame(host);
      await moveAs(host, roomId);
      expect(await calls()).toHaveLength(0);
    });

    it('configured: posts the event with the shared-secret header', async () => {
      await configure();
      const { host, guest, roomId } = await newRoom();
      await startGame(host); // INSERT: no alert (the host just pressed Start)
      expect(await calls()).toHaveLength(0);

      await moveAs(host, roomId);
      await db.query(`update public.games set state = jsonb_set(state, '{hands,0}', state->'hands'->0) where room_id = $1`, [roomId]); // no turn change
      await moveAs(guest, roomId);

      const sent = await calls();
      expect(sent).toHaveLength(2);
      expect(sent[0].url).toBe('https://ref.supabase.co/functions/v1/send-turn-push');
      expect(sent[0].headers['x-push-secret']).toBe('s3cret');
      expect(sent[0].body).toEqual({ kind: 'turn', recipientSeats: [1], actorSeat: 0, roomId });
      expect(sent[1].body).toEqual({ kind: 'turn', recipientSeats: [0], actorSeat: 1, roomId });
      // Payload never carries clue or card details.
      expect(JSON.stringify(sent)).not.toMatch(/clue|color|number|hands/i);
    });

    it('a push failure never blocks or rolls back the move', async () => {
      await configure();
      await db.exec('insert into net.mode values (true)');
      const { host, roomId } = await newRoom();
      await startGame(host);
      await moveAs(host, roomId);
      const cp = await rpc<number>(`select (state->>'currentPlayer')::int as r from public.games where room_id = $1`, [roomId]);
      expect(cp).toBe(1);
    });
  });
});
