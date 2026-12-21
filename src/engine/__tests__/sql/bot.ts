import { clueMatches } from '../../game';
import { COPIES, suitsFor, type Card, type CardNumber, type Clue, type Color, type GameState } from '../../types';

/**
 * A step the parity harness feeds to both engines. Actions are typed loosely
 * (`unknown`) on purpose: the bot also sends malformed payloads, exactly as a
 * hostile client could over the RPC API.
 */
export type Step =
  | { kind: 'action'; player: number; action: unknown; label: string; illegal?: true }
  | { kind: 'reorder'; player: number; order: unknown; label: string; illegal?: true };

type Rng = () => number;

const pick = <T>(rng: Rng, items: readonly T[]): T => items[Math.floor(rng() * items.length)];

function shuffled<T>(rng: Rng, items: readonly T[]): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function drawSide(rng: Rng): { drawSide?: 'left' | 'right' } {
  const r = rng();
  return r < 0.33 ? {} : r < 0.66 ? { drawSide: 'left' } : { drawSide: 'right' };
}

/** Clue colors are the suits in play, minus rainbow (rainbow is never named in a clue). */
function clueColors(state: GameState): Exclude<Color, 'rainbow'>[] {
  return suitsFor(state.settings.suits).filter((c) => c !== 'rainbow') as Exclude<Color, 'rainbow'>[];
}

function allClues(state: GameState): Clue[] {
  return [
    ...clueColors(state).map((color) => ({ kind: 'color', color }) as Clue),
    ...([1, 2, 3, 4, 5] as CardNumber[]).map((number) => ({ kind: 'number', number }) as Clue),
  ];
}

/** Clues that match at least one card. Ignores tokens, so callers check `state.clues`. */
function legalClues(state: GameState, player: number): Array<{ target: number; clue: Clue }> {
  const out: Array<{ target: number; clue: Clue }> = [];
  for (let t = 0; t < state.settings.playerCount; t++) {
    if (t === player) continue;
    for (const clue of allClues(state)) {
      if (state.hands[t].some((c) => clueMatches(c, clue))) out.push({ target: t, clue });
    }
  }
  return out;
}

function isPlayable(state: GameState, card: Card): boolean {
  return card.number === (state.stacks[card.color] ?? 0) + 1;
}

/** Written out here, not imported, so the bot doesn't inherit a mistake in the engine's own check. */
function discardAllowed({ clues, settings }: GameState): boolean {
  if (clues < settings.maxClues) return true;
  return settings.replenishClues ? false : settings.allowDiscardAtMaxClues;
}

/** Cards still needed and not yet gone: how many copies remain outside the discard pile. */
function copiesLeft(state: GameState, card: Card): number {
  const gone = state.discard.filter((c) => c.color === card.color && c.number === card.number).length;
  return COPIES[card.number] - gone;
}

/** A "smart" discard: already-played trash first, then a card with a spare copy, never a 5 if avoidable. */
function safestDiscard(state: GameState, hand: Card[]): Card {
  const trash = hand.find((c) => c.number <= (state.stacks[c.color] ?? 0));
  if (trash) return trash;
  const spare = hand.filter((c) => copiesLeft(state, c) > 1).sort((a, b) => b.number - a.number)[0];
  if (spare) return spare;
  return [...hand].sort((a, b) => b.number - a.number)[hand.length - 1] ?? hand[0];
}

/**
 * Seeded bot. It peeks at the full state (it is a test harness, not a player),
 * so `skill` controls how often it makes a sensible move: high skill finishes
 * stacks and reaches wins and deck-out endings, low skill misplays and loses.
 */
export class Bot {
  /** Illegal moves are taken in rotation, not at random, so every kind is exercised. */
  private illegalCursor = 0;
  private reorderCursor = 0;

  constructor(
    private rng: Rng,
    private skill: number,
    /** Where this game starts in the rotation of illegal moves (pass the game's seed). */
    rotation: number,
  ) {
    this.illegalCursor = rotation;
    this.reorderCursor = rotation;
  }

  /** Zero or more free reorders, then one turn action (sometimes illegal). */
  nextSteps(state: GameState): Step[] {
    const steps: Step[] = [];
    if (this.rng() < 0.2) steps.push(this.reorder(state));
    if (this.rng() < 0.05) steps.push(this.illegalReorder(state));
    if (this.rng() < 0.15) steps.push(this.illegalAction(state));
    steps.push(...this.conditionalIllegal(state));
    steps.push(this.legalAction(state));
    return steps;
  }

  reorder(state: GameState): Step {
    const player = Math.floor(this.rng() * state.settings.playerCount);
    const order = shuffled(this.rng, state.hands[player].map((c) => c.id));
    return { kind: 'reorder', player, order, label: 'reorder' };
  }

