/**
 * Holds what a routing host hands a view between two animation frames (Q-1115, speed round), for the 3D scene and the phone view alike.
 *
 * A host hands over a step as soon as the router has one, a few times a second at best and in bursts when the page was busy; drawing one costs the
 * page a change-detection pass over the whole view, so 166 steps of a 120-type pick cost 3.7 s of it. The pump keeps the newest step and the newest
 * progress and gives them out once per frame: `step` and `progress` only note them, `take` hands the newest of each and forgets them. A step that a
 * newer one replaced is never converted into lines, and a view draws at most one step per animation frame. A step that finds no frame taken since the
 * last `take` (the view is idle, as when the pick's first step arrives) is drawn at once, so the first lines do not wait for a frame; any other step
 * asks the view for a frame, whose `frame()` call lets the next one through.
 *
 * ## What it prevents
 *
 * Each view pacing the host its own way: one that converts and draws every step it is handed, another that forgets the progress between two states.
 */
import type { RoutedPlane } from '../../../core/diagram-layout';

/** What the pump holds for a frame: the newest step and its place, and the newest router step (a step with nothing new counts as progress only). */
export interface PumpTake {
  readonly step: { readonly plane: RoutedPlane; readonly index: number; readonly last: boolean } | null;
  /** The router's newest step index of this frame, whether it brought a new state or not; null when nothing came. */
  readonly index: number | null;
}

export class RoutePump {
  private held: PumpTake['step'] = null;
  private heldIndex: number | null = null;
  /** A frame has run since the last `take` (or nothing was taken yet): the next step may be drawn as it arrives. */
  private framed = true;

  /** `ask` has the view run a frame (its `requestAnimationFrame` loop) in which it calls `frame` and then `take`. */
  constructor(private readonly ask: () => void) {}

  /** The host handed a new state. Answers true when the view should `take` it now (no step was drawn since the last frame). */
  step(plane: RoutedPlane, index: number, last: boolean): boolean {
    this.held = { plane, index, last };
    this.heldIndex = index;
    return this.idle();
  }

  /** The host handed a step with nothing new to draw. Answers true when the view should `take` it now. */
  progress(index: number): boolean {
    this.heldIndex = index;
    return this.idle();
  }

  /** The view's animation frame runs: what arrives from now on may be taken as it arrives. */
  frame(): void { this.framed = true; }

  /** Whether a step or progress is held for the next frame. */
  pending(): boolean { return this.held !== null || this.heldIndex !== null; }

  /** Forget what is held: a new routing starts, and a step of the one before is nobody's. */
  reset(): void {
    this.held = null;
    this.heldIndex = null;
    this.framed = true;
  }

  /** The newest step and step index held, once. */
  take(): PumpTake {
    const t: PumpTake = { step: this.held, index: this.heldIndex };
    this.held = null;
    this.heldIndex = null;
    this.framed = false;
    return t;
  }

  /** Whether a step may be drawn as it arrives; else a frame is asked for, in which it is. */
  private idle(): boolean {
    if (this.framed) return true;
    this.ask();
    return false;
  }
}
