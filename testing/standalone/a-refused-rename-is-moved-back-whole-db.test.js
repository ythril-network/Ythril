/**
 * A rename the store refused leaves the space whole under its OLD name, at whichever step it was refused (Q-978).
 *
 * ## The finding
 *
 * `POST /api/space_rename` under an unsatisfiable write concern answered the store's refusal, and had moved the space's
 * collections first: its records sat under the new name, its files directory under the old one, its counter, change-feed
 * floor and scan cursors under either, and every document still carried the old `spaceId` (the repair of that field swallowed
 * its own failure). The answer said none of this. The owner had a broken space and nothing that showed it.
 *
 * ## What is asserted
 *
 * A write is failed at each step of the rename that can refuse it: one collection's move (the last one, with the others
 * already moved), the `spaceId` rewrite, the counter document, the change-feed floor, the reindex run, the files directory
 * (a non-empty directory under the new name, which the rename never overwrites) and the config commit that ends the rename.
 * After the refusal:
 *
 * - every collection of the space sits under the old name and none under the new one; the files directory, the counter, the
 *   floor and the scan cursors too, and every document carries the old `spaceId`; the config still names the old id;
 * - what stood under the new name before the rename (the directory above) is not touched by the move back;
 * - the answer is the one the failure had before (503 retryable for a store failure, in our words), and the fault fired;
 * - the same rename, repeated once the fault is lifted, completes and leaves everything under the new name.
 *
 * What the answer says when a part cannot be moved back is `a-refused-rename-names-what-stays-moved-db`.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/a-refused-rename-is-moved-back-whole-db.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { logLinesDuring } from './_log-lines.mjs';
import {
  ACTIVITY, COUNTERS, FLOORS, assertRetryCompletes, assertStoreAnswer, assertWhole, closeRefusedRenames, db, dirOf, door, failure, faults,
  forgetTheCaseBefore, idOf, mutateConfig, openRefusedRenames, refused, refusedAfter, standing, strangerDir,
} from './_refused-rename.mjs';

const skip = await mongoSkipReason();
/** One space per case: a refused rename leaves its mark on the space, and the next case must not read it. */
const CASES = ['collection', 'repair', 'counter', 'floor', 'reindex', 'tree', 'commit', 'mcp',
  'landcoll', 'landcounter', 'landfloor', 'keptcounter', 'leftover', 'usage', 'warns', 'againempty'];

