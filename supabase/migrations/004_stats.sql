-- ============================================================================
-- 004: Group stats
--
-- Adds:
--   * hanabi_group_key(names): a group's identity, independent of seat order,
--     capitalization and stray spaces: the trimmed, lower-cased names, sorted,
--     as a JSON array string (unambiguous whatever characters a name holds).
--   * match_results.group_key: that key as a stored generated column, so it is
--     backfilled for existing rows when this runs and can never drift. Indexed
--     with finished_at for "this group's games, newest first".
--   * get_stats(room_code, player_id, token): SECURITY DEFINER RPC, same token
--     check as every other RPC, returning the stats of the caller's current
--     group (the names now seated in their room).
--   * match_results is no longer readable by clients: the public read policy
--     and grant from 001 are dropped, so get_stats is the only way in.
--
-- Safe to re-run. If you ever re-run 001, run 004 again after it: 001 puts the
-- public read policy back.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Group key
-- ---------------------------------------------------------------------------

-- Immutable (required for a generated column): lower() and btrim() are, and
-- the sort uses the "C" collation so the order never depends on the locale.
create or replace function public.hanabi_group_key(p_names text[])
returns text language sql immutable parallel safe set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(k order by k collate "C"), '[]'::jsonb)::text
  from (select lower(btrim(n)) as k from unnest(p_names) as n) s;
$$;

alter table public.match_results
  add column if not exists group_key text
  generated always as (public.hanabi_group_key(player_names)) stored;

create index if not exists match_results_group_key_idx
  on public.match_results (group_key, finished_at desc);

-- ---------------------------------------------------------------------------
-- Lock the table: only get_stats reads it
-- ---------------------------------------------------------------------------

drop policy if exists match_results_public_read on public.match_results;
revoke all on public.match_results from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Stats figures for one group, optionally narrowed to one settings combination
-- (null filters mean "all games"). Internal helper, not callable by clients.
--
--   gamesPlayed, averageScore (2 dp), bestScore, perfectGames (score = max),
--   bombOuts (fuses ran out), currentStreak (most recent games in a row that
--   did not bomb out), recentScores (last 10, newest first).
-- ---------------------------------------------------------------------------

create or replace function public.hanabi_stats_figures(
  p_group_key text, p_max_clues int, p_errors int, p_suits int)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  with games as (
    select m.score, m.max_score, m.outcome, m.finished_at,
           row_number() over (order by m.finished_at desc, m.id desc) as rn
    from match_results m
    where m.group_key = p_group_key
      and (p_max_clues is null or (m.settings->>'maxClues')::int = p_max_clues)
      and (p_errors is null or (m.settings->>'errorsAllowed')::int = p_errors)
      and (p_suits is null or (m.settings->>'suits')::int = p_suits)
  )
  select jsonb_build_object(
    'gamesPlayed', (select count(*) from games),
    'averageScore', (select round(avg(score), 2) from games),
    'bestScore', (select max(score) from games),
    'perfectGames', (select count(*) from games where score >= max_score),
    'bombOuts', (select count(*) from games where outcome = 'lost'),
    'currentStreak', (
      select count(*) from games
      where rn < coalesce((select min(rn) from games where outcome = 'lost'), 9223372036854775807)),
    'recentScores', coalesce((
      select jsonb_agg(jsonb_build_object(
               'score', score, 'maxScore', max_score, 'outcome', outcome, 'finishedAt', finished_at)
             order by rn)
      from games where rn <= 10), '[]'::jsonb));
$$;

-- ---------------------------------------------------------------------------
-- RPC
-- ---------------------------------------------------------------------------

create or replace function public.get_stats(p_room_code text, p_player_id uuid, p_token text)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_room_id uuid;
  v_names text[];
  v_key text;
begin
  select a.room_id into v_room_id from hanabi_auth(p_room_code, p_player_id, p_token) a;
  select array_agg(p.name order by p.seat) into v_names from players p where p.room_id = v_room_id;
  v_key := hanabi_group_key(v_names);

  return jsonb_build_object(
    'players', to_jsonb(v_names),
    'overall', hanabi_stats_figures(v_key, null, null, null),
    'bySettings', coalesce((
      select jsonb_agg(
               hanabi_stats_figures(v_key, c.max_clues, c.errors, c.suits)
                 || jsonb_build_object(
                      'maxClues', c.max_clues, 'errorsAllowed', c.errors,
                      'suits', c.suits, 'maxScore', c.suits * 5)
               order by c.games desc, c.suits, c.max_clues desc, c.errors desc)
      from (
        select (m.settings->>'maxClues')::int as max_clues,
               (m.settings->>'errorsAllowed')::int as errors,
               (m.settings->>'suits')::int as suits,
               count(*) as games
        from match_results m
        where m.group_key = v_key
        group by 1, 2, 3
      ) c), '[]'::jsonb));
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

grant execute on function public.get_stats(text, uuid, text) to anon, authenticated;

revoke execute on function
  public.hanabi_group_key(text[]),
  public.hanabi_stats_figures(text, int, int, int)
from anon, authenticated, public;
