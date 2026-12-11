/**
 * No write to a space's record collection can skip the write request's marker (Q-961 S15 fix round 3, second barrier review F1 and F2; the guard at the one database
 * door, `server/src/db/record-write-observer.ts`, `server/src/rdf/triple-index/journal.ts`, `server/src/rdf/triple-index/write-request.ts`).
 *
 * ## The rule (ticket Q-961)
 *
 * A write is seen whole by the index per request. The request's marker opens at the door of the request (REST routes, MCP tools, sync arrivals, background units)
 * and every stamp and every write of the request joins it. The forgettable part is not at the call sites: with `YTHRIL_WRITE_REQUEST_STRICT=1` (set by the specs
 * and the checker runs; production joins or opens a marker of its own instead) a write to a record collection of a space whose RDF is on, made while no write request
 * is open, is refused at the database door whatever the method is.
 *
 * ## The cases
 *
 * 1. Every method of the driver's `Collection` that writes (read from `COLLECTION_METHOD_EFFECT`, never listed here) is refused outside a request; a method with
 *    no argument builder here fails the case, so a driver method added later is refused on the day it lands.
 * 2. The same writes inside a request (`withWriteRequest`) are made, and the request's marker is ended when it ends.
 * 3. A door's write (an MCP `save_fact`, a REST `POST /entities`) is made in strict mode: both doors open the request, and no marker stays open after the answer.
 *
 * The cases fail on 0ae31e954: no write is refused.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-write-to-a-record-collection-outside-a-write-request-is-refused-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace } from './_star-evaluator.mjs';
import { followUntilReady } from './_triple-index-read.mjs';

const skip = await mongoSkipReason();
const S = 'q961-r3-guard';
let sp;
let writeKey;
/** The mode the runner set (the -db runner sets strict mode), put back after the case. */
let was;

const doc = (id) => ({ _id: id, spaceId: S, seq: 1, fact: `R3 guard ${id}`, tags: [], entityIds: [], createdAt: '2026-03-04T05:06:07.000Z', updatedAt: '2026-03-04T05:06:07.000Z',
  author: { instanceId: 'tix-author', instanceLabel: 'Tix' } });

/** One call of each writing method on `coll`, by name (a new method needs a line here: case 1 says so). */
const CALLS = {
  insertOne: (c, n) => c.insertOne(doc(`g-${n}-1`)),
  insertMany: (c, n) => c.insertMany([doc(`g-${n}-2`), doc(`g-${n}-3`)]),
  updateOne: (c) => c.updateOne({ _id: 'g-none' }, { $set: { fact: 'x' } }),
  updateMany: (c) => c.updateMany({ _id: { $in: ['g-none'] } }, { $set: { fact: 'x' } }),
  replaceOne: (c, n) => c.replaceOne({ _id: `g-${n}-4` }, doc(`g-${n}-4`), { upsert: true }),
  findOneAndUpdate: (c) => c.findOneAndUpdate({ _id: 'g-none' }, { $set: { fact: 'x' } }),
  findOneAndReplace: (c, n) => c.findOneAndReplace({ _id: `g-${n}-5` }, doc(`g-${n}-5`), { upsert: true }),
  bulkWrite: (c, n) => c.bulkWrite([{ insertOne: { document: doc(`g-${n}-6`) } }, { insertOne: { document: doc(`g-${n}-7`) } }]),
  initializeOrderedBulkOp: async (c, n) => { const b = c.initializeOrderedBulkOp(); b.insert(doc(`g-${n}-8`)); return b.execute(); },
  initializeUnorderedBulkOp: async (c, n) => { const b = c.initializeUnorderedBulkOp(); b.insert(doc(`g-${n}-9`)); return b.execute(); },
  deleteOne: (c) => c.deleteOne({ _id: 'g-none' }),
  deleteMany: (c) => c.deleteMany({ _id: { $in: ['g-none'] } }),
  findOneAndDelete: (c) => c.findOneAndDelete({ _id: 'g-none' }),
};

