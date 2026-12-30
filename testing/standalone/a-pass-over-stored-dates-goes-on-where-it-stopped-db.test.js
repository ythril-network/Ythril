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
 * - A pass that ended half-way, with the server, goes on behind the last entry it read. One that has ended reads nothing again at the next start.
 * - A change that lands between the pass's read of an entry and its write stays, whatever it changed, and the date it left alone is turned all the
 *   same.
 * - The mark of how far the pass came belongs to the space: it follows a rename, and a restore of an older backup starts the pass anew. A space made
 *   while the server runs holds no older entry, so it waits for no pass.
 *
 * ## Why a relay
 *
 * The window between the read and the write of one entry is too short to hit by timing. The server's client goes through
 * `_delayed-write-relay.mjs`, which holds the first write of the pass until the changes beside it have been made. Whether they land before that
 * write or wait for it is the implementation's; what is asked is what the entries say in the end.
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
import { settleWithin } from './_write-faults.mjs';
import { assertRestoreCovers, restoreAsActs, restoreModules, servingOnly, settleRestoreActs, takeBackup } from './_restore-act.mjs';

const skip = await mongoSkipReason();

const SUITE = 'q631pass';
const LONG = 'datespasslong', SHORT = 'datespassshort', OLD = 'datespassold', NEW = 'datespassnew';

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
/** More entries than any space here holds: a pass given this many ends. */
const ALL = 1_000;
/** How long the changes beside a held write are waited for before it is let go: an implementation can make them wait for it. */
const BESIDE_MS = 2_000;
const WRITES = new Set(['insert', 'update', 'delete', 'findAndModify', 'findandmodify', 'bulkWrite']);

