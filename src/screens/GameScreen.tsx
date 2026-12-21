import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { RoomSnapshot } from '../backend';
import type { SceneUi } from '../demo/scene';
import { CardBack, CardFace, KnownInfo } from '../components/Card';
import { FireworksLayer, useFireworks } from '../components/Fireworks';
import { Bracket, CardBackArt, Firework, SuitLabel, SuitSymbol, Wordmark } from '../components/Ink';
import { Sheet } from '../components/Sheet';
import { EndScreenComparison, StatsButton, useGroupStats, type LoadStats } from '../components/Stats';
import { Counters, DiscardGroups, Stacks } from '../components/Table';
import {
  maxScore,
  scoreBand,
  scoreFlavor,
  suitsFor,
  type Card,
  type CardNumber,
  type Clue,
  type Color,
  type GameAction,
  type LogEntry,
} from '../engine';
import { clueText, formatLogEntry } from '../lib/format';
import { assignGlyphs } from '../lib/glyphs';
import { SUIT } from '../lib/ink';
import type { PlayerPrefs } from '../lib/prefs';
import { sfxClue, sfxDraw, sfxFirework, sfxPlay, sfxSizzle, sfxTurn } from '../lib/sound';

const canVibrate = typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function';

const CLUEABLE_COLORS: Exclude<Color, 'rainbow'>[] = ['red', 'yellow', 'green', 'blue', 'white'];

interface Reveal {
  key: number;
  card: Card;
  success: boolean;
  completedStack: boolean;
  actorName: string;
}

