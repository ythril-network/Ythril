/**
 * Holds what a routing host hands a view between two animation frames (Q-1115, speed round), for the 3D scene and the phone view alike.
 *
 * A host hands over a step as soon as the router has one, a few times a second at best and in bursts when the page was busy; drawing one costs the
 * page a change-detection pass over the whole view, so 166 steps of a 120-type pick cost 3.7 s of it. The pump keeps the newest step and the newest
 * progress and gives them out once per frame: `step` and `progress` only note them, `take` hands the newest of each and forgets them. A step that a
 * newer one replaced is never converted into lines, and a view draws at most one step per animation frame. A step that finds no frame taken since the
 * last `take` (the view is idle, as when the pick's first step arrives) is drawn at once, so the first lines do not wait for a frame; any other step
 * asks the view for a frame, whose `frame()` call lets the next one through. A step drawn as it arrived reaches the screen at the next paint, which
 * follows the next frame's callbacks, so that frame hands out nothing (`pending` is false, a frame is asked for again) and the one after it does: two
 * steps are never drawn before one paint.
 *
 * ## What it prevents
 *
 * Each view pacing the host its own way: one that converts and draws every step it is handed, another that forgets the progress between two states.
 */
import type { RoutedPlane } from '../../../core/diagram-layout';
import type { RouteStepsHost } from './route-steps-token';

/** What a view asks of the routing host through its pump: the plane and its pairs, the routing's own abort, the channel, and the view's two reactions. */
export interface PumpedRouting {
  readonly host: RouteStepsHost;
  readonly plan: Parameters<RouteStepsHost>[0];
  readonly pairs: Parameters<RouteStepsHost>[1];
  readonly pump: RoutePump;
  readonly ctl: AbortController;
  readonly channel: string;
  /** The view takes what the pump holds (`pump.takeFor`) and draws it. */
  readonly takeStep: () => void;
  /** The routing failed and its abort had not come: the view ends what it shows of the routing (the pump is reset first, and the failure reported after). */
  readonly onFailed: () => void;
}

/**
 * Routes a plane through the host with the guards both views need and none may drop: a step or progress of a routing already aborted is dropped here,
 * whatever the host does, so a slow old pick never draws on the new pick's plane; the rest is held by the pump, one step a frame; and a routing that
 * failed (its abort not having come) forgets the step held for the frame, tells the view, and reports the failure, never throwing it at the page.
 */
export function routeThroughPump({ host, plan, pairs, pump, ctl, channel, takeStep, onFailed }: PumpedRouting): void {
  host(plan, pairs, (plane, index, last) => { if (!ctl.signal.aborted && pump.step(plane, index, last)) takeStep(); }, ctl.signal, {
    channel, onProgress: (index) => { if (!ctl.signal.aborted && pump.progress(index)) takeStep(); },
  }).catch((e: unknown) => {
    if (ctl.signal.aborted) return;
    pump.reset();
    onFailed();
    (globalThis as { reportError?: (e: unknown) => void }).reportError?.(e);
  });
}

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
  /**
   * A step was handed out as it arrived, outside a frame, and no frame has run since: it reaches the screen at the next paint, which follows the next
   * frame's callbacks, so a step held for that frame would be drawn before the same paint and the first never seen.
   */
  private drawnAsArrived = false;
  /** The frame now running is the one before the paint of a step drawn as it arrived: it hands out nothing (`pending` is false), and asks for the next. */
  private gated = false;

  /** `ask` has the view run a frame (its `requestAnimationFrame` loop) in which it calls `frame` and then `take`. */
  constructor(private readonly ask: () => void) {}

  /** The host handed a new state. Answers true when the view should `take` it now (no step was drawn since the last frame). */
  step(plane: RoutedPlane, index: number, last: boolean): boolean {
    this.held = { plane, index, last };
    this.heldIndex = index;
    return this.drawNowOrAskForFrame();
  }

  /** The host handed a step with nothing new to draw. Answers true when the view should `take` it now. */
  progress(index: number): boolean {
    this.heldIndex = index;
    return this.drawNowOrAskForFrame();
  }

  /** The view's animation frame runs: what arrives from now on may be taken as it arrives. */
  frame(): void {
    this.framed = true;
    this.gated = this.drawnAsArrived;
    this.drawnAsArrived = false;
    if (this.gated && (this.held !== null || this.heldIndex !== null)) this.ask();
  }

  /** Whether a step or progress is held for this frame to hand out: false in the frame before the paint of a step drawn as it arrived. */
  pending(): boolean { return !this.gated && (this.held !== null || this.heldIndex !== null); }

  /** Forget what is held: a new routing starts, and a step of the one before is nobody's. */
  reset(): void {
    this.held = null;
    this.heldIndex = null;
    this.framed = true;
    this.drawnAsArrived = false;
    this.gated = false;
  }

  /** The newest step and step index held, once. */
  take(): PumpTake {
    const t: PumpTake = { step: this.held, index: this.heldIndex };
    this.held = null;
    this.heldIndex = null;
    this.framed = false;
    return t;
  }

  /**
   * What `take` gives, to a routing that is still live: the held step and progress are forgotten either way, but a routing that failed or was aborted
   * (`run`; null when there is none) is given nothing, so a step held when it ended is never drawn.
   */
  takeFor(run: { readonly failed: boolean; readonly ctl: AbortController } | null): PumpTake | null {
    const t = this.take();
    return run && !run.failed && !run.ctl.signal.aborted ? t : null;
  }

  /** True when what arrived may be drawn as it arrives (no frame was taken since the last `take`); else a frame is asked for, in which it is. */
  private drawNowOrAskForFrame(): boolean {
    if (this.framed) { this.drawnAsArrived = true; return true; }
    this.ask();
    return false;
  }
}
