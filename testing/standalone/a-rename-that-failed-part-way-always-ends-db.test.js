/**
 * A space rename that failed part way always ends: at a start, by its repeat, or with an answer that names the step that ends it (Q-1152, Q-1154).
 *
 * ## What it prevents
 *
 * A rename of x to y moves x's collections one by one. When it stops part way, a part of the space stands under y and the rest under x:
 *
 * - a start, and every pass that builds an index, created the collections that had moved anew, empty, under x. The store moves nothing onto a
 *   collection that stands, so the rename could never end and the space stayed closed to writes (Q-1152);
 * - when y was given to another space meanwhile, the answer said to repeat the rename, and the repeat was refused with "already exists" (Q-1154).
 *
 * What wipes, restores and background jobs do to the space meanwhile is `nothing-done-while-a-rename-stands-loses-data-or-brings-it-back-db`.
 * That a start and every pass make nothing under x meanwhile is `nothing-is-made-under-the-old-id-while-a-rename-stands-db`.
 *
 * ## What is asserted
 *
 *  - A rename whose new id was given away and that cannot be moved back is held at once, with its audit row; the answer names the step that ends it,
 *    and the repeat gives the same answer.
 *  - A deletion of x ends the failed rename first and then deletes the space whole, wherever its parts stood.
 *  - One rename has one mover: a repeat that meets a resume waits for it and answers what it came to.
 *  - A rename moved back whole ends also when its marker could not be cleared at first and its new id was given away.
 *  - A rename to another id behind the failed rename of its space is refused for good: it is not owed, so it never renames the space later.
 *  - A rename an older version left owed ends when an admin removes its marker.
 *  - A rename that got stuck in release 6.5, where a start made the moved collections again under x, ends at the next start and when an admin repeats it:
 *    an empty collection under x gives way to the one that moved. One that holds a record never does; the answer names it.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/a-rename-that-failed-part-way-always-ends-db.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { holdsWithin, waitFor } from '../_shared/wait-for.mjs';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { auditRowsOf } from './_audit-rows.mjs';
import { deferred, entriesOf, untilRunnerIdle } from './_space-act-harness.mjs';
import {
  LATER, T, assertWholeUnder, closeRenameSpaces, configured, db, door, failPartWay, forgetTheCaseBefore, idsIn, lifecycle, loader, marker, names,
  openRenameSpaces, renameMod, runner, seed, whileStuck,
} from './_interrupted-rename.mjs';

const skip = await mongoSkipReason();
/** One space per case: a failed rename leaves its data under two names. */
const IDS = ['ih-x', 'ij-x', 'ik-x', 'il-x', 'im-x', 'in-x', 'ip-x', 'jc-x', 'jd-x', 'je-x'];