export function GameScreen({
  snapshot,
  playerId,
  prefs,
  updatePrefs,
  onAction,
  onReorder,
  onRematch,
  onBackToLobby,
  alertsControl,
  loadStats,
  initialUi,
  error,
  clearError,
}: {
  snapshot: RoomSnapshot;
  playerId: string;
  prefs: PlayerPrefs;
  updatePrefs: (p: Partial<PlayerPrefs>) => void;
  onAction: (action: GameAction) => void;
  onReorder: (order: number[]) => void;
  onRematch: () => void;
  onBackToLobby: () => void;
  /** The turn-alerts (Web Push) preference, rendered by App. */
  alertsControl: ReactNode;
  /** Group stats from the server; undefined in demo mode. */
  loadStats?: LoadStats;
  /** Demo scenes only: what to have open at the start. */
  initialUi?: SceneUi;
  error: string | null;
  clearError: () => void;
}) {
  const { room } = snapshot;
  const view = snapshot.view!;
  const me = view.playerIndex;
  const names = useMemo(() => {
    const bySeat: string[] = [];
    for (const p of room.players) bySeat[p.seat] = p.name;
    return bySeat;
  }, [room.players]);
  const isHost = room.hostPlayerId === playerId;
  const myTurn = view.status === 'playing' && view.currentPlayer === me;
  const gameOver = view.status !== 'playing';
  const partners = Object.keys(view.partnerHands).map(Number).sort();
  const colorsInPlay = suitsFor(view.settings.suits);
  // Fetched once the game has ended (it is recorded in the same transaction).
  const { stats: groupStats } = useGroupStats(loadStats, gameOver ? `${room.roomCode}:${view.turn}` : null);
  const clueColorOptions = CLUEABLE_COLORS.filter((c) => colorsInPlay.includes(c));

  // ----- selection / clue-building state -----
  const [selectedCardId, setSelectedCardId] = useState<number | null>(
    () => view.ownHand[initialUi?.selectedPosition ?? -1]?.id ?? null,
  );
  const [clueTarget, setClueTarget] = useState<number | null>(
    initialUi?.clueTarget ?? (partners.length === 1 ? partners[0] : null),
  );
  const [cluePick, setCluePick] = useState<Clue | null>(initialUi?.cluePick ?? null);
  /** Phones open the clue picker from a button; wide screens always show it. */
  const [clueOpen, setClueOpen] = useState(Boolean(initialUi?.cluePick));
  const [logOpen, setLogOpen] = useState(initialUi?.sheet === 'log');
  const [discardOpen, setDiscardOpen] = useState(initialUi?.sheet === 'discards');
  const [prefsOpen, setPrefsOpen] = useState(initialUi?.sheet === 'preferences');

  // ----- animation state -----
  const [flashIds, setFlashIds] = useState<Set<number>>(new Set());
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const { bursts, launch } = useFireworks();
  const seenLog = useRef(view.log.length);
  const flashTimer = useRef<number | undefined>(undefined);
  const wasMyTurn = useRef(myTurn);

  const flash = (ids: number[], duration = 1800) => {
    window.clearTimeout(flashTimer.current);
    setFlashIds(new Set(ids));
    flashTimer.current = window.setTimeout(() => setFlashIds(new Set()), duration);
  };

  // React to new log entries: flash clues, run play drama, soft sounds.
  useEffect(() => {
    const fresh = view.log.slice(seenLog.current);
    seenLog.current = view.log.length;
    for (const entry of fresh) {
      if (entry.type === 'clue') {
        flash(entry.cardIds);
        sfxClue();
      } else if (entry.type === 'play') {
        const actorName = entry.actor === me ? 'You' : (names[entry.actor] ?? '');
        const r: Reveal = { key: Date.now(), ...{ card: entry.card, success: entry.success, completedStack: entry.completedStack }, actorName };
        setReveal(r);
        // Beat of suspense: flip at 350ms, result at 900ms, clear at 2000ms.
        window.setTimeout(() => {
          if (entry.success) {
            launch({ big: entry.completedStack, suit: entry.card.color });
            if (entry.completedStack) sfxFirework();
            else sfxPlay();
          } else {
            sfxSizzle();
          }
        }, 900);
        window.setTimeout(() => setReveal((cur) => (cur?.key === r.key ? null : cur)), 2100);
      } else if (entry.type === 'draw') {
        sfxDraw();
      } else if (entry.type === 'gameEnd' && entry.outcome === 'won') {
        for (let i = 0; i < 6; i++) window.setTimeout(() => launch({ big: true }), 400 * i + 1100);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view.log.length]);

  // In-page turn cue: vibration / sound. Alerts while you're away are Web Push
  // notifications sent by the server (see src/lib/push.ts), never from here.
  useEffect(() => {
    if (myTurn && !wasMyTurn.current) {
      if (prefs.vibrate && canVibrate) navigator.vibrate(80);
      sfxTurn();
    }
    wasMyTurn.current = myTurn;
  }, [myTurn, prefs.vibrate]);

  // Reset transient selections when the turn moves on.
  const shownTurn = useRef(view.turn);
  useEffect(() => {
    if (shownTurn.current === view.turn) return;
    shownTurn.current = view.turn;
    setSelectedCardId(null);
    setCluePick(null);
    setClueOpen(false);
    if (partners.length === 1) setClueTarget(partners[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view.turn]);

  // ----- replay last clue: available only until you take your turn -----
  const replayAvailable = useMemo(() => {
    if (!view.lastClue) return false;
    let idx = -1;
    for (let i = view.log.length - 1; i >= 0; i--) {
      if (view.log[i].type === 'clue') {
        idx = i;
        break;
      }
    }
    if (idx === -1) return false;
    return !view.log
      .slice(idx + 1)
      .some((e) => 'actor' in e && e.actor === me && (e.type === 'play' || e.type === 'discard' || e.type === 'clue'));
  }, [view.log, view.lastClue, me]);

  const replayLastClue = () => {
    if (!view.lastClue) return;
    flash(view.lastClue.cardIds);
    sfxClue();
  };

  // ----- own-hand drag-to-reorder -----
  const handRef = useRef<HTMLDivElement>(null);
  const [localOrder, setLocalOrder] = useState<number[]>(view.ownHand.map((c) => c.id));
  const drag = useRef<{ id: number; startX: number; moved: boolean } | null>(null);
  const [dragId, setDragId] = useState<number | null>(null);

  useEffect(() => {
    const ids = view.ownHand.map((c) => c.id);
    setLocalOrder((prev) => {
      const same = prev.length === ids.length && prev.every((id) => ids.includes(id));
      return same ? prev : ids;
    });
  }, [view.ownHand]);

  const orderedOwnHand = localOrder
    .map((id) => view.ownHand.find((c) => c.id === id))
    .filter((c): c is NonNullable<typeof c> => Boolean(c));

  const onCardPointerDown = (id: number, e: React.PointerEvent) => {
    if (gameOver) return;
    drag.current = { id, startX: e.clientX, moved: false };
    setDragId(id);
    (e.target as Element).setPointerCapture?.(e.pointerId);
  };

  const onCardPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || !handRef.current) return;
    if (Math.abs(e.clientX - d.startX) > 8) d.moved = true;
    if (!d.moved) return;
    const cards = Array.from(handRef.current.querySelectorAll('[data-own-card]'));
    let targetIdx = cards.length - 1;
    for (let i = 0; i < cards.length; i++) {
      const rect = cards[i].getBoundingClientRect();
      if (e.clientX < rect.left + rect.width / 2) {
        targetIdx = i;
        break;
      }
    }
    setLocalOrder((prev) => {
      const from = prev.indexOf(d.id);
      if (from === -1 || from === targetIdx) return prev;
      const next = prev.filter((x) => x !== d.id);
      next.splice(targetIdx, 0, d.id);
      return next;
    });
  };

  const onCardPointerUp = () => {
    const d = drag.current;
    drag.current = null;
    setDragId(null);
    if (!d) return;
    if (d.moved) {
      const viewOrder = view.ownHand.map((c) => c.id);
      if (localOrder.join(',') !== viewOrder.join(',')) onReorder(localOrder);
    } else {
      setSelectedCardId((cur) => (cur === d.id ? null : d.id));
      setCluePick(null);
      setClueOpen(false);
    }
  };

  // ----- actions -----
  const canDiscard = view.settings.allowDiscardAtMaxClues || view.clues < view.settings.maxClues;
  const submitPlay = () => {
    if (selectedCardId === null) return;
    onAction({ type: 'play', cardId: selectedCardId, drawSide: prefs.drawSide });
    setSelectedCardId(null);
  };
  const submitDiscard = () => {
    if (selectedCardId === null) return;
    onAction({ type: 'discard', cardId: selectedCardId, drawSide: prefs.drawSide });
    setSelectedCardId(null);
  };
  const submitClue = () => {
    if (clueTarget === null || !cluePick) return;
    onAction({ type: 'clue', targetPlayer: clueTarget, clue: cluePick });
    setCluePick(null);
    setClueOpen(false);
  };

  const clueWouldMatch = (clue: Clue): number => {
    if (clueTarget === null) return 0;
    const hand = view.partnerHands[clueTarget] ?? [];
    return hand.filter((c) =>
      clue.kind === 'number' ? c.number === clue.number : c.color === clue.color || c.color === 'rainbow',
    ).length;
  };

  const previewIds = useMemo(() => {
    if (!cluePick || clueTarget === null) return new Set<number>();
    const hand = view.partnerHands[clueTarget] ?? [];
    return new Set(
      hand
        .filter((c) =>
          cluePick.kind === 'number' ? c.number === cluePick.number : c.color === cluePick.color || c.color === 'rainbow',
        )
        .map((c) => c.id),
    );
  }, [cluePick, clueTarget, view.partnerHands]);

  const selectedCard = orderedOwnHand.find((c) => c.id === selectedCardId);
  const glyphs = useMemo(() => assignGlyphs(view), [view]);
  const turnName = view.status !== 'playing' ? null : view.currentPlayer === me ? 'Your turn' : `${names[view.currentPlayer]}’s turn`;
  const disconnected = room.players.filter((p) => !p.connected);

  const openClue = () => {
    setSelectedCardId(null);
    setClueOpen(true);
  };
  const closeClue = () => {
    setCluePick(null);
    setClueOpen(false);
  };
  const chooseTarget = (seat: number) => {
    setClueTarget(seat);
    setCluePick(null);
  };

  const cluePicker = (
    <div className="picker">
      <div className="picker-title">
        {view.clues <= 0 ? (
          <p className="muted">No clue tokens left. Play or discard.</p>
        ) : partners.length > 1 ? (
          <div className="picker-targets" role="group" aria-label="Who gets the clue">
            <span>Clue</span>
            {partners.map((seat) => (
              <button
                key={seat}
                type="button"
                className={clueTarget === seat ? 'active' : ''}
                aria-pressed={clueTarget === seat}
                onClick={() => chooseTarget(seat)}
              >
                {names[seat]}
              </button>
            ))}
          </div>
        ) : (
          <p>
            Clue {names[partners[0]]} <em>(costs 1 token)</em>
          </p>
        )}
      </div>
      <div className="clue-chips">
        <div className="chip-row">
          {clueColorOptions.map((color) => {
            const n = clueWouldMatch({ kind: 'color', color });
            const picked = cluePick?.kind === 'color' && cluePick.color === color;
            return (
              <button
                key={color}
                type="button"
                className={`chip color suit-${color} ${picked ? 'picked' : ''}`}
                aria-pressed={picked}
                disabled={view.clues <= 0 || n === 0}
                onClick={() => setCluePick({ kind: 'color', color })}
                title={n === 0 ? 'No matching cards (clues must touch a card)' : `${n} card(s)`}
              >
                <SuitSymbol suit={color} />
                <SuitLabel suit={color} />
              </button>
            );
          })}
        </div>
        <div className="chip-row">
          {([1, 2, 3, 4, 5] as CardNumber[]).map((number) => {
            const n = clueWouldMatch({ kind: 'number', number });
            const picked = cluePick?.kind === 'number' && cluePick.number === number;
            return (
              <button
                key={number}
                type="button"
                className={`chip number ${picked ? 'picked' : ''}`}
                aria-pressed={picked}
                disabled={view.clues <= 0 || n === 0}
                onClick={() => setCluePick({ kind: 'number', number })}
                title={n === 0 ? 'No matching cards (clues must touch a card)' : `${n} card(s)`}
              >
                {number}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );

  return (
    <div className={`screen game players-${view.settings.playerCount}`}>
      <FireworksLayer bursts={bursts} />

      {/* ---- header ---- */}
      <header className="game-header">
        <div className="game-brand">
          <Wordmark />
          <p className="game-meta">
            {room.roomCode} <span aria-hidden="true">·</span> Turn {view.turn}
          </p>
        </div>
        <Counters view={view} className="in-header" onOpenDiscards={() => setDiscardOpen(true)} />
      </header>

      {/* ---- whose turn ---- */}
      <div className={`turn-ribbon ${myTurn ? 'my-turn' : ''}`}>
        <span className="ribbon-side">
          {replayAvailable && (
            <button type="button" className="icon-btn" title="Replay last clue" onClick={replayLastClue}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M4.5 12A7.5 7.5 0 1 0 7 6.4M7.4 2.6L6.8 6.8L11 7.4" />
              </svg>
              Last clue
            </button>
          )}
        </span>
        <strong role="status">{turnName ?? 'Game over'}</strong>
        <span className="ribbon-side end">
          <button type="button" className="icon-btn" aria-label="Preferences" title="Preferences" onClick={() => setPrefsOpen(true)}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M3 7H13M19 7H21M3 17H5M11 17H21" />
              <circle cx="16" cy="7" r="2.8" />
              <circle cx="8" cy="17" r="2.8" />
            </svg>
          </button>
        </span>
      </div>

      {view.finalTurnsRemaining !== null && !gameOver && (
        <p className="notice">Deck empty: {view.finalTurnsRemaining} turn{view.finalTurnsRemaining === 1 ? '' : 's'} left</p>
      )}
      {disconnected.length > 0 && (
        <p className="notice">Waiting for {disconnected.map((p) => p.name).join(', ')}…</p>
      )}

      {/* ---- partners ---- */}
      <section className="partners">
        {partners.map((seat) => {
          const isTarget = myTurn && partners.length > 1 && clueTarget === seat;
          return (
            <div
              key={seat}
              className={`partner ${isTarget ? 'clue-target' : ''}`}
              onClick={() => {
                if (myTurn && view.clues > 0 && partners.length > 1) chooseTarget(seat);
              }}
            >
              <Bracket active={view.currentPlayer === seat && !gameOver}>{names[seat]}’s hand</Bracket>
              <div className="hand">
                {(view.partnerHands[seat] ?? []).map((card) => (
                  <CardFace
                    key={card.id}
                    card={card}
                    knowledge={view.partnerKnowledge[card.id]}
                    flashing={flashIds.has(card.id)}
                    touched={previewIds.has(card.id)}
                  />
                ))}
              </div>
            </div>
          );
        })}
      </section>

      {/* ---- stacks, and the counters on wide screens ---- */}
      <section className="table-center" aria-label="Fireworks stacks">
        <Stacks view={view} />
        <Counters view={view} className="in-table" onOpenDiscards={() => setDiscardOpen(true)} />
      </section>

      {/* ---- latest log line ---- */}
      <button type="button" className="log-ticker frame" onClick={() => setLogOpen(true)}>
        <span className="ticker-text">
          {[...view.log]
            .reverse()
            .map((e) => formatLogEntry(e, names, me, !prefs.clueIndicators))
            .find((t) => t) ?? 'Game started. Good luck!'}
        </span>
        <span className="ticker-more">Log</span>
      </button>

      {/* ---- own hand ---- */}
      <section className="own-hand-area">
        <Bracket active={myTurn}>Your hand</Bracket>
        <div className="hand own" ref={handRef}>
          {orderedOwnHand.map((c) => (
            <div
              key={c.id}
              data-own-card
              className={`own-card-slot ${dragId === c.id ? 'dragging' : ''}`}
              onPointerDown={(e) => onCardPointerDown(c.id, e)}
              onPointerMove={onCardPointerMove}
              onPointerUp={onCardPointerUp}
              onPointerCancel={onCardPointerUp}
            >
              <CardBack
                knowledge={c.knowledge}
                glyph={glyphs.get(c.id)}
                showIndicators={prefs.clueIndicators}
                flashing={flashIds.has(c.id)}
                selected={selectedCardId === c.id}
              />
            </div>
          ))}
        </div>
        <p className="own-hand-hint">{myTurn ? 'Tap a card to play or discard it. ' : ''}Drag to reorder.</p>
      </section>

      {/* ---- your move: pick a clue, or play / discard the selected card ---- */}
      {!gameOver && (
        <section className={`dock ${clueOpen ? 'clue-open' : ''} ${selectedCard ? 'has-card' : ''}`} aria-label="Your move">
          {selectedCard ? (
            <div className="dock-panel">
              {prefs.clueIndicators && <KnownInfo knowledge={selectedCard.knowledge} />}
              {!myTurn && <p className="muted">Wait for your turn to play or discard</p>}
              {myTurn && !canDiscard && <p className="muted">You can’t discard while all clue tokens are available</p>}
            </div>
          ) : myTurn ? (
            <div className="dock-panel for-clue">{cluePicker}</div>
          ) : (
            <div className="dock-panel for-waiting">
              <p className="muted">Waiting for {names[view.currentPlayer]}</p>
            </div>
          )}

          <div className="actions">
            {cluePick ? (
              <>
                <button type="button" className="btn quiet" onClick={closeClue}>
                  Cancel
                </button>
                <button type="button" className="btn primary grow" onClick={submitClue}>
                  Clue {names[clueTarget!]}: {clueText(cluePick)}
                </button>
              </>
            ) : (
              <>
                {selectedCard ? (
                  <button type="button" className="btn quiet" onClick={() => setSelectedCardId(null)}>
                    Cancel
                  </button>
                ) : clueOpen ? (
                  <button type="button" className="btn quiet clue-toggle" onClick={closeClue}>
                    Cancel
                  </button>
                ) : (
                  <button type="button" className="btn clue-toggle" disabled={!myTurn || view.clues <= 0} onClick={openClue}>
                    Clue
                    <small>{view.clues > 0 ? 'costs 1 token' : 'no tokens left'}</small>
                  </button>
                )}
                <button type="button" className={`btn ${selectedCard ? 'primary' : ''}`} disabled={!myTurn || !selectedCard} onClick={submitPlay}>
                  Play
                </button>
                <button
                  type="button"
                  className={`btn ${selectedCard ? 'solid' : ''}`}
                  disabled={!myTurn || !selectedCard || !canDiscard}
                  title={canDiscard ? '' : 'Cannot discard at max clue tokens'}
                  onClick={submitDiscard}
                >
                  Discard
                </button>
              </>
            )}
          </div>
        </section>
      )}

      {error && (
        <button type="button" className="error-toast" onClick={clearError}>
          {error} ✕
        </button>
      )}

      {/* ---- play reveal drama ---- */}
      {reveal && (
        <div className="reveal-overlay" key={reveal.key}>
          <div className={`reveal-card ${reveal.success ? 'success' : 'failure'}`}>
            <div className="reveal-inner">
              <div className="card back reveal-front">
                <CardBackArt />
              </div>
              <div className="reveal-back">
                <CardFace card={reveal.card} />
              </div>
            </div>
          </div>
          <p className="reveal-caption">
            {reveal.actorName} {reveal.success ? 'played' : 'misplayed'} …
          </p>
        </div>
      )}

      {/* ---- discard drawer ---- */}
      {discardOpen && (
        <Sheet onClose={() => setDiscardOpen(false)}>
          <h2>Discard pile</h2>
          {view.discard.length === 0 ? <p className="muted">Nothing discarded yet.</p> : <DiscardGroups view={view} />}
          <button type="button" className="ghost-btn" onClick={() => setDiscardOpen(false)}>Close</button>
        </Sheet>
      )}

      {/* ---- full log ---- */}
      {logOpen && (
        <Sheet onClose={() => setLogOpen(false)}>
          <h2>Action log</h2>
          <ul className="log-list">
            {view.log
              .map((entry, i) => ({ entry, i, text: formatLogEntry(entry, names, me, !prefs.clueIndicators) }))
              .filter((x) => x.text)
              .reverse()
              .map((x) => (
                <li key={x.i}>{x.text}</li>
              ))}
          </ul>
          <button type="button" className="ghost-btn" onClick={() => setLogOpen(false)}>Close</button>
        </Sheet>
      )}

      {/* ---- preferences ---- */}
      {prefsOpen && (
        <Sheet onClose={() => setPrefsOpen(false)}>
          <h2>Your preferences</h2>
          <label className="setting-row checkbox">
            <input
              type="checkbox"
              checked={prefs.clueIndicators}
              onChange={(e) => updatePrefs({ clueIndicators: e.target.checked })}
            />
            <span>
              Clue indicators on my cards
              <em className="muted block">off = expert mode: remember clues yourself</em>
            </span>
          </label>
          <label className="setting-row checkbox">
            <span>New cards enter on the</span>
            <div className="segmented small">
              <button type="button" className={prefs.drawSide === 'left' ? 'active' : ''} onClick={() => updatePrefs({ drawSide: 'left' })}>left</button>
              <button type="button" className={prefs.drawSide === 'right' ? 'active' : ''} onClick={() => updatePrefs({ drawSide: 'right' })}>right</button>
            </div>
          </label>
          <label className="setting-row checkbox">
            <input type="checkbox" checked={prefs.sound} onChange={(e) => updatePrefs({ sound: e.target.checked })} />
            <span>Soft sound effects</span>
          </label>
          {canVibrate && (
            <label className="setting-row checkbox">
              <input type="checkbox" checked={prefs.vibrate} onChange={(e) => updatePrefs({ vibrate: e.target.checked })} />
              <span>Vibrate on my turn</span>
            </label>
          )}
          {alertsControl}
          <button type="button" className="ghost-btn" onClick={() => setPrefsOpen(false)}>Done</button>
        </Sheet>
      )}

      {/* ---- end screen ---- */}
      {/* Hidden while the log is open: same z-index, and the end screen would cover it. */}
      {gameOver && !reveal && !logOpen && (
        <Sheet className="end">
          <h2 className="end-title">
            {view.status === 'won' ? 'A perfect show' : view.status === 'lost' ? 'The fuses ran out' : 'The show is over'}
          </h2>
          <div className="end-score">
            <svg viewBox="-50 -50 100 100" aria-hidden="true">
              <Firework
                suit={view.status === 'won' ? 'rainbow' : 'red'}
                level={Math.max(1, scoreBand(view.score, maxScore(view.settings))) as CardNumber}
                radius={49}
                hole={26}
              />
            </svg>
            <p>
              {view.score} <span>/ {maxScore(view.settings)}</span>
            </p>
          </div>
          <p className="end-flavor">{scoreFlavor(view.score, maxScore(view.settings))}</p>
          {groupStats && <EndScreenComparison stats={groupStats} score={view.score} settings={view.settings} />}
          <ul className="end-stacks">
            {colorsInPlay.map((color) => (
              <li key={color} className={`suit-${color}`} aria-label={`${SUIT[color].name}: ${view.stacks[color] ?? 0} of 5`}>
                <SuitSymbol suit={color} />
                <strong>{view.stacks[color] ?? 0}</strong>
                <SuitLabel suit={color} />
              </li>
            ))}
          </ul>
          {isHost ? (
            <div className="actions">
              <button type="button" className="btn primary" onClick={onRematch}>
                Rematch
              </button>
              <button type="button" className="btn" onClick={onBackToLobby}>
                Change settings
              </button>
            </div>
          ) : (
            <p className="muted center">Waiting for the host to start a rematch…</p>
          )}
          <div className="confirm-row">
            <button type="button" className="ghost-btn small" onClick={() => setLogOpen(true)}>
              View log
            </button>
            {loadStats && <StatsButton load={loadStats} small initiallyOpen={initialUi?.sheet === 'stats'} />}
          </div>
        </Sheet>
      )}
    </div>
  );
}

/** Re-exported for ticker reuse. */
export type { LogEntry };
