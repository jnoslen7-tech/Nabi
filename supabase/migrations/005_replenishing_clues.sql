-- ============================================================================
-- 005: "Replenishing Clues" house rule
--
-- Run AFTER 002. Safe to re-run: one `create or replace`, which keeps the
-- function's grants, and an idempotent revoke. No table or data is touched.
-- If you ever re-run 001 or 002, run 005 again after them: both put back a
-- hanabi_apply_action without this rule.
--
-- settings.replenishClues = true:
--   * a successful play recovers a clue token: 1 for a 1-4, 2 for a 5;
--   * discarding at the maximum is refused, even with allowDiscardAtMaxClues;
--   * recovery never goes past maxClues, and a misplay recovers nothing.
-- Absent or false (every room made before this): the rules are unchanged.
--
-- Mirrors applyAction in src/engine/game.ts; everything else in the function
-- is as in 002.
-- ============================================================================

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
  -- Absent in rooms made before this rule. Compared as JSON, so nothing but a real true turns it on.
  v_replenish boolean := coalesce(p_state->'settings'->'replenishClues' = 'true'::jsonb, false);
  v_recovered int;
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
       and (v_replenish or not (s->'settings'->>'allowDiscardAtMaxClues')::boolean)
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
        v_completed := (v_card->>'number')::int = 5;
        v_recovered := case when v_completed then 1 else 0 end
                     + case when v_replenish then 1 else 0 end;
        s := jsonb_set(s, '{clues}', to_jsonb(least(v_max_clues, v_clues + v_recovered)));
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

-- Stays uncallable by clients (restated so this file is correct on its own).
revoke execute on function public.hanabi_apply_action(jsonb, int, jsonb)
from anon, authenticated, public;
