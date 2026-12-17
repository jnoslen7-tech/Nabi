/**
 * send-turn-push: called by the `games_turn_push` trigger (migration 003) via
 * pg_net when the turn passes or a game ends. Sends Web Push notifications to
 * the players who should hear about it and haven't been seen in ~20 s.
 *
 * Deploy with JWT verification OFF (the caller is the database, not a user):
 *   supabase functions deploy send-turn-push --no-verify-jwt
 * Instead, every request must carry `x-push-secret` = PUSH_WEBHOOK_SECRET.
 *
 * Env (Edge Function secrets):
 *   PUSH_WEBHOOK_SECRET   shared with the Vault entry `send_turn_push_secret`
 *   VAPID_PUBLIC_KEY      base64url, same value as the app's VITE_VAPID_PUBLIC_KEY
 *   VAPID_PRIVATE_KEY     base64url
 *   VAPID_SUBJECT         mailto:you@example.com or https://your.site
 *   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY   provided by Supabase automatically
 *
 * All decisions live in ./logic.ts (pure, unit-tested); this file is I/O only.
 */
import { createClient } from 'jsr:@supabase/supabase-js@2';
import * as webpush from 'jsr:@negrel/webpush@0.5.0';
import {
  type PlayerRow,
  type SubscriptionRow,
  isGoneStatus,
  parsePushEvent,
  planPushes,
  pushOptions,
  secretsMatch,
  selectRecipients,
  vapidKeysToJwk,
} from './logic.ts';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function requireEnv(name: string): string {
  const v = Deno.env.get(name);
  if (!v) throw new Error(`Missing env ${name}`);
  return v;
}

let vapidKeysPromise: Promise<CryptoKeyPair> | null = null;
function vapidKeys(): Promise<CryptoKeyPair> {
  vapidKeysPromise ??= webpush.importVapidKeys(
    vapidKeysToJwk(requireEnv('VAPID_PUBLIC_KEY'), requireEnv('VAPID_PRIVATE_KEY')),
  );
  return vapidKeysPromise;
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  if (!secretsMatch(req.headers.get('x-push-secret') ?? '', Deno.env.get('PUSH_WEBHOOK_SECRET') ?? '')) {
    return json({ error: 'unauthorized' }, 401);
  }

  const event = parsePushEvent(await req.json().catch(() => null));
  if (!event) return json({ error: 'bad request' }, 400);

  try {
    const db = createClient(requireEnv('SUPABASE_URL'), requireEnv('SUPABASE_SERVICE_ROLE_KEY'), {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: room, error: roomErr } = await db.from('rooms').select('code').eq('id', event.roomId).maybeSingle();
    if (roomErr) throw roomErr;
    if (!room) return json({ sent: 0, reason: 'room gone' });

    const { data: players, error: playersErr } = await db
      .from('players')
      .select('id, name, seat, last_seen_at')
      .eq('room_id', event.roomId);
    if (playersErr) throw playersErr;

    const nowMs = Date.now();
    const recipientIds = selectRecipients(event, (players ?? []) as PlayerRow[], nowMs).map((p) => p.id);
    if (recipientIds.length === 0) return json({ sent: 0, reason: 'everyone is active' });

    const { data: subs, error: subsErr } = await db
      .from('push_subscriptions')
      .select('id, player_id, endpoint, p256dh, auth')
      .in('player_id', recipientIds);
    if (subsErr) throw subsErr;

    const plan = planPushes({
      event,
      roomCode: room.code as string,
      players: (players ?? []) as PlayerRow[],
      subscriptions: (subs ?? []) as SubscriptionRow[],
      nowMs,
    });
    if (plan.length === 0) return json({ sent: 0, reason: 'no subscriptions' });

    const keys = await vapidKeys();
    const contactInformation = requireEnv('VAPID_SUBJECT');
    const opts = pushOptions(event, room.code as string);
    const urgency = opts.urgency === 'high' ? webpush.Urgency.High : webpush.Urgency.Normal;

    const gone: string[] = [];
    let sent = 0;
    let failed = 0;
    await Promise.all(
      plan.map(async ({ subscription, payload }) => {
        try {
          // A fresh application server per message = a fresh ephemeral ECDH key (RFC 8291).
          const appServer = await webpush.ApplicationServer.new({ contactInformation, vapidKeys: keys });
          await appServer
            .subscribe({ endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } })
            .pushTextMessage(JSON.stringify(payload), { urgency, ttl: opts.ttl, topic: opts.topic });
          sent++;
        } catch (err) {
          if (err instanceof webpush.PushMessageError) {
            await err.response.body?.cancel();
            if (isGoneStatus(err.response.status)) {
              gone.push(subscription.id);
              return;
            }
            console.warn(`push failed: ${err.response.status}`);
          } else {
            console.warn('push failed:', err instanceof Error ? err.message : err);
          }
          failed++;
        }
      }),
    );

    if (gone.length > 0) {
      const { error } = await db.from('push_subscriptions').delete().in('id', gone);
      if (error) console.warn('could not delete dead subscriptions:', error.message);
    }
    return json({ sent, failed, removed: gone.length });
  } catch (err) {
    console.error('send-turn-push error:', err instanceof Error ? err.message : err);
    return json({ error: 'internal error' }, 500);
  }
});
