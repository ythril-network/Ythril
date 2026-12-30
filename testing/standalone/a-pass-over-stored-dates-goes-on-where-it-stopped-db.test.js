/**
 * The pass over the dates a space already stores goes on where it stopped, holds back that space alone, and writes over nobody's change (Q-631).
 *
 * ## The rule
 *
 * From 7.0 the server reads the chrono entries of each space once and turns every date with one clear meaning into the standard form
 * (`sync/stored-dates.ts`).
 *
 * - A space takes a member's page once ITS pass has ended, and answers `503` before that. A long pass of one space holds back no other, and its
 *   own entries are read and changed as ever.
 * - A pass that ended half-way, with the server, goes on behind the last entry it read, and before one whose write failed. One that has ended reads
 *   nothing again at the next start.
 * - A change that lands between the pass's read of an entry and its write stays, whatever it changed, and each date it left alone is turned all the
 *   same.
 * - The mark of how far the pass came belongs to the entries of the space: it follows a rename, and a restore of an older backup starts the pass
 *   anew, also one that was abandoned half-way, that loaded entries without a position, that overtook the pass over the positions, or that was made
 *   while the server was back on 6.x. A space made while the server runs holds no older entry, so it waits for no pass.
 * - The pass over the positions, which comes first, calls a space ready only when no act touched it meanwhile. Rows that a restore replaced, or that
 *   were away for a rename when their turn came, have no position yet, and no reader finds them.
 * - The pass tells nobody: an entry keeps its version, its time of change and its position, and an open version keeps its text.
 *
 * ## Why a relay
 *
 * The window between the read and the write of one entry is too short to hit by timing. The server's client goes through
 * `_delayed-write-relay.mjs`, which holds the first write of the pass until the changes beside it have been made. That they are made while it is held
 * is asked too: where they wait for that write, nothing lands in the window and the case tries nothing.
 *
 * What two members make of it is `two-members-that-turn-their-stored-dates-alone-hold-one-text-db`.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/a-pass-over-stored-dates-goes-on-where-it-stopped-db.test.js
 * (requires a prior `npm run build` in schema/ and server/)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason, TEST_MONGO_HOST, TEST_MONGO_PORT } from './_mongo-harness.mjs';
import { build, openPushDoor } from './_push-door.mjs';
import { startDelayedWriteRelay } from './_delayed-write-relay.mjs';
import { clearActEntries } from './_space-act-harness.mjs';
import { settleWithin, withValidator } from './_write-faults.mjs';
import { assertRestoreCovers, callDataDoor, restoreAsActs, restoreModules, servingOnly, settleRestoreActs, startRestoreActs, takeBackup } from './_restore-act.mjs';

const skip = await mongoSkipReason();

const SUITE = 'q631pass';
const LONG = 'datespasslong', SHORT = 'datespassshort', OLD = 'datespassold', NEW = 'datespassnew', HERE = 'datespasshere', THERE = 'datespassthere';

/** The entries as 6.x stored them, and as the pass leaves them. */
const ENTRIES = {
  dots: ['24.12.2026', '2026-12-24'],
  zone: ['2026-12-24T10:00+01:00', '2026-12-24T09:00:00.000Z'],
  name: ['24 grudnia 2026', '2026-12-24'],
  standard: ['2026-12-24T09:00:00.000Z', '2026-12-24T09:00:00.000Z'],
  slashes: ['24/12/2026', '2026-12-24'],
  unclear: ['03/04/2026', '03/04/2026'],
};
const NAMES = Object.keys(ENTRIES);
const TURNED = NAMES.filter(name => ENTRIES[name][0] !== ENTRIES[name][1]);
const SENT = 0, KEPT = 1;
const datesAs = form => Object.fromEntries(NAMES.map(name => [name, ENTRIES[name][form]]));
/** More entries than a space made by `seed` holds: a pass given this many ends. */
const ALL = 1_000;
/** How long an act beside a held write is watched before the write is let go: it is to wait for it. */
const BESIDE_MS = 2_000;
/** How long the changes beside a held write have to land: they are to wait for nothing, so only a slow machine needs it. */
const LANDS_MS = 30_000;
const WRITES = new Set(['insert', 'update', 'delete', 'findAndModify', 'findandmodify', 'bulkWrite']);