describe('a rename that failed part way always ends', { skip }, () => {
  before(() => openRenameSpaces('renameends', IDS));
  after(closeRenameSpaces);
  beforeEach(forgetTheCaseBefore);

  it('6. a rename whose new id was given away and that cannot be moved back is held at once, and its repeat gives the same answer', T, async () => {
    await seed('ih-x');
    const first = await failPartWay('ih-x', 'ih-y', { edit: cfg => { cfg.spaces.push({ id: 'ih-y', label: 'ih-y', folders: [] }); } });
    assert.deepEqual([marker().spaceId, marker().newId, marker().newIdTaken], ['ih-x', 'ih-y', true], 'the verdict is not stored: only a restart, or an act on another space, reaches it');
    const rows = await auditRowsOf(door.mongo, { operation: 'space.rename_held' });
    assert.deepEqual(rows.map(r => [r.spaceId, r.path]), [['ih-x', 'internal:rename-held:ih-y']], `the audit rows of the hold: ${JSON.stringify(rows)}`);
    assert.equal(first.status, 409, `answered ${first.status}: ${first.error}`);
    assert.match(first.error, /'ih-x' to 'ih-y' was interrupted[\s\S]*pendingSpaceOp/, 'the answer does not name the step that ends the rename');
    assert.deepEqual(entriesOf(loader), [], 'the act of a held rename is tried again for ever');
    const again = await renameMod.renameSpaceAct('ih-x', { newId: 'ih-y' });
    assert.deepEqual([again.status, again.error], [first.status, first.error], 'the repeat gives another reason');
  });

  it('7. a deletion that meets the failed rename of its own space ends it first, and then deletes the whole space', T, async () => {
    await seed('ij-x');
    await failPartWay('ij-x', 'ij-y');
    // The space is owed an init, as after a reload that met its marker: paid while the deletion runs, it would make again what the deletion drops.
    await lifecycle.initAddedSpaces({ added: ['ij-x'], reservedBefore: [], audit: () => {}, rearm: async () => {} });
    assert.equal(await lifecycle.removeSpace('ij-x'), true, 'the deletion is answered as not done');
    await runner.retryOwedSpaceActs(LATER());
    await untilRunnerIdle(runner, loader);
    assert.deepEqual(configured('ij-x', 'ij-y'), [], 'the space somebody deleted is still served, under one of its two names');
    assert.deepEqual([await names('ij-x'), await names('ij-y')], [[], []], 'documents of the deleted space stay');
    assert.deepEqual([marker(), entriesOf(loader)], [undefined, []], 'a marker or an act of a space that is gone stands');
  });

  it('8. a rename repeated while a resume of it moves data waits for that resume: one mover, and both end well', T, async () => {
    await seed('ik-x');
    await failPartWay('ik-x', 'ik-y');
    const proto = Object.getPrototypeOf(db.collection('probe'));
    const real = proto.rename;
    const held = deferred();
    let moves = 0;
    proto.rename = async function counted(...args) {
      if (this.collectionName === 'ik-x_entities' && ++moves === 1) { held.arrive(); await held.promise; }
      return real.apply(this, args);
    };
    let answer;
    try {
      const resumed = lifecycle.reconcilePendingSpaceOp();
      await held.reached;
      const asked = renameMod.renameSpaceAct('ik-x', { newId: 'ik-y' });
      await waitFor(() => runner.spaceActsRunning() === 1, 15_000, 10);
      await holdsWithin(() => moves > 1, 300, 15);   // a second mover comes at once, or never
      held.release();
      [, answer] = await Promise.all([resumed, asked]);
    } finally { held.release(); proto.rename = real; }
    assert.equal(moves, 1, 'two movers took the same collection');
    assert.deepEqual([answer.status, answer.space?.id], [200, 'ik-y'], `the repeat of a rename that ended well is refused: ${answer.error}`);
    await assertWholeUnder('ik-x', 'ik-y');
    assert.deepEqual(entriesOf(loader), [], 'an act stays owed');
  });

  it('9. a rename that is moved back whole ends although its marker could not be cleared at first, when its new id was given away', T, async () => {
    await seed('il-x');
    const proto = Object.getPrototypeOf(db.collection('probe'));
    const realMove = proto.rename;
    const realWrite = fs.writeFileSync;
    let given = false, failed = 0;
    proto.rename = async function givenAway(...args) {
      if (!given) { given = true; loader.mutateConfig(cfg => { cfg.spaces.push({ id: 'il-y', label: 'il-y', folders: [] }); }); }
      return realMove.apply(this, args);
    };
    // The first write of config.json without a marker, once the new id was given away, is the one that clears it.
    fs.writeFileSync = function failTheClear(file, data, ...rest) {
      if (given && failed === 0 && String(file).endsWith('config.json.tmp') && !String(data).includes('"pendingSpaceOp"')) {
        failed++;
        throw Object.assign(new Error('EIO: i/o error, write'), { code: 'EIO', syscall: 'write' });
      }
      return realWrite.call(this, file, data, ...rest);
    };
    let answer;
    try { answer = await renameMod.renameSpaceAct('il-x', { newId: 'il-y' }); } finally { proto.rename = realMove; fs.writeFileSync = realWrite; }
    assert.equal(failed, 1, 'fixture: the clear of the marker was not failed');
    assert.deepEqual([await idsIn('il-x', 'facts'), await idsIn('il-x', 'entities')], [['il-x-f'], ['il-x-e']], 'fixture: not everything was moved back');
    assert.deepEqual([marker(), entriesOf(loader)], [undefined, []], 'a rename that left nothing behind closes both spaces');
    assert.equal(answer.status, 409, `answered ${answer.status}: ${answer.error}`);
  });

  for (const { x, stuck, what } of [
    { x: 'im-x', stuck: false, what: 'which it finishes first' },
    { x: 'in-x', stuck: true, what: 'which cannot be finished yet' },
  ]) {
    const y = x.replace('-x', '-y'), z = x.replace('-x', '-z');
    it(`12. a rename to another id that meets the failed rename of its own space, ${what}, is refused and never happens later`, T, async () => {
      await seed(x);
      await failPartWay(x, y);
      const ask = () => renameMod.renameSpaceAct(x, { newId: z });
      const answer = stuck ? await whileStuck(x, ask) : await ask();
      assert.ok(answer.status >= 400, `answered ${answer.status}`);
      assert.deepEqual(entriesOf(loader).filter(e => e.newId === z), [], 'the refused rename is still owed');
      await runner.retryOwedSpaceActs(LATER());
      await untilRunnerIdle(runner, loader);
      assert.deepEqual(configured(x, y, z), [y], 'the space has another id than the rename that went through gave it');
      await assertWholeUnder(x, y);
      assert.deepEqual(entriesOf(loader), [], 'an act stays owed');
    });
  }

  it('13. a rename an older version left owed is ended by its marker\'s removal too, at the next reload and not at its next retry', T, async () => {
    await seed('ip-x');
    await failPartWay('ip-x', 'ip-y');
    loader.mutateConfig(cfg => { for (const act of cfg.pendingSpaceActs) delete act.marked; });   // an older version stores no such word
    await whileStuck('ip-x', () => lifecycle.reconcilePendingSpaceOp());
    assert.ok(marker(), 'fixture: the rename that cannot be finished left no marker');
    loader.mutateConfig(cfg => { delete cfg.pendingSpaceOp; });
    await lifecycle.reconcilePendingSpaceOp();
    await runner.retryOwedSpaceActs(Date.now());
    await untilRunnerIdle(runner, loader);
    assert.deepEqual(entriesOf(loader), [], 'the act of the ended rename still closes the space');
    assert.deepEqual(configured('ip-x', 'ip-y'), ['ip-x'], 'the act of a rename an admin ended started it again');
  });

  /**
   * The state release 6.5 leaves behind and an upgrade carries over: the rename of `x` failed part way, and a start of that release then made every
   * collection that had moved again under `x`, empty and with its indexes. Its marker and its act know none of the words later versions add.
   */
  async function leftByRelease65(x, y) {
    await seed(x);
    await failPartWay(x, y);
    // Which of the others the failed attempt had moved depends on the order in which the store named them: here they all had.
    for (const part of ['edges', 'tombstones', 'files']) if ((await names(x)).includes(part)) await db.collection(`${x}_${part}`).rename(`${y}_${part}`);
    const { spaceId, newId, startedAt } = marker();
    const acts = entriesOf(loader).map(({ marked: _later, ...act }) => act);
    loader.mutateConfig(cfg => { delete cfg.pendingSpaceOp; cfg.pendingSpaceActs = []; });
    assert.equal(await lifecycle.initSpace(x, { waitForVectorReady: false }), true, `fixture: the start did not go over ${x}`);
    loader.mutateConfig(cfg => { cfg.pendingSpaceOp = { type: 'rename', spaceId, newId, startedAt }; cfg.pendingSpaceActs = acts; });
    for (const part of ['facts', 'edges', 'tombstones', 'files']) {
      assert.ok((await names(x)).includes(part) && (await names(y)).includes(part), `fixture: ${part} does not stand under both ids`);
      assert.deepEqual(await idsIn(x, part), [], `fixture: ${x}_${part} is not empty`);
    }
  }

  for (const [x, y, who, finish] of [
    ['jc-x', 'jc-y', 'the next start ends it', () => lifecycle.reconcilePendingSpaceOp()],
    ['jd-x', 'jd-y', 'an admin who repeats it ends it', async () => {
      const answer = await renameMod.renameSpaceAct('jd-x', { newId: 'jd-y' });
      assert.equal(answer.status, 200, `the repeat is refused: ${JSON.stringify(answer)}`);
    }],
  ]) {
    it(`23. a rename that got stuck in release 6.5, with empty collections made again under the old id, is not stuck after the upgrade: ${who}`, T, async () => {
      await leftByRelease65(x, y);
      await finish();
      await runner.retryOwedSpaceActs(LATER());
      await untilRunnerIdle(runner, loader);
      await assertWholeUnder(x, y);
      assert.deepEqual(entriesOf(loader), [], 'the act of the rename that ended still stands, and refuses every restore');
    });
  }

  it('24. a collection of records made again under the old id that holds a record is never dropped: the repeat names it, and ends once it is empty', T, async () => {
    await leftByRelease65('je-x', 'je-y');
    await db.collection('je-x_facts').insertOne({ _id: 'late', spaceId: 'je-x', fact: 'late', tags: [], seq: 3 });
    const answer = await renameMod.renameSpaceAct('je-x', { newId: 'je-y' });
    assert.equal(answer.status, 500, `the rename is answered as done beside a record it did not move: ${JSON.stringify(answer)}`);
    assert.match(String(answer.error), /je-x_facts/, 'the answer does not name the collection');
    assert.deepEqual([await idsIn('je-x', 'facts'), await idsIn('je-y', 'facts')], [['late'], ['je-x-f']], 'a record is lost');
    assert.ok(marker(), 'the rename that did not end left no marker');
    await db.collection('je-x_facts').deleteOne({ _id: 'late' });
    const again = await renameMod.renameSpaceAct('je-x', { newId: 'je-y' });
    assert.equal(again.status, 200, `the repeat is stopped by an empty collection: ${JSON.stringify(again)}`);
    await assertWholeUnder('je-x', 'je-y');
  });
});
