/**
 * The stepped router (Q-1113): `routeFocusPlaneSteps` hands over the routes of a focus plane in steps, the first before any route is weighed
 * against another, each later one only when it is a state the search has just accepted (not a proven lower total), and the last one today's output exactly.
 *
 * What it prevents: a refinement whose steps change the final routes. Every focus plane in the product would then draw differently, and the
 * exact speed-ups that came with the stepping would go unnoticed if they were not exact. The pinned digests below are of `routeFocusPlane`'s
 * output on the router as main held it on 2026-12-11, before the stepping and the speed-ups; the forgettable case is "drawing every step", since a drawing
 * that wrote state the search reads would pass every other case.
 *
 * Planes: every y-flows plane orthogonal-router.spec.ts routes (each type and each pair, and each type with odd card heights), and three
 * planes of the bench's 120-type space (`bench-120-model.fixture.ts`), the fastest of the probe's: Check-Item-12, Gate-7 and Convention-12.
 */
import { describe, expect, it } from 'vitest';
import { bench120Model } from './bench-120-model.fixture';
import { focusPlane, type FocusPlan, type FocusSelection } from './focus-plane';
import * as router from './index';
import type { RoutedPlane, RouteBox, RoutePoint } from './index';
import { placeTypes3d } from './placement-3d';
import { YFLOWS_MODEL, type DiagramModelFixture } from './yflows-model.fixture';
import { threadCpuMs } from '../../testing/thread-cpu-time';

const CARD = 208, EPS = 1e-6;
/** The view orthogonal-router.spec.ts lays the y-flows planes out in, and the one the Q-1113 probe laid the 120-type planes out in. */
const YFLOWS_VIEW = { width: 1280, height: 720 }, BENCH_VIEW = { width: 1280, height: 900 };
/** orthogonal-router.spec.ts's odd card heights: not a multiple of the router's 16 px step, one of them nothing at all. */
const ODD_HEIGHTS = [0, 7, 20, 53, 143, 158, 173, 31, 100];
/** The three 120-type planes routed here. */
const BENCH_PLANES = ['Check-Item-12', 'Gate-7', 'Convention-12'];
/** The step bound of the 120-type runs: a drawing about every half million pair costs, so a plane yields steps between its first and last. */
const BENCH_STEP_CALLS = 500_000;
/** A 120-type plane takes seconds per routing in jsdom. */
const SLOW = 600_000;

// The router's steps as the spec sees them: the generator and the work count did not exist before Q-1113, so they are read off the module.
// The count belongs to one run: the caller hands the run a `work` object, and the run sets it to 0 when it starts and keeps it at the pair costs
// weighed (`pairCost`) and the most one choice of route for one join weighed (`chooseOptMost`) as of each state it hands over.
interface Work { pairCost: number; chooseOptMost: number }
type StepsFn = (plan: Pick<FocusPlan, 'plane'>, pairs: DiagramModelFixture['pairs'], opts?: { stepCalls?: unknown; work?: Work }) => Generator<RoutedPlane, RoutedPlane>;
const routeFocusPlaneSteps = (): StepsFn => (router as unknown as { routeFocusPlaneSteps: StepsFn }).routeFocusPlaneSteps;
/** A work object's value before a run: no run weighs this many pair costs, so a count that still reads it was never set by the run. */
const STALE = 987_654_321_000;

/** The first 16 hex digits of the sha-256 (the platform's Web Crypto: the folder imports no node module) of a plane's boxes, edges, unrouted joins and paths. */
async function digestOf(r: RoutedPlane): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify({ boxes: [...r.boxes], edges: r.edges, unrouted: r.unrouted, paths: [...r.paths] }));
  const hash = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
  return [...hash].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
}

interface Plane { key: string; plan: FocusPlan; pairs: DiagramModelFixture['pairs']; bench: boolean }

