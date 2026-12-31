/**
 * A start that could not finish a rename or a deletion says each one that stands, with its reason, and names no step beside it that can lose a link.
 *
 * ## The defect
 *
 * The last line of a start is followed word for word, beside a server that does not run. While a rename or a deletion stood, it named the start on
 * 6.5, a merge by hand, or the settling of the data by hand, and each of them loses links from before 5.0 in some state of such an operation: 6.5
 * converts no space whose deletion was begun, and a list whose records lie under another id reads as settled and is cleared.
 *
 * ## The rule
 *
 * While the settings file holds an entry of a rename or a deletion (`pendingSpaceOp`):
 *
 * - the line names every entry, one that waits behind another that failed included, with the reason why it stands, and beside that reason the store's
 *   when an id could not be asked;
 * - it names neither the start on 6.5 nor a merge, and no ERROR line before it does;
 * - it says how an operation is ended by hand only when no link from before 5.0 can depend on any of them;
 * - an instance without such a link starts as it did, whatever a deletion meets.
 *
 * The guides say the same: no step by hand for a state that can hold such a link.
 *
 * The resume is the real one, on a store that refuses to drop some collections, as it does for a user without that right. The real entry process
 * is asked in `a-start-finishes-what-stands-before-it-asks-db.test.js`, every pair of states in
 * `a-start-is-stopped-by-each-space-that-must-not-be-served-db.test.js`.
 *
 * Run: `node --test testing/standalone/a-start-says-each-operation-it-could-not-finish-db.test.js` (a Mongo the harness accepts, a prior
 * `npm run build` in server/).
 */
import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MongoServerError } from 'mongodb';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { logLinesDuring } from './_log-lines.mjs';
import { readTrackedTextSources } from './_sources.mjs';

const skip = await mongoSkipReason();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-start-says-each-'));
const CONFIG = path.join(root, 'config.json');
// The loader reads CONFIG_PATH when it is first imported.
process.env['CONFIG_PATH'] = CONFIG;
process.env['DATA_ROOT'] = path.join(root, 'data');

const T = { timeout: 120_000 };
const ENTITY = 'aaaaaaaa-0000-4000-8000-000000000111';
const AT = '2026-01-01T00:00:00.000Z';
const MARKED = { completeLinkage: true };
const GENERAL = { id: 'general', label: 'General', builtIn: true, folders: [], ...MARKED };
const START_ON_6_5 = /[Ss]tart this data on the latest 6\.5 release until its log says/;
const MERGE = /[Mm]erge that collection/;
const LEAVE_THE_ENTRY = /Repair what the reason names and start this version again\. Until then leave "pendingSpaceOp" in config\.json as it is/;
const END_IT = /removed the entry of this rename from "pendingSpaceOp"/;

let db, loader, lifecycle, drop, refusalToStart, renameMemoriesToFacts;

const space = (id, over = {}) => ({ id, label: id, folders: [], ...over });
const deletion = (spaceId, over = {}) => ({ type: 'delete', spaceId, startedAt: AT, ...over });
const heldRename = (spaceId, newId) => ({ type: 'rename', spaceId, newId, startedAt: AT, mayHaveMoved: true, newIdTaken: true });
const factOf = (id, over = {}) => ({ _id: `${id}-fact`, spaceId: id, fact: 'a fact', seq: 1, ...over });
/** Facts of `id` with a link in the old list, and with `named` the entity it names: the list is the only copy of the link then. */
async function plantOldList(id, { collection = `${id}_facts`, named = true } = {}) {
  await db.collection(collection).insertMany([factOf(id), factOf(id, { _id: `${id}-listing`, entityIds: [ENTITY], seq: 2 })]);
  if (named) await db.collection(`${id}_entities`).insertOne({ _id: ENTITY, spaceId: id, name: 'E', type: 'thing', seq: 3 });
}
/** Facts whose lists cannot be asked: a view whose pipeline cannot convert its one source record, which the store meets only at a record with a list. */
async function plantUnreadable(id) {
  await db.collection(`${id}-source`).insertOne({ ...factOf(id, { entityIds: [ENTITY] }), a: 'not a number' });
  await db.createCollection(`${id}_facts`, { viewOn: `${id}-source`, pipeline: [{ $match: { $expr: { $gt: [{ $toInt: '$a' }, 0] } } }] });
}
const listOf = async (id, collection = `${id}_facts`) => (await db.collection(collection).findOne({ _id: `${id}-listing` }))?.entityIds;
const saved = () => JSON.parse(fs.readFileSync(CONFIG, 'utf8'));

