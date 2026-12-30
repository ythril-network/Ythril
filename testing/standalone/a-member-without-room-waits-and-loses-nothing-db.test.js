/**
 * Two members sync a space one of them has no room for: what does not fit waits, nothing is lost, deletions still arrive, and no failure is told (Q-982).
 *
 * ## What it prevents
 *
 * A page that a member refuses for want of room could be read as any other refusal. Then the member is counted as failing and shown as unreachable for a
 * space its operator has to make room in, or the mark moves past records that were never stored and they are lost without a word. And a space at its
 * limit that refused deletions as well could never get room again through sync.
 *
 * ## What it holds, with this instance on either side
 *
 * - A page or a file that does not fit is not stored, in part or whole. Its mark stays, the cycle is `partial`, no failure is counted, and the log names the
 *   space. Once there is room the next cycle brings it.
 * - Deletions arrive all the same, and the network's other spaces are exchanged as ever, a full re-read of one of them included.
 * - A member that answers `507 storage_exceeded` is waited for, for a file too: after one only files of at most half its size are sent in that cycle, so a
 *   large file costs no more than twice its bytes and keeps no small one back.
 * - A member that sends a page is told that there is no room, and never how much is stored here.
 * - A full member says so beside its Merkle root, and a difference with it is no possible loss.
 *
 * ## How it is driven
 *
 * `openPullDoor`: the real engine and the real sync routes on this side, a scripted member on the other. A case that expects something not to arrive looks at
 * the other space in the same cycle, where it has to.
 *
 * Run: node --test testing/standalone/a-member-without-room-waits-and-loses-nothing-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { build, ADMIN_TOKEN } from './_push-door.mjs';
import { openPullDoor, PEER, PEER_AUTHOR } from './_pull-door.mjs';
import { clearPositionMarks, positionedTombstone, readMark, seedRows } from './_b81b-positions.mjs';
import { logLinesDuring } from './_log-lines.mjs';
import { fakeRes } from './_vote-round-instance.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();

const FULL = 'roomfull', FREE = 'roomfree';
const GiB = 1024 ** 3;
const ONE_BYTE = 1 / GiB;
/** What a member without room answers a page or a file with. */
const NO_ROOM = { error: 'Space \'roomfull\' is at its storage limit.', code: 'storage_exceeded', storageExceeded: true, limit: 'space' };