function planesOf(set: string, model: DiagramModelFixture, view: { width: number; height: number }, only: readonly string[] | null, withPairs: boolean, heightOf: (i: number) => number = (i) => model.heights[i]): Plane[] {
  const P = placeTypes3d(model, { cardWidth: CARD });
  const homes = new Map(model.names.map((n, i) => [n, P[i]] as const)), heights = new Map(model.names.map((n, i) => [n, heightOf(i)] as const));
  const sels: [string, FocusSelection][] = (only ?? model.names).map((n) => [n, { kind: 'type', name: n }]);
  if (withPairs) for (const [a, b] of model.pairs) if (a !== b) sels.push([`${a} / ${b}`, { kind: 'pair', a, b }]);
  return sels.map(([label, selection]) => ({ key: `${set}: ${label}`, plan: focusPlane({ homes, heights, pairs: model.pairs, selection, view, cardWidth: CARD }), pairs: model.pairs, bench: only !== null }));
}

const PLANES: Plane[] = [
  ...planesOf('y-flows', YFLOWS_MODEL, YFLOWS_VIEW, null, true),
  ...planesOf('y-flows odd heights', YFLOWS_MODEL, YFLOWS_VIEW, null, false, (i) => ODD_HEIGHTS[i % ODD_HEIGHTS.length]),
  ...planesOf('bench-120', bench120Model(), BENCH_VIEW, BENCH_PLANES, false),
];

/** Each box as the plan draws it (the selected type included): the boxes a line must end on. */
function drawnBoxes(plan: FocusPlan): Map<string, RouteBox> {
  const all = [...(plan.plane.selected ? [plan.plane.selected] : []), ...plan.plane.boxes];
  return new Map(all.map((o) => [o.name, { x: o.x - o.w / 2, y: o.y - o.h / 2, w: o.w, h: o.h }] as const));
}
/** A point on a face of a box, corners included. */
function onFace(p: RoutePoint, b: RouteBox): boolean {
  const inY = p.y >= b.y - EPS && p.y <= b.y + b.h + EPS, inX = p.x >= b.x - EPS && p.x <= b.x + b.w + EPS;
  return (inY && (Math.abs(p.x - b.x) <= EPS || Math.abs(p.x - (b.x + b.w)) <= EPS)) || (inX && (Math.abs(p.y - b.y) <= EPS || Math.abs(p.y - (b.y + b.h)) <= EPS));
}

/**
 * The joins a plane lists, from the type pairs and the plane's boxes alone, never from the router's output: each pair of two different types that
 * both stand on the plane, keyed `a|b` (`a` the lesser name), once, the selection's first and then by key, the first MAX_ROUTED_EDGES of them.
 */
function joinsOf(p: Plane): string[] {
  const on = new Set([...(p.plan.plane.selected ? [p.plan.plane.selected] : []), ...p.plan.plane.boxes].map((b) => b.name)), selected = p.plan.plane.selected?.name;
  const keys = new Map<string, boolean>();
  for (const [x, y] of p.pairs) {
    if (x === y || !on.has(x) || !on.has(y)) continue;
    const [a, b] = x < y ? [x, y] : [y, x];
    keys.set(`${a}|${b}`, a === selected || b === selected);
  }
  return [...keys].sort(([k, ks], [l, ls]) => Number(ls) - Number(ks) || (k < l ? -1 : k > l ? 1 : 0)).map(([k]) => k).slice(0, router.MAX_ROUTED_EDGES);
}
/** What is wrong with a state of a plane, or '': it routes other joins than the plane lists, a join has no path, a segment is slanted, an end is off its box. */
function flawOf(p: Plane, s: RoutedPlane, joins: readonly string[]): string {
  const keys = s.edges.map((e) => e.key), drawn = drawnBoxes(p.plan);
  if (keys.join() !== joins.join()) return `routes ${keys.length} joins, the plane lists ${joins.length}`;
  for (const e of s.edges) {
    const pts = s.paths.get(e.key);
    if (!pts || pts.length < 2) return `${e.key} has no path`;
    if (!onFace(pts[0], drawn.get(e.a)!) || !onFace(pts[pts.length - 1], drawn.get(e.b)!)) return `${e.key} ends off its boxes`;
    for (let k = 0; k + 1 < pts.length; k++) if (Math.abs(pts[k].x - pts[k + 1].x) > EPS && Math.abs(pts[k].y - pts[k + 1].y) > EPS) return `${e.key} segment ${k} is slanted`;
  }
  return '';
}

