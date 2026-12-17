/**
 * A failed load of the scene's GL chunk is forgotten, so Retry loads it again (Q-1118 review 2, U5): the first import fails, the next ask for the
 * modules imports again and answers them. (A browser that keeps a failed module fetch in its module map answers the same failure to the next
 * import of the same address: that is the browser's, and only a real browser shows it.)
 *
 * What it prevents: a Retry that awaits the first load's rejected promise for ever.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('the scene\'s GL modules after a failed load (U5)', () => {
  afterEach(() => { vi.doUnmock('./painter'); vi.resetModules(); });

  it('the next ask imports again and answers the modules', async () => {
    vi.resetModules();
    let tries = 0;
    vi.doMock('./painter', async (original) => {
      if (++tries === 1) throw new Error('chunk failed to load');
      return original();
    });
    const { loadSceneGl, sceneGlNow } = await import('./scene-gl-modules');
    await expect(loadSceneGl(), 'the first load did not fail, so the spec proves nothing').rejects.toThrow();
    expect(sceneGlNow()).toBeNull();
    const again = await loadSceneGl();
    expect(typeof again.createScenePainter, 'the retry answered the first load\'s failure').toBe('function');
    expect(tries).toBe(2);
    expect(sceneGlNow()).toBe(again);
  });
});
