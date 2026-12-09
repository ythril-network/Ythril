/**
 * The line that names the background jobs still running is bounded, whatever the write volume (bundle-446 fix round, finding F5).
 *
 * ## What it prevents
 *
 * `describeBackgroundJobs` joined every pending job into one string, for the shutdown's warning and a test wait's error. An audit row is one job
 * per write, so an instance under write volume that was shut down (or a wait that timed out) logged one line that grew with the jobs: thousands of
 * names in one log entry. It names the oldest 20 and says how many more there are, by kind.
 *
 * Run: node --test testing/standalone/a-list-of-pending-background-jobs-is-capped-in-its-line.test.js (after `npm run build:server`)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const jobs = (n, kind, from = 0) => Array.from({ length: n }, (_, i) => ({ kind, key: `space-${from + i}`, ageMs: from + i }));

describe('the line of pending background jobs is bounded', () => {
  it('up to the cap, every job is named, as before', async () => {
    const { describeBackgroundJobs } = await import('../../server/dist/util/background-work.js');
    assert.equal(describeBackgroundJobs([{ kind: 'audit-row', key: 'a', ageMs: 12 }, { kind: 'sync-cycle', key: null, ageMs: 40 }]), "audit-row of 'a' (12ms), sync-cycle (40ms)");
  });

  it('past the cap, the first 20 are named and the rest are counted by kind', async () => {
    const { describeBackgroundJobs } = await import('../../server/dist/util/background-work.js');
    const line = describeBackgroundJobs([...jobs(60, 'audit-row'), ...jobs(40, 'kg-snapshot', 60)]);
    assert.match(line, /space-19\b/, 'the 20th job is named');
    assert.doesNotMatch(line, /space-20\b/, 'the 21st job is named: the line grows with the jobs');
    assert.match(line, /and 80 more \(audit-row x40, kg-snapshot x40\)/);
    assert.ok(line.length < 1500, `the line is ${line.length} characters for 100 jobs`);
  });
});
