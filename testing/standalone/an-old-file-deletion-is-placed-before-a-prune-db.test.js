/**
 * A file deletion stored before positions existed gets its place before the prune removes anything, and goes only once that place is acknowledged.
 *
 * ## The defect
 *
 * What a member is sent, and what it acknowledges, are places in the order of this instance's deletions. A deletion from before positions existed has
 * none until the start of the server gives it one, and the start passes a space over when the clock of its deletions is not read in time. The prune then
 * judged such a deletion by the date it was made. A newer deletion that the member acknowledged was enough to remove it, although it had been sent to
 * nobody: the member kept the file for good, and the next exchange of files brought it back.
 *
 * ## The rule
 *
 *  1. The prune gives such deletions a place first, also in a space where a member that is behind holds back every removal.
 *  2. One placed by a pass is not removed by that pass. It is sent like any other, and goes once its place is acknowledged, or in the next pass when
 *     there is nobody to send it to.
 *  3. A clock that is not read, or a write that fails, ends the pass for the space with nothing removed, and is said once.
 *
 * ## How the case is reached
 *
 * The clock of a space is read once per process, so a case about that read has a space of its own that nothing stamped in before. `_b81c-seed-fault.mjs`
 * fails exactly that read; everything else goes to the real database. The member is a second space of the same server, and what it is sent
 * arrives through the real door.
 *
 * Run: node --test testing/standalone/an-old-file-deletion-is-placed-before-a-prune-db.test.js   (requires a prior build of server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { build, peerToken } from './_push-door.mjs';
import { openPullDoor, PEER, PEER_AUTHOR } from './_pull-door.mjs';
import { toolDoor } from './_file-act-doors.mjs';
import { failWrites } from './_write-faults.mjs';
import { failTheSeedRead } from './_b81c-seed-fault.mjs';
import { pruneAt, sentThenAcknowledged } from './_position-hold.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();

const SPACES = ['sender', 'member', 'late', 'refused', 'blocked', 'alone', 'many', 'resend', 'resendmember'];
const FIELD = { field: 'positionAt' };
const LONG_AGO = '2026-09-01T00:00:00.000Z';

let door, tombs, prune, StoreTimeout;
const coll = (space, name) => door.coll(space, name);
const old = (space, id, extra = {}) => ({ _id: id, spaceId: space, path: `${id}.txt`, deletedAt: LONG_AGO, ...extra });
const storeOld = (space, ...ids) => coll(space, 'file_tombstones').insertMany(ids.map(id => old(space, id)));
const idsIn = async space => (await coll(space, 'file_tombstones').find({}).toArray()).map(t => t._id).sort();
const placeOf = async (space, id) => (await coll(space, 'file_tombstones').findOne({ _id: id }))?.positionAt;

async function seedFile(space, p, author) {
  const text = `bytes of ${space}/${p}`;
  door.writeLocalFile(space, p, text);
  await coll(space, 'files').insertOne(build.filemeta(space, p, 3, { sizeBytes: text.length, ...(author ? { author } : {}) }));
}
/** Hand the space `member` what `sender` serves now, through the door a member's push arrives at, as deletions of PEER's. */
async function sendTo(member, sender) {
  const rows = (await tombs.publishedFileTombstones(sender)).map(({ positionAt: _local, ...t }) => ({ ...t, spaceId: member, issuer: PEER }));
  const answer = await door.push('/file-tombstones', { spaceId: member, tombstones: rows }, { spaceId: member, token: peerToken(PEER) });
  assert.equal(answer.code, 200, `the member refused the page: ${JSON.stringify(answer.body)}`);
  return rows.map(t => t._id);
}
const walk = () => door.logsDuring(() => prune.pruneAllTombstones());
const about = (lines, space) => lines.filter(l => l.includes(`'${space}'`));
/** Run `fn` with no network and no member, so that nobody has to acknowledge anything. */
async function withNobodyToSendTo(fn) {
  const cfg = (await import('../../server/dist/config/loader.js')).getConfig();
  const { networks } = cfg;
  cfg.networks = [];
  try { return await fn(); } finally { cfg.networks = networks; }
}

