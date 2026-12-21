import type { Clue, LogEntry } from '../engine';
import { SUIT } from './ink';

export function clueText(clue: Clue): string {
  return clue.kind === 'color' ? `${SUIT[clue.color].name}s` : `${clue.number}s`;
}

/**
 * Plain-English log line for `viewer`.
 * `hideReceivedClue` censors a clue the viewer RECEIVED ("Maria gave you a
 * clue") once their clue-memory preference has hidden it from their cards, so
 * the log can't be used to recover it. Clues given to partners stay visible.
 */
export function formatLogEntry(
  entry: LogEntry,
  names: string[],
  viewer: number,
  hideReceivedClue: boolean,
): string {
  const name = (p: number) => (p === viewer ? 'You' : (names[p] ?? `Player ${p + 1}`));
  switch (entry.type) {
    case 'clue': {
      if (entry.target === viewer && hideReceivedClue) {
        return `${name(entry.actor)} gave you a clue`;
      }
      const who = entry.target === viewer ? 'your' : `${name(entry.target)}’s`;
      const verb = entry.actor === viewer ? 'clued' : 'clued';
      const count = entry.positions.length;
      return `${name(entry.actor)} ${verb} ${who} ${clueText(entry.clue)} (${count} card${count === 1 ? '' : 's'})`;
    }
    case 'play': {
      const card = `${SUIT[entry.card.color].name} ${entry.card.number}`;
      if (entry.success) {
        const extra = entry.completedStack ? '. Stack complete!' : '';
        return `${name(entry.actor)} played a ${card}${extra}`;
      }
      return `${name(entry.actor)} misplayed a ${card} (fuse burned)`;
    }
    case 'discard':
      return `${name(entry.actor)} discarded a ${SUIT[entry.card.color].name} ${entry.card.number}`;
    case 'draw':
      return ''; // draws are implicit; skip in the visible log
    case 'gameEnd':
      switch (entry.outcome) {
        case 'won':
          return `Perfect show — every stack complete! Final score ${entry.score}`;
        case 'lost':
          return `The fuses ran out. Final score ${entry.score}`;
        case 'finished':
          return `Deck empty — show over. Final score ${entry.score}`;
      }
  }
}
