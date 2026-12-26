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
 * already moved), the `spaceId` rewrite, the counter document, the change-feed floor and the reindex run; and a write that
 * landed is answered as failed. After the refusal:
 *
 * - every collection of the space sits under the old name and none under the new one; the files directory, the counter, the
 *   floor and the scan cursors too, and every document carries the old `spaceId`; the config still names the old id;
 * - the answer is the one the failure had before (503 retryable for a store failure, in our words), and the fault fired;
 * - the same rename, repeated once the fault is lifted, completes and leaves everything under the new name.
 *
 * What a refusal by the files directory or by the config commit leaves is
 * `a-rename-its-files-or-its-commit-refuses-is-moved-back-whole-db`; what the answer says when a part cannot be moved back is
 * `a-refused-rename-names-what-stays-moved-db`.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/a-refused-rename-is-moved-back-whole-db.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import {
  COUNTERS, FLOORS, assertRetryCompletes, assertStoreAnswer, assertWhole, closeRefusedRenames, failure, faults, forgetTheCaseBefore, idOf,
  openRefusedRenames, refused, standing,
} from './_refused-rename.mjs';

const skip = await mongoSkipReason();
/** One space per case: a refused rename leaves its mark on the space, and the next case must not read it. */
const CASES = ['collection', 'repair', 'counter', 'floor', 'reindex', 'mcp', 'landcoll', 'landcounter', 'landfloor'];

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
});
