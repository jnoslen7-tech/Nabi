/** Geometry of dragging one card along a row of equally spaced slots. */

/** The slot a card dragged `dx` px from slot `from` is over; `step` is the distance between slots. */
export function targetSlot(from: number, dx: number, step: number, count: number): number {
  if (step <= 0) return from;
  return Math.min(count - 1, Math.max(0, from + Math.round(dx / step)));
}

/** How many slots the card at `index` moves aside to open the gap at `to`: -1, 0 or 1. */
export function slotShift(index: number, from: number, to: number): -1 | 0 | 1 {
  if (index > from && index <= to) return -1;
  if (index < from && index >= to) return 1;
  return 0;
}

export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}
