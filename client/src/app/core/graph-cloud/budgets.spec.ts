/**
 * The Graph tab's per-interaction budgets at 100k records (DEC-F48-2; bundle-441 R10 and R23, guard G8, challenge F7, vet g2 T1 and T2).
 *
 * The cloud is the y-flows fixture tiled 52 times (101,192 records, the real type and label mix), cross-linked so a walk leaves its tile
 * (synthetic-cloud.fixture.ts). Each pass is timed in the thread's own CPU time (`threadCpuMs`), not the wall clock, and run `RUNS` times with
 * the total divided, so a loaded runner's wait is not counted and a 10 ms tick is not the whole measurement. Each case also asserts a floor,
 * so a pass made cheap by doing less (a search that matches nothing, a walk that stays home) cannot pass:
 * - the first search on a freshly parsed cloud, with no warm-up: the fold cache is filled at load, never on the first keystroke (the premise
 *   probe measured 45-86 ms for a lazily filled one);
 * - a warm search pass, with nearly every name matching;
 * - a filter applied through the whole `applyView` pipeline the tab runs (visibility, the hide, the matches, the walk, the alphas);
 * - a depth-3 walk over a filter's edges from the busiest record, reaching more than a fifth of the cloud;
 * - a pick among every dot.
 * E1 adds parse and layout to this file.
 */
import { describe, expect, it } from 'vitest';
import { threadCpuMs } from '../../testing/thread-cpu-time';
import { DEFAULT_CAMERA, fitCamera } from './camera';
import { parseGraphCloud, type GraphCloud } from './cloud';
import { cloudVisibility, typeEntries, type CloudFilter } from './filters';
import { neighbourhood } from './neighbourhood';
import { pickAt, pickDot, projectDots, PROJECTED } from './pick';
import { dotSize } from './renderer';
import { searchMatches } from './search';
import { applyView } from './apply-view';
import { syntheticAnswer100k, syntheticCloud100k } from './synthetic-cloud.fixture';

/** DEC-F48-2's CI ceilings at 100k records, ms. */
const SEARCH_MS = 30, FILTER_MS = 50, WALK_MS = 50, PICK_MS = 20;
/** Runs per measured pass (vet g2 T1: 20 or more, the total divided). */
const RUNS = 20;
/** The text every tiled name holds ("-t<k>"): nearly every name matches, the costliest search. */
const EVERY_NAME = '-t';
const HITS_FLOOR = 0.9, WALK_FLOOR = 0.2;
const DEPTH = 3;
const W = 1280, H = 800;

/** The mean thread-CPU ms of `pass` over `runs` runs; `prepare` runs before each, untimed, and hands the pass its input. */
function meanCpu<T>(prepare: () => T, pass: (input: T) => void, runs: number): number {
  let spent = 0;
  for (let k = 0; k < runs; k++) {
    const input = prepare();
    const t0 = threadCpuMs();
    pass(input);
    spent += threadCpuMs() - t0;
  }
  return spent / runs;
}

/**
 * The mean thread-CPU ms of `pass` (see `meanCpu`), measured once more when the first measure is over `budget`, and printed when it is: a
 * loaded machine raises even thread CPU time (cache and frequency), and bundle-441's preflight 5 saw the pick at 24.5 ms against 20 while
 * other runs shared the host. A bound missed twice is the finding (pitfall-slow-load-reported-as-failure); the retry is always printed, so a
 * case that keeps needing one is seen.
 */
function cpuPerRun<T>(budget: number, label: string, prepare: () => T, pass: (input: T) => void, runs = RUNS): number {
  const first = meanCpu(prepare, pass, runs);
  if (first <= budget) return first;
  const second = meanCpu(prepare, pass, runs);
  console.warn(`budgets: ${label} took ${first.toFixed(1)} ms against ${budget} ms; measured again: ${second.toFixed(1)} ms`);
  return second;
}
const busiest = (c: GraphCloud): number => c.degree.reduce((best, d, i, all) => (d > all[best] ? i : best), 0);
/** Five types and five labels hidden, never the busiest record's type, so the walk still starts. */
function someHidden(c: GraphCloud): CloudFilter {
  const keep = c.types[c.type[busiest(c)]];
  const types = typeEntries(c).map((e) => e.key).filter((t) => t !== keep).slice(-5);
  const labels = [...c.labels].sort().slice(0, 5);
  return { hiddenTypes: new Set(types), hiddenLabels: new Set(labels) };
}
const NONE: CloudFilter = { hiddenTypes: new Set(), hiddenLabels: new Set() };

