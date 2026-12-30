/**
 * Work in the background passes a space over for this time when its position clock cannot be read, and goes on with the others.
 *
 * `a-deletion-asks-for-its-clock-before-the-file-goes-db.test.js` has the rule for an act that someone asked for: it is refused, and nothing is
 * removed. This file has the other half. The expiry of files, the housekeeping and the pass of the start go through every space, so one space
 * whose clock does not answer must not hold up the others, and must not be waited for again for its other clock (the one of the deletions, the one of
 * the records). What was passed over is done by a later pass, and until then nothing is removed and no old deletion gets a place.
 *
 * The clock of a space is read once per process, so every case has a space of its own that nothing stamped in before. `_b81c-seed-fault.mjs`
 * fails or holds exactly that read; every other read and write goes to the real database.
 *
 * Run: node --test testing/standalone/background-work-passes-a-space-over-whose-clock-was-not-read-db.test.js   (requires a prior build of server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { eventually, settleWithin } from './_write-faults.mjs';
import { failTheSeedRead, holdTheSeedRead } from './_b81c-seed-fault.mjs';
import { openDeletionClockDoor, FIELD, GONE, HOUR_MS, LONG_AGO, WHOLE } from './_deletion-clock-door.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();

const SPACES = ['sweepslow', 'sweepfine', 'both', 'legacy', 'nolegacy', 'lateplace'];

let door, tombs, coll, seedFile, leftOf, servedPaths;

describe('background work passes a space over whose clock was not read', { skip }, () => {
  before(async () => {
    ({ door, tombs, coll, seedFile, leftOf, servedPaths } = await openDeletionClockDoor({ suite: 'clockpassedover', spaces: SPACES }));
  });
  after(async () => { await door?.close(); });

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

  it('the job that runs every minute places what the start passed over, although the space owes nothing else', async () => {
    const { runPositionsOwedTick, positionsOwed } = await import('../../server/dist/sync/positions-owed.js');
    const { StoreTimeout } = await import('../../server/dist/db/write-timeout.js');
    await coll('lateplace', 'file_tombstones').insertOne({ _id: 'late', spaceId: 'lateplace', path: 'late.txt', deletedAt: LONG_AGO, origin: 'own' });
    const placeOf = async () => (await coll('lateplace', 'file_tombstones').findOne({ _id: 'late' })).positionAt;
    const restore = failTheSeedRead(door.mongo, 'lateplace', { ...FIELD, error: new StoreTimeout('the read') });
    try {
      await runPositionsOwedTick();
      assert.equal(await placeOf(), undefined, 'control: the clock was read');
    } finally { restore(); }
    assert.equal(await positionsOwed('lateplace'), undefined, 'control: the space owes its positions, so the case shows nothing');
    await eventually(async () => { await runPositionsOwedTick(); return typeof await placeOf() === 'string'; }, 30_000);
    assert.equal(typeof await placeOf(), 'string', 'no later run of the job placed it');
    assert.deepEqual(await servedPaths('lateplace'), ['late.txt']);
  });
});
