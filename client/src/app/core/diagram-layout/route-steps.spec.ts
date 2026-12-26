/**
 * The stepped router off the page's thread (Q-1114): `routeInSteps` runs `routeFocusPlaneSteps` in a module Web Worker (`route.worker.ts`) and
 * hands each step to `onStep` as it arrives; where no worker can start, the same steps run on the page's thread, a turn of the page between two.
 *
 * What it prevents: a slow step of an old pick drawn on the new pick's plane. A newer pick aborts the older request; a step the old worker had
 * already posted, or posts anyway, must reach no one (the forgettable case: "an aborted request calls onStep no more"). Also: a host whose final
 * step differs from `routeFocusPlane` (each plane would draw differently off the page's thread), and a page frozen for a whole routing where a
 * browser refuses workers.
 *
 * The workers here are stand-ins for the browser's: the loopback one runs the real handler (`runRouteRequest`) and passes every message through a
 * real `structuredClone`, as postMessage does; the others fail the ways a browser's can (cannot be made, fails to load, keeps posting).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as engine from './index';
import { focusPlane, type FocusPlan, type FocusSelection } from './focus-plane';
import { placeTypes3d } from './placement-3d';
import { routeFocusPlane, type RoutedPlane } from './focus-plane-routes';
import { YFLOWS_MODEL, type DiagramModelFixture } from './yflows-model.fixture';

type Pairs = DiagramModelFixture['pairs'];
type OnStep = (plane: RoutedPlane, index: number, last: boolean) => void;
/** The modules under test, read off the engine's index: before Q-1114 they do not exist, and each case says so. */
interface RouteStepsModule {
  routeInSteps(plan: FocusPlan, pairs: Pairs, onStep: OnStep, signal?: AbortSignal, options?: { stepCalls?: number; channel?: string; onProgress?: (index: number) => void; stateEveryMs?: number }): Promise<RoutedPlane>;
  endSpareRouteWorker(): void;
  runRouteRequest(request: unknown, post: (message: { kind: string }) => void): void;
  ROUTE_SPARE_IDLE_MS: number;
}
function host(): RouteStepsModule {
  const m = engine as unknown as Partial<RouteStepsModule>;
  expect(typeof m.routeInSteps, 'the engine exports no routeInSteps').toBe('function');
  expect(typeof m.runRouteRequest, 'the engine exports no runRouteRequest (route-request.ts)').toBe('function');
  return m as RouteStepsModule;
}

/** orthogonal-router.spec.ts's card width and view. */
const CARD = 208, VIEW = { width: 1280, height: 720 };
/** A step bound small enough that a y-flows plane yields several steps. */
const FEW_CALLS = 2000;

/** Every y-flows plane the router specs route: each type, and each pair of two types. */
function yflowsPlanes(): Array<{ key: string; plan: FocusPlan }> {
  const P = placeTypes3d(YFLOWS_MODEL, { cardWidth: CARD });
  const homes = new Map(YFLOWS_MODEL.names.map((n, i) => [n, P[i]] as const)), heights = new Map(YFLOWS_MODEL.names.map((n, i) => [n, YFLOWS_MODEL.heights[i]] as const));
  const sels: Array<[string, FocusSelection]> = YFLOWS_MODEL.names.map((n) => [n, { kind: 'type', name: n }]);
  for (const [a, b] of YFLOWS_MODEL.pairs) if (a !== b) sels.push([`${a} / ${b}`, { kind: 'pair', a, b }]);
  return sels.map(([key, selection]) => ({ key, plan: focusPlane({ homes, heights, pairs: YFLOWS_MODEL.pairs, selection, view: VIEW, cardWidth: CARD }) }));
}
const PLANES = yflowsPlanes();
/** The plane of the most joined type: the most lines, so the most steps. */
const BUSY = PLANES[0];

