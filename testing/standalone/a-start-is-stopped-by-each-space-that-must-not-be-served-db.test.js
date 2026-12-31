/**
 * Which spaces stop a start, with which reason and which step, and what the start leaves as it was.
 *
 * ## The rule
 *
 * The walk of `dropLinkArrays` asks every space, and `refusalToStart` (`server/src/db/old-link-lists.ts`) judges its answer. A start is stopped by
 * a space
 *
 * | that | and the step is |
 * | --- | --- |
 * | holds a link in a list from before 5.0 | the latest 6.5 release, until its log says that the space is converted |
 * | holds facts with links under the collection name from before 5.0 | the merge of the two collections |
 * | has no mark and could not be asked | the store's error; the next start asks again |
 * | is one of the two of a rename that is not finished, and a list stands under one of them or one could not be read | the repair of what the rename met; its entry stays |
 * | holds such a list, while the settings file cannot say that it is not converted | the file first, and no start of 6.5 before that |
 *
 * These states do not stop a start: a marked space that could not be read, an unfinished rename without a list, and an unfinished deletion, whose space
 * stops it as any other when it holds a list.
 *
 * **One step at a time.** 6.5 clears the lists of every marked space without asking, and goes on with an unfinished rename or drops it. So the start
 * on 6.5 is the step only when unconverted spaces are ALL that is left; beside any other state, one that stops no start included, the line names
 * that state and says to start this version again. The table of all pairs below holds it, over every state the walk can answer.
 *
 * **While a rename or a deletion is not finished and a list can depend on it,** the line says to repair what it met and to leave its entry in the
 * settings file, and gives no other step, a merge of two collections included.
 *
 * `general` is asked also when the settings file does not list it, because the start adds it right afterwards; with a list it gets a row without the
 * mark, so that 6.5 converts it.
 *
 * Every case looks at the records and at the settings file on disk as well, because a refusal over data that was changed is the loss itself.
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
/** What the line says while a list can depend on a rename or a deletion that is not finished. */
const LEAVE_THE_ENTRY = /Repair what the reason names and start this version again\. Until then leave "pendingSpaceOp" in config\.json as it is, and do not start this data on 6\.5/;
/** The steps by hand, of which the line then gives none. */
const BY_HAND = /removed the entry|[Mm]erge that collection|which data belongs to which/;

let db, loader, drop, bound, refusalToStart;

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

/** An unfinished rename as the settings file keeps it; `HELD` is one that waits for an operator. */
const rename = (spaceId, newId, over = {}) => ({ type: 'rename', spaceId, newId, startedAt: '2026-01-01T00:00:00.000Z', mayHaveMoved: true, ...over });
const HELD = { newIdTaken: true };
/** An unfinished deletion as the settings file keeps it. */
const deletion = (spaceId) => ({ type: 'delete', spaceId, startedAt: '2026-01-01T00:00:00.000Z' });
/** Several operations as the file keeps them: each behind the one before it. */
const chained = (ops) => ops.reduceRight((behind, op) => ({ ...op, ...(behind ? { behind } : {}) }), undefined);

/**
 * What a start over these settings does until the first service would run. `unwritable`: the settings file cannot be written from the walk on (its
 * temporary file is a directory, which fails for every user). `resumed`: what the start's resume of the standing operations came to.
 */
async function startOver(spaces, { unwritable = false, general = true, resumed, ...config } = {}) {
  fs.writeFileSync(CONFIG, JSON.stringify({
    instanceId: 'start-stopped-test', instanceLabel: 'test', tokens: [], networks: [], spaces: [...(general ? [GENERAL] : []), ...spaces], ...config,
  }), { mode: 0o600 });
  loader.loadConfig();
  const blocked = `${CONFIG}.tmp`;
  if (unwritable) fs.mkdirSync(blocked);
  try {
    const { lines, result: outcome } = await logLinesDuring(() => drop.dropLinkArrays(resumed));
    return { outcome, lines, said: refusalToStart(outcome) };
  } finally { if (unwritable) fs.rmSync(blocked, { recursive: true }); }
}

