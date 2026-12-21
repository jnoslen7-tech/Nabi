import { useEffect, useMemo, useState } from 'react';
import type { Color } from '../engine';
import { PLAIN_SUITS } from '../lib/ink';

interface Burst {
  id: number;
  x: number;
  y: number;
  /** Ink for the burst. Multicolor bursts use every ink. */
  suit: Color;
  particles: number;
}

let burstId = 0;

/**
 * Lightweight fireworks in brush strokes of the suit inks. Mount once; call the returned `launch`
 * to fire a burst (bigger = stack completion / win).
 */
export function useFireworks() {
  const [bursts, setBursts] = useState<Burst[]>([]);

  const launch = (opts?: { big?: boolean; suit?: Color; x?: number; y?: number }) => {
    const burst: Burst = {
      id: burstId++,
      x: opts?.x ?? 15 + Math.random() * 70,
      y: opts?.y ?? 15 + Math.random() * 40,
      suit: opts?.suit ?? PLAIN_SUITS[Math.floor(Math.random() * PLAIN_SUITS.length)],
      particles: opts?.big ? 34 : 18,
    };
    setBursts((prev) => [...prev.slice(-4), burst]);
    window.setTimeout(() => {
      setBursts((prev) => prev.filter((b) => b.id !== burst.id));
    }, 1600);
  };

  return { bursts, launch };
}

export function FireworksLayer({ bursts }: { bursts: Burst[] }) {
  return (
    <div className="fireworks-layer" aria-hidden="true">
      {bursts.map((b) => (
        <BurstView key={b.id} burst={b} />
      ))}
    </div>
  );
}

function BurstView({ burst }: { burst: Burst }) {
  const [risen, setRisen] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setRisen(true), 350);
    return () => window.clearTimeout(t);
  }, []);

  const particles = useMemo(
    () =>
      Array.from({ length: burst.particles }, (_, i) => {
        const angle = (i / burst.particles) * Math.PI * 2 + Math.random() * 0.4;
        const dist = 46 + Math.random() * 58;
        return {
          dx: Math.cos(angle) * dist,
          dy: Math.sin(angle) * dist,
          turn: angle + Math.PI / 2,
          suit: burst.suit === 'rainbow' ? PLAIN_SUITS[i % PLAIN_SUITS.length] : burst.suit,
          delay: Math.random() * 0.08,
        };
      }),
    [burst],
  );

  return (
    <div className="burst" style={{ left: `${burst.x}%`, top: `${burst.y}%` }}>
      {!risen && <span className="burst-trail" style={{ background: `var(--suit-${burst.suit === 'rainbow' ? 'red' : burst.suit})` }} />}
      {risen &&
        particles.map((p, i) => (
          <span
            key={i}
            className="burst-particle"
            style={
              {
                '--dx': `${p.dx}px`,
                '--dy': `${p.dy}px`,
                '--turn': `${p.turn}rad`,
                background: `var(--suit-${p.suit})`,
                animationDelay: `${p.delay}s`,
              } as React.CSSProperties
            }
          />
        ))}
    </div>
  );
}
