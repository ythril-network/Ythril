/**
 * The orthogonal router of the focus plane (Q-1048): layout B's router (fewest-corner routes, ports in the order of their targets, corridors
 * sized by demand) in typed form, carrying its guarantee that no line ends in empty space.
 *
 * Asserted for EVERY routed line of every y-flows focus plane (each type, each pair of two types) and of every focus plane of the 120-type
 * synthetic model, not a sample: both ends lie on a face of their own box, and every segment is horizontal or vertical. The Phase neighbourhood
 * (Phase and its lines to its neighbours) routes with 0 crossings.
 */
import { describe, expect, it } from 'vitest';
import { focusPlane, type FocusSelection } from './focus-plane';
import { routeFocusPlane, type RoutedPlane, type RouteBox, type RoutePoint } from './orthogonal-router';
import { placeTypes3d } from './placement-3d';
import { syntheticModel } from './synthetic-model.fixture';
import { YFLOWS_MODEL, type DiagramModelFixture } from './yflows-model.fixture';

const CARD = 208, VIEW = { width: 1280, height: 720 }, EPS = 1e-6;

function planesOf(model: DiagramModelFixture, withPairs: boolean): { label: string; routed: RoutedPlane }[] {
  const P = placeTypes3d(model, { cardWidth: CARD });
  const homes = new Map(model.names.map((n, i) => [n, P[i]] as const)), heights = new Map(model.names.map((n, i) => [n, model.heights[i]] as const));
  const sels: [string, FocusSelection][] = model.names.map((n) => [n, { kind: 'type', name: n }]);
  if (withPairs) for (const [a, b] of model.pairs) if (a !== b) sels.push([`${a} / ${b}`, { kind: 'pair', a, b }]);
  return sels.map(([label, selection]) => ({ label, routed: routeFocusPlane(focusPlane({ homes, heights, pairs: model.pairs, selection, view: VIEW, cardWidth: CARD }), model.pairs) }));
}

/** Where a point lies on a box: 'L', 'R', 'T' or 'B' for a face (corners included), '' when on none. */
function faceOf(p: RoutePoint, b: RouteBox): string {
  const inY = p.y >= b.y - EPS && p.y <= b.y + b.h + EPS, inX = p.x >= b.x - EPS && p.x <= b.x + b.w + EPS;
  if (inY && Math.abs(p.x - b.x) <= EPS) return 'L';
  if (inY && Math.abs(p.x - (b.x + b.w)) <= EPS) return 'R';
  if (inX && Math.abs(p.y - b.y) <= EPS) return 'T';
  if (inX && Math.abs(p.y - (b.y + b.h)) <= EPS) return 'B';
  return '';
}

/** Proper crossings of two orthogonal polylines: a horizontal and a vertical segment meeting inside both. */
function crossings(P: readonly RoutePoint[], Q: readonly RoutePoint[]): number {
  let c = 0;
  const segs = (R: readonly RoutePoint[]) => R.slice(1).map((p, i) => [R[i], p] as const);
  for (const [a, b] of segs(P)) for (const [u, v] of segs(Q)) {
    const [h, w] = a.y === b.y && u.x === v.x ? [[a, b], [u, v]] : a.x === b.x && u.y === v.y ? [[u, v], [a, b]] : [null, null];
    if (!h || !w) continue;
    const y = h[0].y, x = w[0].x;
    if (x > Math.min(h[0].x, h[1].x) + EPS && x < Math.max(h[0].x, h[1].x) - EPS && y > Math.min(w[0].y, w[1].y) + EPS && y < Math.max(w[0].y, w[1].y) - EPS) c++;
  }
  return c;
}

function checkPlanes(label: string, planes: { label: string; routed: RoutedPlane }[]) {
  it(`${label}: every line between two boxes of the plane is routed, both ends on a face of its own box, every segment horizontal or vertical`, () => {
    let lines = 0, badEnd = 0, badSeg = 0, missing = 0, who = '';
    for (const { label: plane, routed } of planes) {
      for (const e of routed.edges) {
        const pts = routed.paths.get(e.key);
        if (!pts || pts.length < 2) { missing++; who ||= `${plane}: ${e.key} has no route`; continue; }
        lines++;
        const A = routed.boxes.get(e.a)!, B = routed.boxes.get(e.b)!;
        if (!faceOf(pts[0], A) || !faceOf(pts[pts.length - 1], B)) { badEnd++; who ||= `${plane}: ${e.key} ends ${JSON.stringify([pts[0], pts[pts.length - 1]])}`; }
        for (let i = 0; i + 1 < pts.length; i++) if (Math.abs(pts[i].x - pts[i + 1].x) > EPS && Math.abs(pts[i].y - pts[i + 1].y) > EPS) { badSeg++; who ||= `${plane}: ${e.key} segment ${i} is slanted`; }
      }
    }
    console.log(`${label}: ${planes.length} focus planes, ${lines} routed lines, ${badEnd} ending off a face, ${badSeg} slanted segments, ${missing} unrouted${who ? ` (${who})` : ''}`);
    expect(lines).toBeGreaterThan(planes.length);
    expect({ missing, badEnd, badSeg, who }).toEqual({ missing: 0, badEnd: 0, badSeg: 0, who: '' });
  });
}

describe('routeFocusPlane', () => {
  const yflows = planesOf(YFLOWS_MODEL, true);
  checkPlanes('y-flows, every type and every pair', yflows);
  checkPlanes('120-type synthetic model, every type', planesOf(syntheticModel(120, 240), false));

  it('routes the Phase neighbourhood (Phase and its lines to its neighbours) with 0 crossings', () => {
    const { routed } = yflows.find((p) => p.label === 'Phase')!;
    const own = routed.edges.filter((e) => e.a === 'Phase' || e.b === 'Phase').map((e) => routed.paths.get(e.key)!);
    const all = routed.edges.map((e) => routed.paths.get(e.key)!);
    const count = (L: RoutePoint[][]) => { let c = 0; for (let i = 0; i < L.length; i++) for (let j = i + 1; j < L.length; j++) c += crossings(L[i], L[j]); return c; };
    console.log(`Phase neighbourhood: ${own.length} lines of Phase, ${count(own)} crossings between them; ${all.length} lines on the plane in all, ${count(all)} crossings`);
    expect(own.length).toBeGreaterThan(5);
    expect(count(own)).toBe(0);
  });

  it('routes the same way on every run', () => {
    const P = placeTypes3d(YFLOWS_MODEL, { cardWidth: CARD });
    const homes = new Map(YFLOWS_MODEL.names.map((n, i) => [n, P[i]] as const)), heights = new Map(YFLOWS_MODEL.names.map((n, i) => [n, YFLOWS_MODEL.heights[i]] as const));
    const again = routeFocusPlane(focusPlane({ homes, heights, pairs: YFLOWS_MODEL.pairs, selection: { kind: 'type', name: 'Phase' }, view: VIEW, cardWidth: CARD }), YFLOWS_MODEL.pairs);
    expect([...again.paths]).toEqual([...yflows.find((p) => p.label === 'Phase')!.routed.paths]);
  });
});
