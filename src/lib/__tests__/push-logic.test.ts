import { describe, expect, it } from 'vitest';
import {
  STALE_AFTER_MS,
  buildNotification,
  cleanName,
  isAllowedPushEndpoint,
  isGoneStatus,
  isStale,
  parsePushEvent,
  planPushes,
  pushOptions,
  secretsMatch,
  selectRecipients,
  vapidKeysToJwk,
  type PlayerRow,
  type PushEvent,
  type SubscriptionRow,
} from '../../../supabase/functions/send-turn-push/logic.ts';

const ROOM_ID = '3f2b8c1e-9a4d-4c6b-8e2f-1a2b3c4d5e6f';
const NOW = Date.parse('2026-12-17T12:00:00Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();

const players: PlayerRow[] = [
  { id: 'p0', name: 'Maria', seat: 0, last_seen_at: ago(1_000) },
  { id: 'p1', name: 'Ken', seat: 1, last_seen_at: ago(60_000) },
  { id: 'p2', name: 'Ada', seat: 2, last_seen_at: null },
];

const sub = (id: string, player_id: string, endpoint = `https://web.push.apple.com/${id}`): SubscriptionRow => ({
  id,
  player_id,
  endpoint,
  p256dh: 'B' + 'A'.repeat(86),
  auth: 'a'.repeat(22),
});

const turn = (recipient: number, actor: number | null = 0): PushEvent => ({
  kind: 'turn',
  roomId: ROOM_ID,
  recipientSeats: [recipient],
  actorSeat: actor,
});

const gameEnd = (outcome: 'won' | 'lost' | 'finished', score = 18): PushEvent => ({
  kind: 'gameEnd',
  roomId: ROOM_ID,
  recipientSeats: [0, 1, 2],
  actorSeat: 0,
  outcome,
  score,
  maxScore: 25,
});

describe('parsePushEvent', () => {
  it('accepts what the trigger sends', () => {
    expect(parsePushEvent({ kind: 'turn', roomId: ROOM_ID, recipientSeats: [1], actorSeat: 0 })).toEqual(turn(1, 0));
    expect(parsePushEvent({ kind: 'turn', roomId: ROOM_ID, recipientSeats: [0], actorSeat: null })).toEqual(turn(0, null));
    expect(
      parsePushEvent({ kind: 'gameEnd', roomId: ROOM_ID, recipientSeats: [0, 1, 2], actorSeat: 0, outcome: 'lost', score: 18, maxScore: 25 }),
    ).toEqual(gameEnd('lost'));
  });

  it('rejects anything malformed', () => {
    const good = { kind: 'turn', roomId: ROOM_ID, recipientSeats: [1], actorSeat: 0 };
    for (const bad of [
      null,
      'turn',
      { ...good, kind: 'clue' },
      { ...good, roomId: 'KOI-637' },
      { ...good, recipientSeats: [] },
      { ...good, recipientSeats: [-1] },
      { ...good, recipientSeats: ['1'] },
      { ...good, actorSeat: 1.5 },
      { ...good, kind: 'gameEnd', outcome: 'exploded', score: 1, maxScore: 25 },
      { ...good, kind: 'gameEnd', outcome: 'won' },
    ]) {
      expect(parsePushEvent(bad)).toBeNull();
    }
  });
});

describe('staleness', () => {
  it('stale at or beyond ~20 s, or never seen', () => {
    expect(isStale(ago(STALE_AFTER_MS - 1), NOW)).toBe(false);
    expect(isStale(ago(STALE_AFTER_MS), NOW)).toBe(true);
    expect(isStale(null, NOW)).toBe(true);
    expect(isStale('not a date', NOW)).toBe(true);
  });

  it('turn alerts go only to the player whose turn it is, if not seen recently', () => {
    expect(selectRecipients(turn(1), players, NOW).map((p) => p.id)).toEqual(['p1']);
    expect(selectRecipients(turn(0, 2), players, NOW)).toEqual([]); // Maria is looking at the board
  });

  it('game-over alerts go to every player not seen recently', () => {
    expect(selectRecipients(gameEnd('lost'), players, NOW).map((p) => p.id)).toEqual(['p1', 'p2']);
  });
});

describe('notification payload', () => {
  it('turn: generic, names the mover, tagged by room', () => {
    expect(buildNotification(turn(1, 0), 'KOI-637', players)).toEqual({
      title: 'Hanabi',
      body: 'Maria moved. Your turn in KOI-637',
      tag: 'KOI-637',
      url: '/?room=KOI-637',
      roomCode: 'KOI-637',
    });
  });

  it('turn after a fresh deal has no mover', () => {
    expect(buildNotification(turn(0, null), 'KOI-637', players).body).toBe('New game. Your turn in KOI-637');
  });

  it('game end shows only the score', () => {
    expect(buildNotification(gameEnd('lost'), 'KOI-637', players).body).toBe('Game over in KOI-637: 18 of 25 points');
    expect(buildNotification(gameEnd('won', 25), 'KOI-637', players).body).toBe('Perfect fireworks in KOI-637: 25 of 25!');
  });

  it('never carries card or clue details', () => {
    for (const ev of [turn(1), turn(0, null), gameEnd('won', 25), gameEnd('finished')]) {
      const text = JSON.stringify(buildNotification(ev, 'KOI-637', players)).toLowerCase();
      for (const leak of ['red', 'yellow', 'green', 'blue', 'white', 'rainbow', 'clue', 'card', 'play', 'discard']) {
        expect(text).not.toContain(leak);
      }
    }
  });

  it('cleans hostile or empty names', () => {
    expect(cleanName('  Ma\u0000ria\u202e  ')).toBe('Maria');
    expect(cleanName('\u200b')).toBe('Your partner');
    expect(cleanName('A'.repeat(40))).toHaveLength(24);
  });
});

describe('planPushes', () => {
  const subscriptions = [
    sub('s0', 'p0'),
    sub('s1a', 'p1'),
    sub('s1b', 'p1', 'https://fcm.googleapis.com/fcm/send/xyz'),
    sub('s2', 'p2'),
    sub('evil', 'p1', 'https://evil.example.com/push'),
  ];

  it('one push per subscription of each stale recipient, same payload', () => {
    const plan = planPushes({ event: turn(1), roomCode: 'KOI-637', players, subscriptions, nowMs: NOW });
    expect(plan.map((p) => p.subscription.id)).toEqual(['s1a', 's1b']);
    expect(new Set(plan.map((p) => p.payload.tag))).toEqual(new Set(['KOI-637']));
  });

  it('nothing for an active player', () => {
    expect(planPushes({ event: turn(0, 1), roomCode: 'KOI-637', players, subscriptions, nowMs: NOW })).toEqual([]);
  });

  it('game end fans out to all stale players', () => {
    const plan = planPushes({ event: gameEnd('lost'), roomCode: 'KOI-637', players, subscriptions, nowMs: NOW });
    expect(plan.map((p) => p.subscription.id)).toEqual(['s1a', 's1b', 's2']);
  });

  it('one device registered under two seats is buzzed once', () => {
    const shared = 'https://web.push.apple.com/shared';
    const plan = planPushes({
      event: gameEnd('lost'),
      roomCode: 'KOI-637',
      players,
      subscriptions: [sub('a', 'p1', shared), sub('b', 'p2', shared)],
      nowMs: NOW,
    });
    expect(plan).toHaveLength(1);
  });

  it('refuses a malformed room code', () => {
    expect(planPushes({ event: turn(1), roomCode: '<script>', players, subscriptions, nowMs: NOW })).toEqual([]);
  });
});

describe('push options', () => {
  it('turn alerts are urgent; topic collapses repeats per room', () => {
    expect(pushOptions(turn(1), 'KOI-637')).toEqual({ urgency: 'high', ttl: 43200, topic: 'KOI-637' });
    expect(pushOptions(gameEnd('lost'), 'KOI-637').urgency).toBe('normal');
  });
});

describe('safety checks', () => {
  it('endpoint allowlist matches the SQL one', () => {
    for (const ok of [
      'https://fcm.googleapis.com/fcm/send/abc',
      'https://updates.push.services.mozilla.com/wpush/v2/abc',
      'https://web.push.apple.com/QGx0',
      'https://wns2-by3p.notify.windows.com/w/?token=abc',
    ]) {
      expect(isAllowedPushEndpoint(ok)).toBe(true);
    }
    for (const bad of [
      'http://web.push.apple.com/x',
      'https://evil.example.com/push',
      'https://fcm.googleapis.com.evil.com/x',
      'https://fcm.googleapis.com:8443/x',
      'https://user@fcm.googleapis.com/x',
      'not a url',
    ]) {
      expect(isAllowedPushEndpoint(bad)).toBe(false);
    }
  });

  it('404 and 410 mean the subscription is gone', () => {
    expect([200, 201, 400, 404, 410, 413, 429, 500].filter(isGoneStatus)).toEqual([404, 410]);
  });

  it('shared secret comparison', () => {
    expect(secretsMatch('s3cret', 's3cret')).toBe(true);
    expect(secretsMatch('s3cre', 's3cret')).toBe(false);
    expect(secretsMatch('s3cretX', 's3cret')).toBe(false);
    expect(secretsMatch('', '')).toBe(false); // unset secret never matches
  });
});

describe('vapidKeysToJwk', () => {
  it('turns the standard base64url VAPID pair into importable JWKs that sign/verify', async () => {
    const subtle = globalThis.crypto.subtle;
    const kp = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const raw = new Uint8Array(await subtle.exportKey('raw', kp.publicKey));
    const pub = btoa(String.fromCharCode(...raw)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const d = (await subtle.exportKey('jwk', kp.privateKey)).d!;

    const jwk = vapidKeysToJwk(pub, d);
    const priv = await subtle.importKey('jwk', jwk.privateKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    const pubKey = await subtle.importKey('jwk', jwk.publicKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const msg = new TextEncoder().encode('hello');
    const sig = await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, priv, msg);
    expect(await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pubKey, sig, msg)).toBe(true);
    expect(await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, kp.publicKey, sig, msg)).toBe(true);
  });

  it('rejects keys of the wrong shape', () => {
    expect(() => vapidKeysToJwk('AAAA', 'A'.repeat(43))).toThrow(/VAPID_PUBLIC_KEY/);
  });
});
