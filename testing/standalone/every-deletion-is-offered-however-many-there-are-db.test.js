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
 *  5. **A place belongs to one space of the member.** Two networks can join one space here to two spaces of one member, and each of them is offered, and
 *     read, every deletion.
 *  6. **A push goes on only while the member's confirmation stands.** Without it the leg begins at the start: a confirmation given behind the kept place
 *     would count for the deletions before it too, and the prune takes what every member has confirmed.
 *
 * Run: a Mongo the harness accepts, then node --test testing/standalone/every-deletion-is-offered-however-many-there-are-db.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { build } from './_push-door.mjs';
import { openPullDoor, PEER, PEER_AUTHOR, peerSide } from './_pull-door.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();

const S = 'manygone';
/** Another space of the same member, which a second network joins to the same space here. */
const OTHER = 'manygone-other';
const SECOND_NET = 'manygone-second-net';
const PAGE = 500;

let door, BOUND, forgetMemberMarks;

describe('every file deletion is offered to a member, however many there are', { skip }, () => {
  before(async () => {
    // The member's side of the other space is there from the start, so that its routes answer as they do for the first one.
    door = await openPullDoor({ suite: 'manygone', spaces: [S], extraSpaces: [peerSide(OTHER)], files: true });
    ({ MAX_TRANSFER_PAGES: BOUND } = await import('../../server/dist/sync/watermark.js'));
    ({ forgetMemberMarks } = await import('../../server/dist/sync/receive-marks.js'));
  });
  after(async () => { await door?.close(); });

  const network = () => door.config().networks.find(n => n.id !== SECOND_NET && n.members.some(m => m.instanceId === PEER));
  /** Join the other space of the member to the same space here, for the running case. */
  function joinTheOther(t) {
    const cfg = door.config();
    cfg.networks.push({ ...structuredClone(network()), id: SECOND_NET, label: 'Second network', spaceMap: { [OTHER]: S } });
    t.after(() => { cfg.networks = cfg.networks.filter(n => n.id !== SECOND_NET); });
  }

  describe('the pull', () => {
    beforeEach(async () => { await door.reset(); });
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
    const last = () => ({ _id: 'last', spaceId: peerSide(S), path: LAST_PATH, deletedAt: '2026-08-01T00:00:00.000Z', issuer: PEER });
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

    it('two spaces of one member are read each from its own place', async (t) => {
      joinTheOther(t);
      serve();
      const paged = door.state.fileTombstoneGet;
      door.state.fileTombstoneGet = (req, res) => { if (req.query.spaceId === OTHER) res.json({ tombstones: [], nextCursor: null }); else paged(req, res); };
      const askedOf = (space) => door.state.fileTombstoneRequests.filter(r => r.spaceId === space).map(r => r.cursor);
      await door.sync();
      const start = askedOf(S)[0];
      assert.equal(askedOf(S).length, BOUND, 'control: the first cycle does not stop at the bound');
      assert.deepEqual(askedOf(OTHER), [start], 'the other space is not read from its start');
      door.state.fileTombstoneRequests.length = 0;
      await door.sync();
      assert.deepEqual(askedOf(S), [`page-${BOUND + 1}`], 'the second cycle does not go on where the first one stopped');
      assert.deepEqual(askedOf(OTHER), [start], 'the other space is not read from its start');
    });
  });

  describe('the push', () => {
    const at = (i) => new Date(Date.UTC(2026, 7, 1, 0, 0, 0, i)).toISOString();
    const ownRows = (n) => Array.from({ length: n }, (_, i) => ({ _id: `own-${i}`, spaceId: S, path: `own/${i}.txt`, deletedAt: at(i), positionAt: at(i), rowSeq: 1, issuer: door.instanceId }));

    it('control: with fewer than the bound, every cycle offers all of them', async () => {
      await door.reset({ direction: 'both' });
      await door.coll(S, 'file_tombstones').insertMany(ownRows(3));
      for (const cycle of ['first', 'second']) {
        door.state.fileTombstonesReceived.length = 0;
        await door.sync();
        assert.deepEqual(door.state.fileTombstonesReceived.map(t => t._id).sort(), ['own-0', 'own-1', 'own-2'], `the ${cycle} cycle does not offer every deletion`);
      }
    });

    describe('of more than the bound', () => {
      /** How many deletions there are, and what the member was sent since the last look: the ids, by its space. */
      let all, sentTo;
      const confirmed = () => door.member().lastFileTombstoneAckedAt?.[S];

      // Stored once for the three cases: they write nothing to the deletions. Each begins where the one before left no place kept.
      before(async () => {
        await door.reset({ direction: 'both' });
        all = BOUND * PAGE + 3;
        for (let from = 0, rows = ownRows(all); from < all; from += 10_000) await door.coll(S, 'file_tombstones').insertMany(rows.slice(from, from + 10_000), { ordered: false });
      });

      /** One cycle. The member takes a page without storing it, for that many would take minutes; a page for which `refuses` answers yes, it fails. */
      async function cycle(refuses = () => false) {
        sentTo = { [S]: [], [OTHER]: [] };
        door.state.fileTombstonePost = (req, res) => {
          const sent = sentTo[req.body.spaceId];
          sent.push(...req.body.tombstones.map(t => t._id));
          if (refuses(req.body.spaceId, sent.length)) res.status(500).json({ error: 'the member failed this page' });
          else res.json({ applied: req.body.tombstones.length });
        };
        await door.sync();
      }
      const lastThree = () => [all - 3, all - 2, all - 1].map(i => `own-${i}`);

      it('the deletions behind the bound are offered in the next cycle', async () => {
        await cycle();
        assert.equal(sentTo[S].length, BOUND * PAGE, 'control: the first cycle does not stop at the bound');
        await cycle();
        assert.deepEqual(sentTo[S], lastThree(), 'the second cycle does not go on where the first one stopped');
        assert.equal(confirmed(), at(all - 1));
      });

      it('a member whose confirmation was forgotten is offered them from the first on, and confirms only what it was sent since', async () => {
        await cycle();
        assert.equal(sentTo[S].length, BOUND * PAGE, 'control: the first cycle does not stop at the bound');
        assert.ok(forgetMemberMarks(network(), PEER, S), 'control: there was no confirmation to forget');
        await cycle((_space, sent) => sent > PAGE);
        assert.equal(sentTo[S][0], 'own-0', 'the member is not offered the first deletion');
        assert.equal(confirmed(), at(PAGE - 1), 'the confirmation counts for deletions that the member was not sent since');
      });

      it('two spaces of one member are offered each every deletion', async (t) => {
        joinTheOther(t);
        const otherRefuses = (space) => space === OTHER;
        await cycle(otherRefuses);
        assert.equal(sentTo[S].length, BOUND * PAGE, 'control: the first cycle does not stop at the bound');
        assert.equal(sentTo[OTHER][0], 'own-0', 'the other space is not offered the first deletion');
        await cycle(otherRefuses);
        assert.deepEqual(sentTo[S], lastThree(), 'the second cycle does not go on where the first one stopped');
        assert.equal(sentTo[OTHER][0], 'own-0', 'the other space is not offered again what it refused');
      });
    });
  });
});
