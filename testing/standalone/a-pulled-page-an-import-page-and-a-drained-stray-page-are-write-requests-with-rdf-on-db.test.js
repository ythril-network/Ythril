/**
 * A pulled page, an import's page and a drained stray page each write inside a write request, in a space with RDF on, under strict mode (Q-961 S15 fix round 6b,
 * finding C2; `server/src/sync/pull-family.ts` `deliver`, `sync/space-import.ts` `importInto`, `sync/stray-filemeta-drain.ts` `drainSpace`).
 *
 * ## The rule (ticket Q-961)
 *
 * A write committed and not yet acknowledged is seen by an index answer whole or not at all, per write request. A door that is no route (a sync cycle's pull, an
 * import, a background drain) has no request around it, so it opens one around each page it writes.
 *
 * ## The gap it closes
 *
 * Their specs ran with RDF off, where a write outside a request is allowed, so a wrap taken off any of the three left every spec green and the page unmarked in
 * production. Here the space has RDF on and the runner sets strict mode (`YTHRIL_WRITE_REQUEST_STRICT=1`): a page whose door opened no request is refused as a write
 * made outside one, and the page does not land.
 *
 * ## The cases (each drives its door with no request around it)
 *
 * 1. **pull**: one sync cycle with a peer that serves an entity: the entity lands, and a marker of the space was written for the page.
 * 2. **import**: `importDocuments` of one entity: it lands, and a marker was written.
 * 3. **stray drain**: `drainStrayFileMeta` over a space with a stray `filemeta` collection: the file row takes the recovered description, the stray collection is dropped,
 *    and a marker was written.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-pulled-page-an-import-page-and-a-drained-stray-page-are-write-requests-with-rdf-on-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { build } from './_push-door.mjs';
import { openPullDoor, PEER_AUTHOR } from './_pull-door.mjs';
import { rdfMeta } from './_rdf-export-doors.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();
const S = 'q961-r6b-doors';
const STRICT = 'YTHRIL_WRITE_REQUEST_STRICT';
let door;

/** Run `fn`, and answer what it answered with the markers the space's `rdf_state` was written for meanwhile (a pipeline update that sets `ts`). */
async function markersDuring(fn) {
  const { Collection } = await import('mongodb');
  const updateOne = Collection.prototype.updateOne;
  let opened = 0;
  Collection.prototype.updateOne = function counting(filter, update, ...rest) {
    if (this.collectionName === `${S}_rdf_state` && Array.isArray(update) && JSON.stringify(update).includes('"ts"')) opened++;
    return updateOne.call(this, filter, update, ...rest);
  };
  try { return { result: await fn(), opened }; } finally { Collection.prototype.updateOne = updateOne; }
}

describe('a pulled page, an import page and a drained stray page write inside a write request with RDF on', { skip }, () => {
  before(async () => {
    assert.equal(process.env[STRICT], '1', 'the -db runner sets strict write-request mode: without it a write outside a request is allowed and this spec proves nothing');
    door = await openPullDoor({ suite: 'q961r6bdoors', spaces: [S], meta: { [S]: rdfMeta(S) } });
  });
  after(async () => { await door?.close(); });

  it('(1) a pulled page lands, under a marker', async () => {
    door.state.records = { [S]: { entities: [build.entity(S, 'r6b-pulled', 5)] } };
    const { result, opened } = await markersDuring(() => door.cycle());
    assert.ok(await door.coll(S, 'entities').findOne({ _id: 'r6b-pulled' }), `the pulled entity did not land: ${JSON.stringify(result)}`);
    assert.ok(opened >= 1, 'the pulled page wrote no marker: it ran outside a write request');
  });

  it('(2) an import page lands, under a marker', async () => {
    const { importDocuments } = await import('../../server/dist/sync/space-import.js');
    const { result, opened } = await markersDuring(() => importDocuments(S, { entities: [build.entity(S, 'r6b-imported', 3)] }));
    assert.equal(result.results.entities.inserted, 1, `the import did not insert: ${JSON.stringify(result.results)}`);
    assert.ok(await door.coll(S, 'entities').findOne({ _id: 'r6b-imported' }), 'the imported entity is not stored');
    assert.ok(opened >= 1, 'the import page wrote no marker: it ran outside a write request');
  });

  it('(3) a drained stray page lands, under a marker', async () => {
    const { drainStrayFileMeta } = await import('../../server/dist/sync/stray-filemeta-drain.js');
    const mine = { instanceId: 'q961r6bdoors-receiver', instanceLabel: 'Receiver' };
    await door.coll(S, 'files').deleteMany({});
    await door.coll(S, 'files').insertOne(build.filemeta(S, 'r6b.md', 900, { author: mine, createdAt: '2025-01-01T00:00:00.000Z', updatedAt: '2025-01-01T00:00:00.000Z', sizeBytes: 11, sha256: 'receiver-hash' }));
    await door.mongo.getDb().collection(`${S}_filemeta`).drop().catch(() => {});
    await door.coll(S, 'filemeta').insertOne({ ...build.filemeta(S, 'r6b.md', 20, { author: PEER_AUTHOR }), sizeBytes: 999, sha256: 'sender-hash', description: 'recovered for r6b.md', tags: ['t'] });
    const { result: dropped, opened } = await markersDuring(() => drainStrayFileMeta());
    assert.ok(dropped.includes(S), `the drain did not name the space it emptied: ${JSON.stringify(dropped)}`);
    assert.equal((await door.coll(S, 'files').findOne({ _id: 'r6b.md' }))?.description, 'recovered for r6b.md', 'the stray page was not written into the file row');
    assert.ok(opened >= 1, 'the drained page wrote no marker: it ran outside a write request');
  });
});
