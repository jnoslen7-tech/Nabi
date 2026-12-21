import type { Color } from '../engine';

/** What each suit is called on cards, stacks and chips. */
export const SUIT: Record<Color, { label: string; name: string; kanji: string }> = {
  red: { label: 'Red', name: 'red', kanji: '赤' },
  yellow: { label: 'Yellow', name: 'yellow', kanji: '黄' },
  green: { label: 'Green', name: 'green', kanji: '緑' },
  blue: { label: 'Blue', name: 'blue', kanji: '青' },
  white: { label: 'White', name: 'white', kanji: '白' },
  rainbow: { label: 'Multi', name: 'multicolor', kanji: '虹' },
};

/** The five plain suits, in the order a multicolor drawing cycles through them. */
export const PLAIN_SUITS = ['red', 'yellow', 'green', 'blue', 'white'] as const;

const f = (v: number) => (Math.round(v * 10) / 10).toString();

/**
 * One ink firework as SVG path data, fuller as `level` (1-5) rises. Each suit
 * bursts in its own shape. Multicolor returns five paths, one per plain suit;
 * the others return one. Same input, same drawing.
 */
export function fireworkPaths(
  suit: Color,
  level: number,
  { cx = 0, cy = 0, radius = 36, hole = 12, rays }: { cx?: number; cy?: number; radius?: number; hole?: number; rays?: number } = {},
): string[] {
  // A willow's trails are long, so it needs fewer of them.
  const count = Math.round((rays ?? [14, 20, 28, 36, 46][level - 1]) * (suit === 'blue' ? 0.6 : 1));
  const reach = radius * [0.72, 0.8, 0.88, 0.95, 1][level - 1];
  const groups = suit === 'rainbow' ? 5 : 1;
  const out: string[] = Array.from({ length: groups }, () => '');

  for (let i = 0; i < count; i++) {
    const turn = i / count;
    // A fixed wobble per ray keeps the burst hand-drawn without being random.
    const wobble = Math.sin(i * 12.9898 + level * 4.1) * 0.5;
    const length = reach * (i % 2 ? 0.8 : 1) * (1 + wobble * 0.09);
    const angle = turn * Math.PI * 2 - Math.PI / 2 + wobble * 0.05;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const at = (r: number) => `${f(cx + cos * r)} ${f(cy + sin * r)}`;
    const dot = (r: number) => `M${at(r)}h.01`;
    let d: string;

    if (suit === 'blue') {
      // Willow: every trail climbs, then falls.
      const spread = ((i + 0.5) / count) * 2 * reach - reach;
      const top = -Math.sqrt(Math.max(0, 1 - (spread / reach) ** 2)) * reach * 0.75 - reach * 0.12;
      const fall = reach * (i % 2 ? 0.45 : 0.8) * (0.55 + Math.abs(spread / reach) * 0.45);
      const x = (v: number) => f(cx + v);
      const y = (v: number) => f(cy + v);
      d =
        `M${x(spread * 0.22)} ${y(-hole)}Q${x(spread * 0.55)} ${y(top * 1.12)} ${x(spread * 0.92)} ${y(top * 0.55)}` +
        `Q${x(spread * 1.02)} ${y(top * 0.2)} ${x(spread * 1.03)} ${y(fall * 0.8)}M${x(spread * 1.03)} ${y(fall)}h.01`;
    } else if (suit === 'yellow') {
      // Palm: trails sag under their own weight.
      const sag = length * 0.2;
      d =
        `M${at(hole)}Q${f(cx + cos * length * 0.7)} ${f(cy + sin * length * 0.7 - sag * 0.35)} ` +
        `${f(cx + cos * length)} ${f(cy + sin * length * 0.92 + sag * 0.55)}`;
    } else if (suit === 'green') {
      // Pine: every trail ends in a pair of needles.
      const base = length * 0.76;
      const needle = (side: number) =>
        `M${at(base)}L${f(cx + Math.cos(angle + side * 0.13) * length)} ${f(cy + Math.sin(angle + side * 0.13) * length)}`;
      d = i % 2 ? `M${at(hole)}L${at(length)}` : `M${at(hole)}L${at(base)}${needle(1)}${needle(-1)}`;
    } else if (suit === 'white') {
      // Frost: long trails carry a crossbar.
      const bar = length * 0.8;
      const w = radius * 0.05;
      d =
        `M${at(hole)}L${at(length)}` +
        (i % 2 ? '' : `M${f(cx + cos * bar - sin * w)} ${f(cy + sin * bar + cos * w)}L${f(cx + cos * bar + sin * w)} ${f(cy + sin * bar - cos * w)}`);
    } else {
      // Peony: a stroke, a gap, a spark.
      d = `M${at(hole)}L${at(length * 0.72)}M${at(length * 0.8)}L${at(length * 0.88)}${dot(length)}`;
    }
    out[i % groups] += d;
  }
  return out;
}
