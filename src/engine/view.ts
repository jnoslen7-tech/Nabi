import { deadStacks, getScore } from './game';
import type { Card, CardKnowledge, GameState, HiddenCard, LogEntry, PlayerView } from './types';

/**
 * Project the authoritative state down to exactly what one player may see.
 * The player's own card identities are stripped — only ids + accumulated clue
 * knowledge are included. This is the ONLY shape that should ever cross the
 * network to a client (the Supabase backend enforces the same projection
 * server-side).
 */
export function getPlayerView(state: GameState, playerIndex: number): PlayerView {
  const ownHand: HiddenCard[] = state.hands[playerIndex].map((card) => ({
    id: card.id,
    knowledge: structuredClone(state.knowledge[card.id]),
  }));

  const partnerHands: Record<number, Card[]> = {};
  const partnerKnowledge: Record<number, CardKnowledge> = {};
  for (let p = 0; p < state.settings.playerCount; p++) {
    if (p === playerIndex) continue;
    partnerHands[p] = structuredClone(state.hands[p]);
    for (const card of state.hands[p]) {
      partnerKnowledge[card.id] = structuredClone(state.knowledge[card.id]);
    }
  }

  return {
    playerIndex,
    settings: structuredClone(state.settings),
    deckCount: state.deck.length,
    ownHand,
    partnerHands,
    partnerKnowledge,
    stacks: structuredClone(state.stacks),
    deadStacks: deadStacks(state),
    discard: structuredClone(state.discard),
    clues: state.clues,
    errors: state.errors,
    currentPlayer: state.currentPlayer,
    turn: state.turn,
    finalTurnsRemaining: state.finalTurnsRemaining,
    status: state.status,
    score: getScore(state),
    log: redactLog(state.log, playerIndex),
    lastClue: state.lastClue ? structuredClone(state.lastClue) : null,
  };
}

/**
 * Draw log entries reveal which card id a player drew; the drawer must not be
 * able to cross-reference anything about their own draws beyond the id (which
 * is already visible in their hand), so draws are safe. Play/discard entries
 * reveal full card identity — fine, those cards are public once they leave a
 * hand. Nothing in the log leaks hidden info, so the engine-level log is the
 * same for everyone. (Clue-censoring for the indicators-off preference is a
 * DISPLAY choice, applied in the UI, so toggling the preference mid-game
 * behaves correctly without needing new data.)
 */
function redactLog(log: LogEntry[], _playerIndex: number): LogEntry[] {
  return structuredClone(log);
}

/**
 * The rulebook's six score bands on the 25-point scale: <=5, 6-10, 11-15,
 * 16-20, 21-24, 25. Scaled proportionally for 20 points (4 suits: <=4, 5-8,
 * 9-12, 13-16, 17-19, 20) and 30 points (6 suits: <=6, 7-12, 13-18, 19-24,
 * 25-29, 30). Returns 0 (lowest) to 5 (perfect).
 */
export function scoreBand(score: number, maxPossible: number): 0 | 1 | 2 | 3 | 4 | 5 {
  if (score >= maxPossible) return 5;
  // score <= max * k / 5, in integers (all three maxima are multiples of 5).
  for (const k of [1, 2, 3, 4] as const) {
    if (score * 5 <= maxPossible * k) return (k - 1) as 0 | 1 | 2 | 3;
  }
  return 4;
}

const SCORE_FLAVOR = [
  'A few sparks fizzled in the dark. The night is young; deal again.',
  'Some bright moments, and scattered applause from the riverbank.',
  'A respectable show. The crowd lingers, hoping for one more burst.',
  'A fine display. Faces glow all along the river.',
  'Dazzling! The sky is still humming after the last shell.',
  'Flawless. Every lantern lit, every stack complete, the crowd in silent awe.',
] as const;

/** Flavor line for the end screen, by rulebook band (see scoreBand). */
export function scoreFlavor(score: number, maxPossible: number): string {
  return SCORE_FLAVOR[scoreBand(score, maxPossible)];
}
