import type { Clue, GameState } from '../engine';
import type { GroupStats, RoomInfo } from '../backend';

/**
 * Demo-only scenes (`?scene=midgame`): deterministic states for screenshots and
 * design review. This file is the gate; the states live in ./scenes.ts, which is
 * loaded on demand, so a normal visit never downloads them.
 */
export const SCENES = [
  'lobby',
  'midgame',
  'midgame-3p',
  'partner-turn',
  'clue',
  'clue-3p',
  'confirm',
  'expert',
  'dead-stack',
  'discards',
  'log',
  'preferences',
  'end',
  'end-perfect',
  'end-lost',
  'stats',
] as const;
export type SceneName = (typeof SCENES)[number];

/** What the game screen should have open when a scene starts. */
export interface SceneUi {
  sheet?: 'discards' | 'log' | 'preferences' | 'stats';
  cluePick?: Clue;
  clueTarget?: number;
  /** Position in the viewer's own hand. */
  selectedPosition?: number;
}

export interface Scene {
  info: RoomInfo;
  game: GameState | null;
  ui: SceneUi;
  /** Viewer preference: clue memory set to never (expert mode). */
  expert?: boolean;
  /** Example group history. The demo backend keeps none of its own. */
  stats?: GroupStats;
}

/**
 * The scene named in the URL, or null. Always null when a real backend is
 * configured, whatever the URL says.
 */
export function requestedScene(isMock: boolean, search: string): SceneName | null {
  if (!isMock) return null;
  const name = new URLSearchParams(search).get('scene');
  return SCENES.find((s) => s === name) ?? null;
}

