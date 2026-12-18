/**
 * A replay of the store's history that does not reach its end within its budget gives up and marks the index stale, as every other refusal does; it never
 * throws, so the index is never left as it was to scan for the budget again at every run (Q-961 S15 fix round, review finding F3;
 * `server/src/rdf/triple-index/commit-stream.ts` `replayChanges`, `follow.ts` `followCommits`).
 *
 * ## The cases
 *
 * 1. **The replay.** `replayChanges` over a range whose end the history never reaches (a time far ahead) answers `too-slow` once its budget
 *    (`replayBudget.ms`, set to 300 ms here) has passed. Before the fix it threw after its 30 s, whatever the budget a caller set.
 * 2. **The follower.** A space whose applied time stands before everything this process's stream holds (a restart) replays its history; the history never
 *    answers (the watch of the replay is replaced by one that shows nothing): the follower marks the index `stale` instead of failing its run, so the upkeep
 *    rebuilds it. Before the fix the run threw and the index stayed `ready`, and every later run scanned for 30 s again.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-replay-that-runs-out-of-time-marks-the-index-stale-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace } from './_star-evaluator.mjs';
import { followUntilReady, bendToLagging } from './_triple-index-read.mjs';
import { elapse } from '../_shared/sleep.mjs';

const skip = await mongoSkipReason();
const S = 'q961-s15fix-replay';
let sp;

const commitStreamModule = () => import('../../server/dist/rdf/triple-index/commit-stream.js');

describe('a replay that runs out of time marks the index stale', { skip }, () => {
  before(async () => { sp = await openStarSpace('q961-s15fix-replay', S); });
  after(async () => { await sp?.d.close(); });

  it('(1) replayChanges over a range its history never reaches answers too-slow within its budget', async () => {
    const { replayChanges, clusterTimeNow, replayBudget = { ms: 0 } } = await commitStreamModule();
    const was = replayBudget.ms;
    replayBudget.ms = 300;
    try {
      const now = await clusterTimeNow();
      const started = Date.now();
      const answer = await replayChanges(S, now, now + (1n << 36n));
      assert.equal(answer, 'too-slow', `the replay gave up with ${JSON.stringify(answer)}`);
      assert.ok(Date.now() - started < 5_000, 'the replay gave up within its budget, not after the default 30 s');
    } finally { replayBudget.ms = was; }
  });

  it('(2) a run whose replay never answers marks the index stale and fails no run', async () => {
    const { restartCommitStream, replayBudget = { ms: 0 } } = await commitStreamModule();
    const { followTripleIndexNow } = await import('../../server/dist/rdf/triple-index/follow.js');
    const { Db } = await import('mongodb');
    await followUntilReady(sp.d, S);
    await restartCommitStream();
    await bendToLagging(sp.d, S);
    const was = replayBudget.ms;
    replayBudget.ms = 300;
    const original = Db.prototype.watch;
    // Only the replay's watch (its pipeline names the space's own collections): it shows nothing, ever, and stands where it started.
    Db.prototype.watch = function watch(pipeline, options, ...rest) {
      const match = pipeline?.[0]?.$match;
      const named = (match?.$or?.[0] ?? match)?.['ns.coll']?.$in;
      if (named === undefined) return original.call(this, pipeline, options, ...rest);
      return { tryNext: async () => { await elapse(20, 'simulated latency: the replay\'s stream shows nothing for a moment'); return null; }, resumeToken: { _data: '82' + '0'.repeat(16) }, bufferedCount: () => 0, close: async () => undefined };
    };
    try {
      await followTripleIndexNow(S);
      assert.equal((await sp.d.col(`${S}_rdf_state`).findOne({ _id: 'state' })).status, 'stale', 'the index whose history cannot be read again is marked stale');
    } finally {
      Db.prototype.watch = original;
      replayBudget.ms = was;
    }
  });
});
