/**
 * The cloud's layout worker (Q-1072): its message handler, called directly, lays out the y-flows export with the 3D force layout and streams.
 *
 * Each case is a clause of A3's doneWhen on the y-flows export (1946 records, 3117 edges between two different records): joined records end nearer
 * than unjoined ones on average, no position is NaN, two runs with the same seed are identical, and the layout finishes within the budget the
 * owner set for the client unit tests (DEC-F48-2: 5 s at 2k). The handler posts positions every few ticks, each in a buffer it hands over
 * (transferable), and ends with one final message; a request of the wrong shape answers a failure naming it, never positions.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { parseGraphCloud, type GraphCloud } from './cloud';
import { runLayoutRequest, startLayoutRequest, type LayoutMessage, type LayoutRequest } from './layout.worker';
import yflows from './yflows-cloud.fixture.json';
import { leastGithubMs } from '../../testing/machine-speed';

/** Coordinates per record. */
const DIM = 3;
/** DEC-F48-2: a 2k layout finishes within this many milliseconds in the client unit tests. */
const LAYOUT_BUDGET_MS = 5000;
const SEED = 7;
/** A full run's ticks and the stream's period, as the cache asks for them. */
const TICKS = 300;
const EVERY = 10;
/** The unjoined pairs sampled: record i with record i + this stride (mod n), skipping joined pairs. */
const PAIR_STRIDES = [101, 499, 977];

interface Posted { message: LayoutMessage; transfer: Transferable[] }

function request(cloud: GraphCloud, over: Partial<LayoutRequest> = {}): LayoutRequest {
  return { count: cloud.ids.length, src: cloud.src, dst: cloud.dst, seed: SEED, ticks: TICKS, every: EVERY, ...over };
}

function run(req: LayoutRequest): Posted[] {
  const posted: Posted[] = [];
  runLayoutRequest(req, (message, transfer) => posted.push({ message, transfer }));
  return posted;
}

function finalPositions(posted: Posted[]): Float32Array {
  const last = posted[posted.length - 1]?.message;
  if (last?.kind !== 'done') throw new Error(`the last message is ${last?.kind ?? 'missing'}, not done`);
  return last.positions;
}

function distance(p: Float32Array, a: number, b: number): number {
  return Math.hypot(p[a * DIM] - p[b * DIM], p[a * DIM + 1] - p[b * DIM + 1], p[a * DIM + 2] - p[b * DIM + 2]);
}

describe('the layout worker on the y-flows export', () => {
  const cloud = parseGraphCloud(yflows);
  let first: Posted[] = [];
  let ms = 0;

  // The thread's own CPU time, not the wall clock: the suite runs its files on parallel worker threads, and on a host whose CPUs are
  // all booked the wall clock counted the wait for a CPU as layout time (6069 ms in a full preflight, 2026-12-04). In GitHub's milliseconds,
  // of one run: a page lays its cloud out once.
  beforeAll(() => {
    ({ result: first, ms } = leastGithubMs(() => run(request(cloud)), 1));
  }, 60_000);

  it(`lays out the ${cloud.ids.length} records within the budget`, () => {
    console.log(`y-flows layout: ${cloud.ids.length} records, ${cloud.src.length} edges, ${TICKS} ticks in ${ms.toFixed(0)} ms`);
    expect(finalPositions(first).length).toBe(cloud.ids.length * DIM);
    expect(ms).toBeLessThan(LAYOUT_BUDGET_MS);
  });

  // the stream opens with the starting positions, before the first tick: at 20k records ten ticks took 1.6 s, and the first open showed
  // nothing until them (bundle-442 bench, 3.4 s to the first picture against the 1 s budget)
  it('streams the starting positions first, then positions every few ticks, each in a buffer it hands over, and ends with one final message', () => {
    const kinds = first.map((p) => p.message.kind);
    expect(kinds.filter((k) => k === 'done')).toEqual(['done']);
    expect(kinds[kinds.length - 1]).toBe('done');
    const stream = first.filter((p) => p.message.kind === 'positions');
    expect(stream.length).toBe(TICKS / EVERY);
    stream.forEach((p, k) => {
      if (p.message.kind !== 'positions') return;
      expect(p.message.tick).toBe(k * EVERY);
      expect(p.message.positions.length).toBe(cloud.ids.length * DIM);
      expect(p.transfer).toEqual([p.message.positions.buffer]);
    });
    const done = first[first.length - 1];
    expect(done.transfer).toEqual([finalPositions(first).buffer]);
  });

  it('leaves no position NaN or infinite', () => {
    const p = finalPositions(first);
    const bad = Array.from(p).findIndex((v) => !Number.isFinite(v));
    expect(bad).toBe(-1);
  });

  it('ends joined records nearer than unjoined ones on average', () => {
    const p = finalPositions(first), n = cloud.ids.length;
    const joinedPairs = new Set<number>();
    let joined = 0;
    for (let e = 0; e < cloud.src.length; e++) {
      joined += distance(p, cloud.src[e], cloud.dst[e]);
      joinedPairs.add(Math.min(cloud.src[e], cloud.dst[e]) * n + Math.max(cloud.src[e], cloud.dst[e]));
    }
    let unjoined = 0, pairs = 0;
    for (const stride of PAIR_STRIDES) {
      for (let i = 0; i < n; i++) {
        const j = (i + stride) % n;
        if (joinedPairs.has(Math.min(i, j) * n + Math.max(i, j))) continue;
        unjoined += distance(p, i, j); pairs++;
      }
    }
    const meanJoined = joined / cloud.src.length, meanUnjoined = unjoined / pairs;
    console.log(`y-flows: mean joined distance ${meanJoined.toFixed(1)}, mean unjoined ${meanUnjoined.toFixed(1)}`);
    expect(meanJoined).toBeLessThan(meanUnjoined);
  });

  it('gives identical positions on a second run with the same seed', () => {
    const second = finalPositions(run(request(cloud)));
    expect(Array.from(second)).toEqual(Array.from(finalPositions(first)));
  });
});

