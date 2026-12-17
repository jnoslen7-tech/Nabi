-- ============================================================================
-- 003: Web Push "your turn" alerts
--
-- Adds:
--   * players.last_seen_at, bumped by get_snapshot (throttled to one write per
--     ~10 s so the 2.5 s polling loop doesn't hammer the table)
--   * push_subscriptions: one row per (player, browser push endpoint).
--     RLS on, zero policies, no anon/authenticated grants (like player_secrets).
--   * register_push / unregister_push RPCs, authenticated with the same
--     (room code, player id, token) triple as every other RPC.
--   * an AFTER UPDATE trigger on games that, when the turn passes or the game
--     ends, asks the `send-turn-push` Edge Function (via pg_net) to notify.
--
-- Hard rule: a push problem must NEVER block or roll back a move. The trigger
-- swallows every error, skips silently when pg_net or the Vault entries are
-- missing, and pg_net itself is asynchronous (the HTTP call happens after
-- commit, in a background worker).
--
-- Safe to re-run.
-- ============================================================================

-- pg_net ships with Supabase but may not be enabled. Guarded so this file also
-- loads on Postgres builds without it (e.g. the PGlite test harness); without
-- it the trigger simply does nothing.
do $$
begin
  create extension if not exists pg_net with schema extensions;
exception when others then
  raise notice 'pg_net not available (%); turn alerts will be skipped', sqlerrm;
end $$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

alter table public.players add column if not exists last_seen_at timestamptz;

-- players stays publicly readable, but last_seen_at is activity data the
-- client never needs: expose only the original columns.
revoke select on public.players from anon, authenticated;
grant select (id, room_id, name, seat, created_at) on public.players to anon, authenticated;

create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  player_id uuid not null references public.players (id) on delete cascade,
  endpoint text not null,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now(),
  unique (player_id, endpoint)
);

-- RLS with no policies: never readable or writable via the API.
alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from anon, authenticated;

-- The Edge Function reads with the service-role key (which bypasses RLS).
-- Supabase's default privileges already grant this; stated for clarity, and
-- guarded because the role only exists on Supabase.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant select on public.rooms, public.players to service_role;
    grant select, delete on public.push_subscriptions to service_role;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Push endpoint allowlist: only real browser push services, so the Edge
-- Function can't be pointed at arbitrary URLs. Mirrors
-- supabase/functions/send-turn-push/logic.ts (isAllowedPushEndpoint).
-- ---------------------------------------------------------------------------

create or replace function public.hanabi_push_endpoint_ok(p_endpoint text)
returns boolean language sql immutable as $$
  select coalesce(
    length(p_endpoint) <= 2048
    and substring(p_endpoint from '^https://([^/:?#]+)(?:[/?#]|$)') ~ (
      '^(fcm\.googleapis\.com'
      || '|([a-z0-9-]+\.)*push\.services\.mozilla\.com'
      || '|([a-z0-9-]+\.)*push\.apple\.com'
      || '|([a-z0-9-]+\.)*notify\.windows\.com)$'),
    false);
$$;

-- ---------------------------------------------------------------------------
-- RPCs
-- ---------------------------------------------------------------------------

