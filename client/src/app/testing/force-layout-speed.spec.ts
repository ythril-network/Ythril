/**
 * The 3D force layout costs the thread little CPU time on the y-flows export (Q-1072).
 *
 * DEC-F48-2 sets the owner's budget: a 2k layout within 5 s in the client unit tests. The layout once measured 4.2 to 5.4 s of thread CPU time on
 * the export (1946 records, 3117 edges, 300 ticks), so a local preflight that ran the client suite failed `layout.worker.spec.ts` on one run in
 * two. This case holds the engine itself to half that budget, in the thread's own CPU time on GitHub's machines (`leastGithubMs`: neither a loaded
 * host's waiting nor a slower processor is the layout's cost), so the suite's load never decides the budget. It lives here, not in the engine's folder, because it reads the cloud's fixture and
 * the CPU-time reader, which the engine's folder may not import. Its quality clauses (joined records nearer than unjoined, no NaN, the same seed
 * the same positions) are asserted on the same export by `core/graph-cloud/layout.worker.spec.ts`.
 *
 * The cause was the runner, not the algorithm: vite-node turned each use of the layout's imported axis constants into a property read on the
 * imported module's object inside the octree traversal's innermost loop. Binding them once to module constants in `force-layout-3d.ts` took the
 * run from 3.6 to 4.5 s to 1.9 to 2.4 s, interleaved on one host, with the positions unchanged bit for bit. Inside the full client suite's load
 * that still read 2520 ms once, so the many-body pass also judges the octree's cells once per group of nearby records (the same positions).
 *
 * Thread CPU time is not free of the host's load either: on a host with every CPU booked, a thread shares its core's caches and its
 * hyper-thread sibling, so the same work costs more CPU time. A bundle-445 preflight with 18 of 20 CPUs booked read exactly 2500 ms. The
 * ceiling is therefore 70 % of DEC-F48-2's 5 s, not half: it still fails the 3.6 to 4.5 s the unbound constants cost, and a busy host
 * does not decide it.
 */
import { describe, expect, it } from 'vitest';
import { createForceLayout3d } from '../core/diagram-layout/force-layout-3d';
import { parseGraphCloud } from '../core/graph-cloud/cloud';
import yflows from '../core/graph-cloud/yflows-cloud.fixture.json';
import { leastGithubMs } from './machine-speed';

const SEED = 7;
/** A full run's ticks, as the cache asks for them. */
const TICKS = 300;
/** 70 % of DEC-F48-2's 5 s: the engine's own thread CPU time on the export, in milliseconds (the docblock says why not half). */
const CPU_CEILING_MS = 3500;

describe('the force layout on the y-flows export', () => {
  const cloud = parseGraphCloud(yflows);

  it(`runs ${TICKS} ticks in under ${CPU_CEILING_MS} ms of thread CPU time, every position finite`, () => {
    const { result: { layout, positions }, ms: took } = leastGithubMs(() => {
      const made = createForceLayout3d(cloud.ids.length, cloud.src, cloud.dst, { seed: SEED, ticks: TICKS });
      return { layout: made, positions: made.run() };
    }, 2);
    console.log(`force layout: ${cloud.ids.length} records, ${cloud.src.length} edges, ${TICKS} ticks in ${took.toFixed(0)} ms of thread CPU time`);
    expect(layout.ticks).toBe(TICKS);
    expect(positions.every(Number.isFinite)).toBe(true);
    expect(took).toBeLessThan(CPU_CEILING_MS);
  });
});
