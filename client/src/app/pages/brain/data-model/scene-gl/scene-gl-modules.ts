/**
 * The Data model scene's GL modules, loaded when a scene starts (Q-1118, B1): the painter with its shaders, and the face atlas. They are one lazy
 * chunk, so the Data model tab's own chunk (budget in client/angular.json) holds only what the scene writes and reads without a GPU: the numeric
 * frame, the looks, the pick and the hook.
 *
 * - `sceneGlNow()` answers the modules once they are loaded, so a scene started after the first one (and every spec that registered them with
 *   `provideSceneGl`) starts on the same turn, with no wait.
 * - `loadSceneGl()` loads them once however many scenes ask; a failed load is forgotten, so Retry asks again.
 *
 * What it prevents: a scene that starts twice for one canvas, or never, when the chunk is slow or fails: the caller checks the canvas is still the
 * one it started for, and a rejected load is the scene's unavailable state.
 */
import type { createFaceAtlas } from './face-texture';
import type { createScenePainter } from './painter';

/** What the scene calls on the lazy chunk. */
export interface SceneGlModules {
  readonly createScenePainter: typeof createScenePainter;
  readonly createFaceAtlas: typeof createFaceAtlas;
}

let loaded: SceneGlModules | null = null;
let loading: Promise<SceneGlModules> | null = null;

/** The modules when they are already loaded, else null. */
export function sceneGlNow(): SceneGlModules | null { return loaded; }

/** Load the modules (once); a rejected load is dropped so the next ask loads again. */
export function loadSceneGl(): Promise<SceneGlModules> {
  if (loaded) return Promise.resolve(loaded);
  loading ??= Promise.all([import('./painter'), import('./face-texture')]).then(([p, f]) => (loaded = { createScenePainter: p.createScenePainter, createFaceAtlas: f.createFaceAtlas }));
  loading.catch(() => { loading = null; });
  return loading;
}

/** The specs' registration: the modules a spec imported itself, so its scenes start without a wait. */
export function provideSceneGl(modules: SceneGlModules): void { loaded = modules; }
