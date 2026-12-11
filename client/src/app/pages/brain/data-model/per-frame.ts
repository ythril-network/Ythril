/**
 * Work asked for many times between two frames, done once per frame (D-96, the Q-1053 review): the scene's size changes and the pointer's moves
 * arrive faster than the browser draws, and each one used to redo the whole framing or the camera.
 *
 * ## What it answers
 *
 * `oncePerFrame(work)`: `ask()` schedules `work` for the next animation frame, however often it is called before then; `flush()` does a pending run
 * now (a pointer released between two frames must not lose its last move); `cancel()` drops a pending run (the component is destroyed).
 *
 * ## What it prevents
 *
 * Each caller scheduling its own frame, and one of them forgetting to cancel it on destroy. A page with no `requestAnimationFrame` (nothing to wait
 * for) runs the work at once, so a call is never lost.
 */
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

/**
 * Whether every move of the Data model's drawings should jump: the reader asks for reduced motion, or the page cannot animate or cannot tell (no
 * `matchMedia` or no `requestAnimationFrame`), which is then no motion rather than a move that never ends. The 3D scene and the phone view read it
 * (Q-1115), so the two never disagree on whether a line shoots; core/prefers-reduced-motion.ts answers only the reader's wish and animates where
 * it cannot ask, which a frame-driven drawing cannot do.
 */
export function prefersNoMotion(): boolean {
  const w = globalThis as { matchMedia?: (q: string) => { matches: boolean }; requestAnimationFrame?: unknown };
  return typeof w.matchMedia !== 'function' || typeof w.requestAnimationFrame !== 'function' || w.matchMedia(REDUCED_MOTION).matches;
}

export interface PerFrame {
  /** Do the work at the next frame; a second ask before then changes nothing. */
  ask(): void;
  /** Do a pending run now. */
  flush(): void;
  /** Drop a pending run. */
  cancel(): void;
}

export function oncePerFrame(work: () => void): PerFrame {
  let pending = 0;
  const cancel = (): void => { if (pending) { cancelAnimationFrame(pending); pending = 0; } };
  return {
    ask(): void {
      if (pending) return;
      if (typeof requestAnimationFrame !== 'function') { work(); return; }
      pending = requestAnimationFrame(() => { pending = 0; work(); });
    },
    flush(): void { if (pending) { cancel(); work(); } },
    cancel,
  };
}
