# Hanabi 花火

A remote multiplayer web app for the cooperative card game **Hanabi**, for 2–3 friends on
phones/tablets/laptops while talking over FaceTime/Zoom. See [`SPEC.md`](SPEC.md) for the full
product spec.

**Play:** https://nabi-u4bw.vercel.app/

## Status

| Build-order step | Status |
| --- | --- |
| 1. Game engine (pure functions + unit tests) | ✅ done — `src/engine/`, 41 unit tests |
| 2. Full UI in mock/demo mode | ✅ done — lobby, settings, board, preferences, end screen |
| 3. `GameBackend` interface + `MockBackend` | ✅ done — `src/backend/` |
| 4. `SupabaseBackend` + migration SQL + `SETUP.md` | ✅ done — see [`SETUP.md`](SETUP.md) (one-time dashboard step: run migrations 001 through 005) |
| Card ids carry no card identity | ✅ done — ids assigned after the shuffle in both engines (migration `002`) |
| TS ↔ SQL engine parity | ✅ done — 216 bot-played games through both engines in an in-process Postgres (PGlite), `src/engine/__tests__/sql/` |
| CI | ✅ `npm test` + `npm run build` on every push and PR (`.github/workflows/ci.yml`) |
| Installable app (PWA) | ✅ manifest, 花火 seal icons, iOS meta tags, push-only service worker (`public/sw.js`, no caching) |
| Group stats | ✅ code done — migration `004`, `get_stats` RPC, Stats view in lobby and end screen (hidden in demo mode). ⏳ run `004_stats.sql` in the SQL editor ([SETUP.md](SETUP.md#applying-004-group-stats-to-an-existing-project)) |
| Replenishing Clues house rule | ✅ code done, in both engines — migration `005`. ⏳ run `005_replenishing_clues.sql` **before** deploying the app ([SETUP.md](SETUP.md#applying-005-replenishing-clues-to-an-existing-project)) |
| Remembered choices | ✅ last name and the host's last-used settings, per device |
| "Your turn" alerts (Web Push, incl. iPhone/iPad) | ✅ code done — migration `003`, Edge Function `supabase/functions/send-turn-push/`, state-aware setting. ⏳ needs deployment: keys, Vault entries and env listed in [`SETUP.md`](SETUP.md#4-turn-alerts-web-push) |

With no `.env`, the app runs in **demo mode** (in-memory, hotseat — add local players in the
lobby and switch seats from the banner). With `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY`
set in `.env`, the app uses the Supabase backend — real multiplayer across devices. The
one-time database setup is in [`SETUP.md`](SETUP.md). Turn alerts additionally need
`VITE_VAPID_PUBLIC_KEY` plus the server-side pieces in SETUP.md's "Turn alerts" section.

## Run it

```bash
npm install
npm run dev        # local dev server
npm test           # engine + push unit tests, TS/SQL parity and migration suites (~30 s)
npm run build      # production build → dist/
npm run shots      # screenshot every demo scene into design/screenshots/
```

## Deploy a preview (Vercel)

1. Push this repo to GitHub (already done if you're reading this there).
2. [vercel.com/new](https://vercel.com/new) → Import the repo → Framework preset: **Vite** →
   Deploy. No env vars needed for demo mode.
3. Open the deployed URL on your phone — demo mode is fully playable single-device.

## Code map

- `src/engine/` — pure game logic: deck, clues (incl. rainbow), play/discard, scoring,
  dead-stack detection, hidden-information player views. Zero backend or React imports.
- `src/engine/__tests__/sql/` — parity suite: loads `supabase/migrations/*.sql` into PGlite and
  plays seeded bot games through both engines, comparing state and every seat's view each step.
- `src/backend/` — the thin `GameBackend` interface and the in-memory `MockBackend`.
- `src/lib/supabase.ts` — the **only** file that reads Supabase credentials (and the VAPID public key).
- `src/lib/push.ts`, `src/components/TurnAlerts.tsx`, `public/sw.js` — Web Push turn alerts, client side.
- `supabase/functions/send-turn-push/` — the Edge Function that sends them; `logic.ts` holds every
  decision (recipients, staleness, payload) as pure code, unit-tested in `src/lib/__tests__/`.
- `src/screens/`, `src/components/` — React UI (home → lobby → game → end).
- `src/styles.css` — the ink and paper theme; `src/components/Ink.tsx` and `src/lib/ink.ts` draw the suit
  symbols, fireworks and card backs.
- `src/demo/` — demo scenes for design review: `?scene=midgame`, `?scene=clue`, … (names in `scene.ts`).
  They only exist in demo mode and do nothing once Supabase is configured.
- `design/` — reference images, icon sources and the latest screenshots. `scripts/fonts.mjs` and
  `scripts/icons.mjs` regenerate the fonts and icons.