describe('a refused rename leaves the space whole', { skip }, () => {
  before(() => openRefusedRenames('rfwhole', CASES));
  after(closeRefusedRenames);
  beforeEach(forgetTheCaseBefore);

  const storeCases = [
    ['collection', 'the last collection of the space refuses its move, the others already moved', (newId, cols, token, last) => {
      const name = last;
      faults.fail('rename', name, failure(token));
      return [['rename', name]];
    }],
    ['repair', 'the spaceId rewrite of the moved documents refuses', (newId, cols, token) => {
      faults.fail('updateMany', `${newId}_facts`, failure(token));
      return [['updateMany', `${newId}_facts`]];
    }],
    ['counter', 'the counter document refuses its move', (newId, cols, token) => {
      faults.fail('replaceOne', COUNTERS, failure(token));
      return [['replaceOne', COUNTERS]];
    }],
    ['floor', 'the change-feed floor refuses its move', (newId, cols, token) => {
      faults.fail('updateOne', FLOORS, failure(token));
      return [['updateOne', FLOORS]];
    }],
    ['reindex', 'the reindex run refuses to follow its space', (newId, cols, token) => {
      faults.fail('updateOne', `${newId}_reindex_run`, failure(token));
      return [['updateOne', `${newId}_reindex_run`]];
    }],
  ];
  for (const [c, what, arm] of storeCases) {
    it(`${what}: the space is whole under its old name, the answer is 503, and the retry completes`, async () => {
      let armed;
      const r = await refused(c, (newId, cols, token, last) => { armed = arm(newId, cols, token, last); });
      assertStoreAnswer(c, r, armed);
      assertWhole(c, r.where, { home: r.id, away: r.newId, collections: r.collections });
      assert.deepEqual(standing(r.id), { marker: null, act: null }, `${c}: a rename moved fully back still stands as an act or a marker`);
      assert.ok(!r.lines.some(l => /did not complete; it is retried automatically/.test(l)), `${c}: the log says a rename that moved fully back is retried automatically`);
      await assertRetryCompletes(c, r);
    });
  }

  it('MCP: the same refusal leaves the space whole too', async () => {
    let armed;
    const r = await refused('mcp', (newId, cols, token, last) => {
      const name = last;
      faults.fail('rename', name, failure(token));
      armed = [['rename', name]];
    }, { via: 'MCP' });
    assertStoreAnswer('mcp', r, armed);
    assertWhole('mcp', r.where, { home: r.id, away: r.newId, collections: r.collections });
    await assertRetryCompletes('mcp', r);
  });

  it('the files directory refuses (a non-empty one stands under the new name): the space is whole, that directory is untouched, the answer says nothing moved', async () => {
    const stranger = (newId) => path.join(dirOf(newId), 'keep.txt');
    const r = await refused('tree', (newId) => {
      fs.mkdirSync(dirOf(newId), { recursive: true });
      fs.writeFileSync(stranger(newId), 'not this space\'s');
    });
    assert.equal(r.a.status, 500, `answered ${r.a.status}, not 500: ${r.a.raw}`);
    assert.match(r.a.raw, /was not renamed/, `the answer does not say the rename did not happen: ${r.a.raw}`);
    assert.ok(!/will be resumed/.test(r.a.raw), `the answer promises a resume of a rename that was moved back: ${r.a.raw}`);
    assertWhole('tree', r.where, { home: r.id, away: r.newId, collections: r.collections });
    // Everything is back: the rename was refused and is over. Its act ends (the space takes writes again, nothing is queued, nothing is
    // retried behind the caller's back) and the user repeats the rename. A refusal that moved everything back says so in the log.
    assert.deepEqual(standing(r.id), { marker: null, act: null }, 'a rename moved fully back still stands as an act or a marker, so the space stays closed to writes');
    assert.ok(!r.lines.some(l => /did not complete; it is retried automatically/.test(l)), `the log says a rename that moved fully back is retried automatically: ${JSON.stringify(r.lines.filter(l => /retried automatically/.test(l)))}`);
    assert.ok(r.lines.some(l => /was refused/.test(l) && /moved back/.test(l)),`the log says nothing of the move back: ${JSON.stringify(r.lines.filter(l => /rename/i.test(l)))}`);
    assert.equal(fs.readFileSync(stranger(r.newId), 'utf8'), 'not this space\'s', 'the move back touched the directory that stood under the new name');
    fs.rmSync(dirOf(r.newId), { recursive: true, force: true });
    await assertRetryCompletes('tree', r);
  });

  it('the config commit that ends the rename refuses: the space is whole under its old name', async () => {
    // The last store step of a rename moves the usage history. At that step the new id becomes a retired proxy id, once: the commit
    // that follows refuses it (409), and the retry's, with the reservation lifted, does not.
    const newId = `${idOf('commit')}-moved`;
    const proto = Object.getPrototypeOf(door.mongo.col('probe'));
    const realBulk = proto.bulkWrite;
    let planted = false;
    proto.bulkWrite = async function plant(...args) {
      if (this.collectionName === ACTIVITY && !planted) {
        planted = true;
        mutateConfig(cfg => { cfg.retiredSpaceIds = [...(cfg.retiredSpaceIds ?? []), newId]; });
      }
      return realBulk.apply(this, args);
    };
    try {
      const r = await refused('commit', () => {});
      mutateConfig(cfg => { cfg.retiredSpaceIds = (cfg.retiredSpaceIds ?? []).filter(s => s !== newId); });
      assert.ok(planted, 'the rename never reached its last store step, so its commit was not failed');
      assert.equal(r.a.status, 409, `the commit's refusal was answered ${r.a.status}, not 409: ${r.a.raw}`);
      assertWhole('commit', r.where, { home: r.id, away: r.newId, collections: r.collections });
      await assertRetryCompletes('commit', r);
    } finally {
      proto.bulkWrite = realBulk;
    }
  });

  for (const [c, what, method, name] of [
    ['landcoll', 'a collection', 'rename', (id) => `${id}_files`],
    ['landcounter', 'the counter document (its copy was written, the old one never deleted)', 'replaceOne', () => COUNTERS],
    ['landfloor', 'the change-feed floor (its copy was written, the old one never deleted)', 'updateOne', () => FLOORS],
  ]) {
    it(`a step that wrote and then failed is moved back too: ${what}`, async () => {
      let armed;
      const r = await refused(c, () => {
        const n = name(idOf(c));
        faults.fail(method, n, failure(`landed-${c}`), { land: true });
        armed = [[method, n]];
      });
      assertStoreAnswer(c, r, armed);
      assertWhole(c, r.where, { home: r.id, away: r.newId, collections: r.collections });
      await assertRetryCompletes(c, r);
    });
  }

  it('a counter a deleted space kept under the new id survives a refused rename, and the space\'s own counter is back under its name', async () => {
    const r = await refused('keptcounter', async (newId) => {
      await db.collection(COUNTERS).replaceOne({ _id: newId }, { _id: newId, seq: 50 }, { upsert: true });
      strangerDir(newId);
    });
    assert.equal(r.a.status, 500, `answered ${r.a.status}: ${r.a.raw}`);
    assert.deepEqual(await db.collection(COUNTERS).findOne({ _id: r.newId }), { _id: r.newId, seq: 50 }, 'the move back took or rewrote the counter the new id already held');
    assert.deepEqual(await db.collection(COUNTERS).findOne({ _id: r.id }), { _id: r.id, seq: 7 }, 'the space\'s own counter is not back as it was');
    assertWhole('keptcounter', { ...r.where, [r.newId]: { ...r.where[r.newId], counter: false } }, { home: r.id, away: r.newId, collections: r.collections });
    fs.rmSync(dirOf(r.newId), { recursive: true, force: true });
    await db.collection(COUNTERS).deleteOne({ _id: r.newId });
    await assertRetryCompletes('keptcounter', r);
  });

  it('a document in a collection under the new name that the rename did not move keeps its spaceId through a refusal, and gets the new one when the rename succeeds', async () => {
    const ghost = (newId) => db.collection(`${newId}_notes`).findOne({ _id: 'ghost' });
    const r = await refused('leftover', async (newId) => {
      await db.collection(`${newId}_notes`).insertOne({ _id: 'ghost', spaceId: 'ghost' });
      strangerDir(newId);
    });
    assert.equal(r.a.status, 500, `answered ${r.a.status}: ${r.a.raw}`);
    assertWhole('leftover', r.where, { home: r.id, away: r.newId, collections: r.collections });
    assert.equal((await ghost(r.newId))?.spaceId, 'ghost', 'the rename rewrote the spaceId of a document it never moved');
    fs.rmSync(dirOf(r.newId), { recursive: true, force: true });
    faults.clear();
    const done = await r.ask();
    assert.equal(done.status, 200, `the rename did not complete: ${done.raw}`);
    assert.equal((await ghost(r.newId))?.spaceId, r.newId, 'a rename that succeeds no longer rewrites the spaceId of the documents under the new name');
  });

  it('usage counted for the old id while a refused rename ran is kept by its move back', async () => {
    const id = idOf('usage');
    const bucketId = `${id}:2026-01-01T00`;
    const proto = Object.getPrototypeOf(door.mongo.col('probe'));
    const realBulk = proto.bulkWrite;
    let flushed = 0;
    // A flush of the old id's reads after its buckets moved: the `$inc` upsert every flush makes. Landed after the slice that deletes the old rows.
    proto.bulkWrite = async function flushAfterTheMove(...args) {
      const out = await realBulk.apply(this, args);
      if (this.collectionName === ACTIVITY && flushed === 0 && Array.isArray(args[0]) && args[0].some(op => op.deleteOne)) {
        flushed++;
        await this.updateOne({ _id: bucketId }, { $inc: { 'calls.recall.n': 5, 'calls.recall.answered': 2, 'calls.recall.unscored': 1 }, $setOnInsert: { space: id, bucket: '2026-01-01T00', bucketAt: new Date() } }, { upsert: true });
      }
      return out;
    };
    try {
      const r = await refused('usage', async (newId) => {
        strangerDir(newId);
        await db.collection(ACTIVITY).replaceOne({ _id: bucketId }, { _id: bucketId, space: id, bucket: '2026-01-01T00', bucketAt: new Date(),
          calls: { recall: { n: 1, answered: 1, sumTopScore: 0.5, sumMs: 10, over1s: 0, maxMs: 10 } } }, { upsert: true });
      });
      assert.equal(flushed, 1, 'the usage step never ran its delete, so no flush was made after it');
      assert.equal(r.a.status, 500, `answered ${r.a.status}: ${r.a.raw}`);
      const back = await db.collection(ACTIVITY).findOne({ _id: bucketId });
      assert.equal(back?.calls?.recall?.n, 6, `the usage counted while the rename ran is lost: ${JSON.stringify(back?.calls)}`);
      // The bucket was stored before `unscored` existed, so its one answered call had a score; the flush adds one without, of its two answered.
      assert.deepEqual([back?.calls?.recall?.answered, back?.calls?.recall?.unscored], [3, 1], `the calls the mean score is taken over are miscounted: ${JSON.stringify(back?.calls)}`);
      assert.equal(back?.calls?.recall?.maxMs, 10, `the slowest call is not kept: ${JSON.stringify(back?.calls)}`);
      assert.equal(await db.collection(ACTIVITY).findOne({ _id: `${r.newId}:2026-01-01T00` }), null, 'a bucket stays under the new id');
      fs.rmSync(dirOf(r.newId), { recursive: true, force: true });
    } finally {
      proto.bulkWrite = realBulk;
    }
  });

  it('an empty files folder made again under the old name does not stop the move back: the space is whole', async () => {
    const r = await refusedAfter('againempty', (id) => fs.mkdirSync(dirOf(id), { recursive: true }), { idGiven: true });
    assert.equal(r.a.status, 409, `answered ${r.a.status}, not the commit's 409: ${r.a.raw}`);
    assertWhole('againempty', r.where, { home: r.id, away: r.newId, collections: r.collections });
    assert.deepEqual(standing(r.id), { marker: null, act: null }, 'a rename moved fully back still stands as an act or a marker');
    await assertRetryCompletes('againempty', r);
  });

  it('a refused rename logs neither the repair of the move back nor an index build on a collection that moved away', async () => {
    const r = await refused('warns', (newId) => strangerDir(newId));
    assert.equal(r.a.status, 500, `answered ${r.a.status}: ${r.a.raw}`);
    assertWhole('warns', r.where, { home: r.id, away: r.newId, collections: r.collections });
    // The rewrite of the move back puts the old id on documents the rename itself had given the new one: nothing was left stale, so nothing is warned of.
    const repair = r.lines.filter(l => l.includes(`Space '${r.id}': repaired`));
    assert.deepEqual(repair, [], 'the move back warns of a repair of documents the refused rename itself changed');
    fs.rmSync(dirOf(r.newId), { recursive: true, force: true });
    // An index build for a collection that no longer stands is not a failed index: the collections of a refused rename leave and come back.
    const { ensureCollectionSearchIndexes } = await import('../../server/dist/spaces/vector-index.js');
    const { result: outcome, lines } = await logLinesDuring(() => ensureCollectionSearchIndexes('rf-nowhere', 'facts', false));
    assert.equal(outcome, 'failed', `the build for a collection that is not there answered ${outcome}, so search never reached the create`);
    assert.deepEqual(lines.filter(l => /Failed to create vector search index/.test(l)), [], 'a collection that is not there is reported as a failed index');
  });
});
