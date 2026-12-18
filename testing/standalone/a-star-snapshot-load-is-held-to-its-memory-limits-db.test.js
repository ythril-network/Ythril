/**
 * A star snapshot is loaded only within its memory limits (Q-961, slice S1; contract row 5: `server/src/rdf/star/limits.ts`).
 *
 * ## The rules
 *
 * 1. **The per-space limit refuses before reading.** A load whose estimate (the rows of `rdf_quads` times the stated byte cost of a row) is
 *    over the per-space limit is refused with its reason, its estimate and the limit, and reads no row of `rdf_quads`.
 * 2. **The total limit refuses what can never fit.** A load whose estimate is over the total limit alone is refused with its reason.
 * 3. **The total limit evicts the least recently used snapshot.** When a load would take the snapshots held over the total limit, the one
 *    read longest ago is dropped first, and one read since is kept.
 * 4. **The real size is measured after loading** and is what the snapshots held count against the total.
 *
 * ## Seen red
 *
 * On d5192c4f6 (no engine): every case fails at the import of `server/dist/rdf/star/limits.js` (ERR_MODULE_NOT_FOUND).
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-star-snapshot-load-is-held-to-its-memory-limits-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openSparqlDoors, rdfMeta } from './_sparql-doors.mjs';
import { landAll, followUntilReady, entityDoc, findsOn } from './_triple-index-read.mjs';

const skip = await mongoSkipReason();
const SPACES = ['q961-lim-a', 'q961-lim-b', 'q961-lim-c'];
const [A, B, C] = SPACES;
const MIB = 1024 * 1024;
let d, limits, rowsOf;

describe('a star snapshot load is held to its memory limits', { skip }, () => {
  before(async () => {
    d = await openSparqlDoors({ suite: 'q961-lim', spaces: SPACES.map(id => ({ id, meta: rdfMeta(id) })), monitorCommands: true });
    await (await import('../../server/dist/brain/links-conversion.js')).convertAndMarkSpaces(SPACES.map(id => ({ id })));
    for (const space of SPACES) {
      const docs = [];
      for (let i = 0; i < 30; i++) docs.push(['entities', entityDoc(space, `e${i}`, `Thing ${i}`, 'product', { rank: i })]);
      await landAll(d, space, docs);
      await followUntilReady(d, space);
    }
    limits = await import('../../server/dist/rdf/star/limits.js');
    rowsOf = async (space) => d.col(`${space}_rdf_quads`).countDocuments({});
  });
  after(async () => { await d?.close(); });

  it('a load whose estimate passes the per-space limit is refused with its reason, and reads no row', async () => {
    const estimate = limits.estimateSnapshotBytes(await rowsOf(A));
    assert.ok(estimate > 0, 'a space with rows has an estimate');
    const cache = new limits.SnapshotCache(() => ({ spaceBytes: estimate - 1, totalBytes: 1024 * MIB }));
    let refusal;
    const commands = await d.door.commandsDuring(async () => {
      refusal = await cache.load(A).then(() => null, (err) => err);
    });
    assert.ok(refusal instanceof limits.SnapshotRefused, `the load is refused (${String(refusal)})`);
    assert.equal(refusal.reason, 'space-limit');
    assert.equal(refusal.estimate, estimate);
    assert.equal(refusal.limit, estimate - 1);
    assert.match(refusal.message, new RegExp(`${A}.*${estimate}.*${estimate - 1}`), 'the message names the space, the estimate and the limit');
    assert.deepEqual(findsOn(commands, `${A}_rdf_quads`), [], 'no row of rdf_quads is read');
    assert.equal(cache.get(A), undefined, 'nothing is held');
    assert.equal(cache.residentBytes(), 0);
  });

  it('a load whose estimate passes the total limit alone is refused with its reason', async () => {
    const estimate = limits.estimateSnapshotBytes(await rowsOf(A));
    const cache = new limits.SnapshotCache(() => ({ spaceBytes: 1024 * MIB, totalBytes: estimate - 1 }));
    const refusal = await cache.load(A).then(() => null, (err) => err);
    assert.ok(refusal instanceof limits.SnapshotRefused, `the load is refused (${String(refusal)})`);
    assert.equal(refusal.reason, 'total-limit');
    assert.equal(refusal.estimate, estimate);
    assert.equal(refusal.limit, estimate - 1);
  });

  it('a load that passes the total limit evicts the least recently used snapshot, and keeps one read since', async () => {
    let total = 1024 * MIB;
    const cache = new limits.SnapshotCache(() => ({ spaceBytes: 1024 * MIB, totalBytes: total }));
    const a = await cache.load(A);
    const b = await cache.load(B);
    assert.ok(a.bytes > 0 && b.bytes > 0, 'the real size is measured');
    assert.equal(cache.residentBytes(), a.bytes + b.bytes, 'what is held counts at its measured size');
    // A read since B was loaded: B is now the one read longest ago.
    assert.equal(cache.get(A), a);
    const estimateC = limits.estimateSnapshotBytes(await rowsOf(C));
    total = a.bytes + b.bytes + estimateC - 1;
    const c = await cache.load(C);
    assert.equal(cache.get(B), undefined, 'B, read longest ago, is evicted');
    assert.equal(cache.get(A), a, 'A, read since, is kept');
    assert.equal(cache.get(C), c, 'C is held');
    assert.deepEqual([...cache.spaces()].sort(), [A, C].sort());
    assert.equal(cache.residentBytes(), a.bytes + c.bytes);
    assert.ok(cache.residentBytes() <= total, 'what is held is within the total');
  });
});
