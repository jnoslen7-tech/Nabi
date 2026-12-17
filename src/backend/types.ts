import type { GameAction, GameSettings, PlayerView } from '../engine';

export interface RoomPlayer {
  id: string;
  name: string;
  seat: number;
  connected: boolean;
}

export type RoomPhase = 'lobby' | 'playing' | 'ended';

export interface RoomInfo {
  roomCode: string;
  hostPlayerId: string;
  settings: GameSettings;
  players: RoomPlayer[];
  phase: RoomPhase;
}

/** Everything one subscribed client receives: room metadata + their redacted game view. */
export interface RoomSnapshot {
  room: RoomInfo;
  /** null while in the lobby. Always the SUBSCRIBER's redacted view — never full state. */
  view: PlayerView | null;
}

/** A browser push subscription's public parts (PushSubscription.toJSON()). */
export interface PushRegistration {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/** One finished game, as listed in stats. */
export interface RecentScore {
  score: number;
  maxScore: number;
  outcome: 'won' | 'lost' | 'finished';
  finishedAt: string;
}

/** Stats figures for a group's games (all of them, or one settings combination). */
export interface StatsFigures {
  gamesPlayed: number;
  /** Rounded to 2 places; null with no games. */
  averageScore: number | null;
  bestScore: number | null;
  /** Games that reached the maximum score. */
  perfectGames: number;
  /** Games lost because the fuses ran out. */
  bombOuts: number;
  /** Most recent games in a row without a bomb-out. */
  currentStreak: number;
  /** Last 10 games, newest first. */
  recentScores: RecentScore[];
}

export interface SettingsStats extends StatsFigures {
  maxClues: number;
  errorsAllowed: number;
  suits: 4 | 5 | 6;
  maxScore: number;
}

/**
 * Shared history of the group seated in a room. A group is its set of player
 * names (trimmed, case-insensitive, any seat order), so the same friends share
 * stats across rooms.
 */
export interface GroupStats {
  /** The names seated now, in seat order. */
  players: string[];
  overall: StatsFigures;
  /** Most-played combination first. */
  bySettings: SettingsStats[];
}

export interface JoinResult {
  roomCode: string;
  playerId: string;
}

/**
 * The thin seam between the UI and any backend. The UI only ever talks to this
 * interface; `MockBackend` (in-memory, demo mode) and `SupabaseBackend`
 * (Postgres + Realtime) are drop-in implementations. Swapping mock → Supabase
 * requires only setting the two env vars — no other code changes.
 */
export interface GameBackend {
  /** True for the in-memory demo backend (UI shows the demo banner / hotseat controls). */
  readonly isMock: boolean;

  createRoom(hostName: string, settings: GameSettings): Promise<JoinResult>;
  /** Join (or — with a previously issued playerId — rejoin) a room by code. */
  joinRoom(roomCode: string, name: string, rejoinPlayerId?: string): Promise<JoinResult>;
  updateSettings(roomCode: string, playerId: string, settings: GameSettings): Promise<void>;
  startGame(roomCode: string, playerId: string): Promise<void>;
  submitAction(roomCode: string, playerId: string, action: GameAction): Promise<void>;
  /** Free reorder of one's own hand — not a turn action. */
  reorderHand(roomCode: string, playerId: string, order: number[]): Promise<void>;
  /** Same room, same settings, fresh deal. */
  rematch(roomCode: string, playerId: string): Promise<void>;
  /** Back to the lobby so the host can change settings. */
  backToLobby(roomCode: string, playerId: string): Promise<void>;
  /** False for the demo backend: turn alerts need the server. */
  readonly supportsPush: boolean;
  /** Attach this device's push subscription to a seat (player ids are per room). */
  registerPush(roomCode: string, playerId: string, registration: PushRegistration): Promise<void>;
  unregisterPush(roomCode: string, playerId: string, endpoint: string): Promise<void>;

  /** False for the demo backend: stats live on the server. */
  readonly supportsStats: boolean;
  /** Stats for the group currently seated in the caller's room. */
  getStats(roomCode: string, playerId: string): Promise<GroupStats>;

  /** Subscribe to this player's snapshots. Returns an unsubscribe function. */
  subscribe(roomCode: string, playerId: string, onSnapshot: (snap: RoomSnapshot) => void): () => void;
}
