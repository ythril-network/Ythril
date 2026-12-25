/**
 * What a piece of work costs on GitHub's machines, whichever machine runs the spec (Q-1185): the thread's CPU time, scaled by a fixed piece of work.
 *
 * ## What it prevents
 *
 * A speed limit that judges the machine. The thread's own CPU time (`thread-cpu-time.ts`) leaves out the waiting of a loaded host, but a slower processor
 * still takes longer, and so does one whose cores and caches are shared: the placement of 300 types cost 410 to 660 ms on GitHub's own machines and
 * 930 ms on another, against one limit of 1000, so the same code was green or red by where it ran. Raising the limit would let slow code pass on the fast
 * machine. A fixed piece of work beside the passes gets dearer by about the same factor as they do, so their quotient belongs to the code: over a run
 * alone and four at once, eight works moved by up to 1.7 times in raw time, and by about a quarter when divided by the work below.
 *
 * ## How a limit is written
 *
 * As the milliseconds it means on GitHub's machines, and compared with `ms` as it is. A limit is never raised for a slow machine.
 * It holds the work's own cost, the least of the readings: what only the first pass costs (compiling, a table built once) is then in no limit. Work that a
 * page does once takes one reading (`runs` 1), which holds the first pass when nothing in the spec file has run that work before.
 *
 * Each call prints one line with the raw times and the answer, so any run shows what the fixed work costs where it ran. When Node or GitHub's machines
 * change, `machine-speed.spec.ts` goes red for all its works the same way, and {@link FIXED_WORK_GITHUB_MS} is read again from those lines.
 */
import { expect } from 'vitest';
import { leastThreadCpuMs, threadCpuMs } from './thread-cpu-time';

/** What {@link fixedWork} costs on GitHub's machines, in milliseconds of the thread's CPU time. */
export const FIXED_WORK_GITHUB_MS = 150;

/** The fixed work is timed at least this often, however few readings the passes take: the least of one or two is a guess on a loaded host. */
const LEAST_READINGS = 3;
/** Below this many ms a step of the clock (10 ms) is more than an eighth of the fixed work, and the scale read from it is a guess: more work is then needed here. */
const SHORTEST_FIXED_MS = 80;

/** The sizes of the three pieces, about equal shares of the whole: distances between points, reads over 8 MB, small objects in a map. */
const POINTS = 300, ROUNDS = 140, CELLS = 1 << 21, STRIDE = 1_140_671, READS = 7_000_000, OBJECTS = 90_000, LOOKUP_STEP = 3, CELL_MASK = 1023;
const points = Float64Array.from({ length: POINTS }, (_, i) => Math.sin(i + 1) * 500);
let cells: Int32Array | undefined;
/** Holds every piece's result, so none of the work can be dropped as unused. */
let kept = 0;

/**
 * The fixed piece of work: always the same, in the three kinds of work the timed code does. Arithmetic over numbers that stay in the core's own cache (a
 * placement, a force layout), reads all over an array larger than that cache (a walk over a cloud of 100k records), and small objects, texts and a map
 * (a parse, a router). One kind alone follows the timed work less well: each reacts to a loaded host in its own way.
 */
export function fixedWork(): void {
  let sum = 0;
  for (let r = 0; r < ROUNDS; r++) for (let i = 0; i < POINTS; i++) for (let j = 0; j < POINTS; j++) {
    const d = points[i]! - points[j]!;
    sum += 1 / (Math.sqrt(d * d + r) + 1);
  }
  cells ??= Int32Array.from({ length: CELLS }, (_, i) => i & CELL_MASK);
  for (let k = 0, at = 0; k < READS; k++) { at = (at + STRIDE) & (CELLS - 1); sum += cells[at]!; }
  const made = new Map<string, { at: number; next: number[] }>();
  for (let i = 0; i < OBJECTS; i++) made.set(`k-${i}`, { at: i, next: [i, i + 1] });
  for (let i = 0; i < OBJECTS; i += LOOKUP_STEP) sum += made.get(`k-${i}`)!.next[1]!;
  kept = sum;
}

/** Times `fixed` once at each `read`; `least` is the least of the readings, at least {@link LEAST_READINGS} of them, and throws when it is too short to scale by. */
function fixedWorkTimes(fixed: () => void): { read: () => void; least: () => number } {
  let ms = Infinity, readings = 0;
  const read = (): void => {
    const t0 = threadCpuMs();
    fixed();
    ms = Math.min(ms, threadCpuMs() - t0);
    readings++;
  };
  const least = (): number => {
    while (readings < LEAST_READINGS) read();
    if (!Number.isFinite(kept) || !(ms >= SHORTEST_FIXED_MS)) throw new Error(`machine-speed: the fixed work took ${ms} ms, too short to scale by (at least ${SHORTEST_FIXED_MS})`);
    return ms;
  };
  return { read, least };
}

/**
 * How many times longer work takes here, at this moment, than on GitHub's machines. For a spec whose code reads a clock itself, which {@link leastGithubMs}
 * cannot time: such a spec divides its clock by this. A pass that can be timed is timed with {@link leastGithubMs}.
 *
 * @param fixed the fixed work; a spec gives its own only to stand for another machine.
 */
export function timesSlowerThanGithub(fixed: () => void = fixedWork): number {
  return fixedWorkTimes(fixed).least() / FIXED_WORK_GITHUB_MS;
}

/**
 * The least time of `runs` readings of `pass`, in GitHub's milliseconds, with the result of the last pass. The arguments are {@link leastThreadCpuMs}'s,
 * and so is the loop. The fixed work is timed before each reading, so a busy moment of the host reaches both, and the least of each counts.
 *
 * @param fixed the fixed work; a spec gives its own only to stand for another machine.
 */
export function leastGithubMs<T, I = undefined>(
  pass: (input: I) => T,
  runs?: number,
  prepare?: () => I,
  passesPerReading?: number,
  fixed: () => void = fixedWork,
): { result: T; ms: number } {
  const times = fixedWorkTimes(fixed);
  const { result, ms: threadMs } = leastThreadCpuMs(pass, runs, prepare, passesPerReading, times.read);
  const fixedMs = times.least();
  const ms = (threadMs * FIXED_WORK_GITHUB_MS) / fixedMs;
  console.log(`machine speed: ${ms.toFixed(2)} ms on GitHub, ${threadMs.toFixed(2)} ms here, the fixed work ${fixedMs.toFixed(0)} ms here (${expect.getState().currentTestName ?? 'before the first case'})`);
  return { result, ms };
}
