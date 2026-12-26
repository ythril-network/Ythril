/**
 * While a rename of a space is not over, no start, no repeating pass and no initialisation makes a collection under its old id (Q-1152).
 *
 * ## What it prevents
 *
 * A rename of x to y moves x's collections one by one. When it stops part way, a part of the space stands under y and the rest under x. A start, and every
 * pass that builds an index, created the collections that had moved anew, empty, under x. The store moves nothing onto a collection that stands, so the
 * rename could never end and the space stayed closed to writes.
 *
 * ## What is asserted
 *
 *  - A start leaves the moved collections alone, does its work for every other space, and the rename then ends with every document under y and
 *    y complete. A rename that begins while x is being initialised stops that work, which is done under y once it has ended,
 *    also when it ends before that work does. When that rename is moved back and the next attempt fails, x stays owed.
 *  - So does every repeating pass, after a failed rename and in the middle of a running one.
 *
 * How a rename that failed part way ends is `a-rename-that-failed-part-way-always-ends-db`. That every door which makes a collection asks first is
 * `nothing-creates-a-collection-a-rename-is-taking-away`.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/nothing-is-made-under-the-old-id-while-a-rename-stands-db.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { waitFor } from '../_shared/wait-for.mjs';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { untilRunnerIdle } from './_space-act-harness.mjs';
import {
  PASSES, T, assertWholeUnder, closeRenameSpaces, db, failPartWay, forgetTheCaseBefore, lifecycle, loader, names, openRenameSpaces, renameMod, runner, seed,
} from './_interrupted-rename.mjs';

const skip = await mongoSkipReason();
/** One space per case: a failed rename leaves its data under two names. `io-x` is the space no rename names. */
const IDS = ['ia-x', 'ib-x', 'ic-x', 'io-x', 'ir-x', 'is-x', 'iy-x', 'iz-x'];

