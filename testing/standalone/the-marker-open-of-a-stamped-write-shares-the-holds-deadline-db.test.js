/**
 * The open-write marker a stamped write waits for is inside the bound the write's hold keeps (Q-961 S15 fix round 6b, finding A5;
 * `server/src/sync/record-position-stream.ts` `withLandingStamp`, `server/src/rdf/triple-index/write-request.ts` `inRequestOf`).
 *
 * ## The rule
 *
 * A stalled push answers a retryable 503 before its sender gives up (`a-write-bound-answers-before-the-sender-gives-up`: the hold's deadline, the backstop's margin
 * and the kill window sum to less than what a sender waits). That sum is of the HOLD. A marker written before the hold began ran with no scope of its own, so it
 * took up to one write bound (30 s) and the hold then took its own deadline (45 s) on top: a store that answered the marker slowly and then stalled kept the push
 * waiting past the 60 s the sender waits.
 *
 * ## The case
 *
 * A stamped write of one row inside a request, the first of its space: the marker's write runs inside a write bound scope with a deadline, and that deadline is
 * no later than a hold's (`holdDeadlineMs`), so the marker and the hold share one deadline. Before the change the marker's write ran with no deadline at all.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-marker-open-of-a-stamped-write-shares-the-holds-deadline-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openSparqlDoors, rdfMeta } from './_sparql-doors.mjs';
import { followUntilReady, entityDoc } from './_triple-index-read.mjs';
import { inOwnRequest } from './_own-request.mjs';

const skip = await mongoSkipReason();
const A = 'q961-r6b-bound';
let d;

describe('the marker a stamped write opens shares the deadline of its hold', { skip }, () => {
  before(async () => {
    d = await openSparqlDoors({ suite: 'q961-r6b-bound', spaces: [{ id: A, meta: rdfMeta(A) }] });
    await followUntilReady(d, A);
  });
  after(async () => { await d?.close(); });

  it('the marker\'s write has a deadline, at most a hold\'s', async () => {
    const stream = await import('../../server/dist/sync/record-position-stream.js');
    const { boundTimeLeft, holdDeadlineMs } = await import('../../server/dist/db/write-bound.js');
    const { Collection } = await import('mongodb');
    const updateOne = Collection.prototype.updateOne;
    const left = [];
    Collection.prototype.updateOne = function seen(filter, update, ...rest) {
      if (this.collectionName === `${A}_rdf_state` && Array.isArray(update) && JSON.stringify(update).includes('"ts"')) left.push(boundTimeLeft());
      return updateOne.call(this, filter, update, ...rest);
    };
    try {
      await inOwnRequest(() => stream.withLandingStamp(A, [stream.localRow(1)], async ([patch]) => {
        await d.col(`${A}_entities`).insertOne({ ...entityDoc(A, 'r6b-bound-1', 'R6b bound', 'product'), ...patch });
      }, 'q961.r6b'));
    } finally { Collection.prototype.updateOne = updateOne; }
    assert.equal(left.length, 1, `the request wrote one marker: ${JSON.stringify(left)}`);
    assert.ok(left[0] !== undefined, 'the marker was written with no deadline: its wait is not part of the hold\'s bound');
    assert.ok(left[0] <= holdDeadlineMs(), `the marker's deadline (${left[0]} ms) is past a hold's (${holdDeadlineMs()} ms)`);
  });
});
