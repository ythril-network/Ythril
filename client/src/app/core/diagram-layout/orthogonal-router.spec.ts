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
import { focusPlane, type FocusPlan, type FocusSelection } from './focus-plane';
import { routeFocusPlane, type RoutedPlane } from './focus-plane-routes';
import { MAX_ROUTED_EDGES, routeOrthogonal, type RouteBox, type RouteEdge, type RoutePoint } from './orthogonal-router';
import { placeTypes3d } from './placement-3d';
import { ROUTER_JS_PHASE_PLANE } from './router-js-phase-plane.fixture';
import { syntheticModel } from './synthetic-model.fixture';
import { YFLOWS_MODEL, type DiagramModelFixture } from './yflows-model.fixture';
import { leastGithubMs } from '../../testing/machine-speed';

const CARD = 208, VIEW = { width: 1280, height: 720 }, EPS = 1e-6;
/** Card heights that are not a multiple of the router's 16 px step, one of them nothing at all: the plane draws them as they are. */
const ODD_HEIGHTS = [0, 7, 20, 53, 143, 158, 173, 31, 100];

interface PlaneCase { label: string; routed: RoutedPlane; plan: FocusPlan }

function planesOf(model: DiagramModelFixture, withPairs: boolean, heightOf: (i: number) => number = (i) => model.heights[i]): PlaneCase[] {
  const P = placeTypes3d(model, { cardWidth: CARD });
  const homes = new Map(model.names.map((n, i) => [n, P[i]] as const)), heights = new Map(model.names.map((n, i) => [n, heightOf(i)] as const));
  const sels: [string, FocusSelection][] = model.names.map((n) => [n, { kind: 'type', name: n }]);
  if (withPairs) for (const [a, b] of model.pairs) if (a !== b) sels.push([`${a} / ${b}`, { kind: 'pair', a, b }]);
  return sels.map(([label, selection]) => {
    const plan = focusPlane({ homes, heights, pairs: model.pairs, selection, view: VIEW, cardWidth: CARD });
    return { label, routed: routeFocusPlane(plan, model.pairs), plan };
  });
}

