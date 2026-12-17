/**
 * How a pick's lines move from one routing step to the next (Q-1115, layout B as the owner green-lit it), for the 3D scene and the phone view
 * alike. The router hands over its steps one by one (`routeInSteps`, Q-1114); each is diffed with the lines drawn:
 *
 * - a line new in the step shoots: it is revealed from its end nearer the picked box, behind an electron, the lines leaving in order of that
 *   distance, {@link WAVE_GAP_MS} apart and the whole wave within {@link WAVE_MAX_MS}, each shot {@link SHOT_MS} long. Above
 *   {@link ELECTRON_CAP} lines in the plane (not in the step in hand) only the picked box's own lines carry an electron; the rest are revealed plainly;
 * - a line whose points changed morphs to its new path in {@link MORPH_MS}, its points padded to the same count; a line still moving glides on
 *   from where it is drawn now; a shot that has not left yet stays a shot, on the new route;
 * - a line gone from the step is dropped; a line unchanged (the router hands its final plane over twice) is no change.
 *
 * The newest step always wins: there is no queue. Without motion (reduced motion, or a page that cannot animate) each step replaces the last at
 * once. Time is the caller's clock: `frame(now)` says where every line is drawn at `now`, and the caller's own frame loop asks it while `busy`.
 *
 * ## What it prevents
 *
 * The scene and the phone view each deciding what a step changes: a final plane handed over twice that shoots every line again, a slow old shot
 * that keeps playing under a newer step, or one view with electrons above the cap.
 */

/** A point in the caller's space: [x, y] on the phone, [x, y, z] in the scene's volume. */
export type MotionPoint = readonly number[];
/**
 * A line as the step routes it: its two boxes and its points, the first at `a`. `P` is the caller's point type (the scene's `Vec3`): the points
 * the motion draws between two of them are of the same shape, so a caller reads a frame's route as it gave it, with no cast.
 */
export interface MotionRoute<P extends MotionPoint = MotionPoint> { readonly a: string; readonly b: string; readonly pts: readonly P[] }

/** Layout B's timing (mockup-1115, layout-b.html): one shot, the gap between two shots, the longest wave, and a morph, ms. */
export const SHOT_MS = 350, WAVE_GAP_MS = 15, WAVE_MAX_MS = 600, MORPH_MS = 250;
/** Above this many lines in a step, only the picked box's own lines carry an electron (the mockup critique's finding at 90 lines). */
export const ELECTRON_CAP = 40;

/** How a line stands at a moment: its route (a morph's in-between path), and while it shoots, the share of it revealed so far. */
export interface LineFrame<P extends MotionPoint = MotionPoint> {
  readonly route: MotionRoute<P>;
  readonly motion: 'shoot' | 'morph' | null;
  /** The share of the line revealed, 0 to 1, while it shoots; null when it is drawn whole. */
  readonly share: number | null;
  /** The shot runs from the line's last point toward its first (its `b` end is the one nearer the picked box). */
  readonly fromEnd: boolean;
  /** An electron rides the tip of the shot. */
  readonly electron: boolean;
  /** When the shot leaves after the step was drawn, ms. */
  readonly delay: number;
}

interface Shot { readonly kind: 'shoot'; readonly t0: number; readonly delay: number; readonly fromEnd: boolean; readonly electron: boolean }
interface Morph<P extends MotionPoint> { readonly kind: 'morph'; readonly t0: number; readonly from: readonly P[]; readonly to: readonly P[] }

/** When a motion ends, ms on the caller's clock: a shot after its delay and its length, a morph after its length. */
const endOf = (m: Shot | Morph<MotionPoint>): number => m.t0 + (m.kind === 'shoot' ? m.delay + SHOT_MS : MORPH_MS);

/**
 * What a step needs to know of the pick: whether to animate, the picked boxes, where the picked box stands in the routes' space, and how many
 * lines the whole plane holds (the router's last step routes that many): the electron cap goes by the plane, not by the step in hand, so an early
 * small step of a large plane carries no more electrons than its last step will.
 */
export interface StepContext { readonly motion: boolean; readonly core: ReadonlySet<string>; readonly origin: MotionPoint | null; readonly lines: number }

/** The hairline fills half at the first step, then half of what is left at each step, and whole at the last (the router names no step count). */
const HAIR_PER_STEP = 0.5;
/** How far the hairline stands after step `index` (`last` marks the end): the one rule the scene's and the phone view's hairlines share. */
export const routeProgressOf = (index: number, last: boolean): number => (last ? 1 : 1 - HAIR_PER_STEP ** (index + 1));