/** The start is stopped, by one line that names every one of `ids`. */
function stoppedBy(run, ...ids) {
  assert.equal(typeof run.said, 'string', `the start is not stopped and serves ${ids.join(', ')}`);
  assert.ok(!/[\r\n]/.test(run.said), `the reason is more than one line: ${run.said}`);
  for (const id of ids) assert.ok(run.said.includes(`'${id}'`), `'${id}' is not named: ${run.said}`);
}
/** Run `fn` while `on` decides about each read of one record: it throws, or answers nothing and the store is asked. */
async function whileReadsMeet(on, fn) {
  const proto = Object.getPrototypeOf(db.collection('probe'));
  const real = proto.findOne;
  proto.findOne = async function met(...args) { on(this.collectionName); return Reflect.apply(real, this, args); };
  try { return await fn(); } finally { proto.findOne = real; }
}
const gone = () => new MongoNetworkError('scripted: the connection is gone');

/**
 * One example of each state the walk can answer, by the name it has in the answer; of `unfinished` one per kind of entry and answer of its space (`in`).
 * `plant` lays its data and gives what the settings file holds of it; `stops` says whether it ends a start by itself; `says` is a word only its
 * sentence has; `mayHoldLists`: a list can depend on the entry. `n` makes a second example of the same state.
 */
const STATES = {
  unconverted: {
    stops: true, says: /does not convert/, step: START_ON_6_5,
    plant: async (id) => { await plantOldList(id); return { spaces: [space(id)] }; },
  },
  markStays: {
    stops: true, says: /row could not be written into the settings file/,
    plant: async (id) => { await plantOldList(id); return { spaces: [space(id, MARKED)], unwritable: true }; },
  },
  mergeFirst: {
    stops: true, says: /collection name from before 5\.0/,
    plant: async (id) => { await db.collection(`${id}_facts`).insertOne(factOf(id)); await plantOldList(id, `${id}_memories`); return { spaces: [space(id)] }; },
  },
  notAsked: {
    stops: true, says: /[Nn]ot marked as converted/,
    plant: async (id) => { await plantUnreadable(id); return { spaces: [space(id)] }; },
  },
  renameWithLists: {
    in: 'unfinished', stops: true, mayHoldLists: true, says: /could not be finished/, ids: id => [id, `${id}-to`],
    plant: async (id) => {
      await plantOldList(id, `${id}-to_facts`);
      return { spaces: [space(id, MARKED), space(`${id}-to`, MARKED)], ops: [rename(id, `${id}-to`, HELD)] };
    },
  },
  renameNotAsked: {
    in: 'unfinished', stops: true, mayHoldLists: true, says: /could not be finished/, ids: id => [id, `${id}-to`],
    plant: async (id) => { await plantUnreadable(`${id}-to`); return { spaces: [space(id, MARKED)], ops: [rename(id, `${id}-to`, HELD)] }; },
  },
  renameWithoutLists: {
    in: 'unfinished', stops: false, says: /could not be finished/, ids: id => [id, `${id}-to`],
    plant: async (id) => { await db.collection(`${id}-to_facts`).insertOne(factOf(id)); return { spaces: [space(id, MARKED)], ops: [rename(id, `${id}-to`, HELD)] }; },
  },
  deletionWithLists: {
    in: 'unfinished', stops: true, mayHoldLists: true, says: /could not be finished/,
    plant: async (id) => { await plantOldList(id); return { spaces: [space(id)], ops: [deletion(id)] }; },
  },
  deletionNotAsked: {
    in: 'unfinished', stops: true, mayHoldLists: true, says: /could not be finished/,
    plant: async (id) => { await plantUnreadable(id); return { spaces: [space(id)], ops: [deletion(id)] }; },
  },
  deletionMarkedNotAsked: {
    in: 'unfinished', stops: false, mayHoldLists: true, says: /could not be finished/,
    plant: async (id) => { await plantUnreadable(id); return { spaces: [space(id, MARKED)], ops: [deletion(id)] }; },
  },
  deletionWithoutLists: {
    in: 'unfinished', stops: false, says: /could not be finished/,
    plant: async (id) => { await db.collection(`${id}_facts`).insertOne(factOf(id)); return { spaces: [space(id, MARKED)], ops: [deletion(id)] }; },
  },
  markedNotAsked: {
    stops: false, says: /[Mm]arked as converted, but/,
    plant: async (id) => { await plantUnreadable(id); return { spaces: [space(id, MARKED)] }; },
  },
};
const idsOf = (state, id) => STATES[state].ids?.(id) ?? [id];
/** The name the state of an example has in the answer of the walk. */
const answeredAs = (state) => STATES[state].in ?? state;

