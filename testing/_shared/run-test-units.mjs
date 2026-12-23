/**
 * Runs `node --test` units a bounded number at a time, each ended at its time bound, its output held and written whole (Q-863, Q-623).
 *
 * ## What it prevents
 *
 * This is the pool the standalone runner's `-db` shards had (`runShardUnits`), moved here so preflight's pure stage uses the same one instead of
 * a second copy. Every rule a caller could forget is inside:
 *
 * - at most `width` children alive at once (`poolEach`, which refuses a width that is not a positive integer, and then no child starts);
 * - every child is `node` with `boundedTestArgs(...)` and is SIGKILLed at `batchTimeoutMs(files.length)` with a line naming it, so a file that
 *   hangs after its tests cannot hold a run for ever; the timer is cleared when the child ends;
 * - every child gets `testChildEnv(...)`, so the recorder's credentials and the runner's context never reach a test;
 * - a unit never rejects: a non-zero exit, a kill, an 'error' event and a `spawn` that throws each become one failed unit, and the rest still run;
 * - a child's console reporter is tap whatever the caller's flags name (`forPipedChild`): its stdout is a pipe held here, and the time-out retry
 *   below reads the `failureType` lines only tap writes, so a runner on a terminal (which names spec) cannot turn the retry off;
 * - a unit whose only failures are time-outs (`timedOutOnly`, b440) is not failed yet: after the pool has ended it runs once more, ALONE (no
 *   other child alive), and the line saying so is written (`pitfall-slow-load-reported-as-failure`). A time-out under other runners' load is not
 *   a defect; only a second time-out, or any other failure (which is never retried), counts. A unit killed at its batch bound is not retried. The
 *   retry replaces the first run's timing file, so the file holds one run and one sentinel;
 * - the retries of one run share ONE wall-clock budget, `RETRY_BUDGET_MS` (`retryBudgetMs`; one file's bound, 15 minutes): a retry runs only
 *   while its unit's first run took less than what is left of the budget, is ended where the budget ends, and what it took is taken off the
 *   budget. So the worst case of a call is its pool (each unit at most `batchTimeoutMs`) plus `RETRY_BUDGET_MS`, the sum a job's `timeout-minutes`
 *   has to cover, and a unit that is not retried for want of budget fails with its first time-out and the line saying why (a job cancelled by
 *   its own timeout names no unit);
 * - a unit's stdout and stderr are held and written whole, in arrival order, under a header, so units that ran together never interleave and the
 *   `not ok` / `# fail` lines readers grep stay at the start of their lines. A start line is written when a unit launches, so a long run is not silent.
 *
 * ## The call
 *
 * `runTestUnits(units, { width, args, labelOf, envOf, header, onUnitDone, spawn, write })`: `units` is a list of lists of file paths. `args`, `labelOf`
 * and `envOf` are called as `(files, index)` when the unit launches, with the index its position in `units`, so a timing file or a label belongs to the
 * unit and not to the order the units ended in. `header({ label, code, index, total, files, startedAt, endedAt })` is the line written when the unit
 * ends (the times are `Date.now()` values). `onUnitDone({ index, code, output })` is called once per unit, with its LAST run's exit code and output, so a
 * caller that quotes a failure never quotes a unit that passed on its retry. `spawn` and `write` are injectable for tests. It answers `{ ran, failed }`: `ran` counts launched units
 * (a failed start included; a retry is the same unit), `failed` those that did not end with exit code 0 after their retry, when they had one. `labelOf`,
 * `envOf` and `header` are called again for a retry, which runs under the label, flags and environment of its unit. `now` (default `Date.now`) is
 * the clock the units and the retry budget are timed by, and `retryBudgetMs` (default `RETRY_BUDGET_MS`) the budget: both are injectable for tests.
 */