  illegalReorder(state: GameState): Step {
    const player = Math.floor(this.rng() * state.settings.playerCount);
    const ids = state.hands[player].map((c) => c.id);
    const other = state.hands[(player + 1) % state.settings.playerCount][0].id;
    const options: Array<[string, unknown]> = [
      ['reorder: too short', ids.slice(1)],
      ['reorder: duplicate id', [ids[0], ...ids.slice(0, -1)]],
      ['reorder: foreign card', [other, ...ids.slice(1)]],
      ['reorder: string id', [String(ids[0]), ...ids.slice(1)]],
      ['reorder: string id aliasing a numeric id', [String(ids[0]), ...ids.slice(0, -1)]],
      ['reorder: not an array', { 0: ids[0] }],
    ];
    const [label, order] = options[this.reorderCursor++ % options.length];
    return { kind: 'reorder', player, order, label, illegal: true };
  }

  /** Rules that are only broken in certain states (no tokens, max tokens): try them whenever they apply. */
  conditionalIllegal(state: GameState): Step[] {
    const p = state.currentPlayer;
    const other = (p + 1) % state.settings.playerCount;
    const out: Step[] = [];
    if (state.clues === 0 && this.rng() < 0.5) {
      const clue = legalClues(state, p)[0]?.clue ?? { kind: 'number', number: 1 };
      out.push({ kind: 'action', player: p, label: 'clue at 0 tokens', illegal: true, action: { type: 'clue', targetPlayer: other, clue } });
    }
    if (!discardAllowed(state) && this.rng() < 0.5) {
      out.push({ kind: 'action', player: p, label: 'discard at max clues', illegal: true, action: { type: 'discard', cardId: state.hands[p][0].id } });
    }
    return out;
  }

  legalAction(state: GameState): Step {
    const p = state.currentPlayer;
    const hand = state.hands[p];
    const canDiscard = discardAllowed(state);
    const clues = state.clues > 0 ? legalClues(state, p) : [];
    const playable = hand.filter((c) => isPlayable(state, c));

    const smart = this.rng() < this.skill;
    if (smart && playable.length > 0) {
      return { kind: 'action', player: p, label: 'play (playable)', action: { type: 'play', cardId: pick(this.rng, playable).id, ...drawSide(this.rng) } };
    }

    const roll = this.rng();
    if (clues.length > 0 && (roll < 0.45 || (!canDiscard && !smart))) {
      const { target, clue } = pick(this.rng, clues);
      return { kind: 'action', player: p, label: 'clue', action: { type: 'clue', targetPlayer: target, clue } };
    }
    if (canDiscard && (roll < 0.9 || smart)) {
      const card = smart ? safestDiscard(state, hand) : pick(this.rng, hand);
      return { kind: 'action', player: p, label: 'discard', action: { type: 'discard', cardId: card.id, ...drawSide(this.rng) } };
    }
    // Blind play: frequently a misplay.
    return { kind: 'action', player: p, label: 'play (blind)', action: { type: 'play', cardId: pick(this.rng, hand).id, ...drawSide(this.rng) } };
  }

  illegalAction(state: GameState): Step {
    const n = state.settings.playerCount;
    const p = state.currentPlayer;
    const other = (p + 1) % n;
    const act = (label: string, action: unknown, player = p): Step => ({ kind: 'action', player, action, label, illegal: true });
    const options: Array<() => Step> = [
      () => act('wrong turn', { type: 'play', cardId: state.hands[other][0].id }, other),
      () => act('self clue', { type: 'clue', targetPlayer: p, clue: { kind: 'number', number: 1 } }),
      () => {
        const missing = allClues(state).find((c) => !state.hands[other].some((card) => clueMatches(card, c)));
        return act('empty clue', { type: 'clue', targetPlayer: other, clue: missing ?? { kind: 'number', number: 9 } });
      },
      () => act('play card not in hand', { type: 'play', cardId: state.hands[other][0].id }),
      () => act('discard card not in hand', { type: 'discard', cardId: 9999 }),
      () => act('clue negative target', { type: 'clue', targetPlayer: -1, clue: { kind: 'number', number: 1 } }),
      () => act('clue out-of-range target', { type: 'clue', targetPlayer: n, clue: { kind: 'number', number: 1 } }),
      () => act('clue fractional target', { type: 'clue', targetPlayer: other + 0.5, clue: { kind: 'number', number: 1 } }),
      () => act('clue string target', { type: 'clue', targetPlayer: String(p), clue: { kind: 'number', number: 1 } }),
      () => act('clue color rainbow', { type: 'clue', targetPlayer: other, clue: { kind: 'color', color: 'rainbow' } }),
      () => act('clue unknown color', { type: 'clue', targetPlayer: other, clue: { kind: 'color', color: 'purple' } }),
      () => act('clue number 0', { type: 'clue', targetPlayer: other, clue: { kind: 'number', number: 0 } }),
      () => act('clue bad kind', { type: 'clue', targetPlayer: other, clue: { kind: 'suit', color: 'red' } }),
      () => act('play string card id', { type: 'play', cardId: String(state.hands[p][0].id) }),
      () => act('unknown action', { type: 'pass' }),
      () => act('action not an object', null),
    ];
    return options[this.illegalCursor++ % options.length]();
  }
}
