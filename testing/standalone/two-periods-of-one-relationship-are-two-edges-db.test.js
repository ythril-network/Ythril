/**
 * Two periods of one relationship are two edges, a change of start moves an edge onto the id its new start derives, and a functional label
 * counts only the periods that overlap (Q-879, bundle-325 row A3; owner decision D-84: "On our automations lets model as two edges").
 *
 * ## What the cases state
 *
 * - **the identity index carries the start, on a space that already held edges.** A space built before this change holds the partial
 *   five-field identity index (`edge_identity`), which refuses a second period of one triplet as a duplicate. One tick of the owed job
 *   (`runEdgeIdentityOwedTick`) swaps it for the index over the five fields and `validFrom`; afterwards two rows of one triplet with two
 *   starts are stored, and a second row with the SAME start is still refused by the store.
 * - **two periods are two edges** through the write door (`upsertEdge`): Ada at Acme `[2020, 2023)` and again from 2024 are two rows, the first
 *   keeping its period; neither write converges onto the other.
 * - **a change of start re-keys the edge** (`updateEdgeById`): an edge this instance wrote moves onto the id its new start derives, the old id
 *   left with a tombstone, the new row carrying the start; one a PEER wrote is changed in place (`rekeyEdge` moves only an edge written here).
 * - **a functional label counts only overlapping periods**, in a strict space: a second `works_at` from Ada after the first ended is accepted,
 *   one overlapping is refused; the race guard `_functionalGuard` is on the open-ended edge only (a closed period carries none, and closing an
 *   open one drops it); two concurrent open-ended writers, each having counted no overlap, land one edge, the other refused (the interleaving of
 *   `a-functional-label-holds-under-concurrent-writers-db.test.js`: the LAST functional count read of the first writer is parked after it
 *   answered, the second runs, the first is released).
 *
 * Assertions are on identities (ids, the `to` of each stored edge), never on a count alone.
 *
 * ## Seen red
 *
 * On the tests-only commit the owed tick finds nothing owed (the five-field partial index counts as done), a second period converges onto the
 * first, a change of start keeps the id, and the functional count refuses a non-overlapping second job.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/two-periods-of-one-relationship-are-two-edges-db.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openPushDoor } from './_push-door.mjs';
import { parkReadsAfterAnswer, holdWhileOtherRuns } from './_read-park.mjs';

const skip = await mongoSkipReason();

const SUITE = 'q879periods';
const PLAIN = 'q879-plain';
const STRICT = 'q879-strict';
const WORKS_AT = 'works_at';
const PEER_AUTHOR = { instanceId: 'q879-peer', instanceLabel: 'Peer' };

const Y = (year) => `${year}-01-01T00:00:00.000Z`;
const IDENTITY_FIVE = ['from', 'to', 'label', 'fromKind', 'toKind'];

/** A read of the functional count: the read set's `{ $or: [{ from, label }...] }` and nothing else (as the race suite reads it). */
const isFunctionalCountRead = (f) => f.spaceId === undefined && Array.isArray(f.$or) && f.$or.length > 0
  && f.$or.every(c => Object.keys(c).sort().join() === 'from,label');

let door, edges, owed, edgeIdFor;
let counter = 0;
const id = (what) => `${what}-${process.pid}-${++counter}`;

