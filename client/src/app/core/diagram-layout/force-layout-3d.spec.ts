/**
 * The 3D force layout (Q-1072): a Barnes-Hut force layout of the whole-space cloud, seeded, so the same graph and seed give the same positions.
 *
 * Each case states one rule of the engine on a synthetic graph built here (clusters of records joined inside, a few joins across): the seed is the
 * only source of randomness, records that start at one place end apart with no NaN (the octree never divides by zero), pinned records do not move
 * (a local placement moves only the new ones), joined records end nearer than unjoined ones, and a request of the wrong shape is refused by name.
 * The same rules on the y-flows export are asserted through the worker (`graph-cloud/layout.worker.spec.ts`): this folder imports nothing outside it.
 */
import { describe, expect, it } from 'vitest';
import { createForceLayout3d } from './force-layout-3d';

/** Coordinates per record. */
const DIM = 3;
/** The synthetic graph: clusters of records, each a ring with chords, and a join from each cluster to the next. */
const CLUSTERS = 12;
const PER_CLUSTER = 25;
const RECORDS = CLUSTERS * PER_CLUSTER;
/** The chord inside a cluster runs this many records ahead on its ring. */
const CHORD = 7;
const SEED = 7;
const OTHER_SEED = 8;
/** Ticks for the cases that only need the layout to have moved. */
const SHORT_RUN = 60;
/** Records pinned in the pin case: every third one. */
const PIN_EVERY = 3;
/** The unjoined pairs sampled: record i with record i + this stride (mod n), skipping joined pairs. */
const PAIR_STRIDES = [37, 101, 149];

function syntheticGraph(): { src: Int32Array; dst: Int32Array } {
  const src: number[] = [], dst: number[] = [];
  for (let c = 0; c < CLUSTERS; c++) {
    const base = c * PER_CLUSTER;
    for (let k = 0; k < PER_CLUSTER; k++) {
      src.push(base + k); dst.push(base + ((k + 1) % PER_CLUSTER));
      src.push(base + k); dst.push(base + ((k + CHORD) % PER_CLUSTER));
    }
    src.push(base); dst.push(((c + 1) % CLUSTERS) * PER_CLUSTER);
  }
  return { src: Int32Array.from(src), dst: Int32Array.from(dst) };
}

function distance(p: Float32Array, a: number, b: number): number {
  const dx = p[a * DIM] - p[b * DIM], dy = p[a * DIM + 1] - p[b * DIM + 1], dz = p[a * DIM + 2] - p[b * DIM + 2];
  return Math.hypot(dx, dy, dz);
}

/** The mean length of the joins and the mean distance of the sampled unjoined pairs. */
function joinedAndUnjoined(p: Float32Array, n: number, src: Int32Array, dst: Int32Array): { joined: number; unjoined: number } {
  const joinedPairs = new Set<string>();
  let joined = 0;
  for (let e = 0; e < src.length; e++) {
    joined += distance(p, src[e], dst[e]);
    joinedPairs.add(`${Math.min(src[e], dst[e])} ${Math.max(src[e], dst[e])}`);
  }
  let unjoined = 0, pairs = 0;
  for (const stride of PAIR_STRIDES) {
    for (let i = 0; i < n; i++) {
      const j = (i + stride) % n;
      if (joinedPairs.has(`${Math.min(i, j)} ${Math.max(i, j)}`)) continue;
      unjoined += distance(p, i, j); pairs++;
    }
  }
  return { joined: joined / src.length, unjoined: unjoined / pairs };
}

describe('the 3D force layout', () => {
  const { src, dst } = syntheticGraph();

  it('gives identical positions for the same graph and seed, and other positions for another seed', () => {
    const a = createForceLayout3d(RECORDS, src, dst, { seed: SEED }).run();
    const b = createForceLayout3d(RECORDS, src, dst, { seed: SEED }).run();
    const c = createForceLayout3d(RECORDS, src, dst, { seed: OTHER_SEED }).run();
    expect(Array.from(b)).toEqual(Array.from(a));
    expect(Array.from(c)).not.toEqual(Array.from(a));
  });

  it('settles: alpha falls below its floor in the ticks asked for, and then the layout reports done', () => {
    const layout = createForceLayout3d(RECORDS, src, dst, { seed: SEED, ticks: SHORT_RUN });
    expect(layout.done()).toBe(false);
    layout.run();
    expect(layout.done()).toBe(true);
    expect(layout.ticks).toBe(SHORT_RUN);
  });

  it('parts records that start at one place, with no position NaN or infinite', () => {
    const init = new Float32Array(RECORDS * DIM);
    const p = createForceLayout3d(RECORDS, src, dst, { seed: SEED, init, ticks: SHORT_RUN }).run();
    expect(p.every(Number.isFinite)).toBe(true);
    let closest = Infinity;
    for (let i = 1; i < RECORDS; i++) closest = Math.min(closest, distance(p, 0, i));
    expect(closest).toBeGreaterThan(0);
  });

  it('keeps every pinned record exactly where it started and moves the others', () => {
    const start = createForceLayout3d(RECORDS, src, dst, { seed: SEED, ticks: SHORT_RUN }).run().slice();
    const pinned = new Uint8Array(RECORDS);
    for (let i = 0; i < RECORDS; i += PIN_EVERY) pinned[i] = 1;
    const p = createForceLayout3d(RECORDS, src, dst, { seed: SEED, init: start.slice(), pinned, ticks: SHORT_RUN }).run();
    let freeMoved = 0;
    for (let i = 0; i < RECORDS; i++) {
      const same = p[i * DIM] === start[i * DIM] && p[i * DIM + 1] === start[i * DIM + 1] && p[i * DIM + 2] === start[i * DIM + 2];
      if (pinned[i]) expect(same, `pinned record ${i}`).toBe(true);
      else if (!same) freeMoved++;
    }
    expect(freeMoved).toBeGreaterThan(0);
  });

  it('ends joined records nearer than unjoined ones on average', () => {
    const p = createForceLayout3d(RECORDS, src, dst, { seed: SEED }).run();
    const { joined, unjoined } = joinedAndUnjoined(p, RECORDS, src, dst);
    console.log(`synthetic ${RECORDS} records: mean joined distance ${joined.toFixed(1)}, mean unjoined ${unjoined.toFixed(1)}`);
    expect(joined).toBeLessThan(unjoined);
  });

  it('refuses an edge end outside the records, ends of unequal count and start positions of the wrong length, by name', () => {
    expect(() => createForceLayout3d(DIM, Int32Array.of(0), Int32Array.of(DIM), {})).toThrow(/edge 0.*end/);
    expect(() => createForceLayout3d(DIM, Int32Array.of(0, 1), Int32Array.of(1), {})).toThrow(/src.*dst/);
    expect(() => createForceLayout3d(DIM, src.subarray(0, 0), dst.subarray(0, 0), { init: new Float32Array(DIM) })).toThrow(/init/);
    expect(() => createForceLayout3d(DIM, src.subarray(0, 0), dst.subarray(0, 0), { pinned: new Uint8Array(1) })).toThrow(/pinned/);
  });
});
