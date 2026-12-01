/**
 * A swap of the parent at an equal seq never carries a stored `sourceAddresses` onto a body nobody wrote (Q-967, the second review's finding F1).
 *
 * ## The defect it prevents
 *
 * A copy that lacks `sourceAddresses` keeps the stored value on arrival (`ABSENT_KEEPS_STORED`), because it may come from a member on the release before
 * the field. The arrival writer applied that carry to a SWAP too: Y (no key) arriving at the seq of a stored X+[P] and winning the tie was written over X
 * with the stored list carried, giving Y+[P], a body no member wrote, whose hash no member has. The swap is guarded by the row it read and replaces
 * the version whole: the loser fork keeps X+[P], and the parent is Y as it arrived.
 *
 * ## What this spec holds (real doors, real MongoDB)
 *
 * - X+[P] stored at seq 1; Y without the key at seq 1 that wins the tie: the parent row is Y with NO `sourceAddresses`, and the fork row holds X with [P].
 * - Control: a copy lacking the key at a NEWER seq still keeps the stored list (the older member's edit).
 *
 * Run: node --test testing/standalone/a-parent-swap-never-stores-a-source-address-no-member-wrote-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openRdfImportDoors } from './_rdf-import-doors.mjs';
import { build } from './_push-door.mjs';
import { shopMeta, P1 } from './_source-address-fixture.mjs';

const skip = await mongoSkipReason();
const S = 'srcaddrswap';

describe('a parent swap never stores a source address no member wrote (real doors, real MongoDB)', { skip, timeout: 120_000 }, () => {
  let d, leaf;
  const entities = () => d.col(d.spaceCollection(S, 'entities'));
  const push = (doc) => d.door.push('/batch-upsert', { entities: [doc] }, { spaceId: S });
  before(async () => {
    d = await openRdfImportDoors({ suite: 'src_addr_swap', spaces: [{ id: S, meta: shopMeta(S) }] });
    leaf = await import('../../server/dist/sync/authored-content.js');
  });
  after(async () => { await d?.close(); });

  it('a winning copy lacking the key replaces the parent as it arrived, and the loser fork keeps the list', async () => {
    const id = 'swap-a';
    const held = build.entity(S, id, 1, { name: 'Held body', type: 'product', sourceAddresses: [P1] });
    // A name whose body, read without the key, is below the held one's: the arriving copy wins the tie on every member.
    const heldHash = leaf.authoredContentHash('entities', held).withoutKept().hash;
    let arriving;
    for (let i = 0; i < 200 && !arriving; i++) {
      const doc = build.entity(S, id, 1, { name: `Arriving body ${i}`, type: 'product' });
      if (leaf.authoredContentHash('entities', doc).withoutKept().hash < heldHash) arriving = doc;
    }
    assert.ok(arriving, 'no arriving body was found below the held one');
    const first = await push(held);
    assert.equal(first.code, 200, JSON.stringify(first.body));
    const second = await push(arriving);
    assert.equal(second.code, 200, JSON.stringify(second.body));
    const parent = await entities().findOne({ _id: id });
    assert.equal(parent.name, arriving.name, 'the arriving copy did not take the parent slot: re-anchor the premise');
    assert.equal(parent.sourceAddresses, undefined, `the parent holds ${JSON.stringify(parent.sourceAddresses)}: a body no member wrote`);
    const fork = await entities().findOne({ forkOf: id });
    assert.ok(fork, 'no fork row holds the displaced copy');
    assert.equal(fork.name, held.name);
    assert.deepEqual(fork.sourceAddresses, [P1], 'the loser fork lost the list');
  });

  it('control: a copy lacking the key at a newer seq keeps the stored list', async () => {
    const id = 'swap-b';
    assert.equal((await push(build.entity(S, id, 1, { name: 'Alpha', type: 'product', sourceAddresses: [P1] }))).code, 200);
    assert.equal((await push(build.entity(S, id, 2, { name: 'Alpha edited', type: 'product' }))).code, 200);
    assert.deepEqual((await entities().findOne({ _id: id })).sourceAddresses, [P1]);
  });
});
