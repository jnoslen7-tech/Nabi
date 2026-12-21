import { createDeck, makeRng, shuffle } from './deck';
import {
  COPIES,
  HAND_SIZE,
  type CardNumber,
  suitsFor,
  type Card,
  type CardKnowledge,
  type Clue,
  type Color,
  type DrawSide,
  type GameAction,
  type GameSettings,
  type GameState,
  type LogEntry,
} from './types';

export class GameError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
    this.name = 'GameError';
  }
}

export function emptyKnowledge(): CardKnowledge {
  return { cluedColors: [], cluedNumber: null, notColors: [], notNumbers: [] };
}

/** Record on one card's knowledge that a clue did or did not touch it. */
export function learnClue(k: CardKnowledge, clue: Clue, touched: boolean): void {
  if (clue.kind === 'color') {
    const colors = touched ? k.cluedColors : k.notColors;
    if (!colors.includes(clue.color)) colors.push(clue.color);
  } else if (touched) {
    k.cluedNumber = clue.number;
  } else if (!k.notNumbers.includes(clue.number)) {
    k.notNumbers.push(clue.number);
  }
}

export function validateSettings(s: GameSettings): void {
  if (s.playerCount !== 2 && s.playerCount !== 3) throw new GameError('settings', 'Players must be 2 or 3');
  if (s.maxClues < 2 || s.maxClues > 10) throw new GameError('settings', 'Clue tokens must be 2–10');
  if (s.errorsAllowed < 0 || s.errorsAllowed > 4) throw new GameError('settings', 'Errors allowed must be 0–4');
  if (![4, 5, 6].includes(s.suits)) throw new GameError('settings', 'Suits must be 4, 5, or 6');
}

/** Deal a fresh game. Same seed + settings ⇒ same deal (used for tests; rematches use a new seed). */
export function createGame(settings: GameSettings, seed: number = Date.now() >>> 0): GameState {
  validateSettings(settings);
  const rng = makeRng(seed);
  // Ids are assigned AFTER the shuffle (id = position in the shuffled deck), so
  // an id carries no information about the card's color or number. Players
  // receive their own cards as { id, knowledge }; ids assigned in
  // construction order would let them decode their hand.
  const deck = shuffle(createDeck(settings.suits), rng).map((card, i) => ({ ...card, id: i }));

  const hands: Card[][] = [];
  for (let p = 0; p < settings.playerCount; p++) {
    hands.push(deck.splice(deck.length - HAND_SIZE, HAND_SIZE).reverse());
  }

  const stacks: Partial<Record<Color, number>> = {};
  for (const color of suitsFor(settings.suits)) stacks[color] = 0;

  const knowledge: Record<number, CardKnowledge> = {};
  for (const card of [...deck, ...hands.flat()]) knowledge[card.id] = emptyKnowledge();

  return {
    settings,
    deck,
    hands,
    stacks,
    discard: [],
    clues: settings.maxClues,
    errors: 0,
    currentPlayer: 0,
    turn: 1,
    finalTurnsRemaining: null,
    status: 'playing',
    knowledge,
    log: [],
    lastClue: null,
  };
}

/** Colors that may be named in a clue: the suits in play, minus rainbow (never named directly). */
export function clueColors(suits: 4 | 5 | 6): Color[] {
  return suitsFor(suits).filter((c) => c !== 'rainbow');
}

/**
 * Validate a clue payload from a client and return it in canonical form
 * (no extra fields). Rejects colors not in play, `rainbow`, and numbers
 * outside 1–5: naming "rainbow" (or a made-up color, which only rainbow
 * cards would match) would single out rainbow cards, which the rules forbid.
 */
function parseClue(raw: unknown, suits: 4 | 5 | 6): Clue {
  const clue = raw as Partial<Record<'kind' | 'color' | 'number', unknown>> | null;
  if (clue && typeof clue === 'object') {
    if (clue.kind === 'color' && clueColors(suits).includes(clue.color as Color)) {
      return { kind: 'color', color: clue.color as Exclude<Color, 'rainbow'> };
    }
    if (clue.kind === 'number' && [1, 2, 3, 4, 5].includes(clue.number as number)) {
      return { kind: 'number', number: clue.number as CardNumber };
    }
  }
  throw new GameError('bad_clue', 'Invalid clue');
}

