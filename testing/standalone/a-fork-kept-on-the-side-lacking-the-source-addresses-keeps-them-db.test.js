/**
 * Keeping the side of a fork that lacks `sourceAddresses` leaves the parent its addresses (Q-967, the review's finding 1, second half).
 *
 * ## The defect it prevents
 *
 * Review's keep-writer makes the parent say what the kept side says over the family's whole body, and `$unset`s a body field the kept side lacks.
 * For `sourceAddresses` an absent key is not a statement (`ABSENT_KEEPS_STORED`): a fork made by a member that strips the key lacks it, so keeping
 * that side removed the addresses on this member, the resolution replicated without the key (an absent key keeps the stored list elsewhere), and
 * the members stayed different over a field nobody chose to remove.
 *
 * ## What this spec holds, for every kind that forks
 *
 * - `keep: 'fork'` on a fork that lacks the key writes the fork's other fields and leaves the parent's `sourceAddresses` in place.
 * - Control: a fork that STATES another list makes the parent hold that list (a stated key is a statement), and a stated empty list clears it.
 *
 * Run: node --test testing/standalone/a-fork-kept-on-the-side-lacking-the-source-addresses-keeps-them-db.test.js  (requires a prior server build and the test MongoDB)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openPushDoor } from './_push-door.mjs';
import { FORK_KINDS, initForkFixtures, seedFork, reviewDoors } from './_fork-kinds.mjs';

const skip = await mongoSkipReason();
const S = 'q967forkkeep';
const P1 = 'http://bsbm.example.org/instances/Product1';
const P2 = 'http://bsbm.example.org/instances/Product2';

/** An edge row's five identity fields (empty for the other kinds): what a fork edge shares with its subject. */
const identityOf = (row) => (row.from === undefined ? {} : { from: row.from, to: row.to, label: row.label, fromKind: row.fromKind, toKind: row.toKind });

describe('a fork kept on the side lacking the source addresses keeps them', { skip }, () => {
  let door; let doors;
  before(async () => {
    door = await openPushDoor({ suite: 'q967_forkkeep', spaces: [{ id: S, label: 'Keep', folders: [], meta: {} }] });
    await initForkFixtures();
    doors = await reviewDoors(door, S);
  });
  after(async () => { await door?.close(); });
  beforeEach(async () => { await door.wipe(S); });

  for (const kind of Object.keys(FORK_KINDS)) {
    const k = FORK_KINDS[kind];
    const keepFork = async (forkExtra) => {
      await door.wipe(S);
      const id = `p-${kind}`;
      const parent = k.row(S, id, 5, { [k.main]: 'parent words', sourceAddresses: [P1] });
      await door.coll(S, k.family).insertOne(parent);
      const fork = await seedFork(door, S, kind, id, 5, { ...identityOf(parent), [k.main]: 'fork words', ...forkExtra });
      const r = await doors.resolve.MCP(kind, fork._id, 'fork');
      assert.ok(r.ok, `${kind}: resolve refused: ${r.sentence}`);
      return door.coll(S, k.family).findOne({ _id: id });
    };

    it(`${kind}: keep 'fork' on a fork lacking the key writes its words and leaves the parent's addresses`, async () => {
      const stored = await keepFork({});
      assert.equal(stored[k.main], 'fork words', `${kind}: the kept side's words were not written`);
      assert.deepEqual(stored.sourceAddresses, [P1], `${kind}: keeping a side that never stated the key removed the parent's addresses`);
    });

    it(`${kind}: control: a fork stating another list, or an empty one, is what the keep writes`, async () => {
      assert.deepEqual((await keepFork({ sourceAddresses: [P2] })).sourceAddresses, [P2], `${kind}: a stated list was not written`);
      assert.deepEqual((await keepFork({ sourceAddresses: [] })).sourceAddresses ?? [], [], `${kind}: a stated empty list was not written`);
    });
  }
});
