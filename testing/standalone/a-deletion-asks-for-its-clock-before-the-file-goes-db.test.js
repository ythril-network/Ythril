/**
 * A deletion of a file asks for the clock of the space's deletions BEFORE anything is removed, and is refused when it cannot be read.
 *
 * ## The defect
 *
 * A deletion takes its place in the order peers read from that clock, and the clock's first read in a process asks the database for the
 * highest place given out. When the read failed, the deletion was stamped from the wall clock alone. With the wall clock behind a place a
 * member has passed, the member was never sent that deletion, and the file stayed there. When the read did not end, neither did the
 * deletion, and a publish that waited for it kept every other deletion and a wipe of the space behind it.
 *
 * ## The rule
 *
 *  1. An act that removes a file asks for the clock before its first irreversible step. The clock cannot be read: `503`, to be tried
 *     again, and nothing is removed or recorded. The same call repeated later does the whole deletion.
 *  2. A caller waits for the read only within its own time, whoever began it, and never while it holds the lock of the space's publishes.
 *  3. A page of deletions from a member asks before it reads the rows, and the settle of a left-over deletion before it looks at the disk:
 *     a file uploaded during the wait is seen, and stays. An instance that passes nothing on needs no clock and does not ask.
 *  4. Work in the background passes the space over for this time and goes on with the others. It waits for a space once, whichever of its two
 *     clocks was not read, the one of the deletions or the one of the records.
 *
 * ## How the case is reached
 *
 * The clock of a space is read once per process, so every case has a space of its own that nothing stamped in before. `_b81c-seed-fault.mjs`
 * fails or holds exactly that read; every other read and write goes to the real database.
 *
 * Run: node --test testing/standalone/a-deletion-asks-for-its-clock-before-the-file-goes-db.test.js   (requires a prior build of server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { MongoNetworkError, MongoServerError } from 'mongodb';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { build, peerToken } from './_push-door.mjs';
import { openPullDoor, PEER, PEER_AUTHOR } from './_pull-door.mjs';
import { fileDoor, toolDoor } from './_file-act-doors.mjs';
import { eventually, settleWithin, withWriteBound } from './_write-faults.mjs';
import { failTheSeedRead, holdTheSeedRead } from './_b81c-seed-fault.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();

const SPACES = ['held', 'behind', 'settlewipe', 'member', 'other', 'leaf', 'move', 'dir', 'resumed', 'upload', 'settleup', 'sweepslow', 'sweepfine', 'both', 'legacy', 'nolegacy'];
const FIELD = { field: 'positionAt' };
/** A caller's whole time in the cases that wait, and far above it: a caller still waiting then does not look at its own. */
const BOUND = { writeTimeoutMs: 1_000, holdDeadlineMs: 2_000 };
const WAIT_MS = 5_000;
const HOUR_MS = 3_600_000;
const LONG_AGO = '2026-09-01T00:00:00.000Z';

let door, tombs;
const down = () => new MongoNetworkError('connection reset');
const hashOf = text => createHash('sha256').update(text).digest('hex');
const coll = (space, name) => door.coll(space, name);
const deletionsOf = space => coll(space, 'file_tombstones').find({}).toArray();
const servedPaths = async (space, after) => (await tombs.publishedFileTombstones(space, after ? { after } : undefined)).map(t => t.path);

/** A file with its bytes and its row, as one that was uploaded here (or, with `extra.author`, written by a member). */
async function seedFile(space, p, extra = {}, text = `bytes of ${space}/${p}`) {
  door.writeLocalFile(space, p, text);
  await coll(space, 'files').replaceOne({ _id: p }, build.filemeta(space, p, 3, { sizeBytes: text.length, sha256: hashOf(text), ...extra }), { upsert: true });
}
/** What is left of the file at `p`: its bytes and its live row. */
const leftOf = async (space, p) => ({ bytes: door.localFileExists(space, p), row: (await coll(space, 'files').findOne({ _id: p, deletedAt: { $exists: false } })) !== null });
const WHOLE = { bytes: true, row: true };
const GONE = { bytes: false, row: false };

const wire = (space, p) => ({ _id: `t-${p}`, spaceId: space, path: p, deletedAt: '2026-09-01T00:00:05.000Z', issuer: PEER, rowSeq: 3 });
const deliver = (space, ...paths) => door.push('/file-tombstones', { spaceId: space, tombstones: paths.map(p => wire(space, p)) }, { spaceId: space, token: peerToken(PEER) });