/** One run of the steps: every state yielded, the pair costs counted when it was yielded, the return value, and the time to the first state. */
interface Run { states: RoutedPlane[]; callsAt: number[]; last: RoutedPlane; firstMs: number; chooseOptMost: number }
function runSteps(p: Plane, stepCalls?: number): Run {
  expect(typeof routeFocusPlaneSteps(), 'the router exports no routeFocusPlaneSteps generator').toBe('function');
  // a work object left over from another run: the run must start it again at 0
  const work: Work = { pairCost: STALE, chooseOptMost: STALE };
  const t0 = threadCpuMs(), gen = routeFocusPlaneSteps()(p.plan, p.pairs, { ...(stepCalls === undefined ? {} : { stepCalls }), work });
  const states: RoutedPlane[] = [], callsAt: number[] = [];
  let firstMs = 0;
  for (;;) {
    const r = gen.next();
    if (r.done) return { states, callsAt, last: r.value, firstMs, chooseOptMost: work.chooseOptMost };
    if (!states.length) firstMs = threadCpuMs() - t0;
    states.push(r.value); callsAt.push(work.pairCost);
  }
}
// the y-flows planes with the default bound, and with a bound of one pair cost (a drawing at every check the router makes); the 120-type planes once
const runs = new Map<string, Run>(), every = new Map<string, Run>();
function runOf(p: Plane): Run {
  const r = runs.get(p.key) ?? runSteps(p, p.bench ? BENCH_STEP_CALLS : undefined);
  runs.set(p.key, r);
  return r;
}
function everyOf(p: Plane): Run {
  if (p.bench) return runOf(p);
  const r = every.get(p.key) ?? runSteps(p, 1);
  every.set(p.key, r);
  return r;
}

