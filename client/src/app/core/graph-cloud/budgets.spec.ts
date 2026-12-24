/**
 * The Graph tab's per-interaction budgets at 100k records (DEC-F48-2; bundle-441 R10 and R23, guard G8, challenge F7, vet g2 T1 and T2).
 *
 * The cloud is the y-flows fixture tiled 52 times (101,192 records, the real type and label mix), cross-linked so a walk leaves its tile
 * (synthetic-cloud.fixture.ts). Each pass is timed in the thread's own CPU time, not the wall clock, in GitHub's milliseconds on any machine (`leastGithubMs`), and the least of
 * several passes is the cost, so a loaded runner's wait is not counted and contention, which only adds time, does not fail a bound. Each case also asserts a floor,
 * so a pass made cheap by doing less (a search that matches nothing, a walk that stays home) cannot pass:
 * - the first search on a freshly parsed cloud, with no warm-up: the fold cache is filled at load, never on the first keystroke (the premise
 *   probe measured 45-86 ms for a lazily filled one);
 * - a warm search pass, with nearly every name matching;
 * - a filter applied through the whole `applyView` pipeline the tab runs (visibility, the hide, the matches, the walk, the alphas);
 * - a depth-3 walk over a filter's edges from the busiest record, reaching more than a fifth of the cloud;
 * - a pick among every dot.
 * DEC-F48-2's other two CI ceilings sit beside the module each one measures: the parse of a 100k cloud (300 ms) in cloud.spec.ts and a
 * 2k layout (5 s) in layout.worker.spec.ts. The browser numbers (first picture, orbit, click to panel) are testing/graph-cloud-bench.mjs's.
 */
import { describe, expect, it } from 'vitest';
import { leastGithubMs } from '../../testing/machine-speed';
import { DEFAULT_CAMERA, fitCamera } from './camera';
import { parseGraphCloud, type GraphCloud } from './cloud';
import { cloudVisibility, typeEntries, type CloudFilter } from './filters';
import { LIT_EDGE_ALPHA, neighbourhood } from './neighbourhood';
import { LINE_HIT_PX, pickAt, pickDot, pickLine, projectDots, PROJECTED } from './pick';
import { baseEdgeAlpha, createCloudRenderer, dotSize } from './renderer';
import { GlRecord, fakeGl } from './fake-webgl2.fixture';
import { searchMatches } from './search';
import { applyView } from './apply-view';
import { directedFanAnswer, syntheticAnswer100k, syntheticCloud100k } from './synthetic-cloud.fixture';

/** DEC-F48-2's CI ceilings at 100k records, ms. */
const SEARCH_MS = 30, FILTER_MS = 50, WALK_MS = 50, PICK_MS = 20;
/** The renderer's restyle on a pick: this bundle's share of the click's 50 ms (bundle-442), not a DEC-F48-2 ceiling. */
const RESTYLE_MS = 15;
/** The text every tiled name holds ("-t<k>"): nearly every name matches, the costliest search. */
const EVERY_NAME = '-t';
const HITS_FLOOR = 0.9, WALK_FLOOR = 0.2;
const DEPTH = 3;
/** Passes each reading times and divides: the thread clock ticks in 10 ms, so a pass of a few ms reads 0 alone (thread-cpu-time.ts). */
const PASSES = 20;
/** Passes a reading of work under a millisecond times: 20 of them still read 0 ms there. */
const CHEAP_PASSES = 500;
const W = 1280, H = 800;

const busiest = (c: GraphCloud): number => c.degree.reduce((best, d, i, all) => (d > all[best] ? i : best), 0);
/** Five types and five labels hidden, never the busiest record's type, so the walk still starts. */
function someHidden(c: GraphCloud): CloudFilter {
  const keep = c.types[c.type[busiest(c)]];
  const types = typeEntries(c).map((e) => e.key).filter((t) => t !== keep).slice(-5);
  const labels = [...c.labels].sort().slice(0, 5);
  return { hiddenTypes: new Set(types), hiddenLabels: new Set(labels), hiddenKinds: new Set() };
}
const NONE: CloudFilter = { hiddenTypes: new Set(), hiddenLabels: new Set(), hiddenKinds: new Set() };