/** A browser's module worker running the real handler: each message both ways goes through structuredClone, and arrives as its own task. */
class LoopbackWorker {
  static made: LoopbackWorker[] = [];
  static posted: Array<{ kind: string }> = [];
  terminated = false;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  constructor() { LoopbackWorker.made.push(this); }
  postMessage(request: unknown): void {
    const copy = structuredClone(request);
    setTimeout(() => this.handle(copy), 0);
  }
  protected handle(request: unknown): void {
    if (this.terminated) return;
    host().runRouteRequest(request, (m) => {
      LoopbackWorker.posted.push(m);
      const data = structuredClone(m);
      setTimeout(() => { if (!this.terminated) this.onmessage?.({ data }); }, 0);
    });
  }
  terminate(): void { this.terminated = true; }
}

/** A worker whose module has not run yet when it is posted to: what it is sent waits in its queue until its handler exists. */
class LateWorker extends LoopbackWorker {
  static loadMs = 20;
  private inbox: unknown[] | null = [];
  constructor() {
    super();
    setTimeout(() => { const queued = this.inbox ?? []; this.inbox = null; for (const r of queued) this.handle(r); }, LateWorker.loadMs);
  }
  override postMessage(request: unknown): void {
    if (this.inbox) this.inbox.push(structuredClone(request));
    else super.postMessage(request);
  }
}

/** A worker that keeps posting steps after it is terminated, to the handler it was given: a step already in flight when the pick changed. */
const stubborn: Array<ReturnType<typeof setInterval>> = [];
class StubbornWorker {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  postMessage(): void {
    const deliver = this.onmessage;
    let index = 0;
    stubborn.push(setInterval(() => deliver?.({ data: { kind: 'step', index: index++, plane: routeFocusPlane(BUSY.plan, []) } }), 2));
  }
  terminate(): void { /* it does not stop */ }
}

/** A worker whose script did not load: `onerror` with no message, marked handled. */
class BrokenWorker {
  onmessage: ((event: unknown) => void) | null = null;
  onerror: ((event: { message: string; preventDefault(): void }) => void) | null = null;
  postMessage(): void { queueMicrotask(() => this.onerror?.({ message: '', preventDefault: () => undefined })); }
  terminate(): void { /* nothing runs */ }
}

/** A worker that runs the real handler but gets only its first `STEPS_BEFORE_DEATH` messages out, then says nothing more (`silent`) or errors (`error`): a worker killed mid-run. */
const STEPS_BEFORE_DEATH = 3;
class DyingWorker extends LoopbackWorker {
  static how: 'silent' | 'error' = 'silent';
  protected override handle(request: unknown): void {
    if (this.terminated) return;
    let posted = 0;
    host().runRouteRequest(request, (m) => {
      if (posted++ >= STEPS_BEFORE_DEATH) return;
      const data = structuredClone(m);
      setTimeout(() => { if (!this.terminated) this.onmessage?.({ data }); }, 0);
      if (posted === STEPS_BEFORE_DEATH && DyingWorker.how === 'error') setTimeout(() => this.onerror?.({ message: 'out of memory', preventDefault: () => undefined }), 0);
    });
  }
}

/** A worker whose script did not load, counting the ones made. */
class UnloadableWorker extends BrokenWorker {
  static made = 0;
  constructor() { super(); UnloadableWorker.made++; }
}

interface Seen { index: number; last: boolean; plane: RoutedPlane }
function collect(): { seen: Seen[]; onStep: OnStep; onProgress: (index: number) => void } {
  const seen: Seen[] = [];
  // a step with nothing new (onProgress) is the plane before again, as the whole run's messages carry it
  return { seen, onStep: (plane, index, last) => seen.push({ plane, index, last }), onProgress: (index) => seen.push({ plane: seen[seen.length - 1]!.plane, index, last: false }) };
}

afterEach(() => {
  (engine as unknown as Partial<RouteStepsModule>).endSpareRouteWorker?.();
  for (const t of stubborn.splice(0)) clearInterval(t);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  LoopbackWorker.made = [];
  LoopbackWorker.posted = [];
});

