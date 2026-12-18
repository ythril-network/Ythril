/**
 * The process's commit stream passes a time read now while another database on the same replica set writes fast (Q-961, rule 3;
 * `server/src/rdf/triple-index/commit-stream.ts` `CommitStream.loop`).
 *
 * ## The rule
 *
 * Every index read (`read.ts` `verdictNow`) and every follower run (`follow.ts` `followCommits`) waits for the stream to read past a time read now
 * (`untilCertified`); a wait that fails sends the read to the records (`index:lagging`) and the run back. The stream watches this instance's database
 * only, so another database's oplog entries must cost it nothing: the position of its resume token keeps up with the clock whatever the neighbour writes.
 *
 * 1. **Certified beside a neighbour.** While a second database on the same Mongo takes insert and delete bursts as fast as one client can write them
 *    (the oplog of the whole replica set grows by tens of thousands of entries a second), a cluster time read now is certified within the bound, five
 *    times in a row, and the neighbour wrote the entries it was asked to (the floor: a neighbour that wrote nothing proves nothing).
 *
 * ## Seen red
 *
 * On 69c39b43d the stream's `$match` held the tick and the open-write marker as branches of their own (a literal `ns.coll` and a `documentKey._id`
 * regex): beside the neighbour its position never moved (8 s of cluster time behind after 8 s, 20 s behind after 20 s, in a probe of the same pipeline
 * beside its one-branch form, which stood at 0 s; log E:/TMP/Ythril/log/q961/s15-fix18/probe-certdiag5.log), every wait ran to its bound, and
 * `the-star-path-answers-a-read-whose-commit-event-is-late-db.test.js` failed in 210 s at `the triple index of q961-late-event is not ready after 40
 * follower runs` (each run waits 5 s for the stream).
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-commit-stream-certifies-a-time-beside-another-databases-writes-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason, openFixtureMongo } from './_mongo-harness.mjs';
import { openSparqlDoors, rdfMeta } from './_sparql-doors.mjs';
import { DB_BOUNDS } from '../_shared/db-bounds.mjs';

const skip = await mongoSkipReason();
const S = 'q961-stream-neighbour';
/** The entries the neighbour must have written for the rule to be tried under load: one burst is 1 000 inserts and 1 000 deletes. */
const BURSTS_MIN = 5;
let d;
let neighbour;
let writing = false;
let bursts = 0;
let writer;

describe('the commit stream certifies a time beside another database\'s writes', { skip }, () => {
  before(async () => {
    d = await openSparqlDoors({ suite: S, spaces: [{ id: S, meta: rdfMeta(S, {}) }] });
    neighbour = await openFixtureMongo(`${S}-neighbour`);
    writing = true;
    writer = (async () => {
      const rows = Array.from({ length: 1_000 }, (_, i) => ({ i, pad: 'x'.repeat(200) }));
      while (writing) {
        await neighbour.col('n').insertMany(rows.map(r => ({ ...r })), { ordered: false });
        await neighbour.col('n').deleteMany({});
        bursts++;
      }
    })();
  });
  after(async () => {
    writing = false;
    await writer?.catch(() => undefined);
    await neighbour?.getDb().dropDatabase().catch(() => undefined);
    await neighbour?.close();
    await d?.close();
  });

  it('a time read now is certified within the bound, five times, while the neighbour writes', async () => {
    const { commitStream, clusterTimeNow } = await import('../../server/dist/rdf/triple-index/commit-stream.js');
    const stream = await commitStream();
    assert.ok(stream, 'this process has a commit stream');
    const results = [];
    for (let i = 0; i < 5; i++) {
      const at = await clusterTimeNow();
      const began = Date.now();
      const ok = await stream.untilCertified(at, began + DB_BOUNDS.certified);
      results.push({ ok, ms: Date.now() - began });
    }
    assert.deepEqual(results.map(r => r.ok), [true, true, true, true, true], `each time read now was certified within the bound: ${JSON.stringify(results)}`);
    assert.ok(bursts >= BURSTS_MIN, `the neighbour wrote ${bursts} bursts of 2 000 oplog entries, at least ${BURSTS_MIN} are the load the rule is tried under`);
  });
});