async function call(space, name, args) {
  const { tool, answerOf } = await toolDoor(space);
  return answerOf(await tool(name, args));
}
const refusedForNow = (answer, what) => {
  assert.equal(answer.status, 503, `${what}: ${JSON.stringify(answer)}`);
  assert.equal(answer.retryable, true, `${what} does not say that it can be tried again: ${JSON.stringify(answer)}`);
};

describe('a deletion asks for its clock before the file goes', { skip }, () => {
  before(async () => {
    door = await openPullDoor({ suite: 'deletionclock', spaces: SPACES, files: true, lateral: true });
    tombs = await import('../../server/dist/files/tombstones.js');
  });
  after(async () => { await door?.close(); });

  it('a read that does not end: the deletion is refused within its own time, with the file still there, and goes through afterwards', async () => {
    const S = 'held';
    await seedFile(S, 'a.txt'); await seedFile(S, 'b.txt');
    await toolDoor(S);   // the first call loads the tools, which is no part of the time measured below
    const held = holdTheSeedRead(door.mongo, S, FIELD);
    let page, late;
    try {
      await withWriteBound(BOUND, async () => {
        page = tombs.publishedFileTombstones(S);   // a member's page began the read
        page.catch(() => {});
        assert.ok(await eventually(() => held.asked() > 0, WAIT_MS), 'fixture: the page did not begin the read');
        late = call(S, 'delete_file', { path: 'a.txt' });
        const waited = await settleWithin(late, WAIT_MS);
        assert.ok(waited.settled, `the deletion was still waiting ${waited.elapsedMs} ms after it began; its time was ${BOUND.holdDeadlineMs}`);
        assert.ok(waited.elapsedMs < BOUND.holdDeadlineMs, `it took ${waited.elapsedMs} ms of ${BOUND.holdDeadlineMs}`);
        refusedForNow(waited.value, 'the deletion');
        assert.deepEqual(await leftOf(S, 'a.txt'), WHOLE, 'something was removed by a refused deletion');
        assert.deepEqual(await deletionsOf(S), [], 'a refused deletion is on record');
      });
    } finally { held.end(); await page?.catch(() => {}); await late?.catch(() => {}); }

    for (const p of ['a.txt', 'b.txt']) {
      assert.equal((await call(S, 'delete_file', { path: p })).status, 200, `${p} after the read ended`);
      assert.deepEqual(await leftOf(S, p), GONE);
    }
    assert.deepEqual((await servedPaths(S)).sort(), ['a.txt', 'b.txt']);
    assert.equal(held.asked(), 1, 'the read was thrown away and begun again');
    await tombs.forgetFileTombstonesOf(S);
    assert.deepEqual(await deletionsOf(S), [], 'the wipe left a deletion');
  });

  it('a read that fails with the wall clock behind a place a member has passed: refused, and the repeat is sent to that member', async () => {
    const S = 'behind';
    await seedFile(S, 'e.txt');
    await door.coll(S, 'links').insertOne({ ...build.link(S, 'l1', 1_000), from: 'e.txt', fromKind: 'file', author: (await import('../../server/dist/config/author.js')).authorRef(), pos: 1_000, posAtSeq: 1_000 });
    const passed = new Date(Date.now() + HOUR_MS).toISOString();
    await coll(S, 'file_tombstones').insertOne({ _id: 'earlier', spaceId: S, path: 'earlier.txt', deletedAt: passed, positionAt: passed, origin: 'own' });
    const { subscribeLogLines } = await import('../../server/dist/util/log.js');
    const lines = [];
    const unsubscribe = subscribeLogLines(l => { lines.push(l); });
    // Not a failure of the whole store, so the line is this space's own.
    const restore = failTheSeedRead(door.mongo, S, { ...FIELD, error: new MongoServerError({ errmsg: 'internal: shard-7', code: 999_999 }) });
    try {
      for (let i = 0; i < 2; i++) refusedForNow(await call(S, 'delete_file', { path: 'e.txt' }), 'the deletion');
      const { rest } = await fileDoor(S);
      for (const [method, body] of [['DELETE', {}], ['PATCH', { destination: 'moved.txt' }]]) {
        const { code, body: said } = await rest(method, { path: 'e.txt' }, body);
        assert.deepEqual([code, said?.code, said?.retryable], [503, 'positions_seed_unavailable', true], `${method}: ${JSON.stringify(said)}`);
      }
      assert.equal(door.localFileExists(S, 'moved.txt'), false, 'a refused move made its destination');
      assert.deepEqual(await leftOf(S, 'e.txt'), WHOLE);
      assert.deepEqual((await deletionsOf(S)).map(t => t.path), ['earlier.txt'], 'a refused deletion is on record');
      const said = lines.filter(l => l.includes('File tombstone clock seed'));
      assert.equal(said.length, 1, `the refusals of one window are one line:\n${lines.join('\n')}`);
      assert.match(said[0], /'behind'.*shard-7.*refused/, 'the line, which is the only one with the cause, does not say it, or not what it stops');
    } finally { restore(); unsubscribe(); }

    assert.equal((await call(S, 'delete_file', { path: 'e.txt' })).status, 200);
    assert.deepEqual(await leftOf(S, 'e.txt'), GONE);
    assert.equal(await coll(S, 'links').countDocuments({ from: 'e.txt' }), 0, 'the repeat left the file\'s link');
    assert.deepEqual(await servedPaths(S, { at: passed, id: 'earlier' }), ['e.txt'], 'a member that passed the earlier place is not sent the deletion, or twice');
  });

  it('a left-over deletion waits for the clock without the lock of the publishes: a wipe goes through meanwhile, and nothing is lost', async () => {
    const S = 'settlewipe';
    const leftOver = id => ({ _id: id, spaceId: S, path: `${id}.txt`, deletedAt: LONG_AGO, writtenAt: LONG_AGO, settleAt: LONG_AGO, pending: true, issuer: 'me' });
    await coll(S, 'file_tombstones').insertOne(leftOver('gone'));
    const held = holdTheSeedRead(door.mongo, S, FIELD);
    let settling, wiping;
    try {
      await withWriteBound(BOUND, async () => {
        settling = tombs.settleStalePendingFileTombstones(S);
        settling.catch(() => {});
        assert.ok(await eventually(() => held.asked() > 0, WAIT_MS), 'fixture: the settle did not ask for the clock');
        wiping = tombs.forgetFileTombstonesOf(S);
        wiping.catch(() => {});
        const wiped = await settleWithin(wiping, WAIT_MS);
        assert.ok(wiped.settled && wiped.ok, `the wipe ${wiped.settled ? `failed: ${wiped.error}` : 'stood behind the settle'}`);
        assert.ok((await settleWithin(settling, WAIT_MS)).settled, 'the settle does not end within its time');

        await coll(S, 'file_tombstones').insertOne(leftOver('later'));
        settling = tombs.settleStalePendingFileTombstones(S);
        const refused = await settleWithin(settling, WAIT_MS);
        assert.ok(refused.settled && !refused.ok, 'a settle without the clock said that it was done');
        assert.deepEqual((await deletionsOf(S)).map(t => [t._id, t.pending]), [['later', true]], 'the left-over deletion did not wait');
      });
    } finally { held.end(); await settling?.catch(() => {}); await wiping?.catch(() => {}); }
    assert.equal((await tombs.settleStalePendingFileTombstones(S)).confirmed, 1);
    assert.deepEqual(await servedPaths(S), ['later.txt']);
  });

  it('a member\'s page is refused before a file goes, holds up no other space, and does its work when it is sent again', async () => {
    const S = 'member';
    await seedFile(S, 'm.txt', { author: PEER_AUTHOR });
    await seedFile('other', 'o.txt', { author: PEER_AUTHOR });
    const { subscribeLogLines } = await import('../../server/dist/util/log.js');
    const lines = [];
    const unsubscribe = subscribeLogLines(l => { lines.push(l); });
    // A store that does not answer is said once per window for all spaces, and the cases before this one had it said.
    (await import('../../server/dist/util/space-failure.js')).defaultSpaceFailureReporter.recovered('File tombstone clock seed', S);
    const restore = failTheSeedRead(door.mongo, S, { ...FIELD, error: down() });
    try {
      assert.equal((await deliver(S, 'm.txt')).code, 503);
      const said = lines.filter(l => l.includes('File tombstone clock seed'));
      assert.equal(said.length, 1, `the refused page is not said once:\n${lines.join('\n')}`);
      assert.match(said[0], /a store-side failure/);
      assert.doesNotMatch(said[0], /connection reset/, 'the driver\'s text is the answering door\'s to log, not this line\'s too');
      assert.deepEqual(await leftOf(S, 'm.txt'), WHOLE, 'a refused page removed a file');
      assert.deepEqual(await deletionsOf(S), []);
      assert.equal((await deliver('other', 'o.txt')).code, 200, 'the refused page of one space stopped another space');
      assert.deepEqual(await leftOf('other', 'o.txt'), GONE);
    } finally { restore(); unsubscribe(); }
    assert.equal((await deliver(S, 'm.txt')).code, 200);
    assert.deepEqual(await leftOf(S, 'm.txt'), GONE);
    assert.deepEqual(await servedPaths(S), ['m.txt'], 'the deletion is not passed on');
  });

  it('an instance that passes nothing on applies a member\'s page without asking for the clock', async () => {
    const S = 'leaf';
    await seedFile(S, 'l.txt', { author: PEER_AUTHOR });
    const held = holdTheSeedRead(door.mongo, S, FIELD);
    door.configure({ lateral: false });
    try {
      const answer = await settleWithin(deliver(S, 'l.txt'), WAIT_MS);
      assert.ok(answer.settled, 'it waited for a clock it does not need');
      assert.equal(answer.value.code, 200);
      assert.equal(held.asked(), 0);
      assert.deepEqual(await leftOf(S, 'l.txt'), GONE);
      assert.deepEqual(await deletionsOf(S), [], 'it kept the name of a deleted file');
    } finally { held.end(); door.configure({ lateral: true }); }
  });

  for (const [S, what, args, files, moved] of [
    ['move', 'move_file', { src: 'from.txt', dst: 'to.txt' }, ['from.txt'], ['to.txt']],
    ['dir', 'delete_file', { path: 'd', confirm: true }, ['d/1.txt', 'd/2.txt'], []],
  ]) {
    it(`${S === 'move' ? 'a move' : 'a directory delete'} is refused before anything changes, and the same call repeated does it whole`, async () => {
      for (const p of files) await seedFile(S, p);
      const restore = failTheSeedRead(door.mongo, S, { ...FIELD, error: down() });
      try {
        refusedForNow(await call(S, what, args), what);
        for (const p of files) assert.deepEqual(await leftOf(S, p), WHOLE, `${p} was touched by a refused ${what}`);
        for (const p of moved) assert.equal(door.localFileExists(S, p), false, `${p} is there after a refused move`);
        assert.deepEqual(await deletionsOf(S), []);
      } finally { restore(); }
      assert.equal((await call(S, what, args)).status, 200);
      for (const p of files) assert.deepEqual(await leftOf(S, p), GONE);
      for (const p of moved) assert.deepEqual(await leftOf(S, p), WHOLE);
      assert.deepEqual((await servedPaths(S)).sort(), files);
    });
  }

  it('a move that a crash left with both names is finished only once the clock is read: refused, both names stand, and later the old one goes', async () => {
    const S = 'resumed';
    const { finishOwedMove } = await import('../../server/dist/files/move-cascade.js');
    const { finishOwedMoves } = await import('../../server/dist/files/finish-owed-moves.js');
    const { eachSpace } = await import('../../server/dist/util/housekeeping-walk.js');
    await seedFile(S, 'old.txt');
    const [from, to] = ['old.txt', 'new.txt'].map(p => path.join(door.localFilesRoot(S), p));
    fs.linkSync(from, to);
    const { size, mtimeMs } = fs.statSync(from);
    await coll(S, 'file_tombstones').insertOne({ _id: 'begun', spaceId: S, path: 'old.txt', deletedAt: LONG_AGO, writtenAt: LONG_AGO, settleAt: LONG_AGO,
      pending: true, issuer: 'me', move: { from: 'old.txt', to: 'new.txt', size, mtimeMs } });
    const restore = failTheSeedRead(door.mongo, S, { ...FIELD, error: down() });
    try {
      await assert.rejects(finishOwedMove(S, 'old.txt', 'new.txt'));
      const walked = await eachSpace('Test step', [S], space => finishOwedMoves(space));
      assert.equal(walked.failed.length, 1, 'fixture: the housekeeping did not try to finish the move');
      assert.deepEqual([fs.existsSync(from), fs.existsSync(to)], [true, true], 'a name was removed although the move was refused');
      assert.equal((await coll(S, 'file_tombstones').findOne({ _id: 'begun' })).move.attempts, undefined, 'an attempt of the move was spent on a clock that could not be read');
    } finally { restore(); }
    // The records of the move take positions of their own, from the other clock of the space.
    const restoreRecords = failTheSeedRead(door.mongo, S, { error: down() });
    try {
      assert.equal((await eachSpace('Test step', [S], space => finishOwedMoves(space))).failed.length, 1, 'fixture: the housekeeping did not try to finish the move');
      assert.deepEqual([fs.existsSync(from), fs.existsSync(to)], [true, true], 'a name was removed although the records could not follow');
      assert.equal((await coll(S, 'file_tombstones').findOne({ _id: 'begun' })).move.attempts, undefined, 'an attempt of the move was spent on the clock of the records');
    } finally { restoreRecords(); }
    assert.equal(await finishOwedMove(S, 'old.txt', 'new.txt'), true);
    assert.deepEqual([await leftOf(S, 'old.txt'), await leftOf(S, 'new.txt')], [GONE, WHOLE]);
    assert.deepEqual(await servedPaths(S), ['old.txt']);
  });

  it('a file uploaded while a member\'s page waits for the clock stays', async () => {
    const S = 'upload';
    await seedFile(S, 'u.txt', { author: PEER_AUTHOR });
    const held = holdTheSeedRead(door.mongo, S, FIELD);
    let page;
    try {
      page = deliver(S, 'u.txt');
      page.catch(() => {});
      assert.ok(await eventually(() => held.asked() > 0, WAIT_MS), 'fixture: the page did not ask for the clock');
      // The member's own newer version of the file, above the one its deletion names.
      await seedFile(S, 'u.txt', { author: PEER_AUTHOR, seq: 9 }, 'the new version');
      held.open();
      assert.equal((await page).code, 200);
    } finally { held.end(); await page?.catch(() => {}); }
    assert.deepEqual(await leftOf(S, 'u.txt'), WHOLE, 'the page removed a file it had not seen');
    assert.deepEqual(await servedPaths(S), ['u.txt'], 'the deletion of the old version is not passed on');
  });

  it('a file uploaded while the settle of a left-over deletion waits for the clock is not reported as gone', async () => {
    const S = 'settleup';
    await coll(S, 'file_tombstones').insertOne({ _id: 'left', spaceId: S, path: 's.txt', deletedAt: LONG_AGO, writtenAt: LONG_AGO, settleAt: LONG_AGO, pending: true, issuer: 'me' });
    const held = holdTheSeedRead(door.mongo, S, FIELD);
    let settling;
    try {
      settling = tombs.settleStalePendingFileTombstones(S);
      settling.catch(() => {});
      assert.ok(await eventually(() => held.asked() > 0, WAIT_MS), 'fixture: the settle did not ask for the clock');
      await seedFile(S, 's.txt');
      held.open();
      assert.deepEqual(await settling, { dropped: 1, confirmed: 0, superseded: 0 });
    } finally { held.end(); await settling?.catch(() => {}); }
    assert.deepEqual(await deletionsOf(S), []);
  });

  it('the expiry passes a space over whose clock was not read in time, says why, and goes on with the others', async () => {
    const { sweepExpired } = await import('../../server/dist/brain/ttl-sweep.js');
    const { quarantinedSpaces } = await import('../../server/dist/util/housekeeping-walk.js');
    const { subscribeLogLines } = await import('../../server/dist/util/log.js');
    const { StoreTimeout } = await import('../../server/dist/db/write-timeout.js');
    const expired = { _expireAt: new Date(Date.now() - HOUR_MS) };
    await seedFile('sweepslow', 'x.txt', expired);
    await seedFile('sweepfine', 'y.txt', expired);
    const lines = [];
    const unsubscribe = subscribeLogLines(l => { lines.push(l); });
    const restore = failTheSeedRead(door.mongo, 'sweepslow', { ...FIELD, error: new StoreTimeout('the read') });
    try {
      await sweepExpired();
      assert.deepEqual(await leftOf('sweepslow', 'x.txt'), WHOLE, 'the expiry removed a file it could not record');
      assert.deepEqual(await leftOf('sweepfine', 'y.txt'), GONE, 'the space after it was not swept');
      assert.deepEqual(quarantinedSpaces(), [], 'a space whose database answers was put aside');
      const said = lines.filter(l => l.includes("'sweepslow'") && l.includes('skipped'));
      assert.equal(said.length, 1, `expected one line for the space passed over:\n${lines.join('\n')}`);
      assert.match(said[0], /position clock.*\d+ ms/, 'the line does not say that the clock was not read, and the limit');
    } finally { restore(); unsubscribe(); }
    // The next pass has the clock read and does not wait for it, so the file goes in that one or in the one after.
    await eventually(async () => { await sweepExpired(); return !door.localFileExists('sweepslow', 'x.txt'); }, 30_000);
    assert.deepEqual(await leftOf('sweepslow', 'x.txt'), GONE, 'later passes did not come back to the space');
  });

  it('a space with neither clock read costs the background one wait, not one for each clock, and a request still asks for both', async () => {
    const S = 'both';
    const { eachSpace } = await import('../../server/dist/util/housekeeping-walk.js');
    const { readPositionClock } = await import('../../server/dist/util/position-clock.js');
    const { recordPositions } = await import('../../server/dist/sync/record-position-stream.js');
    const { StoreTimeout } = await import('../../server/dist/db/write-timeout.js');
    const asks = [() => readPositionClock(recordPositions, S), () => tombs.readFileDeletionClock(S)];
    const walk = async (ask) => {
      let waited;
      const walked = await eachSpace('Test step', [S], () => ask().catch(err => { waited = err.cause?.waited; throw err; }));
      return [walked.outcomes[0].status, waited];
    };
    const restoreRecords = failTheSeedRead(door.mongo, S, { error: new StoreTimeout('the read') });
    const restoreDeletions = failTheSeedRead(door.mongo, S, { ...FIELD, error: new StoreTimeout('the read') });
    try {
      assert.deepEqual(await walk(asks[0]), ['skipped', true], 'fixture: the first walk did not wait for the clock of the records');
      assert.deepEqual(await walk(asks[1]), ['skipped', false], 'the space was waited for a second time, for its other clock');
      for (const ask of asks) await assert.rejects(ask(), err => err.cause?.waited === true, 'a request was refused without a wait');
    } finally { restoreDeletions(); restoreRecords(); }
    for (const ask of asks) await ask();
    for (const ask of asks) assert.deepEqual(await walk(ask), ['ok', undefined]);
  });

  it('the start of the server: old deletions without a place wait, the file rows get theirs, and a space without old ones is not asked', async () => {
    const { positionLegacyFileTombstones } = tombs;
    const { ensureQueryIndexes } = await import('../../server/dist/spaces/ensure-query-indexes.js');
    const old = { _id: 'old', spaceId: 'legacy', path: 'old.txt', deletedAt: LONG_AGO, origin: 'own' };
    await coll('legacy', 'file_tombstones').insertOne(old);
    await seedFile('legacy', 'row.txt');
    const { StoreTimeout } = await import('../../server/dist/db/write-timeout.js');
    const held = holdTheSeedRead(door.mongo, 'nolegacy', FIELD);
    const restore = failTheSeedRead(door.mongo, 'legacy', { ...FIELD, error: new StoreTimeout('the read') });
    try {
      const { result: pass, lines } = await door.logsDuring(() => settleWithin(ensureQueryIndexes(), 60_000));
      assert.ok(pass.settled && pass.ok, `the pass of the start did not end: ${pass.error}`);
      assert.equal(lines.filter(l => l.startsWith("query indexes skipped space 'legacy': its position clock was not read")).length, 1,
        `the walk does not know of the late clock, so any number of such spaces never end it: ${lines.join(' | ')}`);
      assert.equal(held.asked(), 0, 'a space with nothing to place was asked for its clock');
      assert.equal((await coll('legacy', 'file_tombstones').findOne({ _id: 'old' })).positionAt, undefined, 'an old deletion was placed by the wall clock');
      assert.equal(typeof (await coll('legacy', 'files').findOne({ _id: 'row.txt' })).pos, 'number', 'the file rows of the space got no position');
    } finally { restore(); held.end(); }
    assert.equal(await positionLegacyFileTombstones('legacy'), 1);
    assert.deepEqual(await servedPaths('legacy'), ['old.txt']);
  });
});