/** The methods of the driver's Collection that write or delete, read from the observer's own table; `drop` and `rename` forget a collection and are marked stale instead. */
async function writingMethods() {
  const { COLLECTION_METHOD_EFFECT } = await import('../../server/dist/db/record-write-observer.js');
  return Object.entries(COLLECTION_METHOD_EFFECT).filter(([m, e]) => e !== 'read' && !e.forget).map(([m]) => m);
}

describe('no write to a record collection skips the write request\'s marker', { skip }, () => {
  before(async () => {
    // The space is seeded as the specs seed every space, outside a request; the guard is set after.
    sp = await openStarSpace('q961-r3-guard', S);
    writeKey = (await sp.d.mint('q961-r3-guard-writer', { [S]: sp.d.row({ knowledge: 'write' }) })).key;
    was = process.env['YTHRIL_WRITE_REQUEST_STRICT'];
    process.env['YTHRIL_WRITE_REQUEST_STRICT'] = '1';
  });
  after(async () => {
    if (was === undefined) delete process.env['YTHRIL_WRITE_REQUEST_STRICT']; else process.env['YTHRIL_WRITE_REQUEST_STRICT'] = was;
    await sp?.d.close();
  });

  it('(1) every writing method is refused outside a write request', async () => {
    const { col } = await import('../../server/dist/db/mongo.js');
    const methods = await writingMethods();
    const missing = methods.filter(m => CALLS[m] === undefined);
    assert.deepEqual(missing, [], `a writing method of the driver's Collection has no call in this case: ${missing.join(', ')}`);
    const unrefused = [];
    for (const [n, m] of methods.entries()) {
      try { await CALLS[m](col(`${S}_facts`), n); unrefused.push(m); } catch (err) { if (!/write request/.test(String(err))) unrefused.push(`${m} (failed otherwise: ${String(err).slice(0, 80)})`); }
    }
    assert.deepEqual(unrefused, [], `these writing methods were not refused outside a write request: ${unrefused.join(', ')}`);
  });

  it('(2) the same writes inside a request are made, and the request\'s marker ends with it', async () => {
    const { col } = await import('../../server/dist/db/mongo.js');
    const { withWriteRequest } = await import('../../server/dist/rdf/triple-index/write-request.js');
    const methods = await writingMethods();
    await withWriteRequest(async () => { for (const [n, m] of methods.entries()) await CALLS[m](col(`${S}_facts`), 100 + n); });
    const open = await sp.d.col(`${S}_rdf_state`).countDocuments({ _id: { $regex: '^open:' }, ended: { $exists: false } });
    assert.equal(open, 0, 'no marker stays open after the request');
    assert.ok(await sp.d.col(`${S}_facts`).findOne({ _id: 'g-100-1' }), 'the request\'s writes landed');
  });

  it('(3) an MCP save_fact and a REST POST of an entity are made in strict mode, and leave no marker open', async () => {
    // Case 2's bulk builders journal a `*` row (no id names their documents), which sends the index to a rebuild.
    await (await import('../../server/dist/rdf/triple-index/rebuild.js')).rebuildTripleIndex(S);
    await followUntilReady(sp.d, S);
    const saved =await sp.d.toolCall(writeKey, 'save_fact', { space: S, fact: 'R3 guard: a fact saved through the MCP door.' });
    assert.ok(!saved.isError, `the MCP door's write was refused: ${saved.text}`);
    const res = await fetch(`${sp.d.server.url}/api/brain/spaces/${S}/entities`, { method: 'POST', headers: { Authorization: `Bearer ${writeKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'R3 guard entity', type: 'product' }) });
    assert.ok(res.status < 300, `the REST door's write was refused: ${res.status} ${await res.text()}`);
    const open = await sp.d.col(`${S}_rdf_state`).countDocuments({ _id: { $regex: '^open:' }, ended: { $exists: false } });
    assert.equal(open, 0, 'no marker stays open after the answers');
  });
});