describe('the pass over the stored dates of a space', { skip, timeout: 240_000 }, () => {
  let relay, door, dates, chrono, positions;

  before(async () => {
    relay = await startDelayedWriteRelay({ host: TEST_MONGO_HOST, port: TEST_MONGO_PORT });
    door = await openPushDoor({ suite: SUITE, mongoPort: relay.port, spaces: [LONG, SHORT, OLD, HERE].map(id => ({ id, label: id, folders: [], meta: { suppressEmbeddings: true } })) });
    dates = await import('../../server/dist/sync/stored-dates.js');
    chrono = await import('../../server/dist/brain/chrono.js');
    positions = await import('../../server/dist/sync/positions-owed.js');
  });
  after(async () => { relay?.releaseAll(); await door?.close(); await relay?.close(); });

  const rowsOf = async (space) => Object.fromEntries((await door.coll(space, 'chrono').find({}).toArray()).map(r => [r._id, r]));
  const datesOf = async (space) => Object.fromEntries(Object.entries(await rowsOf(space)).map(([id, r]) => [id, r.startsAt]));
  /** `space` with the entries of 6.x and no mark, as an upgrade finds it. */
  async function seed(space) {
    await door.wipe(space);
    await storeAsOf6(space);
    await door.setCounter(space, NAMES.length);
  }
  const storeAsOf6 = (space) => door.coll(space, 'chrono')
    .insertMany(NAMES.map((name, i) => build.chrono(space, name, i + 1, { startsAt: ENTRIES[name][SENT], pos: i + 1, posAtSeq: i + 1 })));
  /** `space` with `count` entries of 6.x and no mark: the n-th has a date to turn where `isOld(n)`. */
  async function seedMany(space, count, isOld = () => true) {
    await door.wipe(space);
    await door.coll(space, 'chrono').insertMany(Array.from({ length: count }, (_, i) => i + 1)
      .map(n => build.chrono(space, `entry ${n}`, n, { startsAt: ENTRIES.dots[isOld(n) ? SENT : KEPT], pos: n, posAtSeq: n })));
    await door.setCounter(space, count);
  }
  const untouched = (space) => door.coll(space, 'chrono').countDocuments({ startsAt: ENTRIES.dots[SENT] });
  /** Give an entry that was read its old text back without a position of its own, as no writer leaves it: only a pass that reads it again turns it. */
  const putBack = (space, id) => door.coll(space, 'chrono').updateOne({ _id: id }, { $set: { startsAt: ENTRIES[id][SENT] } });
  const start = () => dates.holdStoredDatesUntilRead();
  const pass = (space, rows = ALL) => dates.finishStoredDatesOf(space, { rows });
  /** Carry the positions of `space`, as its first start with 6.0 does and the end of every restore. */
  async function carryPositions(space) {
    await positions.owePositions(space, 'carry');
    assert.equal((await positions.finishPositionsOf(space)).finished, true);
  }
  /** Read `space` to its end, write entries in it and read those: its mark then stands above every position that an entry of 6.x had. */
  async function readAndWrittenSince(space) {
    start();
    assert.equal((await pass(space)).finished, true);
    for (const id of TURNED) await chrono.updateChrono(space, id, { title: 'written since' });
    assert.equal((await pass(space)).finished, true);
  }
  /** A pass over `LONG` that has read its entries and whose first write is held back: the hold, and the pass under way. */
  async function passHeldAtItsWrite() {
    const held = relay.hold(c => WRITES.has(Object.keys(c)[0]) && Object.values(c)[0] === `${LONG}_chrono`);
    const running = pass(LONG);
    await Promise.race([held.first, running.then(() => { throw new Error('the pass ended without a write to hold'); })]);
    return { held, running };
  }
  /** What a member's page of one new entry is answered in `space`, and whether the entry is there afterwards. */
  async function pageTo(space, id) {
    const { code } = await door.push('/batch-upsert', { chrono: [build.chrono(space, id, 50, { startsAt: '2026-12-24' })] }, { spaceId: space });
    return { code, stored: await door.coll(space, 'chrono').countDocuments({ _id: id }) === 1 };
  }

  describe('two spaces, one of them long', () => {
    before(async () => { await seed(LONG); await seed(SHORT); start(); });

    it('a space whose pass has ended takes a page while the pass of another goes on, which answers 503 and keeps nothing', async () => {
      assert.deepEqual(await pageTo(SHORT, 'early'), { code: 503, stored: false }, 'before any pass');
      assert.equal((await pass(SHORT)).finished, true);
      assert.equal((await pass(LONG, 2)).finished, false);
      assert.deepEqual(await pageTo(SHORT, 'page'), { code: 200, stored: true });
      assert.deepEqual(await pageTo(LONG, 'page'), { code: 503, stored: false });
    });

    it('the entries of the space that waits are changed as ever', async () => {
      const changed = await chrono.updateChrono(LONG, 'unclear', { title: 'changed meanwhile' });
      assert.equal(changed?.title, 'changed meanwhile');
    });

    it('and once its own pass has ended it takes the page', async () => {
      assert.equal((await pass(LONG)).finished, true);
      assert.deepEqual(await pageTo(LONG, 'page'), { code: 200, stored: true });
      const { page, ...own } = await datesOf(LONG);
      assert.deepEqual({ page, own }, { page: '2026-12-24', own: datesAs(KEPT) });
    });
  });

  describe('a pass that stops', () => {
    beforeEach(async () => { await seed(LONG); start(); });

    it('goes on behind the last entry it read when the server starts again, and changes each entry once', async () => {
      const first = await pass(LONG, 3);
      assert.equal(first.finished, false);
      assert.ok(first.changed > 0 && first.changed < TURNED.length, `the first part changed ${first.changed} of ${TURNED.length}, so it was not cut`);
      await putBack(LONG, 'dots');
      start();
      const second = await pass(LONG);
      assert.deepEqual({ finished: second.finished, changed: first.changed + second.changed }, { finished: true, changed: TURNED.length });
      assert.deepEqual(await datesOf(LONG), { ...datesAs(KEPT), dots: ENTRIES.dots[SENT] });
    });

    it('goes on before an entry whose write failed, and holds the space until that one is turned as well', async () => {
      const refusesOne = { $or: [{ _id: { $ne: 'zone' } }, { startsAt: ENTRIES.zone[SENT] }] };
      const failed = await withValidator(door.mongo.getDb(), `${LONG}_chrono`, refusesOne, () => pass(LONG));
      assert.equal(failed.finished, false);
      assert.deepEqual(await datesOf(LONG), { ...datesAs(KEPT), zone: ENTRIES.zone[SENT] });
      assert.deepEqual(await pageTo(LONG, 'page'), { code: 503, stored: false });
      assert.equal((await pass(LONG)).finished, true);
      assert.deepEqual(await datesOf(LONG), datesAs(KEPT));
    });

    it('reads nothing again once it has ended, so a start costs no more in a larger space', async () => {
      assert.equal((await pass(LONG)).finished, true);
      await putBack(LONG, 'dots');
      start();
      assert.deepEqual(await pass(LONG), { finished: true, changed: 0 });
      assert.equal((await datesOf(LONG)).dots, ENTRIES.dots[SENT]);
    });

    it('raises neither the version, the time of change nor the position of an entry, whether it has an open version or not, which keeps its text', async () => {
      await door.coll(LONG, 'chrono').insertMany(['dots', 'standard'].map((id, i) => build.chrono(LONG, `open version of ${id}`, 20 + i, { forkOf: id, forkAt: i + 1, startsAt: '25 Dec 2026', pos: 20 + i, posAtSeq: 20 + i })));
      await door.setCounter(LONG, 30);
      const toldToMembers = rows => Object.fromEntries(Object.entries(rows).map(([id, { seq, updatedAt, pos }]) => [id, { seq, updatedAt, pos }]));
      const before = toldToMembers(await rowsOf(LONG));
      assert.equal((await pass(LONG)).finished, true);
      assert.deepEqual(toldToMembers(await rowsOf(LONG)), before);
      assert.deepEqual(await datesOf(LONG), { ...datesAs(KEPT), 'open version of dots': '25 Dec 2026', 'open version of standard': '25 Dec 2026' });
    });

    it('waits for the positions a space still owes, because an entry without one is found by no reader', async () => {
      await door.coll(LONG, 'chrono').updateMany({}, { $unset: { pos: '', posAtSeq: '' } });
      await positions.owePositions(LONG, 'carry');
      assert.deepEqual(await pass(LONG), { finished: false, changed: 0 });
      assert.equal((await positions.finishPositionsOf(LONG)).finished, true);
      assert.deepEqual(await pass(LONG), { finished: true, changed: TURNED.length });
    });

    it('is waited for by a restore that begins meanwhile, and what the restore loaded is read from its beginning', async () => {
      const backup = await takeBackup(SUITE, 'q631-meanwhile-backup');
      await door.coll(LONG, 'chrono').insertOne(build.chrono(LONG, 'since the backup', 20, { pos: 20, posAtSeq: 20 }));
      const modules = await restoreModules();
      await servingOnly(modules.loader, [LONG], async (leaveOut) => {
        const { held, running } = await passHeldAtItsWrite();
        await restoreAsActs(modules, { backupId: backup.id, leaveOut });
        const restoring = settleRestoreActs(modules.runner, modules.loader);
        await settleWithin(restoring, BESIDE_MS);
        assert.ok((await rowsOf(LONG))['since the backup'], 'the restore took the entries away while they were being read');
        held.disarm();
        held.releaseAll();
        await running;
        for (const r of await restoring) assert.equal(r.ok, true, `a restore act did not complete: ${JSON.stringify(r)}`);
      });
      assert.deepEqual(await datesOf(LONG), datesAs(KEPT));
      assert.deepEqual(await pageTo(LONG, 'page'), { code: 200, stored: true });
    });
  });

  // The server reads and writes a thousand entries at once, and ten thousand of one space before the next has its turn (`sync/stored-dates.ts`).
  describe('a space longer than what is read at once', () => {
    it('is read on from one part to the next, up to the number the call is given', async () => {
      await seedMany(LONG, 2_500);
      start();
      assert.deepEqual(await pass(LONG, 1_500), { finished: false, changed: 1_500 });
      assert.equal(await untouched(LONG), 1_000);
      assert.deepEqual(await pass(LONG, Infinity), { finished: true, changed: 1_000 });
      assert.equal(await untouched(LONG), 0);
    });

    it('lets a short one have its turn before it has ended', async () => {
      // Nothing is left to read of an earlier case, so the spaces have their turns in the order the instance lists them: the long one first.
      await dates.runStoredDatesTick();
      await seedMany(LONG, 10_500, n => n === 1 || n === 10_500);
      await seed(SHORT);
      start();
      const turns = relay.record(c => c.update === `${LONG}_chrono` || c.update === `${SHORT}_chrono`);
      await dates.runStoredDatesTick();
      turns.stop();
      const order = turns.commands.map(c => c.update).filter((name, i, all) => name !== all[i - 1]);
      assert.deepEqual(order, [`${LONG}_chrono`, `${SHORT}_chrono`, `${LONG}_chrono`]);
      assert.equal(await untouched(LONG), 0);
      assert.deepEqual(await datesOf(SHORT), datesAs(KEPT));
    });
  });

  it('a change that lands between the read and the write of the pass stays, and each date it left alone is turned', async () => {
    await seed(LONG);
    await door.coll(LONG, 'chrono').updateMany({ _id: { $in: TURNED } }, { $set: { endsAt: '28.02.2027' } });
    start();
    const { held, running } = await passHeldAtItsWrite();

    const redated = TURNED.filter((_, i) => i % 2 === 0), renamed = TURNED.filter((_, i) => i % 2 === 1);
    assert.ok(redated.length > 0 && renamed.length > 0);
    const beside = Promise.all([
      ...redated.map(id => chrono.updateChrono(LONG, id, { startsAt: '2027-01-31' })),
      ...renamed.map(id => chrono.updateChrono(LONG, id, { title: `new title of ${id}` })),
    ]);
    const landed = await settleWithin(beside, LANDS_MS);
    held.disarm();
    held.releaseAll();
    assert.equal(landed.settled, true, 'the changes waited for the write of the pass, so none landed between its read and its write');
    const written = await beside;
    // Its own end lets the space go, so nothing is left for another pass to turn.
    assert.equal((await running).finished, true);

    const rows = await rowsOf(LONG);
    assert.deepEqual(await datesOf(LONG), { ...datesAs(KEPT), ...Object.fromEntries(redated.map(id => [id, '2027-01-31'])) });
    for (const id of TURNED) assert.equal(rows[id].endsAt, '2027-02-28', id);
    for (const id of renamed) assert.equal(rows[id].title, `new title of ${id}`);
    for (const { _id, seq } of written) assert.equal(rows[_id].seq, seq, `${_id} has the version its change gave it`);
  });

  it('a rename takes the mark with it: the pass goes on under the new id, which waits until it has ended', async () => {
    const { renameSpace } = await import('../../server/dist/spaces/rename.js');
    await seed(OLD);
    start();
    const first = await pass(OLD, 3);
    assert.equal(first.finished, false);
    await putBack(OLD, 'dots');
    await renameSpace(OLD, NEW);
    assert.deepEqual(await pageTo(NEW, 'page'), { code: 503, stored: false });
    const second = await pass(NEW);
    assert.deepEqual({ finished: second.finished, changed: first.changed + second.changed }, { finished: true, changed: TURNED.length });
    assert.deepEqual(await datesOf(NEW), { ...datesAs(KEPT), dots: ENTRIES.dots[SENT] });
    assert.deepEqual(await pageTo(NEW, 'page'), { code: 200, stored: true });
  });

  it('a space made while the server runs takes a page at once', async () => {
    const { createSpace } = await import('../../server/dist/spaces/lifecycle.js');
    start();
    await createSpace({ id: 'datespassmade', label: 'Made' }, { tokenId: null });
    assert.deepEqual(await pageTo('datespassmade', 'page'), { code: 200, stored: true });
  });

  it('a backup of 6.x restored over a space whose pass has ended is read from its beginning', async () => {
    await seed(SHORT);
    const backup = await takeBackup(SUITE, 'q631-pass-backup');
    await readAndWrittenSince(SHORT);

    const modules = await restoreModules();
    await servingOnly(modules.loader, [SHORT], async (leaveOut) => {
      const answer = await restoreAsActs(modules, { backupId: backup.id, leaveOut });
      const results = await settleRestoreActs(modules.runner, modules.loader);
      assertRestoreCovers(answer, results, [SHORT]);
      for (const r of results) assert.equal(r.ok, true, `a restore act did not complete: ${JSON.stringify(r)}`);
    });
    for (let turn = 0; turn < NAMES.length && !(await pass(SHORT)).finished; turn++) { /* to the end */ }
    assert.deepEqual(await datesOf(SHORT), datesAs(KEPT));
    assert.deepEqual(await pageTo(SHORT, 'page'), { code: 200, stored: true });
  });

  /** The jobs of a minute: the positions a space owes, and then the dates of the spaces that owe none. */
  async function tick() {
    await positions.runPositionsOwedTick();
    await dates.runStoredDatesTick();
  }

  const withoutPositions = (space, part) => door.coll(space, part).updateMany({}, { $unset: { pos: '', posAtSeq: '' } });
  /** A backup of `SHORT` whose restore stops behind the entries: two edges of one relation, which the index of a restored space refuses, come after them. */
  async function backupThatStops(id) {
    await door.coll(SHORT, 'edges').dropIndexes();
    await door.coll(SHORT, 'edges').insertMany(['one', 'two'].map((edge, i) => build.edge(SHORT, edge, i + 1, { from: 'x', to: 'y' })));
    return takeBackup(SUITE, id);
  }
  /** Restore `backup` over `SHORT` until it stops, run `standing` while the act still stands, and abandon it. */
  async function restoreStopsAndIsAbandoned(backup, standing) {
    const modules = await restoreModules();
    await servingOnly(modules.loader, [SHORT], async (leaveOut) => {
      await restoreAsActs(modules, { backupId: backup.id, leaveOut });
      // Not waited for until the runner is idle: a restore whose backup is refused stands until somebody abandons it.
      const results = await Promise.all(startRestoreActs(modules.runner, modules.loader));
      assert.deepEqual(results.map(r => r.ok), [false], `the restore was to stop at the edges: ${JSON.stringify(results)}`);
      assert.deepEqual(await datesOf(SHORT), datesAs(SENT));
      await standing();
      const abandoned = await callDataDoor(modules.dataRouter, 'post', '/restore/abandon');
      assert.equal(abandoned.status, 200, JSON.stringify(abandoned.body));
    });
  }
  /** The jobs read every entry of `space`, which takes no page before. */
  async function jobsReadThem(space = SHORT) {
    assert.deepEqual(await pageTo(space, 'early'), { code: 503, stored: false }, 'no entry was read yet');
    await tick();
    const rows = await rowsOf(space);
    assert.deepEqual(NAMES.filter(id => typeof rows[id]?.pos !== 'number'), [], 'entries without a position');
    assert.deepEqual(await datesOf(space), datesAs(KEPT));
    assert.deepEqual(await pageTo(space, 'page'), { code: 200, stored: true });
  }

  // Nobody is sent an entry without a position, and the pass does not find one either.
  const BACKUPS = { 'under their positions': false, 'without a position, as before 6.0': true };
  for (const [what, unpositioned] of Object.entries(BACKUPS)) {
    it(`a restore that stops behind the entries it loaded ${what} holds the space, and once it is abandoned the jobs read them`, async () => {
      await seed(SHORT);
      if (unpositioned) await withoutPositions(SHORT, 'chrono');
      const backup = await backupThatStops(`q631-half-backup-${unpositioned}`);
      await carryPositions(SHORT);
      await readAndWrittenSince(SHORT);
      await restoreStopsAndIsAbandoned(backup, async () => {
        const loaded = await rowsOf(SHORT);
        await tick();
        assert.deepEqual(await rowsOf(SHORT), loaded, 'while the restore stands its entries are left as they are: it can load them again');
      });
      await jobsReadThem();
    });
  }

  // The pass over the positions has done the entries and stands at the deletions behind them when the restore puts other entries there.
  for (const [what, whileItStands] of Object.entries({ 'while the restore stands': true, 'once it was abandoned': false })) {
    it(`a pass over the positions that a restore overtakes does not call the space ready when it ends ${what}`, async () => {
      await seed(SHORT);
      await door.coll(SHORT, 'tombstones').insertOne(build.tombstone(SHORT, 'gone', 'entity', NAMES.length));
      await withoutPositions(SHORT, 'chrono');
      const backup = await backupThatStops(`q631-overtaken-backup-${whileItStands}`);
      await positions.owePositions(SHORT, 'carry');
      start();
      const held = relay.hold(c => c.update === `${SHORT}_tombstones`);
      const running = positions.finishPositionsOf(SHORT);
      await Promise.race([held.first, running.then(() => { throw new Error('the pass ended without a write to hold'); })]);
      const passEnds = async () => {
        held.disarm();
        held.releaseAll();
        assert.equal((await running).finished, false, 'the space is called ready with entries that have no position');
      };
      await restoreStopsAndIsAbandoned(backup, async () => { if (whileItStands) await passEnds(); });
      if (!whileItStands) await passEnds();
      await jobsReadThem();
    });
  }

  /** How the entries of `HERE` come to be away when the pass asks for them, and are back before it ends. */
  const AWAY_AND_BACK = {
    'a rename there and back': async () => {
      const { renameSpace } = await import('../../server/dist/spaces/rename.js');
      await renameSpace(HERE, THERE);
      return () => renameSpace(THERE, HERE);
    },
    'a rename that fails and puts back what it moved': async () => {
      const { renameSpace } = await import('../../server/dist/spaces/rename.js');
      const store = Object.getPrototypeOf(door.coll(HERE, 'chrono')), real = store.rename;
      const [moved, failed] = [Promise.withResolvers(), Promise.withResolvers()];
      store.rename = async function movesAndFails(...args) {
        const answer = await real.apply(this, args);
        if (this.collectionName !== `${HERE}_chrono`) return answer;
        moved.resolve();
        await failed.promise;
        throw new Error('scripted: the store fails after it moved the entries');
      };
      const refused = assert.rejects(renameSpace(HERE, THERE)).finally(() => { store.rename = real; });
      await Promise.race([moved.promise, refused]);
      return () => { failed.resolve(); return refused; };
    },
  };
  /** `HERE` with entries that have no position, and a pass over them that stands at the first command `held` takes. */
  async function carryOfHereHeldAt(hold) {
    await seed(HERE);
    await withoutPositions(HERE, 'chrono');
    await positions.owePositions(HERE, 'carry');
    start();
    const held = hold();
    const running = positions.finishPositionsOf(HERE);
    const standsAt = next => Promise.race([next.first, running.then(() => { throw new Error('the pass ended without the command to hold'); })]);
    await standsAt(held);
    return { held, running, standsAt };
  }
  /** The pass's own first read of a kind of record: it asks for the version alone. */
  const readOf = part => relay.hold(c => c.find === `${HERE}_${part}` && Object.keys(c.projection ?? {}).join() === 'seq');
  const goesOn = held => { held.disarm(); held.releaseAll(); };

  for (const [what, takeAway] of Object.entries(AWAY_AND_BACK)) {
    it(`a pass over the positions that ${what} overtakes does not call the space ready when it ends`, async () => {
      const { held: entries, running, standsAt } = await carryOfHereHeldAt(() => readOf('chrono'));
      const bringBack = await takeAway();
      assert.deepEqual(await rowsOf(HERE), {}, 'the entries are away');
      const links = readOf('links');
      goesOn(entries);
      await standsAt(links);
      await bringBack();
      assert.deepEqual(Object.keys(await rowsOf(HERE)).sort(), [...NAMES].sort(), 'the entries are back');
      goesOn(links);
      assert.equal((await running).finished, false, 'the space is called ready with entries that have no position');
      await jobsReadThem(HERE);
    });
  }

  // Also one that takes no row away: a move to another database copies the collections one after the other, the entries before they have a position and
  // later the document that says the space is ready.
  it('a pass over the positions does not call the space ready when an act of any kind begins meanwhile', async () => {
    const { registerSpaceAct } = await import('../../server/dist/spaces/space-act-runner.js');
    const { SPACE_ACT_KINDS } = await import('../../server/dist/config/types-space-acts.js');
    const loader = await import('../../server/dist/config/loader.js');
    const kinds = Object.keys(SPACE_ACT_KINDS);
    assert.ok(kinds.length >= 7, `only ${kinds} were found`);
    for (const kind of kinds) {
      const { held, running } = await carryOfHereHeldAt(() => readOf('chrono'));
      try {
        loader.mutateConfig(cfg => { registerSpaceAct(cfg, { kind, localId: HERE }, Date.now()); });
        goesOn(held);
        assert.equal((await running).finished, false, kind);
        assert.equal(await positions.positionsOwed(HERE), 'carry', kind);
      } finally {
        clearActEntries(loader);
      }
    }
  });

  it('a space that owes its positions anew owes them, although the pass before is just recording it ready', async () => {
    // Its second write to the counters: the first puts right a counter that is too high.
    const { held: ready, running } = await carryOfHereHeldAt(() => relay.hold(c => c.update === 'ythril_counters', { nth: 2 }));
    const owes = positions.owePositions(HERE, 'carry');
    await settleWithin(owes, BESIDE_MS);
    goesOn(ready);
    await Promise.all([running, owes]);
    assert.equal(await positions.positionsOwed(HERE), 'carry');
  });

  for (const [what, ended] of Object.entries({ 'to its end': true, 'and abandoned half-way': false })) {
    it(`a backup of 6.x restored ${what} while the server was back on 6.x is read, although the space was read to its end before`, async () => {
      await seed(SHORT);
      await carryPositions(SHORT);
      await readAndWrittenSince(SHORT);
      // What a release before 7.0 does to the space: its collection anew, the entries under the positions they had, and at the end the positions carried.
      await door.coll(SHORT, 'chrono').drop();
      await storeAsOf6(SHORT);
      if (ended) await carryPositions(SHORT);
      start();
      assert.equal((await pass(SHORT)).finished, true);
      assert.deepEqual(await datesOf(SHORT), datesAs(KEPT));
    });
  }
});
