import { describe, expect, it } from 'vitest';
import { moveItem, slotShift, targetSlot } from '../reorder';

describe('dragging a card along the hand', () => {
  it('targets the nearest slot, swapping halfway, and stays within the hand', () => {
    expect(targetSlot(1, 39, 80, 5)).toBe(1);
    expect(targetSlot(1, 41, 80, 5)).toBe(2);
    expect(targetSlot(3, -165, 80, 5)).toBe(1);
    expect(targetSlot(3, 900, 80, 5)).toBe(4);
    expect(targetSlot(3, -900, 80, 5)).toBe(0);
    expect(targetSlot(0, 50, 0, 1)).toBe(0);
  });

  it('moves the other cards aside to exactly where they end up', () => {
    const cards = ['a', 'b', 'c', 'd', 'e'];
    for (let from = 0; from < 5; from++) {
      for (let to = 0; to < 5; to++) {
        const after = moveItem(cards, from, to);
        expect(after[to]).toBe(cards[from]);
        cards.forEach((card, i) => {
          if (i !== from) expect(after.indexOf(card)).toBe(i + slotShift(i, from, to));
        });
      }
    }
  });
});
