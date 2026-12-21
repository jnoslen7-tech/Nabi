import { suitsFor, type Card, type Color, type PlayerView } from '../engine';
import { SUIT } from '../lib/ink';
import { MiniCard } from './Card';
import { Firework, SuitLabel, SuitSymbol } from './Ink';

const STEPS = [1, 2, 3, 4, 5];

/** One suit's stack: a 1-5 ladder in full ink up to the current level, faint above it. */
export function StackPanel({ suit, height, dead }: { suit: Color; height: number; dead: boolean }) {
  return (
    <div
      className={`stack frame suit-${suit} ${dead ? 'dead' : ''} ${height === 5 ? 'complete' : ''}`}
      role="img"
      aria-label={`${SUIT[suit].name} stack: ${height} of 5${dead ? ', can no longer be completed' : ''}`}
      title={dead ? 'This stack can no longer be completed' : undefined}
    >
      <p className="stack-name">
        <SuitSymbol suit={suit} />
        <SuitLabel suit={suit} />
      </p>
      <svg className="ladder" viewBox="0 0 100 32" aria-hidden="true">
        {STEPS.map((n) => {
          const x = n * 20 - 10;
          const y = 22 - n * 2.4;
          return (
            <g key={n} className={n <= height ? 'lit' : 'faint'}>
              <path className="stem" d={`M${x} ${y + 3}V32`} />
              <Firework suit={suit} level={n} cx={x} cy={y} radius={6.6 + n * 0.7} hole={1.6} rays={9 + n * 2} />
            </g>
          );
        })}
      </svg>
      <ol className="steps">
        {STEPS.map((n) => (
          <li key={n} className={n <= height ? 'lit' : dead ? 'lost' : ''}>
            {n}
          </li>
        ))}
      </ol>
    </div>
  );
}

export function Stacks({ view }: { view: PlayerView }) {
  const suits = suitsFor(view.settings.suits);
  return (
    <div className={`stacks of-${suits.length}`}>
      {suits.map((suit) => (
        <StackPanel key={suit} suit={suit} height={view.stacks[suit] ?? 0} dead={view.deadStacks.includes(suit)} />
      ))}
    </div>
  );
}

function Medallion({ spent }: { spent: boolean }) {
  return (
    <svg className={`token clue ${spent ? 'spent' : ''}`} viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="10.6" />
      {!spent && (
        <path d="M12 4.2V19.8M5.2 8.1L18.8 15.9M18.8 8.1L5.2 15.9M12 4.2L18.8 8.1V15.9L12 19.8L5.2 15.9V8.1Z" />
      )}
    </svg>
  );
}

function Fuse({ spent }: { spent: boolean }) {
  return (
    <svg className={`token fuse ${spent ? 'spent' : ''}`} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 1.5L22.5 12L12 22.5L1.5 12Z" />
      {spent && <path d="M8 8L16 16M16 8L8 16" />}
    </svg>
  );
}

/** Clue tokens, fuses, deck and discards. Shown in the header on phones, beside the stacks on wide screens. */
export function Counters({ view, className, onOpenDiscards }: { view: PlayerView; className: string; onOpenDiscards: () => void }) {
  const { maxClues, errorsAllowed } = view.settings;
  // The last misplay is the one that ends the game, so there is one more fuse than errors allowed.
  const fuses = errorsAllowed + 1;
  return (
    <div className={`counters ${className}`}>
      <p className="counter clues" role="img" aria-label={`Clue tokens: ${view.clues} of ${maxClues}`}>
        <span className="counter-key">Clues</span>
        <span className="tokens">
          {Array.from({ length: maxClues }, (_, i) => (
            <Medallion key={i} spent={i >= view.clues} />
          ))}
        </span>
      </p>
      <p className="counter" role="img" aria-label={`Fuses left: ${Math.max(0, fuses - view.errors)} of ${fuses}`}>
        <span className="counter-key">Fuses</span>
        <span className="tokens">
          {Array.from({ length: fuses }, (_, i) => (
            <Fuse key={i} spent={i >= fuses - view.errors} />
          ))}
        </span>
      </p>
      <div className="counter-row">
        <p className="counter deck">
          <span className="counter-key">Deck</span>
          <strong>{view.deckCount}</strong>
        </p>
        <button type="button" className="discard-btn" onClick={onOpenDiscards} aria-label={`Discard pile, ${view.discard.length} cards`}>
          <span className="counter-key">Discards</span>
          <strong>{view.discard.length}</strong>
          <span className="discard-recent">
            {view.discard.slice(-3).map((c) => (
              <MiniCard key={c.id} card={c} />
            ))}
          </span>
          <DiscardGroups view={view} compact />
        </button>
      </div>
    </div>
  );
}

/** The discard pile sorted by suit, then number. */
export function DiscardGroups({ view, compact }: { view: PlayerView; compact?: boolean }) {
  const groups = suitsFor(view.settings.suits)
    .map((suit): [Color, Card[]] => [
      suit,
      view.discard.filter((c) => c.color === suit).sort((a, b) => a.number - b.number),
    ])
    .filter(([, cards]) => compact !== true || cards.length > 0);
  return (
    <span className={`discard-groups ${compact ? 'compact' : ''}`}>
      {groups.map(([suit, cards]) => (
        <span key={suit} className={`discard-group suit-${suit}`}>
          <span className="discard-suit">
            <SuitSymbol suit={suit} />
            {compact ? (
              <span className="kanji" lang="ja">
                {SUIT[suit].kanji}
              </span>
            ) : (
              <SuitLabel suit={suit} />
            )}
          </span>
          <span className="discard-cards">
            {cards.map((c) => (
              <span key={c.id} className="discard-number">
                {c.number}
              </span>
            ))}
            {cards.length === 0 && <span className="muted">none</span>}
          </span>
        </span>
      ))}
    </span>
  );
}
