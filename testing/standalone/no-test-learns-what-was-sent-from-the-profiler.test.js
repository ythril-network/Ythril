/**
 * A test learns what the product sent to the store from the driver's own record (`commandStarted`), not from the store's profiler.
 *
 * ## What it prevents
 *
 * The profiler is a capped collection the store writes on its own schedule, and on CI it wrote nothing for whole windows while the
 * operations it should have recorded ran and answered: full run 48833951906 found no entry for one lexical search in three tries of 5 s,
 * and main run 48497440770 found two of a search's three word counts. A case that waited on it failed for what the store did not write
 * down, not for what the product did (`a-common-token-does-not-cost-the-space-db`, which now reads the driver's record and asks the
 * store's `explain` for the documents each command examines).
 *
 * A command the driver sent is in its record before the call that sent it settles, so a test reading it has nothing to wait for.
 *
 * ## The files that still read the profiler
 *
 * Each is named with the reason it reads the profiler and not the driver. A new reader is refused until it says why here.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readTrackedSources } from './_sources.mjs';

/** The test files that read the profiler, each with what the profiler gives it that the driver's record does not. */
const READS_THE_PROFILER = new Map([
  ['testing/standalone/embed-claim-lanes-db.test.js',
    'the profiler entry of the claim the server ran says whether its plan held a blocking sort (hasSortStage)'],
  ['testing/standalone/the-job-queues-claim-and-list-from-an-index-db.test.js',
    'the profiler entry of each claim and listing says its plan (planSummary, hasSortStage) and the documents it examined as it ran'],
  ['testing/standalone/_vector-harness.mjs',
    'recordTraffic reads the stage-2 search commands of a whole recall pass with the profiler switched off before the read, so nothing it waits for is still to be written'],
]);

const readers = readTrackedSources('testing', { ext: ['.js', '.mjs'], untracked: true, floor: 100 })
  .filter(({ text }) => text.includes('system.profile'))
  .map(({ file }) => file);

describe('no test learns what was sent from the profiler', () => {
  it('every test file that reads the profiler is one named here with its reason', () => {
    const unnamed = readers.filter(f => !READS_THE_PROFILER.has(f) && f !== 'testing/standalone/no-test-learns-what-was-sent-from-the-profiler.test.js');
    assert.deepEqual(unnamed, [], 'these read the store\'s profiler to learn what the product sent; read the driver\'s commandStarted record '
      + '(the harness opened with the query \'&monitorCommands=true\') and the store\'s explain instead, or name the file here with what only '
      + 'the profiler gives it');
  });

  it('every file named here still reads the profiler, so the list does not outlive its reasons', () => {
    const gone = [...READS_THE_PROFILER.keys()].filter(f => !readers.includes(f));
    assert.deepEqual(gone, [], 'these no longer read the profiler: remove them from READS_THE_PROFILER');
  });
});