/** What is wrong with the line of a start over these examples, as sentences: nothing when the rule holds. */
function faultsOf(said, examples) {
  const states = examples.map(e => e.state);
  const stopping = examples.filter(e => STATES[e.state].stops);
  if (stopping.length === 0) return said === null ? [] : [`the start is stopped by what stops none: ${said}`];
  if (said === null) return ['the start is not stopped'];
  const wrong = [];
  // A state that stops no start is named where it holds a step back: beside an unconverted space, and a rename or a deletion beside a merge as well.
  const isUnfinished = e => answeredAs(e.state) === 'unfinished';
  const beside = states.includes('unconverted') ? examples : examples.filter(e => STATES[e.state].stops || (states.includes('mergeFirst') && isUnfinished(e)));
  for (const { state, id } of beside) {
    for (const each of idsOf(state, id)) if (!said.includes(`'${each}'`)) wrong.push(`'${each}' is not named: ${said}`);
    if (!STATES[state].says.test(said)) wrong.push(`${state} is not said: ${said}`);
  }
  if (beside.some(e => STATES[e.state].mayHoldLists)) {
    if (!LEAVE_THE_ENTRY.test(said)) wrong.push(`the line does not say to leave the entry: ${said}`);
    if (BY_HAND.test(said)) wrong.push(`the line gives a step by hand while a list can depend on the entry: ${said}`);
  }
  if (beside.some(isUnfinished) && /[Mm]erge that collection/.test(said)) wrong.push(`the merge is said beside an operation that is not finished: ${said}`);
  const alone = states.every(s => s === 'unconverted');
  if (START_ON_6_5.test(said) !== alone) wrong.push(`the start on 6.5 is ${alone ? 'not named' : 'named'}: ${said}`);
  if (!/start this version again/.test(said)) wrong.push(`the line does not say to start this version again: ${said}`);
  if (!alone && states.includes('unconverted') && !/it then says the step for these/.test(said)) wrong.push(`the unconverted space is left without a step: ${said}`);
  return wrong;
}

