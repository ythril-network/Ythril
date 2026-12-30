/**
 * Which spaces stop a start, with which reason and which step, and what the start leaves as it was.
 *
 * ## The rule
 *
 * After the walk of `dropLinkArrays` a start is stopped (`refusalToStart`, `server/src/db/old-link-lists.ts`) by a space
 *
 * | that | and the step is |
 * | --- | --- |
 * | holds a link in a list from before 5.0 | the latest 6.5 release, until its log says that the space is converted |
 * | holds facts with links under the collection name from before 5.0 | the merge of the two collections; 6.5 is not named |
 * | has no mark and could not be asked | the store's error; the next start asks again |
 * | has no mark while a rename of it is not finished | the backup from before the rename; 6.5 is not named, because it marks such a space unasked |
 * | was marked, holds such a list, and its mark cannot be taken off in the settings file | the file first, and no start of 6.5 before that |
 *
 * and by no other: not by one that is being deleted, and not by a marked one that could not be read. `general` is asked also when the settings
 * file does not list it, because the start adds it right afterwards.
 *
 * Every case looks at the records and at the settings file on disk as well, because a refusal over data that was changed is the loss itself.
 *
 * Two reasons at once are one line. The step to 6.5 is left out of it while another space there would lose something by that step.
 *
 * Run: `node --test testing/standalone/a-start-is-stopped-by-each-space-that-must-not-be-served-db.test.js` (a Mongo the harness accepts, a prior
 * `npm run build` in server/).
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MongoNetworkError } from 'mongodb';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { logLinesDuring } from './_log-lines.mjs';
import { actEntry } from './_space-act-harness.mjs';

const skip = await mongoSkipReason();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-start-stopped-'));
const CONFIG = path.join(root, 'config.json');
// The loader reads CONFIG_PATH when it is first imported.
process.env['CONFIG_PATH'] = CONFIG;

const ENTITY = 'aaaaaaaa-0000-4000-8000-000000000081';
const GENERAL = { id: 'general', label: 'General', builtIn: true, folders: [], completeLinkage: true };
/** The step that a space with an old list needs, and that harms some of the others. */
const START_ON_6_5 = /[Ss]tart this data on the latest 6\.5 release until its log says/;

let db, loader, drop, refusalToStart;

const space = (id, over = {}) => ({ id, label: id, folders: [], ...over });
const MARKED = { completeLinkage: true };
const factOf = (id, over = {}) => ({ _id: `${id}-fact`, spaceId: id, fact: 'a fact', seq: 1, ...over });
const listing = (id) => factOf(id, { _id: `${id}-listing`, entityIds: [ENTITY], seq: 2 });
/** Facts of `id` with a link in the old list, and the entity it names: the list is the only copy of the link. */
async function plantOldList(id, collection = `${id}_facts`) {
  await db.collection(collection).insertMany([factOf(id), listing(id)]);
  await db.collection(`${id}_entities`).insertOne({ _id: ENTITY, spaceId: id, name: 'E', type: 'thing', seq: 3 });
}
/** Facts that no read can reach: a view whose one source record its pipeline cannot convert. */
async function plantUnreadable(id) {
  await db.collection(`${id}-source`).insertOne({ ...listing(id), a: 'not a number' });
  await db.createCollection(`${id}_facts`, { viewOn: `${id}-source`, pipeline: [{ $match: { $expr: { $gt: [{ $toInt: '$a' }, 0] } } }] });
}
/** Each named collection with its records; one that does not stand is empty. */
const records = async (...collections) => Object.fromEntries(await Promise.all(collections.map(async c => [c, await db.collection(c).find({}).sort({ _id: 1 }).toArray()])));

const saved = () => JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
const savedRow = (id) => saved().spaces.find(s => s.id === id);

/**
 * What a start over these settings does until the first service would run. `unwritable`: the settings file cannot be written from the walk on (its
 * temporary file is a directory, which fails for every user).
 */
