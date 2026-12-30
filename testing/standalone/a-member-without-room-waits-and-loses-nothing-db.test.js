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
 *   space. Once there is room the next cycle brings it. A file that lies here already as a copy beside something else at its path does not wait.
 * - Deletions arrive all the same, those of files too, and what waited for their room follows. The network's other spaces are exchanged as ever, a full
 *   re-read of one of them included.
 * - A member that answers `507 storage_exceeded` is waited for, for a file too: after one only files of at most half its size are sent in that cycle, so a
 *   large file costs no more than twice its bytes and keeps no small one back.
 * - A member that sends a page is told that there is no room, and never how much is stored here. A page of records that are as long as those they replace
 *   is taken by a full space, or a member that corrects a record would be held for ever. One that is refused holds up no other page of the space.
 * - A full member says so beside its Merkle root, for a page it refused as for one it did not fetch, and a difference with it is no possible loss.
 * - The cycle lists the space with the side that is full, or with both, and names the families that wait, the repair read of the file records among them. Its
 *   event names the space once and is not raised again in each cycle in which nothing else is new.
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
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { build, peerToken, ADMIN_TOKEN } from './_push-door.mjs';
import { openPullDoor, PEER, PEER_AUTHOR } from './_pull-door.mjs';
import { clearPositionMarks, positionedTombstone, readMark, seedRows } from './_b81b-positions.mjs';
import { logLinesDuring } from './_log-lines.mjs';
import { fakeRes } from './_vote-round-instance.mjs';
import { captureWebhooks } from './_webhook-capture.mjs';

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
    delete door.member().fileMetaRereadAt;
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
  /** What the member sends to this instance. */
  const send = (body, route = '/batch-upsert') => door.push(route, body, { spaceId: FULL, networkId: door.NET });
  /** A record of ours that the next cycle offers to the member. */
  const offerOurs = () => door.push('/batch-upsert', { facts: [ours(FULL, 'waits', 3)] }, { spaceId: FULL, networkId: door.NET, token: ADMIN_TOKEN });
  const noRoomForFacts = (key) => (key === 'facts' ? { status: 507, body: NO_ROOM } : undefined);
  /** Why the full space is listed as held in the network's newest cycle: the side that is full, and the families that wait. */
  const heldAs = async () => {
    const [row] = await door.mongo.col('_sync_history').find({ networkId: door.NET }).sort({ triggeredAt: -1, completedAt: -1 }).limit(1).toArray();
    return (row.held ?? []).filter(h => h.spaceId === FULL)
      .map(h => `${/^no room here/.test(h.reason) ? 'here' : /^the member has no room/.test(h.reason) ? 'there' : h.reason}: ${(h.families ?? []).join(', ')}`).sort();
  };
  /** What a member asks for beside its own root: does something wait for room here? */
  const saysItWaits = async () => {
    const res = fakeRes();
    await door.handler('get', '/merkle')({ query: { spaceId: FULL }, params: {}, headers: {}, authToken: ADMIN_TOKEN, get: () => undefined }, res);
    assert.equal(res.code, 200);
    return res.body?.heldForRoom === true;
  };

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
      assert.deepEqual(await heldAs(), ['here: facts']);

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

    it('a file that is kept here as a copy, because a folder stands at its path, waits for nothing', async () => {
      fs.mkdirSync(path.join(door.localFilesRoot(FULL), 'album'), { recursive: true });
      door.seedPeerFile(FULL, 'album', Buffer.from('a file with the name of a folder'));
      assertCounted(await cycle(), WENT_WELL);
      assert.equal((await door.coll(FULL, 'conflicts').find({ originalPath: 'album' }).toArray()).length, 1, 'fixture: the file was not kept as a copy');
      limit(ONE_BYTE);
      assertCounted(await cycle(), WENT_WELL);
      assert.deepEqual(await heldAs(), []);
    });

    it('a deletion of a file is taken, fetched or sent, and the file that waited for its room follows', async () => {
      const { measureSpaceFigure } = await import('../../server/dist/spaces/space-figure.js');
      const { storedWithoutAsking } = await import('../../server/dist/quota/space-room.js');
      const large = Buffer.alloc(64 * 1024, 'a'), next = Buffer.alloc(32 * 1024, 'b');
      const deletionOf = (spaceId, file) => ({ _id: `ft-${file}`, spaceId, path: file, deletedAt: new Date().toISOString(), issuer: PEER, rowSeq: 4 });
      const ways = {
        fetched: async (file) => {
          const deletion = deletionOf(door.peerSide(FULL), file);
          await door.seedPeerFileTombstones(FULL, [{ ...deletion, positionAt: deletion.deletedAt }]);
        },
        sent: async (file) => {
          const answer = await door.push('/file-tombstones', { spaceId: FULL, tombstones: [deletionOf(FULL, file)] }, { spaceId: FULL, networkId: door.NET, token: peerToken(PEER) });
          assert.deepEqual([answer.code, answer.body?.applied], [200, 1], `a deletion was refused: ${JSON.stringify(answer.body)}`);
        },
      };
      for (const [way, deletion] of Object.entries(ways)) {
        const gone = `gone-${way}.bin`, waits = `waits-${way}.bin`;
        const areHere = () => [gone, waits].map(file => door.localFileExists(FULL, file));
        door.writeLocalFile(FULL, gone, large);
        await door.coll(FULL, 'files').insertOne(build.filemeta(FULL, gone, 3, { author: PEER_AUTHOR, sizeBytes: large.length }));
        const { files, brain } = await measureSpaceFigure(FULL);
        limit((files + brain - 8 * 1024) / GiB);   // not even a deletion's own record fits
        storedWithoutAsking(FULL);   // the large file passed no door, so a figure from before it is not to decide
        door.seedPeerFile(FULL, waits, next);
        assertCounted(await cycle(), WAITED);
        assert.deepEqual(areHere(), [true, false], `fixture: ${way}`);

        await deletion(gone);
        // The figure is measured again behind the first refusal, so the file comes a cycle or two after the deletion.
        for (let n = 0; n < 3 && !door.localFileExists(FULL, waits); n++) await cycle();
        assert.deepEqual(areHere(), [false, true], way);
      }
    });

    it('a page a member sends is answered 507 and taken once there is room, and a deletion it sends is applied', async () => {
      // Written by the member that sends: it may delete nothing of another author.
      assert.equal((await send({ facts: [build.fact(FULL, 'doomed', 3)] })).code, 200);
      limit(ONE_BYTE);
      const late = { facts: [build.fact(FULL, 'late', 5)] };
      const refused = await send(late);
      assert.deepEqual([refused.code, refused.body?.code], [507, 'storage_exceeded'], JSON.stringify(refused.body));
      assert.deepEqual([refused.body.limit, /\d/.test(JSON.stringify(refused.body))], ['space', false], `a member is told how much is stored here: ${JSON.stringify(refused.body)}`);
      assert.equal((await send({ tombstones: [build.tombstone(FULL, 'doomed', 'fact', 4)] }, '/tombstones')).code, 200);
      assert.deepEqual(await stored(FULL), []);
      assert.equal(await saysItWaits(), true, 'a page that was sent here and refused is not told beside the root');
      limit();
      assert.equal((await send(late)).code, 200);
      assert.deepEqual(await stored(FULL), ['late']);
      assert.equal(await saysItWaits(), false);
    });

    it('a record that is as long as the one it replaces is taken, and a longer one is not', async () => {
      const says = async () => (await door.coll(FULL, 'facts').findOne({ _id: 'kept' })).fact;
      assert.equal((await send({ facts: [build.fact(FULL, 'kept', 3, { fact: 'said before' })] })).code, 200);
      limit(ONE_BYTE);
      const same = await send({ facts: [build.fact(FULL, 'kept', 5, { fact: 'said after.' })] });
      assert.equal(same.code, 200, JSON.stringify(same.body));
      assert.equal(await says(), 'said after.');
      const longer = { facts: [build.fact(FULL, 'kept', 7, { fact: 'said at greater length' })] };
      assert.equal((await send(longer)).code, 507);
      assert.equal(await says(), 'said after.');
      // Only the member's own next try takes back that its page waits.
      limit();
      assert.equal((await send(longer)).code, 200);
      assert.equal(await says(), 'said at greater length');
    });

    /** Another text of the chrono entry that stands here at version 3. One of the two is set aside, so one more record is stored. */
    const otherText = (description = '') => ({ chrono: [build.chrono(FULL, 'told-twice', 3, { title: 'told otherwise', description })] });
    const chronoRows = () => door.coll(FULL, 'chrono').countDocuments({});

    it('a page that sets a copy of a chrono entry aside and finds no room stores nothing, and gives its turn to the next page', async () => {
      assert.equal((await send({ chrono: [build.chrono(FULL, 'told-twice', 3)] })).code, 200);
      limit(ONE_BYTE);
      assert.equal((await send(otherText())).code, 507);
      assert.equal(await chronoRows(), 1, 'a copy was set aside for which there was no room');
      limit();
      // A page that waits for its turn in vain is refused with another answer.
      const next = await send(otherText());
      assert.equal(next.code, 200, `the page that was refused kept its turn: ${JSON.stringify(next.body)}`);
      assert.equal(await chronoRows(), 2);
    });

    it('a page that is planned again in its turn asks for its room once', async () => {
      const long = 64 * 1024;
      assert.equal((await send({ chrono: [build.chrono(FULL, 'told-twice', 3)] })).code, 200);
      // An entry holds its text twice, as it was sent and as a search reads it: this is room for one such page and a half.
      limit(3 * long / GiB);
      const answer = await send(otherText('x'.repeat(long)));
      assert.equal(answer.code, 200, `room for one and a half pages is not enough for one: ${JSON.stringify(answer.body)}`);
      assert.equal(await chronoRows(), 2);
    });

    it('it says so beside its root for as long as something waits', async () => {
      await door.seedPeerRecords(FULL, 'facts', [theirs(FULL, 'late', 5)]);
      limit(ONE_BYTE);
      await cycle();
      assert.equal(await saysItWaits(), true);
      limit();
      await cycle();
      assert.deepEqual(await stored(FULL), ['late']);
      assert.equal(await saysItWaits(), false);
    });

    it('a file that a member sent and that was refused waits until a list without a hole, asked for after that, says that it is here', async () => {
      const { notePushedFile } = await import('../../server/dist/sync/waits-for-room.js');
      const refuse = () => notePushedFile(FULL, PEER, 1_000, true);
      /** One cycle in which the member lists no file, and `unreadable` as what it could not read. */
      const cycleWithList = async (unreadable, meanwhile = () => {}) => {
        door.state.manifest = (req, res) => { meanwhile(); res.json({ manifest: [], unreadable, unreadableTruncated: false, spaceId: String(req.query.spaceId) }); };
        assertCounted(await cycle(), WENT_WELL);
      };
      refuse();
      await cycleWithList(['cannot-be-read.bin']);
      assert.equal(await saysItWaits(), true, 'the member could not read one of its files, and that may be the one');
      await cycleWithList([], refuse);
      assert.equal(await saysItWaits(), true, 'it was refused after the member was asked for its list');
      await cycleWithList([]);
      assert.equal(await saysItWaits(), false);
    });

    it('a file that a member sent and that was refused waits also while its bytes lie here and the member gives no record of them, until it does', async () => {
      const { notePushedFile } = await import('../../server/dist/sync/waits-for-room.js');
      const bytes = Buffer.from('what an earlier arrival left without a record');
      door.seedPeerFile(FULL, 'half-here.bin', bytes);
      door.writeLocalFile(FULL, 'half-here.bin', bytes);
      notePushedFile(FULL, PEER, bytes.length, true);
      door.state.record = (_req, res) => res.status(503).json({ error: 'not now' });
      await cycle();
      assert.ok(door.localFileExists(FULL, 'half-here.bin'), 'the bytes were removed');
      assert.equal(await saysItWaits(), true, 'the member listed the file, and it has no record here');
      door.state.record = (_req, res) => res.json(build.filemeta(FULL, 'half-here.bin', 5,
        { author: PEER_AUTHOR, sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }));
      assertCounted(await cycle(), WENT_WELL);
      assert.equal(await door.coll(FULL, 'files').countDocuments({ _id: 'half-here.bin' }), 1, 'fixture: the record did not come');
      assert.equal(await saysItWaits(), false);
    });

    it('the repair read of the file records waits like every other page, and is told', async () => {
      await door.seedPeerRecords(FULL, 'filemeta', [build.filemeta(FULL, 'lost.md', 5, { author: PEER_AUTHOR, sizeBytes: 11, sha256: 'a'.repeat(64) })]);
      assertCounted(await cycle(), WENT_WELL);
      // Behind the mark of the ordinary pull now: only the repair read brings it again.
      assert.equal((await door.coll(FULL, 'files').deleteOne({ _id: 'lost.md' })).deletedCount, 1, 'fixture: the record did not arrive');
      door.member().fileMetaRereadAt = { [FULL]: '1:0' };
      limit(ONE_BYTE);
      assertCounted(await cycle(), WAITED);
      assert.deepEqual(await heldAs(), ['here: filemeta']);
      limit();
      assertCounted(await cycle(), WENT_WELL);
      assert.equal(await door.coll(FULL, 'files').countDocuments({ _id: 'lost.md' }), 1);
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
      await offerOurs();
      // As a local delete leaves it: only what was deleted here is sent on.
      await seedRows(door, FULL, 'tombstones', [positionedTombstone(FULL, 'gone', 'fact', 4, { instanceId: door.instanceId, issuedHere: true })]);
      const mark = readMark(door, 'pushed', FULL);
      door.state.batchUpsert = noRoomForFacts;
      assertCounted(await cycle(), WAITED);
      assert.ok(door.state.batchRequests.some(b => b.ids.includes('waits')), 'control: the page was never offered');
      assert.ok(door.state.received.some(t => t._id === 'gone'), 'the deletion was not sent');
      assert.equal(readMark(door, 'pushed', FULL), mark, 'the mark moved past a page the member did not take');
      assert.deepEqual(await heldAs(), ['there: facts']);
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

    it('a difference between the roots is a possible loss only while nothing is known to wait for room, on either side', async () => {
      const divergence = async (more) => {
        door.config().networks.find(n => n.id === door.NET).merkle = true;
        door.state.merkle = (req, res) => { res.json({ root: 'another-root', leafCount: 3, ...more }); };
        const { lines, failures } = await cycle();
        // Of the full space only: the other one differs too, has nothing that waits, and is rightly told.
        return { failures, said: lines.some(l => l.includes('MERKLE_DIVERGENCE') && l.includes(FULL)) };
      };
      const quiet = { failures: 0, said: false }, told = { failures: 0, said: true };
      assert.deepEqual(await divergence({ heldForRoom: true }), quiet);
      assert.deepEqual(await divergence({}), told, 'control: a difference is never told');
      // A member that does not say it: an older one, or one that has not heard yet what waits here.
      await offerOurs();
      door.state.batchUpsert = noRoomForFacts;
      assert.deepEqual(await divergence({}), quiet, 'what the member refused for room is told as lost');
      door.state.batchUpsert = null;
      assert.deepEqual(await divergence({}), told);
      await door.seedPeerRecords(FULL, 'facts', [theirs(FULL, 'late', 5)]);
      limit(ONE_BYTE);
      assert.deepEqual(await divergence({}), quiet, 'what waits here is told as lost');
    });
  });

  it('while neither side has room the space is listed with both, and the event of the cycle names it once and is not raised again', async () => {
    const rig = await captureWebhooks({ dispatcher: await import('../../server/dist/webhooks/dispatcher.js'), store: await import('../../server/dist/webhooks/store.js') });
    try {
      /** One cycle, and the events it raised about the network. */
      const eventsOf = async (wanted) => {
        const before = rig.bodies.length;
        assertCounted(await cycle(), wanted);
        await rig.settle(FREE);
        return rig.bodies.slice(before).filter(b => b.event.startsWith('sync.cycle.'));
      };
      await eventsOf(WENT_WELL);
      await offerOurs();
      door.state.batchUpsert = noRoomForFacts;
      await door.seedPeerRecords(FULL, 'facts', [theirs(FULL, 'late', 5)]);
      limit(ONE_BYTE);
      const events = await eventsOf(WAITED);
      assert.deepEqual(await heldAs(), ['here: facts', 'there: facts']);
      assert.deepEqual(events.map(e => [e.event, e.entry.held]), [['sync.cycle.partial', [{ spaceId: FULL, members: [PEER] }]]]);
      assert.deepEqual(await eventsOf(WAITED), [], 'the event is raised in every cycle for as long as the space is full');
    } finally { await rig.stop(); }
  });
});
