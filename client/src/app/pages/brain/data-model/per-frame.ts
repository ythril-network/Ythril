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
