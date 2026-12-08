/**
 * A failing or hung space does not stop the duplicate scanner (Q-274, Q-358): the cases are `scannerIsolationCases` in `_scanner-isolation.mjs`,
 * declared here, one shard file per scanner so each stays under the 60 s per-file budget (bundle-445: the one file took 72.1 s crowded on
 * CI 47449762418). This shard also holds that the shard files name every scanner exactly once, so a removed or doubled shard file is seen.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/a-failing-space-does-not-stop-the-dupe-scanner-db.test.js
 * (requires a prior `npm run build:server`)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { scannerIsolationCases, SCANNER_PREFIXES } from './_scanner-isolation.mjs';
import { trackedSources, REPO_ROOT } from './_sources.mjs';

describe('the scanner shard files', () => {
  it('name every scanner exactly once', () => {
    const called = trackedSources('testing/standalone', { ext: ['.test.js'], floor: 100 })
      .flatMap(f => [...readFileSync(join(REPO_ROOT, f), 'utf8').matchAll(/^const suite = scannerIsolationCases\('([\w-]+)'\);\r?$/gm)].map(m => m[1]))
      .sort();
    assert.deepEqual(called, [...SCANNER_PREFIXES].sort());
  });
});

const suite = scannerIsolationCases('dupe');
describe(suite.title, { skip: suite.skip }, () => {
  before(suite.before);
  after(suite.after);
  beforeEach(suite.beforeEach);
  describe(suite.scanner, () => {
    before(suite.beforeScanner);
    for (const c of suite.cases) it(c.title, c.options, c.fn);
  });
});