describe('routeInSteps through a worker', () => {
  it('ends on routeFocusPlane\'s routes, received through a real structured clone, on every y-flows plane', async () => {
    vi.stubGlobal('Worker', LoopbackWorker);
    const m = host();
    for (const { key, plan } of PLANES) {
      const { seen, onStep } = collect();
      const final = await m.routeInSteps(plan, YFLOWS_MODEL.pairs, onStep);
      const expected = routeFocusPlane(plan, YFLOWS_MODEL.pairs);
      expect(final, key).toEqual(expected);
      expect(seen[seen.length - 1].plane, key).toEqual(expected);
    }
    expect(LoopbackWorker.made.length).toBeGreaterThan(0);
  });

  it('hands over the steps in order with increasing index, and onStep sees last true exactly once, on the last', async () => {
    vi.stubGlobal('Worker', LoopbackWorker);
    const { seen, onStep } = collect();
    await host().routeInSteps(BUSY.plan, YFLOWS_MODEL.pairs, onStep, undefined, { stepCalls: FEW_CALLS });
    expect(seen.length).toBeGreaterThan(2);
    for (let i = 1; i < seen.length; i++) expect(seen[i].index).toBeGreaterThan(seen[i - 1].index);
    expect(seen.filter((s) => s.last).length).toBe(1);
    expect(seen[seen.length - 1].last).toBe(true);
  });

  it('calls onStep no more once its request is aborted, though the worker keeps posting, and rejects with the abort\'s reason', async () => {
    vi.stubGlobal('Worker', StubbornWorker);
    const controller = new AbortController();
    let calls = 0;
    const settled = host().routeInSteps(BUSY.plan, YFLOWS_MODEL.pairs, () => { if (++calls === 2) controller.abort(new Error('a newer pick')); }, controller.signal)
      .then(() => 'resolved', (e: Error) => e.message);
    expect(await settled).toBe('a newer pick');
    await new Promise((r) => setTimeout(r, 40));
    expect(calls).toBe(2);
  });

  it('answers a request posted to a worker before its module has run, the warm spare included', async () => {
    vi.stubGlobal('Worker', LateWorker);
    const m = host();
    const first = new AbortController();
    const one = m.routeInSteps(BUSY.plan, YFLOWS_MODEL.pairs, () => undefined, first.signal).catch(() => 'aborted');
    first.abort(new Error('a newer pick'));
    expect(await one).toBe('aborted');
    // the second pick takes the spare the first one left, posted to before its module ran
    const takenSpare = LoopbackWorker.made[1];
    const final = await m.routeInSteps(PLANES[1].plan, YFLOWS_MODEL.pairs, () => undefined);
    expect(final).toEqual(routeFocusPlane(PLANES[1].plan, YFLOWS_MODEL.pairs));
    expect(takenSpare.terminated).toBe(true);
  });

  it('a plane with no pairs: one done message, and onStep called once, last', async () => {
    vi.stubGlobal('Worker', LoopbackWorker);
    const { seen, onStep } = collect();
    const final = await host().routeInSteps(BUSY.plan, [], onStep);
    expect(LoopbackWorker.posted.map((p) => p.kind)).toEqual(['done']);
    expect(seen.map((s) => s.last)).toEqual([true]);
    expect(final).toEqual(routeFocusPlane(BUSY.plan, []));
  });

  it('ends the warm spare after it has been idle for the idle limit', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', LoopbackWorker);
    const m = host();
    const done = m.routeInSteps(BUSY.plan, [], () => undefined);
    await vi.advanceTimersByTimeAsync(10);
    await done;
    const spare = LoopbackWorker.made[1];
    expect(spare.terminated).toBe(false);
    await vi.advanceTimersByTimeAsync(m.ROUTE_SPARE_IDLE_MS);
    expect(spare.terminated).toBe(true);
  });
});

