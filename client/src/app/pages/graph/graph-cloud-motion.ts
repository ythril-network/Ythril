/**
 * The Graph tab's camera and what moves it over time: a flight to a framing and the pull's progress (bundle-441: moved out of
 * `GraphCloudComponent`, which the code-size ratchet holds at its limit, along the seam between the motion and what it moves).
 *
 * The tab asks for a framing (`flyToFit`), a move by hand (`moveByHand`) or a pull forward or back (`startPull`), and advances everything
 * once per frame (`step`). The pull's layout and the positions it yields stay the tab's: this answers only how far the pull has gone.
 *
 * ## What it prevents
 *
 * - A camera undone by the tab: a move by hand ends the flight under way, marks the camera moved (a streamed layout step then no longer fits
 *   it back) and forgets the framing (a resize then no longer frames it again).
 * - A flight or a pull that animates for a reader who prefers reduced motion: both land at the next frame (R31).
 * - A pull that jumps: a pull started while another is under way starts from where that one is.
 */
import { DEFAULT_CAMERA, ease, fitCamera, flyTo, type Flight, type OrbitCamera } from '../../core/graph-cloud/camera';
import { prefersReducedMotion } from '../../core/prefers-reduced-motion';

/** How long a pull forward, or back, takes, ms; reduced motion lands it at once. */
export const PULL_MS = 650;

/**
 * Whether two neighbourhoods hold the same records in the same order, so a pull laid out for one still stands for the other (vet g2 P2); a
 * walk answers a fresh list, so identity says nothing (bundle-443: moved here out of `GraphCloudComponent`, held at its size limit).
 */
export function sameMembers(a: Int32Array, b: Int32Array): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) return false;
  return true;
}

/** What the camera was last flown to frame: a resize of the stage frames it again for the new size. */
interface Framing { readonly positions: Float32Array; readonly members: ArrayLike<number> | null; }

/** One tab's camera and its motion. */
export class CloudMotion {
  camera: OrbitCamera = DEFAULT_CAMERA;
  /** How far the pull forward has gone: 0 is the cloud's own layout, 1 the neighbourhood pulled in front. */
  pullT = 0;
  /** The reader moved the camera by hand since the cloud was shown. */
  private moved = false;
  private fitted: Framing | null = null;
  private flight: { f: Flight; start: number } | null = null;
  private pulling: { from: number; to: number; start: number } | null = null;

  /** Whether a flight is under way. */
  get flying(): boolean { return this.flight !== null; }

  /** Whether the pull is at, or on its way to, the pulled-forward layout. */
  get pulledOrPulling(): boolean { return this.pulling ? this.pulling.to === 1 : this.pullT === 1; }

  /** Whether the pull is under way. */
  get pullMoving(): boolean { return this.pulling !== null; }

  /** Fly to the camera that frames `members` of `positions` (all when null) on a stage of `size`, turned as `from` is turned. */
  flyToFit(positions: Float32Array, members: ArrayLike<number> | null, size: readonly [number, number], from: OrbitCamera = this.camera): void {
    const to = fitCamera(from, positions, members, size[0], size[1]);
    this.flight = { f: flyTo(this.camera, to, prefersReducedMotion()), start: -1 };
    this.fitted = { positions, members };
  }

  /** The stage changed size: what the camera framed is framed again for the size now; a camera moved by hand stays. */
  refit(size: readonly [number, number]): void {
    if (this.fitted) this.flyToFit(this.fitted.positions, this.fitted.members, size);
  }

  /** A cleared pick leaves the camera where it is: nothing for a resize to frame again. */
  forgetFraming(): void { this.fitted = null; }

  /** The first picture of a cloud, or a streamed layout step: framed whole from the default view, unless the reader moved the camera. */
  frameWhole(positions: Float32Array, size: readonly [number, number]): void {
    if (!this.moved) this.camera = fitCamera(DEFAULT_CAMERA, positions, null, size[0], size[1]);
  }

  /** The reader moved the camera: the flight under way ends, and neither a layout step nor a resize puts it back. */
  moveByHand(to: (camera: OrbitCamera) => OrbitCamera): void {
    this.flight = null;
    this.moved = true;
    this.fitted = null;
    this.camera = to(this.camera);
  }

  /** The flight under way ends where it is (Enter, a failed frame). */
  stopFlight(): void { this.flight = null; }

  /** Pull forward (`to` 1) or back (`to` 0), from where the pull is now. */
  startPull(to: number): void { this.pulling = { from: this.pullT, to, start: -1 }; }

  /** Advance to `now`: answers whether the camera moved, and whether the pull did. */
  step(now: number): { camera: boolean; pull: boolean } {
    const moved = { camera: false, pull: false };
    if (this.flight) {
      if (this.flight.start < 0) this.flight.start = now;
      const t = now - this.flight.start;
      this.camera = this.flight.f.at(t);
      if (this.flight.f.done(t)) this.flight = null;
      moved.camera = true;
    }
    const p = this.pulling;
    if (p) {
      if (p.start < 0) p.start = now;
      const span = prefersReducedMotion() ? 0 : PULL_MS;
      const k = span > 0 ? Math.min(1, (now - p.start) / span) : 1;
      this.pullT = k >= 1 ? p.to : p.from + (p.to - p.from) * ease(k);
      if (k >= 1) this.pulling = null;
      moved.pull = true;
    }
    return moved;
  }

  /** The cloud went, or a frame failed: no flight, no pull under way; `all` also forgets the camera's history and the pull's progress. */
  stop(all: boolean): void {
    this.flight = null;
    this.pulling = null;
    if (!all) return;
    this.fitted = null;
    this.moved = false;
    this.pullT = 0;
  }
}
