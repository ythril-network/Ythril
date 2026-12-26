/**
 * The routing host paces its states for the page (Q-1115, speed round). The measured defect: the route worker spent 70 % of a 120-type routing in
 * drawing states (`placeCost`, the detail routing that draws a state), a drawing for each state the search accepted, and posted the whole plane
 * for each step even when it was the plane before; so the page saw a state every few seconds and cloned a plane per step.
 *
 * - the router draws a state only when its caller wants one (`wantState`); the first state and the last are always drawn, the last is today's output;
 * - a step whose state is the one before posts no plane (a step without `plane` is progress), the host hands it to `onProgress`, and a step with a
 *   new state goes to `onStep` as before.
 */
import { describe, expect, it, vi } from 'vitest';
import * as engine from './index';
import { focusPlane, type FocusPlan, type FocusSelection } from './focus-plane';
import { placeTypes3d } from './placement-3d';
import { routeFocusPlane, type RoutedPlane } from './focus-plane-routes';
import { bench120Model } from './bench-120-model.fixture';
import { startRouteRequest } from './route-request';
import { YFLOWS_MODEL, type DiagramModelFixture } from './yflows-model.fixture';
import { timesSlowerThanGithub } from '../../testing/machine-speed';

type Pairs = DiagramModelFixture['pairs'];
const CARD = 208, VIEW = { width: 1280, height: 720 };
/** A step bound small enough that a y-flows plane yields several steps. */
const FEW_CALLS = 2000;

/** The y-flows plane of the most joined type: the most lines, so the most states. */
function busiest(): FocusPlan {
  const P = placeTypes3d(YFLOWS_MODEL, { cardWidth: CARD });
  const homes = new Map(YFLOWS_MODEL.names.map((n, i) => [n, P[i]] as const)), heights = new Map(YFLOWS_MODEL.names.map((n, i) => [n, YFLOWS_MODEL.heights[i]] as const));
  const sels: FocusSelection[] = YFLOWS_MODEL.names.map((n) => ({ kind: 'type', name: n }));
  const plans = sels.map((selection) => focusPlan(homes, heights, selection));
  return plans.sort((a, b) => b.neighbours.length - a.neighbours.length)[0]!;
  function focusPlan(h: typeof homes, hs: typeof heights, selection: FocusSelection): FocusPlan {
    return focusPlane({ homes: h, heights: hs, pairs: YFLOWS_MODEL.pairs, selection, view: VIEW, cardWidth: CARD });
  }
}
const PAIRS: Pairs = YFLOWS_MODEL.pairs;
const json = (p: RoutedPlane): string => JSON.stringify({ boxes: [...p.boxes], edges: p.edges, unrouted: p.unrouted, paths: [...p.paths] });

type StepsFn = (plan: Pick<FocusPlan, 'plane'>, pairs: Pairs, opts?: { stepCalls?: number; wantState?: () => boolean; onSetup?: (share: number) => void }) => Generator<RoutedPlane, RoutedPlane>;
interface Message { kind: string; index?: number; plane?: RoutedPlane; share?: number }
interface Module {
  routeFocusPlaneSteps: StepsFn;
  runRouteRequest(request: unknown, post: (m: Message) => void): void;
  routeInSteps(plan: FocusPlan, pairs: Pairs, onStep: (p: RoutedPlane, i: number, last: boolean) => void, signal?: AbortSignal, options?: { stepCalls?: number; channel?: string; onProgress?: (i: number) => void }): Promise<RoutedPlane>;
}
const mod = (): Module => engine as unknown as Module;

describe('the router draws the states its caller wants (Q-1115, speed round)', () => {
  it('a state nobody wants is not drawn: only the first state and the last are, and the last is routeFocusPlane\'s', () => {
    const plan = busiest();
    const all = [...(function* () { const g = mod().routeFocusPlaneSteps(plan, PAIRS, { stepCalls: FEW_CALLS }); for (;;) { const r = g.next(); yield r.value; if (r.done) return; } })()];
    const distinctAll = new Set(all).size;
    expect(distinctAll, 'premise: the plane hands over several states').toBeGreaterThan(2);
    const wanted: RoutedPlane[] = [];
    const g = mod().routeFocusPlaneSteps(plan, PAIRS, { stepCalls: FEW_CALLS, wantState: () => false });
    for (;;) { const r = g.next(); wanted.push(r.value); if (r.done) break; }
    expect(new Set(wanted).size, 'states nobody wanted were drawn').toBeLessThanOrEqual(2);
    expect(json(wanted[wanted.length - 1]!), 'the last state is not routeFocusPlane\'s').toBe(json(routeFocusPlane(plan, PAIRS)));
  });
});

