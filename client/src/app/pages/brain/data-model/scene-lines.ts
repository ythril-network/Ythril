/**
 * Every line the Data model scene draws (Q-1118): straight between its two boxes, or on its route at its moment of the motion (a shot revealing it,
 * a morph, the hold's crossfade from its old route). A routed line whose route never leaves its boxes is hidden.
 *
 * What it prevents: a wave of routed lines on a large plane converting every line at every frame. A line that stands still (not moving, not
 * crossfading) is drawn from the same data for as long as nothing it is made of changed, so only the lines that move are converted.
 */
import { HALF, type Vec3 } from './vec3';
import type { Camera, DrawnBox, DrawnLine, Viewport } from './scene-geometry';
import { drawRoute, routeMiddle, type Focus } from './selection';
import { OTHER_LINE_SHARE } from './look-defaults';
import { revealed, tipOf, type LineFrame } from './route-motion';
import type { Fade, LineDraw, StillLine } from './scene-types';

/** A line of fewer points than this has no piece to draw: it is hidden. */
const MIN_LINE_POINTS = 2;

/** The hold (D6, V6): a held route is applied by a crossfade this long. */
export const CROSSFADE_MS = 600;

export class LineBuilder {
  /** The lines that stood still at the last build, by key. */
  private still = new Map<string, StillLine>();

  /** Every drawn line now; `frames` holds each routed line's moment of the motion (null while the lines are drawn straight), `clock` the time they are drawn at. */
  build(
    drawn: { readonly boxes: readonly DrawnBox[]; readonly lines: readonly DrawnLine[] }, f: Focus | null, frames: ReadonlyMap<string, LineFrame<Vec3>> | null,
    fade: Fade | null, clock: number, cam: Camera, size: Viewport,
  ): LineDraw[] {
    const { boxes, lines } = drawn, byId = new Map(boxes.map((b) => [b.node.id, b]));
    const k = fade ? Math.min(1, Math.max(0, (clock - fade.t0) / CROSSFADE_MS)) : 1;
    const kept = new Map<string, StillLine>();
    const out = lines.map((l): LineDraw => {
      const op = f && !f.core.has(l.a) && !f.core.has(l.b) ? l.op * OTHER_LINE_SHARE : l.op;
      const fr = frames?.get(l.key), A = byId.get(l.a), B = byId.get(l.b);
      // a line standing still (not moving, not crossfading) is drawn from the same data as long as nothing it is made of changed: the route's
      // frame object stays the same while it stands, so a wave on a large plane converts only the lines that move
      // (a crossfade fades only the lines whose route changed: a line whose route is the one it fades from stands still in it)
      const standing = !fr || (fr.motion === null && !(fade && k < 1 && fade.from.get(l.key) !== fr.route)), was = standing ? this.still.get(l.key) : undefined;
      if (was && was.fr === fr && was.l === l && was.A === A && was.B === B && was.cam === cam && was.size === size && was.op === op) { kept.set(l.key, was); return was.out; }
      const built = this.line(l, op, fr, A, B, cam, size, fade, k);
      if (standing) kept.set(l.key, { fr, l, A, B, cam, size, op, out: built });
      return built;
    });
    this.still = kept;
    return out;
  }

  /** One line as it is drawn now: on its route at its moment of the motion when it has one, else straight between its boxes. */
  private line(
    l: DrawnLine, op: number, fr: LineFrame<Vec3> | undefined, A: DrawnBox | undefined, B: DrawnBox | undefined, cam: Camera, size: Viewport, fade: Fade | null, k: number,
  ): LineDraw {
    if (fr && A && B) {
      const r = drawRoute(fr.route, A, B, cam, size);
      const hiddenRoute = { line: l, hidden: true, op, pts: null, route: fr.route, x1: l.x1, y1: l.y1, x2: l.x2, y2: l.y2, mx: l.mx, my: l.my, z1: l.z1, z2: l.z2, screen: null, motion: null, delay: 0, k: 1, from: null, count: null, electron: null } as const;
      if (!r) return hiddenRoute;
      const n = r.screen.length, mid = routeMiddle(r);
      const was = fade && k < 1 ? fade.from.get(l.key) : undefined;
      const crossing = !!was && was !== fr.route;
      const old = crossing ? drawRoute(was, A, B, cam, size) : null;
      const shot = fr.share !== null;
      const pts = shot ? revealed(r.pts, fr.share!, fr.fromEnd) : r.pts;
      const flying = fr.electron && shot && fr.share! > 0 && fr.share! < 1;
      return {
        line: l, hidden: pts.length < MIN_LINE_POINTS, op, pts, route: fr.route,
        x1: r.screen[0]![0], y1: r.screen[0]![1], x2: r.screen[n - 1]![0], y2: r.screen[n - 1]![1], mx: mid.x, my: mid.y, z1: r.z[0]!, z2: r.z[n - 1]!,
        screen: r.screen, motion: crossing || (fade && k < 1 && !was) ? 'crossfade' : fr.motion, delay: fr.delay,
        k: crossing || (fade && k < 1 && !was) ? k : 1, from: old ? old.pts : null,
        count: fr.motion === 'shoot' ? null : { p: mid.p, z: mid.z }, electron: flying ? tipOf(r.pts, fr.share!, fr.fromEnd) : null,
      };
    }
    return {
      line: l, hidden: l.hidden, op, pts: l.hidden ? null : [l.e1, l.e2], route: null,
      x1: l.x1, y1: l.y1, x2: l.x2, y2: l.y2, mx: l.mx, my: l.my, z1: l.z1, z2: l.z2, screen: null, motion: null, delay: 0, k: 1, from: null,
      count: { p: l.e1, to: l.e2, z: (l.z1 + l.z2) * HALF }, electron: null,
    };
  }
}