import { spawn as nodeSpawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { poolEach } from './pool.mjs';
import { boundedTestArgs, batchTimeoutMs, RETRY_BUDGET_MS } from './test-file-bound.mjs';
import { testChildEnv } from './test-child-env.mjs';
import { timedOutOnly } from './timed-out-only.mjs';
import { forPipedChild } from './timing-reporter-flags.mjs';
import { TIMING_ENV } from './timing-reporter.mjs';

/**
 * Runs `units` through the pool and answers `{ ran, failed }`. Rejects only for an invalid `width` (before any child starts).
 *
 * @param {string[][]} units lists of test file paths, one `node --test` child each
 */
export async function runTestUnits(units, {
  width, args = () => [], labelOf = (files, index) => `unit-${index}`, envOf = () => ({}),
  header = ({ label, code }) => `# ${label}: exit ${code}\n`, onUnitDone = () => {},
  spawn = nodeSpawn, write = (chunk) => process.stdout.write(chunk), now = Date.now, retryBudgetMs = RETRY_BUDGET_MS,
}) {
  let ran = 0;
  let failed = 0;

  /**
   * One run of a unit: always resolves, with the exit code (1 for anything that is not a clean exit), the held output, whether the bound killed it
   * and how long it took. `boundMs` is where it is ended: the unit's batch bound, or for a retry what is left of the retry budget when that is less.
   */
  const runOnce = (files, index, retry, boundMs = batchTimeoutMs(files.length)) => new Promise((resolve) => {
    const label = labelOf(files, index);
    const startedAt = now();
    const out = [];
    let bound;
    let killed = false;
    let settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(bound);
      const endedAt = now();
      const output = Buffer.concat(out);
      write(header({ label, code, index, total: units.length, files, startedAt, endedAt }));
      write(output);
      resolve({ code, output, killed, took: endedAt - startedAt });
    };
    write(`# ${label} ${retry ? 'started again, alone' : 'started'}: ${files.length} file(s)\n`);
    let child;
    try {
      child = spawn('node', boundedTestArgs(...forPipedChild(args(files, index)), ...files),
        { env: testChildEnv(envOf(files, index)), stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      out.push(Buffer.from(`${label} did not start: ${e?.message ?? e}\n`));
      finish(1);
      return;
    }
    // A unit that never exits (a handle left open after its tests) is ended at its bound and named, never waited on for ever.
    bound = setTimeout(() => {
      killed = true;
      const what = boundMs < batchTimeoutMs(files.length) ? 'the retry budget' : 'its time bound';
      out.push(Buffer.from(`${label} ended at ${what} (${boundMs} ms): ${files.join(', ')}\n`));
      child.kill('SIGKILL');
    }, boundMs);
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => out.push(d));
    child.on('error', (e) => { out.push(Buffer.from(`${label} did not run: ${e?.message ?? e}\n`)); finish(1); });
    child.on('close', (c) => finish(c ?? 1));
  });

  /** A unit's last word: counted failed unless its last run exited 0. */
  const settle = (index, { code, output }) => {
    if (code !== 0) failed++;
    onUnitDone({ index, code, output });
  };

  /** Units whose only failures were time-outs, in the order they ended, with their first run: each runs once more after the pool, while the budget lasts. */
  const retries = [];
  await poolEach(units, width, async (files, index) => {
    ran++;
    const first = await runOnce(files, index, false);
    if (first.code !== 0 && !first.killed && timedOutOnly(first.output)) retries.push({ files, index, first });
    else settle(index, first);
  });

  // No other child is alive here: the pool has ended, and the retries run one at a time, within one budget in all.
  let left = retryBudgetMs;
  for (const { files, index, first } of retries) {
    const { took } = first;
    const label = labelOf(files, index);
    if (took >= left) {
      // a retry takes about what the first run took: one that no longer fits is not started, and the unit fails with the time-out it had
      write(`# ${label}: its only failures were time-outs, but its first run took ${took} ms and ${left} ms of the retry budget (${retryBudgetMs} ms for all retries together) are left; not run again\n`);
      settle(index, first);
      continue;
    }
    write(`# ${label}: its only failures were time-outs; running it once more, alone, within the retry budget (${left} of ${retryBudgetMs} ms left; a second time-out, or any other failure, fails it)\n`);
    // The first run's records are a time-out's, and two runs in one file would be two sentinels, which readers refuse as an incomplete file.
    const destination = envOf(files, index)?.[TIMING_ENV.destination];
    if (destination) rmSync(destination, { force: true });
    const again = await runOnce(files, index, true, Math.min(batchTimeoutMs(files.length), left));
    left -= again.took;
    settle(index, again);
  }
  return { ran, failed };
}
