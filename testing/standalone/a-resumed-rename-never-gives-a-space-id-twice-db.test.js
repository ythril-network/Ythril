/**
 * A rename resumed from its marker never gives a space id twice: onto an id configured meanwhile it moves nothing and ends, or, when an
 * earlier attempt already moved data, it keeps its marker and closes only the two spaces it names (Q-1122, design (d), challenge F1-F3, vet S1).
 *
 * ## What it prevents
 *
 * The resume of an interrupted rename (`reconcilePendingSpaceOp`, `server/src/spaces/lifecycle.ts`, at boot and on every reload, and
 * `settlePendingSpaceOpBefore` before every rename or delete) applied `applySpaceRenameToConfig` without the "new id taken" check the
 * rename's own commit has, so a marker `x -> y` met with `y` configured (a hand edit, a create after the crash) moved x's data under y and
 * configured `y` twice. Now the resume asks `spaceIdConfiguredOrRetired` (`server/src/spaces/space-id-claim.ts`) first:
 *
 * - F2: nothing moved yet (every `y_*` collection that x would move has its `x_*` twin standing, x's files whole): the resume moves nothing,
 *   clears the marker, names both ids, and the next rename is not refused (a marker kept for ever would refuse every rename and delete).
 * - S1: an earlier attempt already moved part of x under y: that part cannot be told from y's own, so it cannot be moved back, and clearing
 *   the marker would serve x's documents to y's tokens. The marker is kept, operations on x or y are refused, and an operation on a third
 *   space is not.
 * - F3: the check sits at the call sites, never as a throw inside `applySpaceRenameToConfig`, so a rename's own commit onto an id taken
 *   meanwhile still ends the way it does: what moved is moved back.
 *
 * ## Cases
 *
 *  1. (F2) marker `rs-x -> rs-y`, `rs-y` configured with its own facts, nothing moved: `rs-y` configured once, x's fact still under `rs-x`,
 *     the marker cleared, a line names both ids, and a rename of `rs-x` after it is answered 200.
 *  2. (F3) a rename of `f3-x` to `f3-y`, held at its first collection move while `f3-y` becomes a retired id: the commit is refused, what moved
 *     is back under `f3-x`, no `f3-y_*` collection is left, the marker is gone, and `f3-y` is configured nowhere.
 *  3. (S1) marker `s1-x -> s1-y`, `s1-x_facts` already renamed to `s1-y_facts`, `s1-y` added to the file, then a boot: the marker is kept,
 *     each id is configured once, `s1-x_entities` was not moved, a rename or deletion of `s1-x` or of `s1-y` is refused, and a rename of `s1-z`
 *     is not; the held marker is back after that rename, and one audit row `space.rename_held` says it was held.
 *  4. A resume `s4-x -> s4-y`, of a space without files, that fails part way while `s4-y` is free, then the start creates `s4-x`'s collections
 *     anew, empty, then `s4-y` is configured: the rename is held. Judged by what stands it would look as if nothing had moved, and the marker
 *     would go.
 *  5. A held rename `s5-x -> s5-y` whose `s5-y` left the config again: it stays held and moves nothing more.
 *  6. A held rename `s6-x -> s6-y` whose `s6-x` left the config: it stays held, and `s6-y` is not exchanged with a peer.
 *  7. An operation in front of a held rename whose own marker is gone when it ends (a hand saved an older file, or it was finished twice): the
 *     held rename stays.
 *  8, 9. A marker met with an edit of config.json that this process has not read yet: one that configures the new id, one that removes the
 *     marker. The resume reads it with the write that says it begins to move, and moves nothing.
 *  10. The new id is configured while the resume moves, by an edit that also drops the marker: the rename is held all the same.
 *  11, 12. A hand rewrites the row of the old space to the new id and leaves the marker. The commit clears the marker in the write that gives the new
 *     id, so a standing marker says that nothing was committed: held, or refused and moved back, never read as done.
 *  13. Data that moved without a commit always leaves a marker, also when an edit dropped it during the move and the move then failed.
 *  14. A delete marker is told by its space alone, so one that also names a new id is cleared and not resumed for ever.
 *  15. As 13 for a rename whose commit is refused and whose move back fails, also when its marker stood all the time.
 *  16. A resume that finds both rows and its marker gone at its commit is held: its data stands under an id anyone could create next.
 *  17. No space is created under either id of a held rename.
 *  18. A marker written by hand that names no operation (an unknown type, an id that is no text) is dropped. The end of an operation clears only a
 *     marker that is its own, told by its ids, and two readings of such an id are never equal: the start resumed it for ever.
 *
 * Red at d03b04db8: 1 moves into `rs-y` or keeps the marker (the move meets `rs-y_facts`), and either configures `rs-y` twice or refuses the
 * next rename; 3 moves the rest of `s1-x` and commits, configuring `s1-y` twice and clearing the marker; 2 commits onto the retired id (the
 * commit asked only for a configured one). The move back itself is older: 2 pins that the new check at the call sites keeps it.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/a-resumed-rename-never-gives-a-space-id-twice-db.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { mongoSkipReason, openTestMongo, closeTestMongo } from './_mongo-harness.mjs';
import { tempInstanceDir, removeInstanceDir } from './_vote-round-instance.mjs';
import { auditRowsOf } from './_audit-rows.mjs';
import { waitFor } from '../_shared/wait-for.mjs';

const skip = await mongoSkipReason();
const dir = tempInstanceDir('ythril-resume-repeat-q1122-');
const T = { timeout: 120_000 };
const IDS = ['rs-x', 'rs-y', 'f3-x', 's1-x', 's1-z', 's4-x', 's5-x', 's7-z', 's8-x', 's9-x', 's10-x', 's11-x', 's12-x', 's13-x', 's14-x', 's16-x', 's17-x', 's19-x',
  's21-x', 's21-c', 's22-x', 's22-c', 's23-x', 's23-c', 's23-z', 's24-x', 's24-c', 's24-z'];
const space = id => ({ id, label: id, folders: [], completeLinkage: true });
const dataPath = (...parts) => path.join(process.env['DATA_ROOT'], ...parts);
const answer = r => (r.status === 200 ? 'ok' : `${r.status} ${r.error}`);

describe('a resumed rename never gives a space id twice', { skip }, () => {
  let mongo, loader, renameMod, lifecycle, lines = [], unsubscribe;
  const configured = (id) => loader.getConfig().spaces.filter(s => s.id === id).length;
  const collectionsOf = async (prefix) => (await mongo.getDb().listCollections({}, { nameOnly: true }).toArray())
    .map(c => c.name).filter(n => n.startsWith(`${prefix}_`)).sort();
  const factIds = async (coll) => (await mongo.col(coll).find({}).toArray()).map(d => d._id).sort();

  before(async () => {
    fs.writeFileSync(process.env['CONFIG_PATH'], JSON.stringify({
      instanceId: 'resume-repeat', instanceLabel: 'test', tokens: [], networks: [], spaces: IDS.map(space),
    }, null, 2), { mode: 0o600 });
    loader = await import('../../server/dist/config/loader.js');
    loader.loadConfig();
    mongo = await openTestMongo('dupspacerename');
    for (const id of IDS) {
      await mongo.col(`${id}_facts`).insertOne({ _id: `${id}-f`, spaceId: id, fact: 'x' });
      await mongo.col(`${id}_entities`).insertOne({ _id: `${id}-e`, spaceId: id, name: 'x' });
      await fsp.mkdir(dataPath('files', id), { recursive: true });
      await fsp.writeFile(dataPath('files', id, 'a.md'), 'x');
    }
    renameMod = await import('../../server/dist/spaces/rename.js');
    lifecycle = await import('../../server/dist/spaces/lifecycle.js');
    const { subscribeLogLines } = await import('../../server/dist/util/log.js');
    unsubscribe = subscribeLogLines((l) => { lines.push(String(l)); });
  });
  after(async () => {
    unsubscribe?.();
    await loader?.flushConfig();
    await closeTestMongo();
    removeInstanceDir(dir);
  });
  // A marker a failed case left refuses every later rename: case 2 is a pin that must hold whatever case 1 does.
  afterEach(() => { loader.mutateConfig(cfg => { delete cfg.pendingSpaceOp; }); });

  it('1. (F2) a marker onto a configured id with nothing moved: y once, x unmoved, the marker cleared, and the next rename goes through', T, async () => {
    lines = [];
    const { spaceHold } = await import('../../server/dist/sync/space-exchange-set.js');
    const held = () => ['rs-x', 'rs-y'].map(id => spaceHold(loader.getConfig(), id, 'a-peer'));
    loader.mutateConfig(cfg => { cfg.pendingSpaceOp = { type: 'rename', spaceId: 'rs-x', newId: 'rs-y', startedAt: new Date().toISOString() }; });
    // Before the verdict is stored nobody knows what has moved: a refused commit and a failed resume leave the marker just so.
    assert.deepEqual(held(), ['act owed here', 'act owed here'], 'the new space of an unfinished rename is exchanged until the rename is judged');
    await lifecycle.reconcilePendingSpaceOp();
    assert.deepEqual(held(), [null, null], 'the ended rename still holds its two spaces');
    assert.equal(configured('rs-y'), 1, `rs-y is configured ${configured('rs-y')} times after the resume`);
    assert.equal(configured('rs-x'), 1, `rs-x is configured ${configured('rs-x')} times after the resume`);
    assert.deepEqual(await factIds('rs-x_facts'), ['rs-x-f'], 'x\'s facts left rs-x');
    assert.deepEqual(await factIds('rs-y_facts'), ['rs-y-f'], 'rs-y holds facts that are not its own');
    assert.ok(fs.existsSync(dataPath('files', 'rs-x', 'a.md')), 'x\'s files left rs-x');
    assert.equal(loader.getConfig().pendingSpaceOp, undefined, `the marker onto a configured id was kept: ${JSON.stringify(loader.getConfig().pendingSpaceOp)}`);
    assert.ok(lines.some(l => l.includes('rs-x') && l.includes('rs-y')), 'no line names both ids of the ended resume');
    const next = await renameMod.renameSpaceAct('rs-x', { newId: 'rs-x2' });
    assert.equal(next.status, 200, `a rename after the ended resume was refused: ${answer(next)}`);
    assert.equal(configured('rs-y'), 1);

    // The one question the resume and the commit ask: configured, or retired.
    const { spaceIdConfiguredOrRetired } = await import('../../server/dist/spaces/space-id-claim.js');
    const cfg = structuredClone(loader.getConfig());
    cfg.retiredSpaceIds = ['retired-q1122'];
    assert.deepEqual(['rs-y', 'retired-q1122', 'never-q1122'].map(id => spaceIdConfiguredOrRetired(cfg, id)), [true, true, false]);
  });

  it('2. (F3) a commit onto an id taken meanwhile still moves the data back (pin)', T, async () => {
    const collProto = Object.getPrototypeOf(mongo.col('probe'));
    const real = collProto.rename;
    let release;
    const gate = new Promise(r => { release = r; });
    let reached = false;
    collProto.rename = async function holdMove(...args) {
      if (String(this.collectionName).startsWith('f3-x_')) { reached = true; await gate; }
      return real.apply(this, args);
    };
    let renamed;
    try {
      const renaming = renameMod.renameSpaceAct('f3-x', { newId: 'f3-y' });
      await waitFor(() => reached, 20_000, 50, 'the rename never reached its first collection move');
      loader.mutateConfig(cfg => { cfg.retiredSpaceIds = [...(cfg.retiredSpaceIds ?? []), 'f3-y']; });
      release();
      renamed = await renaming;
    } finally { collProto.rename = real; release(); }
    try {
      assert.notEqual(renamed.status, 200, `the rename committed onto an id taken meanwhile: ${answer(renamed)}`);
      assert.equal(configured('f3-y'), 0, 'the taken id was configured by the refused rename');
      assert.equal(configured('f3-x'), 1, 'the refused rename left the old id');
      assert.ok((await collectionsOf('f3-x')).includes('f3-x_facts'), 'what moved was not moved back under the old id');
      assert.deepEqual(await collectionsOf('f3-y'), [], 'collections of the refused rename stay under the taken id');
      assert.equal(loader.getConfig().pendingSpaceOp, undefined, 'the refused rename kept its marker although everything moved back');
    } finally {
      loader.mutateConfig(cfg => { cfg.retiredSpaceIds = (cfg.retiredSpaceIds ?? []).filter(id => id !== 'f3-y'); });
    }
  });

  it('3. (S1) a marker onto an id configured after an earlier move: kept, x and y closed, a third space not', T, async () => {
    // An earlier attempt moved one collection, then the process died; a hand then added s1-y to the file.
    await mongo.getDb().collection('s1-x_facts').rename('s1-y_facts');
    loader.mutateConfig(cfg => {
      cfg.pendingSpaceOp = { type: 'rename', spaceId: 's1-x', newId: 's1-y', startedAt: new Date().toISOString() };
      cfg.spaces.push(space('s1-y'));
    });
    loader.loadConfig();   // the boot
    await lifecycle.reconcilePendingSpaceOp();
    const op = loader.getConfig().pendingSpaceOp;
    assert.deepEqual(op && [op.type, op.spaceId, op.newId], ['rename', 's1-x', 's1-y'], `the marker after an earlier move was not kept: ${JSON.stringify(op)}`);
    assert.equal(configured('s1-y'), 1, `s1-y is configured ${configured('s1-y')} times`);
    assert.equal(configured('s1-x'), 1, `s1-x is configured ${configured('s1-x')} times`);
    assert.ok((await collectionsOf('s1-x')).includes('s1-x_entities'), 'the resume moved more of s1-x under the taken id');
    // Documents of s1-x stand in s1-y's collections: s1-y's networks must not receive them, and nothing a peer sends may land among them.
    const { spaceHold } = await import('../../server/dist/sync/space-exchange-set.js');
    assert.deepEqual(['s1-x', 's1-y', 's1-z'].map(id => spaceHold(loader.getConfig(), id, 'a-peer')), ['act owed here', 'act owed here', null],
      'a space of a held rename is exchanged with its peers while another space\'s documents stand in it');
    for (const id of ['s1-x', 's1-y']) {
      const r = await renameMod.renameSpaceAct(id, { newId: `${id}9` });
      assert.notEqual(r.status, 200, `a rename of ${id} went through while the marker naming it stands`);
    }
    const third = await renameMod.renameSpaceAct('s1-z', { newId: 's1-z9' });
    assert.equal(third.status, 200, `a rename of a third space was refused behind the kept marker: ${answer(third)}`);

    // The third rename used the one marker: the held one is back after it, still closing its two spaces to a rename and to a deletion.
    const back = loader.getConfig().pendingSpaceOp;
    assert.deepEqual(back && [back.spaceId, back.newId, back.behind], ['s1-x', 's1-y', undefined], `the held marker after another space's rename: ${JSON.stringify(back)}`);
    for (const id of ['s1-x', 's1-y']) {
      await assert.rejects(lifecycle.removeSpace(id), /s1-x.*s1-y/, `a deletion of ${id} went through while the held rename names it`);
      assert.equal(configured(id), 1, `the refused deletion took ${id} out of the config`);
    }
    // Every space operation meets the marker again: the hold is audited once, not each time.
    await lifecycle.reconcilePendingSpaceOp();
    const held = await auditRowsOf(mongo, { operation: 'space.rename_held' });
    assert.deepEqual(held.map(r => [r.spaceId, r.path]), [['s1-x', 'internal:rename-held:s1-y']], `the audit rows of the held rename: ${JSON.stringify(held)}`);
  });

  it('4. (S1) a resume that failed part way, x\'s collections made anew, then y configured: held, never ended as "nothing moved"', T, async () => {
    // A space that holds no file: a files directory standing under the new id alone would show the move by itself.
    await fsp.rm(dataPath('files', 's4-x'), { recursive: true });
    loader.mutateConfig(cfg => { cfg.pendingSpaceOp = { type: 'rename', spaceId: 's4-x', newId: 's4-y', startedAt: new Date().toISOString() }; });
    const collProto = Object.getPrototypeOf(mongo.col('probe'));
    const real = collProto.rename;
    collProto.rename = async function failOne(...args) {
      if (this.collectionName === 's4-x_entities') throw new Error('scripted: this collection does not move');
      return real.apply(this, args);
    };
    try { await lifecycle.reconcilePendingSpaceOp(); } finally { collProto.rename = real; }
    assert.deepEqual(await factIds('s4-y_facts'), ['s4-x-f'], 'fixture: the resume that failed had moved nothing');
    assert.ok(loader.getConfig().pendingSpaceOp, 'fixture: the resume that failed cleared its marker');

    await lifecycle.initSpace('s4-x', { waitForVectorReady: false });   // what the start does to every configured space
    assert.ok((await collectionsOf('s4-x')).includes('s4-x_facts'), 'fixture: the start did not create the moved collection anew');
    const { renameMovedNothing } = await import('../../server/dist/spaces/held-rename.js');
    assert.equal(await renameMovedNothing('s4-x', 's4-y'), true, 'fixture: the move still shows in what stands, so this case asks nothing of the marker');
    loader.mutateConfig(cfg => { cfg.spaces.push(space('s4-y')); });
    await lifecycle.reconcilePendingSpaceOp();

    const op = loader.getConfig().pendingSpaceOp;
    assert.deepEqual(op && [op.spaceId, op.newId, op.newIdTaken], ['s4-x', 's4-y', true],
      `the rename was ended as if nothing had moved, so s4-x's facts are served to s4-y's readers: ${JSON.stringify(op)}`);
    assert.deepEqual(await factIds('s4-x_entities'), ['s4-x-e'], 'the resume moved more of s4-x');
  });

  it('5. a held rename whose new id left the config again moves nothing more and stays held', T, async () => {
    await mongo.getDb().collection('s5-x_facts').rename('s5-y_facts');
    loader.mutateConfig(cfg => {
      cfg.pendingSpaceOp = { type: 'rename', spaceId: 's5-x', newId: 's5-y', startedAt: new Date().toISOString(), newIdTaken: true };
    });
    assert.equal(configured('s5-y'), 0, 'fixture: s5-y is configured');
    await lifecycle.reconcilePendingSpaceOp();
    assert.deepEqual(await factIds('s5-x_entities'), ['s5-x-e'], 'a held rename moved more data once its new id was free: s5-y\'s own data is mixed with it');
    assert.equal(configured('s5-x'), 1, 's5-x left the config');
    assert.equal(loader.getConfig().pendingSpaceOp?.newIdTaken, true, `the held marker was cleared without an operator: ${JSON.stringify(loader.getConfig().pendingSpaceOp)}`);
  });

  it('6. a held rename whose OLD id left the config stays held: its documents still stand in the new space', T, async () => {
    const { spaceHold } = await import('../../server/dist/sync/space-exchange-set.js');
    loader.mutateConfig(cfg => {
      cfg.spaces.push(space('s6-y'));
      cfg.pendingSpaceOp = { type: 'rename', spaceId: 's6-x', newId: 's6-y', startedAt: new Date().toISOString(), newIdTaken: true };
    });
    assert.deepEqual([configured('s6-x'), configured('s6-y')], [0, 1], 'fixture: which of the two ids is configured');
    await lifecycle.reconcilePendingSpaceOp();
    assert.equal(loader.getConfig().pendingSpaceOp?.newIdTaken, true, 'the held marker was cleared as a stale one, although nobody settled whose documents stand in s6-y');
    assert.equal(spaceHold(loader.getConfig(), 's6-y', 'a-peer'), 'act owed here', 's6-y is exchanged while another space\'s documents stand in it');
  });

  it('7. an operation that ends clears its own marker, never the held rename it finds in its place', T, async () => {
    const HELD = { type: 'rename', spaceId: 's7-x', newId: 's7-y', startedAt: new Date().toISOString(), newIdTaken: true };
    loader.mutateConfig(cfg => { cfg.pendingSpaceOp = HELD; });
    const collProto = Object.getPrototypeOf(mongo.col('probe'));
    const real = collProto.rename;
    let front;
    collProto.rename = async function edited(...args) {
      if (!front && String(this.collectionName).startsWith('s7-z_')) {
        front = loader.getConfig().pendingSpaceOp;
        loader.mutateConfig(cfg => { cfg.pendingSpaceOp = HELD; });   // a hand saves the file it opened before this rename began
      }
      return real.apply(this, args);
    };
    let renamed;
    try { renamed = await renameMod.renameSpaceAct('s7-z', { newId: 's7-z9' }); } finally { collProto.rename = real; }
    assert.deepEqual([renamed.status, front?.spaceId, front?.behind?.spaceId], [200, 's7-z', 's7-x'], `fixture: the rename in front of the held one: ${answer(renamed)}`);
    assert.deepEqual(loader.getConfig().pendingSpaceOp, HELD, 'the end of another space\'s rename deleted the held one: its two spaces are free although nobody settled them');

    const { clearSpaceOp } = await import('../../server/dist/spaces/space-op-marker.js');
    const cfg = { pendingSpaceOp: HELD };
    clearSpaceOp(cfg, { type: 'delete', spaceId: 's7-z' });
    assert.deepEqual(cfg.pendingSpaceOp, HELD, 'a deletion that was finished twice deleted the held rename the first end had brought back');
  });

  /** Another hand's edit of config.json that this process has not read yet. */
  const editOnDisk = async (apply) => {
    await loader.flushConfig();
    const file = JSON.parse(fs.readFileSync(process.env['CONFIG_PATH'], 'utf8'));
    apply(file);
    fs.writeFileSync(process.env['CONFIG_PATH'], JSON.stringify(file, null, 2), { mode: 0o600 });
  };
  const UNREAD_EDITS = [
    { what: 'gives the new id to another space', x: 's8-x', y: 's8-y', edit: (file, y) => { file.spaces.push(space(y)); }, yRows: 1 },
    { what: 'removes the marker', x: 's9-x', y: 's9-y', edit: (file) => { delete file.pendingSpaceOp; }, yRows: 0 },
  ];
  for (const [i, { what, x, y, edit, yRows }] of UNREAD_EDITS.entries()) {
    it(`${8 + i}. a resume that meets an edit it had not read, which ${what}, moves nothing`, T, async () => {
      loader.mutateConfig(cfg => { cfg.pendingSpaceOp = { type: 'rename', spaceId: x, newId: y, startedAt: new Date().toISOString() }; });
      await editOnDisk(file => edit(file, y));
      assert.equal(configured(y), 0, 'fixture: the edit was read before the resume');
      await lifecycle.reconcilePendingSpaceOp();
      assert.deepEqual([await factIds(`${x}_facts`), await factIds(`${y}_facts`)], [[`${x}-f`], []], `${x}'s data was moved under ${y}`);
      assert.deepEqual([configured(x), configured(y), loader.getConfig().pendingSpaceOp], [1, yRows, undefined], 'the config after the resume');
    });
  }

  it('10. a resume whose new id is configured while it moves is held, also when the same edit dropped its marker', T, async () => {
    loader.mutateConfig(cfg => { cfg.pendingSpaceOp = { type: 'rename', spaceId: 's10-x', newId: 's10-y', startedAt: new Date().toISOString() }; });
    const collProto = Object.getPrototypeOf(mongo.col('probe'));
    const real = collProto.rename;
    let edited = false;
    collProto.rename = async function duringTheMove(...args) {
      if (!edited && String(this.collectionName).startsWith('s10-x_')) {
        edited = true;
        loader.mutateConfig(cfg => { delete cfg.pendingSpaceOp; cfg.spaces.push(space('s10-y')); });
      }
      return real.apply(this, args);
    };
    try { await lifecycle.reconcilePendingSpaceOp(); } finally { collProto.rename = real; }
    assert.equal(edited, true, 'fixture: the edit was not made during the move');
    const op = loader.getConfig().pendingSpaceOp;
    assert.deepEqual([op?.spaceId, op?.newId, op?.newIdTaken], ['s10-x', 's10-y', true], 's10-x\'s documents stand under a configured s10-y and no marker says so');
  });

  /** One hand edit of the config when the first collection of `x` is about to move, with every other move done as it is (`fail`: the entities refuse). */
  const editDuringTheMove = async (x, edit, run, { fail = false } = {}) => {
    const collProto = Object.getPrototypeOf(mongo.col('probe'));
    const real = collProto.rename;
    let edited = false;
    collProto.rename = async function duringTheMove(...args) {
      if (!edited && String(this.collectionName).startsWith(`${x}_`)) { edited = true; loader.mutateConfig(edit); }
      if (fail && this.collectionName === `${x}_entities`) throw new Error('scripted: this collection does not move');
      return real.apply(this, args);
    };
    try { return await run(); } finally { collProto.rename = real; assert.equal(edited, true, 'fixture: the edit was not made during the move'); }
  };
  /** The row of `x` rewritten by hand to `y`, the marker left as it is. */
  const rewriteRow = (x, y) => (cfg) => { cfg.spaces = [...cfg.spaces.filter(s => s.id !== x), space(y)]; };
  const marker = (x, y) => ({ type: 'rename', spaceId: x, newId: y, startedAt: new Date().toISOString() });
  const heldMarker = () => { const op = loader.getConfig().pendingSpaceOp; return op && [op.spaceId, op.newId, op.newIdTaken]; };

  it('11. a part-moved rename whose old id a hand replaced by its new one is held, not cleared as a stale marker', T, async () => {
    await mongo.getDb().collection('s11-x_facts').rename('s11-y_facts');
    loader.mutateConfig(cfg => { cfg.pendingSpaceOp = marker('s11-x', 's11-y'); rewriteRow('s11-x', 's11-y')(cfg); });
    await lifecycle.reconcilePendingSpaceOp();
    assert.deepEqual(heldMarker(), ['s11-x', 's11-y', true], 's11-y is exchanged with its networks while documents of s11-x stand in it');
  });

  it('12. the same edit during the move: a resume holds the rename, and a rename is refused and moved back', T, async () => {
    loader.mutateConfig(cfg => { cfg.pendingSpaceOp = marker('s12-x', 's12-y'); });
    await editDuringTheMove('s12-x', rewriteRow('s12-x', 's12-y'), () => lifecycle.reconcilePendingSpaceOp());
    assert.deepEqual(heldMarker(), ['s12-x', 's12-y', true], 'the resume took the rewritten row for its own commit');

    loader.mutateConfig(cfg => { delete cfg.pendingSpaceOp; });
    lines = [];
    const renamed = await editDuringTheMove('s13-x', rewriteRow('s13-x', 's13-y'), () => renameMod.renameSpaceAct('s13-x', { newId: 's13-y' }));
    assert.notEqual(renamed.status, 200, 'the rename answered success for a commit a hand made, with its marker still standing');
    assert.deepEqual([await factIds('s13-x_facts'), await factIds('s13-y_facts')], [['s13-x-f'], []], 'the documents of s13-x stay under the configured s13-y');
    assert.ok(lines.some(l => /'s13-x' is not configured/.test(l)), 'the operator is told that s13-x stands whole, although no space has that id any more');
  });

  it('13. a resume that fails after an edit dropped its marker leaves a marker: part of the data has moved', T, async () => {
    loader.mutateConfig(cfg => { cfg.pendingSpaceOp = marker('s14-x', 's14-y'); });
    await editDuringTheMove('s14-x', cfg => { delete cfg.pendingSpaceOp; }, () => lifecycle.reconcilePendingSpaceOp(), { fail: true });
    assert.deepEqual(await factIds('s14-y_facts'), ['s14-x-f'], 'fixture: nothing had moved');
    const op = loader.getConfig().pendingSpaceOp;
    assert.deepEqual([op?.spaceId, op?.newId, op?.mayHaveMoved], ['s14-x', 's14-y', true], 'documents of s14-x stand under a free id and no marker says so');
  });

  it('14. a hand-written delete marker that also names a new id is cleared by its own delete', async () => {
    const { clearSpaceOp } = await import('../../server/dist/spaces/space-op-marker.js');
    const cfg = { pendingSpaceOp: { type: 'delete', spaceId: 's15-x', newId: 's15-y', startedAt: new Date().toISOString() } };
    clearSpaceOp(cfg, { type: 'delete', spaceId: 's15-x' });
    assert.equal(cfg.pendingSpaceOp, undefined, 'the finished delete never clears it, so the start resumes it for ever');
  });

  for (const { x, y, edited, edit } of [
    { x: 's16-x', y: 's16-y', edited: 'dropped its marker too', edit: cfg => { delete cfg.pendingSpaceOp; } },
    { x: 's19-x', y: 's19-y', edited: 'left its marker', edit: () => {} },
  ]) {
    it(`15. a refused rename that cannot be moved back whole leaves a marker that says so, when the edit that gave its new id away ${edited}`, T, async () => {
      const collProto = Object.getPrototypeOf(mongo.col('probe'));
      const real = collProto.rename;
      let renamed;
      collProto.rename = async function noWayBack(...args) {
        if (String(this.collectionName).startsWith(`${y}_`)) throw new Error('scripted: this collection does not move back');
        return real.apply(this, args);
      };
      try {
        renamed = await editDuringTheMove(x, cfg => { edit(cfg); cfg.spaces.push(space(y)); }, () => renameMod.renameSpaceAct(x, { newId: y }));
      } finally { collProto.rename = real; }
      assert.notEqual(renamed.status, 200, 'fixture: the rename committed onto a configured id');
      assert.deepEqual(await factIds(`${y}_facts`), [`${x}-f`], 'fixture: everything was moved back');
      const op = loader.getConfig().pendingSpaceOp;
      assert.deepEqual([op?.spaceId, op?.newId, op?.mayHaveMoved], [x, y, true],
        `${x}'s documents stand under a configured ${y} and no marker says so: the next start makes ${x}'s collections anew, reads "nothing moved", and ends the rename`);
    });
  }

  it('16. a resume whose two rows and marker are all gone when it commits is held, not reported as completed', T, async () => {
    loader.mutateConfig(cfg => { cfg.pendingSpaceOp = marker('s17-x', 's17-y'); });
    await editDuringTheMove('s17-x', cfg => { delete cfg.pendingSpaceOp; cfg.spaces = cfg.spaces.filter(s => s.id !== 's17-x'); }, () => lifecycle.reconcilePendingSpaceOp());
    assert.deepEqual(heldMarker(), ['s17-x', 's17-y', true], 's17-x\'s documents stand under a free s17-y, and the next space created as s17-y takes them over');
  });

  it('17. no space is created under either id of a held rename: its first users would read what stands there', T, async () => {
    loader.mutateConfig(cfg => { cfg.pendingSpaceOp = { ...marker('s18-x', 's18-y'), newIdTaken: true }; });
    for (const id of ['s18-x', 's18-y']) {
      await assert.rejects(lifecycle.createSpace({ id, label: id }, { tokenId: null }), /already exists/, `${id} was created over the data of a held rename`);
      assert.equal(configured(id), 0, `the refused create configured ${id}`);
    }
  });

  /** A rename part moved onto an id that was given away, and a deletion that can go on, in the order `first` says. */
  const besideADeletion = (x, y, gone, { held, first }) => {
    loader.mutateConfig(cfg => {
      if (!cfg.spaces.some(s => s.id === y)) cfg.spaces.push(space(y));
      const rename = { ...marker(x, y), mayHaveMoved: true, ...(held ? { newIdTaken: true } : {}) };
      const removal = { type: 'delete', spaceId: gone, startedAt: new Date().toISOString() };
      cfg.pendingSpaceOp = first === 'rename' ? { ...rename, behind: removal } : { ...removal, behind: rename };
    });
  };
  for (const [n, what, x, y, gone, held] of [
    [19, 'a rename the same resume holds', 's21-x', 's21-y', 's21-c', false],
    [20, 'a rename held before, in front of it in a file edited by hand', 's22-x', 's22-y', 's22-c', true],
  ]) {
    it(`${n}. a deletion is resumed past ${what}: its space does not stay closed until somebody settles the rename`, T, async () => {
      besideADeletion(x, y, gone, { held, first: 'rename' });
      await lifecycle.reconcilePendingSpaceOp();
      assert.equal(configured(gone), 0, `the deletion of ${gone} was not resumed`);
      assert.deepEqual(await collectionsOf(gone), [], `collections of ${gone} stay`);
      assert.deepEqual(heldMarker(), [x, y, true], 'the rename is not held');
      assert.equal(loader.getConfig().pendingSpaceOp.behind, undefined, 'the marker of a deletion that ended stands');
    });
  }

  it('21. a space no marker names is renamed although a resume of it has to hold another rename and finish a deletion first', T, async () => {
    besideADeletion('s23-x', 's23-y', 's23-c', { held: false, first: 'rename' });
    const renamed = await renameMod.renameSpaceAct('s23-z', { newId: 's23-z9' });
    assert.equal(renamed.status, 200, `an unrelated rename is refused over the held one: ${answer(renamed)}`);
    assert.deepEqual([configured('s23-c'), heldMarker()], [0, ['s23-x', 's23-y', true]]);
  });

  it('22. a deletion that fails behind a held rename still stops the next operation, which is told of the deletion', T, async () => {
    besideADeletion('s24-x', 's24-y', 's24-c', { held: true, first: 'rename' });
    const collProto = Object.getPrototypeOf(mongo.col('probe'));
    const real = collProto.drop;
    collProto.drop = async function stays(...args) {
      if (String(this.collectionName).startsWith('s24-c_')) throw new Error('scripted: this collection is not dropped');
      return real.apply(this, args);
    };
    let renamed;
    try { renamed = await renameMod.renameSpaceAct('s24-z', { newId: 's24-z9' }); } finally { collProto.drop = real; }
    assert.notEqual(renamed.status, 200, 'the rename went on past a deletion that did not complete');
    assert.match(renamed.error, /s24-c/, `the refusal does not name the deletion: ${renamed.error}`);
    assert.equal(configured('s24-z'), 1);
  });

  // Last: where this fails, the resume never returns and the run's time bound ends the file.
  it('18. a marker nobody can act on is dropped once, and the held rename behind it stays: the start never waits for it', T, async () => {
    const held = { ...marker('s20-x', 's20-y'), newIdTaken: true };
    for (const [what, bad] of Object.entries({
      'an unknown type': { type: 'move', spaceId: 's17-z' },
      'an unknown type and an id that is no text': { type: 'move', spaceId: { id: 's17-z' } },
      'a deletion whose id is no text': { type: 'delete', spaceId: ['s17-z'] },
      'a rename whose new id is no text': { type: 'rename', spaceId: 's1-z9', newId: { id: 's20-z' } },
      'a rename without a new id': { type: 'rename', spaceId: 's1-z9' },
    })) {
      loader.mutateConfig(cfg => { cfg.pendingSpaceOp = { ...bad, startedAt: new Date().toISOString(), behind: held }; });
      await lifecycle.reconcilePendingSpaceOp();
      assert.deepEqual(loader.getConfig().pendingSpaceOp, held, `after ${what}`);
      assert.equal(configured('s1-z9'), 1, `${what} took a space out of the config`);
    }
  });
});