const HALF = 0.5;
const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));
/** Ease in and out, as the mockup's morph (the scene's hover fade and crossfade ease by it too). */
export const easeInOut =(u: number): number => (u < HALF ? 2 * u * u : 1 - ((-2 * u + 2) ** 2) / 2);
const distance = (p: MotionPoint, q: MotionPoint): number => Math.hypot(...p.map((v, i) => v - (q[i] ?? 0)));
const samePoints = (p: readonly MotionPoint[], q: readonly MotionPoint[]): boolean =>
  p.length === q.length && p.every((a, i) => a.length === q[i]!.length && a.every((v, k) => v === q[i]![k]));
/** The point `k` of the way from `p` to `q`: of `p`'s shape (every point of one motion has the one length, a `Vec3` among them). */
const lerp = <P extends MotionPoint>(p: P, q: MotionPoint, k: number): P => p.map((v, i) => v + ((q[i] ?? v) - v) * k) as unknown as P;
/** A point list padded to `n` points by repeating its last one. */
const padded = <P extends MotionPoint>(pts: readonly P[], n: number): P[] => [...pts, ...Array.from({ length: Math.max(0, n - pts.length) }, () => pts[pts.length - 1]!)];

/** Each piece's share revealed when `share` of the polyline's length is, from its start or (`fromEnd`) from its end. */
export function revealShares(pts: readonly MotionPoint[], share: number, fromEnd: boolean): number[] {
  const lens = pts.slice(1).map((p, i) => distance(pts[i]!, p)), total = lens.reduce((s, l) => s + l, 0);
  let left = clamp01(share) * total;
  const order = fromEnd ? [...lens.keys()].reverse() : [...lens.keys()], out = lens.map(() => 0);
  for (const i of order) {
    const l = lens[i]!;
    out[i] = l > 0 ? clamp01(left / l) : left > 0 ? 1 : 0;
    left = Math.max(0, left - l);
  }
  return out;
}

/** The tip of a shot: the point `share` of the way along the polyline, from its start or (`fromEnd`) from its end. */
export function tipOf<P extends MotionPoint>(pts: readonly P[], share: number, fromEnd: boolean): P {
  const r = revealed(pts, share, fromEnd);
  if (!r.length) return fromEnd ? pts[pts.length - 1]! : pts[0]!;
  return fromEnd ? r[0]! : r[r.length - 1]!;
}

/** The part of a polyline revealed: its points from the shot's start up to the tip, in the line's own order; none before the shot leaves. */
export function revealed<P extends MotionPoint>(pts: readonly P[], share: number, fromEnd: boolean): P[] {
  const shares = revealShares(pts, share, fromEnd), out: P[] = [];
  if (!fromEnd) {
    for (let i = 0; i < shares.length && shares[i]! > 0; i++) { if (!out.length) out.push(pts[i]!); out.push(lerp(pts[i]!, pts[i + 1]!, shares[i]!)); }
    return out;
  }
  for (let i = shares.length - 1; i >= 0 && shares[i]! > 0; i--) { if (!out.length) out.unshift(pts[i + 1]!); out.unshift(lerp(pts[i + 1]!, pts[i]!, shares[i]!)); }
  return out;
}

export class RouteMotion<P extends MotionPoint = MotionPoint> {
  private drawn = new Map<string, MotionRoute<P>>();
  private readonly moving = new Map<string, Shot | Morph<P>>();
  private readonly stills = new WeakMap<MotionRoute<P>, LineFrame<P>>();

  /** The routes of the newest step, as drawn once every motion has ended. */
  routes(): ReadonlyMap<string, MotionRoute<P>> { return this.drawn; }

  /** Whether a line is still moving at `now` (a shot not yet ended, a morph not yet arrived). */
  busy(now: number): boolean {
    for (const [, m] of this.moving) if (now < endOf(m)) return true;
    return false;
  }

  /** Forget every line: a new pick starts on an empty plane. */
  clear(): void { this.drawn = new Map(); this.moving.clear(); }

  /** Drop the motions that have ended by `now`, so a settled line costs nothing. */
  prune(now: number): void {
    for (const [k, m] of [...this.moving]) if (now >= endOf(m)) this.moving.delete(k);
  }