describe('two periods of one relationship are two edges (Q-879)', { skip }, () => {
  before(async () => {
    door = await openPushDoor({
      suite: SUITE,
      spaces: [
        { id: PLAIN, label: PLAIN, folders: [], meta: { suppressEmbeddings: true } },
        {
          id: STRICT, label: STRICT, folders: [],
          meta: { suppressEmbeddings: true, validationMode: 'strict', typeSchemas: { edge: { [WORKS_AT]: { functional: true } } } },
        },
      ],
    });
    edges = await import('../../server/dist/brain/edges.js');
    owed = await import('../../server/dist/spaces/edge-identity-owed.js');
    ({ edgeIdFor } = await import('../../server/dist/brain/edge-id.js'));
  });
  after(async () => { await door?.close(); });

  /** The ends as entities the space holds: a space refuses an edge to a record that does not exist (strictLinkage). */
  const ensure = (space, ...ids) => Promise.all(ids.map(e => door.coll(space, 'entities').updateOne({ _id: e },
    { $setOnInsert: { _id: e, spaceId: space, name: e, type: 'person', tags: [], properties: {}, seq: 1, createdAt: Y(2026), updatedAt: Y(2026) } }, { upsert: true })));
  const write = async (space, from, to, period = {}) => {
    await ensure(space, from, to);
    return edges.upsertEdge(space, from, to, WORKS_AT, undefined, undefined, undefined, undefined, undefined, undefined, undefined, period);
  };
  const stored = (space, edgeId) => door.coll(space, 'edges').findOne({ _id: edgeId });
  const at = (space, from) => door.coll(space, 'edges').find({ from, label: WORKS_AT }).toArray();

  it('the owed job swaps a space holding edges onto the identity index with the start, and two starts of one triplet are then stored', async () => {
    const c = door.coll(PLAIN, 'edges');
    // The state a space built before this change is in: the partial five-field identity index, `{ from: 1 }`, and an edge.
    for (const ix of await c.indexes()) {
      if (ix.name !== '_id_' && ix.unique) await c.dropIndex(ix.name);
    }
    await c.createIndex(Object.fromEntries(IDENTITY_FIVE.map(k => [k, 1])), { name: 'edge_identity', unique: true, partialFilterExpression: { forkOf: null } });
    await c.createIndex({ from: 1 });
    const from = id('ada');
    await c.insertOne({ _id: id('held'), spaceId: PLAIN, from, to: 'acme', label: WORKS_AT, tags: [], validFrom: Y(2020), seq: 1, createdAt: Y(2026), updatedAt: Y(2026) });

    await owed.runEdgeIdentityOwedTick();

    const unique = (await c.indexes()).filter(ix => ix.unique && ix.name !== '_id_');
    const withStart = unique.filter(ix => 'validFrom' in ix.key && IDENTITY_FIVE.every(k => k in ix.key));
    assert.equal(withStart.length, 1, `no unique identity index over the five fields and validFrom after the owed tick: ${JSON.stringify(unique.map(ix => ix.key))}`);
    assert.deepEqual(withStart[0].partialFilterExpression, { forkOf: null }, 'the identity index with the start is not partial on forkOf: null');
    assert.deepEqual(unique.filter(ix => Object.keys(ix.key).length === IDENTITY_FIVE.length && IDENTITY_FIVE.every(k => k in ix.key)).map(ix => ix.name), [],
      'a five-field unique identity index still stands, so a second period of one triplet is refused as a duplicate');

    await c.insertOne({ _id: id('second'), spaceId: PLAIN, from, to: 'acme', label: WORKS_AT, tags: [], validFrom: Y(2024), seq: 2, createdAt: Y(2026), updatedAt: Y(2026) });
    await assert.rejects(
      c.insertOne({ _id: id('same-start'), spaceId: PLAIN, from, to: 'acme', label: WORKS_AT, tags: [], validFrom: Y(2024), seq: 3, createdAt: Y(2026), updatedAt: Y(2026) }),
      (e) => e?.code === 11000, 'a second row with the same triplet AND the same start was stored: the identity index lost its uniqueness');
    assert.deepEqual((await at(PLAIN, from)).map(e => e.validFrom).sort(), [Y(2020), Y(2024)]);
  });

  it('two periods of Ada at Acme, written through the door, are two edges, and the first keeps its period', async () => {
    const ada = id('ada');
    const first = await write(PLAIN, ada, 'acme', { validFrom: '2020', validUntil: '2022' });
    const second = await write(PLAIN, ada, 'acme', { validFrom: '2024' });
    assert.notEqual(second._id, first._id, 'the second period converged onto the first edge');
    assert.equal(first._id, edgeIdFor(ada, 'acme', WORKS_AT, undefined, undefined, Y(2020)), 'the first edge\'s id is not the one its start derives');
    assert.equal(second._id, edgeIdFor(ada, 'acme', WORKS_AT, undefined, undefined, Y(2024)), 'the second edge\'s id is not the one its start derives');
    const rows = await at(PLAIN, ada);
    assert.deepEqual(rows.map(e => [e._id, e.validFrom, e.validUntil ?? null]).sort(),
      [[first._id, Y(2020), Y(2023)], [second._id, Y(2024), null]].sort(), 'the two periods are not stored as two edges, each with its own period');
    // The same start again is the same edge: a converge, not a third row.
    const again = await write(PLAIN, ada, 'acme', { validFrom: '2024', validUntil: '2026' });
    assert.equal(again._id, second._id, 'a write of a stored start is not the same edge');
    assert.equal((await at(PLAIN, ada)).length, 2);
  });

  it('a change of start re-keys an edge written here (tombstone, then the new id) and changes one a peer wrote in place', async () => {
    const ada = id('ada');
    const own = await write(PLAIN, ada, 'acme', { validFrom: '2020' });
    const moved = await edges.updateEdgeById(PLAIN, own._id, { validFrom: '2019' });
    const newId = edgeIdFor(ada, 'acme', WORKS_AT, undefined, undefined, Y(2019));
    assert.equal(moved?._id, newId, 'the edge written here was not moved onto the id its new start derives');
    assert.equal(await stored(PLAIN, own._id), null, 'the old id still holds a row');
    assert.equal((await stored(PLAIN, newId))?.validFrom, Y(2019), 'the moved row does not carry its new start');
    assert.ok(await door.coll(PLAIN, 'tombstones').findOne({ _id: own._id }), 'the old id has no tombstone, so a peer keeps the old row');
    // Removing the start re-keys too: onto the id with no start.
    const bare = await edges.updateEdgeById(PLAIN, newId, {}, ['validFrom']);
    assert.equal(bare?._id, edgeIdFor(ada, 'acme', WORKS_AT), 'an edge whose start was removed is not under the id with no start');
    assert.equal(await stored(PLAIN, newId), null);

    const bob = id('bob');
    await ensure(PLAIN, bob, 'acme');
    const peerId = edgeIdFor(bob, 'acme', WORKS_AT, undefined, undefined, Y(2020));
    await door.coll(PLAIN, 'edges').insertOne({ _id: peerId, spaceId: PLAIN, from: bob, to: 'acme', label: WORKS_AT, tags: [], validFrom: Y(2020),
      author: PEER_AUTHOR, seq: 1, createdAt: Y(2026), updatedAt: Y(2026) });
    const inPlace = await edges.updateEdgeById(PLAIN, peerId, { validFrom: '2019' });
    assert.equal(inPlace?._id, peerId, 'an edge a peer wrote was moved: its tombstone would be refused by its author');
    assert.equal((await stored(PLAIN, peerId))?.validFrom, Y(2019), 'the peer\'s edge did not take its new start in place');
  });

  it('functional, strict: a second job after the first ended is accepted, an overlapping one refused, and only the open-ended edge carries the guard', async () => {
    const ada = id('ada');
    const acme = await write(STRICT, ada, 'acme', { validFrom: '2020', validUntil: '2022' });
    const beta = await write(STRICT, ada, 'beta', { validFrom: '2024' });
    await assert.rejects(write(STRICT, ada, 'gamma', { validFrom: '2021' }), (e) => /functional/i.test(String(e?.message)),
      'a job overlapping both stored ones was not refused as a functional breach');
    await assert.rejects(write(STRICT, ada, 'delta', { validFrom: '2022', validUntil: '2025' }), (e) => /functional/i.test(String(e?.message)),
      'a job overlapping the open-ended one was not refused');
    assert.deepEqual((await at(STRICT, ada)).map(e => e.to).sort(), ['acme', 'beta']);
    assert.equal((await stored(STRICT, acme._id))?._functionalGuard, undefined, 'the closed period carries the race guard');
    assert.ok((await stored(STRICT, beta._id))?._functionalGuard, 'the open-ended edge carries no race guard');
    // Closing the open one drops its guard: a closed period is checked by the count, never by the guard.
    await edges.updateEdgeById(STRICT, beta._id, { validUntil: '2026' });
    assert.equal((await stored(STRICT, beta._id))?._functionalGuard, undefined, 'closing an open-ended edge left its race guard');
  });

  it('functional, strict: of two concurrent open-ended writers that each counted no overlap, one lands and the other is refused', async () => {
    const reads = parkReadsAfterAnswer(door.mongo);
    try {
      // How many functional count reads one write makes: asked of the door, never written down (the race suite's way).
      const probe = id('probe');
      let n = 0;
      reads.arm(`${STRICT}_edges`, (f) => { if (isFunctionalCountRead(f)) n++; return false; });
      await write(STRICT, probe, 'acme', { validFrom: '2030' });
      reads.arm('__nothing__', () => false);
      assert.ok(n >= 1, 'a write under the functional label read no functional count: the interleaving cannot be reached');

      const ada = id('ada');
      await write(STRICT, ada, 'acme', { validFrom: '2020', validUntil: '2022' });
      let seen = 0;
      const park = reads.arm(`${STRICT}_edges`, (f) => isFunctionalCountRead(f) && ++seen === n);
      const out = {};
      const run = (key, to, from) => async () => {
        try { out[key] = { ok: await write(STRICT, ada, to, { validFrom: from }) }; } catch (err) { out[key] = { err }; }
      };
      try {
        await holdWhileOtherRuns(park, { first: run('a', 'xco', '2030'), second: run('b', 'yco', '2031') });
      } finally { reads.arm('__nothing__', () => false); }
      const open = (await at(STRICT, ada)).filter(e => e.validUntil === undefined).map(e => e.to);
      assert.equal(open.length, 1, `two open-ended edges landed under the functional label: ${JSON.stringify(open)}`);
      const accepted = ['a', 'b'].filter(k => out[k]?.ok);
      assert.equal(accepted.length, 1, `expected one writer accepted and one refused: ${JSON.stringify(Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.ok ? v.ok.to : String(v.err?.message).slice(0, 160)])))}`);
      assert.equal(out[accepted[0]].ok.to, open[0], 'the accepted writer is not the one whose edge is stored');
    } finally { reads.restore(); }
  });
});
