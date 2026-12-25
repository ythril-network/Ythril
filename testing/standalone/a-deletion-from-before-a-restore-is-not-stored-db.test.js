/**
 * A member's deletion that was judged before a restore of the space is not put on record after it (bundle-507, Q-1226).
 *
 * ## The rule
 *
 * A page of deletions is judged against the file rows that stand, and is put on record after its removals. A space that was replaced in between holds other
 * rows: the page is refused as it is after a wipe, it is not answered `200`, and the member sends it again.
 *
 * ## The defect
 *
 * Only a wipe told a page in flight that the space is another one. After a restore the old deletion was stored beside a restored file of the same path. A
 * deletion on record is never applied again, so the file stayed here while every member below was told to delete it.
 *
 * Run: node --test testing/standalone/a-deletion-from-before-a-restore-is-not-stored-db.test.js   (requires a prior build of server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openPushDoor, build } from './_push-door.mjs';
import { clearActEntries, resetRunnerForTest } from './_space-act-harness.mjs';
import { restoreModules, takeBackup, restoreAsActs, settleRestoreActs } from './_restore-act.mjs';

const skip = await mongoSkipReason();
const SUITE = 'b507restore';
const S = 'restore-deletion';

describe('a deletion from before a restore is not stored', { skip }, () => {
  let door, mods, tombs;
  before(async () => {
    door = await openPushDoor({ suite: SUITE, spaces: [{ id: S, label: S, folders: [], meta: { suppressEmbeddings: true } }] });
    mods = await restoreModules();
    tombs = await import('../../server/dist/files/tombstones.js');
  });
  after(async () => {
    try { resetRunnerForTest(mods.runner); } catch { /* never loaded */ }
    await door?.close();
  });

  it('the page is refused, the restored file has no deletion beside it, and the page sent again is stored', async () => {
    resetRunnerForTest(mods.runner);
    clearActEntries(mods.loader);
    await door.coll(S, 'files').insertOne(build.filemeta(S, 'f.txt', 3));
    await door.setCounter(S, 3);
    const backup = await takeBackup(SUITE, `deletion-${Date.now()}`);

    const deletion = { _id: 't-f', path: 'f.txt', deletedAt: '2026-09-01T00:00:05.000Z', issuer: 'member', rowSeq: 3 };
    const judgedUnder = await tombs.noteRelayedFileTombstones(S, [deletion]);
    await restoreAsActs(mods, { backupId: backup.id });
    for (const r of await settleRestoreActs(mods.runner, mods.loader)) assert.equal(r.ok, true, `the restore act did not complete: ${JSON.stringify(r)}`);
    assert.ok(await door.coll(S, 'files').findOne({ _id: 'f.txt' }), 'precondition: the file row was restored');

    await assert.rejects(tombs.storeRelayedFileTombstones(S, [deletion], judgedUnder), { name: 'SpaceNotWritableError', spaceId: S }, 'a page from before the restore was stored');
    assert.equal(await door.coll(S, 'file_tombstones').countDocuments({}), 0);

    await tombs.storeRelayedFileTombstones(S, [deletion], await tombs.noteRelayedFileTombstones(S, [deletion]));
    assert.deepEqual((await tombs.publishedFileTombstones(S)).map(t => t.path), ['f.txt']);
  });
});
