# Supabase setup — step by step

Everything is done from the Supabase web dashboard. Total time: ~3 minutes.

## 1. Run the migrations

1. Open your project dashboard: `https://supabase.com/dashboard/project/<your-project-ref>`
2. In the left sidebar, click **SQL Editor**.
3. Click **New query** (or the `+` tab).
4. Open [`supabase/migrations/001_init.sql`](supabase/migrations/001_init.sql) from this
   repo, **copy the entire file**, and paste it into the editor.
5. Click **Run** (or press Cmd/Ctrl-Enter).
6. You should see **"Success. No rows returned"**. Warnings about
   "policy ... does not exist, skipping" are fine — the script is safe to re-run.
7. Repeat steps 3–6 with [`supabase/migrations/002_shuffle_card_ids.sql`](supabase/migrations/002_shuffle_card_ids.sql),
   then with [`supabase/migrations/003_push_turn_alerts.sql`](supabase/migrations/003_push_turn_alerts.sql),
   then with [`supabase/migrations/004_stats.sql`](supabase/migrations/004_stats.sql),
   then with [`supabase/migrations/005_replenishing_clues.sql`](supabase/migrations/005_replenishing_clues.sql).
   003 is safe to run before turn alerts are configured: until the pieces in
   [Turn alerts](#4-turn-alerts-web-push) exist, it simply sends nothing.

## Applying 002 to an existing project

If you already ran `001_init.sql` before migration 002 existed, run 002 once on top of it:

1. Dashboard → **SQL Editor** → **New query**.
2. Open [`supabase/migrations/002_shuffle_card_ids.sql`](supabase/migrations/002_shuffle_card_ids.sql),
   copy the entire file, paste it in, and click **Run**. Expect **"Success. No rows returned"**.
   There is no need to re-run 001. 002 only replaces functions, so no data is touched.
   ⚠️ If you ever re-run 001 later, run 002 again right after it: 001 would put the old
   functions back.
3. Verify: run `select public.hanabi_new_game('{"playerCount":2,"maxClues":8,"errorsAllowed":3,"suits":5,"allowDiscardAtMaxClues":false}'::jsonb)->'hands'->0;`
   a few times. The ids should not track the cards (in the old version id 0 was always a red 1).
4. Games already in progress keep their old, decodable ids. Finish or abandon them and start a
   fresh deal (Rematch or a new room); every deal from now on uses the new ids.

New projects don't need this section: step 1 above already runs every file in order.
Existing projects run 003 the same way (copy, paste, **Run**); it only adds a table, a
column, functions and a trigger, and it never touches game data.

## Applying 004 (group stats) to an existing project

Run [`supabase/migrations/004_stats.sql`](supabase/migrations/004_stats.sql) once, the same way
(copy, paste, **Run**). It:

- adds `match_results.group_key` (a generated column: the players' names trimmed, lower-cased and
  sorted) and fills it in for every game already recorded, so existing history counts right away;
- adds the `get_stats` RPC the app's Stats view calls;
- stops clients reading `match_results` directly (drops `match_results_public_read` and the
  `select` grant). Only `get_stats` reads it now.

Until 004 is run, the app works as before except that the Stats button shows an error
("Could not find the function public.get_stats"). Like 002, if you ever re-run 001, run 004 again
after it: 001 would make `match_results` publicly readable again.

Verify: `select group_key, player_names from public.match_results limit 5;` shows keys such as
`["ken", "maria"]`.

## Applying 005 (Replenishing Clues) to an existing project

Run [`supabase/migrations/005_replenishing_clues.sql`](supabase/migrations/005_replenishing_clues.sql)
once, the same way (copy, paste, **Run**), **before** deploying the app version that has the
setting. Until it is run, the setting can be ticked in the lobby but the server ignores it.

It replaces one function (`hanabi_apply_action`) and touches no data. Rooms and games that
already exist don't have the setting, so they carry on under the usual clue rules. If you ever
re-run 001 or 002, run 005 again after them.

## 2. Verify Realtime is on for the `rooms` table

The migration enables this automatically, but confirm it:

1. Sidebar → **Database** → **Publications**.
2. Click **supabase_realtime**.
3. The `rooms` table should be listed/toggled on. If it isn't, toggle it on
   (only `rooms` is needed — game state is fetched via RPC, never broadcast).

If Realtime is ever unavailable, the app still works: it polls every 2.5 s.

## 3. Point the app at your project

Create `.env` in the repo root (copy `.env.example`):

```
VITE_SUPABASE_URL=https://<your-project-ref>.supabase.co
VITE_SUPABASE_ANON_KEY=<your anon / public key>
```

- Both values live in the dashboard under **Project Settings → Data API**.
- ⚠️ Use the **API URL** (`https://<ref>.supabase.co`), *not* the dashboard page URL.
- For a Vercel deployment, add the same two variables under
  **Vercel → Project → Settings → Environment Variables**, then redeploy.

That's the only code-side change: with the env vars present the app uses the
Supabase backend; without them it falls back to demo mode.

## 4. Turn alerts (Web Push)

"Your turn" notifications that arrive while the app is closed, including on iPhone/iPad
(iOS 16.4+, app added to the Home Screen). Optional: skip this section and the game works
exactly as before, minus the alerts.

How it fits together: a trigger on `games` (migration 003) notices the turn passing, reads
the function URL and a shared secret from **Vault**, and calls the **`send-turn-push` Edge
Function** through **pg_net** (asynchronously, after the move commits; any failure is
swallowed so a move is never blocked). The function checks the secret, skips anyone who
fetched the board in the last ~20 s, and sends a Web Push signed with your **VAPID** keys.

### Everything deployment needs

| Where | Name | Value |
| --- | --- | --- |
| Supabase **Vault** | `send_turn_push_url` | `https://<ref>.supabase.co/functions/v1/send-turn-push` |
| Supabase **Vault** | `send_turn_push_secret` | a long random string (same as `PUSH_WEBHOOK_SECRET`) |
| Edge Function secret | `PUSH_WEBHOOK_SECRET` | the same random string |
| Edge Function secret | `VAPID_PUBLIC_KEY` | VAPID public key (base64url) |
| Edge Function secret | `VAPID_PRIVATE_KEY` | VAPID private key (base64url) — **never** put this in the app |
| Edge Function secret | `VAPID_SUBJECT` | `mailto:you@example.com` (or an `https://` URL you control) |
| App env (`.env` / Vercel) | `VITE_VAPID_PUBLIC_KEY` | the same VAPID **public** key |

`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are provided to Edge Functions automatically.
If either Vault entry is missing, the trigger skips silently. If `VITE_VAPID_PUBLIC_KEY` is
blank, the app hides the turn-alerts setting.

### Steps

1. **Enable pg_net.** Dashboard → **Database → Extensions** → search `pg_net` → enable it
   (migration 003 also tries this; if it ran before pg_net was on, just enable it here — no
   need to re-run 003). Vault is enabled on every Supabase project by default.
2. **Make VAPID keys** on your own computer (they are not in this repo, and must not be):
   `npx web-push generate-vapid-keys`. It prints a public and a private key, both base64url.
   Keep them: rotating them later forces every device to turn alerts on again.
3. **Make the shared secret**, e.g. `openssl rand -hex 32`.
4. **Deploy the function** with JWT verification **off** (the caller is the database, not a
   signed-in user; the shared secret protects it instead):
   ```bash
   supabase functions deploy send-turn-push --no-verify-jwt --project-ref <ref>
   ```
   Or in the dashboard: **Edge Functions → Deploy a new function → Via editor**, name it
   `send-turn-push`, add both files from `supabase/functions/send-turn-push/` (`index.ts`,
   `logic.ts`), deploy, then in the function's settings turn JWT verification off.
5. **Function secrets:** **Edge Functions → Secrets** → add `PUSH_WEBHOOK_SECRET`,
   `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (table above).
6. **Vault entries:** **Project Settings → Vault** → add the two secrets in the table, or in the
   SQL editor:
   ```sql
   select vault.create_secret('https://<ref>.supabase.co/functions/v1/send-turn-push', 'send_turn_push_url');
   select vault.create_secret('<the shared secret>', 'send_turn_push_secret');
   ```
7. **App env:** add `VITE_VAPID_PUBLIC_KEY` to `.env` and to **Vercel → Settings →
   Environment Variables**, then redeploy.

### Checking it

- After a move, the SQL editor shows the call: `select status_code, content, created
  from net._http_response order by created desc limit 5;` — expect `200` and a body like
  `{"sent":1,"failed":0,"removed":0}` (`sent: 0` with a reason when the player is active or
  has no subscription).
- `401` there means the Vault secret and `PUSH_WEBHOOK_SECRET` differ. No rows at all means
  pg_net is off or a Vault entry is missing/misnamed.
- Function errors: **Edge Functions → send-turn-push → Logs**.

### Players on iPhone/iPad

Web Push only reaches a Home Screen web app. Each player opens the site in Safari →
**Share → Add to Home Screen**, opens Hanabi from the Home Screen, joins the room **by typing
its code** (links always open in Safari, and the Home Screen app keeps separate storage), then
taps **Turn on turn alerts** in the lobby or ⚙ preferences.

## How the security model works

- The full game state (everyone's cards) lives in the `games` table, which has
  Row Level Security enabled and **no read policies** — no client can ever
  select it, even with the anon key.
- Every read and write goes through Postgres functions (`create_room`,
  `join_room`, `submit_action`, `get_snapshot`, …) that run as `SECURITY
  DEFINER`. They authenticate each request with a per-player secret token
  (issued at join, stored only in that player's browser) and validate every
  move server-side — out-of-turn actions, empty clues, double-taps, and
  spectator forgeries are all rejected in the database.
- `get_snapshot` returns each caller **only their redacted view**: their own
  cards are stripped to card-id + accumulated clue knowledge; partners' cards
  are face-up. Your own card identities never leave the server, and card ids
  are assigned after the shuffle, so an id says nothing about the card.
- `match_results` (finished games) is not readable by clients; the `get_stats` RPC
  (same token check) returns only the stats of the group seated in the caller's room.
- `rooms` and `players` are publicly readable but contain no hidden
  information; Realtime broadcasts only a version bump on `rooms` ("something
  changed — refetch your view").
- Rooms persist 48 hours, then are swept automatically.
- Push subscriptions live in `push_subscriptions` (RLS on, no policies, no client grants),
  are written only through `register_push` / `unregister_push` (same token check), accept
  only real browser push services as endpoints, and are deleted with their player.
  `players.last_seen_at` is not readable by clients. Notifications never contain card or
  clue details.

## Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| "Could not find the function public.create_room" | Migration not run — repeat step 1. |
| Stats button: "Could not find the function public.get_stats" | Migration 004 not run. See [Applying 004](#applying-004-group-stats-to-an-existing-project). |
| Replenishing Clues is ticked but plays don't recover tokens | Migration 005 not run. See [Applying 005](#applying-005-replenishing-clues-to-an-existing-project). |
| "Rematch is only available after a game ends" | Expected after 002: rematch is offered from the end screen only. |
| "Not authorized for this room" | Browser storage was cleared; rejoin with the room code to get a fresh seat. |
| Moves only appear after ~2.5 s | Realtime is off — check step 2 (polling fallback is carrying the game). |
| App shows "Demo mode" banner | `.env` missing/blank, or the dev server wasn't restarted after editing it. |
| No "Turn alerts" setting anywhere | `VITE_VAPID_PUBLIC_KEY` is blank in the deployed build (or demo mode). |
| iPhone shows "Add to Home Screen" instead of a button | Expected in Safari: open the Home Screen app instead. |
| Alerts never arrive | See [Checking it](#checking-it). Also: alerts are skipped while you're actively looking at the board (~20 s). |
