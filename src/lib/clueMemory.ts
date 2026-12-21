import { emptyKnowledge, learnClue, type CardKnowledge, type PlayerView } from '../engine';

/**
 * How long clues you received stay visible on your own cards and in the log.
 * A display choice only: the server always keeps the full knowledge.
 */
export type ClueMemory = 'always' | 'untilMove' | 'never';

type Seen = Pick<PlayerView, 'ownHand' | 'log' | 'playerIndex'>;

/**
 * Index of the first log entry whose clue to you is still shown. With
 * 'untilMove' that is everything after your last play, discard or clue.
 * Reordering your hand is not a move and is never logged, so it hides nothing.
 */
export function firstShownEntry(view: Seen, memory: ClueMemory): number {
  if (memory === 'always') return 0;
  if (memory === 'never') return view.log.length;
  for (let i = view.log.length - 1; i >= 0; i--) {
    const e = view.log[i];
    if ('actor' in e && e.actor === view.playerIndex && e.type !== 'draw') return i + 1;
  }
  return 0;
}

/** Per card in your hand, only what the clues still shown tell you. */
export function shownKnowledge(view: Seen, memory: ClueMemory): Map<number, CardKnowledge> {
  if (memory === 'always') return new Map(view.ownHand.map((c) => [c.id, c.knowledge]));
  // Your hand only changes on your own move, so every clue since then was
  // given to exactly the cards you hold now.
  const shown = new Map(view.ownHand.map((c) => [c.id, emptyKnowledge()]));
  for (const e of view.log.slice(firstShownEntry(view, memory))) {
    if (e.type !== 'clue' || e.target !== view.playerIndex) continue;
    for (const [id, knowledge] of shown) learnClue(knowledge, e.clue, e.cardIds.includes(id));
  }
  return shown;
}
