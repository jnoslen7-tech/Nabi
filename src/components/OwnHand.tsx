import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import type { CardKnowledge, HiddenCard } from '../engine';
import type { Glyph } from '../lib/glyphs';
import { moveItem, slotShift, targetSlot } from '../lib/reorder';
import { CardBack } from './Card';

/** Finger travel before a press counts as a drag rather than a tap. */
const DRAG_THRESHOLD = 8;
const SETTLE_MS = 240;

/** A press or drag in progress. Offsets are relative to the hand's layout, ignoring transforms. */
interface Drag {
  id: number;
  pointerId: number;
  startX: number;
  startY: number;
  from: number;
  to: number;
  dx: number;
  dy: number;
  /** Past the threshold: a drag, not a tap. */
  moved: boolean;
  step: number;
  slots: { left: number; top: number; width: number; height: number }[];
}

/**
 * Your face-down hand. Tap a card to select it; drag one to move it: it follows
 * the pointer, the others slide aside to show where it will land, and it
 * settles into the gap on release.
 */
export function OwnHand({
  hand,
  knowledge,
  glyphs,
  flashIds,
  selectedId,
  disabled,
  onSelect,
  onReorder,
}: {
  hand: HiddenCard[];
  /** What to show on each card, by card id. */
  knowledge: Map<number, CardKnowledge>;
  glyphs: Map<number, Glyph>;
  flashIds: Set<number>;
  selectedId: number | null;
  disabled: boolean;
  onSelect: (id: number) => void;
  onReorder: (order: number[]) => void;
}) {
  const rowRef = useRef<HTMLDivElement>(null);
  const [order, setOrder] = useState<number[]>(() => hand.map((c) => c.id));
  // The ref is what the handlers read (several moves can arrive per render); the state is what is drawn.
  const live = useRef<Drag | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const update = (d: Drag | null) => {
    live.current = d;
    setDrag(d);
  };

  const [settling, setSettling] = useState<{ id: number; reordered: boolean } | null>(null);
  /** On-screen positions at the moment of release, to animate from. */
  const releasedAt = useRef<Map<number, DOMRect> | null>(null);

  // Cards entered or left the hand: take the server's order and drop any drag.
  useEffect(() => {
    const ids = hand.map((c) => c.id);
    if (order.length === ids.length && order.every((id) => ids.includes(id))) return;
    setOrder(ids);
    update(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hand]);

  useEffect(() => {
    if (!settling) return;
    const t = window.setTimeout(() => setSettling(null), 700);
    return () => window.clearTimeout(t);
  }, [settling]);

  const slotElements = () => Array.from(rowRef.current?.querySelectorAll<HTMLElement>('[data-own-card]') ?? []);

  // After a release the cards are already in their new places in the layout;
  // slide each one there from where it was on screen.
  useLayoutEffect(() => {
    const before = releasedAt.current;
    releasedAt.current = null;
    if (!before || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    for (const el of slotElements()) {
      const was = before.get(Number(el.dataset.ownCard));
      const now = el.getBoundingClientRect();
      if (!was || Math.hypot(was.left - now.left, was.top - now.top) < 1) continue;
      el.animate(
        [{ transform: `translate(${was.left - now.left}px, ${was.top - now.top}px)` }, { transform: 'none' }],
        { duration: SETTLE_MS, easing: 'cubic-bezier(0.2, 0.8, 0.3, 1.12)' },
      );
    }
  });

  const onPointerDown = (id: number, e: PointerEvent<HTMLElement>) => {
    if (disabled || live.current || e.button !== 0) return;
    const slots = slotElements().map((el) => ({
      left: el.offsetLeft,
      top: el.offsetTop,
      width: el.offsetWidth,
      height: el.offsetHeight,
    }));
    const from = order.indexOf(id);
    e.currentTarget.setPointerCapture(e.pointerId);
    setSettling(null);
    update({
      id,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      from,
      to: from,
      dx: 0,
      dy: 0,
      moved: false,
      step: slots.length > 1 ? slots[1].left - slots[0].left : 0,
      slots,
    });
  };

  const onPointerMove = (e: PointerEvent) => {
    const d = live.current;
    if (!d || d.pointerId !== e.pointerId) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (!d.moved && Math.hypot(dx, dy) <= DRAG_THRESHOLD) return;
    update({ ...d, dx, dy, moved: true, to: targetSlot(d.from, dx, d.step, order.length) });
  };

  const release = (d: Drag, to: number) => {
    releasedAt.current = new Map(slotElements().map((el) => [Number(el.dataset.ownCard), el.getBoundingClientRect()]));
    update(null);
    setSettling({ id: d.id, reordered: to !== d.from });
    if (to === d.from) return;
    const next = moveItem(order, d.from, to);
    setOrder(next);
    onReorder(next);
  };

  const onPointerUp = (e: PointerEvent) => {
    const d = live.current;
    if (!d || d.pointerId !== e.pointerId) return;
    if (d.moved) {
      release(d, d.to);
    } else {
      update(null);
      onSelect(d.id);
    }
  };

  /** The system took the pointer (a call, a gesture): put the card back. */
  const onPointerCancel = (e: PointerEvent) => {
    const d = live.current;
    if (d && d.pointerId === e.pointerId) release(d, d.from);
  };

  const cards = order.map((id) => hand.find((c) => c.id === id)).filter((c): c is HiddenCard => Boolean(c));
  const sorting = drag?.moved ? drag : null;

  return (
    <div className="hand own" ref={rowRef}>
      {sorting && <div className="drop-slot" style={sorting.slots[sorting.to]} aria-hidden="true" />}
      {cards.map((c, i) => {
        const held = drag?.id === c.id;
        const settled = settling?.id === c.id;
        const shift = sorting && !held ? slotShift(i, sorting.from, sorting.to) * sorting.step : 0;
        const transform = sorting && held ? `translate(${sorting.dx}px, ${sorting.dy}px)` : shift ? `translateX(${shift}px)` : undefined;
        return (
          <div
            key={c.id}
            data-own-card={c.id}
            // 'parting' eases the slide. It sits on the slot, not the row, so it goes in the same
            // DOM update as the transform: moving a focused card makes the browser restyle
            // mid-commit, and a rule still on the row would then animate the reset.
            className={`own-card-slot ${held ? 'dragging' : sorting ? 'parting' : ''} ${settled ? 'settling' : ''} ${settled && settling.reordered ? 'reordered' : ''}`}
            style={{ transform }}
            onPointerDown={(e) => onPointerDown(c.id, e)}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerCancel}
          >
            <CardBack
              knowledge={knowledge.get(c.id) ?? c.knowledge}
              glyph={glyphs.get(c.id)}
              flashing={flashIds.has(c.id)}
              selected={selectedId === c.id}
            />
          </div>
        );
      })}
    </div>
  );
}