describe('budgets at 100k records (DEC-F48-2)', () => {
  const cloud = syntheticCloud100k();
  const n = cloud.ids.length;

  it('the cloud is the 100k the budgets name', () => {
    expect(n).toBeGreaterThanOrEqual(100_000);
  });

  it('the first search on a freshly loaded cloud stays within 30 ms, with nearly every name matching', () => {
    // each pass is on its own freshly parsed cloud (the first search has no warm-up), so a reading's passes parse 20 clouds: three readings, not five
    const FIRST_READINGS = 3;
    let hits = 0;
    const answer = syntheticAnswer100k();
    const { ms } = leastGithubMs(({ fresh, dot }) => { hits = searchMatches(fresh, EVERY_NAME, dot).length; }, FIRST_READINGS, () => {
      const fresh = parseGraphCloud(answer);
      return { fresh, dot: cloudVisibility(fresh, NONE).dot };
    }, PASSES);
    expect(hits, 'the search matched what it should').toBeGreaterThan(n * HITS_FLOOR);
    expect(ms, `first search ${ms.toFixed(1)} ms`).toBeLessThanOrEqual(SEARCH_MS);
  });

  it('a search pass over 100k names stays within 30 ms, with nearly every name matching', () => {
    const dot = cloudVisibility(cloud, NONE).dot;
    let hits = searchMatches(cloud, EVERY_NAME, dot).length;
    const { ms } = leastGithubMs(() => { hits = searchMatches(cloud, EVERY_NAME, dot).length; }, undefined, undefined, PASSES);
    expect(hits).toBeGreaterThan(n * HITS_FLOOR);
    expect(ms, `warm search ${ms.toFixed(1)} ms`).toBeLessThanOrEqual(SEARCH_MS);
  });

  it('applying a filter over 100k records stays within 50 ms', () => {
    const filter = someHidden(cloud);
    const root = busiest(cloud);
    let shown = 0, picked = -1;
    const { ms } = leastGithubMs(() => {
      const view = applyView(cloud, filter, '', root, DEPTH);
      shown = view.visibility.shownRecords;
      picked = view.picked;
    }, undefined, undefined, PASSES);
    expect(shown, 'the filter hid something').toBeLessThan(n);
    expect(shown, 'and left most of the cloud').toBeGreaterThan(0);
    expect(picked, 'the busiest record stays picked').toBe(root);
    expect(ms, `filter apply ${ms.toFixed(1)} ms`).toBeLessThanOrEqual(FILTER_MS);
  });

  it('a depth-3 walk over a filter\'s edges from the busiest record stays within 50 ms', () => {
    const resolves = cloud.labels.includes('resolves') ? ['resolves'] : [];
    const edge = cloudVisibility(cloud, { hiddenTypes: new Set(), hiddenLabels: new Set(resolves), hiddenKinds: new Set() }).edge;
    const root = busiest(cloud);
    let reached = 0;
    const { ms } = leastGithubMs(() => { reached = neighbourhood(cloud, root, DEPTH, edge).members.length; }, undefined, undefined, PASSES);
    expect(reached, 'the walk crossed tiles').toBeGreaterThan(n * WALK_FLOOR);
    expect(ms, `depth-3 walk ${ms.toFixed(1)} ms`).toBeLessThanOrEqual(WALK_MS);
  });

  // bundle-442 bench: click to panel took 95-119 ms against 50 ms at 100k, and the renderer's restyle was 38 ms of it, two small
  // array copies per edge; this ceiling is that step's share of the click
  it('a pick\'s restyle of 100k dots and their lines stays within 15 ms', () => {
    const view = applyView(cloud, NONE, '', busiest(cloud), DEPTH);
    const lit = view.alpha.edges.reduce((k, a) => (a >= LIT_EDGE_ALPHA ? k + 1 : k), 0);
    expect(lit, 'the pick lights a neighbourhood of lines, so the lit colour path is timed').toBeGreaterThan(1000);
    const positions = Float32Array.from({ length: n * 3 }, (_, i) => (i % 97) - 48);
    const r = createCloudRenderer({ width: 0, height: 0, getContext: () => fakeGl(new GlRecord()) }, cloud, positions);
    const { ms } = leastGithubMs(() => { r.setAlpha(view.alpha.dots, view.alpha.edges); }, undefined, undefined, PASSES);
    expect(ms, `restyle ${ms.toFixed(1)} ms`).toBeLessThanOrEqual(RESTYLE_MS);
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
    const { ms } = leastGithubMs(() => { hit = pickAt(positions, sizes, alpha, cam, W, H, x, y); }, undefined, undefined, PASSES);
    expect(hit, 'a dot under the pointer was found').toBeGreaterThanOrEqual(0);
    expect(hit, 'the same dot as pickDot over projectDots').toBe(pickDot(aim, alpha, x, y));
    expect(ms, `pick ${ms.toFixed(1)} ms`).toBeLessThanOrEqual(PICK_MS);
  });
});