async function startOver(spaces, { unwritable = false, general = true, ...config } = {}) {
  fs.writeFileSync(CONFIG, JSON.stringify({
    instanceId: 'start-stopped-test', instanceLabel: 'test', tokens: [], networks: [], spaces: [...(general ? [GENERAL] : []), ...spaces], ...config,
  }), { mode: 0o600 });
  loader.loadConfig();
  const blocked = `${CONFIG}.tmp`;
  if (unwritable) fs.mkdirSync(blocked);
  try {
    const { lines, result: outcome } = await logLinesDuring(() => drop.dropLinkArrays());
    return { outcome, lines, said: refusalToStart(outcome) };
  } finally { if (unwritable) fs.rmSync(blocked, { recursive: true }); }
}

/** The start is stopped, by one line that names every one of `ids`. */
function stoppedBy(run, ...ids) {
  assert.equal(typeof run.said, 'string', `the start is not stopped and serves ${ids.join(', ')}`);
  assert.ok(!/[\r\n]/.test(run.said), `the reason is more than one line: ${run.said}`);
  for (const id of ids) assert.ok(run.said.includes(`'${id}'`), `'${id}' is not named: ${run.said}`);
}

describe('a start is stopped by each space that must not be served (real MongoDB)', { skip }, () => {
  before(async () => {
    db = (await openTestMongo('startstopped')).getDb();
    loader = await import('../../server/dist/config/loader.js');
    drop = await import('../../server/dist/db/drop-link-arrays.js');
    ({ refusalToStart } = await import('../../server/dist/db/old-link-lists.js'));
  });
  after(async () => {
    await closeTestMongo();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('a space with a link in an old list: the start on 6.5, until its log says that the space is converted', async () => {
    const id = 'old-list';
    await plantOldList(id);
    const data = await records(`${id}_facts`, `${id}_links`);
    const run = await startOver([space(id)]);
    stoppedBy(run, id);
    assert.match(run.said, /before 5\.0/);
    assert.match(run.said, START_ON_6_5);
    assert.deepEqual(await records(`${id}_facts`, `${id}_links`), data);
    assert.deepEqual(savedRow(id), space(id), 'the row of the space was changed');
  });

  it('facts with links under the collection name from before 5.0: the merge, and not the start on 6.5', async () => {
    const id = 'two-collections';
    await db.collection(`${id}_facts`).insertOne(factOf(id));
    await plantOldList(id, `${id}_memories`);
    const data = await records(`${id}_facts`, `${id}_memories`);
    const run = await startOver([space(id)]);
    stoppedBy(run, id);
    assert.match(run.said, /_memories/);
    assert.match(run.said, /[Mm]erge/);
    assert.match(run.said, /04g-links-api\.md/, 'the line does not say where the steps are');
    assert.doesNotMatch(run.said, START_ON_6_5);
    assert.deepEqual(await records(`${id}_facts`, `${id}_memories`), data);
    assert.deepEqual(savedRow(id), space(id));
  });

  it('a space without the mark that cannot be read: the store\'s error, and the next start asks again', async () => {
    const id = 'unreadable';
    await plantUnreadable(id);
    const run = await startOver([space(id)]);
    stoppedBy(run, id);
    const failure = run.outcome.failed.find(f => f.spaceId === id);
    assert.ok(failure?.reason && run.said.includes(failure.reason), `the store's error is not said: ${run.said}`);
    assert.match(run.said, /start again/);
    assert.deepEqual(savedRow(id), space(id));
  });

  it('every space without the mark that the walk never came to, because the store stopped answering', async () => {
    const [first, later, marked] = ['store-goes', 'never-asked', 'never-asked-but-marked'];
    await plantOldList(later);
    const proto = Object.getPrototypeOf(db.collection('probe'));
    const real = proto.findOne;
    proto.findOne = async function untilTheStoreGoes(...args) {
      if (this.collectionName.startsWith(`${first}_`)) throw new MongoNetworkError('scripted: the connection is gone');
      return Reflect.apply(real, this, args);
    };
    let run;
    try { run = await startOver([space(first), space(later), space(marked, MARKED)]); } finally { proto.findOne = real; }
    stoppedBy(run, first, later);
    assert.ok(!run.said.includes(`'${marked}'`), `a marked space that was not read stops the start: ${run.said}`);
    assert.deepEqual([savedRow(first), savedRow(later), savedRow(marked)], [space(first), space(later), space(marked, MARKED)]);
    assert.deepEqual((await records(`${later}_facts`))[`${later}_facts`].at(-1).entityIds, [ENTITY]);
  });

  it('a space without the mark whose rename is not finished: the backup, and not the start on 6.5', async () => {
    const [id, to] = ['half-moved', 'half-moved-to'];
    // Its facts have moved already, with the list; what still lies under its own id holds none.
    await plantOldList(id, `${to}_facts`);
    const data = await records(`${to}_facts`, `${id}_entities`);
    const pendingSpaceOp = { type: 'rename', spaceId: id, newId: to, startedAt: '2026-01-01T00:00:00.000Z', mayHaveMoved: true };
    const run = await startOver([space(id)], { pendingSpaceOp });
    stoppedBy(run, id);
    assert.match(run.said, /rename/);
    assert.match(run.said, /backup/);
    assert.doesNotMatch(run.said, /6\.5/, 'the line names a version that would mark the space unasked');
    assert.deepEqual(await records(`${to}_facts`, `${id}_entities`), data);
    assert.deepEqual([savedRow(id), saved().pendingSpaceOp], [space(id), pendingSpaceOp]);
  });

  it('a marked space with a link in an old list loses the mark and stops the start as any other', async () => {
    const id = 'marked-old-list';
    await plantOldList(id);
    const data = await records(`${id}_facts`);
    const run = await startOver([space(id, MARKED)]);
    stoppedBy(run, id);
    assert.match(run.said, START_ON_6_5);
    assert.deepEqual(await records(`${id}_facts`), data);
    assert.deepEqual(savedRow(id), space(id), 'the settings file still says that every link of the space is a record');
  });

  it('the same with a settings file that cannot be written: the file first, and no start of 6.5 before that', async () => {
    const id = 'mark-stays';
    await plantOldList(id);
    const data = await records(`${id}_facts`);
    const run = await startOver([space(id, MARKED)], { unwritable: true });
    stoppedBy(run, id);
    assert.match(run.said, /settings file/);
    assert.match(run.said, /writable/);
    assert.match(run.said, /not start (it|this data) on 6\.5/, 'the line does not keep the operator from the start that clears the lists');
    assert.doesNotMatch(run.said, START_ON_6_5);
    assert.deepEqual(await records(`${id}_facts`), data);
    assert.deepEqual(savedRow(id), space(id, MARKED), 'fixture: the settings file was written');
  });

  it('`general`, also when the settings file does not list it', async () => {
    await plantOldList('general');
    try {
      const run = await startOver([], { general: false });
      stoppedBy(run, 'general');
      assert.match(run.said, START_ON_6_5);
      assert.deepEqual((await records('general_facts')).general_facts.at(-1).entityIds, [ENTITY]);
      assert.deepEqual(saved().spaces, [], 'the start wrote the space into the settings file');
    } finally { for (const c of ['facts', 'entities']) await db.collection(`general_${c}`).drop(); }
    const without = await startOver([], { general: false });
    assert.equal(without.said, null, `a first space with nothing in it stops the start: ${without.said}`);
  });

  it('two reasons at once are one line, which names the start on 6.5 only when no space there would lose by it', async () => {
    const [list, two, stays, unread] = ['both-old-list', 'both-two-collections', 'both-mark-stays', 'both-unreadable'];
    await plantOldList(list);
    await db.collection(`${two}_facts`).insertOne(factOf(two));
    await plantOldList(two, `${two}_memories`);
    await plantOldList(stays);
    await plantUnreadable(unread);

    const merge = await startOver([space(list), space(two)]);
    stoppedBy(merge, list, two);
    assert.match(merge.said, /[Mm]erge/);
    assert.doesNotMatch(merge.said, START_ON_6_5, `6.5 would mark '${two}' with its older facts unread: ${merge.said}`);
    assert.match(merge.said, /start this version again/, `the line leaves the operator of '${list}' without a step`);

    const file = await startOver([space(list), space(stays, MARKED)], { unwritable: true });
    stoppedBy(file, list, stays);
    assert.doesNotMatch(file.said, START_ON_6_5, `6.5 would clear the lists of '${stays}': ${file.said}`);

    // A space that nobody can read must not keep the step from the space beside it, or neither ever ends: 6.5 marks no space it cannot read.
    const store = await startOver([space(list), space(unread)]);
    stoppedBy(store, list, unread);
    assert.match(store.said, START_ON_6_5);
  });

  for (const [how, config] of [
    ['by an act', id => ({ pendingSpaceActs: [actEntry({ kind: 'delete', localId: id, state: 'owed' })] })],
    ['by a marker', id => ({ pendingSpaceOp: { type: 'delete', spaceId: id, startedAt: '2026-01-01T00:00:00.000Z' } })],
  ]) {
    it(`a space that is being deleted (${how}) does not stop the start, and is neither asked nor marked`, async () => {
      const id = `goes-${how.split(' ').at(-1)}`;
      await plantOldList(id);
      const data = await records(`${id}_facts`);
      const run = await startOver([space(id)], config(id));
      assert.equal(run.said, null, `a space on its way out holds up the instance: ${run.said}`);
      assert.deepEqual(run.lines.filter(l => l.includes(id)), [], 'the log sends an operator to convert a space that is being deleted');
      assert.deepEqual(await records(`${id}_facts`), data);
      assert.deepEqual(savedRow(id), space(id));
    });
  }

  it('a marked space that cannot be read does not stop the start; it is said, and keeps its mark', async () => {
    const id = 'marked-unreadable';
    await plantUnreadable(id);
    const run = await startOver([space(id, MARKED)]);
    assert.equal(run.said, null, `one unreadable collection stops every space: ${run.said}`);
    assert.equal(run.lines.filter(l => l.includes(`'${id}'`)).length, 1, run.lines.join('\n'));
    assert.deepEqual(savedRow(id), space(id, MARKED));
  });

  it('spaces without old lists do not stop the start, also when the settings file cannot be written', async () => {
    const [none, empty] = ['holds-nothing', 'holds-an-empty-list'];
    await db.collection(`${none}_facts`).insertOne(factOf(none));
    await db.collection(`${empty}_facts`).insertOne(factOf(empty, { entityIds: [] }));
    const readOnly = await startOver([space(none), space(empty)], { unwritable: true });
    assert.equal(readOnly.said, null, `an instance with nothing to convert does not start: ${readOnly.said}`);
    const run = await startOver([space(none), space(empty)]);
    assert.equal(run.said, null);
    assert.deepEqual([savedRow(none), savedRow(empty)], [space(none, MARKED), space(empty, MARKED)]);
  });

  it('the ERROR lines before it say nothing of a server that runs', async () => {
    const [list, two] = ['lines-old-list', 'lines-two-collections'];
    await plantOldList(list);
    await db.collection(`${two}_facts`).insertOne(factOf(two));
    await plantOldList(two, `${two}_memories`);
    const { lines } = await startOver([space(list), space(two)]);
    const errors = lines.filter(l => /\[ERROR/.test(l));
    assert.ok([list, two].every(id => errors.some(l => l.includes(id))), lines.join('\n'));
    for (const line of errors) assert.doesNotMatch(line, /cannot be read here|connections/, 'the process ends, so nobody reads anything here');
  });
});
