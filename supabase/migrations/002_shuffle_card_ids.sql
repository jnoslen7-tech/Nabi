-- ============================================================================
-- 002 — card ids carry no card identity, plus engine parity fixes
--
-- Run AFTER 001_init.sql. Safe to re-run: every statement is
-- `create or replace` (which keeps each function's existing grants) and the
-- revoke at the end is idempotent.
--
-- 1. hanabi_new_game: ids are now assigned AFTER the shuffle (id = position in
--    the shuffled deck). In 001 they were assigned in color/number order, so
--    the ids a player receives for their own face-down cards decoded them
--    (with 5 suits, ids 0-2 were always red 1s, id 9 the red 5, ...).
--    The shuffle now also uses gen_random_uuid() (strong randomness) instead
--    of random(), whose state is shared with room-code generation.
--
-- 2. hanabi_apply_action, found by the TS/SQL parity suite
--    (src/engine/__tests__/sql/):
--    - targetPlayer must be an integer seat in range. In 001 a negative value
--      indexed from the end of the hands array (jsonb `->` semantics), so a
--      player could clue THEMSELVES, and could probe their own hand for free
--      via the "Clues must match at least one card" error.
--    - clues are validated and stored canonically: the color must be in play
--      and not rainbow, the number 1-5. In 001 naming "rainbow" or a made-up
--      color singled out rainbow cards; an unknown clue kind nulled the state.
--    - cardId must be a JSON number (001 cast strings like "16").
--    - finalTurnsRemaining ends at 0 when the game finishes (001 left 1).
--
-- 3. hanabi_reorder: ids are compared as JSON values, not cast to int. In 001
--    ["8", 8, ...] passed the distinctness check and DUPLICATED card 8 while
--    dropping another card from the hand. A non-array order now gets the
--    normal error message.
--
-- 4. rematch: only allowed once the game has ended. In 001 a host could call
--    it from the lobby after a new player joined, dealing a game without a
--    seat for that player, who then saw every hand face up.
-- ============================================================================

create or replace function public.hanabi_new_game(p_settings jsonb)
returns jsonb language plpgsql volatile as $$
declare
  v_cards jsonb := '[]';
  v_shuffled jsonb;
  v_hands jsonb := '[]';
  v_hand jsonb;
  v_stacks jsonb := '{}';
  v_knowledge jsonb := '{}';
  v_len int;
  v_color text;
  v_number int;
  v_copy int;
  p int;
  i int;
begin
  perform hanabi_validate_settings(p_settings);

  foreach v_color in array hanabi_suits((p_settings->>'suits')::int) loop
    for v_number in 1..5 loop
      for v_copy in 1..hanabi_copies(v_number) loop
        v_cards := v_cards || jsonb_build_array(
          jsonb_build_object('color', v_color, 'number', v_number));
      end loop;
    end loop;
    v_stacks := v_stacks || jsonb_build_object(v_color, 0);
  end loop;

  -- Shuffle first, THEN assign ids: id = position in the shuffled deck, so an
  -- id says nothing about the card's color or number.
  select jsonb_agg(c.card || jsonb_build_object('id', c.pos - 1) order by c.pos)
  into v_shuffled
  from (
    select e.value as card, row_number() over (order by gen_random_uuid()) as pos
    from jsonb_array_elements(v_cards) e
  ) c;

  for i in 0..(jsonb_array_length(v_shuffled) - 1) loop
    v_knowledge := v_knowledge || jsonb_build_object(i::text, jsonb_build_object(
      'cluedColors', '[]'::jsonb, 'cluedNumber', null,
      'notColors', '[]'::jsonb, 'notNumbers', '[]'::jsonb));
  end loop;

  -- Deal from the end of the deck, exactly as createGame does.
  for p in 1..(p_settings->>'playerCount')::int loop
    v_hand := '[]';
    for i in 1..5 loop
      v_len := jsonb_array_length(v_shuffled);
      v_hand := v_hand || jsonb_build_array(v_shuffled->(v_len - 1));
      v_shuffled := v_shuffled - (v_len - 1);
    end loop;
    v_hands := v_hands || jsonb_build_array(v_hand);
  end loop;

  return jsonb_build_object(
    'settings', p_settings,
    'deck', v_shuffled,
    'hands', v_hands,
    'stacks', v_stacks,
    'discard', '[]'::jsonb,
    'clues', (p_settings->>'maxClues')::int,
    'errors', 0,
    'currentPlayer', 0,
    'turn', 1,
    'finalTurnsRemaining', null,
    'status', 'playing',
    'knowledge', v_knowledge,
    'log', '[]'::jsonb,
    'lastClue', null);
end;
$$;

-- Apply one turn action. Raises an exception (rolling back everything) for
-- any illegal move — including out-of-turn and duplicate submissions.
-- Check order and messages mirror applyAction in src/engine/game.ts.
create or replace function public.hanabi_apply_action(p_state jsonb, p_player int, p_action jsonb)
returns jsonb language plpgsql volatile as $$
declare
  s jsonb := p_state;
  v_type text;
  v_turn int := (p_state->>'turn')::int;
  v_clues int := (p_state->>'clues')::int;
  v_max_clues int := (p_state->'settings'->>'maxClues')::int;
  v_player_count int := (p_state->'settings'->>'playerCount')::int;
  v_suits int := (p_state->'settings'->>'suits')::int;
  v_draw_side text;
  v_target_json jsonb;
  v_target int;
  v_clue jsonb;
  v_hand jsonb;
  v_card jsonb;
  v_card_id int;
  v_idx int;
  v_k jsonb;
  v_matched_ids jsonb := '[]';
  v_positions jsonb := '[]';
  v_entry jsonb;
  v_height int;
  v_success boolean;
  v_completed boolean := false;
  v_errors int;
  v_final int;
  v_status text;
  i int;
begin
  if p_action is null or jsonb_typeof(p_action) <> 'object' then
    raise exception 'Unknown action';
  end if;
  v_type := p_action->>'type';
  v_draw_side := coalesce(p_action->>'drawSide', 'right');

  if s->>'status' <> 'playing' then
    raise exception 'The game is over';
  end if;
  if (s->>'currentPlayer')::int <> p_player then
    raise exception 'It is not your turn';
  end if;

  if v_type = 'clue' then
    if v_clues <= 0 then
      raise exception 'No clue tokens left';
    end if;

    -- Seat must be an integer in range. (jsonb `->` with a negative index
    -- counts from the END, so without this, -1 meant "the last seat".)
    v_target_json := p_action->'targetPlayer';
    if v_target_json is null
       or jsonb_typeof(v_target_json) <> 'number'
       or v_target_json::numeric <> trunc(v_target_json::numeric)
       or v_target_json::numeric < 0
       or v_target_json::numeric >= v_player_count then
      raise exception 'No such player';
    end if;
    v_target := v_target_json::numeric::int;
    if v_target = p_player then
      raise exception 'You cannot clue yourself';
    end if;

    -- Canonical clue: a color in play (never rainbow) or a number 1-5.
    v_clue := p_action->'clue';
    if jsonb_typeof(v_clue) = 'object'
       and v_clue->>'kind' = 'color'
       and jsonb_typeof(v_clue->'color') = 'string'
       and v_clue->>'color' <> 'rainbow'
       and v_clue->>'color' = any (hanabi_suits(v_suits)) then
      v_clue := jsonb_build_object('kind', 'color', 'color', v_clue->'color');
    elsif jsonb_typeof(v_clue) = 'object'
       and v_clue->>'kind' = 'number'
       and jsonb_typeof(v_clue->'number') = 'number'
       and (v_clue->'number')::numeric in (1, 2, 3, 4, 5) then
      v_clue := jsonb_build_object('kind', 'number', 'number', (v_clue->'number')::numeric::int);
    else
      raise exception 'Invalid clue';
    end if;

    v_hand := s->'hands'->v_target;
    for i in 0..(jsonb_array_length(v_hand) - 1) loop
      v_card := v_hand->i;
      v_card_id := (v_card->>'id')::int;
      v_k := s->'knowledge'->(v_card_id::text);
      if hanabi_clue_matches(v_card, v_clue) then
        v_matched_ids := v_matched_ids || to_jsonb(v_card_id);
        v_positions := v_positions || to_jsonb(i);
        if v_clue->>'kind' = 'color' then
          if not (v_k->'cluedColors') ? (v_clue->>'color') then
            v_k := jsonb_set(v_k, '{cluedColors}', (v_k->'cluedColors') || to_jsonb(v_clue->>'color'));
          end if;
        else
          v_k := jsonb_set(v_k, '{cluedNumber}', v_clue->'number');
        end if;
      else
        if v_clue->>'kind' = 'color' then
          if not (v_k->'notColors') ? (v_clue->>'color') then
            v_k := jsonb_set(v_k, '{notColors}', (v_k->'notColors') || to_jsonb(v_clue->>'color'));
          end if;
        else
          if not exists (
            select 1 from jsonb_array_elements(v_k->'notNumbers') e
            where e.value = v_clue->'number'
          ) then
            v_k := jsonb_set(v_k, '{notNumbers}', (v_k->'notNumbers') || (v_clue->'number'));
          end if;
        end if;
      end if;
      s := jsonb_set(s, array['knowledge', v_card_id::text], v_k);
    end loop;

    if jsonb_array_length(v_matched_ids) = 0 then
      raise exception 'Clues must match at least one card';
    end if;

    s := jsonb_set(s, '{clues}', to_jsonb(v_clues - 1));
    v_entry := jsonb_build_object(
      'type', 'clue', 'turn', v_turn, 'actor', p_player, 'target', v_target,
      'clue', v_clue, 'positions', v_positions, 'cardIds', v_matched_ids);
    s := jsonb_set(s, '{log}', (s->'log') || jsonb_build_array(v_entry));
    s := jsonb_set(s, '{lastClue}', v_entry);

  elsif v_type = 'discard' or v_type = 'play' then
    if v_type = 'discard'
       and not (s->'settings'->>'allowDiscardAtMaxClues')::boolean
       and v_clues >= v_max_clues then
      raise exception 'Cannot discard at maximum clue tokens';
    end if;
    -- Compare ids as JSON values (a string "16" is not card 16).
    v_hand := s->'hands'->p_player;
    v_idx := -1;
    for i in 0..(jsonb_array_length(v_hand) - 1) loop
      if v_hand->i->'id' = p_action->'cardId' then
        v_idx := i;
        exit;
      end if;
    end loop;
    if v_idx = -1 then
      raise exception 'That card is not in your hand';
    end if;
    v_card := v_hand->v_idx;
    s := jsonb_set(s, array['hands', p_player::text], v_hand - v_idx);

    if v_type = 'discard' then
      s := jsonb_set(s, '{discard}', (s->'discard') || jsonb_build_array(v_card));
      s := jsonb_set(s, '{clues}', to_jsonb(least(v_max_clues, v_clues + 1)));
      s := jsonb_set(s, '{log}', (s->'log') || jsonb_build_array(jsonb_build_object(
        'type', 'discard', 'turn', v_turn, 'actor', p_player, 'card', v_card)));
      s := hanabi_draw(s, p_player, v_draw_side);
    else
      v_height := coalesce((s->'stacks'->>(v_card->>'color'))::int, 0);
      v_success := (v_card->>'number')::int = v_height + 1;

      if v_success then
        s := jsonb_set(s, array['stacks', v_card->>'color'], v_card->'number');
        if (v_card->>'number')::int = 5 then
          v_completed := true;
          s := jsonb_set(s, '{clues}', to_jsonb(least(v_max_clues, (s->>'clues')::int + 1)));
        end if;
        if hanabi_score(s) = v_suits * 5 then
          s := jsonb_set(s, '{status}', '"won"');
        end if;
      else
        s := jsonb_set(s, '{discard}', (s->'discard') || jsonb_build_array(v_card));
        v_errors := (s->>'errors')::int + 1;
        s := jsonb_set(s, '{errors}', to_jsonb(v_errors));
        if v_errors > (s->'settings'->>'errorsAllowed')::int then
          s := jsonb_set(s, '{status}', '"lost"');
        end if;
      end if;

      s := jsonb_set(s, '{log}', (s->'log') || jsonb_build_array(jsonb_build_object(
        'type', 'play', 'turn', v_turn, 'actor', p_player, 'card', v_card,
        'success', v_success, 'completedStack', v_completed)));
      if s->>'status' = 'playing' then
        s := hanabi_draw(s, p_player, v_draw_side);
      end if;
    end if;

  else
    raise exception 'Unknown action';
  end if;

  -- End-of-turn bookkeeping (mirrors endTurn in src/engine/game.ts).
  v_status := s->>'status';
  if v_status <> 'playing' then
    s := jsonb_set(s, '{log}', (s->'log') || jsonb_build_array(jsonb_build_object(
      'type', 'gameEnd', 'turn', v_turn, 'outcome', v_status, 'score', hanabi_score(s))));
    return s;
  end if;
  if s->'finalTurnsRemaining' <> 'null'::jsonb then
    v_final := (s->>'finalTurnsRemaining')::int - 1;
    s := jsonb_set(s, '{finalTurnsRemaining}', to_jsonb(v_final));
    if v_final <= 0 then
      s := jsonb_set(s, '{status}', '"finished"');
      s := jsonb_set(s, '{log}', (s->'log') || jsonb_build_array(jsonb_build_object(
        'type', 'gameEnd', 'turn', v_turn, 'outcome', 'finished', 'score', hanabi_score(s))));
      return s;
    end if;
  end if;
  s := jsonb_set(s, '{turn}', to_jsonb(v_turn + 1));
  s := jsonb_set(s, '{currentPlayer}', to_jsonb(((s->>'currentPlayer')::int + 1) % v_player_count));
  return s;
end;
$$;

-- Free hand reorder (not a turn action). p_order must be a permutation of the
-- player's current card ids, compared as JSON values (no casting).
create or replace function public.hanabi_reorder(p_state jsonb, p_player int, p_order jsonb)
returns jsonb language plpgsql immutable as $$
declare
  v_hand jsonb := p_state->'hands'->p_player;
  v_new jsonb := '[]';
  v_found boolean;
  i int;
  j int;
begin
  if p_state->>'status' <> 'playing' then
    raise exception 'The game is over';
  end if;
  if v_hand is null then
    raise exception 'No such player';
  end if;
  if p_order is null
     or jsonb_typeof(p_order) <> 'array'
     or jsonb_array_length(p_order) <> jsonb_array_length(v_hand)
     or (select count(distinct e.value) from jsonb_array_elements(p_order) e)
        <> jsonb_array_length(p_order) then
    raise exception 'Order must be a permutation of your hand';
  end if;
  for i in 0..(jsonb_array_length(p_order) - 1) loop
    v_found := false;
    for j in 0..(jsonb_array_length(v_hand) - 1) loop
      if v_hand->j->'id' = p_order->i then
        v_new := v_new || jsonb_build_array(v_hand->j);
        v_found := true;
        exit;
      end if;
    end loop;
    if not v_found then
      raise exception 'Order must be a permutation of your hand';
    end if;
  end loop;
  return jsonb_set(p_state, array['hands', p_player::text], v_new);
end;
$$;

-- Rematch only from the end screen: same settings, same seats, fresh deal.
create or replace function public.rematch(p_room_code text, p_player_id uuid, p_token text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_room_id uuid;
  v_settings jsonb;
begin
  select a.room_id into v_room_id from hanabi_auth(p_room_code, p_player_id, p_token) a;
  perform 1 from rooms where id = v_room_id for update;
  if not exists (select 1 from rooms where id = v_room_id and host_player_id = p_player_id) then
    raise exception 'Only the host can do that';
  end if;
  if not exists (select 1 from rooms where id = v_room_id and phase = 'ended') then
    raise exception 'Rematch is only available after a game ends';
  end if;
  select settings into v_settings from rooms where id = v_room_id;
  insert into games (room_id, state) values (v_room_id, hanabi_new_game(v_settings))
    on conflict (room_id) do update set state = excluded.state, updated_at = now();
  update rooms set phase = 'playing' where id = v_room_id;
  perform hanabi_bump(v_room_id);
end;
$$;

-- Internal helpers stay uncallable by clients (create or replace keeps the
-- grants from 001; restated so this file is correct on its own).
revoke execute on function
  public.hanabi_new_game(jsonb),
  public.hanabi_apply_action(jsonb, int, jsonb),
  public.hanabi_reorder(jsonb, int, jsonb)
from anon, authenticated, public;
