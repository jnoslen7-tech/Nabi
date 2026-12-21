import { describe, expect, it } from 'vitest';
import { getPlayerView } from '../../engine';
import { requestedScene, SCENES } from '../scene';
import { buildScene } from '../scenes';

describe('demo scenes', () => {
  it('do nothing when a real backend is configured', () => {
    for (const name of SCENES) expect(requestedScene(false, `?scene=${name}`)).toBeNull();
  });

  it('are read from the URL in demo mode, ignoring unknown names', () => {
    expect(requestedScene(true, '?scene=midgame')).toBe('midgame');
    expect(requestedScene(true, '?scene=nope')).toBeNull();
    expect(requestedScene(true, '?room=FOX-742')).toBeNull();
  });

  it.each(SCENES)('%s is deterministic and keeps the viewer’s cards hidden', (name) => {
    const a = buildScene(name);
    expect(buildScene(name)).toEqual(a);
    if (!a.game) return;
    for (const card of getPlayerView(a.game, 0).ownHand) {
      expect(Object.keys(card).sort()).toEqual(['id', 'knowledge']);
    }
  });
});
