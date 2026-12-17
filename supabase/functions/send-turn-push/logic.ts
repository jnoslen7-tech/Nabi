/**
 * Pure decision logic for the send-turn-push Edge Function: who gets alerted,
 * what the notification says, and how requests are checked. No Deno APIs and
 * no imports, so vitest covers it (src/lib/__tests__/push-logic.test.ts) and
 * the Deno entry point (index.ts) stays a thin I/O shell.
 *
 * Privacy rule: payloads never carry card or clue details. A player with clue
 * indicators off has received clues censored in-app; a lock-screen
 * notification must not leak them either.
 */

/** Alert only players whose last snapshot fetch is older than this. */
export const STALE_AFTER_MS = 20_000;

/** Turn alerts are useless after a while; push services drop them after this. */
export const PUSH_TTL_SECONDS = 12 * 60 * 60;

const MAX_NAME_LENGTH = 24;
const ROOM_CODE_RE = /^[A-Z]{3}-\d{3}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---------------------------------------------------------------------------
// Event (the body the games trigger posts; see hanabi_push_event in 003)
// ---------------------------------------------------------------------------

export type PushEvent =
  | { kind: 'turn'; roomId: string; recipientSeats: number[]; actorSeat: number | null }
  | {
      kind: 'gameEnd';
      roomId: string;
      recipientSeats: number[];
      actorSeat: number | null;
      outcome: 'won' | 'lost' | 'finished';
      score: number;
      maxScore: number;
    };

const isSeat = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) < 8;
const isCount = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 100;

/** Validate an untrusted request body. Returns null when it isn't a well-formed event. */
export function parsePushEvent(body: unknown): PushEvent | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  if (typeof b.roomId !== 'string' || !UUID_RE.test(b.roomId)) return null;
  if (!Array.isArray(b.recipientSeats) || b.recipientSeats.length === 0 || !b.recipientSeats.every(isSeat)) {
    return null;
  }
  const actorSeat = b.actorSeat === null || b.actorSeat === undefined ? null : b.actorSeat;
  if (actorSeat !== null && !isSeat(actorSeat)) return null;
  const recipientSeats = [...new Set(b.recipientSeats as number[])];

  if (b.kind === 'turn') {
    return { kind: 'turn', roomId: b.roomId, recipientSeats, actorSeat };
  }
  if (b.kind === 'gameEnd') {
    if (b.outcome !== 'won' && b.outcome !== 'lost' && b.outcome !== 'finished') return null;
    if (!isCount(b.score) || !isCount(b.maxScore)) return null;
    return {
      kind: 'gameEnd',
      roomId: b.roomId,
      recipientSeats,
      actorSeat,
      outcome: b.outcome,
      score: b.score,
      maxScore: b.maxScore,
    };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Rows the function reads (service role)
// ---------------------------------------------------------------------------

export interface PlayerRow {
  id: string;
  name: string;
  seat: number;
  /** ISO timestamp, or null if the player never fetched a snapshot. */
  last_seen_at: string | null;
}

export interface SubscriptionRow {
  id: string;
  player_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

// ---------------------------------------------------------------------------
// Recipients
// ---------------------------------------------------------------------------

/** True when the player hasn't been seen for at least `staleAfterMs` (or never). */
export function isStale(lastSeenAt: string | null, nowMs: number, staleAfterMs = STALE_AFTER_MS): boolean {
  if (!lastSeenAt) return true;
  const seen = Date.parse(lastSeenAt);
  if (Number.isNaN(seen)) return true;
  return nowMs - seen >= staleAfterMs;
}

/**
 * Turn alerts go to the player whose turn it now is; game-over alerts go to
 * every player in `recipientSeats` (all seats). Either way, only players not
 * seen recently, so nobody gets buzzed while they're looking at the board.
 */
export function selectRecipients(event: PushEvent, players: PlayerRow[], nowMs: number): PlayerRow[] {
  const seats = new Set(event.kind === 'turn' ? event.recipientSeats.slice(0, 1) : event.recipientSeats);
  return players.filter((p) => seats.has(p.seat) && isStale(p.last_seen_at, nowMs));
}

// ---------------------------------------------------------------------------
// Notification payload (what the service worker shows)
// ---------------------------------------------------------------------------

export interface NotificationPayload {
  title: string;
  body: string;
  /** The room code: repeat alerts for a room replace each other instead of stacking. */
  tag: string;
  /** Where a tap should take you. */
  url: string;
  roomCode: string;
}

/** Player names are user input: strip control characters and keep them short. */
export function cleanName(name: string): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = name.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, '').trim();
  if (!cleaned) return 'Your partner';
  return cleaned.length > MAX_NAME_LENGTH ? `${cleaned.slice(0, MAX_NAME_LENGTH - 1)}…` : cleaned;
}