describe('the layout worker run a few ticks at a time', () => {
  const COUNT = 50;
  const CHUNK = 7;
  const ring: LayoutRequest = {
    count: COUNT, src: Int32Array.from({ length: COUNT }, (_, i) => i), dst: Int32Array.from({ length: COUNT }, (_, i) => (i + 1) % COUNT), seed: SEED, ticks: TICKS, every: EVERY,
  };

  it('posts nothing past the ticks it was given per call, and ends on the positions of one run at once', () => {
    const whole = finalPositions(run(ring));
    const posted: Posted[] = [];
    const started = startLayoutRequest(ring, (message, transfer) => posted.push({ message, transfer }));
    expect(posted.length).toBe(0);
    // the first call, before any tick runs, already hands over the starting positions
    started.advance(0);
    expect(posted.map((p) => (p.message.kind === 'positions' ? p.message.tick : p.message.kind))).toEqual([0]);
    let ticksAllowed = 0;
    while (!started.advance(CHUNK)) {
      ticksAllowed += CHUNK;
      const streamed = posted.filter((p) => p.message.kind === 'positions').map((p) => (p.message.kind === 'positions' ? p.message.tick : 0));
      expect(Math.max(0, ...streamed)).toBeLessThanOrEqual(ticksAllowed);
    }
    expect(Array.from(finalPositions(posted))).toEqual(Array.from(whole));
    expect(started.advance(CHUNK)).toBe(true);
    expect(posted.filter((p) => p.message.kind === 'done').length).toBe(1);
  });

  it('answers a refused request at once, and has nothing left to run', () => {
    const posted: Posted[] = [];
    const started = startLayoutRequest({ ...ring, every: 0 }, (message, transfer) => posted.push({ message, transfer }));
    expect(posted.map((p) => p.message.kind)).toEqual(['failed']);
    expect(started.advance(CHUNK)).toBe(true);
    expect(posted.length).toBe(1);
  });
});

describe('the layout worker on a request of the wrong shape', () => {
  it('answers one failure naming the bad edge end, and no positions', () => {
    const posted = run({ count: 2, src: Int32Array.of(0), dst: Int32Array.of(2), seed: SEED, ticks: TICKS, every: EVERY });
    expect(posted.map((p) => p.message.kind)).toEqual(['failed']);
    const only = posted[0].message;
    expect(only.kind === 'failed' ? only.message : '').toMatch(/edge 0.*end/);
  });

  it('refuses a stream period that is not a whole number of ticks above zero', () => {
    const posted = run({ count: 1, src: new Int32Array(0), dst: new Int32Array(0), seed: SEED, ticks: TICKS, every: 0 });
    expect(posted.map((p) => p.message.kind)).toEqual(['failed']);
    const only = posted[0].message;
    expect(only.kind === 'failed' ? only.message : '').toMatch(/every/);
  });
});
