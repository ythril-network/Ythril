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
 * - a unit's stdout and stderr are held and written whole, in arrival order, under a header, so units that ran together never interleave and the
 *   `not ok` / `# fail` lines readers grep stay at the start of their lines. A start line is written when a unit launches, so a long run is not silent.
 *
 * ## The call
 *
 * `runTestUnits(units, { width, args, labelOf, envOf, header, onUnitDone, spawn, write })`: `units` is a list of lists of file paths. `args`, `labelOf`
 * and `envOf` are called as `(files, index)` when the unit launches, with the index its position in `units`, so a timing file or a label belongs to the
 * unit and not to the order the units ended in. `header({ label, code, index, total, files, startedAt, endedAt })` is the line written when the unit
 * ends (the times are `Date.now()` values). `spawn` and `write` are injectable for tests. It answers `{ ran, failed }`: `ran` counts launched units
 * (a failed start included; a retry is the same unit), `failed` those that did not end with exit code 0 after their retry, when they had one. `labelOf`,
 * `envOf` and `header` are called again for a retry, which runs under the label, flags and environment of its unit.
 */
import { spawn as nodeSpawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { poolEach } from './pool.mjs';
import { boundedTestArgs, batchTimeoutMs } from './test-file-bound.mjs';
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
  spawn = nodeSpawn, write = (chunk) => process.stdout.write(chunk),
}) {
  let ran = 0;
  let failed = 0;

  /** One run of a unit: always resolves, with the exit code (1 for anything that is not a clean exit), the held output and whether the bound killed it. */
  const runOnce = (files, index, retry) => new Promise((resolve) => {
    const label = labelOf(files, index);
    const startedAt = Date.now();
    const out = [];
    let bound;
    let killed = false;
    let settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(bound);
      const endedAt = Date.now();
      const output = Buffer.concat(out);
      write(header({ label, code, index, total: units.length, files, startedAt, endedAt }));
      write(output);
      resolve({ code, output, killed });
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
      out.push(Buffer.from(`${label} ended at its time bound (${batchTimeoutMs(files.length)} ms): ${files.join(', ')}\n`));
      child.kill('SIGKILL');
    }, batchTimeoutMs(files.length));
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => out.push(d));
    child.on('error', (e) => { out.push(Buffer.from(`${label} did not run: ${e?.message ?? e}\n`)); finish(1); });
    child.on('close', (c) => finish(c ?? 1));
  });

  /** A unit's last word: counted failed unless it exited 0. */
  const settle = (code) => {
    if (code !== 0) failed++;
    onUnitDone();
  };

  /** Units whose only failures were time-outs, in the order they ended: each runs once more after the pool. */
  const retries = [];
  await poolEach(units, width, async (files, index) => {
    ran++;
    const { code, output, killed } = await runOnce(files, index, false);
    if (code !== 0 && !killed && timedOutOnly(output)) retries.push({ files, index });
    else settle(code);
  });

  // No other child is alive here: the pool has ended, and the retries run one at a time.
  for (const { files, index } of retries) {
    write(`# ${labelOf(files, index)}: its only failures were time-outs; running it once more, alone (a second time-out, or any other failure, fails it)\n`);
    // The first run's records are a time-out's, and two runs in one file would be two sentinels, which readers refuse as an incomplete file.
    const destination = envOf(files, index)?.[TIMING_ENV.destination];
    if (destination) rmSync(destination, { force: true });
    settle((await runOnce(files, index, true)).code);
  }
  return { ran, failed };
}
