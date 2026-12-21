import type { Card, CardKnowledge, Color } from '../engine';
import type { Glyph } from '../lib/glyphs';
import { SUIT } from '../lib/ink';
import { CardBackArt, Firework, SuitLabel, SuitSymbol } from './Ink';

const cardName = (card: Card) => `${SUIT[card.color].name} ${card.number}`;

/** A face-up card (partners' hands, the reveal). */
export function CardFace({
  card,
  flashing,
  touched,
  knowledge,
}: {
  card: Card;
  /** The clue animation. */
  flashing?: boolean;
  /** Would be touched by the clue being chosen. */
  touched?: boolean;
  knowledge?: CardKnowledge;
}) {
  const known = knowledge && (knowledge.cluedColors.length > 0 || knowledge.cluedNumber !== null);
  const suit = SUIT[card.color];
  return (
    <div
      className={`card face suit-${card.color} ${flashing ? 'flashing' : ''} ${touched ? 'touched' : ''}`}
      role="img"
      aria-label={`${cardName(card)}${known ? ', has been clued' : ''}`}
    >
      <svg className="card-art" viewBox="0 0 100 142" aria-hidden="true">
        <path
          className="card-frame"
          d="M27 5H83A12 12 0 0 0 95 17V115M73 137H17A12 12 0 0 0 5 125V27"
        />
        <path className="card-frame inner" d="M27 8.5H80.5A15 15 0 0 0 91.5 19.5V115M73 133.5H19.5A15 15 0 0 0 8.5 122.5V27" />
        <SuitSymbol suit={card.color} x={4} y={4} width={22} height={22} />
        <SuitSymbol suit={card.color} x={76} y={117} width={20} height={20} />
        <Firework suit={card.color} level={card.number} cx={50} cy={58} radius={38} hole={14} />
        <text className="card-number" x="50" y="78">
          {card.number}
        </text>
        <text className="card-label" x="50" y="113">
          {suit.label.toUpperCase()}
          <tspan dx="4" className="kanji">{suit.kanji}</tspan>
        </text>
      </svg>
      {known && <span className="partner-known" title="They have clue info on this card" />}
    </div>
  );
}

/** A small card for discard piles: symbol and number in a tinted frame. */
export function MiniCard({ card }: { card: Card }) {
  return (
    <span className={`mini-card suit-${card.color}`} role="img" aria-label={cardName(card)}>
      <SuitSymbol suit={card.color} />
      {card.number}
    </span>
  );
}

/** A card clued with 2+ colors is deducibly multicolor. */
const knownSuit = (knowledge: CardKnowledge): Color | undefined =>
  knowledge.cluedColors.length >= 2 ? 'rainbow' : knowledge.cluedColors[0];

/** Your own card: face-down, optionally decorated with accumulated clue info. */
export function CardBack({
  knowledge,
  glyph,
  showIndicators,
  flashing,
  selected,
  onClick,
}: {
  knowledge: CardKnowledge;
  glyph?: Glyph;
  showIndicators: boolean;
  flashing?: boolean;
  selected?: boolean;
  onClick?: () => void;
}) {
  const suit = showIndicators ? knownSuit(knowledge) : undefined;
  const number = showIndicators ? knowledge.cluedNumber : null;
  const clues = [suit && SUIT[suit].name, number].filter(Boolean).join(' ');
  return (
    <button
      type="button"
      className={`card back ${flashing ? 'flashing' : ''} ${selected ? 'selected' : ''}`}
      aria-label={`Your ${glyph ?? 'face-down'} card${clues ? `, clued ${clues}` : ''}`}
      aria-pressed={selected}
      onClick={onClick}
    >
      <CardBackArt glyph={glyph} suit={suit} />
      {(suit || number !== null) && (
        <span className="badges" aria-hidden="true">
          {suit && (
            <span className={`badge suit-${suit}`}>
              <SuitSymbol suit={suit} />
            </span>
          )}
          {number !== null && <span className="badge">{number}</span>}
        </span>
      )}
    </button>
  );
}

/** What you know about a selected card: what it is, and what it is not. */
export function KnownInfo({ knowledge }: { knowledge: CardKnowledge }) {
  const { cluedColors, cluedNumber, notColors, notNumbers } = knowledge;
  const clued = cluedColors.length > 0 || cluedNumber !== null;
  const ruledOut = notColors.length > 0 || notNumbers.length > 0;
  return (
    <div className="known-info">
      {clued ? (
        <p>
          <span className="known-key">Clued</span>
          {cluedColors.map((c) => (
            <span key={c} className={`known suit-${c}`}>
              <SuitSymbol suit={c} />
              <SuitLabel suit={c} />
            </span>
          ))}
          {cluedNumber !== null && <span className="known number">{cluedNumber}</span>}
        </p>
      ) : (
        <p className="muted">No clues on this card</p>
      )}
      {ruledOut && (
        <p>
          <span className="known-key">Not</span>
          {notColors.map((c) => (
            <span key={c} className={`known not suit-${c}`}>
              <SuitSymbol suit={c} />
              <SuitLabel suit={c} />
            </span>
          ))}
          {[...notNumbers].sort().map((n) => (
            <span key={n} className="known not number">
              {n}
            </span>
          ))}
        </p>
      )}
    </div>
  );
}