describe('the host hands progress apart from new states (Q-1115, speed round)', () => {
  it('a step whose state is the one before posts no plane', () => {
    const plan = busiest(), messages: Message[] = [];
    // a state is drawn at most every minute: after the first, the steps go on with the state before until the last
    mod().runRouteRequest({ plan: { plane: { selected: plan.plane.selected, boxes: plan.plane.boxes } }, pairs: PAIRS, stepCalls: FEW_CALLS, stateEveryMs: 60_000 }, (m) => messages.push(structuredClone(m)));
    const steps = messages.filter((m) => m.kind === 'step');
    expect(steps.length, 'premise: the request posts several steps').toBeGreaterThan(2);
    expect(steps.filter((m) => m.plane === undefined).length, 'every step posted its plane, though the state was the one before').toBeGreaterThan(0);
    expect(steps.filter((m) => m.plane !== undefined).length, 'a state nobody wanted was drawn and posted').toBeLessThanOrEqual(2);
  });

  it('onProgress gets each step that had nothing new, onStep each new state, and together they are every step of the router', async () => {
    const plan = busiest(), messages: Message[] = [];
    mod().runRouteRequest({ plan: { plane: { selected: plan.plane.selected, boxes: plan.plane.boxes } }, pairs: PAIRS, stepCalls: FEW_CALLS }, (m) => messages.push(structuredClone(m)));
    const stepCount = messages.filter((m) => m.kind === 'step').length;
    const progress: number[] = [], steps: number[] = [];
    await mod().routeInSteps(plan, PAIRS, (_p, i, last) => { if (!last) steps.push(i); }, undefined, { stepCalls: FEW_CALLS, channel: 'perf-spec', onProgress: (i) => progress.push(i) });
    expect(progress.length, 'onProgress was never called').toBeGreaterThan(0);
    expect(progress.length + steps.length, 'a router step reached neither onStep nor onProgress').toBe(stepCount);
    expect([...progress, ...steps].sort((a, b) => a - b), 'the indices are not the router\'s own, one each').toEqual(Array.from({ length: stepCount }, (_, i) => i));
  });
});

/**
 * Progress while the router sets up its first state (Q-1115, perf round 4). The measured defect: the set-up before the router's first state (its
 * ports, every join's route options and their geometry, then the first drawing) ran in one piece and posted nothing, so on a slow pick the page saw no
 * progress until the first state came. The owner asked for progress each second or less.
 *
 * - the router reports its set-up as it goes (`onSetup`, a share of the set-up done, growing, below 1), at least once per join;
 * - the host posts that as `progress` with no index, at least once a second by its clock: an index there would differ between two runs of one
 *   request (it follows the clock), and the page's thread, taking over from a worker that died, skips the steps the worker handed over by index.
 *
 * The clock here moves with the work (round 5): it is this machine's own clock, run as a page that is SLOWER times slower than GitHub's machines would
 * read it, whichever machine runs the spec (`timesSlowerThanGithub`): with every processor busy the best run's pause was 30 to 31 of the 33 ms the limit
 * leaves in this machine's own milliseconds, and 11 ms alone. A clock that moves only when it is read (a fixed step per read) cannot tell a set-up that posts nothing for seven
 * seconds from one that reads the clock often, so the first drawing and the choice of ports counted as one read each. The plane is the bench's
 * 120-type plane of the most joined type, the busiest set-up there is.
 */
