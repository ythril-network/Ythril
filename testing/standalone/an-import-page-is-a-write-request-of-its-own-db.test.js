/**
 * An import's page is a write request of its own, and one that is answered 202 ends no page's request (Q-961 S15 fix round 6, finding F1;
 * `server/src/sync/space-import.ts` `importInto`, `api/admin-space-transfer.ts`, `spaces/rdf-import-act.ts`).
 *
 * ## The rule (ticket Q-961)
 *
 * A write committed and not yet acknowledged is seen by an index answer whole or not at all, per write request. A page of an import is acknowledged by its own
 * end (it is one `importPage`), not by the route's answer.
 *
 * ## The defect it prevents
 *
 * `importInto` ran each page with `withWriteRequest` and no `own`, so a page that began inside the import route's request joined it. When the act outlasted the
 * answer window the route answered 202, `res.end` ended the route's request and its marker, and the rest of the page (its bulk write, still committing a document
 * at a time) went on with no marker: a follower run read the index at a time inside the page, and a query saw part of the page.
 *
 * ## The case
 *
 * An import of two records begun inside a request (the route's); its page's rows are written, and the route's request ends (the 202) while the page is still open
 * (held after its write). The page's request is a request of its own and is still live, and its marker is still open; once the page ends, both are closed.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/an-import-page-is-a-write-request-of-its-own-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace } from './_star-evaluator.mjs';
import { entityDoc, followUntilReady } from './_triple-index-read.mjs';
import { rawCollection } from './_star-path.mjs';
import { raceDeadline } from '../_shared/sleep.mjs';

const skip = await mongoSkipReason();
const S = 'q961-r6-import';
let sp;

/** A promise and its resolver. */
function gate() {
  let open;
  const shut = new Promise((resolve) => { open = resolve; });
  return { shut, open };
}

const openMarkers = () => rawCollection(sp.d, `${S}_rdf_state`).find({ _id: { $regex: '^open:' }, ended: { $exists: false } }).toArray();

describe('an import\'s page is a write request of its own', { skip }, () => {
  before(async () => { sp = await openStarSpace('q961-r6-import', S); });
  after(async () => { await sp?.d.close(); });

  it('the route\'s answer ends the route\'s request, and the page that is still writing keeps its own request and marker until it ends', async () => {
    const { withWriteRequest } = await import('../../server/dist/rdf/triple-index/write-request.js');
    const { currentWriteRequest } = await import('../../server/dist/util/write-request-scope.js');
    const { importDocuments } = await import('../../server/dist/sync/space-import.js');
    const { Collection } = await import('mongodb');
    await followUntilReady(sp.d, S);
    const reached = gate();
    const held = gate();
    let pageRequest = null;
    const writes = ['insertMany', 'bulkWrite', 'insertOne', 'updateOne'];
    const originals = writes.map(name => [name, Collection.prototype[name]]);
    for (const [name, original] of originals) {
      Collection.prototype[name] = async function heldAfterWrite(...args) {
        const done = await original.apply(this, args);
        if (this.collectionName === `${S}_entities` && pageRequest === null) {
          pageRequest = currentWriteRequest();
          reached.open();
          await held.shut;
        }
        return done;
      };
    }
    let imported;
    try {
      await withWriteRequest(async () => {
        const routeRequest = currentWriteRequest();
        imported = importDocuments(S, { entities: ['one', 'two'].map(id => entityDoc(S, `r6-import-${id}`, `R6 import ${id}`, 'product', { productPropertyTextual1: 'r6import' })) });
        imported.catch(() => undefined);
        await raceDeadline(reached.shut, 30_000, 'race timeout: the import\'s page wrote its rows', () => assert.fail('the import\'s page wrote nothing to the entities'));
        assert.ok(pageRequest !== null, 'the page wrote inside a request');
        assert.notEqual(pageRequest, routeRequest, 'the page\'s write runs in a request of its own, not in the route\'s');
      });
      // The route answered (202): its request has ended. The page is still holding its write.
      assert.equal(pageRequest.live, true, 'the page\'s request ended with the route\'s answer');
      assert.equal((await openMarkers()).length, 1, 'the page\'s marker is open while the page is still writing');
    } finally {
      held.open();
      for (const [name, original] of originals) Collection.prototype[name] = original;
    }
    const result = await imported;
    assert.equal(result.results.entities.inserted, 2, 'the import landed both records');
    assert.equal(pageRequest.live, false, 'the page\'s request ended with the page');
  });
});