  /**
   * Take a step at `now`: new lines shoot in a wave, changed lines morph from where they are drawn now, gone lines are dropped, unchanged lines
   * stay as they are. Answers whether anything changed.
   */
  step(next: ReadonlyMap<string, MotionRoute<P>>, now: number, ctx: StepContext): boolean {
    const fresh: string[] = [], current = this.frame(now), drawn = new Map(next);
    let changed = this.dropGone(next);
    for (const [k, r] of next) {
      const was = this.drawn.get(k);
      if (!was) { fresh.push(k); continue; }
      // a line the step leaves as it is keeps its route object, so what is cached by it stays valid
      if (samePoints(was.pts, r.pts)) { drawn.set(k, was); continue; }
      changed = true;
      this.morph(k, r, was, current.get(k), now, ctx);
    }
    this.drawn = drawn;
    if (!fresh.length) return changed;
    this.wave(fresh, next, now, ctx);
    return true;
  }

  /** The lines the step no longer holds go; answers whether any did. */
  private dropGone(next: ReadonlyMap<string, MotionRoute<P>>): boolean {
    let dropped = false;
    for (const k of [...this.drawn.keys()]) if (!next.has(k)) { this.moving.delete(k); dropped = true; }
    return dropped;
  }

  /** A line whose points changed: it morphs to its new path from where it is drawn now (`shown`), or at once without motion. */
  private morph(k: string, r: MotionRoute<P>, was: MotionRoute<P>, shown: LineFrame<P> | undefined, now: number, ctx: StepContext): void {
    if (!ctx.motion) { this.moving.delete(k); return; }
    const waiting = this.moving.get(k);
    // a shot that has not left yet stays a shot, now on the new route: nothing of it has been drawn to glide from
    if (waiting?.kind === 'shoot' && now < waiting.t0 + waiting.delay) return;
    const from = shown?.share != null ? revealed(shown.route.pts, shown.share, shown.fromEnd) : (shown?.route.pts ?? was.pts);
    const n = Math.max(from.length || 1, r.pts.length);
    this.moving.set(k, { kind: 'morph', t0: now, from: padded(from.length ? from : [r.pts[0]!], n), to: padded(r.pts, n) });
  }

  /** The lines new in the step shoot from the end nearer the picked box, nearer lines first, behind an electron (the cap decides whose). */
  private wave(fresh: readonly string[], next: ReadonlyMap<string, MotionRoute<P>>, now: number, ctx: StepContext): void {
    if (!ctx.motion) { for (const k of fresh) this.moving.delete(k); return; }
    const nearer = (r: MotionRoute<P>): { d: number; fromEnd: boolean } => {
      const o = ctx.origin, first = r.pts[0]!, last = r.pts[r.pts.length - 1]!;
      if (!o) return { d: 0, fromEnd: false };
      const d0 = distance(first, o), d1 = distance(last, o);
      return d1 < d0 ? { d: d1, fromEnd: true } : { d: d0, fromEnd: false };
    };
    const order = fresh.map((k) => ({ k, r: next.get(k)!, ...nearer(next.get(k)!) })).sort((p, q) => p.d - q.d || (p.k < q.k ? -1 : p.k > q.k ? 1 : 0));
    const gap = Math.min(WAVE_GAP_MS, WAVE_MAX_MS / Math.max(order.length - 1, 1)), capped = Math.max(ctx.lines, next.size) > ELECTRON_CAP;
    order.forEach((w, i) => this.moving.set(w.k, {
      kind: 'shoot', t0: now, delay: i * gap, fromEnd: w.fromEnd, electron: !capped || ctx.core.has(w.r.a) || ctx.core.has(w.r.b),
    }));
  }

  /** Where every line of the newest step is drawn at `now`. */
  frame(now: number): Map<string, LineFrame<P>> {
    const out = new Map<string, LineFrame<P>>();
    for (const [k, r] of this.drawn) {
      const m = this.moving.get(k);
      if (m?.kind === 'shoot' && now < endOf(m)) {
        out.set(k, { route: r, motion: 'shoot', share: clamp01((now - m.t0 - m.delay) / SHOT_MS), fromEnd: m.fromEnd, electron: m.electron, delay: m.delay });
      } else if (m?.kind === 'morph' && now < endOf(m)) {
        const e = easeInOut(clamp01((now - m.t0) / MORPH_MS));
        out.set(k, { route: { a: r.a, b: r.b, pts: m.from.map((p, i) => lerp(p, m.to[i]!, e)) }, motion: 'morph', share: null, fromEnd: false, electron: false, delay: 0 });
      } else {
        // one frame object per standing route: a caller that caches by it (the scene's line views) sees the same object while the line stands still
        let still = this.stills.get(r);
        if (!still) { still = { route: r, motion: null, share: null, fromEnd: false, electron: false, delay: 0 }; this.stills.set(r, still); }
        out.set(k, still);
      }
    }
    return out;
  }
}