/** Each box as the plan draws it (the selected type included), as a rectangle on the plane: the boxes a line must end on, whatever the router's grid made of them. */
function drawnBoxes(plan: FocusPlan): Map<string, RouteBox> {
  const all = [...(plan.plane.selected ? [plan.plane.selected] : []), ...plan.plane.boxes];
  return new Map(all.map((o) => [o.name, { x: o.x - o.w / 2, y: o.y - o.h / 2, w: o.w, h: o.h }] as const));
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
function portChecks({ routed, plan }: PlaneCase): { sides: number; slack: number; order: number; cross: number; who: string } {
  const groups = new Map<string, { k: string; pt: P2; other: P2; q: P2[] }[]>();
  const drawn = drawnBoxes(plan);
  for (const e of routed.edges) {
    const pts = routed.paths.get(e.key)!, q = pts.map((p) => [p.x, p.y] as const);
    const ends: [string, string, P2, P2, P2[]][] = [
      [e.a, faceOf(pts[0], drawn.get(e.a)!), q[0], q[q.length - 1], q],
      [e.b, faceOf(pts[pts.length - 1], drawn.get(e.b)!), q[q.length - 1], q[0], q.slice().reverse()],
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
 * (router.js run on the grid of each plane, as E:/TMP/Ythril/scratch/d96/probe428d/make-fixture.mts does for Phase; the typed router agrees
 * with it route for route), on the layout the placement gives with the names in sorted order. The green-lit view checked 3d6 e on Phase and
 * Flow only, on the layout the types had in the order the mockup listed them: both were within the slack there. A schema's layout no longer
 * depends on the order its names are listed in, so the layout is another one: Flow is within the slack, Phase has router.js's own 7; on these
 * planes the port is held to router.js's count, never above it.
 */
const ROUTER_JS_NEAR_CROSSINGS: Readonly<Record<string, number>> = {
  Phase: 7, 'Jev-Decision': 3, Convention: 1, Assignment: 1, Pitfall: 1, 'Artifact / Check-Item': 9, 'Artifact / Work-Item': 4,
  'Assignment / Check-Item': 5, 'Assignment / Convention': 5, 'Assignment / Phase': 8, 'Check-Item / Phase': 13, 'Check-Item / Pitfall': 7,
  'Convention / Flow': 2, 'Convention / Gate': 4, 'Decision / Option': 1, 'Diagram-Type / Phase': 8, 'Flow / KPI': 1, 'Flow / Phase': 5,
  'Flow / Trigger': 1, 'Gate / Jev-Decision': 6, 'Gate / Monitor': 7, 'Gate / Phase': 5, 'Gate / Pitfall': 6, 'Gate / Work-Item': 5,
  'Jev-Decision / Option': 4, 'Jev-Decision / Phase': 7, 'Jev-Decision / Question': 4, 'Monitor / Phase': 5, 'Monitor / Work-Item': 5,
  'Option / Phase': 5, 'Option / Work-Item': 13, 'Phase / Pitfall': 5, 'Phase / Problem': 4, 'Phase / Red-Flag': 6, 'Pitfall / Question': 2,
  'Pitfall / Work-Item': 4,
};

/** spec-3d6's slack: a segment counts as through a box only past this far inside it; a box is in the inner column within this of it; level within this, px. */
const INSET = 1.5, COLUMN_SLACK = 4, LEVEL_SLACK = 1.5;
/** The type planes spec-3d6 checked the shapes on (spec-3d6.mjs:92-93). */
const SHAPE_CHECKED_PLANES: readonly string[] = ['Phase', 'Flow'];

/** A route's points with every point that lies on a straight run between its neighbours dropped (spec-3d6's mergeCollinear). */
function merged(pts: readonly RoutePoint[]): P2[] {
  const q = pts.map((p) => [p.x, p.y] as P2);
  return q.filter((p, i) => i === 0 || i === q.length - 1 || !((q[i - 1][0] === p[0] && p[0] === q[i + 1][0]) || (q[i - 1][1] === p[1] && p[1] === q[i + 1][1])));
}

/** A route's pieces read from the end at box `b` (the end nearer its centre): H or V with the sign of the step (spec-3d6's seqOf). */
function stepsFrom(q: readonly P2[], b: { x: number; y: number }): string[] {
  const d = (p: P2) => (p[0] - b.x) ** 2 + (p[1] - b.y) ** 2;
  const p = d(q[0]) <= d(q[q.length - 1]) ? q : q.slice().reverse();
  const out: string[] = [];
  for (let i = 0; i + 1 < p.length; i++) {
    const dx = p[i + 1][0] - p[i][0], dy = p[i + 1][1] - p[i][1];
    out.push(Math.abs(dy) < 0.05 ? `H${Math.sign(dx)}` : `V${Math.sign(dy)}`);
  }
  return out;
}

/** How far the end of a line may move along its own first (last) segment to stand on the drawn face instead of the router's grid face, px. */
const DOCK_SLACK = 8;

/** `got` is router.js's route point for point, but for each end, which may have moved along its own segment by up to `DOCK_SLACK` onto the drawn face. */
function sameButDocked(got: readonly P2[], want: readonly P2[]): boolean {
  if (got.length !== want.length) return false;
  const lastAt = want.length - 1;
  return want.every((w, i) => {
    const g = got[i];
    if (i !== 0 && i !== lastAt) return g[0] === w[0] && g[1] === w[1];
    const next = want[i === 0 ? 1 : lastAt - 1], horizontal = next[1] === w[1];
    return horizontal ? g[1] === w[1] && Math.abs(g[0] - w[0]) <= DOCK_SLACK : g[0] === w[0] && Math.abs(g[1] - w[1]) <= DOCK_SLACK;
  });
}

function checkPlanes(label: string, planes: PlaneCase[]) {
  it(`${label}: every line between two boxes of the plane is routed, both ends on a face of its own box as the plan draws it, every segment horizontal or vertical`, () => {
    let lines = 0, badEnd = 0, badSeg = 0, missing = 0, who = '';
    for (const { label: plane, routed, plan } of planes) {
      const drawn = drawnBoxes(plan);
      for (const e of routed.edges) {
        const pts = routed.paths.get(e.key);
        if (!pts || pts.length < 2) { missing++; who ||= `${plane}: ${e.key} has no route`; continue; }
        lines++;
        const A = drawn.get(e.a)!, B = drawn.get(e.b)!;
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
  checkPlanes('y-flows with a card of 0 px and cards not a multiple of 16 px, every type', planesOf(YFLOWS_MODEL, false, (i) => ODD_HEIGHTS[i % ODD_HEIGHTS.length]));

  it('every route on the y-flows planes starts at the a end of its join (the key\'s lesser name), none at the b end', () => {
    // how far a point stands outside a box's rectangle (0 on or inside it)
    const off = (p: RoutePoint, b: RouteBox): number => Math.hypot(Math.max(0, Math.abs(p.x - (b.x + b.w / 2)) - b.w / 2), Math.max(0, Math.abs(p.y - (b.y + b.h / 2)) - b.h / 2));
    let fromA = 0, fromB = 0;
    for (const { routed, plan } of yflows) {
      const boxes = drawnBoxes(plan);
      for (const e of routed.edges) {
        const first = routed.paths.get(e.key)![0]!;
        if (off(first, boxes.get(e.b)!) < off(first, boxes.get(e.a)!)) fromB++; else fromA++;
      }
    }
    expect(fromA, 'no route was read').toBeGreaterThan(0);
    expect(fromB, 'a route starts at the join\'s b end: routeFocusPlane\'s docblock says every one starts at a').toBe(0);
  });

  it("draws router.js's routes point for point on the y-flows Phase plane", () => {
    const { routed } = yflows.find((p) => p.label === 'Phase')!;
    const boxes = Object.fromEntries([...routed.boxes].map(([n, b]) => [n, { x: b.x, y: b.y, w: b.w, h: b.h }]));
    expect(boxes).toEqual(ROUTER_JS_PHASE_PLANE.boxes);
    const want = Object.entries(ROUTER_JS_PHASE_PLANE.routes), keys = routed.edges.map((e) => e.key);
    let same = 0, differ = 0, who = '';
    for (const [k, pts] of want) {
      const got = routed.paths.get(k)?.map((p) => [p.x, p.y] as const);
      if (got && sameButDocked(got, pts)) same++; else { differ++; who ||= `${k}: ${JSON.stringify(got)} where router.js draws ${JSON.stringify(pts)}`; }
    }
    console.log(`Phase plane: ${want.length} routes of router.js, ${same} the same point for point, ${differ} different${who ? ` (${who})` : ''}`);
    expect(want.length).toBeGreaterThan(20);
    expect(keys.slice().sort()).toEqual(want.map(([k]) => k).sort());
    expect({ differ, who }).toEqual({ differ: 0, who: '' });
  });

  it('keeps the ports of each box side in the order of their targets on every y-flows focus plane, within the view\'s slack (3d6 d)', () => {
    let planes = 0, over = 0, worst = -Infinity, who = '';
    for (const c of yflows) {
      const { label, routed } = c;
      if (!routed.edges.length) continue;
      planes++;
      const m = portChecks(c);
      worst = Math.max(worst, m.order - m.slack);
      if (m.sides === 0 || m.order > m.slack) { over++; who ||= `${label}: ${m.order} of ${m.sides} sides out of order, slack ${m.slack} (${m.who})`; }
    }
    console.log(`3d6 d: ${planes} y-flows planes, ${over} over the slack, worst ${worst} against the slack${who ? ` (${who})` : ''}`);
    expect(planes).toBeGreaterThan(yflows.length / 2); // the planes with a line on them: a type joined to no other type stands alone
    expect({ over, who }).toEqual({ over: 0, who: '' });
  });

  it('crosses no two lines leaving one box side within 40 px of it on every y-flows focus plane, within the view\'s slack, and never more than router.js (3d6 e)', () => {
    let planes = 0, over = 0, worst = -Infinity, who = '';
    for (const c of yflows) {
      const { label, routed } = c;
      if (!routed.edges.length) continue;
      planes++;
      const m = portChecks(c), bound = Math.max(m.slack, ROUTER_JS_NEAR_CROSSINGS[label] ?? 0);
      worst = Math.max(worst, m.cross - m.slack);
      if (m.sides === 0 || m.cross > bound) { over++; who ||= `${label}: ${m.cross} crossings near a side, bound ${bound} (slack ${m.slack}) (${m.who})`; }
    }
    const phase = portChecks(yflows.find((p) => p.label === 'Phase')!), flow = portChecks(yflows.find((p) => p.label === 'Flow')!);
    console.log(`3d6 e: ${planes} y-flows planes, ${over} over their bound, worst ${worst} against the slack; Phase ${phase.cross} of slack ${phase.slack}, Flow ${flow.cross} of slack ${flow.slack}${who ? ` (${who})` : ''}`);
    expect(planes).toBeGreaterThan(yflows.length / 2); // the planes with a line on them: a type joined to no other type stands alone
    expect({ over, who }).toEqual({ over: 0, who: '' });
    // Flow, the other plane the green-lit view checked, is within its slack itself, with no allowance from router.js; Phase has router.js's own count
    expect(ROUTER_JS_NEAR_CROSSINGS['Flow']).toBeUndefined();
    expect(flow.cross).toBeLessThanOrEqual(flow.slack);
    expect(phase.cross).toBeLessThanOrEqual(ROUTER_JS_NEAR_CROSSINGS['Phase']);
  });

  it('routes no line through a box it does not end on, on every y-flows focus plane (spec-3d6:45, Q-1109)', () => {
    let lines = 0, through = 0, who = '';
    for (const { label, routed, plan } of yflows) {
      const drawn = drawnBoxes(plan);
      for (const e of routed.edges) {
        const q = merged(routed.paths.get(e.key)!);
        lines++;
        for (let i = 0; i + 1 < q.length; i++) {
          const x0 = Math.min(q[i][0], q[i + 1][0]), x1 = Math.max(q[i][0], q[i + 1][0]), y0 = Math.min(q[i][1], q[i + 1][1]), y1 = Math.max(q[i][1], q[i + 1][1]);
          for (const [name, r] of drawn) {
            if (name === e.a || name === e.b) continue;
            if (x1 > r.x + INSET && x0 < r.x + r.w - INSET && y1 > r.y + INSET && y0 < r.y + r.h - INSET) { through++; who ||= `${label}: ${e.key} through ${name}`; }
          }
        }
      }
    }
    expect(lines, 'premise: no line was routed').toBeGreaterThan(yflows.length);
    expect({ through, who }).toEqual({ through: 0, who: '' });
  });

  it('joins the middle neighbour of an odd inner column straight across, and gives mirror pairs of an inner column mirror shapes, on the planes the green-lit view checked (spec-3d6:66,67, Q-1109)', () => {
    let middles = 0, mirrors = 0, midBad = 0, mirBad = 0, who = '';
    const elsewhere: string[] = [];
    for (const { label, routed, plan } of yflows) {
      const sel = plan.plane.selected;
      if (!sel) continue;
      const checked = SHAPE_CHECKED_PLANES.includes(label);
      const miss = (what: string): void => { if (checked) who ||= what; else elsewhere.push(what); };
      const joined = new Map<string, P2[]>();
      for (const e of routed.edges) if (e.a === sel.name || e.b === sel.name) joined.set(e.a === sel.name ? e.b : e.a, merged(routed.paths.get(e.key)!));
      const nbs = plan.plane.boxes.filter((b) => joined.has(b.name));
      for (const side of [nbs.filter((b) => b.x < 0), nbs.filter((b) => b.x >= 0)]) {
        if (!side.length) continue;
        const inner = Math.min(...side.map((b) => Math.abs(b.x)));
        const col = side.filter((b) => Math.abs(Math.abs(b.x) - inner) < COLUMN_SLACK).sort((a, b) => a.y - b.y);
        if (col.length % 2 === 1) {
          const m = col[(col.length - 1) / 2];
          if (checked) middles++;
          if (!(Math.abs(m.y) < LEVEL_SLACK && joined.get(m.name)!.length === 2)) { if (checked) midBad++; miss(`${label}: middle ${m.name} at ${m.y.toFixed(1)}, ${joined.get(m.name)!.length - 2} corners`); }
        }
        for (let i = 0; i < Math.floor(col.length / 2); i++) {
          const up = col[i], low = col[col.length - 1 - i];
          const su = stepsFrom(joined.get(up.name)!, up), sl = stepsFrom(joined.get(low.name)!, low).map((s) => (s[0] === 'V' ? `V${-Number(s.slice(1))}` : s));
          if (checked) mirrors++;
          if (su.join() !== sl.join()) { if (checked) mirBad++; miss(`${label}: ${up.name} ${su.join(' ')} | ${low.name} ${sl.join(' ')}`); }
        }
      }
    }
    // the other type planes are reported, not held: the green-lit view never checked them, and the layout they stand on has changed since (see above)
    console.log(`3d6 f, g: on the other y-flows type planes ${elsewhere.length} shapes differ${elsewhere.length ? ` (${elsewhere.join('; ')})` : ''}`);
    expect(middles, 'premise: the checked planes have no odd inner column').toBeGreaterThan(0);
    expect(mirrors, 'premise: the checked planes have no mirror pair').toBeGreaterThan(0);
    expect({ midBad, mirBad, who }).toEqual({ midBad: 0, mirBad: 0, who: '' });
  });

  it('routes the same way on every run', () => {
    const P = placeTypes3d(YFLOWS_MODEL, { cardWidth: CARD });
    const homes = new Map(YFLOWS_MODEL.names.map((n, i) => [n, P[i]] as const)), heights = new Map(YFLOWS_MODEL.names.map((n, i) => [n, YFLOWS_MODEL.heights[i]] as const));
    const again = routeFocusPlane(focusPlane({ homes, heights, pairs: YFLOWS_MODEL.pairs, selection: { kind: 'type', name: 'Phase' }, view: VIEW, cardWidth: CARD }), YFLOWS_MODEL.pairs);
    expect([...again.paths]).toEqual([...yflows.find((p) => p.label === 'Phase')!.routed.paths]);
  });

  describe('a join listed twice or from both ends', () => {
    const phase = yflows.find((p) => p.label === 'Phase')!;
    const plain = YFLOWS_MODEL.pairs.filter(([a, b]) => a !== b);
    const keyOf = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
    const asPlan = (pairs: readonly (readonly [string, string])[]) => routeFocusPlane(phase.plan, pairs);

    it('is one line under the key of its sorted ends, whichever way round and however often the pairs list it', () => {
      const clean = asPlan(plain), reversed = asPlan(plain.map(([a, b]) => [b, a] as const)), twice = asPlan([...plain, ...plain.map(([a, b]) => [b, a] as const), ...plain]);
      expect(clean.edges.length).toBeGreaterThan(20);
      expect(clean.edges.every((e) => e.key === keyOf(e.a, e.b) && e.a < e.b)).toBe(true);
      for (const r of [reversed, twice]) {
        expect(r.edges.map((e) => e.key)).toEqual(clean.edges.map((e) => e.key));
        expect([...r.paths]).toEqual([...clean.paths]);
      }
      expect(new Set(twice.edges.map((e) => e.key)).size).toBe(twice.edges.length);
    });
  });

  describe('a plane too dense to route in full', () => {
    // the time a case may take in all: five passes near the bound on a slow machine, and the fixed work beside each
    const HUB_NEIGHBOURS = 299, DENSE_BOUND_MS = 3000, FIVE_PASSES_MS = 60_000;
    const names = ['Hub', ...Array.from({ length: HUB_NEIGHBOURS }, (_, i) => `T-${String(i).padStart(3, '0')}`)];
    const spokes = names.slice(1).map((n) => ['Hub', n] as const);
    const allJoined: (readonly [string, string])[] = [...spokes];
    for (let i = 1; i < names.length; i++) for (let j = i + 1; j < names.length; j++) allJoined.push([names[i], names[j]]);
    const heights = names.map((_, i) => ODD_HEIGHTS[i % ODD_HEIGHTS.length] + 40);
    const placed = placeTypes3d({ names, pairs: spokes, heights }, { cardWidth: CARD });
    const plane = () => focusPlane({ homes: new Map(names.map((n, i) => [n, placed[i]] as const)), heights: new Map(names.map((n, i) => [n, heights[i]] as const)), pairs: allJoined, selection: { kind: 'type', name: 'Hub' }, view: VIEW, cardWidth: CARD });

    it(`routes the first ${MAX_ROUTED_EDGES} joins, the selection's first, names every other join as not routed, and answers within ${DENSE_BOUND_MS} ms (the least of five passes: contention only adds time)`, () => {
      const p = plane();
      const { result: r, ms } = leastGithubMs(() => routeFocusPlane(p, allJoined));
      console.log(`dense plane: ${allJoined.length} joins, ${r.edges.length} routed, ${r.unrouted.length} not, in ${ms.toFixed(0)} ms`);
      expect(allJoined.length).toBeGreaterThan(MAX_ROUTED_EDGES);
      expect(r.edges).toHaveLength(MAX_ROUTED_EDGES);
      expect(r.edges.length + r.unrouted.length).toBe(allJoined.length);
      expect(new Set([...r.edges, ...r.unrouted].map((e) => e.key)).size).toBe(allJoined.length);
      expect(spokes.every(([a, b]) => r.paths.has(`${a}|${b}`))).toBe(true);
      expect(r.edges.every((e) => (r.paths.get(e.key)?.length ?? 0) >= 2)).toBe(true);
      expect(ms).toBeLessThanOrEqual(DENSE_BOUND_MS);
    }, FIVE_PASSES_MS);

    it('is held inside the router: routeOrthogonal itself routes at most the cap and names the joins it left out', () => {
      const COLUMN = 25, BOX = { w: 200, h: 48 }, COLUMN_X = [16, 416];
      const boxes = new Map<string, RouteBox>();
      for (let i = 0; i < COLUMN; i++) COLUMN_X.forEach((x, c) => boxes.set(`${c}-${i}`, { x, y: 24 + i * 64, ...BOX }));
      const edges: RouteEdge[] = [];
      for (let i = 0; i < COLUMN; i++) for (let k = 0; k < COLUMN; k++) edges.push({ key: `a${i}|b${k}`, src: `0-${i}`, tgt: `1-${k}` });
      const { result: r, ms } = leastGithubMs(() => routeOrthogonal(boxes, edges, (n, other) => (n < other ? 'R' : 'L'), 616, 24 + COLUMN * 64 + 24, 8));
      console.log(`routeOrthogonal: ${edges.length} joins, ${r.paths.size} routed, ${r.skipped.length} left out, ${ms.toFixed(0)} ms`);
      expect(edges.length).toBeGreaterThan(MAX_ROUTED_EDGES);
      expect(r.paths.size).toBe(MAX_ROUTED_EDGES);
      expect(r.skipped).toEqual(edges.slice(MAX_ROUTED_EDGES).map((e) => e.key));
      expect(ms).toBeLessThanOrEqual(DENSE_BOUND_MS);
    }, FIVE_PASSES_MS);
  });

  describe('a box shorter than its own loop', () => {
    it('gives every route point a finite place when a self-joined box 32 px tall also has a join on its right side', () => {
      const SHORT = 32, TALL = 96;
      const boxes = new Map<string, RouteBox>([['A', { x: 16, y: 24, w: 200, h: SHORT }], ['B', { x: 416, y: 24, w: 200, h: TALL }]]);
      const r = routeOrthogonal(boxes, [{ key: 'A|A', src: 'A', tgt: 'A' }, { key: 'A|B', src: 'A', tgt: 'B' }], (n) => (n === 'A' ? 'R' : 'L'), 616, 160, 8);
      expect([...r.paths.values()].flat().every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);
      expect(r.paths.size).toBe(2);
    });
  });
});