describe('routeInSteps where no worker can start', () => {
  it.each([
    ['a constructor that throws, as a browser that refuses a worker does', class { constructor() { throw new DOMException('workers are not allowed here', 'SecurityError'); } }],
    ['a worker that fails to load', BrokenWorker],
    ['no Worker at all', undefined],
  ])('runs the same steps on the page\'s thread: %s', async (_name, worker) => {
    vi.stubGlobal('Worker', worker);
    const { seen, onStep } = collect();
    const final = await host().routeInSteps(BUSY.plan, YFLOWS_MODEL.pairs, onStep);
    const expected = routeFocusPlane(BUSY.plan, YFLOWS_MODEL.pairs);
    expect(final).toEqual(expected);
    expect(seen.filter((s) => s.last).length).toBe(1);
    expect(seen[seen.length - 1].plane).toEqual(expected);
  });

  it('gives the page a turn between two steps', async () => {
    vi.stubGlobal('Worker', undefined);
    let pageTurned = false;
    setTimeout(() => { pageTurned = true; }, 0);
    const turnedAt: boolean[] = [];
    await host().routeInSteps(BUSY.plan, YFLOWS_MODEL.pairs, () => turnedAt.push(pageTurned), undefined, { stepCalls: FEW_CALLS });
    expect(turnedAt.length).toBeGreaterThan(1);
    expect(turnedAt[0]).toBe(false);
    expect(turnedAt[1]).toBe(true);
  });
});

describe('routeInSteps where the worker dies mid-run', () => {
  const REQUEST = { plan: BUSY.plan, pairs: YFLOWS_MODEL.pairs, stepCalls: FEW_CALLS };
  /** What a whole run hands over, step by step: the router is seeded, so a rerun of it gives these again, in this order. */
  function wholeRun(): Seen[] {
    const out: Seen[] = [];
    let plane: RoutedPlane | undefined;
    host().runRouteRequest(REQUEST, (m) => {
      const msg = m as { kind: string; index: number; plane?: RoutedPlane };
      // the set-up's progress carries no index and is not handed over again by the page's thread
      if (msg.kind === 'progress') return;
      plane = msg.plane ?? plane;
      out.push({ index: msg.index, last: msg.kind === 'done', plane: plane as RoutedPlane });
    });
    return out;
  }
  /** Drives the fake clock until `settled` has, so a silence limit and the fallback's turns all pass. */
  async function drive(settled: Promise<unknown>): Promise<void> {
    let done = false;
    void settled.then(() => { done = true; }, () => { done = true; });
    await vi.advanceTimersByTimeAsync(61_000);
    for (let i = 0; i < 4000 && !done; i++) await vi.advanceTimersByTimeAsync(5);
    expect(done, 'the run never settled').toBe(true);
  }

  it.each([['goes silent', 'silent'], ['errors', 'error']] as const)('a worker that %s after its third step: the page\'s thread goes on from the fourth, with the router\'s own indices and no plane handed over twice', async (_name, how) => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', DyingWorker);
    DyingWorker.how = how;
    const whole = wholeRun();
    expect(whole.length, 'the plane must take more than three steps for the case to mean anything').toBeGreaterThan(STEPS_BEFORE_DEATH + 2);
    const { seen, onStep, onProgress } = collect();
    // every state drawn (stateEveryMs 0), as the whole run's are
    const settled = host().routeInSteps(BUSY.plan, YFLOWS_MODEL.pairs, onStep, undefined, { stepCalls: FEW_CALLS, onProgress, stateEveryMs: 0 });
    await drive(settled);
    const final = await settled;
    expect(seen.map((s) => s.index)).toEqual(whole.map((s) => s.index));
    expect(new Set(seen.map((s) => s.index)).size).toBe(seen.length);
    expect(seen.map((s) => s.last)).toEqual(whole.map((s) => s.last));
    expect(seen.map((s) => s.plane)).toEqual(whole.map((s) => s.plane));
    expect(final).toEqual(routeFocusPlane(BUSY.plan, YFLOWS_MODEL.pairs));
  });

  it.each([['goes silent', 'silent'], ['errors', 'error']] as const)('R7: with the host\'s own pacing on, a worker that %s after its third step: the page\'s thread goes on after it, no index twice or out of order, ending on the router\'s final plane', async (_name, how) => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', DyingWorker);
    DyingWorker.how = how;
    // the host's pacing (stateEveryMs 250) as the page gives it: which steps carry a new state follows each thread's clock, so the indices are what is compared
    const { seen, onStep, onProgress } = collect();
    const settled = host().routeInSteps(BUSY.plan, YFLOWS_MODEL.pairs, onStep, undefined, { stepCalls: FEW_CALLS, onProgress });
    await drive(settled);
    const final = await settled;
    const indices = seen.map((s) => s.index);
    expect(indices.length, 'premise: the run handed over steps').toBeGreaterThan(STEPS_BEFORE_DEATH);
    expect(indices, 'a step index came twice or out of order').toEqual([...new Set(indices)].sort((a, b) => a - b));
    expect(indices[0], 'the first index is not the router\'s own 0').toBe(0);
    expect(seen.filter((s) => s.last).length, 'the run did not end once, last').toBe(1);
    expect(seen[seen.length - 1]!.last, 'the last step handed over is not the one marked last').toBe(true);
    expect(final).toEqual(routeFocusPlane(BUSY.plan, YFLOWS_MODEL.pairs));
  });
});

