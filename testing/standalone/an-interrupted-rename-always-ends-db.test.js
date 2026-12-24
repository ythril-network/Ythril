/**
 * A space rename that failed part way always ends, and nothing done to the space meanwhile brings data back or loses it (Q-1152, Q-1153, Q-1154).
 *
 * ## What it prevents
 *
 * A rename of x to y moves x's collections one by one. When it stops part way, a part of the space stands under y and the rest under x:
 *
 * - a start, and every pass that builds an index, created the collections that had moved anew, empty, under x. The store moves nothing onto a
 *   collection that stands, so the rename could never end and the space stayed closed to writes (Q-1152);
 * - a restore put x back whole beside what stood under y, or emptied the space when a rename still waited (Q-1152);
 * - a wipe of x emptied what was left there and answered success; the rename then ended and what had moved was there again (Q-1153);
 * - when y was given to another space meanwhile, the answer said to repeat the rename, and the repeat was refused with "already exists" (Q-1154).
 *
 * ## What is asserted
 *
 *  1. A start leaves the moved collections alone, does its work for every other space, and the rename then ends with every document under y and
 *     y complete. A rename that begins while x is being initialised stops that work, which is done under y once it has ended,
 *     also when it ends before that work does.
 *  2. So does every repeating pass, after a failed rename and in the middle of a running one.
 *  3. A wipe of x after a failed rename empties nothing and stays owed, whoever asked (an admin, a network's vote) and for some kinds of records
 *     only; the rename can still be repeated, and the wipe then empties the whole space under y.
 *  4. An admin who removes the marker ends the rename: its act starts it no more, and a wipe that waited for it then empties x.
 *  5. A rename whose new id was given away and that cannot be moved back is held at once, with its audit row; the answer names the step that ends it,
 *     and the repeat gives the same answer.
 *  6. A deletion of x ends the failed rename first and then deletes the space whole, wherever its parts stood.
 *  7. One rename has one mover: a repeat that meets a resume waits for it and answers what it came to.
 *  8. A rename moved back whole ends also when its marker could not be cleared at first and its new id was given away.
 *  9. A restore is refused while a rename waits or stands, with its own code; one registered already empties nothing until the rename is over, and nothing
 *     at all when the rename gave its space another id.
 * 10. A rename to another id behind the failed rename of its space is refused for good: it is not owed, so it never renames the space later.
 * 11. What a scan or a cache wrote under x after its list had moved does not stop the repeat: both lists are laid together. A triple index
 *     made again there goes, and the one that moved is rebuilt.
 * 12. A conversion or a reindex started while the rename stands reads nothing before its end, since a part of the records is not there to be read. It is
 *     then made for the whole space, beside or in place of the one the space had before.
 * 13. A rename that got stuck in release 6.5, where a start made the moved collections again under x, ends at the next start and when an admin repeats it:
 *     an empty collection under x gives way to the one that moved. One that holds a record never does; the answer names it.
 * 14. A run that had moved goes on when the rename ends, also after a start in between. A rename begun anew after an admin ended one names what stands
 *     under y already and never calls the space whole; the admin who puts the entry back ends the rename whole.
 * 15. No background job works on x while the rename stands: it would take the records that have moved for deleted ones, and use up their embed jobs,
 *     review findings and conversion items.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/an-interrupted-rename-always-ends-db.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { holdsWithin, waitFor } from '../_shared/wait-for.mjs';
import { backgroundSettled } from '../_shared/background-settled.mjs';
import { conversionSettled } from './_conversion-settled.mjs';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openToolDoor } from './_tool-door.mjs';
import { auditRowsOf } from './_audit-rows.mjs';
import { clearActEntries, deferred, entriesOf,netFixture, passedSpaceRound, resetRunnerForTest, roundOf, untilRunnerIdle } from './_space-act-harness.mjs';
import { callDataDoor, restoreModules, requestRestore, restoreReportBody, settleRestoreActs, takeBackup } from './_restore-act.mjs';

const skip = await mongoSkipReason();
const T = { timeout: 120_000 };
const SUITE = 'renameends';
/** One space per case: a failed rename leaves its data under two names. */
const IDS = ['ia-x', 'ib-x', 'ic-x', 'id-x', 'ie-x', 'if-x', 'ig-x', 'ih-x', 'ij-x', 'ik-x', 'il-x', 'im-x', 'in-x', 'io-x', 'ip-x', 'iq-x', 'ir-x', 'is-x', 'it-x', 'iu-x', 'iv-x', 'iw-x', 'ix-x', 'iy-x', 'iz-x', 'ja-x', 'jb-x', 'jc-x', 'jd-x', 'je-x', 'jf-x', 'jg-x', 'jh-x', 'ji-x'];
/** A schema a conversion can go by, for every space: one type of facts and the entities' one. */
const META = { suppressEmbeddings: true, typeSchemas: { fact: { note: { propertySchemas: { early: { type: 'number' }, late: { type: 'number' } } } }, entity: { t: { propertySchemas: {} } } } };
/** Past every retry date an act of this file can carry. */
const LATER = () => Date.now() + 24 * 3_600_000;