create or replace function public.register_push(
  p_room_code text, p_player_id uuid, p_token text,
  p_endpoint text, p_p256dh text, p_auth text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform 1 from hanabi_auth(p_room_code, p_player_id, p_token);

  if not hanabi_push_endpoint_ok(p_endpoint) then
    raise exception 'Unsupported push endpoint';
  end if;
  -- base64url keys: p256dh is a 65-byte P-256 point (87 chars), auth is 16 bytes (22 chars).
  if p_p256dh is null or p_p256dh !~ '^[A-Za-z0-9_-]{80,100}=*$'
     or p_auth is null or p_auth !~ '^[A-Za-z0-9_-]{16,32}=*$' then
    raise exception 'Invalid push subscription keys';
  end if;

  insert into push_subscriptions (player_id, endpoint, p256dh, auth)
  values (p_player_id, p_endpoint, p_p256dh, p_auth)
  on conflict (player_id, endpoint)
    do update set p256dh = excluded.p256dh, auth = excluded.auth;

  -- A player is one person on a handful of devices: keep the 5 newest.
  delete from push_subscriptions
  where player_id = p_player_id
    and id not in (
      select id from push_subscriptions where player_id = p_player_id
      order by created_at desc, id limit 5);
end;
$$;

create or replace function public.unregister_push(
  p_room_code text, p_player_id uuid, p_token text, p_endpoint text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform 1 from hanabi_auth(p_room_code, p_player_id, p_token);
  delete from push_subscriptions where player_id = p_player_id and endpoint = p_endpoint;
end;
$$;

-- Same as 001, plus a throttled last_seen_at bump. The Edge Function only
-- alerts players not seen for ~20 s, so nobody is buzzed while playing.
create or replace function public.get_snapshot(p_room_code text, p_player_id uuid, p_token text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_room_id uuid;
  v_seat int;
  v_state jsonb;
begin
  select a.room_id, a.seat into v_room_id, v_seat
  from hanabi_auth(p_room_code, p_player_id, p_token) a;

  update players set last_seen_at = now()
  where id = p_player_id
    and (last_seen_at is null or last_seen_at < now() - interval '10 seconds');

  select state into v_state from games where room_id = v_room_id;
  return jsonb_build_object(
    'room', hanabi_room_info(v_room_id),
    'view', case when v_state is null then null else hanabi_view(v_state, v_seat) end,
    'version', (select version from rooms where id = v_room_id));
end;
$$;

-- ---------------------------------------------------------------------------
-- Turn-change detection (pure, so it can be tested without pg_net)
--
-- Returns null when nothing alert-worthy happened, otherwise
--   {kind: 'turn', recipientSeats: [next], actorSeat: prev | null}
--   {kind: 'gameEnd', recipientSeats: [all], actorSeat, outcome, score, maxScore}
-- No card or clue details, ever.
-- ---------------------------------------------------------------------------

create or replace function public.hanabi_push_event(p_old jsonb, p_new jsonb)
returns jsonb language plpgsql immutable set search_path = public, pg_temp as $$
declare
  v_old_status text := p_old->>'status';
  v_new_status text := p_new->>'status';
  v_old_cp int := (p_old->>'currentPlayer')::int;
  v_new_cp int := (p_new->>'currentPlayer')::int;
  v_players int := jsonb_array_length(p_new->'hands');
begin
  if v_old_status = 'playing' and v_new_status is distinct from 'playing' then
    return jsonb_build_object(
      'kind', 'gameEnd',
      'recipientSeats', (select jsonb_agg(i order by i) from generate_series(0, v_players - 1) i),
      'actorSeat', v_old_cp,
      'outcome', v_new_status,
      'score', hanabi_score(p_new),
      'maxScore', (p_new->'settings'->>'suits')::int * 5);
  end if;

  if v_new_status = 'playing'
     and (v_old_status is distinct from 'playing' or v_old_cp is distinct from v_new_cp) then
    return jsonb_build_object(
      'kind', 'turn',
      'recipientSeats', jsonb_build_array(v_new_cp),
      -- A fresh deal (rematch) has no "previous mover".
      'actorSeat', case when v_old_status = 'playing' then to_jsonb(v_old_cp) else 'null'::jsonb end);
  end if;

  return null;
end;
$$;

-- ---------------------------------------------------------------------------
-- Trigger: hand the event to the Edge Function. Never fails the move.
--
-- Vault entries (Dashboard → Project Settings → Vault, or vault.create_secret):
--   send_turn_push_url    https://<ref>.supabase.co/functions/v1/send-turn-push
--   send_turn_push_secret same value as the function's PUSH_WEBHOOK_SECRET
-- ---------------------------------------------------------------------------

create or replace function public.hanabi_turn_push_trigger()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_event jsonb;
  v_url text;
  v_secret text;
begin
  begin
    v_event := hanabi_push_event(old.state, new.state);
    if v_event is null then
      return new;
    end if;

    -- Not configured (or not on Supabase): skip silently.
    if to_regclass('vault.decrypted_secrets') is null
       or to_regnamespace('net') is null then
      return new;
    end if;

    select decrypted_secret into v_url
    from vault.decrypted_secrets where name = 'send_turn_push_url' limit 1;
    select decrypted_secret into v_secret
    from vault.decrypted_secrets where name = 'send_turn_push_secret' limit 1;
    if coalesce(v_url, '') = '' or coalesce(v_secret, '') = '' then
      return new;
    end if;

    -- Asynchronous: queued now, sent by pg_net's worker after commit.
    perform net.http_post(
      url := v_url,
      body := v_event || jsonb_build_object('roomId', new.room_id),
      params := '{}'::jsonb,
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-push-secret', v_secret),
      timeout_milliseconds := 5000);
  exception when others then
    -- Swallow everything: alerts are best-effort, moves are not.
    raise log 'turn push skipped: %', sqlerrm;
  end;
  return new;
end;
$$;

drop trigger if exists games_turn_push on public.games;
create trigger games_turn_push
  after update on public.games
  for each row
  when (old.state->'currentPlayer' is distinct from new.state->'currentPlayer'
        or old.state->'status' is distinct from new.state->'status')
  execute function public.hanabi_turn_push_trigger();

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

grant execute on function
  public.register_push(text, uuid, text, text, text, text),
  public.unregister_push(text, uuid, text, text),
  public.get_snapshot(text, uuid, text)
to anon, authenticated;

revoke execute on function
  public.hanabi_push_endpoint_ok(text),
  public.hanabi_push_event(jsonb, jsonb),
  public.hanabi_turn_push_trigger()
from anon, authenticated, public;
