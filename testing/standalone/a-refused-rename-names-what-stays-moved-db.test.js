/**
 * A refused rename that cannot be moved back whole says what stays under the new name, stays owed, and ends when it is repeated (Q-978, Q-1152).
 *
 * ## What is asserted
 *
 * When the move back is itself refused, the answer names the collection that stays under the new name and says to repeat
 * the rename, which then completes. It never says that the space stands whole, the marker and the act stay, so the space stays closed, and the new id
 * is not given to another space meanwhile. A repeat that is refused again says the same.
 *
 * The same holds when something makes the OLD name again after its data moved away (an index build creates a missing collection, a writer a missing
 * folder): what moved has no free place to go back to (Q-1152). And it holds for a files folder whose move ends only after its step was given up.
 *
 * What a refusal at each step leaves when everything can be moved back is `a-refused-rename-is-moved-back-whole-db`.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/a-refused-rename-names-what-stays-moved-db.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mongoSkipReason } from './_mongo-harness.mjs';
import {
  ACTIVITY, LEAK, assertRetryCompletes, assertStoreAnswer, chunkDirOf, closeRefusedRenames, db, dirOf, door, failTheCommitOf, failure, faults,
  forgetTheCaseBefore, getConfig, idOf, lateFile, openRefusedRenames, refused, refusedAfter, removeDir, rest, standing, strangerDir, whereIs,
} from './_refused-rename.mjs';

const skip = await mongoSkipReason();
/** One space per case: a refused rename leaves its mark on the space, and the next case must not read it. */
const CASES = ['undo', 'split', 'repeat', 'commitwrite', 'markerclear', 'markerother', 'againcoll', 'againfiles', 'againchunks', 'latelanded', 'latehangs', 'repeatuploads'];

