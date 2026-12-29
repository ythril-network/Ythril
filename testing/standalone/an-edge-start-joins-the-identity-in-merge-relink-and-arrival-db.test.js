/**
 * The start of an edge's period joins its identity at every site that derives or compares an identity, not only the write planners
 * (Q-879 review, sweep C finding L3; bundle-325 fix round).
 *
 * ## What it prevents
 *
 * `edgeIdFor(from, to, label, fromKind, toKind, validFrom)` and the index `edge_identity_period` make two periods of one relationship two edges. Four
 * further sites derive the same identity by hand (they key two edges as "one relationship" when their triplets are equal) and each had to take the
 * start into the key: the merge plan's duplicate warnings (`brain/merge.ts` `survivorTriplets`), the relink's duplicate deletion
 * (`brain/relink-references.ts` `holders` and the spellings asked of it), the arrival planner's unique key (`sync/upsert-plan.ts` `uniqueKey`) and the arrival's
 * carry of the write guards (`sync/arrivals.ts` `guardCarry`). The sweep in `an-edge-period-start-joins-its-identity` checks only that a sixth argument
 * is PASSED; it cannot see a site that compares triplets some other way, nor that the sixth argument is the right field. Each case here drives the site
 * and fails with the start dropped from it (each was checked by editing the start out of that site and back).
 *
 * ## What holds
 *
 * - **Merge:** two entities that each hold `works_at` Acme with a different start are merged: the plan names no duplicate, nothing is deleted as one,
 *   and both periods end at the survivor. Control: two edges with the SAME start are still the duplicate the plan names and the merge deletes.
 * - **Push door:** a peer that sends two periods of one triplet (as separate edges, and in one batch) has neither counted as a duplicate; both are
 *   stored. Control: two ids on one triplet and one start are still `duplicate` / `duplicateTriplets`.
 * - **Arrival carry:** an arriving copy that changes the start of a stored symmetric edge in place takes its row without the symmetric guard (the guard
 *   keys the start, so the old one names another relationship); a copy that leaves the start keeps it.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/an-edge-start-joins-the-identity-in-merge-relink-and-arrival-db.test.js   (after the schema and server builds)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openPushDoor, build } from './_push-door.mjs';

const skip = await mongoSkipReason();

const M = 'l3-merge';
const P = 'l3-push';
const Y = (year) => `${year}-01-01T00:00:00.000Z`;
const MIA = 'dddddddd-0000-4000-8000-00000000a1a1';
const BOB = 'dddddddd-0000-4000-8000-00000000b0b0';

let door, merge, edgeIdFor, symmetricPairKey;

before(async () => {
  if (skip) return;
  door = await openPushDoor({
    suite: 'l3start',
    spaces: [
      { id: M, label: M, folders: [], meta: { strictLinkage: false, suppressEmbeddings: true } },
      { id: P, label: P, folders: [], meta: { suppressEmbeddings: true, typeSchemas: { edge: { marriedTo: { symmetric: true } } } } },
    ],
  });
  merge = await import('../../server/dist/brain/merge.js');
  ({ edgeIdFor } = await import('../../server/dist/brain/edge-id.js'));
  ({ symmetricPairKey } = await import('../../server/dist/brain/symmetric-pair.js'));
});
after(async () => { await door?.close(); });

describe('merging two entities that hold two periods of one relationship keeps both periods', { skip }, () => {
  beforeEach(async () => { await door.wipe(M); });
  const edge = (from, to, label, start, seq = 5) => build.edge(M, edgeIdFor(from, to, label, undefined, undefined, start), seq, { from, to, label, ...(start ? { validFrom: start } : {}) });
  async function seed(edges) {
    await door.coll(M, 'entities').insertMany([build.entity(M, 'sv', 4), build.entity(M, 'ab', 4), build.entity(M, 'acme', 4)]);
    await door.coll(M, 'edges').insertMany(edges);
  }
  const startsAt = async (from, label) => (await door.coll(M, 'edges').find({ from, to: 'acme', label }).toArray()).map(e => e.validFrom ?? null).sort();

  it('different starts: the plan names no duplicate, nothing is deleted as one, and both periods end at the survivor', async () => {
    await seed([edge('sv', 'acme', 'works_at', Y(2020)), edge('ab', 'acme', 'works_at', Y(2024))]);
    const planned = await merge.computeMergePlan(M, 'sv', 'ab', []);
    assert.ok(!('error' in planned), JSON.stringify(planned).slice(0, 300));
    assert.deepEqual(planned.plan.duplicateEdgeWarnings.map(w => w.absorbedEdgeId), [], 'the plan names the other period as a duplicate of the survivor\'s');
    const out = await merge.mergeEntities(M, 'sv', 'ab', []);
    assert.equal(out.kind, 'merged', JSON.stringify(out).slice(0, 300));
    assert.deepEqual(out.deletedDuplicateEdgeIds, [], 'an absorbed period was deleted as a duplicate of the survivor\'s other period');
    assert.deepEqual(await startsAt('sv', 'works_at'), [Y(2020), Y(2024)], 'a period did not end at the survivor');
    assert.deepEqual(await startsAt('ab', 'works_at'), [], 'a period is still at the absorbed entity');
  });

  it('the same start: the plan names the duplicate and the merge deletes it (control)', async () => {
    await seed([edge('sv', 'acme', 'works_at', Y(2020)), edge('ab', 'acme', 'works_at', Y(2020))]);
    const planned = await merge.computeMergePlan(M, 'sv', 'ab', []);
    assert.equal(planned.plan.duplicateEdgeWarnings.length, 1, 'two edges of one period are no longer reported as duplicates');
    const out = await merge.mergeEntities(M, 'sv', 'ab', []);
    assert.equal(out.kind, 'merged', JSON.stringify(out).slice(0, 300));
    assert.equal(out.deletedDuplicateEdgeIds.length, 1);
    assert.deepEqual(await startsAt('sv', 'works_at'), [Y(2020)]);
  });
});

describe('a peer that sends two periods of one triplet has neither counted as a duplicate, and an arriving start moves the guard with it', { skip }, () => {
  beforeEach(async () => { await door.wipe(P); });
  const at = (id, seq, extra) => build.edge(P, id, seq, { from: 'A', to: 'B', label: 'works_at', ...extra });
  const ids = async () => (await door.coll(P, 'edges').find({}).toArray()).map(e => e._id).sort();

  it('one edge at a time: the second period is stored, and the same start under another id is still a duplicate', async () => {
    const a = await door.push('/edges', at('g-2020', 5, { validFrom: Y(2020) }), { spaceId: P });
    const b = await door.push('/edges', at('g-2024', 6, { validFrom: Y(2024) }), { spaceId: P });
    assert.deepEqual([a.body.status, b.body.status], ['ok', 'ok']);
    assert.deepEqual(await ids(), ['g-2020', 'g-2024'], 'the second period was not stored (answered duplicate)');
    const dup = await door.push('/edges', at('g-2024-again', 7, { validFrom: Y(2024) }), { spaceId: P });
    assert.equal(dup.body.status, 'duplicate', 'two ids on one triplet and one start are not a duplicate');
  });

  it('one batch: two periods of a triplet are upserted both, none counted a duplicate triplet', async () => {
    const r = await door.push('/batch-upsert', { edges: [at('b-2020', 5, { validFrom: Y(2020) }), at('b-2024', 6, { validFrom: Y(2024) })] }, { spaceId: P });
    assert.equal(r.code, 200, JSON.stringify(r.body));
    assert.equal(r.body.edges.duplicateTriplets, 0, 'the second period of the batch was counted a duplicate triplet');
    assert.equal(r.body.edges.upserted, 2);
    assert.deepEqual(await ids(), ['b-2020', 'b-2024']);
    const twin = await door.push('/batch-upsert', { edges: [at('t-1', 8, { validFrom: Y(2030) }), at('t-2', 9, { validFrom: Y(2030) })] }, { spaceId: P });
    assert.equal(twin.body.edges.duplicateTriplets, 1, 'two ids on one triplet and one start are not a duplicate triplet');
  });

  it('an arriving copy that moves the start of a stored symmetric edge takes its row without the guard; one that leaves the start keeps it', async () => {
    const pair = (start) => symmetricPairKey({ from: MIA, to: BOB, label: 'marriedTo', validFrom: start });
    const id = 'sym-1';
    const stored = () => door.coll(P, 'edges').findOne({ _id: id });
    await door.coll(P, 'edges').insertOne({ ...build.edge(P, id, 5, { from: MIA, to: BOB, label: 'marriedTo', validFrom: Y(2000) }), _symmetricGuard: pair(Y(2000)) });
    const kept = await door.push('/batch-upsert', { edges: [build.edge(P, id, 6, { from: MIA, to: BOB, label: 'marriedTo', validFrom: Y(2000), weight: 2 })] }, { spaceId: P });
    assert.equal(kept.code, 200, JSON.stringify(kept.body));
    const afterKept = await stored();
    assert.equal(afterKept.weight, 2, 'the arrival was not stored');
    assert.equal(afterKept._symmetricGuard, pair(Y(2000)), 'an arrival that left the start dropped the live symmetric guard');
    const moved = await door.push('/batch-upsert', { edges: [build.edge(P, id, 7, { from: MIA, to: BOB, label: 'marriedTo', validFrom: Y(2010) })] }, { spaceId: P });
    assert.equal(moved.code, 200, JSON.stringify(moved.body));
    const afterMoved = await stored();
    assert.equal(afterMoved.validFrom, Y(2010), 'the arrival was not stored');
    assert.equal(afterMoved._symmetricGuard, undefined, `the row kept the symmetric guard of its old start: ${JSON.stringify(afterMoved._symmetricGuard)}`);
  });
});