/** Run `fn` on a store that refuses to drop a collection of `ids`. */
async function whileNoDropOf(ids, fn) {
  const proto = Object.getPrototypeOf(db.collection('probe'));
  const real = proto.drop;
  proto.drop = async function refused(...args) {
    if (ids.some(id => this.collectionName.startsWith(`${id}_`))) {
      throw new MongoServerError({ ok: 0, code: 13, codeName: 'Unauthorized', errmsg: 'scripted: not authorized to drop a collection' });
    }
    return Reflect.apply(real, this, args);
  };
  try { return await fn(); } finally { proto.drop = real; }
}

/** The resume, the walk and the judgement of a start over these settings, as `server/src/index.ts` joins them. `keep`: the ids no collection of which can be dropped. */
async function startOver({ spaces, keep = [], ...config }) {
  fs.writeFileSync(CONFIG, JSON.stringify({
    instanceId: 'start-says-each-test', instanceLabel: 'test', tokens: [], networks: [], spaces: [GENERAL, ...spaces], ...config,
  }), { mode: 0o600 });
  return again({ keep });
}
/** The next start, over the settings file as the one before left it. */
async function again({ keep = [] } = {}) {
  loader.loadConfig();
  const { lines, result: outcome } = await whileNoDropOf(keep, () => logLinesDuring(async () => drop.dropLinkArrays(await lifecycle.resumeStandingSpaceOps())));
  return { lines, outcome, said: refusalToStart(outcome) };
}

/** The start is stopped by one line that says each entry in `entries`, leaves the settings file alone and gives no other step. */
function stoppedByTheEntries(run, ...entries) {
  assert.equal(typeof run.said, 'string', 'the start is not stopped');
  for (const entry of entries) assert.match(run.said, entry);
  assert.match(run.said, LEAVE_THE_ENTRY);
  for (const step of [START_ON_6_5, MERGE, END_IT]) assert.doesNotMatch(run.said, step, 'a step that can lose a link while an operation stands');
}

