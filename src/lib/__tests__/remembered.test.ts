import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, PRESETS } from '../../engine';
import { DEFAULT_PREFS, loadLastName, loadLastSettings, loadPrefs, saveLastName, saveLastSettings, savePrefs } from '../prefs';

// Node has no localStorage: a Map-backed stand-in.
const store = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
  },
});

beforeEach(() => store.clear());

describe('remembered name', () => {
  it('is empty until a name is used, then returns it trimmed', () => {
    expect(loadLastName()).toBe('');
    saveLastName('  Maria ');
    expect(loadLastName()).toBe('Maria');
  });
});

describe('player preferences', () => {
  it('shows clues until you move unless told otherwise', () => {
    expect(loadPrefs('p1').clueMemory).toBe('untilMove');
    savePrefs('p1', { ...DEFAULT_PREFS, clueMemory: 'always' });
    expect(loadPrefs('p1')).toEqual({ ...DEFAULT_PREFS, clueMemory: 'always' });
  });

  it('reads the old on/off clue indicators: off is never, on takes the default', () => {
    store.set('hanabi-prefs-p1', '{"clueIndicators":false,"drawSide":"left"}');
    expect(loadPrefs('p1')).toEqual({ ...DEFAULT_PREFS, clueMemory: 'never', drawSide: 'left' });
    store.set('hanabi-prefs-p1', '{"clueIndicators":true,"sound":true}');
    expect(loadPrefs('p1')).toEqual({ ...DEFAULT_PREFS, sound: true });
  });
});

describe('remembered settings', () => {
  it('defaults to the Standard preset', () => {
    expect(loadLastSettings()).toEqual({ playerCount: 2, ...PRESETS.standard });
  });

  it("returns the host's last-used settings, but not a player count", () => {
    const mine = { maxClues: 6, errorsAllowed: 0, suits: 6, allowDiscardAtMaxClues: true, replenishClues: true } as const;
    saveLastSettings({ playerCount: 3, ...mine });
    expect(loadLastSettings()).toEqual({ playerCount: 2, ...mine });
  });

  it('keeps settings saved before Replenishing Clues existed, with the rule off', () => {
    store.set('hanabi-last-settings', '{"maxClues":6,"errorsAllowed":1,"suits":4,"allowDiscardAtMaxClues":true}');
    expect(loadLastSettings()).toEqual({
      playerCount: 2, maxClues: 6, errorsAllowed: 1, suits: 4, allowDiscardAtMaxClues: true, replenishClues: false,
    });
  });

  it('falls back to Standard when what is stored is out of range or unreadable', () => {
    for (const bad of [
      '{"maxClues":11,"errorsAllowed":3,"suits":5,"allowDiscardAtMaxClues":false}',
      '{"maxClues":8,"errorsAllowed":5,"suits":5,"allowDiscardAtMaxClues":false}',
      '{"maxClues":8,"errorsAllowed":3,"suits":3,"allowDiscardAtMaxClues":false}',
      '{"maxClues":8.5,"errorsAllowed":3,"suits":5,"allowDiscardAtMaxClues":false}',
      '{"maxClues":8,"errorsAllowed":3,"suits":5}',
      '{"maxClues":6,"errorsAllowed":3,"suits":5,"allowDiscardAtMaxClues":false,"replenishClues":"yes"}',
      'not json',
    ]) {
      store.set('hanabi-last-settings', bad);
      expect(loadLastSettings()).toEqual(DEFAULT_SETTINGS);
    }
  });
});