describe('budgets at 100k records (DEC-F48-2)', () => {
  const cloud = syntheticCloud100k();
  const n = cloud.ids.length;

  it('the cloud is the 100k the budgets name', () => {
    expect(n).toBeGreaterThanOrEqual(100_000);
  });

  it('the first search on a freshly loaded cloud stays within 30 ms, with nearly every name matching', () => {
    let hits = 0;
    const answer = syntheticAnswer100k();
    const ms = cpuPerRun(SEARCH_MS, 'first search', () => {
      const fresh = parseGraphCloud(answer);
      return { fresh, dot: cloudVisibility(fresh, NONE).dot };
    }, ({ fresh, dot }) => { hits = searchMatches(fresh, EVERY_NAME, dot).length; });
    expect(hits, 'the search matched what it should').toBeGreaterThan(n * HITS_FLOOR);
    expect(ms, `first search ${ms.toFixed(1)} ms`).toBeLessThanOrEqual(SEARCH_MS);
  });

  it('a search pass over 100k names stays within 30 ms, with nearly every name matching', () => {
    const dot = cloudVisibility(cloud, NONE).dot;
    let hits = searchMatches(cloud, EVERY_NAME, dot).length;
    const ms = cpuPerRun(SEARCH_MS, 'warm search', () => dot, (d) => { hits = searchMatches(cloud, EVERY_NAME, d).length; });
    expect(hits).toBeGreaterThan(n * HITS_FLOOR);
    expect(ms, `warm search ${ms.toFixed(1)} ms`).toBeLessThanOrEqual(SEARCH_MS);
  });

  it('applying a filter over 100k records stays within 50 ms', () => {
    const filter = someHidden(cloud);
    const root = busiest(cloud);
    let shown = 0, picked = -1;
    const ms = cpuPerRun(FILTER_MS, 'filter apply', () => filter, (f) => {
      const view = applyView(cloud, f, '', root, DEPTH);
      shown = view.visibility.shownRecords;
      picked = view.picked;
    });
    expect(shown, 'the filter hid something').toBeLessThan(n);
    expect(shown, 'and left most of the cloud').toBeGreaterThan(0);
    expect(picked, 'the busiest record stays picked').toBe(root);
    expect(ms, `filter apply ${ms.toFixed(1)} ms`).toBeLessThanOrEqual(FILTER_MS);
  });

  it('a depth-3 walk over a filter\'s edges from the busiest record stays within 50 ms', () => {
    const resolves = cloud.labels.includes('resolves') ? ['resolves'] : [];
    const edge = cloudVisibility(cloud, { hiddenTypes: new Set(), hiddenLabels: new Set(resolves) }).edge;
    const root = busiest(cloud);
    let reached = 0;
    const ms = cpuPerRun(WALK_MS, 'depth-3 walk', () => edge, (e) => { reached = neighbourhood(cloud, root, DEPTH, e).members.length; });
    expect(reached, 'the walk crossed tiles').toBeGreaterThan(n * WALK_FLOOR);
    expect(ms, `depth-3 walk ${ms.toFixed(1)} ms`).toBeLessThanOrEqual(WALK_MS);
  });

  it('a pick among 100k dots stays within 20 ms', () => {
    // every record on a deterministic scatter, sized as drawn, the camera fitted to all of it
    let seed = 7;
    const next = (): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 - 0.5; };
    const positions = Float32Array.from({ length: n * 3 }, () => next() * 4000);
    const sizes = Float32Array.from(cloud.degree, (d) => dotSize(d));
    const alpha = new Float32Array(n).fill(1);
    const cam = fitCamera(DEFAULT_CAMERA, positions, null, W, H);
    const aim = projectDots(positions, sizes, cam, W, H);
    const target = busiest(cloud);
    const [x, y] = [aim[target * PROJECTED], aim[target * PROJECTED + 1]];
    let hit = -1;
    // the pick the renderer runs (`pickAt`, one pass, no array made), answering the dot the two-pass form answers
    const ms = cpuPerRun(PICK_MS, 'pick', () => positions, (p) => { hit = pickAt(p, sizes, alpha, cam, W, H, x, y); });
    expect(hit, 'a dot under the pointer was found').toBeGreaterThanOrEqual(0);
    expect(hit, 'the same dot as pickDot over projectDots').toBe(pickDot(aim, alpha, x, y));
    expect(ms, `pick ${ms.toFixed(1)} ms`).toBeLessThanOrEqual(PICK_MS);
  });
});
