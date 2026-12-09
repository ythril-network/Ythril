/**
 * The thread-CPU cost of one pass of work, for the specs that hold a pass to a millisecond budget (the Graph tab's budgets at 100k records).
 *
 * ## What it prevents
 *
 * A budget case that times one run on the wall clock, or reads a single run's CPU time: a loaded runner's wait is counted as the work's cost
 * (thread-cpu-time.ts), and one 10 ms tick is the whole measurement of a fast pass. The pass is run `RUNS` times with the total divided, in the
 * thread's own CPU time, and measured once more when the first measure is over its bound, so a bound missed twice is the finding
 * (pitfall-slow-load-reported-as-failure). The retry is always printed, so a case that keeps needing one is seen.
 */
import { threadCpuMs } from './thread-cpu-time';

/** Runs per measured pass (vet g2 T1: 20 or more, the total divided). */
export const RUNS = 20;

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
 * other runs shared the host.
 */
export function cpuPerRun<T>(budget: number, label: string, prepare: () => T, pass: (input: T) => void, runs = RUNS): number {
  const first = meanCpu(prepare, pass, runs);
  if (first <= budget) return first;
  const second = meanCpu(prepare, pass, runs);
  console.warn(`budgets: ${label} took ${first.toFixed(1)} ms against ${budget} ms; measured again: ${second.toFixed(1)} ms`);
  return second;
}
