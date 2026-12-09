/**
 * Every job of every workflow file bounds itself with a literal `timeout-minutes` (bundle-446 lens round, finding G4).
 *
 * ## What it prevents
 *
 * A job with no `timeout-minutes` can hold a runner for the platform's six hours with no output. `ci-workflow-is-sound` holds the rule for
 * `ci.yml` alone (`timeoutViolations`); `image-pin-check.yml`, the one job that pulls images from a registry on a schedule, had none, and nothing
 * read it. The rule is read here over every tracked workflow, from the parsed documents.
 *
 * ## The rules
 *
 * 1. Each job that runs steps carries `timeout-minutes` as an integer of 1 to 360 (a literal: an expression is read at run time and can be empty).
 * 2. A job that only calls a workflow (`uses:`) carries none, because GitHub does not allow one on it (`full-run.yml` says so); the called jobs
 *    carry their own, which rule 1 holds in the called file.
 * 3. Each rule is run over a miniature broken one way, which must come back naming the breakage: a rule whose breakage fires nothing is a claim.
 *
 * Run: node --test testing/standalone/every-workflow-job-has-a-literal-timeout.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { loadAllWorkflows, parseWorkflow, jobEntries } from '../_shared/ci-workflow.mjs';

/** The most a job may declare: GitHub's own ceiling for a hosted runner job. */
const CEILING = 360;

/** The jobs of `doc` that break the rule, as `job: why`. */
function timeoutViolations(doc, label) {
  const v = [];
  for (const { id, job } of jobEntries(doc)) {
    if (job.uses !== undefined) {
      if (job['timeout-minutes'] !== undefined) v.push(`${label} ${id}: a job that calls a workflow carries a timeout GitHub refuses`);
      continue;
    }
    const t = job['timeout-minutes'];
    if (!Number.isInteger(t) || t < 1 || t > CEILING) v.push(`${label} ${id}: timeout-minutes is ${JSON.stringify(t)}; a literal 1..${CEILING}, or a hung step holds the runner for the platform's six hours`);
  }
  return v;
}

describe('every job of every workflow has a literal timeout', () => {
  it('the tracked workflows: no job is without one', () => {
    const all = loadAllWorkflows();
    assert.ok(all.length >= 4, `only ${all.length} workflow file(s) found: the derivation is broken`);
    const jobs = all.reduce((n, { doc }) => n + jobEntries(doc).length, 0);
    assert.ok(jobs >= 12, `only ${jobs} job(s) found: the derivation is broken`);
    const v = all.flatMap(({ file, doc }) => timeoutViolations(doc, file));
    assert.deepEqual(v, [], `jobs without a literal timeout:\n${v.join('\n')}`);
  });

  it('the image-pin job is among the jobs read, and has one (G4)', () => {
    const found = loadAllWorkflows().find(({ file }) => file.endsWith('image-pin-check.yml'));
    assert.ok(found, 'image-pin-check.yml is not among the workflows read');
    assert.ok(Number.isInteger(found.doc.jobs.check?.['timeout-minutes']), 'the check job of image-pin-check.yml has no literal timeout-minutes');
  });

  describe('the rule fires on what it says', () => {
    const doc = (job) => parseWorkflow(`on: push\njobs:\n  one:\n    runs-on: ubuntu-latest\n${job}    steps:\n      - run: echo hi\n`, 'fixture');
    it('a job with no timeout is named', () => assert.match(timeoutViolations(doc(''), 'f').join('\n'), /f one: timeout-minutes is undefined/));
    it('an expression is not a literal', () => assert.match(timeoutViolations(doc('    timeout-minutes: ${{ vars.T }}\n'), 'f').join('\n'), /f one: timeout-minutes is "/));
    it('a ceiling above the platform\'s is refused', () => assert.match(timeoutViolations(doc('    timeout-minutes: 361\n'), 'f').join('\n'), /f one: timeout-minutes is 361/));
    it('a literal is clean', () => assert.deepEqual(timeoutViolations(doc('    timeout-minutes: 5\n'), 'f'), []));
    it('a calling job is clean without one and refused with one', () => {
      const call = (extra) => parseWorkflow(`on: push\njobs:\n  full:\n    uses: ./.github/workflows/ci.yml\n${extra}`, 'fixture');
      assert.deepEqual(timeoutViolations(call(''), 'f'), []);
      assert.match(timeoutViolations(call('    timeout-minutes: 5\n'), 'f').join('\n'), /f full: a job that calls a workflow carries a timeout/);
    });
  });
});
