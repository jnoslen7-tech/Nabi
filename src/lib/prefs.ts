import { useEffect, useState } from 'react';
import { DEFAULT_SETTINGS, type DrawSide, type GameSettings } from '../engine';
import type { ClueMemory } from './clueMemory';

/** Per-player, device-local preferences. Changeable mid-game; never part of game state. */
export interface PlayerPrefs {
  /** How long clues you received stay on your own cards and readable in the log. */
  clueMemory: ClueMemory;
  /** Which side newly drawn cards enter your hand. */
  drawSide: DrawSide;
  /** Soft SFX. Default off — players are usually on FaceTime/Zoom. */
  sound: boolean;
  /** Vibrate on your turn (phones with a Vibration API; not iOS). */
  vibrate: boolean;
}

export const DEFAULT_PREFS: PlayerPrefs = {
  clueMemory: 'untilMove',
  drawSide: 'right',
  sound: false,
  vibrate: true,
};
// Turn alerts (Web Push) are a per-device setting, not per seat: see src/lib/push.ts.

const keyFor = (playerId: string) => `hanabi-prefs-${playerId}`;

export function loadPrefs(playerId: string): PlayerPrefs {
  try {
    const raw = localStorage.getItem(keyFor(playerId));
    if (raw) {
      // Before clueMemory there was an on/off clueIndicators. Off is 'never'; on was
      // only ever the default, so it takes the current default.
      const { clueIndicators, ...saved } = JSON.parse(raw);
      return { ...DEFAULT_PREFS, ...(clueIndicators === false ? { clueMemory: 'never' } : {}), ...saved };
    }
  } catch {
    /* corrupted or unavailable storage — fall through to defaults */
  }
  return { ...DEFAULT_PREFS };
}

export function savePrefs(playerId: string, prefs: PlayerPrefs): void {
  try {
    localStorage.setItem(keyFor(playerId), JSON.stringify(prefs));
  } catch {
    /* storage unavailable (private mode) — prefs just won't persist */
  }
}

export function usePrefs(playerId: string): [PlayerPrefs, (update: Partial<PlayerPrefs>) => void] {
  const [prefs, setPrefs] = useState(() => loadPrefs(playerId));
  useEffect(() => {
    setPrefs(loadPrefs(playerId));
  }, [playerId]);
  const update = (patch: Partial<PlayerPrefs>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      savePrefs(playerId, next);
      return next;
    });
  };
  return [prefs, update];
}

/** Session identity per room so a refresh rejoins the same seat. */
export function rememberSeat(roomCode: string, playerId: string, name: string): void {
  try {
    localStorage.setItem(`hanabi-seat-${roomCode.toUpperCase()}`, JSON.stringify({ playerId, name }));
  } catch {
    /* ignore */
  }
}

export function recallSeat(roomCode: string): { playerId: string; name: string } | null {
  try {
    const raw = localStorage.getItem(`hanabi-seat-${roomCode.toUpperCase()}`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Remembered choices (this device): the last name typed and the host's
// last-used room settings, so returning players don't start from scratch.
// ---------------------------------------------------------------------------

const LAST_NAME_KEY = 'hanabi-last-name';
const LAST_SETTINGS_KEY = 'hanabi-last-settings';

export function loadLastName(): string {
  try {
    return localStorage.getItem(LAST_NAME_KEY) ?? '';
  } catch {
    return '';
  }
}

export function saveLastName(name: string): void {
  try {
    localStorage.setItem(LAST_NAME_KEY, name.trim());
  } catch {
    /* ignore */
  }
}

/**
 * The host's last-used settings, or the Standard preset when none are stored
 * or what is stored is out of range (e.g. written by an older version).
 * playerCount is not remembered: the start of the game sets it from the room.
 */
export function loadLastSettings(): GameSettings {
  try {
    const raw = localStorage.getItem(LAST_SETTINGS_KEY);
    if (raw) {
      const s = JSON.parse(raw) as Partial<GameSettings>;
      const int = (v: unknown, lo: number, hi: number) =>
        typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
      if (
        int(s.maxClues, 2, 10) &&
        int(s.errorsAllowed, 0, 4) &&
        (s.suits === 4 || s.suits === 5 || s.suits === 6) &&
        typeof s.allowDiscardAtMaxClues === 'boolean' &&
        (s.replenishClues === undefined || typeof s.replenishClues === 'boolean') // saved before the rule existed
      ) {
        return {
          ...DEFAULT_SETTINGS,
          maxClues: s.maxClues!,
          errorsAllowed: s.errorsAllowed!,
          suits: s.suits,
          allowDiscardAtMaxClues: s.allowDiscardAtMaxClues,
          replenishClues: s.replenishClues ?? false,
        };
      }
    }
  } catch {
    /* corrupted or unavailable storage */
  }
  return { ...DEFAULT_SETTINGS };
}

export function saveLastSettings(settings: GameSettings): void {
  try {
    const { maxClues, errorsAllowed, suits, allowDiscardAtMaxClues, replenishClues } = settings;
    localStorage.setItem(
      LAST_SETTINGS_KEY,
      JSON.stringify({ maxClues, errorsAllowed, suits, allowDiscardAtMaxClues, replenishClues }),
    );
  } catch {
    /* ignore */
  }
}
