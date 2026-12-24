/**
 * How much CPU time the calling thread has used, in milliseconds, read from Linux's `/proc/thread-self/stat`.
 *
 * ## Why this exists
 *
 * A client spec that holds work to a time budget (the cloud layout's 5 s at 2k, DEC-F48-2) measured it with the wall clock. The
 * client suite runs its files on worker threads in parallel, and on a host whose CPUs are all booked a thread waits for a CPU, so
 * the wall clock counted that wait as the work's own cost: the layout measured 6069 ms in a full preflight on 2026-12-04 and far
 * less alone. The thread's own CPU time is what the work costs, whatever else the host runs. `process.cpuUsage()` cannot answer it
 * here: it is the whole process, every worker thread of the pool together, and Node 22 has no per-thread call.
 *
 * Tests run in the Linux container runner and in CI, both of which have `/proc/thread-self`. Anywhere else this throws rather than
 * answer the wall clock under the same name, so a budget never passes on a measurement it did not ask for.
 */
import { readFileSync } from 'node:fs';

/** utime and stime are fields 14 and 15 of the stat line, counted after the command name in parentheses, which may hold spaces. */
const UTIME_AFTER_COMM = 11;

/** Clock ticks per second for /proc times; 100 on every Linux the runner and CI use (USER_HZ). */
const TICKS_PER_SECOND = 100;

const MS_PER_SECOND = 1000;

export function threadCpuMs(): number {
  let line: string;
  try {
    line = readFileSync('/proc/thread-self/stat', 'utf8');
  } catch (e) {
    throw new Error(`threadCpuMs: /proc/thread-self/stat is not readable here (${(e as Error).message}); run the spec in the container runner`);
  }
  const fields = line.slice(line.lastIndexOf(')') + 2).split(' ');
  const ticks = Number(fields[UTIME_AFTER_COMM]) + Number(fields[UTIME_AFTER_COMM + 1]);
  if (!Number.isFinite(ticks)) throw new Error(`threadCpuMs: no CPU times in /proc/thread-self/stat: ${line.slice(0, 120)}`);
  return (ticks * MS_PER_SECOND) / TICKS_PER_SECOND;
}

/** How many times {@link leastThreadCpuMs} runs a pass when the caller names no number. */
const LEAST_OF_RUNS = 5;

/**
 * The least thread CPU time of `runs` passes of `pass`, with the result of the last one.
 *
 * ## What it prevents
 *
 * A time bound that fails on a loaded host though the work is as cheap as ever. Thread CPU time ({@link threadCpuMs}) leaves out the time a thread
 * waits for a CPU, but it still grows under contention: the threads of the client suite share cores and caches, so one pass can cost twice what it costs
 * alone (placement-3d's 1 s bound measured 1370 ms and missed again on its one retry, in a preflight with the whole suite running in parallel). What
 * the work costs is the least any pass of it took: contention only ever adds time, so the minimum of several passes is the work's own cost, and a bound
 * on it fails only when the work is slower. A bound is never raised for a busy host, and one retry is never the whole defence.
 *
 * ## Passes per reading
 *
 * The clock ticks in 10 ms steps ({@link TICKS_PER_SECOND}), so one pass that costs a few ms reads 0 (or 10), and a bound of 8 to 50 ms holds the code to
 * nothing: a pass up to a tick over its bound passes. A reading that times many passes and divides (`passesPerReading`) reads the mean cost to a fraction
 * of a tick: the ticks the passes cross add up to their total, and the total over their number is the cost of one. The least is over the readings.
 *
 * @param pass the work to time; it runs `runs` x `passesPerReading` times, so it must give the same answer each time and change nothing it reads.
 * @param runs how many readings to take, at least one.
 * @param prepare work done before each pass and left out of its time, whose value is the pass's input: a fresh parse, a buffer to fill, an
 * input a pass would otherwise spoil. Absent, the pass gets `undefined`.
 * @param passesPerReading how many passes each reading times and divides, at least one; the default of one is a plain reading of a single pass. The
 * time of each pass is read on its own, so the `prepare` before it is never in a reading.
 * @param beforeReading called before each reading and left out of its time: `machine-speed.ts` times its fixed work there.
 *
 * The answer is in this machine's milliseconds. A spec that holds it to a limit uses `leastGithubMs` (`machine-speed.ts`) instead, which answers the same
 * on every machine; `budgets-are-measured-in-cpu-time.spec.ts` refuses a spec that imports this module.
 */
export function leastThreadCpuMs<T, I = undefined>(
  pass: (input: I) => T,
  runs: number = LEAST_OF_RUNS,
  prepare?: () => I,
  passesPerReading: number = 1,
  beforeReading?: () => void,
): { result: T; ms: number } {
  if (!Number.isInteger(runs) || runs < 1) throw new RangeError(`leastThreadCpuMs: runs must be a whole number of at least 1, got ${runs}`);
  if (!Number.isInteger(passesPerReading) || passesPerReading < 1) {
    throw new RangeError(`leastThreadCpuMs: passesPerReading must be a whole number of at least 1, got ${passesPerReading}`);
  }
  let least = Infinity;
  let result!: T;
  for (let n = 0; n < runs; n++) {
    beforeReading?.();
    let spent = 0;
    for (let k = 0; k < passesPerReading; k++) {
      const input = prepare ? prepare() : (undefined as I);
      const t0 = threadCpuMs();
      result = pass(input);
      spent += threadCpuMs() - t0;
    }
    least = Math.min(least, spent / passesPerReading);
  }
  return { result, ms: least };
}