/** Does this card match the given clue? Rainbow matches every COLOR clue; numbers match normally. */
export function clueMatches(card: Card, clue: Clue): boolean {
  if (clue.kind === 'number') return card.number === clue.number;
  return card.color === clue.color || card.color === 'rainbow';
}

export function getScore(state: Pick<GameState, 'stacks'>): number {
  return Object.values(state.stacks).reduce((sum, h) => sum + (h ?? 0), 0);
}

export function maxScore(settings: GameSettings): number {
  return settings.suits * 5;
}

/**
 * Colors whose stack can never be completed because a needed card is fully discarded.
 * A stack is dead if the NEXT needed rank has all copies in the discard pile.
 */
export function deadStacks(state: Pick<GameState, 'stacks' | 'discard' | 'settings'>): Color[] {
  const dead: Color[] = [];
  for (const color of suitsFor(state.settings.suits)) {
    const height = state.stacks[color] ?? 0;
    if (height >= 5) continue;
    const needed = (height + 1) as 1 | 2 | 3 | 4 | 5;
    const discarded = state.discard.filter((c) => c.color === color && c.number === needed).length;
    if (discarded >= COPIES[needed]) dead.push(color);
  }
  return dead;
}

/** Highest score still reachable given what's been discarded. */
export function maxReachableScore(state: Pick<GameState, 'stacks' | 'discard' | 'settings'>): number {
  let total = 0;
  for (const color of suitsFor(state.settings.suits)) {
    let height = state.stacks[color] ?? 0;
    for (let n = height + 1; n <= 5; n++) {
      const discarded = state.discard.filter((c) => c.color === color && c.number === n).length;
      if (discarded >= COPIES[n as 1 | 2 | 3 | 4 | 5]) break;
      height = n;
    }
    total += height;
  }
  return total;
}

function findInHand(state: GameState, player: number, cardId: number): number {
  const idx = state.hands[player].findIndex((c) => c.id === cardId);
  if (idx === -1) throw new GameError('not_in_hand', 'That card is not in your hand');
  return idx;
}

/** Whether the clue tokens allow a discard. Replenishing Clues overrides the discard-at-max house rule. */
export function canDiscard(settings: GameSettings, clues: number): boolean {
  return clues < settings.maxClues || (settings.allowDiscardAtMaxClues && !settings.replenishClues);
}

/** Draw a replacement into the player's hand on their preferred side. Mutates the (cloned) state. */
function draw(state: GameState, player: number, side: DrawSide): void {
  if (state.deck.length === 0) return;
  const card = state.deck.pop()!;
  if (side === 'left') state.hands[player].unshift(card);
  else state.hands[player].push(card);
  state.log.push({ type: 'draw', turn: state.turn, actor: player, cardId: card.id });
  if (state.deck.length === 0) {
    // Last card drawn: everyone, including this player, gets one final turn.
    // +1 because endTurn decrements at the end of the current (drawing) turn.
    state.finalTurnsRemaining = state.settings.playerCount + 1;
  }
}

function endTurn(state: GameState): void {
  if (state.status !== 'playing') {
    state.log.push({ type: 'gameEnd', turn: state.turn, outcome: state.status, score: getScore(state) });
    return;
  }
  if (state.finalTurnsRemaining !== null) {
    state.finalTurnsRemaining -= 1;
    if (state.finalTurnsRemaining <= 0) {
      state.status = 'finished';
      state.log.push({ type: 'gameEnd', turn: state.turn, outcome: 'finished', score: getScore(state) });
      return;
    }
  }
  state.turn += 1;
  state.currentPlayer = (state.currentPlayer + 1) % state.settings.playerCount;
}

/**
 * Apply a turn action. Pure: returns a new state, never mutates the input.
 * Throws GameError for any illegal move (wrong turn, empty clue, no tokens, ...),
 * which is also how duplicate/out-of-turn submissions are rejected server-side.
 */
