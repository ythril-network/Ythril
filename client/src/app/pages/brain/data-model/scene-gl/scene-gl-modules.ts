/**
 * The Data model scene's GL modules, loaded when a scene starts (Q-1118, B1): the painter with its shaders, the face atlas, and the numeric frame
 * with its writer and its pick. They are one lazy chunk, so the Data model tab's own chunk (budget in client/angular.json) holds only what the
 * scene computes and reads: the looks, the geometry and the hook.
 *
 * - `sceneGlNow()` answers the modules once they are loaded, so a scene started after the first one (and every spec that registered them with
 *   `provideSceneGl`) starts on the same turn, with no wait.
 * - `loadSceneGl()` loads them once however many scenes ask; a failed load is forgotten, so Retry asks again.
 *
 * What it prevents: a scene that starts twice for one canvas, or never, when the chunk is slow or fails: the caller checks the canvas is still the
 * one it started for, and a rejected load is the scene's unavailable state.
 */
import type { createFaceAtlas } from './face-texture';
import type { FrameWriter } from './frame-writer';
import type { ScenePick } from './pick';
import type { createScenePainter } from './painter';
import type { createSceneFrame } from './scene-frame';

/** What the scene calls on the lazy chunk. */
export interface SceneGlModules {
  readonly createScenePainter: typeof createScenePainter;
  readonly createFaceAtlas: typeof createFaceAtlas;
  readonly createSceneFrame: typeof createSceneFrame;
  readonly FrameWriter: typeof FrameWriter;
  readonly ScenePick: typeof ScenePick;
}

let loaded: SceneGlModules | null = null;
let loading: Promise<SceneGlModules> | null = null;

/** The modules when they are already loaded, else null. */
export function sceneGlNow(): SceneGlModules | null { return loaded; }

/** Load the modules (once); a rejected load is dropped so the next ask loads again. */
export function loadSceneGl(): Promise<SceneGlModules> {
  if (loaded) return Promise.resolve(loaded);
  loading ??= Promise.all([import('./painter'), import('./face-texture'), import('./scene-frame'), import('./frame-writer'), import('./pick')]).then(
    ([p, f, s, w, k]) => (loaded = { createScenePainter: p.createScenePainter, createFaceAtlas: f.createFaceAtlas, createSceneFrame: s.createSceneFrame, FrameWriter: w.FrameWriter, ScenePick: k.ScenePick }));
  loading.catch(() => { loading = null; });
  return loading;
}

/** The specs' registration: the modules a spec imported itself, so its scenes start without a wait. */
export function provideSceneGl(modules: SceneGlModules): void { loaded = modules; }
