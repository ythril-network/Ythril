/**
 * A space whose rename failed part way, for every test that asks what happens to it next (Q-1152, Q-1153, Q-1154).
 *
 * ## What it sets up
 *
 * `openRenameSpaces` opens ONE door per process and gives it one space per case, since a failed rename leaves its data under two names. `seed` puts a fact
 * and an entity into a space; `failPartWay(x, y)` asks for its rename while the store refuses to move the entities there and the facts back, so the facts
 * stand under `y` and the entities under `x`. `assertWholeUnder(x, y)` is what an ended rename looks like.
 *
 * ## The guards a hand-written copy drops
 *
 * `failPartWay` asserts that the space really stands under two names and that the marker stands: a rename moved back whole passes most of what these tests ask.
 * The store lists collections in an order of its own, so which of the OTHER collections had moved differs from run to run: a case that needs one moved moves it.
 */
import assert from 'node:assert/strict';
import { openToolDoor } from './_tool-door.mjs';
import { clearActEntries, resetRunnerForTest } from './_space-act-harness.mjs';
export const T = { timeout: 120_000 };
/** A schema a conversion can go by, for every space: one type of facts and the entities' one. */
export const META = { suppressEmbeddings: true, typeSchemas: { fact: { note: { propertySchemas: { early: { type: 'number' }, late: { type: 'number' } } } }, entity: { t: { propertySchemas: {} } } } };
/** Past every retry date an act of this file can carry. */
export const LATER = () => Date.now() + 24 * 3_600_000;

export let door, loader, runner, lifecycle, renameMod, db;

/** Open the door over the spaces `ids`. ONE per process: the config, the store layer and the act runner are module singletons. */
export async function openRenameSpaces(suite, ids) {
  door = await openToolDoor({ suite, spaces: ids.map(id => ({ id, label: id, folders: [], meta: structuredClone(META) })) });
  loader = await import('../../server/dist/config/loader.js');
  lifecycle = await import('../../server/dist/spaces/lifecycle.js');
  renameMod = await import('../../server/dist/spaces/rename.js');
  runner = await import('../../server/dist/spaces/space-act-runner.js');
  db = door.mongo.getDb();
}
export async function closeRenameSpaces() {
  try { resetRunnerForTest(runner); } catch { /* never loaded */ }
  await door?.close();
}
/** Before each case: no act, no marker and no network of the case before. */
export function forgetTheCaseBefore() {
  resetRunnerForTest(runner);
  clearActEntries(loader);
  loader.mutateConfig(cfg => { cfg.networks = []; });
}

export const names = async (id) => (await db.listCollections({}, { nameOnly: true }).toArray()).map(c => c.name)
  .filter(n => n.startsWith(`${id}_`)).map(n => n.slice(id.length + 1)).sort();
export const idsIn = async (id, part) => (await db.collection(`${id}_${part}`).find({}).toArray()).map(d => d._id).sort();
export const configured = (...ids) => loader.getConfig().spaces.map(s => s.id).filter(s => ids.includes(s));
export const marker = () => loader.getConfig().pendingSpaceOp;
export const seed = async (id) => {
  await lifecycle.initSpace(id, { waitForVectorReady: false });
  await db.collection(`${id}_facts`).insertOne({ _id: `${id}-f`, spaceId: id, fact: 'x', tags: [], seq: 1 });
  await db.collection(`${id}_entities`).insertOne({ _id: `${id}-e`, spaceId: id, name: 'x', type: 't', tags: [], properties: {}, seq: 2 });
};

/**
 * Ask for the rename of `x` to `y` while the store refuses to move x's entities there and x's facts back: the facts stay under `y`, the entities
 * under `x`. `edit` changes the config when the first collection is about to move.
 */
export async function failPartWay(x, y, { edit } = {}) {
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
export const assertWholeUnder = async (x, y) => {
  assert.deepEqual(configured(x, y), [y], `the rename of ${x} did not end: ${JSON.stringify(marker())}`);
  assert.deepEqual([await idsIn(y, 'facts'), await idsIn(y, 'entities')], [[`${x}-f`], [`${x}-e`]], `documents of ${x} are not under ${y}`);
  assert.deepEqual(await names(x), [], `collections stay under ${x}`);
  assert.equal(marker(), undefined, 'the marker of a rename that ended stands');
};

export const PASSES = {
  'the index pass': async () => { await (await import('../../server/dist/spaces/ensure-query-indexes.js')).ensureQueryIndexes(); },
  'the edge identity job': async () => { await (await import('../../server/dist/spaces/edge-identity-owed.js')).runEdgeIdentityOwedTick(); },
  'the retention sweep\'s indexes': async () => { await (await import('../../server/dist/brain/ttl-sweep.js')).ensureSweepIndexes(); },
};

/** Run `fn` while the store refuses to move the entities of `x`, so an interrupted rename of it cannot be finished. */
export async function whileStuck(x, fn) {
  const proto = Object.getPrototypeOf(db.collection('probe'));
  const real = proto.rename;
  proto.rename = async function stuck(...args) {
    if (this.collectionName === `${x}_entities`) throw new Error('scripted: this collection does not move');
    return real.apply(this, args);
  };
  try { return await fn(); } finally { proto.rename = real; }
}