// routeFocusPlane's output before Q-1113 (main on 2026-12-11), per plane: the first 16 hex digits of the sha-256 of its boxes, edges, unrouted joins and paths
const PINNED: Record<string, string> = {
  'y-flows: Phase': '5660f27a5ea93275',
  'y-flows: Gate': '698827ae70319589',
  'y-flows: Work-Item': '8d412f6213fa803f',
  'y-flows: Check-Item': '650a39b7a8fffdbb',
  'y-flows: Jev-Decision': '6a10ddfda5f44343',
  'y-flows: Question': '3c825bd03ba23e3f',
  'y-flows: Convention': '4ad48e0323b8ffbf',
  'y-flows: Assignment': '359e5a6063d832d3',
  'y-flows: Flow': '116fde0e1f2f4532',
  'y-flows: Pitfall': '267010498905ae1e',
  'y-flows: Option': 'ea01e78ead18e3c1',
  'y-flows: Decision': '2fa76947b63bacc5',
  'y-flows: Monitor': '5570b01dc03b41ec',
  'y-flows: Problem': 'fc1a4dc178062624',
  'y-flows: Artifact': '86125323568671a4',
  'y-flows: Argument': 'd2802aafb6e7c66e',
  'y-flows: Diagram-Type': '0fd0a1aea0227e1a',
  'y-flows: KPI': 'ce711b35155fc676',
  'y-flows: Red-Flag': 'e4697a6a0fe01a2d',
  'y-flows: Trigger': '8ee5de26a53a1990',
  'y-flows: Plan': '5b62199da8024503',
  'y-flows: Plan-Item': 'e6801eba2ca7a834',
  'y-flows: Profile': '91cbd64a05d32253',
  'y-flows: Release-Note': '9e48ce69c2585f7a',
  'y-flows: Risk': '067cb6269bad87b5',
  'y-flows: Roadmap': '7f3ff428e1c22adb',
  'y-flows: Test': 'd3f23e09d9573f25',
  'y-flows: Test-Suite': '91d575d627cf55fb',
  'y-flows: Topic': 'fcdb8a1e8f6bd6a9',
  'y-flows: Version': '618f5caa0a3d13a8',
  'y-flows: cross-space-reference': '061fce979a64c8da',
  'y-flows: Argument / Jev-Decision': '7da723d6040fb19c',
  'y-flows: Artifact / Check-Item': 'ea2c56a5f2f68073',
  'y-flows: Artifact / Work-Item': '88671db133ac3f52',
  'y-flows: Assignment / Check-Item': '24d0d00ec8cd3fcd',
  'y-flows: Assignment / Convention': '11c309ac3745103f',
  'y-flows: Assignment / Gate': '717eae87a3fece95',
  'y-flows: Assignment / Phase': '6e32a946a1a58196',
  'y-flows: Assignment / Question': '58758e5af50649a5',
  'y-flows: Check-Item / Convention': 'ec793001fa679140',
  'y-flows: Check-Item / Decision': 'b16365f4b1b71a9f',
  'y-flows: Check-Item / Gate': '68966d2938e65aab',
  'y-flows: Check-Item / Phase': 'cc9bfe972eb488f6',
  'y-flows: Check-Item / Pitfall': '4e13f1b4b0bcab83',
  'y-flows: Check-Item / Question': '63d8b96a1477ae70',
  'y-flows: Check-Item / Work-Item': '95073e6846e198ed',
  'y-flows: Convention / Flow': '47533add9679c554',
  'y-flows: Convention / Gate': 'eec6c0ae83530a50',
  'y-flows: Convention / Jev-Decision': 'e20ceec0dfebb72c',
  'y-flows: Convention / Phase': '27f63730ae3fd4a1',
  'y-flows: Decision / Gate': 'ddb63377838f4401',
  'y-flows: Decision / Option': '4f10aec332701099',
  'y-flows: Diagram-Type / Phase': 'ac39811454fed3c4',
  'y-flows: Flow / Gate': '7de66a530a7e5fa4',
  'y-flows: Flow / KPI': 'a31abf207f8e2f1b',
  'y-flows: Flow / Phase': '769009cf00c9c236',
  'y-flows: Flow / Trigger': 'f52f200d6120e8bf',
  'y-flows: Gate / Jev-Decision': '38ad95714b5395d3',
  'y-flows: Gate / Monitor': '5b427a3bded1f5f5',
  'y-flows: Gate / Phase': 'dfe2a6ac548efe0d',
  'y-flows: Gate / Pitfall': '18c0030083e3a7ab',
  'y-flows: Gate / Problem': 'a409f85d305d7744',
  'y-flows: Gate / Question': '124f01023afabec5',
  'y-flows: Gate / Work-Item': '90a2034f7453ca0d',
  'y-flows: Jev-Decision / Option': '7630b5bc99a805e3',
  'y-flows: Jev-Decision / Phase': '9df7ff70616b60ba',
  'y-flows: Jev-Decision / Question': '1e9f240e64074b30',
  'y-flows: Jev-Decision / Work-Item': 'c42943ed952bb6d4',
  'y-flows: Monitor / Phase': '060c55c1d2087ba1',
  'y-flows: Monitor / Work-Item': 'c4e0e51eaf5dcbff',
  'y-flows: Option / Phase': '52730fbc6b4f836e',
  'y-flows: Option / Work-Item': 'ec3a49e21a7396df',
  'y-flows: Phase / Pitfall': '1d2bf64cc418e8e9',
  'y-flows: Phase / Problem': 'ce902c11a108ab8c',
  'y-flows: Phase / Question': '2a3096b9a2d554a8',
  'y-flows: Phase / Red-Flag': 'f8006e929640a531',
  'y-flows: Phase / Work-Item': '19c2f9da55d90a3b',
  'y-flows: Pitfall / Question': 'a099f0338f0b9a3b',
  'y-flows: Pitfall / Work-Item': 'b272a5d66270578e',
  'y-flows: Problem / Work-Item': 'dc4c0bee8938d85c',
  'y-flows: Question / Work-Item': 'd12a1cad3d06f876',
  'y-flows odd heights: Phase': 'a3f4f8f819d26b98',
  'y-flows odd heights: Gate': '09fe0dda5cac535b',
  'y-flows odd heights: Work-Item': 'ffefaaa5a0f6bab0',
  'y-flows odd heights: Check-Item': '727900cc8fbfcfba',
  'y-flows odd heights: Jev-Decision': '121c8d81bbc41101',
  'y-flows odd heights: Question': '146b83d4c9a3af88',
  'y-flows odd heights: Convention': 'c9ab97974e98e894',
  'y-flows odd heights: Assignment': '385a8858a2e86fe6',
  'y-flows odd heights: Flow': '90140e9382c6f231',
  'y-flows odd heights: Pitfall': 'ce258f1b95c90d10',
  'y-flows odd heights: Option': '808b71c665b6bea3',
  'y-flows odd heights: Decision': '5ffa5b21391474bb',
  'y-flows odd heights: Monitor': 'c7e02f1fa939b9a2',
  'y-flows odd heights: Problem': '1d18479c069923c6',
  'y-flows odd heights: Artifact': 'cfb170b89fa736f0',
  'y-flows odd heights: Argument': '450123e5bef914e5',
  'y-flows odd heights: Diagram-Type': 'e98b26ebc8cf6391',
  'y-flows odd heights: KPI': '07efab41ed475f30',
  'y-flows odd heights: Red-Flag': '4fa494c3c1800003',
  'y-flows odd heights: Trigger': 'cbf81ec130b4c918',
  'y-flows odd heights: Plan': '3d7069b06b136373',
  'y-flows odd heights: Plan-Item': 'e6801eba2ca7a834',
  'y-flows odd heights: Profile': '44e1d32b7fd681ef',
  'y-flows odd heights: Release-Note': 'c88e97339ee8925d',
  'y-flows odd heights: Risk': '7a734b751064333a',
  'y-flows odd heights: Roadmap': '373e52c0f8c61331',
  'y-flows odd heights: Test': 'b0053f56255ef1df',
  'y-flows odd heights: Test-Suite': 'a709d54367906604',
  'y-flows odd heights: Topic': 'b3587fe07e05427b',
  'y-flows odd heights: Version': '7e651fc79428deed',
  'y-flows odd heights: cross-space-reference': '00e051352d478b74',
  'bench-120: Check-Item-12': '059cf34d1e037dd6',
  'bench-120: Gate-7': '803f4ae8210b1c1c',
  'bench-120: Convention-12': 'b9258721faf24ecc',
};

