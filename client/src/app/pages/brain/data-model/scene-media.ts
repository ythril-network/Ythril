/**
 * The reader's two display settings the Data model's drawings follow, read in one place (Q-1118 pre-ship lens, L-A2): reduced motion and forced
 * colours.
 *
 * - `noMotionNow()`: whether every move of the drawings should jump: the reader asks for reduced motion, or the page cannot animate or cannot tell
 *   (no `matchMedia` or no `requestAnimationFrame`), which is then no motion rather than a move that never ends. The 3D scene and the phone view
 *   both follow it live through `watchSceneMedia` (Q-1115), so the two never disagree on whether a line shoots; core/prefers-reduced-motion.ts answers only the reader's wish and
 *   animates where it cannot ask, which a frame-driven drawing cannot do.
 * - `watchSceneMedia(onChange)`: both settings, live: `reduced` and `forcedColours` are current at each read, `onChange` runs after each change,
 *   `stop()` ends it.
 *
 * What it prevents: the painter and the scene each watching on their own, so that after one live change of the setting the scene went on
 * animating a pulse the painter held still. The scene watches and writes both into each frame it hands the painter, which draws by the frame.
 */
import { watchMedia, type MediaWatch } from '../../../core/media-query';

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';
const FORCED_COLOURS = '(forced-colors: active)';

/** Whether the drawings should not move: reduced motion asked for, or the page cannot animate or cannot tell. */
export function noMotionNow(): boolean {
  const w = globalThis as { matchMedia?: (q: string) => { matches: boolean }; requestAnimationFrame?: unknown };
  return typeof w.matchMedia !== 'function' || typeof w.requestAnimationFrame !== 'function' || w.matchMedia(REDUCED_MOTION).matches;
}

export interface SceneMedia {
  /** Whether the drawings should not move now. */
  readonly reduced: boolean;
  /** Whether the page is in forced colours now. */
  readonly forcedColours: boolean;
  /** Stop following; safe to call more than once. */
  stop(): void;
}

export function watchSceneMedia(onChange: () => void): SceneMedia {
  let reduced = noMotionNow(), forced = false;
  const reducedWatch: MediaWatch = watchMedia(REDUCED_MOTION, () => { reduced = noMotionNow(); onChange(); });
  const forcedWatch: MediaWatch = watchMedia(FORCED_COLOURS, (m) => { forced = m; onChange(); });
  forced = forcedWatch.matches;
  return {
    get reduced() { return reduced; },
    get forcedColours() { return forced; },
    stop(): void { reducedWatch.stop(); forcedWatch.stop(); },
  };
}