describe('a member without room waits and loses nothing', { skip, timeout: 300_000 }, () => {
  let door, engine, syncCyclesTotal, reread;
  before(async () => {
    const meta = { suppressEmbeddings: true };
    door = await openPullDoor({ suite: 'no_room', spaces: [FULL, FREE], type: 'club', direction: 'both', files: true, meta: { [FULL]: meta, [FREE]: meta } });
    engine = await import('../../server/dist/sync/engine.js');
    reread = await import('../../server/dist/sync/full-reread.js');
    ({ syncCyclesTotal } = await import('../../server/dist/metrics/registry.js'));
  });
  after(async () => { await door?.close(); });
  beforeEach(async () => {
    await door.reset();
    clearPositionMarks(door);
    door.member().consecutiveFailures = 0;
    delete door.member().fullRereadState;
    door.config().networks.find(n => n.id === door.NET).merkle = false;
    // A generous limit first: the space's size is then known before a case takes its room away.
    limit(1);
    door.state.family = (req, res, family) => door.serveFamily(req, res, family);
  });

  const limit = (gib) => { const space = door.config().spaces.find(s => s.id === FULL); if (gib === undefined) delete space.maxGiB; else space.maxGiB = gib; };
  const statusCount = async (status) => (await syncCyclesTotal.get()).values
    .filter(v => v.labels.network === door.NET && v.labels.status === status).reduce((n, v) => n + v.value, 0);

  /** One cycle of the network: how it was counted, and what the log said. */
  async function cycle() {
    const partial = await statusCount('partial'), failed = await statusCount('failed');
    const { lines } = await logLinesDuring(async () => { await engine.runSyncForNetwork(door.NET); await door.settled(); });
    return { partial: await statusCount('partial') - partial, failed: await statusCount('failed') - failed, failures: door.member().consecutiveFailures ?? 0, lines };
  }
  const WAITED = { partial: 1, failed: 0, failures: 0 };
  const WENT_WELL = { partial: 0, failed: 0, failures: 0 };
  function assertCounted({ partial, failed, failures, lines }, wanted) {
    assert.deepEqual({ partial, failed, failures }, wanted, lines.join('\n'));
    if (wanted === WAITED) assert.ok(lines.some(l => l.includes(FULL) && /storage limit/.test(l)), `no line names the space and its limit:\n${lines.join('\n')}`);
  }
  const stored = async (space) => (await door.coll(space, 'facts').find({}).toArray()).map(f => f._id).sort();
  const theirs = (space, id, seq, more = {}) => build.fact(space, id, seq, { author: PEER_AUTHOR, ...more });
  const ours = (space, id, seq, more = {}) => build.fact(space, id, seq, { author: { instanceId: door.instanceId, instanceLabel: 'Receiver' }, ...more });

  describe('while this instance has no room', () => {
    it('a page is not stored, a deletion is, the other space goes on, and the page comes once there is room', async () => {
      await door.seedPeerRecords(FULL, 'facts', [theirs(FULL, 'doomed', 3)]);
      assertCounted(await cycle(), WENT_WELL);
      assert.deepEqual(await stored(FULL), ['doomed'], 'control: nothing arrives in this space at all');
      const mark = readMark(door, 'received', FULL);

      limit(ONE_BYTE);
      await door.seedPeer(FULL, [build.tombstone(FULL, 'doomed', 'fact', 4, { instanceId: PEER })]);
      await door.seedPeerRecords(FULL, 'facts', [theirs(FULL, 'late', 5), theirs(FULL, 'later', 6)]);
      await door.seedPeerRecords(FREE, 'facts', [theirs(FREE, 'beside', 5)]);
      assertCounted(await cycle(), WAITED);
      assert.deepEqual(await stored(FREE), ['beside'], 'the other space was not exchanged');
      assert.deepEqual(await stored(FULL), [], 'the deletion did not arrive, or a page without room was stored');
      assert.equal(readMark(door, 'received', FULL), mark, 'the mark moved past records that are not stored');

      limit();
      assertCounted(await cycle(), WENT_WELL);
      assert.deepEqual(await stored(FULL), ['late', 'later']);
    });

    it('a file is not asked for, and comes once there is room', async () => {
      const bytes = Buffer.from('what the film shows');
      door.seedPeerFile(FULL, 'film.bin', bytes);
      door.seedPeerFile(FREE, 'beside.bin', bytes);
      limit(ONE_BYTE);
      assertCounted(await cycle(), WAITED);
      assert.ok(door.localFileExists(FREE, 'beside.bin'), 'the file of the other space did not arrive');
      assert.deepEqual([door.localFileExists(FULL, 'film.bin'), door.state.fileDownloads.filter(d => d.path === 'film.bin').length], [false, 0], 'stored, times asked for');
      limit();
      assertCounted(await cycle(), WENT_WELL);
      assert.ok(door.localFileExists(FULL, 'film.bin'));
    });

    it('a page a member sends is answered 507 and taken once there is room, and a deletion it sends is applied', async () => {
      const send = (body, route = '/batch-upsert') => door.push(route, body, { spaceId: FULL, networkId: door.NET });
      // Written by the member that sends: it may delete nothing of another author.
      assert.equal((await send({ facts: [build.fact(FULL, 'doomed', 3)] })).code, 200);
      limit(ONE_BYTE);
      const late = { facts: [build.fact(FULL, 'late', 5)] };
      const refused = await send(late);
      assert.deepEqual([refused.code, refused.body?.code], [507, 'storage_exceeded'], JSON.stringify(refused.body));
      assert.deepEqual([refused.body.limit, /\d/.test(JSON.stringify(refused.body))], ['space', false], `a member is told how much is stored here: ${JSON.stringify(refused.body)}`);
      assert.equal((await send({ tombstones: [build.tombstone(FULL, 'doomed', 'fact', 4)] }, '/tombstones')).code, 200);
      assert.deepEqual(await stored(FULL), []);
      limit();
      assert.equal((await send(late)).code, 200);
      assert.deepEqual(await stored(FULL), ['late']);
    });

    it('it says so beside its root for as long as something waits', async () => {
      const root = async () => {
        const res = fakeRes();
        await door.handler('get', '/merkle')({ query: { spaceId: FULL }, params: {}, headers: {}, authToken: ADMIN_TOKEN, get: () => undefined }, res);
        return [res.code, res.body?.heldForRoom === true];
      };
      await door.seedPeerRecords(FULL, 'facts', [theirs(FULL, 'late', 5)]);
      limit(ONE_BYTE);
      await cycle();
      assert.deepEqual(await root(), [200, true]);
      limit();
      await cycle();
      assert.deepEqual(await stored(FULL), ['late']);
      assert.deepEqual(await root(), [200, false]);
    });

    it('it does not keep the turn for a full re-read from the other space', async () => {
      await door.seedPeerRecords(FULL, 'facts', [theirs(FULL, 'late', 5)]);
      limit(ONE_BYTE);
      reread.requestFullReread(door.NET, [FULL, FREE]);
      assert.equal(reread.fullRereadStateOf(door.NET, PEER, FREE), 'owed');
      // One space begins in a cycle: the full one in the first, so the other has to get its turn in the second.
      for (let i = 0; i < 3; i++) await cycle();
      assert.equal(reread.fullRereadStateOf(door.NET, PEER, FREE), undefined, 'the re-read of the other space waits for the full one');
      assert.notEqual(reread.fullRereadStateOf(door.NET, PEER, FULL), undefined, 'the re-read of the full space ended with a page that is not stored');
    });
  });

  describe('while the member has no room', () => {
    it('it is sent its deletions, the page waits, and is sent again', async () => {
      await door.push('/batch-upsert', { facts: [ours(FULL, 'waits', 3)] }, { spaceId: FULL, networkId: door.NET, token: ADMIN_TOKEN });
      // As a local delete leaves it: only what was deleted here is sent on.
      await seedRows(door, FULL, 'tombstones', [positionedTombstone(FULL, 'gone', 'fact', 4, { instanceId: door.instanceId, issuedHere: true })]);
      const mark = readMark(door, 'pushed', FULL);
      door.state.batchUpsert = (key) => (key === 'facts' ? { status: 507, body: NO_ROOM } : undefined);
      assertCounted(await cycle(), WAITED);
      assert.ok(door.state.batchRequests.some(b => b.ids.includes('waits')), 'control: the page was never offered');
      assert.ok(door.state.received.some(t => t._id === 'gone'), 'the deletion was not sent');
      assert.equal(readMark(door, 'pushed', FULL), mark, 'the mark moved past a page the member did not take');
      door.state.batchUpsert = null;
      assertCounted(await cycle(), WENT_WELL);
      assert.ok(door.state.pushedRecords.some(r => r._id === 'waits'));
    });

    it('a file it has no room for is no failure, only much smaller ones are sent after it, and all come once there is room', async () => {
      const LARGE = ['one.bin', 'two.bin', 'three.bin'];
      for (const name of LARGE) door.writeLocalFile(FULL, name, Buffer.from(`the bytes of ${name}`));
      door.writeLocalFile(FULL, 'tiny.bin', Buffer.from('tiny'));
      door.state.fileUpload = (info, res) => { if (info.path === 'tiny.bin') return false; res.status(507).json(NO_ROOM); return true; };
      assertCounted(await cycle(), WAITED);
      const sent = door.state.fileUploads.map(u => u.path);
      assert.equal(sent.filter(p => LARGE.includes(p)).length, 1, `bytes were sent to a member that had just said it has no room for as many: ${sent}`);
      assert.ok(sent.includes('tiny.bin'), 'one large file keeps the small ones back');
      door.state.fileUpload = null;
      assertCounted(await cycle(), WENT_WELL);
      assert.deepEqual(new Set(door.state.fileUploads.map(u => u.path)), new Set([...LARGE, 'tiny.bin']));
    });

    it('a difference between the roots is a possible loss only while it does not say that it waits for room', async () => {
      const divergence = async (more) => {
        door.config().networks.find(n => n.id === door.NET).merkle = true;
        door.state.merkle = (req, res) => { res.json({ root: 'another-root', leafCount: 3, ...more }); };
        const { lines, failures } = await cycle();
        return { failures, said: lines.some(l => l.includes('MERKLE_DIVERGENCE')) };
      };
      assert.deepEqual(await divergence({ heldForRoom: true }), { failures: 0, said: false });
      assert.deepEqual(await divergence({}), { failures: 0, said: true }, 'control: a difference is never told');
    });
  });
});