describe('an old file deletion is placed before a prune', { skip }, () => {
  before(async () => {
    door = await openPullDoor({ suite: 'oldfiledeletion', spaces: SPACES, files: true, lateral: true });
    tombs = await import('../../server/dist/files/tombstones.js');
    prune = await import('../../server/dist/brain/tombstone-prune.js');
    ({ StoreTimeout } = await import('../../server/dist/db/write-timeout.js'));
  });
  after(async () => { await door?.close(); });

  it('the clock is not read at the start and a newer deletion is acknowledged: the prune keeps the old one, and the member still gets it', async () => {
    const S = 'sender';
    await seedFile('member', 'old.txt', PEER_AUTHOR);
    await storeOld(S, 'old');
    const { ensureQueryIndexes } = await import('../../server/dist/spaces/ensure-query-indexes.js');
    const restore = failTheSeedRead(door.mongo, S, { ...FIELD, error: new StoreTimeout('the read') });
    try { await door.logsDuring(() => ensureQueryIndexes()); } finally { restore(); }
    assert.equal(await placeOf(S, 'old'), undefined, 'fixture: the start gave the old deletion a place');

    await seedFile(S, 'new.txt');
    const { tool } = await toolDoor(S);
    assert.equal((await tool('delete_file', { path: 'new.txt' })).code, 200);
    const first = await sentThenAcknowledged(S);
    assert.deepEqual(first.sent, ['new.txt'], 'fixture: the old deletion was sent already');
    await sendTo('member', S);

    const removed = await pruneAt(S, first.upTo);
    await sendTo('member', S);
    assert.ok(!door.localFileExists('member', 'old.txt'), 'the prune removed a deletion that nobody was sent: the member keeps the file for good');
    assert.equal(removed, 1, 'the prune took something else than the one acknowledged deletion');
    assert.deepEqual(await idsIn(S), ['old']);

    const second = await sentThenAcknowledged(S);
    assert.equal(await pruneAt(S, second.upTo), 1);
    assert.deepEqual(await idsIn(S), [], 'an acknowledged old deletion stays for good');
  });

  for (const [space, what] of [['late', 'a clock that is not read'], ['refused', 'a place that cannot be written']]) {
    it(`${what}: nothing of the space is removed, it is said once, and the next pass that can goes on`, async () => {
      await storeOld(space, 'old');
      await coll(space, 'file_tombstones').insertOne(old(space, 'placed', { positionAt: LONG_AGO }));
      const faults = failWrites(Object.getPrototypeOf(door.mongo.col('x')), ['updateMany']);
      const seed = space === 'late' ? failTheSeedRead(door.mongo, space, { ...FIELD, error: new StoreTimeout('the read') }) : undefined;
      if (!seed) faults.fail('updateMany', `${space}_file_tombstones`, new Error('the write was refused'), { times: 2 });
      try {
        await withNobodyToSendTo(async () => {
          const passes = [await walk(), await walk()];
          assert.deepEqual(passes.map(p => about(p.lines, space).length), [1, 0], `not said once: ${passes.flatMap(p => p.lines).join(' | ')}`);
        });
        if (!seed) assert.equal(faults.fired('updateMany', `${space}_file_tombstones`), 2, 'fixture: the placing was not tried in both passes');
      } finally { seed?.(); faults.restore(); }
      assert.deepEqual(await idsIn(space), ['old', 'placed'], 'something was removed although the old deletion has no place');
      assert.equal(await placeOf(space, 'old'), undefined);

      // A pass does not wait again for a clock that was late; a member's request reads it.
      if (seed) await tombs.publishedFileTombstones(space);
      await withNobodyToSendTo(walk);
      assert.deepEqual(await idsIn(space), ['old'], 'the pass that could place it did not go on');
      assert.equal(typeof await placeOf(space, 'old'), 'string');
    });
  }

  it('a member that is behind holds back every removal, and the old deletion still gets its place and is sent', async () => {
    await storeOld('blocked', 'old');
    const { result } = await walk();
    assert.ok(Object.values(result.blocked).some(n => n > 0), `fixture: nothing held the prune back: ${JSON.stringify(result.blocked)}`);
    assert.deepEqual((await sentThenAcknowledged('blocked')).sent, ['old.txt']);
  });

  it('nobody to send it to: placed in one pass, gone in the next', async () => {
    await storeOld('alone', 'one', 'two');
    await withNobodyToSendTo(async () => {
      await walk();
      assert.deepEqual(await idsIn('alone'), ['one', 'two'], 'a pass removed what it had only just placed');
      await walk();
      assert.deepEqual(await idsIn('alone'), [], 'old deletions stay for good');
    });
  });

  it('more old deletions than belong at one position get several, so that an exchange can end each run and have it acknowledged', async () => {
    const many = 10_001;
    await storeOld('many', ...Array.from({ length: many }, (_, i) => `m${i}`));
    assert.equal(await tombs.positionLegacyFileTombstones('many'), many);
    const places = await coll('many', 'file_tombstones').distinct('positionAt');
    assert.equal(places.length, 2, 'all of them share one position, which no exchange of a larger number could get acknowledged');
    assert.equal(await coll('many', 'file_tombstones').countDocuments({ positionAt: { $exists: false } }), 0);
  });

  it('sent again to a member that has applied it: a file written there since stays, and so does a newer version of one it was sent', async () => {
    const [S, M] = ['resend', 'resendmember'];
    await coll(S, 'file_tombstones').insertMany([old(S, 'own'), old(S, 'newer', { rowSeq: 2 }), old(S, 'same', { rowSeq: 3 })]);
    const { instanceId, instanceLabel } = (await import('../../server/dist/config/loader.js')).getConfig();
    await seedFile(M, 'own.txt', { instanceId, instanceLabel });
    await seedFile(M, 'newer.txt', PEER_AUTHOR);
    await seedFile(M, 'same.txt', PEER_AUTHOR);
    assert.equal(await pruneAt(S, LONG_AGO), 0);
    assert.deepEqual((await sendTo(M, S)).sort(), ['newer', 'own', 'same']);
    assert.ok(door.localFileExists(M, 'own.txt'), 'a file the member wrote itself is gone');
    assert.ok(door.localFileExists(M, 'newer.txt'), 'a newer version of the file is gone');
    assert.ok(!door.localFileExists(M, 'same.txt'), 'control: the version the deletion names is still there, so the page did nothing');
  });
});
