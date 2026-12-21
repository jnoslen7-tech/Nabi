import { describe, expect, it } from 'vitest';
import {
  applyAction,
  createGame,
  DEFAULT_SETTINGS,
  emptyKnowledge,
  getPlayerView,
  reorderHand,
  type GameState,
} from '../../engine';
import { firstShownEntry, shownKnowledge } from '../clueMemory';
import { formatLogEntry } from '../format';

const NAMES = ['Jake', 'Maria', 'Kenji'];
const settings = { ...DEFAULT_SETTINGS, allowDiscardAtMaxClues: true };

/** `from` clues the number of `to`'s first card. */
const clueNumber = (g: GameState, from: number, to: number) =>
  applyAction(g, from, { type: 'clue', targetPlayer: to, clue: { kind: 'number', number: g.hands[to][0].number } });
const discardFirst = (g: GameState, seat: number) =>
  applyAction(g, seat, { type: 'discard', cardId: g.hands[seat][0].id });

const shown = (g: GameState, seat: number) => shownKnowledge(getPlayerView(g, seat), 'untilMove');
const nothing = (g: GameState, seat: number) => new Map(g.hands[seat].map((c) => [c.id, emptyKnowledge()]));
const clueLines = (g: GameState, seat: number, memory: 'always' | 'untilMove' | 'never') => {
  const view = getPlayerView(g, seat);
  const from = firstShownEntry(view, memory);
  return view.log.flatMap((e, i) => (e.type === 'clue' && e.target === seat ? [formatLogEntry(e, NAMES, seat, i < from)] : []));
};

describe('clues shown until you move', () => {
  // Jake (0) clues Maria (1), so it is Maria's turn with a fresh clue.
  const clued = clueNumber(createGame(settings, 5), 0, 1);

  it('shows a clue in full, including what it rules out, until your move', () => {
    const view = getPlayerView(clued, 1);
    expect(shown(clued, 1)).toEqual(new Map(view.ownHand.map((c) => [c.id, c.knowledge])));
    expect([...shown(clued, 1).values()].some((k) => k.cluedNumber !== null)).toBe(true);
  });

  it.each([
    ['discarding', (g: GameState) => discardFirst(g, 1)],
    ['playing', (g: GameState) => applyAction(g, 1, { type: 'play', cardId: g.hands[1][4].id })],
    ['giving a clue', (g: GameState) => clueNumber(g, 1, 0)],
  ])('hides it after %s, on the cards and in the log', (_, move) => {
    const after = move(clued);
    expect(shown(after, 1)).toEqual(nothing(after, 1));
    expect(clueLines(clued, 1, 'untilMove')[0]).toMatch(/^Jake clued your \ds/);
    expect(clueLines(after, 1, 'untilMove')).toEqual(['Jake gave you a clue']);
  });

  it('keeps it when you only reorder your hand', () => {
    const flipped = reorderHand(clued, 1, clued.hands[1].map((c) => c.id).reverse());
    for (const [id, k] of shown(clued, 1)) expect(shown(flipped, 1).get(id)).toEqual(k);
  });

  it('shows only the newest clue, not what older ones said about the same card', () => {
    let g = discardFirst(clued, 1); // Maria keeps cards the first clue touched or ruled out
    const color = g.hands[1].find((c) => c.color !== 'rainbow')!.color as 'red';
    g = applyAction(g, 0, { type: 'clue', targetPlayer: 1, clue: { kind: 'color', color } });
    for (const k of shown(g, 1).values()) {
      expect(k.cluedNumber).toBeNull();
      expect(k.notNumbers).toEqual([]);
      expect([...k.cluedColors, ...k.notColors]).toEqual([color]);
    }
  });

  it('keeps every clue received between two of your turns', () => {
    let g = createGame({ ...settings, playerCount: 3 }, 8);
    g = clueNumber(g, 0, 2);
    const { color } = g.hands[2].find((c) => c.color !== 'rainbow')!;
    g = applyAction(g, 1, { type: 'clue', targetPlayer: 2, clue: { kind: 'color', color: color as 'red' } });
    expect(shown(g, 2)).toEqual(new Map(getPlayerView(g, 2).ownHand.map((c) => [c.id, c.knowledge])));
  });
});

describe('the other settings', () => {
  const later = discardFirst(clueNumber(createGame(settings, 5), 0, 1), 1);

  it('always: old clues stay on the cards and in the log', () => {
    const view = getPlayerView(later, 1);
    expect(shownKnowledge(view, 'always')).toEqual(new Map(view.ownHand.map((c) => [c.id, c.knowledge])));
    expect(clueLines(later, 1, 'always')[0]).toMatch(/^Jake clued your/);
  });

  it('never: not even a fresh clue is shown', () => {
    const fresh = clueNumber(createGame(settings, 5), 0, 1);
    expect(shownKnowledge(getPlayerView(fresh, 1), 'never')).toEqual(nothing(fresh, 1));
    expect(clueLines(fresh, 1, 'never')).toEqual(['Jake gave you a clue']);
  });
});