describe('a rename that failed part way always ends', { skip }, () => {
  let door, loader, runner, lifecycle, renameMod, db;
  const names = async (id) => (await db.listCollections({}, { nameOnly: true }).toArray()).map(c => c.name)
    .filter(n => n.startsWith(`${id}_`)).map(n => n.slice(id.length + 1)).sort();
  const idsIn = async (id, part) => (await db.collection(`${id}_${part}`).find({}).toArray()).map(d => d._id).sort();
  const configured = (...ids) => loader.getConfig().spaces.map(s => s.id).filter(s => ids.includes(s));
  const marker = () => loader.getConfig().pendingSpaceOp;

  before(async () => {
    door = await openToolDoor({ suite: SUITE, spaces: IDS.map(id => ({ id, label: id, folders: [], meta: structuredClone(META) })) });
    loader = await import('../../server/dist/config/loader.js');
    lifecycle = await import('../../server/dist/spaces/lifecycle.js');
    renameMod = await import('../../server/dist/spaces/rename.js');
    runner = await import('../../server/dist/spaces/space-act-runner.js');
    db = door.mongo.getDb();
  });
  after(async () => { try { resetRunnerForTest(runner); } catch { /* never loaded */ } await door?.close(); });
  beforeEach(() => {
    resetRunnerForTest(runner);
    clearActEntries(loader);
    loader.mutateConfig(cfg => { cfg.networks = []; });
  });

  const seed = async (id) => {
    await lifecycle.initSpace(id, { waitForVectorReady: false });
    await db.collection(`${id}_facts`).insertOne({ _id: `${id}-f`, spaceId: id, fact: 'x', tags: [], seq: 1 });
    await db.collection(`${id}_entities`).insertOne({ _id: `${id}-e`, spaceId: id, name: 'x', type: 't', tags: [], properties: {}, seq: 2 });
  };

  /**
   * Ask for the rename of `x` to `y` while the store refuses to move x's entities there and x's facts back: the facts stay under `y`, the entities
   * under `x`. `edit` changes the config when the first collection is about to move.
   */
  async function failPartWay(x, y, { edit } = {}) {
    const proto = Object.getPrototypeOf(db.collection('probe'));
    const real = proto.rename;
    let edited = false;
    proto.rename = async function partWay(...args) {
      if (edit && !edited) { edited = true; loader.mutateConfig(edit); }
      if (this.collectionName === `${x}_entities` || this.collectionName === `${y}_facts`) throw new Error('scripted: this collection does not move');
      return real.apply(this, args);
    };
    let answer;
    try { answer = await renameMod.renameSpaceAct(x, { newId: y }); } finally { proto.rename = real; }
    assert.notEqual(answer.status, 200, `fixture: the rename of ${x} went through`);
    assert.deepEqual([await idsIn(y, 'facts'), await idsIn(x, 'entities')], [[`${x}-f`], [`${x}-e`]], `fixture: ${x} does not stand under two names`);
    assert.ok(!(await names(x)).includes('facts'), `fixture: ${x}_facts stands although it moved`);
    assert.ok(marker(), 'fixture: the failed rename left no marker');
    return answer;
  }
  const assertWholeUnder = async (x, y) => {
    assert.deepEqual(configured(x, y), [y], `the rename of ${x} did not end: ${JSON.stringify(marker())}`);
    assert.deepEqual([await idsIn(y, 'facts'), await idsIn(y, 'entities')], [[`${x}-f`], [`${x}-e`]], `documents of ${x} are not under ${y}`);
    assert.deepEqual(await names(x), [], `collections stay under ${x}`);
    assert.equal(marker(), undefined, 'the marker of a rename that ended stands');
  };

  const PASSES = {
    'the index pass': async () => { await (await import('../../server/dist/spaces/ensure-query-indexes.js')).ensureQueryIndexes(); },
    'the edge identity job': async () => { await (await import('../../server/dist/spaces/edge-identity-owed.js')).runEdgeIdentityOwedTick(); },
    'the retention sweep\'s indexes': async () => { await (await import('../../server/dist/brain/ttl-sweep.js')).ensureSweepIndexes(); },
  };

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

  const WIPES = [
    { x: 'id-x', y: 'id-y', who: 'an admin\'s wipe', gone: ['facts', 'entities'] },
    { x: 'ie-x', y: 'ie-y', who: 'an admin\'s wipe of the facts alone', types: ['facts'], gone: ['facts'], stays: ['entities'] },
    { x: 'if-x', y: 'if-y', who: 'a wipe a network voted', round: { networkId: 'n1', roundId: 'w1' }, gone: ['facts', 'entities'] },
  ];
  for (const { x, y, who, types, round, gone, stays = [] } of WIPES) {
    it(`4. ${who} after a failed rename empties nothing and waits; the rename is repeated, and the wipe then empties the space under its new id`, T, async () => {
      await seed(x);
      if (round) loader.mutateConfig(cfg => { cfg.networks = [netFixture('n1', { spaces: [x], rounds: [passedSpaceRound('w1', 'space_wipe', x, { actLocalId: x })] })]; });
      await failPartWay(x, y);
      const wiped = await runner.runSpaceAct(runner.registerOwnSpaceAct({ kind: 'wipe', localId: x, ...(types ? { types } : {}), ...(round ? { round } : {}) }));
      assert.deepEqual([await idsIn(y, 'facts'), await idsIn(x, 'entities')], [[`${x}-f`], [`${x}-e`]], 'the wipe emptied a part of a space that stands under two names');
      assert.equal(wiped.ok, false, 'the wipe is answered as done, although documents of the space stand under the new id');
      assert.deepEqual(entriesOf(loader).filter(e => e.kind === 'wipe').map(e => e.state), ['owed'], 'the wipe that waits for the rename is not owed');

      const again = await renameMod.renameSpaceAct(x, { newId: y });
      assert.equal(again.status, 200, `the wipe that waits for the rename blocks its repeat: ${again.error}`);
      await runner.retryOwedSpaceActs(LATER());
      await untilRunnerIdle(runner, loader);
      assert.deepEqual(configured(x, y), [y]);
      for (const part of gone) assert.deepEqual(await idsIn(y, part), [], `the ${part} somebody wiped are there again under the new id`);
      for (const part of stays) assert.deepEqual(await idsIn(y, part), [`${x}-e`], `the wipe took the ${part} too, which nobody asked for`);
      assert.deepEqual(entriesOf(loader), [], 'an act stays owed');
      if (round) assert.equal(roundOf(loader, 'n1', 'w1')?.appliedHere, true, 'the round of the wipe is not settled');
    });
  }

  it('5. an admin who removes the marker ends the rename: its act starts it no more, and a wipe asked for meanwhile empties the old id', T, async () => {
    await seed('ig-x');
    await failPartWay('ig-x', 'ig-y');
    assert.deepEqual(entriesOf(loader).map(e => [e.kind, e.state]), [['rename', 'owed']], 'fixture: the failed rename is not owed');
    loader.mutateConfig(cfg => { delete cfg.pendingSpaceOp; });
    const wiped = await runner.runSpaceAct(runner.registerOwnSpaceAct({ kind: 'wipe', localId: 'ig-x' }));
    assert.equal(wiped.ok, false, 'the wipe ran before the act of the rename had ended');
    // Twice: the rename's act ends in the first, and the wipe that waited for it may have been asked before that.
    for (let i = 0; i < 2; i++) await runner.retryOwedSpaceActs(LATER());
    await untilRunnerIdle(runner, loader);
    assert.deepEqual(configured('ig-x', 'ig-y'), ['ig-x'], 'the act of a rename an admin ended started it again');
    assert.deepEqual(entriesOf(loader), [], 'an act stays owed');
    assert.deepEqual(await idsIn('ig-x', 'entities'), [], 'the wipe never ran');
  });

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

  /** Run `fn` while the store refuses to move the entities of `x`, so an interrupted rename of it cannot be finished. */
  async function whileStuck(x, fn) {
    const proto = Object.getPrototypeOf(db.collection('probe'));
    const real = proto.rename;
    proto.rename = async function stuck(...args) {
      if (this.collectionName === `${x}_entities`) throw new Error('scripted: this collection does not move');
      return real.apply(this, args);
    };
    try { return await fn(); } finally { proto.rename = real; }
  }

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

  // The second new id is a name every object has of its own: looked up carelessly among the restore's spaces it is found there.
  for (const [x, y] of [['iq-x', 'iq-y'], ['iu-x', 'constructor']]) {
    it(`14. a restore whose space got the id '${y}' since empties nothing: the backup knows the old one`, T, async () => {
      const { dataRouter } = await restoreModules();
      await seed(x);
      const backup = await takeBackup(SUITE, `rename-between-${x}`);
      loader.mutateConfig(cfg => { cfg.pendingSpaceOp = { type: 'rename', spaceId: x, newId: y, startedAt: new Date().toISOString() }; });
      const { entryIds: [id] } = runner.registerSpaceActSet({ kind: 'restore', localIds: [x], backupId: backup.id });
      await lifecycle.reconcilePendingSpaceOp();
      assert.deepEqual(entriesOf(loader).map(e => [e.kind, e.localId]), [['restore', y]], 'fixture: the restore does not follow the space');
      try {
        const settled = await runner.runSpaceAct(id);
        assert.deepEqual([await idsIn(y, 'facts'), await idsIn(y, 'entities')], [[`${x}-f`], [`${x}-e`]], 'the restore emptied the space and had nothing to load');
        assert.equal(settled.ok, false, 'the restore is answered as done');
        assert.deepEqual(entriesOf(loader).map(e => [e.state, e.needsAbandon]), [['owed', true]], 'the operator is not told to end it');
        const row = (await restoreReportBody(dataRouter)).spaces.find(s => s.id === x);
        assert.deepEqual([row?.needsAbandon, row?.lastError?.includes(`a rename gave it the id '${y}'`)], [true, true], `the report does not say why: ${JSON.stringify(row)}`);
        const abandoned = await callDataDoor(dataRouter, 'post', '/restore/abandon');
        assert.deepEqual([abandoned.status, abandoned.body?.released, abandoned.body?.halfRestored], [200, [y], []], 'a space the restore never touched is named as half restored');
        const after = (await restoreReportBody(dataRouter)).spaces.map(s => [s.id, s.state]);
        assert.deepEqual(after, [[x, 'restore_abandoned']], 'the report does not name the one space once');
      } finally { loader.mutateConfig(cfg => { delete cfg.spaceActSets; delete cfg.pendingSpaceActs; }); }
    });
  }

  it('17. a finding and a file hash written under the old id after a failed rename do not stop its repeat, and stand beside the ones that had moved', T, async () => {
    const { handlePair } = await import('../../server/dist/brain/dupe-scanner.js');
    const { seedFileHash } = await import('../../server/dist/files/manifest.js');
    const pairOf = (id, a, b) => handlePair(id, 'fact', { _id: a, type: 'fact', fact: a, seq: 1 }, { _id: b, type: 'fact', fact: b, seq: 1, score: 0.99 });
    const hash = (sha256) => ({ size: 1, mtimeMs: 1, sha256, plainSize: 1 });
    await seed('it-x');
    await pairOf('it-x', 'moved-a', 'moved-b');
    await seedFileHash('it-x', 'both.md', hash('moved'));
    const moved = await idsIn('it-x', 'dupe_candidates');
    await failPartWay('it-x', 'it-y');
    // The two lists have moved, whatever the order in which the store named the collections to the rename.
    for (const part of ['dupe_candidates', 'file_hashes']) if ((await names('it-x')).includes(part)) await db.collection(`it-x_${part}`).rename(`it-y_${part}`);
    await pairOf('it-x', 'later-a', 'later-b');
    await seedFileHash('it-x', 'both.md', hash('later'));
    await seedFileHash('it-x', 'later.md', hash('later'));
    const later = await idsIn('it-x', 'dupe_candidates');
    assert.deepEqual([moved.length, later.length], [1, 1], 'fixture: the scanner wrote no finding before or after the rename failed');
    const answer = await renameMod.renameSpaceAct('it-x', { newId: 'it-y' });
    assert.equal(answer.status, 200, `the repeat is stopped by what was written meanwhile: ${JSON.stringify(answer)}`);
    await assertWholeUnder('it-x', 'it-y');
    assert.deepEqual(await idsIn('it-y', 'dupe_candidates'), [...moved, ...later].sort(), 'a finding is lost');
    const hashes = await db.collection('it-y_file_hashes').find({}).sort({ _id: 1 }).toArray();
    assert.deepEqual(hashes.map(h => [h._id, h.sha256]), [['both.md', 'moved'], ['later.md', 'later']], 'a hash is lost, or the later one took the place of the one that had moved');
  });

  it('22. a triple index made again under the old id after its collections had moved does not stop the repeat, and is rebuilt rather than read by halves', T, async () => {
    const { takeTripleIndexLease, buildCollectionsOf } = await import('../../server/dist/rdf/triple-index/store.js');
    await seed('jb-x');
    await failPartWay('jb-x', 'jb-y');
    // What the first attempt had moved, whatever the order in which the store named the collections: the state, the statements, a build under way.
    const build = buildCollectionsOf('jb-x', '0123456789abcdef').quads.slice('jb-x_'.length);
    for (const part of ['rdf_state', 'rdf_quads', build]) {
      if ((await names('jb-x')).includes(part)) await db.collection(`jb-x_${part}`).rename(`jb-y_${part}`);
      else await db.createCollection(`jb-y_${part}`);
    }
    await db.collection('jb-y_rdf_state').updateOne({ _id: 'state' }, { $set: { status: 'ready', appliedPos: 1, formKey: 'k', buildId: '0123456789abcdef' } }, { upsert: true });
    // The follower that read the state before it moved takes its lease now; a batch and a build write their rows.
    assert.equal(await takeTripleIndexLease('jb-x', 'late-follower', 1_000), true, 'fixture: the late follower got no lease');
    for (const part of ['rdf_quads', build]) await db.collection(`jb-x_${part}`).insertOne({ _id: 'late', s: 1, p: 1, o: 1, nK: 1, nF: 1 });

    const answer = await renameMod.renameSpaceAct('jb-x', { newId: 'jb-y' });
    assert.equal(answer.status, 200, `the repeat is stopped by an index made again meanwhile: ${JSON.stringify(answer)}`);
    await assertWholeUnder('jb-x', 'jb-y');
    assert.equal((await db.collection('jb-y_rdf_state').findOne({ _id: 'state' }))?.status, 'stale', 'half an index still reads as whole');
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

  for (const { x, movedRun, what } of [
    { x: 'iv-x', movedRun: { state: 'complete' }, what: 'the space had a finished one' },
    { x: 'iw-x', movedRun: { state: 'running', types: [{ kind: 'entity', type: 't', done: false }] }, what: 'the space had one that was not through' },
  ]) {
    it(`18. a conversion started while a failed rename stands waits for its end, and then reads every record: ${what}`, T, async () => {
      const y = x.replace('-x', '-y');
      const conversion = await import('../../server/dist/spaces/schema-convert-run.js');
      const { markUnitStampsOwed } = await import('../../server/dist/spaces/owed-unit-stamps.js');
      const types = [{ kind: 'fact', type: 'note' }];
      const stamp = (property) => ({ op: 'stampUnit', kind: 'fact', type: 'note', property, unit: 'm' });
      const runOf = (id) => db.collection(`${id}_schema_convert_run`).findOne({ _id: 'run' });
      try {
        await seed(x);
        await db.collection(`${x}_facts`).updateOne({ _id: `${x}-f` }, { $set: { type: 'note' } });
        await conversion.startSchemaConvertRun({ spaceId: x, types: [{ kind: 'entity', type: 't' }], source: { kind: 'act' } });
        conversion.stopSchemaConvertWatcher();
        await conversionSettled(x);
        assert.equal((await runOf(x))?.state, 'complete', 'fixture: the first conversion did not end');
        await markUnitStampsOwed(x, { steps: [stamp('early')], types });
        await failPartWay(x, y);
        // The run's row has moved, whatever the order in which the store named the collections to the rename.
        if ((await names(x)).includes('schema_convert_run')) await db.collection(`${x}_schema_convert_run`).rename(`${y}_schema_convert_run`);
        await db.collection(`${y}_schema_convert_run`).updateOne({ _id: 'run' }, { $set: movedRun });
        const started = await conversion.startSchemaConvertRun({ spaceId: x, types, source: { kind: 'write' } });
        conversion.stopSchemaConvertWatcher();
        assert.equal(started.ok, true, 'fixture: the conversion was refused');
        await markUnitStampsOwed(x, { steps: [stamp('late')], types });
        await conversionSettled(x);
        const waiting = await runOf(x);
        assert.deepEqual([waiting.state, waiting.types.map(t => t.done)], ['running', [false]], 'the conversion says it is through, and the records that had moved were not there to be read');

        const answer = await renameMod.renameSpaceAct(x, { newId: y });
        assert.equal(answer.status, 200, `the repeat is stopped: ${JSON.stringify(answer)}`);
        await assertWholeUnder(x, y);
        const joined = await runOf(y);
        assert.equal(joined.state, 'running', 'the conversion asked for meanwhile is forgotten: the finished one took its place');
        assert.deepEqual(joined.types.map(t => `${t.kind}:${t.type}`).sort(), [...(movedRun.types ?? []), ...types].map(t => `${t.kind}:${t.type}`).sort());
        const owed = await db.collection(`${y}_schema_convert_run`).findOne({ _id: 'owedStamps' });
        assert.deepEqual(owed.steps.map(s => s.property).sort(), ['early', 'late'], 'a unit stamp that was owed is lost');

        await conversion.driveSchemaConvertRun(y);
        assert.equal((await runOf(y)).state, 'complete', 'the conversion does not go on under the new id');
        const fact = await db.collection(`${y}_facts`).findOne({ _id: `${x}-f` });
        assert.equal(fact.schemaFingerprint, joined.toFp, 'the record that had moved was never converted');
      } finally { conversion.stopSchemaConvertWatcher(); }
    });
  }

  it('19. a reindex started while a failed rename stands waits for its end, and takes the place of one that had failed', T, async () => {
    const reindex = await import('../../server/dist/brain/reindex.js');
    const runOf = (id) => db.collection(`${id}_reindex_run`).findOne({ _id: 'run' });
    try {
      await seed('ix-x');
      await failPartWay('ix-x', 'ix-y');
      await db.collection('ix-y_reindex_run').replaceOne({ _id: 'run' },
        { spaceId: 'ix-y', members: ['ix-y'], flagged: true, target: {}, startedAt: new Date(0).toISOString(), cursor: null, sweepComplete: false, error: 'an earlier one failed' }, { upsert: true });
      await reindex.startReindex({ spaceId: 'ix-x', memberIds: ['ix-x'] });
      reindex.stopReindexWatcher();
      await backgroundSettled({ space: 'ix-x', kind: 'reindex-sweep' }, { what: 'the sweep of ix-x' });
      await reindex.reindexRunTick();
      const waiting = await runOf('ix-x');
      assert.deepEqual([waiting?.sweepComplete, waiting?.cursor, waiting?.error], [false, null, undefined], 'the reindex went over half a space');

      const answer = await renameMod.renameSpaceAct('ix-x', { newId: 'ix-y' });
      assert.equal(answer.status, 200, `the repeat is stopped: ${JSON.stringify(answer)}`);
      await assertWholeUnder('ix-x', 'ix-y');
      const joined = await runOf('ix-y');
      assert.deepEqual([joined.members, joined.sweepComplete, joined.error, joined.flagged], [['ix-y'], false, undefined, true], 'the reindex asked for meanwhile is lost, or recall opens before it is through');
    } finally { reindex.stopReindexWatcher(); }
  });

  it('25. a reindex and a conversion that had moved when the instance stopped go on when the rename ends after the start, not at the next start', T, async () => {
    const reindex = await import('../../server/dist/brain/reindex.js');
    const conversion = await import('../../server/dist/spaces/schema-convert-run.js');
    const y = 'jf-y';
    const rowOf = (part) => db.collection(`${y}_${part}`).findOne({ _id: 'run' });
    try {
      await seed('jf-x');
      await conversion.startSchemaConvertRun({ spaceId: 'jf-x', types: [{ kind: 'entity', type: 't' }], source: { kind: 'act' } });
      await conversionSettled('jf-x');
      await failPartWay('jf-x', y);
      for (const part of ['schema_convert_run', 'reindex_run']) if ((await names('jf-x')).includes(part)) await db.collection(`jf-x_${part}`).rename(`${y}_${part}`);
      // Both cut short by the stop: nobody holds their leases.
      await db.collection(`${y}_schema_convert_run`).updateOne({ _id: 'run' }, { $set: { state: 'running', types: [{ kind: 'entity', type: 't', done: false }], cursor: null, sweepLeaseAt: 0 } });
      await db.collection(`${y}_reindex_run`).replaceOne({ _id: 'run' },
        { spaceId: y, members: [y], flagged: false, target: {}, startedAt: new Date(0).toISOString(), cursor: null, sweepComplete: false }, { upsert: true });
      // The start: no timer of an earlier process is armed, and the resume of the rename has failed.
      reindex.stopReindexWatcher();
      conversion.stopSchemaConvertWatcher();
      await reindex.resumeReindexRuns();
      await conversion.resumeSchemaConvertRuns();
      const answer = await renameMod.renameSpaceAct('jf-x', { newId: y });
      assert.equal(answer.status, 200, `the repeat is stopped: ${JSON.stringify(answer)}`);
      await waitFor(async () => (await rowOf('schema_convert_run'))?.state === 'complete' && await rowOf('reindex_run') === null, 45_000, 250, undefined,
        { what: 'the reindex and the conversion are taken up under the new id' });
    } finally { reindex.stopReindexWatcher(); conversion.stopSchemaConvertWatcher(); }
  });

  it('26. a rename begun anew after an admin ended a failed one never calls the space whole while a part of it stands under the new id, and names that part', T, async () => {
    await seed('jg-x');
    await failPartWay('jg-x', 'jg-y');
    loader.mutateConfig(cfg => { delete cfg.pendingSpaceOp; });
    await lifecycle.reconcilePendingSpaceOp();
    await runner.retryOwedSpaceActs(LATER());
    await untilRunnerIdle(runner, loader);
    assert.deepEqual([entriesOf(loader), marker()], [[], undefined], 'fixture: the failed rename is not over');
    for (const pass of Object.values(PASSES)) await pass();
    assert.ok((await names('jg-x')).includes('facts'), 'fixture: no job made the collection that had moved again');
    const answer = await renameMod.renameSpaceAct('jg-x', { newId: 'jg-y' });
    assert.equal(answer.status, 500, `the rename took facts it cannot tell from a foreign space's: ${JSON.stringify(answer)}`);
    assert.doesNotMatch(String(answer.error), /stands whole/, 'the answer calls a space whole whose facts stand under another id');
    assert.match(String(answer.error), /Already under 'jg-y'[^.]*jg-y_facts/, 'the answer does not name what stood under the new id');
    assert.deepEqual([await idsIn('jg-y', 'facts'), await idsIn('jg-x', 'entities')], [['jg-x-f'], ['jg-x-e']], 'a record is lost');
    // The way out the answer gives.
    assert.match(String(answer.error), /"pendingSpaceOp"/, 'the answer does not say how the rename can still end');
    loader.mutateConfig(cfg => { cfg.pendingSpaceOp = { type: 'rename', spaceId: 'jg-x', newId: 'jg-y', startedAt: new Date().toISOString() }; });
    const ended = await renameMod.renameSpaceAct('jg-x', { newId: 'jg-y' });
    assert.equal(ended.status, 200, `the rename does not end with its entry back in place: ${JSON.stringify(ended)}`);
    await assertWholeUnder('jg-x', 'jg-y');
  });

  /** Work of the background jobs that names a fact of `id`: an embed job, a dismissed review finding and an item a conversion could not write. */
  async function workOnFact(id) {
    const { enqueueEmbedJob } = await import('../../server/dist/brain/embed-queue.js');
    const { spaceCollection } = await import('../../server/dist/db/space-collection.js');
    const worker = await import('../../server/dist/brain/embed-worker.js');
    const prune = await import('../../server/dist/brain/candidate-prune.js');
    const conversion = await import('../../server/dist/spaces/schema-convert-run.js');
    const items = spaceCollection(id, 'schemaConvertItems');
    await db.collection(`${id}_dupe_candidates`).insertOne({ _id: 'c', type: 'fact', status: 'dismissed', aId: `${id}-f`, bId: `${id}-f` });
    await db.collection(items).insertOne({ _id: 'i', kind: 'fact', recordId: `${id}-f`, type: 'note', seq: 1, typeDefinition: '', status: 'open' });
    await enqueueEmbedJob(id, 'fact', `${id}-f`, { priority: 0 });
    return {
      jobs: {
        embed: async () => { while (await worker.runOneEmbedJob()) { /* until nothing is claimed */ } },
        prune: async () => { await prune.pruneAllSpaces(); },
        items: async () => { await conversion.schemaConvertRunTick(); conversion.stopSchemaConvertWatcher(); },
      },
      left: async () => ({
        embed: await db.collection(`${id}_embed_jobs`).countDocuments({ recordId: `${id}-f` }),
        prune: await db.collection(`${id}_dupe_candidates`).countDocuments({ _id: 'c' }),
        items: await db.collection(items).countDocuments({ _id: 'i' }),
      }),
    };
  }

  it('27. while a failed rename stands no job uses up the embed jobs, the review findings or the open conversion items of records that have moved', T, async () => {
    await seed('jh-x');
    await failPartWay('jh-x', 'jh-y');
    const work = await workOnFact('jh-x');
    for (const run of Object.values(work.jobs)) await run();
    assert.deepEqual(await work.left(), { embed: 1, prune: 1, items: 1 }, 'a job took a record that had moved for a deleted one');
  });

  it('28. nor when the rename begins after the job has looked at the space', T, async () => {
    await seed('ji-x');
    const work = await workOnFact('ji-x');
    await db.collection('ji-x_facts').rename('ji-y_facts');
    const proto = Object.getPrototypeOf(db.collection('probe'));
    const reads = { find: proto.find, findOne: proto.findOne };
    try {
      for (const [what, run] of Object.entries(work.jobs)) {
        for (const [name, real] of Object.entries(reads)) {
          proto[name] = function renamedMeanwhile(...args) {
            if (this.collectionName === 'ji-x_facts' && !marker()) {
              loader.mutateConfig(cfg => { cfg.pendingSpaceOp = { type: 'rename', spaceId: 'ji-x', newId: 'ji-y', startedAt: new Date().toISOString() }; });
            }
            return real.apply(this, args);
          };
        }
        await run();
        assert.ok(marker(), `fixture: ${what} did not read the facts`);
        Object.assign(proto, reads);
        loader.mutateConfig(cfg => { delete cfg.pendingSpaceOp; });
      }
      assert.deepEqual(await work.left(), { embed: 1, prune: 1, items: 1 }, 'a job took a record that had moved for a deleted one');
    } finally {
      Object.assign(proto, reads);
      loader.mutateConfig(cfg => { delete cfg.pendingSpaceOp; });
    }
  });

  it('21. a reindex whose jobs a rename takes away while they are counted does not end as finished', T, async () => {
    const reindex = await import('../../server/dist/brain/reindex.js');
    const run = db.collection('ja-x_reindex_run');
    await seed('ja-x');
    const proto = Object.getPrototypeOf(db.collection('probe'));
    const real = proto.aggregate;
    let counted = 0;
    try {
      await reindex.startReindex({ spaceId: 'ja-x', memberIds: ['ja-x'] });
      reindex.stopReindexWatcher();
      await backgroundSettled({ space: 'ja-x', kind: 'reindex-sweep' }, { what: 'the sweep of ja-x' });
      assert.equal((await run.findOne({ _id: 'run' }))?.sweepComplete, true, 'fixture: the sweep did not end');
      proto.aggregate = function recordedMeanwhile(...args) {
        if (this.collectionName === 'ja-x_embed_jobs' && counted++ === 0) {
          loader.mutateConfig(cfg => { cfg.pendingSpaceOp = { type: 'rename', spaceId: 'ja-x', newId: 'ja-y', startedAt: new Date().toISOString() }; });
        }
        return real.apply(this, args);
      };
      await reindex.reindexRunTick();
      assert.ok(counted > 0, 'fixture: the tick counted no jobs');
      assert.ok(await run.findOne({ _id: 'run' }), 'the reindex ended as finished, although its jobs may have moved before they were counted');
    } finally {
      proto.aggregate = real;
      reindex.stopReindexWatcher();
      loader.mutateConfig(cfg => { delete cfg.pendingSpaceOp; });
    }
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

  it('10. a restore that was registered before the rename was known to stand empties nothing until the rename is over', T, async () => {
    await restoreModules();
    const backup = await takeBackup(SUITE, 'rename-beside');
    await seed('io-x');
    loader.mutateConfig(cfg => { cfg.pendingSpaceOp = { type: 'rename', spaceId: 'io-x', newId: 'io-y', startedAt: new Date().toISOString(), mayHaveMoved: true }; });
    const { entryIds: [id] } = runner.registerSpaceActSet({ kind: 'restore', localIds: ['io-x'], backupId: backup.id });
    const settled = await runner.runSpaceAct(id);
    assert.deepEqual([await idsIn('io-x', 'facts'), await idsIn('io-x', 'entities')], [['io-x-f'], ['io-x-e']], 'the restore replaced a space that stands under two names');
    assert.equal(settled.ok, false, 'the restore is answered as done');
    assert.match(String(settled.error), /'io-x'[\s\S]*'io-y'/, 'the reason does not name the rename');
    assert.deepEqual(entriesOf(loader).map(e => [e.kind, e.state]), [['restore', 'owed']], 'the restore that waits for the rename is not owed');
    loader.mutateConfig(cfg => { delete cfg.pendingSpaceOp; });
    await runner.retryOwedSpaceActs(LATER());
    await untilRunnerIdle(runner, loader);
    assert.deepEqual([entriesOf(loader), await idsIn('io-x', 'facts')], [[], []], 'the restore never ran after the rename was over');
  });

  it('11. a restore is refused while a rename waits its turn and while a failed one stands (last: a restore that is let through rebuilds every space)', T, async () => {
    const modules = await restoreModules();
    const backup = await takeBackup(SUITE, 'rename-ends');
    const served = new Set(loader.getConfig().spaces.map(s => s.id));
    const leaveOut = [...new Set(backup.manifest.collections.map(c => c.name.split('_')[0]))].filter(id => /^i[a-z]-[xy]$/.test(id) && !served.has(id));
    const STANDING = {
      'a rename that waits its turn': cfg => { runner.registerSpaceAct(cfg, { kind: 'rename', localId: 'io-x', newId: 'io-y' }, Date.now()); },
      'a rename that failed': cfg => { cfg.pendingSpaceOp = { type: 'rename', spaceId: 'io-x', newId: 'io-y', startedAt: new Date().toISOString(), mayHaveMoved: true }; },
    };
    for (const [what, stand] of Object.entries(STANDING)) {
      clearActEntries(loader);
      loader.mutateConfig(stand);
      const answer = await requestRestore(modules.dataRouter, { backupId: backup.id, leaveOut });
      const registered = entriesOf(loader).filter(e => e.kind === 'restore').length;
      if (registered > 0) { loader.mutateConfig(cfg => { delete cfg.pendingSpaceOp; }); await settleRestoreActs(runner, loader); }
      assert.equal(registered, 0, `${what}: a restore was registered beside it`);
      assert.deepEqual([answer.status, answer.body?.code], [409, 'restore_rename_stands'], `${what}: ${JSON.stringify(answer.body)}`);
      assert.match(String(answer.body?.error), /'io-x'[\s\S]*'io-y'/, `${what}: the refusal does not name the rename`);
    }
  });
});