export function applyAction(prev: GameState, player: number, action: GameAction): GameState {
  if (!action || typeof action !== 'object') throw new GameError('bad_action', 'Unknown action');
  if (prev.status !== 'playing') throw new GameError('game_over', 'The game is over');
  if (player !== prev.currentPlayer) throw new GameError('not_your_turn', 'It is not your turn');

  const state: GameState = structuredClone(prev);

  switch (action.type) {
    case 'clue': {
      if (state.clues <= 0) throw new GameError('no_clues', 'No clue tokens left');
      const target = action.targetPlayer;
      // Strict integer check: a string like "1" would index hands[] yet slip past the self-clue test.
      if (!Number.isInteger(target) || target < 0 || target >= state.settings.playerCount) {
        throw new GameError('bad_target', 'No such player');
      }
      if (target === player) throw new GameError('self_clue', 'You cannot clue yourself');
      const clue = parseClue(action.clue, state.settings.suits);
      const targetHand = state.hands[target];

      const matched = targetHand.filter((c) => clueMatches(c, clue));
      if (matched.length === 0) throw new GameError('empty_clue', 'Clues must match at least one card');

      state.clues -= 1;
      for (const card of targetHand) learnClue(state.knowledge[card.id], clue, clueMatches(card, clue));

      const entry: Extract<LogEntry, { type: 'clue' }> = {
        type: 'clue',
        turn: state.turn,
        actor: player,
        target,
        clue,
        positions: targetHand.map((c, i) => (clueMatches(c, clue) ? i : -1)).filter((i) => i >= 0),
        cardIds: matched.map((c) => c.id),
      };
      state.log.push(entry);
      state.lastClue = entry;
      break;
    }

    case 'discard': {
      if (!canDiscard(state.settings, state.clues)) {
        throw new GameError('max_clues', 'Cannot discard at maximum clue tokens');
      }
      const idx = findInHand(state, player, action.cardId);
      const [card] = state.hands[player].splice(idx, 1);
      state.discard.push(card);
      state.clues = Math.min(state.settings.maxClues, state.clues + 1);
      state.log.push({ type: 'discard', turn: state.turn, actor: player, card });
      draw(state, player, action.drawSide ?? 'right');
      break;
    }

    case 'play': {
      const idx = findInHand(state, player, action.cardId);
      const [card] = state.hands[player].splice(idx, 1);
      const height = state.stacks[card.color] ?? 0;
      const success = card.number === height + 1;
      const completedStack = success && card.number === 5;

      if (success) {
        state.stacks[card.color] = card.number;
        const recovered = (completedStack ? 1 : 0) + (state.settings.replenishClues ? 1 : 0);
        state.clues = Math.min(state.settings.maxClues, state.clues + recovered);
        if (getScore(state) === maxScore(state.settings)) {
          state.status = 'won';
        }
      } else {
        state.discard.push(card);
        state.errors += 1;
        if (state.errors > state.settings.errorsAllowed) {
          state.status = 'lost';
        }
      }

      state.log.push({ type: 'play', turn: state.turn, actor: player, card, success, completedStack });
      if (state.status === 'playing') draw(state, player, action.drawSide ?? 'right');
      break;
    }

    default:
      throw new GameError('bad_action', 'Unknown action');
  }

  endTurn(state);
  return state;
}

/**
 * Reorder a player's own hand. FREE — not a turn action, allowed any time while the
 * game is running, even off-turn. `order` must be a permutation of the player's card ids.
 */
export function reorderHand(prev: GameState, player: number, order: number[]): GameState {
  if (prev.status !== 'playing') throw new GameError('game_over', 'The game is over');
  const hand = prev.hands[player];
  if (!hand) throw new GameError('bad_player', 'No such player');
  const ids = new Set(hand.map((c) => c.id));
  if (!Array.isArray(order) || order.length !== hand.length || !order.every((id) => ids.has(id)) || new Set(order).size !== order.length) {
    throw new GameError('bad_order', 'Order must be a permutation of your hand');
  }
  const state = structuredClone(prev);
  const byId = new Map(state.hands[player].map((c) => [c.id, c]));
  state.hands[player] = order.map((id) => byId.get(id)!);
  return state;
}
