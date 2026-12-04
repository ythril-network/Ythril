/**
 * Where a few new records start (Q-1072, D-97 review): each beside the placed records among its neighbours, in a walk out from the placed records
 * that reads each record and each neighbour entry a bounded number of times, whatever the order of the records' indexes.
 *
 * A chain of new records whose indexes fall along the chain (the record next to a known one has the highest index) was the worst case of a walk that
 * placed one link per pass and scanned every record each pass: about the chain's length times the cloud's size in steps, on the main thread, after
 * every write that adds such a chain. The bound here is a count of steps, never a time, so it holds on a loaded machine.
 */
import { describe, expect, it } from 'vitest';
import { FORCE_LAYOUT_DEFAULTS } from '../diagram-layout/force-layout-3d';
import { placeNew } from './layout-cache';
import { cloudOf, type Graph } from './synthetic-cloud.fixture';

const DIM = 3;
/** A chain this long, and the known records it hangs from. */
const CHAIN = 1500;
const KNOWN = 100;
/** The steps a placement may take per record and neighbour entry of the cloud: a walk out reads each of them a few times. */
const STEPS_PER_ENTRY = 4;
const SPACING = 10;
const GOLDEN_DIGITS = 3;

/** `chain` new records `c-0 .. c-(chain-1)` then `known` placed ones; `falling` joins the chain to the known ones at its highest index, else at its lowest. */
function chainOf(chain: number, known: number, falling: boolean): Graph {
  const ids = [...Array.from({ length: chain }, (_, i) => `c-${i}`), ...Array.from({ length: known }, (_, i) => `k-${i}`)];
  const edges: Array<[string, string]> = [];
  for (let i = 0; i + 1 < chain; i++) edges.push([`c-${i}`, `c-${i + 1}`]);
  edges.push([falling ? `c-${chain - 1}` : 'c-0', 'k-0']);
  for (let i = 0; i + 1 < known; i++) edges.push([`k-${i}`, `k-${i + 1}`]);
  return { ids, edges };
}

/** The start positions with the known records on a line, and which records are known. */
function started(g: Graph, chain: number): { init: Float32Array; known: Uint8Array } {
  const n = g.ids.length, init = new Float32Array(n * DIM), known = new Uint8Array(n);
  for (let i = chain; i < n; i++) { init[i * DIM] = (i - chain) * SPACING; known[i] = 1; }
  return { init, known };
}

function gap(init: Float32Array, a: number, b: number): number {
  return Math.hypot(init[a * DIM] - init[b * DIM], init[a * DIM + 1] - init[b * DIM + 1], init[a * DIM + 2] - init[b * DIM + 2]);
}

describe('where the new records start', () => {
  it.each([['falling', true], ['rising', false]])('places a long chain with %s indexes in steps bounded by the cloud, one link a link length from the last', (_name, falling) => {
    const g = chainOf(CHAIN, KNOWN, falling), cloud = cloudOf(g, 'rev-1'), { init, known } = started(g, CHAIN);
    const { steps } = placeNew(cloud, init, known, CHAIN);
    expect(steps).toBeLessThanOrEqual(STEPS_PER_ENTRY * (cloud.ids.length + cloud.neighbours.length));
    expect(init.every(Number.isFinite)).toBe(true);
    for (let i = 0; i + 1 < CHAIN; i++) expect(gap(init, i, i + 1)).toBeCloseTo(FORCE_LAYOUT_DEFAULTS.linkDistance, GOLDEN_DIGITS);
  });

  it('starts a short chain, a record joined to two placed ones and a record joined to none where it always did', () => {
    const g: Graph = {
      ids: ['c-0', 'c-1', 'c-2', 'iso', 'k-0', 'k-1'],
      edges: [['c-0', 'c-1'], ['c-1', 'c-2'], ['c-2', 'k-0'], ['c-2', 'k-1'], ['k-0', 'k-1']],
    };
    const cloud = cloudOf(g, 'rev-1'), n = g.ids.length, init = new Float32Array(n * DIM), known = new Uint8Array(n);
    const KNOWN_FROM = 4;
    for (let i = KNOWN_FROM; i < n; i++) { init[i * DIM] = (i - KNOWN_FROM) * SPACING; known[i] = 1; }
    placeNew(cloud, init, known, KNOWN_FROM);
    // the positions the walk gave before it was a walk out from the placed records: c-2 beside the mean of k-0 and k-1, c-1 beside c-2, c-0 beside c-1,
    // `iso` on the sphere around the known records' centre
    expect(Array.from(init, (x) => Number(x.toFixed(GOLDEN_DIGITS)))).toEqual([
      5.964, 22.5, -9.315, 3.425, 30, 19.621, 24.843, 22.5, 0, 7.012, -3.75, 2.625, 0, 0, 0, 10, 0, 0,
    ]);
  });
});
