/**
 * The space-act runner: an act is REGISTERED durably, keyed, run once in the slot, completed in one write, retried when it fails, and
 * stopped without a failure at shutdown (bundle-106 PR A). Part 3 of 3 (Q-1040): the wipe rows: registration, closure, restart, the two bounds, shutdown, the retry, the gauges and the one write.
 *
 * What each row asserts, what it is red for on the base and how the rows are cut into parts are in `_space-act-runner-cases.mjs`; this file
 * says which part it runs, and opens only the spaces that part's rows use. The other parts are `a-space-act-runner-runs-registers-and-retries-db.test.js` and `...-part-2-db.test.js`;
 * `the-parts-of-the-space-act-runner-test-run-every-row-once.test.js` holds that the parts are every row, once.
 *
 * Run: a Mongo the harness accepts, then `node --test testing/standalone/a-space-act-runner-runs-registers-and-retries-part-3-db.test.js` (a prior `npm run build` in server/).
 */
import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { spaceActRunnerPart, ROW_TIMEOUT } from './_space-act-runner-cases.mjs';

const skip = await mongoSkipReason();
const PART = 2;
// Declared HERE, not in the helper: node records a test against the file that calls `it`.
const x = spaceActRunnerPart({ part: PART, suite: 'actrunner3' });
describe(x.title, { skip }, () => {
  before(x.before);
  after(x.after);
  beforeEach(x.beforeEach);
  afterEach(x.afterEach);
  for (const c of x.cases) it(c.name, ROW_TIMEOUT, c.fn);
});