/**
 * The set-up's progress through the host (Q-1115, perf round 4): the router posts `progress` with no index while it sets up its first state, and the
 * host hands it to `onProgress` as a place before the first step's index 0 (between -1 and 0, growing), so a view's hairline moves while the first
 * state is made. The page's thread, taking over from a worker that died after handing steps over, sets up again: its set-up progress then lies behind
 * what the view has already been given and is not handed on, so the hairline never goes back and the step indices stay the router's own.
 *
 * The clock is fake: each read moves it on by READ_MS, as if that much work had passed since the read before.
 */
describe('routeInSteps hands the set-up\'s progress on (Q-1115, perf round 4)', () => {
  const READ_MS = 120;
  /** A worker that runs the real handler and dies (an error event) once it has posted its first `states` steps. */
  class DiesAfterStates extends LoopbackWorker {
    static states = 1;
    protected override handle(request: unknown): void {
      if (this.terminated) return;
      let steps = 0, dead = false;
      host().runRouteRequest(request, (m) => {
        if (dead) return;
        const data = structuredClone(m);
        setTimeout(() => { if (!this.terminated) this.onmessage?.({ data }); }, 0);
        if (m.kind === 'step' && ++steps === DiesAfterStates.states) { dead = true; setTimeout(() => this.onerror?.({ message: 'out of memory', preventDefault: () => undefined }), 0); }
      });
    }
  }
  /** Every place the host hands a view, in order: a step's index from onStep, a progress place from onProgress. */
  async function places(): Promise<Array<{ at: number; step: boolean }>> {
    let t = 0;
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => (t += READ_MS));
    const out: Array<{ at: number; step: boolean }> = [];
    try {
      await host().routeInSteps(BUSY.plan, YFLOWS_MODEL.pairs, (_p, index) => out.push({ at: index, step: true }), undefined, { stepCalls: FEW_CALLS, onProgress: (at) => out.push({ at, step: false }) });
    } finally { spy.mockRestore(); }
    return out;
  }

  it('on the page\'s thread: the set-up\'s progress comes before the first step, as places from -1 up to 0, growing', async () => {
    vi.stubGlobal('Worker', undefined);
    const seen = await places();
    const first = seen.findIndex((s) => s.step);
    const setup = seen.slice(0, first);
    expect(setup.length, 'the view was handed no progress before the first state').toBeGreaterThan(0);
    expect(setup.every((s, i) => s.at >= -1 && s.at < 0 && (i === 0 || s.at >= setup[i - 1]!.at)), `the set-up's places are not growing between -1 and 0: ${setup.map((s) => s.at).join(', ')}`).toBe(true);
    expect(seen[first]!.at, 'the first step is not index 0').toBe(0);
  });

  it('through a worker that dies after its first state: the hairline never goes back and every step index comes once, in order', async () => {
    vi.stubGlobal('Worker', DiesAfterStates);
    const seen = await places();
    expect(seen.some((s) => !s.step && s.at < 0), 'premise: the worker posted the set-up\'s progress').toBe(true);
    const back = seen.findIndex((s, i) => i > 0 && s.at < seen[i - 1]!.at);
    expect(back, `the view was handed a place behind one it had: ${seen.map((s) => s.at).join(', ')}`).toBe(-1);
    const steps = seen.filter((s) => s.step).map((s) => s.at);
    expect(steps, 'a step index came twice or out of order').toEqual([...new Set(steps)].sort((a, b) => a - b));
  });
});