describe('a refused rename names what stays moved', { skip }, () => {
  before(() => openRefusedRenames('rfstays', CASES));
  after(closeRefusedRenames);
  beforeEach(forgetTheCaseBefore);

  it('the move back is refused too: the answer names what stays under the new name and how to finish, and the repeated rename completes', async () => {
    const stranger = (newId) => path.join(dirOf(newId), 'keep.txt');
    const r = await refused('undo', (newId, cols) => {
      // A step of ours refuses (the files directory), and every collection's move back is refused: the last one moved is the first asked.
      fs.mkdirSync(dirOf(newId), { recursive: true });
      fs.writeFileSync(stranger(newId), 'not this space\'s');
      for (const c of cols) faults.fail('rename', `${newId}_${c}`, failure(`back-${c}`));
    });
    assert.equal(r.a.status, 500, `answered ${r.a.status}, not 500: ${r.a.raw}`);
    assert.ok(!LEAK.test(r.a.raw), `the answer holds the driver's text: ${r.a.raw}`);
    for (const c of r.collections) {
      assert.ok(r.a.raw.includes(`${r.newId}_${c}`), `the answer does not name ${r.newId}_${c}, which stays under the new name: ${r.a.raw}`);
    }
    assert.match(r.a.raw, /repeat the same rename/i, `the answer does not say how to finish: ${r.a.raw}`);
    assert.deepEqual(r.where[r.newId].collections, r.collections, `what stays under the new name is not what the answer says: ${JSON.stringify(r.where[r.newId].collections)}`);
    // Something stays moved: the rename stays owed with its marker, so the space stays closed until it is finished.
    assert.equal(standing(r.id).act, 'rename', 'a rename that left collections under the new name no longer stands as an act');
    assert.equal(getConfig().pendingSpaceOp?.newId, r.newId, 'the marker of a rename that left collections under the new name is gone');
    fs.rmSync(dirOf(r.newId), { recursive: true, force: true });
    await assertRetryCompletes('undo', r);
  });

  it('the store refuses the move and the move back: it answers as the store (503), the marker stays, and the repeated rename completes', async () => {
    let armed;
    const r = await refused('split', (newId, cols, token, last) => {
      const forward = last;
      faults.fail('rename', forward, failure(token));
      for (const c of cols) faults.fail('rename', `${newId}_${c}`, failure(`back-${c}`));
      armed = [['rename', forward]];
    });
    assertStoreAnswer('split', r, armed);
    assert.equal(getConfig().pendingSpaceOp?.newId, r.newId, 'the marker of a rename that could not be moved back is gone: nothing says it is unfinished');
    assert.ok(r.where[r.newId].collections.length > 0, 'nothing stays under the new name, so the move back was not the one refused');
    await assertRetryCompletes('split', r);
  });

  it('a repeated rename refused again never claims the space whole while the earlier attempt\'s collections stand under the new name, and its id is not given away meanwhile', async () => {
    const r = await refused('repeat', (newId, cols) => {
      strangerDir(newId);
      for (const c of cols) faults.fail('rename', `${newId}_${c}`, failure(`back-${c}`));
    });
    assert.equal(r.a.status, 500, `the first attempt answered ${r.a.status}: ${r.a.raw}`);
    assert.deepEqual(r.where[r.newId].collections, r.collections, 'the first attempt left nothing under the new name, so its move back was not refused');
    // The new id belongs to the rename that stands: a space created under it would meet the collections already there.
    const created = await rest('POST', '/api/spaces', { id: r.newId, label: 'taken' });
    assert.equal(created.status, 409, `a space was created under the id a standing rename moved collections to: ${created.status} ${created.raw}`);
    assert.ok(!getConfig().spaces.some(s => s.id === r.newId), 'the refused create is in the config');
    // The same rename again, refused at the same step. It moves back what it moved itself; the first attempt's collections stay under
    // the new name, and the answer says so and keeps the marker.
    faults.clear();
    const again = await r.ask();
    assert.equal(again.status, 500, `the repeat answered ${again.status}: ${again.raw}`);
    assert.ok(!/stands whole/.test(again.raw), `the repeat says the space stands whole while its collections stand under the new name: ${again.raw}`);
    assert.match(again.raw, /repeat the same rename/i, `the repeat does not say how to finish: ${again.raw}`);
    assert.equal(getConfig().pendingSpaceOp?.newId, r.newId, 'the repeat cleared the marker of a rename that stays under the new name');
    assert.equal(standing(r.id).act, 'rename', 'the repeat ended the act of a rename that stays under the new name');
    assert.deepEqual((await whereIs(r.id, r.newId))[r.newId].collections, r.collections, 'the collections of the first attempt are no longer under the new name');
    fs.rmSync(dirOf(r.newId), { recursive: true, force: true });
    await assertRetryCompletes('repeat', r);
  });

  it('the config write that commits the rename fails and the move back is refused: the config is read again, so it still names the space by its old id and the same rename completes', async () => {
    const id = idOf('commitwrite');
    const newId = `${id}-moved`;
    const proto = Object.getPrototypeOf(door.mongo.col('probe'));
    const realBulk = proto.bulkWrite;
    let commit;
    proto.bulkWrite = async function plant(...args) {
      if (this.collectionName === ACTIVITY) commit ??= failTheCommitOf(newId);
      return realBulk.apply(this, args);
    };
    try {
      const r = await refused('commitwrite', (n, cols) => { for (const c of cols) faults.fail('rename', `${n}_${c}`, failure(`back-${c}`)); });
      assert.equal(commit?.failed(), 1, 'the commit\'s config write was not failed, so the rename never reached its commit');
      assert.deepEqual(getConfig().spaces.map(s => s.id).filter(s => s === id || s === newId), [id], 'the config in memory names the space by its new id although the file does not');
      assert.ok(r.where[newId].collections.length > 0, 'nothing stays under the new name, so the move back was not the one refused');
      await assertRetryCompletes('commitwrite', r);
    } finally {
      commit?.lift();
      proto.bulkWrite = realBulk;
    }
  });

  it('the marker cannot be cleared after a full move back: the rename stays owed, the answer says so, and another space\'s rename does not finish it behind that answer', async () => {
    const id = idOf('markerclear');
    const newId = `${id}-moved`;
    const realWrite = fs.writeFileSync;
    let armed = false, failed = 0;
    // The write that records the marker names the new id and arms the fault; the next write of config.json without a marker (the clear) fails, once.
    const plant = () => {
      strangerDir(newId);
      fs.writeFileSync = function failMarkerClear(file, data, ...rest) {
        if (String(file).endsWith('config.json.tmp')) {
          const s = String(data);
          if (s.includes('"pendingSpaceOp"') && s.includes(newId)) armed = true;
          else if (armed && failed === 0 && !s.includes('"pendingSpaceOp"')) {
            failed++;
            throw Object.assign(new Error('EIO: i/o error, write'), { code: 'EIO', syscall: 'write' });
          }
        }
        return realWrite.call(this, file, data, ...rest);
      };
    };
    let r;
    try {
      r = await refused('markerclear', plant);
    } finally {
      fs.writeFileSync = realWrite;
    }
    assert.equal(failed, 1, 'the marker clear was not failed, so the rename never reached it');
    assert.equal(r.a.status, 500, `answered ${r.a.status}: ${r.a.raw}`);
    assert.ok(!/stands whole/.test(r.a.raw), `the answer says the space stands whole while its marker stands: ${r.a.raw}`);
    assert.match(r.a.raw, /repeat the same rename/i, `the answer does not say how to finish: ${r.a.raw}`);
    assert.equal(getConfig().pendingSpaceOp?.newId, newId, 'the marker is not standing');
    assert.equal(standing(id).act, 'rename', 'the act of a rename whose marker stands has ended: the space refuses writes with nothing owed');
    // The cause (the directory under the new name) still stands: another space's rename settles the marker first and cannot finish it.
    const other = await rest('PATCH', `/api/spaces/${idOf('markerother')}/rename`, { newId: `${idOf('markerother')}-moved` });
    assert.notEqual(other.status, 200, `another space's rename finished the refused rename behind its answer: ${other.raw}`);
    assert.deepEqual(getConfig().spaces.map(s => s.id).filter(s => s === id || s === newId), [id], 'the refused rename was rolled forward');
    fs.rmSync(dirOf(newId), { recursive: true, force: true });
    await assertRetryCompletes('markerclear', r);
  });

  for (const [c, what, makeAgain, takeAway, left, staysMoved] of [
    ['againcoll', 'a collection', (id) => db.createCollection(`${id}_facts`), (id) => db.collection(`${id}_facts`).drop(),
      (newId) => `collection ${newId}_facts`, (at) => at.factSpaceIds.length === 1],
    ['againfiles', 'the files folder, with a file in it', (id) => lateFile(dirOf(id)), (id) => removeDir(dirOf(id)),
      (newId) => `files directory of ${newId}`, (at) => at.dir],
    ['againchunks', 'the upload folder, with an upload in it', (id) => lateFile(chunkDirOf(id)), (id) => removeDir(chunkDirOf(id)),
      (newId) => `chunk uploads directory of ${newId}`, (at) => at.chunks],
  ]) {
    it(`${what} is made again under the old name before the rename is refused: the answer names what stays under the new name, the marker stays, and the repeated rename completes`, async () => {
      const r = await refusedAfter(c, makeAgain);
      assert.ok(staysMoved(r.where[r.newId]), `${c}: the moved data is not under '${r.newId}', so this case shows nothing: ${JSON.stringify(r.where)}`);
      assert.ok(!r.lines.some(l => /stands whole/.test(l)), `${c}: the log says the space stands whole while its data is under '${r.newId}'`);
      assert.equal(r.a.status, 500, `${c}: answered ${r.a.status}, not 500: ${r.a.raw}`);
      assert.ok(r.a.raw.includes(left(r.newId)), `${c}: the answer does not name '${left(r.newId)}': ${r.a.raw}`);
      assert.match(r.a.raw, /made again|EEXIST/, `${c}: the answer does not say what stands in the way, and every repeat fails on it: ${r.a.raw}`);
      assert.equal(standing(r.id).marker?.newId, r.newId, `${c}: the marker is gone: nothing says the rename is unfinished`);
      assert.equal(standing(r.id).act, 'rename', `${c}: the act of an unfinished rename has ended`);
      await takeAway(r.id);
      await assertRetryCompletes(c, r);
    });
  }

  it('the repeat of a refused rename keeps the uploads it had moved and those that came under the old name since', async () => {
    const r = await refusedAfter('repeatuploads', (id) => lateFile(path.join(chunkDirOf(id), 'u2')));
    assert.ok(r.where[r.newId].chunks, 'the first attempt left no uploads under the new name, so this case shows nothing');
    await assertRetryCompletes('repeatuploads', r);
    assert.ok(fs.existsSync(path.join(chunkDirOf(r.newId), 'u2', 'late.txt')), 'the upload that came under the old name is lost');
  });

  /**
   * {@link refusedAfter} for a files folder whose move does not end within the act's bound. The call cannot be cancelled, so it goes on: `meanwhile(id, land)`
   * runs at the last store step, and `land()` lets the move happen and waits for it. The bound is lifted when the held call begins, so it ends no other step.
   */
  async function refusedWithSlowFolder(c, meanwhile) {
    const { setSpaceActKnobsForTest } = await import('../../server/dist/spaces/space-act-runner.js');
    const realRename = fs.promises.rename;
    let letGo, landed;
    const gate = new Promise(resolve => { letGo = resolve; });
    fs.promises.rename = function slowFolder(from, to) {
      if (from !== dirOf(idOf(c)) || landed) return realRename.call(this, from, to);
      setSpaceActKnobsForTest(null);
      landed = gate.then(() => realRename.call(this, from, to));
      return landed;
    };
    const land = async () => { letGo(); await landed; };
    setSpaceActKnobsForTest({ SPACE_ACT_FS_MS: 1000 });   // the looks at both folders, in the same step before the held call, are real and need their time
    try {
      const r = await refusedAfter(c, (id) => meanwhile(id, land), { stepFails: true });
      assert.ok(landed, `${c}: the folder's move never began, so nothing was slow`);
      return { r, land };
    } finally {
      setSpaceActKnobsForTest(null);
      fs.promises.rename = realRename;
    }
  }
  const assertUnfinished = (c, r) => {
    assert.ok(!r.lines.some(l => /stands whole/.test(l)), `${c}: the log says the space stands whole although its files folder went to '${r.newId}'`);
    assert.equal(r.a.status, 500, `${c}: answered ${r.a.status}, not 500: ${r.a.raw}`);
    assert.ok(r.a.raw.includes(`files directory of ${r.newId}`), `${c}: the answer does not name the files folder: ${r.a.raw}`);
    assert.equal(standing(r.id).marker?.newId, r.newId, `${c}: the marker is gone: nothing says the rename is unfinished`);
  };

  it('a files folder that moves after its step was given up, with a new one made in its old place, is named as moved', async () => {
    const { r } = await refusedWithSlowFolder('latelanded', async (id, land) => { await land(); lateFile(dirOf(id)); });
    assert.ok(r.where[r.newId].dir, `the files are not under '${r.newId}', so this case shows nothing`);
    assertUnfinished('latelanded', r);
    removeDir(dirOf(r.id));
    await assertRetryCompletes('latelanded', r);
  });

  it('a files folder whose move is still running when the rename is refused is never said to be back', async () => {
    const { r, land } = await refusedWithSlowFolder('latehangs', () => {});
    await land();
    assertUnfinished('latehangs', r);
    await assertRetryCompletes('latehangs', r);
  });
});
