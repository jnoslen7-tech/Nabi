import type { GroupStats, RoomInfo, StatsFigures } from '../backend';
import {
  applyAction,
  COPIES,
  createGame,
  deadStacks,
  DEFAULT_SETTINGS,
  getPlayerView,
  getScore,
  PRESETS,
  type Card,
  type Clue,
  type GameSettings,
  type GameState,
} from '../engine';
import { makeRng } from '../engine/deck';
import { shownKnowledge } from '../lib/clueMemory';
import type { Scene, SceneName } from './scene';

/**
 * Deterministic game states, reached by playing real moves through the real
 * engine with a fixed seed, so every log line, clue and token count is
 * consistent with the rules.
 */

const NAMES = ['Jake', 'Maria', 'Kenji'];

function info(settings: GameSettings, phase: RoomInfo['phase'], players: number): RoomInfo {
  return {
    roomCode: 'FOX-742',
    hostPlayerId: 'scene-0',
    settings,
    phase,
    players: NAMES.slice(0, players).map((name, seat) => ({ id: `scene-${seat}`, name, seat, connected: true })),
  };
}

const isPlayable = (g: GameState, c: Card) => c.number === (g.stacks[c.color] ?? 0) + 1;

/** Copies of this card not yet discarded; a card still needed with one left is critical. */
function isSafeDiscard(g: GameState, c: Card): boolean {
  if (c.number <= (g.stacks[c.color] ?? 0)) return true;
  const gone = g.discard.filter((d) => d.color === c.color && d.number === c.number).length;
  return gone < COPIES[c.number] - 1;
}

/** How the scripted players err: not at all, throwing away needed cards, or misplaying. */
type Style = 'careful' | 'wasteful' | 'reckless';

/** One move by a scripted player who can see every card. */
function step(g: GameState, rng: () => number, style: Style): GameState {
  const me = g.currentPlayer;
  const hand = g.hands[me];
  const discardable = g.clues < g.settings.maxClues;

  const playable = hand.find((c) => isPlayable(g, c));
  const roll = rng();
  if (style === 'reckless' && roll < 0.35) {
    const bad = hand.find((c) => !isPlayable(g, c));
    if (bad) return applyAction(g, me, { type: 'play', cardId: bad.id });
  }
  if (playable && roll < 0.7) return applyAction(g, me, { type: 'play', cardId: playable.id });

  if (g.clues > 1 && (roll < 0.85 || !discardable)) {
    // Clue the card a partner should play next, by color or by number.
    const target = (me + 1) % g.settings.playerCount;
    const theirs = g.hands[target];
    const card = theirs.find((c) => isPlayable(g, c)) ?? theirs[Math.floor(rng() * theirs.length)];
    const clue: Clue =
      card.color !== 'rainbow' && rng() < 0.5
        ? { kind: 'color', color: card.color }
        : { kind: 'number', number: card.number };
    return applyAction(g, me, { type: 'clue', targetPlayer: target, clue });
  }
  if (discardable) {
    const card = hand.find((c) => style !== 'careful' || isSafeDiscard(g, c)) ?? hand[0];
    return applyAction(g, me, { type: 'discard', cardId: card.id });
  }
  return applyAction(g, me, { type: 'play', cardId: (playable ?? hand[0]).id });
}

/** Play until `done` holds, trying seeds in order until a game gets there. */
function playUntil(settings: GameSettings, done: (g: GameState) => boolean, style: Style = 'careful'): GameState {
  for (let seed = 1; seed <= 500; seed++) {
    const rng = makeRng(seed * 7919);
    let g = createGame(settings, seed);
    while (g.status === 'playing' && !done(g)) g = step(g, rng, style);
    if (done(g)) return g;
  }
  throw new Error('No seed reaches this scene');
}

/** The viewer's cards with a color clue still showing at the default clue memory. */
const showsColorClue = (g: GameState) =>
  [...shownKnowledge(getPlayerView(g, 0), 'untilMove')].filter(([, k]) => k.cluedColors.length > 0).map(([id]) => id);

/** A readable middle of the game: some progress in most suits, a fresh clue on your turn, a few discards. */
const midway = (seat: number, minDiscards: number) => (g: GameState) => {
  const heights = Object.values(g.stacks).map((h) => h ?? 0);
  return (
    g.status === 'playing' &&
    g.currentPlayer === seat &&
    (seat !== 0 || showsColorClue(g).length > 0) &&
    g.clues >= 3 &&
    g.discard.length >= minDiscards &&
    g.deck.length >= 10 &&
    heights.filter((h) => h > 0).length >= heights.length - 1 &&
    Math.max(...heights) >= 3
  );
};