describe('nothing is made under the old id while a rename stands', { skip }, () => {
  before(() => openRenameSpaces('renamemakes', IDS));
  after(closeRenameSpaces);
  beforeEach(forgetTheCaseBefore);

  it('1. a start creates nothing under the old id, serves every other space, and the rename then ends with the new space complete', T, async () => {
    await seed('ia-x');
    await failPartWay('ia-x', 'ia-y');
    // What a start makes when it is missing: for another space at the start, for the renamed one when its rename has ended.
    await db.collection('io-x_conflicts').drop().catch(() => {});
    await db.collection('ia-x_conflicts').drop().catch(() => {});
    await db.collection('ia-y_conflicts').drop().catch(() => {});
    const before = await names('ia-x');
    await lifecycle.initAllSpaces();
    assert.deepEqual(await names('ia-x'), before, 'the start made collections under the old id of a rename that is not over');
    assert.ok((await names('io-x')).includes('conflicts'), 'the start left out a space no rename names');
    await lifecycle.reconcilePendingSpaceOp();
    await assertWholeUnder('ia-x', 'ia-y');
    assert.ok((await names('ia-y')).includes('conflicts'), 'the space left out at the start was not completed when its rename ended');
  });

  it('15. a space whose rename begins while it is being initialised gets nothing more under the old id, and is completed when the rename has ended', T, async () => {
    await seed('ir-x');
    for (const part of ['conflicts', 'dupe_candidates']) await db.collection(`ir-x_${part}`).drop();
    const proto = Object.getPrototypeOf(db);
    const real = proto.createCollection;
    const made = [];
    proto.createCollection = async function renamedMeanwhile(name, ...rest) {
      if (name.startsWith('ir-x_')) made.push(name);
      const answer = await real.call(this, name, ...rest);
      if (name.startsWith('ir-x_')) loader.mutateConfig(cfg => { cfg.pendingSpaceOp ??= { type: 'rename', spaceId: 'ir-x', newId: 'ir-y', startedAt: new Date().toISOString() }; });
      return answer;
    };
    try { await lifecycle.initAddedSpaces({ added: ['ir-x'], reservedBefore: [], audit: () => {}, rearm: async () => {} }); }
    finally { proto.createCollection = real; }
    assert.equal(made.length, 1, `made under the old id after its rename began: ${made.slice(1)}`);
    assert.ok(lifecycle.spacesOwedInit().includes('ir-x'), 'an init the rename cut short counts as done');
    await lifecycle.reconcilePendingSpaceOp();
    await assertWholeUnder('ir-x', 'ir-y');
    const parts = await names('ir-y');
    assert.deepEqual(['conflicts', 'dupe_candidates'].filter(p => !parts.includes(p)), [], 'the space cut short was not completed when its rename ended');
  });

  it('16. nor when that rename also ends before the initialisation does: nothing is made under an id no space has', T, async () => {
    await seed('is-x');
    for (const part of ['conflicts', 'dupe_candidates']) await db.collection(`is-x_${part}`).drop();
    const proto = Object.getPrototypeOf(db);
    const real = proto.createCollection;
    const made = [];
    let answer;
    proto.createCollection = async function renamedMeanwhile(name, ...rest) {
      const result = await real.call(this, name, ...rest);
      if (name.startsWith('is-x_')) made.push(name);
      if (name.startsWith('is-x_') && !answer) {
        answer = {};
        answer = await renameMod.renameSpaceAct('is-x', { newId: 'is-y' });
      }
      return result;
    };
    try { await lifecycle.initAddedSpaces({ added: ['is-x'], reservedBefore: [], audit: () => {}, rearm: async () => {} }); }
    finally { proto.createCollection = real; }
    assert.equal(answer?.status, 200, `fixture: the rename did not go through: ${JSON.stringify(answer)}`);
    assert.equal(made.length, 1, `made under the old id after its rename had ended: ${made.slice(1)}`);
    await untilRunnerIdle(runner, loader);
    await waitFor(async () => (await names('is-y')).includes('dupe_candidates') && !lifecycle.spacesOwedInit().includes('is-y'), 30_000, 100, undefined,
      { what: 'the space is completed under its new id' });
    await assertWholeUnder('is-x', 'is-y');
    assert.ok(!lifecycle.spacesOwedInit().includes('is-x'), 'an id no space has is still owed an init');
  });

  it('2. no repeating pass creates anything under the old id, after a failed rename', T, async () => {
    await seed('ib-x');
    await failPartWay('ib-x', 'ib-y');
    const before = await names('ib-x');
    for (const [what, pass] of Object.entries(PASSES)) {
      await pass();
      assert.deepEqual(await names('ib-x'), before, `${what} made collections under the old id of a rename that is not over`);
    }
    await lifecycle.reconcilePendingSpaceOp();
    await assertWholeUnder('ib-x', 'ib-y');
  });

  it('3. nor in the middle of a running one', T, async () => {
    await seed('ic-x');
    const made = {};
    // The file step comes after every collection moved.
    runner.setSpaceActHooksForTest({ atFileTree: async (id) => {
      if (id !== 'ic-x' || Object.keys(made).length > 0) return;
      for (const [what, pass] of Object.entries(PASSES)) { await pass(); made[what] = await names('ic-x'); }
    } });
    const answer = await renameMod.renameSpaceAct('ic-x', { newId: 'ic-y' });
    assert.deepEqual(made, Object.fromEntries(Object.keys(PASSES).map(what => [what, []])), 'a pass made collections under the old id while the rename ran');
    assert.equal(answer.status, 200, `the rename was refused: ${answer.error}`);
    await assertWholeUnder('ic-x', 'ic-y');
  });

  it('20. a space whose initialisation a rename cut short stays owed when that rename is moved back and the next attempt fails', T, async () => {
    for (const id of ['iy-x', 'iz-x']) { await seed(id); await db.collection(`${id}_conflicts`).drop(); }
    const proto = Object.getPrototypeOf(db);
    const real = proto.createCollection;
    let step = 'before the rename';
    proto.createCollection = async function renamedAndBack(name, ...rest) {
      if (name.startsWith('iy-x_') && step === 'moved back') throw new Error('scripted: this collection cannot be made');
      const answer = await real.call(this, name, ...rest);
      if (name.startsWith('iy-x_') && step === 'before the rename') {
        step = 'renamed';
        loader.mutateConfig(cfg => { cfg.pendingSpaceOp = { type: 'rename', spaceId: 'iy-x', newId: 'iy-y', startedAt: new Date().toISOString() }; });
      } else if (name.startsWith('iz-x_') && step === 'renamed') {
        // The walk is at its second space: the rename of the first is moved back, and what it left undone is tried at once.
        step = 'moved back';
        loader.mutateConfig(cfg => { delete cfg.pendingSpaceOp; });
        await db.collection('iy-x_conflicts').drop();   // so the next attempt has something to make
        await lifecycle.payLeftOutInits({ oldId: 'iy-x', newId: 'iy-y' });
      }
      return answer;
    };
    try {
      await assert.rejects(lifecycle.initAddedSpaces({ added: ['iy-x', 'iz-x'], reservedBefore: [], audit: () => {}, rearm: async () => {} }),
        /init failed for iy-x\./, 'the reload says nothing of the space it was to initialise and that is not');
    } finally { proto.createCollection = real; }
    assert.equal(step, 'moved back', 'fixture: the walk did not reach its second space while the rename stood');
    assert.ok(!(await names('iy-x')).includes('conflicts'), 'fixture: the next attempt did not fail');
    assert.ok(lifecycle.spacesOwedInit().includes('iy-x'), 'an initialisation that was cut short counts as done');
    assert.ok(!lifecycle.spacesOwedInit().includes('iz-x'), 'a space that was initialised is still owed');
    await lifecycle.initAddedSpaces({ added: [], reservedBefore: [], audit: () => {}, rearm: async () => {} });   // pays the debt, which would reach the cases after this one
  });
});