describe('the pass over the stored dates of a space', { skip, timeout: 240_000 }, () => {
  let relay, door, dates, chrono;

  before(async () => {
    relay = await startDelayedWriteRelay({ host: TEST_MONGO_HOST, port: TEST_MONGO_PORT });
    door = await openPushDoor({ suite: SUITE, mongoPort: relay.port, spaces: [LONG, SHORT, OLD].map(id => ({ id, label: id, folders: [], meta: { suppressEmbeddings: true } })) });
    dates = await import('../../server/dist/sync/stored-dates.js');
    chrono = await import('../../server/dist/brain/chrono.js');
  });
  after(async () => { relay?.releaseAll(); await door?.close(); await relay?.close(); });

  const rowsOf = async (space) => Object.fromEntries((await door.coll(space, 'chrono').find({}).toArray()).map(r => [r._id, r]));
  const datesOf = async (space) => Object.fromEntries(Object.entries(await rowsOf(space)).map(([id, r]) => [id, r.startsAt]));
  /** `space` with the entries of 6.x and no mark, as an upgrade finds it. */
  async function seed(space) {
    await door.wipe(space);
    await door.coll(space, 'chrono').insertMany(NAMES.map((name, i) => build.chrono(space, name, i + 1, { startsAt: ENTRIES[name][SENT], pos: i + 1, posAtSeq: i + 1 })));
    await door.setCounter(space, NAMES.length);
  }
  const start = () => dates.holdStoredDatesUntilRead();
  const pass = (space, rows = ALL) => dates.finishStoredDatesOf(space, { rows });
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
      start();
      const second = await pass(LONG);
      assert.deepEqual({ finished: second.finished, changed: first.changed + second.changed }, { finished: true, changed: TURNED.length });
      assert.deepEqual(await datesOf(LONG), datesAs(KEPT));
    });

    it('reads nothing again once it has ended, so a start costs no more in a larger space', async () => {
      assert.equal((await pass(LONG)).finished, true);
      // Planted behind the mark without a position of its own, as no writer leaves it: only a pass that reads the space again could turn it.
      await door.coll(LONG, 'chrono').updateOne({ _id: 'dots' }, { $set: { startsAt: ENTRIES.dots[SENT] } });
      start();
      assert.deepEqual(await pass(LONG), { finished: true, changed: 0 });
      assert.equal((await datesOf(LONG)).dots, ENTRIES.dots[SENT]);
    });

    it('offers a turned entry that has an open version again, and no other entry: which of the two contents is the entry goes by their texts', async () => {
      await door.coll(LONG, 'chrono').insertMany(['dots', 'standard'].map((id, i) => build.chrono(LONG, `open version of ${id}`, 20 + i, { forkOf: id, forkAt: i + 1, startsAt: '25 Dec 2026', pos: 20 + i, posAtSeq: 20 + i })));
      await door.setCounter(LONG, 30);
      const positions = rows => Object.fromEntries(Object.entries(rows).map(([id, { pos }]) => [id, pos]));
      const before = positions(await rowsOf(LONG));
      for (let turn = 0; turn < NAMES.length && !(await pass(LONG)).finished; turn++) { /* what was moved up meanwhile */ }
      const { dots, ...others } = positions(await rowsOf(LONG));
      const { dots: old, ...othersBefore } = before;
      assert.ok(dots > Math.max(old, ...Object.values(othersBefore)), `the entry with an open version stands at ${dots}, it stood at ${old}`);
      assert.deepEqual(others, othersBefore);
      assert.equal((await datesOf(LONG))['open version of dots'], '25 Dec 2026', 'an open version keeps its text');
    });

    it('raises neither the version nor the time of change of an entry', async () => {
      const versions = rows => Object.fromEntries(Object.entries(rows).map(([id, { seq, updatedAt }]) => [id, { seq, updatedAt }]));
      const before = versions(await rowsOf(LONG));
      await pass(LONG);
      assert.deepEqual(versions(await rowsOf(LONG)), before);
    });
  });

  it('a change that lands between the read and the write of the pass stays, and the date it left alone is turned', async () => {
    await seed(LONG);
    start();
    const held = relay.hold(c => WRITES.has(Object.keys(c)[0]) && Object.values(c)[0] === `${LONG}_chrono`);
    const running = pass(LONG);
    await Promise.race([held.first, running.then(() => { throw new Error('the pass ended without a write to hold'); })]);

    const redated = TURNED.filter((_, i) => i % 2 === 0), renamed = TURNED.filter((_, i) => i % 2 === 1);
    assert.ok(redated.length > 0 && renamed.length > 0);
    const beside = Promise.all([
      ...redated.map(id => chrono.updateChrono(LONG, id, { startsAt: '2027-01-31' })),
      ...renamed.map(id => chrono.updateChrono(LONG, id, { title: `new title of ${id}` })),
    ]);
    await settleWithin(beside, BESIDE_MS);
    held.disarm();
    held.releaseAll();
    const written = await beside;
    await running;
    for (let turn = 0; turn < NAMES.length && !(await pass(LONG)).finished; turn++) { /* what landed behind the mark meanwhile */ }

    const rows = await rowsOf(LONG);
    assert.deepEqual(await datesOf(LONG), { ...datesAs(KEPT), ...Object.fromEntries(redated.map(id => [id, '2027-01-31'])) });
    for (const id of renamed) assert.equal(rows[id].title, `new title of ${id}`);
    for (const { _id, seq } of written) assert.equal(rows[_id].seq, seq, `${_id} has the version its change gave it`);
  });

  it('a rename takes the mark with it: the pass goes on under the new id, which waits until it has ended', async () => {
    const { renameSpace } = await import('../../server/dist/spaces/rename.js');
    await seed(OLD);
    start();
    const first = await pass(OLD, 3);
    assert.equal(first.finished, false);
    await renameSpace(OLD, NEW);
    assert.deepEqual(await pageTo(NEW, 'page'), { code: 503, stored: false });
    const second = await pass(NEW);
    assert.deepEqual({ finished: second.finished, changed: first.changed + second.changed }, { finished: true, changed: TURNED.length });
    assert.deepEqual(await datesOf(NEW), datesAs(KEPT));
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
    start();
    assert.equal((await pass(SHORT)).finished, true);
    // Entries written since, so the mark stands above every position the backup holds.
    for (const id of TURNED) await chrono.updateChrono(SHORT, id, { title: 'written since' });
    assert.equal((await pass(SHORT)).finished, true);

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
});
