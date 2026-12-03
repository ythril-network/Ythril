/**
 * The orthogonal router of the focus plane (Q-1048): layout B's router (fewest-corner routes, ports in the order of their targets, corridors
 * sized by demand) in typed form, carrying its guarantee that no line ends in empty space.
 *
 * Asserted for EVERY routed line of every y-flows focus plane (each type, each pair of two types) and of every focus plane of the 120-type
 * synthetic model, not a sample: both ends lie on a face of their own box, and every segment is horizontal or vertical. On the Phase plane it
 * draws router.js's routes point for point (a fixture captured from router.js). On every y-flows focus plane it holds what the green-lit view
 * checked (spec-3d6 d and e, with its slack): the ports of each box side in the order of their targets, and no two lines that leave one box
 * side crossing within 40 px of it.
 */
import { describe, expect, it } from 'vitest';
import { focusPlane, type FocusSelection } from './focus-plane';
import { routeFocusPlane, type RoutedPlane, type RouteBox, type RoutePoint } from './orthogonal-router';
import { placeTypes3d } from './placement-3d';
import { ROUTER_JS_PHASE_PLANE } from './router-js-phase-plane.fixture';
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

type P2 = readonly [number, number];
/** Two segments crossing properly (spec-3d6's segCross): each one's ends strictly on both sides of the other. */
function segCross(a: P2, b: P2, c: P2, d: P2): boolean {
  const o = (p: P2, q: P2, r: P2) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  return o(a, b, c) * o(a, b, d) < -1e-6 && o(c, d, a) * o(c, d, b) < -1e-6;
}
function polyCross(A: readonly P2[], B: readonly P2[]): boolean {
  for (let i = 0; i + 1 < A.length; i++) for (let k = 0; k + 1 < B.length; k++) if (segCross(A[i], A[i + 1], B[k], B[k + 1])) return true;
  return false;
}
/** The first `len` px of a polyline (spec-3d6's headOf). */
function headOf(p: readonly P2[], len: number): P2[] {
  const out: P2[] = [p[0]];
  let left = len;
  for (let i = 0; i + 1 < p.length && left > 0; i++) {
    const d = Math.hypot(p[i + 1][0] - p[i][0], p[i + 1][1] - p[i][1]);
    if (d <= left) { out.push(p[i + 1]); left -= d; } else { const f = left / d; out.push([p[i][0] + (p[i + 1][0] - p[i][0]) * f, p[i][1] + (p[i + 1][1] - p[i][1]) * f]); left = 0; }
  }
  return out;
}

/**
 * spec-3d6 d and e on one plane, counted as the green-lit view counts them (y grows downwards): the box sides that carry routes, the sides whose
 * ports are out of the order of their targets (on a left or right side by height, the other end's height never going back; on a top edge left to
 * right the highest target first, on a bottom edge the lowest first), the pairs of lines leaving one side that cross within 40 px of it, and the
 * view's slack: a tenth of the sides on a plane with more than 20 sides carrying routes, none on a smaller one.
 */
function portChecks(routed: RoutedPlane): { sides: number; slack: number; order: number; cross: number; who: string } {
  const groups = new Map<string, { k: string; pt: P2; other: P2; q: P2[] }[]>();
  for (const e of routed.edges) {
    const pts = routed.paths.get(e.key)!, q = pts.map((p) => [p.x, p.y] as const);
    const ends: [string, string, P2, P2, P2[]][] = [
      [e.a, faceOf(pts[0], routed.boxes.get(e.a)!), q[0], q[q.length - 1], q],
      [e.b, faceOf(pts[pts.length - 1], routed.boxes.get(e.b)!), q[q.length - 1], q[0], q.slice().reverse()],
    ];
    for (const [box, side, pt, other, from] of ends) { const key = `${box}|${side}`; (groups.get(key) ?? groups.set(key, []).get(key)!).push({ k: e.key, pt, other, q: from }); }
  }
  let order = 0, cross = 0, who = '';
  for (const [key, g] of groups) {
    const side = key.slice(key.lastIndexOf('|') + 1), s = g.slice().sort((a, b) => (side === 'L' || side === 'R' ? a.pt[1] - b.pt[1] : a.pt[0] - b.pt[0]));
    for (let i = 0; i + 1 < s.length; i++) {
      const a = s[i].other[1], b = s[i + 1].other[1];
      if (!(side === 'B' ? a >= b - 1.5 : a <= b + 1.5)) { order++; who ||= `${key}: ${s[i].k} before ${s[i + 1].k}`; }
    }
    for (let i = 0; i < s.length; i++) for (let j = i + 1; j < s.length; j++) if (polyCross(headOf(s[i].q, 40), headOf(s[j].q, 40))) { cross++; who ||= `${key}: ${s[i].k} x ${s[j].k}`; }
  }
  return { sides: groups.size, slack: groups.size > 20 ? Math.ceil(0.1 * groups.size) : 0, order, cross, who };
}

/**
 * The y-flows planes on which router.js itself has more lines crossing near a box side than the view's slack, with router.js's own count
 * (measured by E:/TMP/Ythril/scratch/d96/make-router-fixture.mts over router.js on every y-flows plane). The green-lit view checked 3d6 e on
 * Phase and Flow only, which are within the slack; on these planes the port is held to router.js's count, never above it.
 */
