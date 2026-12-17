/**
 * The scene's GL modules load once and answer the same objects (Q-1118, B1): the first scene waits for the lazy chunk, the next ones and every spec
 * that registered the modules start on the same turn.
 *
 * What it prevents: a second load of the chunk for a second scene, and a scene that starts on a canvas its Retry has already replaced.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadSceneGl, sceneGlNow } from './scene-gl-modules';

describe('the scene\'s GL modules', () => {
  it('are named by dynamic imports of the painter and of the face atlas', () => {
    const text = readFileSync(`${process.cwd()}/src/app/pages/brain/data-model/scene-gl/scene-gl-modules.ts`, 'utf8');
    expect(text).toMatch(/import\('\.\/painter'\)/);
    expect(text).toMatch(/import\('\.\/face-texture'\)/);
  });

  it('load once: the painter and the atlas, the same objects for every later ask, and the scene then starts without a wait', async () => {
    expect(sceneGlNow(), 'a spec file that never registered the modules has none yet').toBeNull();
    const first = await loadSceneGl();
    expect(typeof first.createScenePainter).toBe('function');
    expect(typeof first.createFaceAtlas).toBe('function');
    expect(await loadSceneGl()).toBe(first);
    expect(sceneGlNow()).toBe(first);
  });
});
