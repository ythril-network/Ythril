/**
 * A CI job that runs test units has a `timeout-minutes` that covers one file's bound plus the retry budget (fix round 5, item 6 of bundle-440).
 *
 * ## What it prevents
 *
 * `runTestUnits` (`testing/_shared/run-test-units.mjs`) ends a unit at its bound (`batchTimeoutMs`, a file's bound per file) and gives the units
 * whose only failures were time-outs ONE shared budget (`RETRY_BUDGET_MS`) for their second run. A job whose `timeout-minutes` is below
 * `TEST_FILE_TIMEOUT_MS + RETRY_BUDGET_MS` can be cancelled by its own timeout while a retry is still inside its budget: the run then names no unit, where
 * the runner would have failed the unit with its time-out and said so. The pool's own part of the worst case (units in waves, each up to its bound) is the
 * job's to bound and is not a number a test can know; the part the budget adds, and the one unit that is already running when it starts, are, and this
 * is the floor they put under every job that reaches the runner.
 *
 * The jobs are derived, never listed: a job is one of the set when a step runs `testing/_init/run-standalone.mjs`, or an npm script that does (`npm run
 * test:standalone:pure`, `:db`, `:instance`), so a job added later, or a script moved, is covered unseen by this file.
 *
 * ## Seen red
 *
 * The rule is run over a job of 20 minutes that runs the pure script: it names the job and the sum. A job that reaches the runner through a script, and
 * one that names the runner itself, are both found; a job that runs neither is left out.
 *
 * Run: node --test testing/standalone/a-ci-job-that-runs-test-units-has-a-timeout-that-covers-a-file-bound-and-the-retry-budget.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './_sources.mjs';
import { RETRY_BUDGET_MS, TEST_FILE_TIMEOUT_MS } from '../_shared/test-file-bound.mjs';
import { jobEntries, loadCi, shellOf, stepsOf } from '../_shared/ci-workflow.mjs';

const RUNNER = 'testing/_init/run-standalone.mjs';
const MS_PER_MINUTE = 60_000;
const SUM_MINUTES = (TEST_FILE_TIMEOUT_MS + RETRY_BUDGET_MS) / MS_PER_MINUTE;
/** The least number of jobs that reach the runner today (the pure, database and instance thirds): fewer means the derivation lost them. */
const JOBS_FLOOR = 3;

const scripts = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')).scripts;

/** Whether a step reaches the runner: it names it, or runs an npm script whose command does. */
function reachesRunner(step) {
  const shell = shellOf(step);
  if (shell.includes(RUNNER)) return true;
  return [...shell.matchAll(/\bnpm\s+run\s+([\w:.-]+)/g)].some(([, name]) => String(scripts[name] ?? '').includes(RUNNER));
}

/** The jobs of `doc` that run test units, as `{ id, minutes }`. */
function unitJobs(doc) {
  return jobEntries(doc).filter(({ job }) => stepsOf(job).some(reachesRunner)).map(({ id, job }) => ({ id, minutes: job['timeout-minutes'] }));
}

/** One line for every such job whose timeout is below one file's bound plus the retry budget. */
function violations(doc) {
  return unitJobs(doc)
    .filter(({ minutes }) => !Number.isInteger(minutes) || minutes < SUM_MINUTES)
    .map(({ id, minutes }) => `${id}: timeout-minutes is ${JSON.stringify(minutes)}, below ${SUM_MINUTES} (one file's bound ${TEST_FILE_TIMEOUT_MS / MS_PER_MINUTE} + the retry budget ${RETRY_BUDGET_MS / MS_PER_MINUTE}): a retry still inside its budget would be cancelled by the job's timeout`);
}

const job = (minutes, run) => ({ 'timeout-minutes': minutes, steps: [{ run }] });

describe('a CI job that runs test units', () => {
  it('has a timeout of at least one file\'s bound plus the retry budget, in ci.yml', () => {
    const doc = loadCi();
    const found = unitJobs(doc);
    assert.ok(found.length >= JOBS_FLOOR, `only ${found.length} job(s) reach the runner (floor ${JOBS_FLOOR}): ${found.map((j) => j.id).join(', ')}`);
    assert.deepEqual(violations(doc), []);
  });

  it('is named, with the sum, when its timeout is below that (seen red)', () => {
    const doc = { jobs: { slow: job(20, 'npm run test:standalone:pure') } };
    const [line] = violations(doc);
    assert.match(line ?? '', /^slow: timeout-minutes is 20, below 30 /);
  });

  it('is found through the runner itself as well as through an npm script, and a job that runs neither is left out', () => {
    const doc = { jobs: {
      byScript: job(30, 'npm run test:standalone:db'),
      byName: job(25, `node ${RUNNER} --only=pure`),
      neither: job(5, 'npm run build:server'),
    } };
    assert.deepEqual(unitJobs(doc).map((j) => j.id), ['byScript', 'byName']);
    assert.equal(violations(doc).length, 1);
    assert.match(violations(doc)[0] ?? '', /^byName: /);
  });

  it('is refused with no integer timeout at all', () => {
    assert.equal(violations({ jobs: { open: { steps: [{ run: 'npm run test:standalone:instance' }] } } }).length, 1);
  });
});
