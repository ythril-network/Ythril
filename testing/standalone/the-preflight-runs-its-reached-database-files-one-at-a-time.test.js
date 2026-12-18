/**
 * The preflight's stage for the database files a branch reaches runs each unit at `--test-concurrency=1`, as the Full run's `-db` units do
 * (`runShardUnits` in `testing/_init/run-standalone.mjs`).
 *
 * ## What it prevents
 *
 * The stage took the plan's own `--test-concurrency` (`DB_TEST_CONCURRENCY`, 4): four database files at once in one unit against one database.
 * `a-star-query-under-steady-writes-passes-the-index-barrier-db.test.js` bounds the share of star-path answers a query gets under writers
 * (90 %), and with three other files writing to the same database it read `index:lagging` for 6 of 20 draws, in three preflights in a row
 * (14 of 20, 17 of 20 and 13 of 40 answered) on a host with 8 of 20 CPUs booked; alone, with the same environment, it passed twice (13 of 13).
 * The Full run's units run one file at a time, so a file that passes there failed in the preflight, and the stage's purpose (find in
 * minutes what the Full run finds in an hour) became a false alarm.
 *
 * ## The rule
 *
 * Over the stage's code in `scripts/preflight.mjs` (comments blanked): it passes `'--test-concurrency=1'` and does not spread the plan's `units[i].args`.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { blankComments } from './_strip-comments.mjs';

describe('the preflight runs its reached database files one at a time', () => {
  it('the reached-database stage passes --test-concurrency=1 and not the plan\'s', () => {
    const text = blankComments(readFileSync(new URL('../../scripts/preflight.mjs', import.meta.url), 'utf8'));
    const at = text.indexOf("stage('test:standalone (reached database files)'");
    assert.ok(at >= 0, 'the reached-database stage is not in scripts/preflight.mjs');
    const stage = text.slice(at);
    assert.match(stage, /'--test-concurrency=1'/, 'the stage must pass --test-concurrency=1');
    assert.doesNotMatch(stage, /\.\.\.units\[i\]\.args/, "the stage takes the plan's --test-concurrency (4) from units[i].args");
  });
});
