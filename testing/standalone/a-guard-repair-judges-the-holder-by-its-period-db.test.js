/**
 * The repair of a write guard judges a holder by its whole row, the period included, so it never strips a live guard nor spares a phantom
 * (Q-879 review R1, R4; bundle-325 fix round).
 *
 * ## What it prevents
 *
 * A guard is a function of the row it sits on, and since Q-879 that includes the period: the symmetric guard keys the START (`validFrom`), the
 * cardinality guards key the END (`validUntil`, open-ended edges only). The three readers that judge a holder (`healStaleMarker`'s holder read,
 * `thinGuards` at an index build, and the compare-and-swap of `clearStaleWriteGuard`) projected the pre-period fields, so a holder read without its
 * period was judged against a different key than the one it holds:
 *
 * - **A live symmetric guard read as a phantom.** `Ann marriedTo Bob` from 2000 written in both directions at once: the loser's insert hits the
 *   guard, the heal reads the winner without its start, derives another key, calls the live guard a phantom and clears it. The winner stays
 *   unguarded for good, so the next race lands the relationship twice. A guard-index build that thins duplicates clears every symmetric guard of
 *   an edge with a start the same way.
 * - **A closed row's stale cardinality guard read as a live rival.** Read without its end, a closed row looks open-ended, so its phantom guard
 *   is a "live rival" and a legitimate later write is answered a conflict for ever.
 * - **A swap that ignores the period.** The clear matched `{ _id, guard, from, to, label, kinds }`, so a holder whose period was changed between
 *   the read and the swap was cleared on the strength of the old read.
 *
 * ## What holds
 *
 * Each case builds the state by a real write race or by seeding the row a past build left, and reads the store afterwards: the winner of the
 * symmetric race keeps its guard (the pair key with its start); a thinned index keeps one of two duplicates; a closed row's phantom guard is cleared
 * and the write it refused lands; a clear whose holder was read with another period changes nothing.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/a-guard-repair-judges-the-holder-by-its-period-db.test.js   (after the schema and server builds)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openPushDoor, build } from './_push-door.mjs';

const skip = await mongoSkipReason();

const S = 'r1-strict';
const MIA = 'dddddddd-0000-4000-8000-00000000a1a1';
const BOB = 'dddddddd-0000-4000-8000-00000000b0b0';
const ACME = 'dddddddd-0000-4000-8000-0000000ac3e0';
const BETA = 'dddddddd-0000-4000-8000-0000000be7a0';
const Y = (year) => `${year}-01-01T00:00:00.000Z`;

let door, edgeIdFor, upsertEdge, planAndCommit, planModule, ensureEdgeGuardIndex, symmetricPairKey, functionalSubjectKey, clearStaleWriteGuard;

before(async () => {
  if (skip) return;
  door = await openPushDoor({
    suite: 'r1guardperiod',
    spaces: [{ id: S, label: S, folders: [], completeLinkage: true,
      meta: { suppressEmbeddings: true, validationMode: 'strict', typeSchemas: { entity: { Person: {}, Company: {} }, edge: { marriedTo: { symmetric: true }, works_at: { functional: true } } } } }],
  });
  ({ edgeIdFor } = await import('../../server/dist/brain/edge-id.js'));
  ({ upsertEdge } = await import('../../server/dist/brain/edges.js'));
  ({ planAndCommit } = await import('../../server/dist/brain/write-plan/plan-and-commit.js'));
  planModule = await import('../../server/dist/brain/write-plan/plan-edge.js');
  ({ ensureEdgeGuardIndex } = await import('../../server/dist/spaces/edge-guard-index.js'));
  ({ symmetricPairKey } = await import('../../server/dist/brain/symmetric-pair.js'));
  ({ functionalSubjectKey } = await import('../../server/dist/brain/functional-subject.js'));
  ({ clearStaleWriteGuard } = await import('../../server/dist/brain/write-plan/commit.js'));
});
after(async () => { await door?.close(); });

async function seed() {
  await door.wipe(S);
  await door.setCounter(S, 10);
  await door.coll(S, 'entities').insertMany([
    build.entity(S, MIA, 3, { name: 'Mia', type: 'Person' }), build.entity(S, BOB, 3, { name: 'Bob', type: 'Person' }),
    build.entity(S, ACME, 3, { name: 'Acme', type: 'Company' }), build.entity(S, BETA, 3, { name: 'Beta', type: 'Company' }),
  ]);
}
const edgesOf = (filter = {}) => door.coll(S, 'edges').find(filter).toArray();

describe('the repair of a write guard reads the period of the holder it judges (R1, R4)', { skip }, () => {
  it('two concurrent writers of the two directions of a symmetric edge with a start: one edge, and it keeps its symmetric guard', async () => {
    await seed();
    const { edgeWant, planEdge } = planModule;
    let arrived = 0;
    let release;
    const gate = new Promise(r => { release = r; });
    const writer = (input) => planAndCommit(S, edgeWant(S, input), async (view) => {
      const planned = await planEdge(S, input, view);
      if (++arrived === 2) release();
      await gate;
      return planned;
    }, 2);
    const [a, b] = await Promise.all([
      writer({ from: MIA, to: BOB, label: 'marriedTo', validFrom: Y(2000) }),
      writer({ from: BOB, to: MIA, label: 'marriedTo', validFrom: Y(2000) }),
    ]);
    assert.ok(a.outcome.ok && b.outcome.ok, `a writer failed: ${JSON.stringify([a.outcome, b.outcome])}`);
    const stored = await edgesOf();
    assert.equal(stored.length, 1, `the relationship is stored ${stored.length} times: ${JSON.stringify(stored.map(e => [e.from, e.to]))}`);
    const winner = stored[0];
    assert.equal(winner._symmetricGuard, symmetricPairKey({ from: winner.from, to: winner.to, label: 'marriedTo', validFrom: Y(2000) }),
      `the winner of the race lost its symmetric guard to the heal of the loser's refused insert: ${JSON.stringify(winner._symmetricGuard)}`);
  });

  it('the guard-index build thins two duplicate symmetric guards of an edge with a start and keeps one of them', async () => {
    await seed();
    const edges = door.coll(S, 'edges');
    await edges.dropIndex('_symmetricGuard_1').catch(() => {});
    const pair = symmetricPairKey({ from: MIA, to: BOB, label: 'marriedTo', validFrom: Y(2000) });
    await edges.insertMany([
      { ...build.edge(S, edgeIdFor(MIA, BOB, 'marriedTo', undefined, undefined, Y(2000)), 4, { from: MIA, to: BOB, label: 'marriedTo', validFrom: Y(2000) }), _symmetricGuard: pair },
      { ...build.edge(S, edgeIdFor(BOB, MIA, 'marriedTo', undefined, undefined, Y(2000)), 4, { from: BOB, to: MIA, label: 'marriedTo', validFrom: Y(2000) }), _symmetricGuard: pair },
    ]);
    await ensureEdgeGuardIndex(S);
    const holders = (await edges.find({ _symmetricGuard: pair }).toArray()).map(e => e._id);
    assert.equal(holders.length, 1, `the thinning kept ${holders.length} holders of one symmetric guard (none: it judged the live guard of an edge with a start a phantom): ${JSON.stringify(holders)}`);
    assert.ok((await edges.indexes()).some(ix => ix.key._symmetricGuard === 1 && ix.unique === true), 'the symmetric guard index was not built');
  });

  it('a closed period still holding the functional guard (a phantom) is cleared, and the open-ended write it refused lands', async () => {
    await seed();
    const closedId = edgeIdFor(MIA, ACME, 'works_at', undefined, undefined, Y(2020));
    await door.coll(S, 'edges').insertOne({
      ...build.edge(S, closedId, 4, { from: MIA, to: ACME, label: 'works_at', validFrom: Y(2020), validUntil: Y(2022) }),
      _functionalGuard: functionalSubjectKey(MIA, 'works_at'),
    });
    const second = await upsertEdge(S, MIA, BETA, 'works_at', undefined, undefined, undefined, undefined, undefined, undefined, undefined, { validFrom: '2024' });
    assert.equal(second.to, BETA, 'the write after the closed period was not stored');
    const closed = await door.coll(S, 'edges').findOne({ _id: closedId });
    assert.equal(closed._functionalGuard, undefined, 'the phantom guard of the closed period was left on it');
    const open = await door.coll(S, 'edges').findOne({ _id: second._id });
    assert.equal(open._functionalGuard, functionalSubjectKey(MIA, 'works_at'), 'the open-ended edge does not hold the guard');
  });

  it('a clear whose holder was read with another period than the stored one changes nothing (the swap is on the period too)', async () => {
    await seed();
    const guard = functionalSubjectKey(MIA, 'works_at');
    const id = edgeIdFor(MIA, ACME, 'works_at', undefined, undefined, Y(2020));
    await door.coll(S, 'edges').insertOne({ ...build.edge(S, id, 4, { from: MIA, to: ACME, label: 'works_at', validFrom: Y(2020) }), _functionalGuard: guard });
    const readAs = { _id: id, from: MIA, to: ACME, label: 'works_at', validFrom: Y(2020), validUntil: Y(2022) };
    assert.equal(await clearStaleWriteGuard(S, readAs, '_functionalGuard', guard), false, 'a holder read closed was cleared though it is open-ended now');
    assert.equal((await door.coll(S, 'edges').findOne({ _id: id }))._functionalGuard, guard, 'the live guard was unset on the strength of an older read');
    assert.equal(await clearStaleWriteGuard(S, { ...readAs, validUntil: undefined }, '_functionalGuard', guard), true, 'the clear of a holder read as stored did not match');
  });
});