describe('a start says each operation it could not finish (real MongoDB)', { skip }, () => {
  before(async () => {
    db = (await openTestMongo('startsayseach')).getDb();
    loader = await import('../../server/dist/config/loader.js');
    lifecycle = await import('../../server/dist/spaces/lifecycle.js');
    drop = await import('../../server/dist/db/drop-link-arrays.js');
    ({ refusalToStart } = await import('../../server/dist/db/old-link-lists.js'));
    ({ renameMemoriesToFacts } = await import('../../server/dist/db/rename-memories-to-facts.js'));
  });
  beforeEach(async () => { await db.dropDatabase(); });
  after(async () => {
    await closeTestMongo();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('a deletion that fails each time, of a space with a list: the deletion and its reason, and not 6.5; once the store allows it the server starts', T, async () => {
    const id = 'cannot-be-dropped';
    await plantOldList(id);
    const pendingSpaceOp = deletion(id);
    const first = await startOver({ spaces: [space(id)], pendingSpaceOp, keep: [id] });
    for (const run of [first, await again({ keep: [id] })]) {
      stoppedByTheEntries(run, /deletion of 'cannot-be-dropped' \([^)]*Could not drop collection cannot-be-dropped_facts/);
      // Once the deletion is finished there is no such space, so no further step is promised for it.
      assert.doesNotMatch(run.said, /it then says the step for these/);
      assert.deepEqual([await listOf(id), saved().pendingSpaceOp], [[ENTITY], pendingSpaceOp]);
    }
    const repaired = await again();
    assert.equal(repaired.said, null, `the deletion can be finished, and the start still ends: ${repaired.said}`);
    assert.deepEqual([saved().pendingSpaceOp, saved().spaces.map(s => s.id)], [undefined, ['general']]);
  });

  it('a deletion that fails, of a marked space whose lists are all settled or that cannot be read: the instance starts', T, async () => {
    for (const [id, plant] of [['all-settled', i => plantOldList(i, { named: false })], ['marked-unreadable', plantUnreadable]]) {
      await plant(id);
      const run = await startOver({ spaces: [space(id, MARKED)], pendingSpaceOp: deletion(id), keep: [id] });
      assert.equal(saved().pendingSpaceOp?.spaceId, id, 'fixture: the deletion was finished');
      assert.equal(run.outcome.failed.some(f => f.spaceId === id), id === 'marked-unreadable', `fixture: could ${id} be asked?`);
      assert.equal(run.said, null, `an instance without a list does not start: ${run.said}`);
    }
    assert.equal(await listOf('all-settled'), undefined, 'the settled list was not cleared, so the space was not asked');
  });

  it('the same beside a space to convert: the deletion comes first, with the words that fit what its space can hold', T, async () => {
    await plantOldList('to-convert');
    await db.collection('holds-none_facts').insertOne(factOf('holds-none'));
    const none = await startOver({ spaces: [space('to-convert'), space('holds-none', MARKED)], pendingSpaceOp: deletion('holds-none'), keep: ['holds-none'] });
    assert.match(none.said, /A deletion could not be finished: 'holds-none' \([^)]*Could not drop collection/);
    assert.match(none.said, /holds no link from before 5\.0/);
    assert.doesNotMatch(none.said, START_ON_6_5);
    assert.match(none.said, /'to-convert'\. Settle what is named before first and start this version again; it then says the step for these/);

    await plantUnreadable('marked-unreadable');
    const unread = await startOver({ spaces: [space('to-convert'), space('marked-unreadable', MARKED)], pendingSpaceOp: deletion('marked-unreadable'), keep: ['marked-unreadable'] });
    stoppedByTheEntries(unread, /deletion of 'marked-unreadable' \([^)]*Could not drop collection/);
    assert.match(unread.said, /'to-convert'/);
  });

  it('an id of a rename that cannot be asked: why the rename stands and what the store said are both in the line', T, async () => {
    const [from, to] = ['not-asked-old', 'not-asked-new'];
    await db.collection(`${from}_facts`).insertOne(factOf(from));
    await plantUnreadable(to);
    const run = await startOver({ spaces: [space(from, MARKED), space(to, MARKED)], pendingSpaceOp: heldRename(from, to) });
    const store = run.outcome.failed.find(f => f.spaceId === from)?.reason;
    assert.ok(store, 'fixture: the store answered the question');
    stoppedByTheEntries(run, /rename of 'not-asked-old' to 'not-asked-new' \(/, /'not-asked-new' was given to another space/);
    assert.ok(run.said.includes(store), `what the store said is not in the line: ${run.said}`);
  });

  it('an entry behind one that failed is said too, with what it waits for', T, async () => {
    const [first, waits, from, to] = ['goes-first', 'waits-behind', 'held-old', 'held-new'];
    await db.collection(`${first}_facts`).insertOne(factOf(first));
    await plantOldList(waits);
    await db.collection(`${to}_facts`).insertOne(factOf(to));
    const pendingSpaceOp = deletion(first, { behind: deletion(waits, { behind: heldRename(from, to) }) });
    const run = await startOver({ spaces: [space(first, MARKED), space(waits), space(from, MARKED), space(to, MARKED)], pendingSpaceOp, keep: [first] });
    stoppedByTheEntries(run,
      /deletion of 'goes-first' \(Could not drop collection goes-first_facts/,
      /deletion of 'waits-behind' \(the delete of 'goes-first' that stands before it could not be finished: Could not drop collection goes-first_facts/,
      /rename of 'held-old' to 'held-new' \([^)]*'held-new' was given to another space/);
    assert.deepEqual([await listOf(waits), saved().pendingSpaceOp], [[ENTITY], pendingSpaceOp]);
  });

  it('beside a space whose two facts collections have to be merged, the operation comes first, in the line and in the lines before it', T, async () => {
    const [two, from, to] = ['two-collections', 'held-old', 'held-new'];
    await db.collection(`${two}_facts`).insertOne(factOf(two));
    await plantOldList(two, { collection: `${two}_memories` });
    await db.collection(`${to}_facts`).insertOne(factOf(to));
    const spaces = [space(two), space(from, MARKED), space(to, MARKED)];
    const run = await startOver({ spaces, pendingSpaceOp: heldRename(from, to) });
    assert.match(run.said, /A rename could not be finished: 'held-old' to 'held-new' \(/);
    assert.match(run.said, /'two-collections'\. Settle what is named before first and start this version again; it then says the step for these/);
    for (const line of [run.said, ...run.lines]) assert.doesNotMatch(line, MERGE, 'the merge is a later step');
    // The step on the collections runs before the walk and cannot know what the walk finds, so its line carries the exception.
    const warned = (await logLinesDuring(() => renameMemoriesToFacts())).lines.filter(l => /Merge them and remove two-collections_memories/.test(l));
    assert.equal(warned.length, 1, 'fixture: the two collections are not named');
    assert.match(warned[0], /unless the last line of this start names a rename or a deletion that is not finished, which comes first/, 'the line says to merge, against the last one');
    // Without the entry the merge is the step, so the rule above holds something back.
    const alone = await startOver({ spaces });
    assert.match(alone.said, MERGE);
    assert.ok(alone.lines.some(l => MERGE.test(l)), alone.lines.join('\n'));
  });

  it('no text gives a step by hand for a state that can hold a list: the line, the section it names, the row on it, and each place that says to remove an entry', T, async () => {
    const [from, to] = ['texts-old', 'texts-new'];
    await plantOldList(from, { collection: `${to}_facts` });
    const { said } = await startOver({ spaces: [space(from, MARKED), space(to, MARKED)], pendingSpaceOp: heldRename(from, to) });
    const texts = readTrackedTextSources(['docs/integration-guide', 'changelog/UNRELEASED.md'], { floor: 20 });
    const textOf = name => texts.find(t => t.file.endsWith(name)).text;

    const page = '06c-space-deletion-and-wipe-api.md';
    const section = /^## (A rename\b.*could not be finished)\n([\s\S]*?)(?=^#{1,6} |^---$|(?![\s\S]))/m.exec(textOf(page));
    assert.ok(section, 'the guide has no section on an operation that could not be finished');
    const row = textOf('04g-links-api.md').split('\n').find(l => /^\| A rename\b/.test(l));
    assert.ok(row, 'the guide has no row on an operation that could not be finished');
    for (const [where, text] of [['the last line', said], ['the section', section[2]], ['the row', row]]) {
      assert.doesNotMatch(text, /renameCollection|\$merge|\bdrop\(|remove[sd]? (?:that|the|its) entry|newIdTaken/, `${where} gives a step by hand`);
      assert.match(text, /pendingSpaceOp/, `${where} does not say to leave the entry`);
      assert.match(text, /6\.5/, `${where} does not keep the reader from 6.5`);
    }
    assert.ok(said.includes(`docs/integration-guide/${page}, "${section[1]}"`), `the line names another section than '${section[1]}': ${said}`);
    assert.ok(row.includes(`(${page}#${section[1].toLowerCase().replaceAll(' ', '-')})`), `the row leads to another section than '${section[1]}': ${row}`);

    const ends = texts.flatMap(({ file, text }) => text.split('\n').filter(l => l.includes('pendingSpaceOp') && /removes? (?:that rename's|its) entry/.test(l)).map(l => `${file}: ${l}`));
    assert.ok(ends.length >= 3, `the places that say how a rename is ended were not found: ${ends.length}`);
    assert.deepEqual(ends.filter(l => !/last line of a start says to leave/.test(l)), [], 'a place says to remove the entry, and not when to leave it');
  });
});