describe('the router posts progress while it sets up its first state (Q-1115, perf round 4)', () => {
  const SLOWER = 30;
  const workClock = (): { now: () => number; restore: () => void } => {
    // the machine is timed right before each run, so a busy moment reaches both
    const rate = SLOWER / timesSlowerThanGithub();
    const real = performance.now.bind(performance), t0 = real();
    const now = (): number => (real() - t0) * rate;
    const spy = vi.spyOn(performance, 'now').mockImplementation(now);
    return { now, restore: () => spy.mockRestore() };
  };
  /** The focus plane of the bench's most joined type of the 120. */
  const benchPlan = (): { plan: FocusPlan; pairs: Pairs } => {
    const m = bench120Model(), P = placeTypes3d(m, { cardWidth: CARD });
    const homes = new Map(m.names.map((n, i) => [n, P[i]] as const)), heights = new Map(m.names.map((n, i) => [n, m.heights[i]] as const));
    const joins = new Map<string, number>();
    for (const [a, b] of m.pairs) for (const n of [a, b]) joins.set(n, (joins.get(n) ?? 0) + 1);
    const name = [...joins].sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1))[0]![0];
    return { plan: focusPlane({ homes, heights, pairs: m.pairs, selection: { kind: 'type', name }, view: { width: 1280, height: 900 }, cardWidth: CARD }), pairs: m.pairs };
  };

  it('the set-up reports its share at least once per join before the first state, growing and below 1', () => {
    const plan = busiest(), shares: number[] = [];
    const joins = routeFocusPlane(plan, PAIRS).edges.length;
    const g = mod().routeFocusPlaneSteps(plan, PAIRS, { onSetup: (share) => shares.push(share) });
    g.next();
    expect(shares.length, 'the set-up before the first state reported no progress').toBeGreaterThanOrEqual(joins);
    expect(shares.every((s, i) => s >= 0 && s < 1 && (i === 0 || s >= shares[i - 1]!)), `the set-up's shares do not grow from 0 below 1: ${shares.slice(0, 12).join(', ')}`).toBe(true);
  });

  it('the host posts progress with no index at least every 1000 ms of its clock until the first state, and the router\'s own steps keep their indices', () => {
    const { plan, pairs } = benchPlan();
    // one set-up first, unclocked, so the timed one is not a cold start's (code the engine has not run yet takes several times as long)
    mod().routeFocusPlaneSteps(plan, pairs, { stepCalls: FEW_CALLS }).next();
    /** One timed set-up: the longest time its clock went without a post, before the first state. */
    const largestGap = (): number => {
      const posted: Array<{ m: Message; at: number }> = [];
      const clock = workClock();
      try {
        // the set-up and the first steps are what is timed: the request is not run to its end (seconds on this plane)
        const run = startRouteRequest({ plan: { plane: { selected: plan.plane.selected, boxes: plan.plane.boxes } }, pairs, stepCalls: FEW_CALLS }, (m) => posted.push({ m: structuredClone(m), at: clock.now() }));
        while (posted.filter((p) => p.m.kind === 'step').length < 3 && !run.advance()) { /* one message per advance */ }
      } finally { clock.restore(); }
      const first = posted.findIndex((p) => p.m.kind === 'step');
      const before = posted.slice(0, first);
      expect(before.length, 'nothing was posted before the first state: the set-up was too short on this clock to need a post').toBeGreaterThan(0);
      expect(before.every((p) => p.m.kind === 'progress' && p.m.index === undefined && typeof p.m.share === 'number'), 'a message before the first state is no progress, or carries an index').toBe(true);
      const steps = posted.filter((p) => p.m.kind === 'step').map((p) => p.m.index);
      expect(steps, 'the router\'s steps lost their own indices').toEqual(steps.map((_, i) => i));
      const times = [0, ...posted.slice(0, first + 1).map((p) => p.at)];
      return Math.max(...times.slice(1).map((t, i) => t - times[i]!));
    };
    // The limit is 33 ms of real time on GitHub's machines, which one pause of a loaded machine passes. A pause hits one run; a set-up that posts too seldom is over
    // the limit in every run, so the best of up to five runs is held to it.
    const gaps: number[] = [];
    while (gaps.length < 5 && !gaps.some((g) => g <= 1000)) gaps.push(largestGap());
    expect(Math.min(...gaps), `the set-up went more than 1000 ms of the clock without a post in each of ${gaps.length} runs: ${gaps.map(Math.round).join(', ')}`).toBeLessThanOrEqual(1000);
  }, 60_000);
});

/**
 * The final routes stay those of `f65d8680d` (round 5). The case above that compares the last state with `routeFocusPlane` compares the new code with
 * itself, so a change that moved the final routes of both would pass it. These digests are of the final plane the host posts, as `f65d8680d`'s router
 * gave it (the same digests as orthogonal-router.steps.spec.ts pins for `routeFocusPlane`), under the pacing the page asks for and under no pacing at all.
 */
describe('the host\'s final plane is the one `f65d8680d` routed (Q-1115, round 5)', () => {
  const SLOW = 600_000;
  /** The first 16 hex digits of the sha-256 of a plane's boxes, edges, unrouted joins and paths. */
  async function digestOf(r: RoutedPlane): Promise<string> {
    const bytes = new TextEncoder().encode(JSON.stringify({ boxes: [...r.boxes], edges: r.edges, unrouted: r.unrouted, paths: [...r.paths] }));
    const hash = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
    return [...hash].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
  }
  /** The plane the host's last message leaves a view with. */
  function finalOf(plan: Pick<FocusPlan, 'plane'>, pairs: Pairs, stateEveryMs: number | undefined): RoutedPlane {
    let plane: RoutedPlane | undefined;
    mod().runRouteRequest({ plan: { plane: { selected: plan.plane.selected, boxes: plan.plane.boxes } }, pairs, ...(stateEveryMs === undefined ? {} : { stateEveryMs }) }, (m) => { plane = m.plane ?? plane; });
    return plane!;
  }

  it.each([[undefined], [0], [250], [60_000]])('the y-flows plane of Phase, stateEveryMs %s', async (every) => {
    expect(await digestOf(finalOf(busiest(), PAIRS, every))).toBe('5660f27a5ea93275');
  });

  it('the bench\'s 120-type plane of Check-Item-12, under the page\'s pacing', async () => {
    const m = bench120Model(), P = placeTypes3d(m, { cardWidth: CARD });
    const homes = new Map(m.names.map((n, i) => [n, P[i]] as const)), heights = new Map(m.names.map((n, i) => [n, m.heights[i]] as const));
    const plan = focusPlane({ homes, heights, pairs: m.pairs, selection: { kind: 'type', name: 'Check-Item-12' }, view: { width: 1280, height: 900 }, cardWidth: CARD });
    expect(await digestOf(finalOf(plan, m.pairs, 250))).toBe('059cf34d1e037dd6');
  }, SLOW);
});