describe('the stepped router (Q-1113)', () => {
  it('routeFocusPlane, and the routeOrthogonal under it, still give the routes of before Q-1113 on every plane (case f)', async () => {
    const got: (readonly [string, string])[] = [];
    for (const p of PLANES) got.push([p.key, await digestOf(router.routeFocusPlane(p.plan, p.pairs))]);
    const differ = got.filter(([k, d]) => PINNED[k] !== d);
    if (differ.length) console.log(`PINS\n${got.map(([k, d]) => `  ${JSON.stringify(k)}: '${d}',`).join('\n')}`);
    expect(PLANES.length).toBeGreaterThan(100);
    expect(differ.map(([k]) => k)).toEqual([]);
  }, SLOW);

  it('the last state of routeFocusPlaneSteps is the pinned route on every plane, and is what the generator returns (case a)', async () => {
    const differ: string[] = [];
    for (const p of PLANES) {
      const r = runOf(p), last = r.states[r.states.length - 1];
      if (!last || last !== r.last || (await digestOf(last)) !== PINNED[p.key]) differ.push(p.key);
    }
    expect(differ).toEqual([]);
  }, SLOW);

  it('drawing every step leaves the final routes unchanged: with a drawing at every check, the last state is still the pinned route (case b)', async () => {
    const differ: string[] = [];
    let drawings = 0, planesWithMiddle = 0;
    for (const p of PLANES) {
      const r = everyOf(p);
      drawings += r.states.length;
      if (r.states.length > 2) planesWithMiddle++;
      if ((await digestOf(r.last)) !== PINNED[p.key]) differ.push(p.key);
    }
    console.log(`case b: ${PLANES.length} planes, ${drawings} states drawn, ${planesWithMiddle} planes with a state between the first and the last`);
    expect(planesWithMiddle, 'no plane drew a state between its first and its last: the experiment drew nothing in the middle').toBeGreaterThan(PLANES.length / 4);
    expect(differ).toEqual([]);
  }, SLOW);

  it('every state yielded is a complete drawing: every routed join has a path, every segment is horizontal or vertical, both ends on their boxes (case c)', () => {
    let states = 0, who = '';
    for (const p of PLANES) {
      const joins = joinsOf(p);
      for (const run of [runOf(p), everyOf(p)]) run.states.forEach((s, i) => { states++; who ||= flawOf(p, s, joins) && `${p.key} state ${i}: ${flawOf(p, s, joins)}`; });
    }
    expect(states).toBeGreaterThan(2 * PLANES.length);
    expect(who).toBe('');
  }, SLOW);

  it('the check of case c fails a state that has lost a join or a path: a join dropped with its path, a join listed without its path, a slanted segment (case c)', () => {
    const p = PLANES.find((q) => runOf(q).last.edges.length >= 2)!, joins = joinsOf(p), last = runOf(p).last, first = last.edges[0].key;
    expect(flawOf(p, last, joins), 'the check fails the router\'s own last state').toBe('');
    // the state of a router that dropped one join: its path gone, and the join gone from the edges as the plane filters them
    const dropped: RoutedPlane = { ...last, edges: last.edges.filter((e) => e.key !== first), paths: new Map([...last.paths].filter(([k]) => k !== first)) };
    expect(flawOf(p, dropped, joins)).toContain('routes');
    // a router that drops the join in every state, the last included: a comparison with the run's own last state cannot see it, the plane's joins do
    const lostEverywhere = [dropped, dropped], lostKeys = dropped.edges.map((e) => e.key).join();
    expect(lostEverywhere.every((s) => s.edges.map((e) => e.key).join() === lostKeys), 'the double is not consistent with its own last state').toBe(true);
    expect(lostEverywhere.map((s) => flawOf(p, s, joins))).toEqual([expect.stringContaining('routes'), expect.stringContaining('routes')]);
    // a join listed, its path gone
    const pathless: RoutedPlane = { ...last, paths: new Map([...last.paths].filter(([k]) => k !== first)) };
    expect(flawOf(p, pathless, joins)).toContain(`${first} has no path`);
    // a segment off the grid
    const pts = last.paths.get(first)!, slanted: RoutedPlane = { ...last, paths: new Map([...last.paths, [first, [pts[0], { x: pts[0].x + 5, y: pts[0].y + 5 }, ...pts.slice(1)]]]) };
    expect(flawOf(p, slanted, joins)).not.toBe('');
  }, SLOW);

  it('the router exports no work counter, and the count a run gives belongs to that run: two runs in a row each start at 0 (case g)', () => {
    expect('routerWorkCounter' in router, 'a work counter in the public barrel, written by every run').toBe(false);
    const p = PLANES.find((q) => !q.bench && runOf(q).last.edges.length >= 2)!, work: Work = { pairCost: STALE, chooseOptMost: STALE }, ends: number[] = [];
    for (let run = 0; run < 2; run++) {
      const gen = routeFocusPlaneSteps()(p.plan, p.pairs, { work });
      gen.next();
      expect(work.pairCost, `run ${run}: the first state comes before any pair cost, whatever the object held before`).toBe(0);
      let r = gen.next();
      while (!r.done) r = gen.next();
      ends.push(work.pairCost);
      expect(work.chooseOptMost, `run ${run}: the most one choice of route weighed was never set`).toBeLessThan(STALE);
    }
    expect(ends[0], 'the run weighed no pair cost').toBeGreaterThan(0);
    expect(ends[1], 'the second run counts what it weighed alone, not on top of the first').toBe(ends[0]);
  }, SLOW);

  it('a step bound that is not a finite whole number above zero is refused with an error, by both generators, and 1 and the default are taken (case h)', () => {
    const p = PLANES.find((q) => !q.bench)!, empty = { plane: { selected: undefined, boxes: [] } } as unknown as FocusPlan;
    const boxes = new Map<string, RouteBox>([['a', { x: 16, y: 24, w: 208, h: 64 }], ['b', { x: 400, y: 24, w: 208, h: 64 }]]);
    const edges = [{ key: 'a|b', src: 'a', tgt: 'b' }], sideOf = (n: string, o: string): 'L' | 'R' => (o > n ? 'R' : 'L');
    const orthogonal = (stepCalls: unknown, from = boxes) => (router as unknown as { routeOrthogonalSteps: (...a: unknown[]) => Generator<unknown, unknown> }).routeOrthogonalSteps(from, edges, sideOf, 640, 120, undefined, { stepCalls });
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, 0, -1, 1.5]) {
      expect(() => routeFocusPlaneSteps()(p.plan, p.pairs, { stepCalls: bad }).next(), `routeFocusPlaneSteps with ${bad}`).toThrow(/stepCalls/);
      expect(() => routeFocusPlaneSteps()(empty, p.pairs, { stepCalls: bad }).next(), `routeFocusPlaneSteps of a plane of no box with ${bad}`).toThrow(/stepCalls/);
      expect(() => orthogonal(bad).next(), `routeOrthogonalSteps with ${bad}`).toThrow(/stepCalls/);
      expect(() => orthogonal(bad, new Map()).next(), `routeOrthogonalSteps of no box with ${bad}`).toThrow(/stepCalls/);
    }
    for (const good of [1, undefined]) {
      expect(() => routeFocusPlaneSteps()(p.plan, p.pairs, good === undefined ? {} : { stepCalls: good }).next(), `routeFocusPlaneSteps with ${good}`).not.toThrow();
      expect(() => orthogonal(good).next(), `routeOrthogonalSteps with ${good}`).not.toThrow();
    }
  }, SLOW);

  it('the first state comes before any pair of routes is weighed, and the counter counts the weighing that follows (case d)', () => {
    const late: string[] = [];
    let counted = 0;
    for (const p of PLANES) {
      const r = runOf(p);
      if (!r.states.length || r.callsAt[0] !== 0) late.push(`${p.key}: ${r.callsAt[0]}`);
      if (r.callsAt[r.callsAt.length - 1] > 0) counted++;
    }
    for (const b of PLANES.filter((p) => p.bench)) { const r = runOf(b); console.log(`${b.key}: ${r.states.length} states, the first after ${r.firstMs.toFixed(0)} ms of CPU`); }
    expect(counted, 'no plane counted a pair cost: the counter is not wired to the router').toBeGreaterThan(PLANES.length / 2);
    expect(late).toEqual([]);
  }, SLOW);

  it('no step weighs more pairs than the step bound plus one choice of route, or one scan of every pair of joins (case e)', () => {
    const over: string[] = [];
    let steps = 0;
    for (const p of PLANES) for (const [run, bound] of [[runOf(p), p.bench ? BENCH_STEP_CALLS : 2_000_000], [everyOf(p), p.bench ? BENCH_STEP_CALLS : 1]] as const) {
      const n = run.last.edges.length, unit = Math.max(run.chooseOptMost, n * (n - 1));
      for (let i = 1; i < run.callsAt.length; i++) {
        steps++;
        const d = run.callsAt[i] - run.callsAt[i - 1];
        if (d > bound + unit) over.push(`${p.key} step ${i}: ${d} pair costs, bound ${bound} + ${unit}`);
      }
    }
    const benchSteps = PLANES.filter((p) => p.bench).map((p) => runOf(p).states.length);
    expect(Math.min(...benchSteps), 'a 120-type plane yielded no step between its first and last state').toBeGreaterThan(2);
    expect(steps).toBeGreaterThan(PLANES.length);
    expect(over).toEqual([]);
  }, SLOW);
});