/**
 * bundle-443 (B-F1, B-F10, B-F11): what the kinds, the line pick, and the directed walk add must stay inside the budgets of the
 * tab at 100k records, on a cloud with the kinds mix (about 6 % facts, 3 % chrono, 2 % files, each with links: 112,324 records, 178,885 lines).
 * Each pass is timed as above and each case asserts a floor, so a pass made cheap by doing less cannot pass:
 * - the miss path of a click, the worst case of the pointer: a cold projection into the kept buffer, the dot pick over it (`pickDot`) and the line
 *   pick over it, together within the pick's own 20 ms (design B-F1: one projection per camera and size, read by both picks, never a second one);
 * - a depth-3 walk *out* from the record with the most lines starting at it, within the walk's 50 ms, over a directed fan-out cloud where it
 *   reaches most of the cloud (the y-flows tiles point mostly at a few hubs: out from their busiest source the walk reaches 74 of 112,324 records,
 *   so it carries its own, small floor).
 * The Labels toggle's budget sits with the labels (pages/graph/graph-labels.spec.ts), which this folder imports nothing of.
 */
describe('budgets of the kinds, the line pick and the directed walk at 100k (bundle-443)', () => {
  const kinds = syntheticCloud100k({ kinds: true });
  const total = kinds.ids.length;
  const rand = (seed: number): (() => number) => {
    let s = seed;
    return (): number => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648 - 0.5; };
  };
  /** A deterministic scatter of every record, sized as drawn, the camera fitted to all of it. */
  function scatter(c: GraphCloud): { positions: Float32Array; sizes: Float32Array; cam: ReturnType<typeof fitCamera> } {
    const next = rand(7);
    const positions = Float32Array.from({ length: c.ids.length * 3 }, () => next() * 4000);
    return { positions, sizes: Float32Array.from(c.degree, (d) => dotSize(d)), cam: fitCamera(DEFAULT_CAMERA, positions, null, W, H) };
  }
  /** The distance from the point `x`, `y` to the segment `a` to `b`. */
  function toSegment(x: number, y: number, ax: number, ay: number, bx: number, by: number): number {
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2));
    return Math.hypot(x - (ax + t * dx), y - (ay + t * dy));
  }

  it('the kinds cloud is the 100k the budgets name, with its links as lines', () => {
    expect(total).toBeGreaterThanOrEqual(100_000);
    expect(kinds.edgeKind, 'a kind per line').toBeInstanceOf(Uint8Array);
    expect(kinds.edgeKind.some((k) => k === 1), 'links are among the lines').toBe(true);
    expect(kinds.kind.some((k) => k === 3), 'and files among the records').toBe(true);
  });

  it('the miss path of a click, a cold projection then the dot pick then the line pick, stays within 20 ms', () => {
    const { positions, sizes, cam } = scatter(kinds);
    const m = kinds.src.length;
    const alpha = new Float32Array(total).fill(1);
    const edgeAlpha = new Float32Array(m).fill(baseEdgeAlpha(m));
    // the pointer where a line is drawn: the middle of the first line that has both ends on screen
    const first = projectDots(positions, sizes, cam, W, H);
    let line = -1;
    for (let e = 0; e < m && line < 0; e++) {
      const a = kinds.src[e] * PROJECTED, b = kinds.dst[e] * PROJECTED;
      if (Number.isFinite(first[a]) && Number.isFinite(first[b]) && Math.abs(first[a] - first[b]) > 20) line = e;
    }
    expect(line, 'a line to put the pointer on').toBeGreaterThanOrEqual(0);
    const sa = kinds.src[line] * PROJECTED, sb = kinds.dst[line] * PROJECTED;
    // a dense cloud's base haze is no click target (pick.ts LINE_PICK_ALPHA_MIN); the line under the pointer is lit, as a pick lights
    // its neighbourhood, and the pick still scans every line's alpha
    edgeAlpha[line] = LIT_EDGE_ALPHA;
    const x = (first[sa] + first[sb]) / 2, y = (first[sa + 1] + first[sb + 1]) / 2;
    let hitLine = -1, hitDot = -1;
    const { ms } = leastGithubMs((kept: Float32Array) => {
      // one projection into the kept buffer, read by both picks (design B-F1; the renderer's `pick` and the tab's line test do the same)
      const projected = projectDots(positions, sizes, cam, W, H, kept);
      hitDot = pickDot(projected, alpha, x, y);
      hitLine = pickLine(projected, kinds.src, kinds.dst, edgeAlpha, x, y);
    }, undefined, () => new Float32Array(total * PROJECTED), PASSES);
    // the floor: the line pick answered the line nearest the pointer (the one it was put on, or one as near), within its reach
    expect(hitLine, 'the line pick found a line at the pointer').toBeGreaterThanOrEqual(0);
    let nearest = Infinity;
    for (let e = 0; e < m; e++) {
      const a = kinds.src[e] * PROJECTED, b = kinds.dst[e] * PROJECTED;
      if (!Number.isFinite(first[a]) || !Number.isFinite(first[b])) continue;
      nearest = Math.min(nearest, toSegment(x, y, first[a], first[a + 1], first[b], first[b + 1]));
    }
    const ha = kinds.src[hitLine] * PROJECTED, hb = kinds.dst[hitLine] * PROJECTED;
    expect(toSegment(x, y, first[ha], first[ha + 1], first[hb], first[hb + 1]), 'the line it answered is the nearest').toBeLessThanOrEqual(nearest + 1e-3);
    expect(nearest).toBeLessThanOrEqual(LINE_HIT_PX);
    expect(hitDot, 'the dot pick answered a record or none, from the same view').toBeGreaterThanOrEqual(-1);
    expect(ms, `miss path ${ms.toFixed(1)} ms`).toBeLessThanOrEqual(PICK_MS);
  });

  /** The records within three hops *out* from `root`, counted the plain way: a list of the records each record points at. */
  function outReach(c: GraphCloud, root: number): number {
    const out: number[][] = Array.from({ length: c.ids.length }, () => []);
    for (let e = 0; e < c.src.length; e++) out[c.src[e]].push(c.dst[e]);
    const seen = new Uint8Array(c.ids.length);
    seen[root] = 1;
    let frontier = [root], count = 1;
    for (let d = 0; d < DEPTH; d++) {
      const next: number[] = [];
      for (const u of frontier) for (const v of out[u]) if (!seen[v]) { seen[v] = 1; next.push(v); count++; }
      frontier = next;
    }
    return count;
  }
  /** The record with the most lines starting at it, the first of them. */
  function mostOutgoing(c: GraphCloud): number {
    const out = new Int32Array(c.ids.length);
    for (let e = 0; e < c.src.length; e++) out[c.src[e]]++;
    return out.reduce((best, d, i, all) => (d > all[best] ? i : best), 0);
  }

  it('a directed depth-3 walk out from the record with the most outgoing lines, over a fan-out cloud, stays within 50 ms', () => {
    const FAN = 40, FAN_RECORDS = 100_000, FAN_FLOOR = 0.5;
    const fan = parseGraphCloud(directedFanAnswer(FAN_RECORDS, FAN));
    const root = mostOutgoing(fan);
    const edge = cloudVisibility(fan, NONE).edge;
    const expected = outReach(fan, root);
    expect(expected, 'the fan-out reaches most of the cloud, so the walk has work to do').toBeGreaterThan(FAN_RECORDS * FAN_FLOOR);
    let reached = 0;
    const { ms } = leastGithubMs(() => { reached = neighbourhood(fan, root, DEPTH, edge, 'out').members.length; }, undefined, undefined, PASSES);
    expect(reached, 'the records the plain out-walk reaches, no more').toBe(expected);
    expect(ms, `directed depth-3 walk ${ms.toFixed(1)} ms`).toBeLessThanOrEqual(WALK_MS);
  });

  it('a directed depth-3 walk out over the kinds cloud from its most outgoing record stays within 50 ms and reaches what a plain out-walk reaches', () => {
    // its own floor: out of the y-flows tiles' busiest source the walk reaches 74 records (0.07 %): more than the record's own 55 lines, so it did cross them
    const KINDS_OUT_FLOOR = 50;
    const root = mostOutgoing(kinds);
    const edge = cloudVisibility(kinds, NONE).edge;
    const expected = outReach(kinds, root);
    expect(expected).toBeGreaterThan(KINDS_OUT_FLOOR);
    let reached = 0;
    // the walk reaches 74 records and costs well under a millisecond: 20 passes still read 0, so a reading times 500 (each tick then counts 0.02 ms)
    const { ms } = leastGithubMs(() => { reached = neighbourhood(kinds, root, DEPTH, edge, 'out').members.length; }, undefined, undefined, CHEAP_PASSES);
    expect(reached).toBe(expected);
    expect(ms, `directed depth-3 walk over the kinds cloud ${ms.toFixed(1)} ms`).toBeLessThanOrEqual(WALK_MS);
  });

  /**
   * The same miss path at the maxima of Load all (`all=1`: GRAPH_CLOUD_ALL_MAX_RECORDS records, GRAPH_CLOUD_ALL_MAX_EDGES lines), within a bound
   * stated for that forced load: ten times the cloud, so not the 20 ms of a cloud at 100k, but a click that answers within a few frames. A
   * screen-grid index for the lines is built only if this fails (contract, budgets). Lines join records drawn at random, the worst case for an
   * x-range reject; the floor is the line pick's answer being the nearest line within reach.
   */
  it('the miss path at the all=1 maxima, 1M records and 2M lines, stays within 150 ms', () => {
    const ALL_RECORDS = 1_000_000, ALL_LINES = 2_000_000, ALL_MISS_MS = 150, ALL_RUNS = 3;
    // a pass here is over 100 ms, so its tick error (10 ms) is small against the bound; four passes a reading keep the case inside the test timeout
    const ALL_PASSES = 4;
    const next = rand(23);
    const positions = Float32Array.from({ length: ALL_RECORDS * 3 }, () => next() * 40_000);
    const sizes = new Float32Array(ALL_RECORDS).fill(dotSize(1));
    const cam = fitCamera(DEFAULT_CAMERA, positions, null, W, H);
    const src = new Int32Array(ALL_LINES), dst = new Int32Array(ALL_LINES);
    for (let e = 0; e < ALL_LINES; e++) {
      src[e] = Math.floor((next() + 0.5) * ALL_RECORDS) % ALL_RECORDS;
      dst[e] = (src[e] + 1 + Math.floor((next() + 0.5) * (ALL_RECORDS - 1))) % ALL_RECORDS;
    }
    const alpha = new Float32Array(ALL_RECORDS).fill(1);
    const edgeAlpha = new Float32Array(ALL_LINES).fill(baseEdgeAlpha(ALL_LINES));
    const kept = new Float32Array(ALL_RECORDS * PROJECTED);
    const first = projectDots(positions, sizes, cam, W, H);
    // the pointer on the middle of a short line with both ends on screen, where few other lines pass
    let line = -1;
    for (let e = 0; e < ALL_LINES && line < 0; e++) {
      const a = src[e] * PROJECTED, b = dst[e] * PROJECTED;
      if (Number.isFinite(first[a]) && Number.isFinite(first[b]) && Math.hypot(first[a] - first[b], first[a + 1] - first[b + 1]) > 20) line = e;
    }
    expect(line, 'a line to put the pointer on').toBeGreaterThanOrEqual(0);
    const sa = src[line] * PROJECTED, sb = dst[line] * PROJECTED;
    // a dense cloud's base haze is no click target (pick.ts LINE_PICK_ALPHA_MIN); the line under the pointer is lit, as a pick lights
    // its neighbourhood, and the pick still scans every line's alpha
    edgeAlpha[line] = LIT_EDGE_ALPHA;
    const x = (first[sa] + first[sb]) / 2, y = (first[sa + 1] + first[sb + 1]) / 2;
    let hitLine = -1, hitDot = -2;
    const { ms } = leastGithubMs(() => {
      const projected = projectDots(positions, sizes, cam, W, H, kept);
      hitDot = pickDot(projected, alpha, x, y);
      hitLine = pickLine(projected, src, dst, edgeAlpha, x, y);
    }, ALL_RUNS, undefined, ALL_PASSES);
    expect(hitLine, 'the line pick found a line at the pointer').toBeGreaterThanOrEqual(0);
    let nearest = Infinity;
    for (let e = 0; e < ALL_LINES; e++) {
      const a = src[e] * PROJECTED, b = dst[e] * PROJECTED;
      if (!Number.isFinite(first[a]) || !Number.isFinite(first[b])) continue;
      const d = toSegment(x, y, first[a], first[a + 1], first[b], first[b + 1]);
      if (d < nearest) nearest = d;
    }
    const ha = src[hitLine] * PROJECTED, hb = dst[hitLine] * PROJECTED;
    expect(toSegment(x, y, first[ha], first[ha + 1], first[hb], first[hb + 1]), 'the line it answered is the nearest').toBeLessThanOrEqual(nearest + 1e-3);
    expect(hitDot, 'the dot pick answered a record or none').toBeGreaterThanOrEqual(-1);
    expect(ms, `miss path at the all=1 maxima ${ms.toFixed(1)} ms`).toBeLessThanOrEqual(ALL_MISS_MS);
  });
});