describe('a start is stopped by each space that must not be served (real MongoDB)', { skip }, () => {
  before(async () => {
    db = (await openTestMongo('startstopped')).getDb();
    loader = await import('../../server/dist/config/loader.js');
    drop = await import('../../server/dist/db/drop-link-arrays.js');
    bound = await import('../../server/dist/db/write-bound.js');
    ({ refusalToStart } = await import('../../server/dist/db/old-link-lists.js'));
  });
  after(async () => {
    await closeTestMongo();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('the table below has an example of every state that the walk answers', async () => {
    const { outcome } = await startOver([]);
    assert.deepEqual(Object.keys(outcome).filter(k => k !== 'cleared' && k !== 'failed').sort(), [...new Set(Object.keys(STATES).map(answeredAs))].sort());
  });

  it('every state alone and every pair of two: which stop, what is named, and that 6.5 is the step only when nothing else is left', async () => {
    const examples = [];
    for (const state of Object.keys(STATES)) {
      for (const n of [1, 2]) {
        const id = `t-${state.toLowerCase()}-${n}`;
        examples.push({ state, id, n, given: await STATES[state].plant(id) });
      }
    }
    const planted = (await db.listCollections({}, { nameOnly: true }).toArray()).map(c => c.name).filter(n => n.startsWith('t-') && !/notasked-\d(?:-to)?_facts$/.test(n));
    const data = await records(...planted);
    const wrong = [];
    const look = async (...of) => {
      const given = of.map(e => e.given);
      const spaces = given.flatMap(g => g.spaces);
      const pendingSpaceOp = chained(given.flatMap(g => g.ops ?? []));
      const { said, outcome } = await startOver(spaces, { unwritable: given.some(g => g.unwritable), ...(pendingSpaceOp ? { pendingSpaceOp } : {}) });
      const what = of.map(e => e.state).join(' + ');
      for (const { state, id } of of) {
        const as = answeredAs(state);
        if (!JSON.stringify(outcome[as] ?? null).includes(id)) wrong.push(`${what}: fixture or walk: ${id} is not in the answer as ${as}`);
      }
      wrong.push(...faultsOf(said, of).map(w => `${what}: ${w}`));
      if (pendingSpaceOp) assert.deepEqual(saved().pendingSpaceOp, pendingSpaceOp, `${what}: an entry was changed in the settings file`);
    };
    const firsts = examples.filter(e => e.n === 1);
    for (const [at, first] of firsts.entries()) {
      await look(first);
      for (const second of firsts.slice(at + 1)) await look(first, second);
      await look(first, examples.find(e => e.state === first.state && e.n === 2));
    }
    assert.deepEqual(wrong, []);
    assert.deepEqual(await records(...planted), data, 'one of the starts changed a record');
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
    assert.match(run.said, /start this version again/);
    assert.deepEqual(savedRow(id), space(id));
  });

  it('every space without the mark that the walk never came to, because the store stopped answering', async () => {
    const [first, later, marked] = ['store-goes', 'never-asked', 'never-asked-but-marked'];
    await plantOldList(later);
    const run = await whileReadsMeet(name => { if (name.startsWith(`${first}_`)) throw gone(); },
      () => startOver([space(first), space(later), space(marked, MARKED)]));
    stoppedBy(run, first, later);
    assert.ok(!run.said.includes(`'${marked}'`), `a marked space that was not read stops the start: ${run.said}`);
    assert.deepEqual([savedRow(first), savedRow(later), savedRow(marked)], [space(first), space(later), space(marked, MARKED)]);
    assert.deepEqual((await records(`${later}_facts`))[`${later}_facts`].at(-1).entityIds, [ENTITY]);
  });

  it('marked spaces that the walk never came to, beside one with a list: they are named, and the start on 6.5 is held back', async () => {
    const [list, first, later] = ['walk-ends-list', 'walk-ends-here', 'walk-ends-before'];
    await plantOldList(list);
    await plantOldList(later);
    const run = await whileReadsMeet(name => { if (name.startsWith(`${first}_`)) throw gone(); },
      () => startOver([space(list), space(first, MARKED), space(later, MARKED)]));
    stoppedBy(run, list, first, later);
    assert.doesNotMatch(run.said, START_ON_6_5, `6.5 would clear the lists of '${later}', which nobody has asked: ${run.said}`);
    assert.match(run.said, /it then says the step for these/);
    assert.deepEqual((await records(`${later}_facts`))[`${later}_facts`].at(-1).entityIds, [ENTITY]);
    assert.deepEqual([savedRow(first), savedRow(later)], [space(first, MARKED), space(later, MARKED)]);
  });

  it('a rename that is not finished, with a list under its new id: its two ids, the reason and its repair; no step by hand, no backup, no start on 6.5', async () => {
    const [id, to] = ['half-moved', 'half-moved-to'];
    // Its facts have moved already, with the list; what still lies under its own id holds none.
    await plantOldList(id, `${to}_facts`);
    const data = await records(`${to}_facts`, `${id}_entities`);
    const pendingSpaceOp = rename(id, to);
    for (const over of [{}, MARKED]) {
      const run = await startOver([space(id, over)], { pendingSpaceOp, resumed: { completed: false, reason: 'scripted: a step of it failed' } });
      stoppedBy(run, id, to);
      assert.match(run.said, /rename/);
      assert.match(run.said, /scripted: a step of it failed/, `the reason of the resume is not said: ${run.said}`);
      assert.match(run.said, /06c-space-deletion-and-wipe-api\.md/, 'the line does not say where the way out is');
      assert.match(run.said, LEAVE_THE_ENTRY);
      assert.doesNotMatch(run.said, BY_HAND, 'each step by hand loses links in some state of such a rename');
      assert.doesNotMatch(run.said, /backup/, 'a restore does not end a rename: the settings file still names it');
      assert.doesNotMatch(run.said, START_ON_6_5, '6.5 would go on with the rename or mark the space unasked');
      assert.deepEqual(await records(`${to}_facts`, `${id}_entities`), data);
      assert.deepEqual([savedRow(id), saved().pendingSpaceOp], [space(id, over), pendingSpaceOp]);
    }
  });

  it('a rename behind a deletion that could not be finished: the reason names the deletion', async () => {
    const [id, to, first] = ['waits-behind', 'waits-behind-to', 'goes-first'];
    await plantOldList(id, `${to}_facts`);
    const pendingSpaceOp = chained([deletion(first), rename(id, to)]);
    const run = await startOver([space(id, MARKED), space(first, MARKED)], { pendingSpaceOp, resumed: { completed: false, reason: 'scripted: the folder is in use' } });
    stoppedBy(run, id, to, first);
    assert.match(run.said, /scripted: the folder is in use/);
  });

  it('a rename that is not finished, without a list: nothing of its two spaces is cleared, and each gets its mark once no rename that names it holds a list', async () => {
    const [id, to, held, heldTo] = ['clean-from', 'clean-to', 'two-ways', 'two-ways-to'];
    await db.collection(`${to}_facts`).insertOne(factOf(to, { entityIds: [] }));
    const data = await records(`${to}_facts`);
    const ops = chained([rename(id, to, HELD)]);
    const run = await startOver([space(id), space(to)], { pendingSpaceOp: ops });
    assert.equal(run.said, null, `a rename without a list stops the start: ${run.said}`);
    assert.deepEqual([savedRow(id), savedRow(to), saved().pendingSpaceOp], [space(id, MARKED), space(to, MARKED), ops]);
    assert.deepEqual(await records(`${to}_facts`), data, 'an empty list was cleared in a space whose rename stands');

    // The same space with a second rename, which has moved a list.
    await plantOldList(held, `${heldTo}_facts`);
    const two = await startOver([space(held)], { pendingSpaceOp: chained([rename(held, to, HELD), rename(held, heldTo, HELD)]) });
    stoppedBy(two, held, heldTo);
    assert.deepEqual(savedRow(held), space(held), 'a space with a list under another id was marked as converted');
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
    assert.match(run.said, /its row could not be written into the settings file: 'mark-stays' \([^)]+\)\. Repair what the reason names and start this version again\./);
    assert.match(run.said, /not start (it|this data) on 6\.5/, 'the line does not keep the operator from the start that clears the lists');
    assert.doesNotMatch(run.said, START_ON_6_5);
    assert.deepEqual(await records(`${id}_facts`), data);
    assert.deepEqual(savedRow(id), space(id, MARKED), 'fixture: the settings file was written');
  });

  it('`general`, also when the settings file does not list it: with a list it gets its row, without the mark', async () => {
    const row = { id: 'general', label: 'General', builtIn: true, folders: [] };
    const dropGeneral = async () => { for (const c of ['facts', 'memories', 'entities']) await db.collection(`general_${c}`).drop(); };
    await plantOldList('general');
    try {
      const run = await startOver([], { general: false });
      stoppedBy(run, 'general');
      assert.match(run.said, START_ON_6_5);
      assert.deepEqual((await records('general_facts')).general_facts.at(-1).entityIds, [ENTITY]);
      assert.deepEqual(saved().spaces, [row], '6.5 adds the space already marked when it is not listed, and clears its lists at the start after that');

      const readOnly = await startOver([], { general: false, unwritable: true });
      stoppedBy(readOnly, 'general');
      assert.match(readOnly.said, /not start (it|this data) on 6\.5/);
      assert.doesNotMatch(readOnly.said, START_ON_6_5);
      assert.deepEqual(saved().spaces, [], 'fixture: the settings file was written');
    } finally { await dropGeneral(); }

    // The older facts hold the list: the row is needed all the same, and the merge comes first.
    await db.collection('general_facts').insertOne(factOf('general'));
    await plantOldList('general', 'general_memories');
    try {
      const run = await startOver([], { general: false });
      stoppedBy(run, 'general');
      assert.match(run.said, /[Mm]erge/);
      assert.deepEqual(saved().spaces, [row]);
    } finally { await dropGeneral(); }

    const without = await startOver([], { general: false });
    assert.equal(without.said, null, `a first space with nothing in it stops the start: ${without.said}`);
    assert.deepEqual(saved().spaces, [], 'a space with nothing in it is the later step\'s to add');
  });

  it('two reasons at once are one line, which names the start on 6.5 only when nothing else is left', async () => {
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

    // 6.5 marks the space nobody could read, once it can be read there, with its older facts unread; from then on no start asks it about them.
    const store = await startOver([space(list), space(unread)]);
    stoppedBy(store, list, unread);
    assert.doesNotMatch(store.said, START_ON_6_5, `the start on 6.5 is named beside a space that nobody has asked: ${store.said}`);
    assert.match(store.said, /it then says the step for these/, `the line leaves the operator of '${list}' without a step`);
  });

  for (const [how, id, config, step] of [
    ['is registered, which changes no step', 'goes-later', { pendingSpaceActs: [actEntry({ kind: 'delete', localId: 'goes-later', state: 'owed' })] }, START_ON_6_5],
    ['could not be finished, which is the first step', 'goes-first-of-all', {
      pendingSpaceOp: deletion('goes-first-of-all'), resumed: { completed: false, reason: 'scripted: the drop is refused' },
    }, /deletion of 'goes-first-of-all' \(scripted: the drop is refused\)\. Repair what the reason names/],
  ]) {
    it(`a space with a list stops the start when its deletion ${how}`, async () => {
      await plantOldList(id);
      const data = await records(`${id}_facts`);
      const run = await startOver([space(id)], config);
      stoppedBy(run, id);
      assert.match(run.said, step);
      assert.equal(START_ON_6_5.test(run.said), step === START_ON_6_5, `6.5 converts no space whose deletion was begun: ${run.said}`);
      assert.equal(run.lines.filter(l => l.includes(id)).length, 1, run.lines.join('\n'));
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

  it('no question of the walk is ended by the time limit of housekeeping, or a large space would never be asked to its end', async () => {
    const [list, marked, id, to] = ['bound-unmarked', 'bound-marked', 'bound-moving', 'bound-moving-to'];
    await plantOldList(list);
    await plantOldList(marked);
    const read = new Map();
    const run = await whileReadsMeet(name => { read.set(name, [...(read.get(name) ?? []), bound.boundOperationMs()]); }, async () => {
      const proto = Object.getPrototypeOf(db.collection('probe'));
      const real = proto.find;
      proto.find = function met(...args) { read.set(`${this.collectionName} (page)`, [bound.boundOperationMs()]); return Reflect.apply(real, this, args); };
      try {
        return await startOver([space(list), space(marked, MARKED), space(id)], { pendingSpaceOp: rename(id, to, HELD), general: false });
      } finally { proto.find = real; }
    });
    stoppedBy(run, list, marked);
    // One read of each question: the older facts, the served records, the settled links, and both of them for each id of a rename and for `general`.
    for (const name of [`${list}_memories`, `${list}_facts`, `${marked}_facts`, `${marked}_facts (page)`, `${id}_memories`, `${id}_facts`, `${to}_memories`, `${to}_facts`,
      'general_memories', 'general_facts']) {
      assert.ok(read.has(name), `fixture: ${name} was not read; read were ${[...read.keys()].join(', ')}`);
    }
    assert.deepEqual([...read].filter(([, bounds]) => bounds.some(ms => ms !== undefined)), [], 'a question runs inside the bound');
  });

  it('the ERROR lines before it say nothing of a server that runs, and not that nothing was changed', async () => {
    const [list, two] = ['lines-old-list', 'lines-two-collections'];
    await plantOldList(list);
    await db.collection(`${two}_facts`).insertOne(factOf(two));
    await plantOldList(two, `${two}_memories`);
    const { lines } = await startOver([space(list), space(two)]);
    const errors = lines.filter(l => /\[ERROR/.test(l));
    assert.ok([list, two].every(id => errors.some(l => l.includes(id))), lines.join('\n'));
    for (const line of errors) {
      assert.doesNotMatch(line, /cannot be read here|connections/, 'the process ends, so nobody reads anything here');
      assert.match(line, /[Nn]o link was converted or removed/);
      assert.doesNotMatch(line, /[Nn]o record/, 'the collection of 4.x facts got today\'s name before the question');
    }
  });
});