describe('routeInSteps called again without an abort', () => {
  it('ends the older call: its onStep is not called after the newer call starts, and it rejects', async () => {
    vi.stubGlobal('Worker', LoopbackWorker);
    const m = host();
    let calls = 0, firstStep: () => void = () => undefined;
    const stepped = new Promise<void>((resolve) => { firstStep = resolve; });
    const older = m.routeInSteps(BUSY.plan, YFLOWS_MODEL.pairs, () => { if (++calls === 1) firstStep(); }, undefined, { stepCalls: FEW_CALLS }).then(() => 'resolved', () => 'rejected');
    await stepped;
    const callsAtNewer = calls;
    const newer = await m.routeInSteps(PLANES[1].plan, YFLOWS_MODEL.pairs, () => undefined);
    expect(await older).toBe('rejected');
    expect(calls).toBe(callsAtNewer);
    expect(newer).toEqual(routeFocusPlane(PLANES[1].plan, YFLOWS_MODEL.pairs));
  });

  it('keeps calls on different channels apart: both run to their end', async () => {
    vi.stubGlobal('Worker', LoopbackWorker);
    const m = host();
    const one = collect(), two = collect();
    const [a, b] = await Promise.all([
      m.routeInSteps(PLANES[0].plan, YFLOWS_MODEL.pairs, one.onStep, undefined, { channel: 'one' }),
      m.routeInSteps(PLANES[1].plan, YFLOWS_MODEL.pairs, two.onStep, undefined, { channel: 'two' }),
    ]);
    expect(a).toEqual(routeFocusPlane(PLANES[0].plan, YFLOWS_MODEL.pairs));
    expect(b).toEqual(routeFocusPlane(PLANES[1].plan, YFLOWS_MODEL.pairs));
    expect(one.seen[one.seen.length - 1].last).toBe(true);
    expect(two.seen[two.seen.length - 1].last).toBe(true);
  });

  it('still ends with the caller\'s own abort reason when the caller aborts', async () => {
    vi.stubGlobal('Worker', LoopbackWorker);
    const controller = new AbortController();
    const settled = host().routeInSteps(BUSY.plan, YFLOWS_MODEL.pairs, () => undefined, controller.signal).then(() => 'resolved', (e: Error) => e.message);
    controller.abort(new Error('left the page'));
    expect(await settled).toBe('left the page');
  });
});

describe('routeInSteps after a route worker that failed to load', () => {
  it('makes no new worker on the next pick and goes straight to the page\'s thread', async () => {
    UnloadableWorker.made = 0;
    vi.stubGlobal('Worker', UnloadableWorker);
    const m = host();
    const first = await m.routeInSteps(BUSY.plan, YFLOWS_MODEL.pairs, () => undefined);
    const madeByFirst = UnloadableWorker.made;
    expect(madeByFirst).toBeGreaterThan(0);
    const second = collect();
    const final = await m.routeInSteps(PLANES[1].plan, YFLOWS_MODEL.pairs, second.onStep);
    expect(UnloadableWorker.made).toBe(madeByFirst);
    expect(first).toEqual(routeFocusPlane(BUSY.plan, YFLOWS_MODEL.pairs));
    expect(final).toEqual(routeFocusPlane(PLANES[1].plan, YFLOWS_MODEL.pairs));
    expect(second.seen[second.seen.length - 1].last).toBe(true);
  });
});

/**
 * What the host asks the worker (F-PE1, the pre-ship sweep): the request carries the plane's own pairs and no others. The router reads of a
 * request's pairs only those that join two boxes of the plane, so every other pair of the scene is cloned and posted to the worker for nothing,
 * a pick of a 120-type scene posting hundreds of pairs for a plane of a few.
 */
