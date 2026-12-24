/**
 * A restore never empties a space that is being renamed (Q-1211).
 *
 * ## The fault
 *
 * A restore registered while a rename moves a space waits behind it. The rename's commit writes the new id into the waiting act, so the act dropped every
 * collection under the new id and loaded what the backup has under it: nothing, since the backup knows the old id. It reported success over an empty space.
 *
 * ## The rule
 *
 * - The door refuses a restore while a rename waits or runs, and registers nothing.
 * - A restore that stands beside a rename all the same (registered before an upgrade, or before a failed rename is taken up again) drops nothing of a space
 *   it was not asked for by that id, and says why.
 * - Nor does a restore replace a space whose rename stopped part way: its records are under the new id already, and collections made again under the
 *   old one would keep the rename from ever ending. The other spaces are restored.
 * - Nothing else changes: a rename that failed refuses no restore, a restore is taken once the rename has ended, and a waiting restore refuses a rename.
 *
 * Run: node --test testing/standalone/a-restore-beside-a-rename-empties-nothing-db.test.js   (needs the harness Mongo and a built server)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openToolDoor } from './_tool-door.mjs';
import { clearActEntries, deferred, resetRunnerForTest, seedActEntry, untilRunnerIdle } from './_space-act-harness.mjs';
import {
  callDataDoor, requestRestore, restoreEntries, restoreModules, restoreReportBody, settleRestoreActs, spaceRowsOfReport, startRestoreActs, takeBackup,
} from './_restore-act.mjs';

const skip = await mongoSkipReason();
const SUITE = 'restorerename';
const T = { timeout: 120_000 };
const SPACES = ['ra-x', 'rb-x', 'rc-x', 'rd-x', 're-x', 'rf-x'];

describe('a restore beside a rename empties nothing', { skip }, () => {
  let door, modules, runner, loader, rename, backup;
  const facts = async (id) => (await door.coll(id, 'facts').find({}).limit(5).toArray()).map(d => d._id);

  before(async () => {
    const spaces = SPACES.map(id => ({ id, label: id, folders: [] }));
    door = await openToolDoor({ suite: SUITE, spaces });
    modules = await restoreModules();
    ({ runner, loader } = modules);
    rename = await import('../../server/dist/spaces/rename.js');
    const { initSpace } = await import('../../server/dist/spaces/lifecycle.js');
    for (const { id } of spaces) {
      await initSpace(id, { waitForVectorReady: false });
      await door.coll(id, 'facts').insertOne({ _id: `${id}-f`, spaceId: id, fact: 'x', tags: [], seq: 1 });
    }
    backup = await takeBackup(SUITE, 'before-the-rename');
  });
  after(async () => { if (runner) resetRunnerForTest(runner); await door?.close(); });
  beforeEach(() => { resetRunnerForTest(runner); clearActEntries(loader); });

  /** The spaces of the backup that are served under another id by now. */
  const notServed = () => SPACES.filter(id => !loader.getConfig().spaces.some(s => s.id === id));

  /**
   * Ask the door for a restore of the backup, without the spaces it holds that are served under another id by now, and run its acts to their end. Not
   * `settleRestoreActs`: a restore that waits for an admin to abandon it counts as due there, so that wait would never end.
   */
  async function restoreAll() {
    const answer = await requestRestore(modules.dataRouter, { backupId: backup.id, leaveOut: notServed() });
    return { answer, settled: await Promise.all(startRestoreActs(runner, loader)) };
  }

  /** Rename `id`, hold it at its files step, where the collections have moved, and run `meanwhile` there. */
  async function whileRenaming(id, newId, meanwhile) {
    const hold = deferred();
    let held = false;
    runner.setSpaceActHooksForTest({ atFileTree: async (at) => { if (at === id && !held) { held = true; hold.arrive(); await hold.promise; } } });
    const renaming = rename.renameSpaceAct(id, { newId });
    await hold.reached;
    try { return await meanwhile(); }
    finally {
      hold.release();
      const answer = await renaming;
      assert.equal(answer.status, 200, `fixture: the rename did not go through: ${JSON.stringify(answer)}`);
    }
  }

  it('the door refuses it, names both ids, and registers nothing', T, async () => {
    const { answer, registered } = await whileRenaming('ra-x', 'ra-y', async () => {
      const got = await requestRestore(modules.dataRouter, { backupId: backup.id });
      const entries = restoreEntries(loader).length;
      startRestoreActs(runner, loader);   // the outcome below is what counts where the door let it through
      return { answer: got, registered: entries };
    });
    await untilRunnerIdle(runner, loader);
    assert.deepEqual(await facts('ra-y'), ['ra-x-f'], 'the renamed space lost its records');
    assert.deepEqual([answer.status, answer.body?.code, registered], [409, 'restore_rename_stands', 0], JSON.stringify(answer.body));
    assert.match(answer.body.error, /'ra-x'[\s\S]*'ra-y'/, 'the answer does not name the space');
  });

  it('one that stands all the same drops nothing, and says why', T, async () => {
    const runs = await whileRenaming('rb-x', 'rb-y', async () => {
      runner.registerSpaceActSet({ kind: 'restore', localIds: ['rb-x'], backupId: backup.id, emptied: [], leftOut: [] });
      return startRestoreActs(runner, loader);
    });
    const [settled] = await Promise.all(runs);
    assert.deepEqual(await facts('rb-y'), ['rb-x-f'], 'the restore emptied the renamed space');
    assert.equal(settled.ok, false, 'the restore says it succeeded, and it restored nothing');
    assert.match(String(settled.error), /a rename gave it the id 'rb-y'/, 'it failed for another reason');
    const row = spaceRowsOfReport(await restoreReportBody(modules.dataRouter))['rb-x'];
    assert.deepEqual([row?.needsAbandon, /a rename gave it the id 'rb-y'/.test(row?.lastError ?? '')], [true, true],
      `the report does not say that this space cannot be restored: ${JSON.stringify(row)}`);
  });

  // `finish`: who ends the rename afterwards, its own repeat or another space's rename, which finishes a marker it meets.
  for (const [id, other, finish] of [['rd-x', null, 'its own repeat'], ['re-x', 'rf-x', 'the rename of another space']]) {
    it(`a rename that stopped after its records had moved keeps them, and is still finished by ${finish}`, T, async () => {
      const newId = id.replace('-x', '-y');
      const inTheWay = path.join(loader.getDataRoot(), 'files', newId);
      fs.mkdirSync(path.join(loader.getDataRoot(), 'files', id), { recursive: true });
      fs.mkdirSync(inTheWay, { recursive: true });
      fs.writeFileSync(path.join(inTheWay, 'stranger.txt'), 'x');
      const stopped = await rename.renameSpaceAct(id, { newId });
      assert.notEqual(stopped.status, 200, 'fixture: the rename went through');
      assert.equal(loader.getConfig().pendingSpaceOp?.spaceId, id, 'fixture: the rename left no marker');
      assert.deepEqual(await facts(newId), [`${id}-f`], 'fixture: the records have not moved');

      const { answer, settled } = await restoreAll();
      assert.equal(answer.status, 202, `a failed rename, which can stand for good, blocks every restore: ${JSON.stringify(answer.body)}`);
      assert.deepEqual(await door.coll(id, 'facts').countDocuments({}), 0, 'the restore made the collections again under the old id: no repeat of the rename can end now');
      assert.deepEqual(await facts(newId), [`${id}-f`], 'the moved records are gone');
      const own = settled.find(s => s.localId === id);
      assert.match(String(own?.error), /its rename to '[^']+' stopped part way/, `it failed for another reason: ${JSON.stringify(own)}`);
      assert.deepEqual(settled.filter(s => s !== own && !s.ok), [], 'a space with no rename was not restored');

      fs.rmSync(inTheWay, { recursive: true, force: true });
      const abandoned = await callDataDoor(modules.dataRouter, 'post', '/restore/abandon');
      assert.equal(abandoned.status, 200, JSON.stringify(abandoned.body));
      const ended = other ? await rename.renameSpaceAct(other, { newId: other.replace('-x', '-y') }) : await rename.renameSpaceAct(id, { newId });
      assert.equal(ended.status, 200, `the rename can no longer end: ${JSON.stringify(ended)}`);
      assert.ok(loader.getConfig().spaces.some(s => s.id === newId), 'the space did not get its new id');
      assert.deepEqual(await facts(newId), [`${id}-f`], 'the renamed space lost its records');
    });
  }

  it('a waiting restore still refuses a rename, and a failed rename refuses no restore', T, async () => {
    const { entryIds } = runner.registerSpaceActSet({ kind: 'restore', localIds: ['rc-x'], backupId: backup.id, emptied: [], leftOut: [] });
    assert.equal(entryIds.length, 1);
    const refused = await rename.renameSpaceAct('rc-x', { newId: 'rc-y' });
    assert.deepEqual([refused.status, refused.code], [409, 'space_being_restored'], JSON.stringify(refused));
    clearActEntries(loader);

    await seedActEntry(loader, { kind: 'rename', localId: 'rc-x', newId: 'rc-y', state: 'owed' });
    const taken = await requestRestore(modules.dataRouter, { backupId: backup.id, leaveOut: notServed() });
    assert.equal(taken.status, 202, `a failed rename, which can stand for good, blocks every restore: ${JSON.stringify(taken.body)}`);
    loader.mutateConfig(cfg => { cfg.pendingSpaceActs = (cfg.pendingSpaceActs ?? []).filter(e => e.kind !== 'rename'); });
    await settleRestoreActs(runner, loader);   // so that no run of it reaches the next case
  });

  it('once the rename has ended, a restore is taken and brings the records back', T, async () => {
    await door.coll('rc-x', 'facts').deleteMany({});
    const taken = await requestRestore(modules.dataRouter, { backupId: backup.id, leaveOut: notServed() });
    assert.equal(taken.status, 202, JSON.stringify(taken.body));
    await settleRestoreActs(runner, loader);
    assert.deepEqual(await facts('rc-x'), ['rc-x-f'], 'the restore brought nothing back');
  });
});