const ROUTER_JS_NEAR_CROSSINGS: Readonly<Record<string, number>> = {
  'Jev-Decision': 4, Convention: 1, Assignment: 1, Pitfall: 1, 'Argument / Jev-Decision': 1, 'Artifact / Check-Item': 4, 'Artifact / Work-Item': 5,
  'Assignment / Check-Item': 5, 'Assignment / Convention': 1, 'Assignment / Gate': 6, 'Assignment / Phase': 5, 'Assignment / Question': 5,
  'Check-Item / Question': 4, 'Convention / Flow': 1, 'Decision / Gate': 5, 'Decision / Option': 1, 'Flow / Phase': 6, 'Gate / Jev-Decision': 5,
  'Gate / Phase': 5, 'Gate / Pitfall': 5, 'Jev-Decision / Work-Item': 6, 'Phase / Pitfall': 7, 'Pitfall / Work-Item': 5, 'Question / Work-Item': 6,
};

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

  it("draws router.js's routes point for point on the y-flows Phase plane", () => {
    const { routed } = yflows.find((p) => p.label === 'Phase')!;
    const boxes = Object.fromEntries([...routed.boxes].map(([n, b]) => [n, { x: b.x, y: b.y, w: b.w, h: b.h }]));
    expect(boxes).toEqual(ROUTER_JS_PHASE_PLANE.boxes);
    const want = Object.entries(ROUTER_JS_PHASE_PLANE.routes), keys = routed.edges.map((e) => e.key);
    let same = 0, differ = 0, who = '';
    for (const [k, pts] of want) {
      const got = routed.paths.get(k)?.map((p) => [p.x, p.y]);
      if (JSON.stringify(got) === JSON.stringify(pts)) same++; else { differ++; who ||= `${k}: ${JSON.stringify(got)} where router.js draws ${JSON.stringify(pts)}`; }
    }
    console.log(`Phase plane: ${want.length} routes of router.js, ${same} the same point for point, ${differ} different${who ? ` (${who})` : ''}`);
    expect(want.length).toBeGreaterThan(20);
    expect(keys.slice().sort()).toEqual(want.map(([k]) => k).sort());
    expect({ differ, who }).toEqual({ differ: 0, who: '' });
  });

  it('keeps the ports of each box side in the order of their targets on every y-flows focus plane, within the view\'s slack (3d6 d)', () => {
    let planes = 0, over = 0, worst = -Infinity, who = '';
    for (const { label, routed } of yflows) {
      if (!routed.edges.length) continue;
      planes++;
      const m = portChecks(routed);
      worst = Math.max(worst, m.order - m.slack);
      if (m.sides === 0 || m.order > m.slack) { over++; who ||= `${label}: ${m.order} of ${m.sides} sides out of order, slack ${m.slack} (${m.who})`; }
    }
    console.log(`3d6 d: ${planes} y-flows planes, ${over} over the slack, worst ${worst} against the slack${who ? ` (${who})` : ''}`);
    expect(planes).toBeGreaterThan(yflows.length / 2); // the planes with a line on them: a type joined to no other type stands alone
    expect({ over, who }).toEqual({ over: 0, who: '' });
  });

  it('crosses no two lines leaving one box side within 40 px of it on every y-flows focus plane, within the view\'s slack, and never more than router.js (3d6 e)', () => {
    let planes = 0, over = 0, worst = -Infinity, who = '';
    for (const { label, routed } of yflows) {
      if (!routed.edges.length) continue;
      planes++;
      const m = portChecks(routed), bound = Math.max(m.slack, ROUTER_JS_NEAR_CROSSINGS[label] ?? 0);
      worst = Math.max(worst, m.cross - m.slack);
      if (m.sides === 0 || m.cross > bound) { over++; who ||= `${label}: ${m.cross} crossings near a side, bound ${bound} (slack ${m.slack}) (${m.who})`; }
    }
    const phase = portChecks(yflows.find((p) => p.label === 'Phase')!.routed), flow = portChecks(yflows.find((p) => p.label === 'Flow')!.routed);
    console.log(`3d6 e: ${planes} y-flows planes, ${over} over their bound, worst ${worst} against the slack; Phase ${phase.cross} of slack ${phase.slack}, Flow ${flow.cross} of slack ${flow.slack}${who ? ` (${who})` : ''}`);
    expect(planes).toBeGreaterThan(yflows.length / 2); // the planes with a line on them: a type joined to no other type stands alone
    expect({ over, who }).toEqual({ over: 0, who: '' });
    // the planes the green-lit view checked are within its slack itself, with no allowance from router.js
    expect(ROUTER_JS_NEAR_CROSSINGS['Phase'] ?? ROUTER_JS_NEAR_CROSSINGS['Flow']).toBeUndefined();
    expect(phase.cross).toBeLessThanOrEqual(phase.slack);
    expect(flow.cross).toBeLessThanOrEqual(flow.slack);
  });

  it('routes the same way on every run', () => {
    const P = placeTypes3d(YFLOWS_MODEL, { cardWidth: CARD });
    const homes = new Map(YFLOWS_MODEL.names.map((n, i) => [n, P[i]] as const)), heights = new Map(YFLOWS_MODEL.names.map((n, i) => [n, YFLOWS_MODEL.heights[i]] as const));
    const again = routeFocusPlane(focusPlane({ homes, heights, pairs: YFLOWS_MODEL.pairs, selection: { kind: 'type', name: 'Phase' }, view: VIEW, cardWidth: CARD }), YFLOWS_MODEL.pairs);
    expect([...again.paths]).toEqual([...yflows.find((p) => p.label === 'Phase')!.routed.paths]);
  });
});
