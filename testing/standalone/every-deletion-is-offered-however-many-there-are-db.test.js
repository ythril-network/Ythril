/**
 * Every file deletion reaches a member, however many the space holds: a leg that stopped at the page bound of one cycle goes on there in the next.
 *
 * ## Why
 *
 * One exchange moves at most `MAX_TRANSFER_PAGES` pages. The next cycle began at the first deletion again, so the ones behind the bound were never offered
 * while the ones before it stayed stored, which they do until every member that serves the space has confirmed them.
 *
 * ## The rule
 *
 *  1. **A leg that the bound stopped goes on where it stopped**, for the push and for the pull.
 *  2. **A leg that reached the end begins at the start again**, so every deletion is offered again and again, as before.
 *  3. **A leg that ended for another reason keeps its place**: it neither goes past a page the member refused nor falls back to the start.
 *  4. **A place the member does not know (`400`) is given up**, and the leg begins at the start at once: the member changed its release, and a place it
 *     refuses for ever would hide every deletion of its from then on.
 *
 * Run: a Mongo the harness accepts, then node --test testing/standalone/every-deletion-is-offered-however-many-there-are-db.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { build } from './_push-door.mjs';
import { openPullDoor, PEER, PEER_AUTHOR } from './_pull-door.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();

const S = 'manygone';
const PAGE = 500;

let door, BOUND;

describe('every file deletion is offered to a member, however many there are', { skip }, () => {
  before(async () => {
    door = await openPullDoor({ suite: 'manygone', spaces: [S], files: true });
    ({ MAX_TRANSFER_PAGES: BOUND } = await import('../../server/dist/sync/watermark.js'));
  });
  after(async () => { await door?.close(); });
  beforeEach(async () => { await door.reset(); });

  describe('the pull', () => {
    /** A member with one page more than the bound. Each page is empty but the last, which deletes a file that is held here. */
    const LAST_PATH = 'behind-the-bound.txt';
    const serve = ({ refuseAt } = {}) => {
      door.state.fileTombstoneGet = (req, res) => {
        const page = /^page-(\d+)$/.exec(req.query.cursor)?.[1];
        const n = page === undefined ? 1 : Number(page);
        if (n === refuseAt) { res.status(500).json({ error: 'the member failed this page' }); return; }
        if (n <= BOUND) { res.json({ tombstones: [], nextCursor: `page-${n + 1}` }); return; }
        res.json({ tombstones: [last()], nextCursor: null });
      };
    };
    const last = () => ({ _id: 'last', spaceId: door.peerSide(S), path: LAST_PATH, deletedAt: '2026-08-01T00:00:00.000Z', issuer: PEER });
    const asked = () => door.state.fileTombstoneRequests.map(r => r.cursor);
    beforeEach(async () => {
      door.writeLocalFile(S, LAST_PATH, 'held here');
      await door.coll(S, 'files').insertOne(build.filemeta(S, LAST_PATH, 3, { author: PEER_AUTHOR, sizeBytes: 9, createdAt: '2026-07-01T00:00:00.000Z' }));
    });

    it('the deletion behind the bound is read in the next cycle, and the one after it begins at the start again', async () => {
      serve();
      await door.sync();
      const start = asked()[0];
      assert.equal(asked().length, BOUND, 'control: the first cycle does not stop at the bound');
      assert.ok(door.localFileExists(S, LAST_PATH), 'control: the first cycle already read past the bound');
      door.state.fileTombstoneRequests.length = 0;
      await door.sync();
      assert.deepEqual(asked(), [`page-${BOUND + 1}`], 'the second cycle does not go on where the first one stopped');
      assert.ok(!door.localFileExists(S, LAST_PATH), 'the deletion behind the bound was not applied');
      door.state.fileTombstoneRequests.length = 0;
      await door.sync();
      assert.equal(asked()[0], start, 'a leg that reached the end does not begin at the start again');
    });

    it('a page that is refused after the bound is asked for again', async () => {
      serve({ refuseAt: BOUND + 1 });
      await door.sync();
      await door.sync();
      door.state.fileTombstoneRequests.length = 0;
      serve();
      await door.sync();
      assert.deepEqual(asked(), [`page-${BOUND + 1}`]);
      assert.ok(!door.localFileExists(S, LAST_PATH), 'the deletion behind the bound was not applied');
    });

    it('a place the member does not know any more is given up, and the same cycle begins at the start', async () => {
      serve();
      await door.sync();
      const start = asked()[0];
      door.state.fileTombstoneGet = (req, res) => {
        if (req.query.cursor !== start) { res.status(400).json({ error: 'cursor must be a cursor a previous page of this route returned' }); return; }
        res.json({ tombstones: [last()], nextCursor: null });
      };
      for (const [cycle, expected] of [['second', [`page-${BOUND + 1}`, start]], ['third', [start]]]) {
        door.state.fileTombstoneRequests.length = 0;
        await door.sync();
        assert.deepEqual(asked(), expected, `what the ${cycle} cycle asked for`);
        assert.ok(!door.localFileExists(S, LAST_PATH), 'the member\'s deletion was not applied');
      }
    });
  });

  describe('the push', () => {
    const at = (i) => new Date(Date.UTC(2026, 7, 1, 0, 0, 0, i)).toISOString();
    const sent = () => new Set(door.state.fileTombstonesReceived.map(t => t._id));
    const ownRows = (n) => Array.from({ length: n }, (_, i) => ({ _id: `own-${i}`, spaceId: S, path: `own/${i}.txt`, deletedAt: at(i), positionAt: at(i), rowSeq: 1, issuer: door.instanceId }));

    it('control: with fewer than the bound, every cycle offers all of them', async () => {
      door.configure({ direction: 'both' });
      await door.coll(S, 'file_tombstones').insertMany(ownRows(3));
      for (const cycle of ['first', 'second']) {
        door.state.fileTombstonesReceived.length = 0;
        await door.sync();
        assert.deepEqual([...sent()].sort(), ['own-0', 'own-1', 'own-2'], `the ${cycle} cycle does not offer every deletion`);
      }
    });

    it('the deletions behind the bound are offered in the next cycle', async () => {
      door.configure({ direction: 'both' });
      const all = BOUND * PAGE + 3;
      for (let from = 0, rows = ownRows(all); from < all; from += 10_000) await door.coll(S, 'file_tombstones').insertMany(rows.slice(from, from + 10_000), { ordered: false });
      // The member takes each page without storing it: what it does with a deletion is not what this case is about, and this many would take minutes.
      door.state.fileTombstonePost = (req, res) => { res.json({ applied: req.body.tombstones.length }); };
      await door.sync();
      assert.equal(door.state.fileTombstonePosts.length, BOUND, 'control: the first cycle does not stop at the bound');
      assert.ok(!sent().has(`own-${all - 1}`), 'control: the first cycle already sent the last deletion');
      door.state.fileTombstonesReceived.length = 0;
      await door.sync();
      assert.deepEqual([...sent()].sort(), [`own-${all - 3}`, `own-${all - 2}`, `own-${all - 1}`], 'the second cycle does not go on where the first one stopped');
      assert.equal(door.member().lastFileTombstoneAckedAt?.[S], at(all - 1));
    });
  });
});