describe('routeInSteps posts the worker the plane\'s pairs only (F-PE1)', () => {
  /** A worker that keeps each request it is posted, and runs it as the loopback worker does. */
  class RequestSpy extends LoopbackWorker {
    static requests: Array<{ pairs: Pairs }> = [];
    override postMessage(request: unknown): void {
      RequestSpy.requests.push(request as { pairs: Pairs });
      super.postMessage(request);
    }
  }
  it('the request holds the pairs joining two boxes of the plane, in the scene\'s order; the routes stay routeFocusPlane\'s', async () => {
    vi.stubGlobal('Worker', RequestSpy);
    RequestSpy.requests = [];
    const names = new Set([...(BUSY.plan.plane.selected ? [BUSY.plan.plane.selected] : []), ...BUSY.plan.plane.boxes].map((b) => b.name));
    // the scene's pairs, and two more that touch the plane at one end or at none
    const pairs: Pairs = [...YFLOWS_MODEL.pairs, ['Phase', 'Nowhere'], ['Nowhere', 'Elsewhere']];
    const expected = pairs.filter(([a, b]) => names.has(a) && names.has(b));
    expect(expected.length, 'premise: the plane holds some of the scene\'s pairs').toBeGreaterThan(0);
    expect(expected.length, 'premise: the scene has pairs the plane does not hold').toBeLessThan(pairs.length);
    const final = await host().routeInSteps(BUSY.plan, pairs, () => undefined);
    expect(RequestSpy.requests.length, 'premise: the request was posted to a worker').toBeGreaterThan(0);
    expect(RequestSpy.requests[0]!.pairs, 'the request carried pairs the plane does not hold').toEqual(expected);
    expect(final).toEqual(routeFocusPlane(BUSY.plan, YFLOWS_MODEL.pairs));
  });
});

/**
 * A route worker that never loaded leaves a trace (F-OB1): the host fell back silently, so a user whose worker never started had nothing to
 * diagnose. One warning with the failure's own message, in the branch that decides the worker is unloadable; no name of the user's data.
 */
describe('routeInSteps warns once when a route worker never loaded (F-OB1)', () => {
  /** Its own constructor: the host remembers an unloadable worker by it, and the case before this one has marked `UnloadableWorker`. */
  class NeverLoads extends BrokenWorker { /* a script that does not load */ }
  it('warns once with the failure\'s message, not again on the next pick, and names none of the plane\'s types', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      vi.stubGlobal('Worker', NeverLoads);
      const m = host();
      await m.routeInSteps(BUSY.plan, YFLOWS_MODEL.pairs, () => undefined);
      await m.routeInSteps(PLANES[1].plan, YFLOWS_MODEL.pairs, () => undefined);
      expect(warn, 'the host did not warn once that its worker never loaded').toHaveBeenCalledTimes(1);
      const text = warn.mock.calls[0]!.map(String).join(' ');
      expect(text, 'the warning does not carry the failure\'s message').toContain('route worker failed to load or start');
      for (const n of YFLOWS_MODEL.names) expect(text.includes(n), `the warning names the type ${n}`).toBe(false);
    } finally { warn.mockRestore(); }
  });
});

/**
 * A worker that spoke and then died is no unloadable script (G2, the sweep): a regression guard on the branch F-OB1 touches, so the next pick
 * makes a worker again and does not go to the page's thread at once.
 */
describe('routeInSteps after a worker that died having spoken (G2)', () => {
  it('the next pick makes a worker of its own', async () => {
    vi.stubGlobal('Worker', DyingWorker);
    DyingWorker.how = 'error';
    const m = host();
    await m.routeInSteps(BUSY.plan, YFLOWS_MODEL.pairs, () => undefined, undefined, { stepCalls: FEW_CALLS });
    // the warm spare is ended, so a worker the next pick has is one it makes itself
    m.endSpareRouteWorker();
    const made = LoopbackWorker.made.length;
    await m.routeInSteps(PLANES[1].plan, YFLOWS_MODEL.pairs, () => undefined, undefined, { stepCalls: FEW_CALLS });
    expect(LoopbackWorker.made.length, 'the pick after a worker that had spoken made no worker').toBeGreaterThan(made);
  });
});