const twoPlayers: GameSettings = { ...DEFAULT_SETTINGS, playerCount: 2 };
const threePlayers: GameSettings = { ...PRESETS.hard, playerCount: 3 };

function figures(scores: number[], maxScore: number, extra: Partial<StatsFigures>): StatsFigures {
  return {
    gamesPlayed: scores.length,
    averageScore: Math.round((100 * scores.reduce((a, b) => a + b, 0)) / scores.length) / 100,
    bestScore: Math.max(...scores),
    perfectGames: scores.filter((s) => s === maxScore).length,
    bombOuts: 0,
    currentStreak: scores.length,
    recentScores: scores.slice(0, 10).map((score) => ({
      score,
      maxScore,
      outcome: score === maxScore ? 'won' : 'finished',
      finishedAt: '2026-01-01T00:00:00Z',
    })),
    ...extra,
  };
}

const exampleStats = (): GroupStats => {
  const standard = figures([21, 25, 18, 22, 19, 23, 17], 25, { bombOuts: 1, currentStreak: 2 });
  standard.recentScores[2].outcome = 'lost';
  const hard = figures([24, 19, 26], 30, {});
  return {
    players: ['Jake', 'Maria'],
    overall: figures([21, 25, 18, 22, 19, 23, 17, 24, 19, 26], 25, {
      perfectGames: 1,
      bombOuts: 1,
      currentStreak: 2,
      recentScores: [...standard.recentScores, ...hard.recentScores],
    }),
    bySettings: [
      { ...standard, maxClues: 8, errorsAllowed: 3, suits: 5, maxScore: 25 },
      { ...hard, maxClues: 8, errorsAllowed: 2, suits: 6, maxScore: 30 },
    ],
  };
};

export function buildScene(name: SceneName): Scene {
  const playing = (game: GameState, ui: Scene['ui'] = {}, extra: Partial<Scene> = {}): Scene => ({
    info: info(game.settings, game.status === 'playing' ? 'playing' : 'ended', game.settings.playerCount),
    game,
    ui,
    ...extra,
  });
  const midgame = () => playUntil(twoPlayers, midway(0, 6));
  const midgame3 = () => playUntil(threePlayers, midway(0, 6));

  /** The first legal color clue for a partner's hand. */
  const colorClue = (g: GameState, target: number): Clue => {
    const card = g.hands[target].find((c) => c.color !== 'rainbow')!;
    return { kind: 'color', color: card.color as Exclude<Card['color'], 'rainbow'> };
  };

  switch (name) {
    case 'lobby':
      return { info: info(twoPlayers, 'lobby', 2), game: null, ui: {} };
    case 'midgame':
      return playing(midgame());
    case 'midgame-3p':
      return playing(midgame3());
    case 'partner-turn':
      return playing(playUntil(twoPlayers, midway(1, 6)));
    case 'clue': {
      const g = midgame();
      return playing(g, { clueTarget: 1, cluePick: colorClue(g, 1) });
    }
    case 'clue-3p': {
      const g = midgame3();
      return playing(g, { clueTarget: 2, cluePick: colorClue(g, 2) });
    }
    case 'confirm': {
      const g = midgame();
      const [clued] = showsColorClue(g);
      return playing(g, { selectedPosition: g.hands[0].findIndex((c) => c.id === clued) });
    }
    case 'expert':
      return playing(midgame(), {}, { expert: true });
    case 'dead-stack':
      return playing(
        playUntil(
          twoPlayers,
          (g) => g.status === 'playing' && g.currentPlayer === 0 && g.clues > 0 && deadStacks(g).length === 1 && showsColorClue(g).length > 0,
          'wasteful',
        ),
      );
    case 'discards':
      return playing(playUntil(threePlayers, midway(0, 12)), { sheet: 'discards' });
    case 'log':
      return playing(midgame(), { sheet: 'log' });
    case 'preferences':
      return playing(midgame(), { sheet: 'preferences' });
    case 'end':
      return playing(
        playUntil(twoPlayers, (g) => g.status === 'finished' && getScore(g) === 21),
        {},
        { stats: exampleStats() },
      );
    case 'end-perfect':
      return playing(playUntil(threePlayers, (g) => g.status === 'won'));
    case 'end-lost':
      return playing(playUntil(twoPlayers, (g) => g.status === 'lost' && g.turn > 20, 'reckless'));
    case 'stats':
      return playing(playUntil(twoPlayers, (g) => g.status === 'finished'), { sheet: 'stats' }, { stats: exampleStats() });
  }
}
