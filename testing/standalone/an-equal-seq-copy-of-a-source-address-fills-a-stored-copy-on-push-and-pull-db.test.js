/**
 * An equal-seq copy holding `sourceAddresses` lands on a stored copy lacking them, on push and on pull, and the two copies end the same (Q-967, the
 * third fix round's finding 8).
 *
 * ## The defect it prevents
 *
 * Two members whose copies of one record at one version differ only in that one holds the addresses and the other lacks them no longer fork
 * (the second fix round), but never converged either: the planner skipped the arriving copy whichever side held the key, so the member lacking the
 * addresses kept lacking them and its hash differed from the other member's until somebody edited the record. The arrival now fills the absent
 * field (the one place that decides what an arrival stores, `sync/upsert-plan.ts` and `sync/arrivals.ts`), and only that field.
 *
 * ## What this spec holds (real doors, real MongoDB)
 *
 * - A copy at seq 1 holding `[P1]`, pushed over a stored copy at seq 1 lacking the key: the stored copy holds `[P1]`, its seq is still 1, no fork row.
 *   The same through the pull door's page accept.
 * - Not a fill: a copy lacking the key over a stored `[P1]` leaves it; a copy lacking the key over a stored `[]` leaves the empty list.
 * - A restore still replaces whole: a restored copy lacking the key removes the addresses the replaced copy held.
 *
 * Run: node --test testing/standalone/an-equal-seq-copy-of-a-source-address-fills-a-stored-copy-on-push-and-pull-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openRdfImportDoors } from './_rdf-import-doors.mjs';
import { build } from './_push-door.mjs';
import { inOwnRequest } from './_own-request.mjs';
import { shopMeta, P1 } from './_source-address-fixture.mjs';

const skip = await mongoSkipReason();
const S = 'srcaddrfill';
const PEER = 'push-door-peer';

describe('an equal-seq copy of a source address fills a stored copy lacking it (real doors, real MongoDB)', { skip, timeout: 120_000 }, () => {
  let d, accept, LinkageCheck, arrivals;
  const entities = () => d.col(d.spaceCollection(S, 'entities'));
  const stored = (id) => entities().findOne({ _id: id });
  const push = (doc) => d.door.push('/batch-upsert', { entities: [doc] }, { spaceId: S });
  // A pulled page is written inside a write request (`sync/pull-family.ts` `deliver` opens one per page); strict mode refuses a page that no request holds.
  const pull = async (doc) => (await inOwnRequest(() => accept(S, { entities: [doc] }, { door: 'pull', deliveredBy: PEER, from: 'Peer', linkage: new LinkageCheck(S, PEER) }))).entities;
  const seed = (id, extra) => entities().deleteMany({ _id: id }).then(() => push(build.entity(S, id, 1, { name: 'Alpha', type: 'product', ...extra })));
  before(async () => {
    d = await openRdfImportDoors({ suite: 'src_addr_fill', spaces: [{ id: S, meta: shopMeta(S) }] });
    ({ acceptArrivingPage: accept } = await import('../../server/dist/sync/accept-page.js'));
    ({ LinkageCheck } = await import('../../server/dist/sync/linkage-check.js'));
    arrivals = await import('../../server/dist/sync/arrivals.js');
  });
  after(async () => { await d?.close(); });

  for (const [door, land] of [['push', async (doc) => { const r = await push(doc); assert.equal(r.code, 200, JSON.stringify(r.body)); }], ['pull', async (doc) => { await pull(doc); }]]) {
    it(`${door}: a copy holding [P1] over a stored copy lacking the key leaves the stored copy holding [P1] at its seq, with no fork row`, async () => {
      const id = `fill-${door}-a`;
      await seed(id, {});
      assert.equal((await stored(id)).sourceAddresses, undefined, 'the seed holds the key');
      await land(build.entity(S, id, 1, { name: 'Alpha', type: 'product', sourceAddresses: [P1] }));
      const doc = await stored(id);
      assert.deepEqual(doc.sourceAddresses, [P1], 'the stored copy did not take the arriving value');
      assert.equal(doc.seq, 1, 'the fill raised the version');
      assert.equal(await entities().countDocuments({ forkOf: id }), 0, 'a fork row was made');
    });

    it(`${door}: a copy lacking the key over a stored [P1] and over a stored [] leaves the stored value`, async () => {
      const holding = `fill-${door}-b`;
      const empty = `fill-${door}-c`;
      await seed(holding, { sourceAddresses: [P1] });
      await seed(empty, { sourceAddresses: [] });
      await land(build.entity(S, holding, 1, { name: 'Alpha', type: 'product' }));
      await land(build.entity(S, empty, 1, { name: 'Alpha', type: 'product' }));
      assert.deepEqual((await stored(holding)).sourceAddresses, [P1]);
      assert.deepEqual((await stored(empty)).sourceAddresses, [], 'a stated empty list was overwritten or removed');
    });
  }

  it('a restore still replaces whole: a restored copy lacking the key removes the addresses the replaced copy held', async () => {
    const id = 'fill-restore';
    await seed(id, { sourceAddresses: [P1] });
    // A restore is a request of its own, as the door that restores a space opens one.
    const out = await inOwnRequest(() => arrivals.writeArrivals(S, 'entities', 'entity', [build.entity(S, id, 1, { name: 'Alpha', type: 'product' })], { restore: true }));
    assert.ok(out.inserted.length + out.updated.length >= 1, JSON.stringify(out));
    assert.equal((await stored(id)).sourceAddresses, undefined, 'the restore kept the stored addresses');
  });
});