export function buildNotification(event: PushEvent, roomCode: string, players: PlayerRow[]): NotificationPayload {
  const actor = event.actorSeat === null ? undefined : players.find((p) => p.seat === event.actorSeat);
  let body: string;
  if (event.kind === 'turn') {
    body = actor ? `${cleanName(actor.name)} moved. Your turn in ${roomCode}` : `New game. Your turn in ${roomCode}`;
  } else if (event.outcome === 'won') {
    body = `Perfect fireworks in ${roomCode}: ${event.score} of ${event.maxScore}!`;
  } else {
    body = `Game over in ${roomCode}: ${event.score} of ${event.maxScore} points`;
  }
  return {
    title: 'Hanabi',
    body,
    tag: roomCode,
    url: `/?room=${encodeURIComponent(roomCode)}`,
    roomCode,
  };
}

// ---------------------------------------------------------------------------
// The plan: one push per (recipient, subscription)
// ---------------------------------------------------------------------------

export interface PlannedPush {
  subscription: SubscriptionRow;
  payload: NotificationPayload;
}

export function planPushes(args: {
  event: PushEvent;
  roomCode: string;
  players: PlayerRow[];
  subscriptions: SubscriptionRow[];
  nowMs: number;
}): PlannedPush[] {
  const { event, roomCode, players, subscriptions, nowMs } = args;
  if (!ROOM_CODE_RE.test(roomCode)) return [];
  const recipients = new Set(selectRecipients(event, players, nowMs).map((p) => p.id));
  if (recipients.size === 0) return [];
  const payload = buildNotification(event, roomCode, players);
  const seen = new Set<string>();
  const plan: PlannedPush[] = [];
  for (const sub of subscriptions) {
    if (!recipients.has(sub.player_id) || !isAllowedPushEndpoint(sub.endpoint)) continue;
    // One device may be registered under several seats (hotseat); buzz it once.
    if (seen.has(sub.endpoint)) continue;
    seen.add(sub.endpoint);
    plan.push({ subscription: sub, payload });
  }
  return plan;
}

/** Push-service options: deliver turn alerts promptly; collapse repeats per room. */
export function pushOptions(event: PushEvent, roomCode: string): { urgency: 'high' | 'normal'; ttl: number; topic: string } {
  return {
    urgency: event.kind === 'turn' ? 'high' : 'normal',
    ttl: PUSH_TTL_SECONDS,
    // RFC 8030 Topic: base64url alphabet, ≤ 32 chars. Room codes (FOX-742) already qualify.
    topic: roomCode.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32),
  };
}

// ---------------------------------------------------------------------------
// Safety checks
// ---------------------------------------------------------------------------

const PUSH_HOST_RE =
  /^(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*notify\.windows\.com)$/;

/** Only real browser push services (mirrors hanabi_push_endpoint_ok in migration 003). */
export function isAllowedPushEndpoint(endpoint: string): boolean {
  if (endpoint.length > 2048) return false;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  return url.protocol === 'https:' && url.port === '' && url.username === '' && PUSH_HOST_RE.test(url.hostname);
}

/** A push service answering 404 or 410 means the subscription is dead: delete it. */
export function isGoneStatus(status: number): boolean {
  return status === 404 || status === 410;
}

/** Constant-time string comparison for the shared webhook secret. */
export function secretsMatch(given: string, expected: string): boolean {
  if (!expected) return false;
  const a = new TextEncoder().encode(given);
  const b = new TextEncoder().encode(expected);
  let diff = a.length ^ b.length;
  for (let i = 0; i < b.length; i++) diff |= (a[i] ?? 0) ^ b[i];
  return diff === 0;
}

// ---------------------------------------------------------------------------
// VAPID keys: the standard base64url pair (as printed by `npx web-push
// generate-vapid-keys`) converted to the JWK pair WebCrypto imports.
// ---------------------------------------------------------------------------

function base64UrlToBytes(s: string): Uint8Array {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function vapidKeysToJwk(publicKey: string, privateKey: string): { publicKey: JsonWebKey; privateKey: JsonWebKey } {
  const pub = base64UrlToBytes(publicKey.trim());
  const d = base64UrlToBytes(privateKey.trim());
  if (pub.length !== 65 || pub[0] !== 0x04) throw new Error('VAPID_PUBLIC_KEY must be a base64url uncompressed P-256 point');
  if (d.length !== 32) throw new Error('VAPID_PRIVATE_KEY must be a base64url 32-byte P-256 scalar');
  const x = bytesToBase64Url(pub.slice(1, 33));
  const y = bytesToBase64Url(pub.slice(33, 65));
  const base = { kty: 'EC', crv: 'P-256', x, y, ext: true };
  return {
    publicKey: { ...base, key_ops: ['verify'] },
    privateKey: { ...base, d: bytesToBase64Url(d), key_ops: ['sign'] },
  };
}
