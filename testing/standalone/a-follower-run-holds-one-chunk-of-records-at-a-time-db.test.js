/**
 * A follower run reads the forms of the records it applies one chunk at a time (Q-961 S15 fix round 6, finding A1;
 * `server/src/rdf/triple-index/follow.ts` `followCommits`, `applyInChunks`).
 *
 * ## The rule
 *
 * The records one follower run holds in memory are bounded by the chunk it applies (`BATCH_RECORDS`), however many records changed in the run's range: a bulk import held
 * back by an open write reaches 200 000 keys (the feed's cap), and a run that read the forms of all of them before it applied the first chunk held every record and
 * every statement of them at once.
 *
 * ## The case
 *
 * `BATCH_RECORDS * 2 + 100` records changed above the applied time while no follower ran (another process held the lease). The run that then takes them reads and applies
 * chunk by chunk: the first apply (a write of `rdf_records`) comes before the last read of a record's stored copy. Every record is in the index after the run.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-follower-run-holds-one-chunk-of-records-at-a-time-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace } from './_star-evaluator.mjs';
import { entityDoc, followUntilReady, landAll, holdLease } from './_triple-index-read.mjs';

const skip = await mongoSkipReason();
const S = 'q961-r6-chunks';
let sp;

describe('a follower run holds one chunk of records at a time', { skip }, () => {
  before(async () => { sp = await openStarSpace('q961-r6-chunks', S); });
  after(async () => { await sp?.d.close(); });

  it('the forms of the second chunk are read after the first chunk is applied', async () => {
    const { BATCH_RECORDS, followTripleIndexNow } = await import('../../server/dist/rdf/triple-index/follow.js');
    const { Collection } = await import('mongodb');
    const N = BATCH_RECORDS * 2 + 100;
    await followUntilReady(sp.d, S);
    await holdLease(sp.d, S);
    await landAll(sp.d, S, Array.from({ length: N }, (_, i) => ['entities', entityDoc(S, `r6-chunk-${i}`, `R6 chunk ${i}`, 'product', { productPropertyTextual1: 'r6chunk' })]));
    // The events of the batch, in order: a read of stored entities by id (`read`), a write of the index's records (`apply`).
    const events = [];
    const patched = [];
    const watch = (name, tag, wanted) => {
      const original = Collection.prototype[name];
      Collection.prototype[name] = function watched(...args) {
        if (wanted(this.collectionName, args)) events.push(tag);
        return original.apply(this, args);
      };
      patched.push([name, original]);
    };
    const byIds = (f) => Array.isArray(f?._id?.$in) || (Array.isArray(f?.$and) && f.$and.some(x => Array.isArray(x?._id?.$in)));
    watch('find', 'read', (c, [filter]) => c === `${S}_entities` && byIds(filter));
    for (const w of ['bulkWrite', 'insertMany', 'updateOne', 'updateMany', 'replaceOne', 'deleteMany']) watch(w, 'apply', (c) => c === `${S}_rdf_records`);
    try {
      await sp.d.col(`${S}_rdf_state`).deleteOne({ _id: 'lease' });
      await followTripleIndexNow(S);
    } finally { for (const [name, original] of patched) Collection.prototype[name] = original; }
    const firstApply = events.indexOf('apply');
    const lastRead = events.lastIndexOf('read');
    assert.ok(firstApply !== -1 && lastRead !== -1, `the run read and applied records (${events.join(',')})`);
    assert.ok(firstApply < lastRead, `the run read the forms of every record before it applied the first chunk: ${events.join(',')}`);
    assert.equal(await sp.d.col(`${S}_rdf_records`).countDocuments({ _id: { $regex: '^entity:r6-chunk-' } }), N, 'every record of the batch is in the index');
  });
});
