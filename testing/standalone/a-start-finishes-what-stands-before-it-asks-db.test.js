/**
 * A start finishes the renames and deletions that stand, and then asks every space for links in lists from before 5.0. No state is an exception.
 *
 * ## The defect
 *
 * A server that serves a space with such a list loses links for good, so a start ends over one. Three kinds of space were not asked and served all
 * the same: one with an unfinished rename, one with a registered deletion, and the built-in space when the settings file did not list it. And the
 * way out that the last line names, a start of 6.5, itself loses links while a rename stands or when that release does not know the space.
 *
 * ## The rule, on the real entry process
 *
 * | what stands | what the start does |
 * | --- | --- |
 * | the built-in space is not in the settings file and holds a list | writes its row, without the mark, and ends with the step on 6.5 |
 * | the same, and the settings file cannot be written | ends, says to repair that, and names no start of 6.5 as a step |
 * | an interrupted rename or deletion | finishes it first; a renamed space is then asked under its new id, a deleted one is no space any more |
 * | the built-in space holds a list, and the settings file reserves its id | ends, says what to take out of the file, and nowhere to purge the space |
 * | a rename that is held, or that cannot be finished, with a list under one of its two ids | clears nothing, and ends with the two ids and the reason; no line of the log gives a step by hand |
 * | the same, and the cause outside is repaired | the next start finishes it, every list still there, and says the step on 6.5 |
 * | the same without a list | starts; beside a space with a list it is named, and the step on 6.5 is held back until it is finished or ended |
 * | a deletion that cannot be finished, of a space without a list | starts |
 * | a registered deletion of a space with a list | ends as for any other space |
 * | data of 4.x, started for the first time | ends, and says that no link was converted or removed: its facts have today's collection name by then |
 *
 * Each case looks at the lists, at the link records and at the settings file afterwards: a line that is right over data that was changed is the loss.
 *
 * Run: `node --test testing/standalone/a-start-finishes-what-stands-before-it-asks-db.test.js` (a Mongo the harness accepts, a prior
 * `npm run build` in server/).
 */
import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { START_MS, startServer } from './_server-start.mjs';
import { actEntry } from './_space-act-harness.mjs';

const skip = await mongoSkipReason();
const SUITE = 'startfinishes';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-start-finishes-'));
const CONFIG = path.join(root, 'config.json');
// The loader reads CONFIG_PATH when it is first imported, which the harness does.
process.env['CONFIG_PATH'] = CONFIG;
process.env['DATA_ROOT'] = path.join(root, 'data');

const T = { timeout: 2 * START_MS };
const ENTITY = 'aaaaaaaa-0000-4000-8000-000000000101';
const AT = '2026-01-01T00:00:00.000Z';
const MARKED = { completeLinkage: true };
const GENERAL = { id: 'general', label: 'General', builtIn: true, folders: [], ...MARKED };
const START_ON_6_5 = /[Ss]tart this data on the latest 6\.5 release until its log says/;

/** The key pair of the instance, which a start makes and writes into both files when it is missing. */
const KEYS = crypto.generateKeyPairSync('ed25519', { publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
fs.writeFileSync(path.join(root, 'secrets.json'), JSON.stringify({ peerTokens: {}, signingPrivateKey: KEYS.privateKey }), { mode: 0o600 });

let db, ONCE;

const space = (id, over = {}) => ({ id, label: id, folders: [], meta: { suppressEmbeddings: true }, ...over });
const rename = (spaceId, newId, over = {}) => ({ type: 'rename', spaceId, newId, startedAt: AT, mayHaveMoved: true, ...over });
const HELD = { newIdTaken: true };

/** Two facts of `id` in `collection`; the second lists the entity, or an empty list. */
const facts = (id, { list = [ENTITY], collection = `${id}_facts` } = {}) => db.collection(collection).insertMany([
  { _id: `${id}-f1`, spaceId: id, fact: 'a fact', seq: 1 },
  { _id: `${id}-f2`, spaceId: id, fact: 'a fact that lists an entity', entityIds: list, seq: 2 },
]);
const entity = (id) => db.collection(`${id}_entities`).insertOne({ _id: ENTITY, spaceId: id, name: 'E', type: 'thing', seq: 3 });

const saved = () => JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
const savedRow = (id) => saved().spaces.find(s => s.id === id);
function settings({ general = true, spaces = [], ...config }) {
  fs.writeFileSync(CONFIG, JSON.stringify({
    // The one-time step on tokens is done and the key pair is there, so a start with nothing to change writes nothing.
    instanceId: 'start-finishes-test', instanceLabel: 'test', tokens: [], networks: [], completedMigrations: [...ONCE], signingPublicKey: KEYS.publicKey,
    spaces: [...(general ? [GENERAL] : []), ...spaces], ...config,
  }), { mode: 0o600 });
}

/** What every collection of `ids` holds. A collection that does not stand is not in it. */
async function held(...ids) {
  const names = (await db.listCollections({}, { nameOnly: true }).toArray()).map(c => c.name).filter(n => ids.some(id => n.startsWith(`${id}_`))).sort();
  return Object.fromEntries(await Promise.all(names.map(async n => [n, await db.collection(n).find({}).sort({ _id: 1 }).toArray()])));
}
const listIn = async (collection, id) => (await db.collection(collection).findOne({ _id: `${id}-f2` }))?.entityIds;
const linkRecords = (id) => db.collection(`${id}_links`).countDocuments({});

/** Run one start and hand it to `look`; the process is ended whatever `look` finds. */
async function started(look) {
  const run = await startServer({ root, suite: SUITE });
  try { return await look(run); } finally { await run.stop(); }
}
/** The start ended by itself and served nobody; its last line names each of `ids`. Answers that line. */
function endedOver(run, ...ids) {
  assert.ok(!run.listened(), `the server went on to serve ${ids.join(', ')}:\n${run.said().slice(-1500)}`);
  assert.equal(run.child.exitCode, 1, run.said().slice(-1500));
  const last = run.lastLine();
  assert.match(last, /FATAL/, `the last line is not the reason: ${last}`);
  for (const id of ids) assert.ok(last.includes(`'${id}'`), `the last line does not name '${id}': ${last}`);
  return last;
}
/** The whole sentence for a space that 6.5 would take for converted: true for each cause, with the cause, one step, and the reason to keep off 6.5. */
function saysWhyTheRowIsNotWritten(last, cause) {
  const sentence = /Links in lists from before 5\.0 in a space that 6\.5 would take for converted, because its row could not be written into the settings file: 'general' \((.*)\)\. Repair what the reason names and start this version again\. Do not start this data on 6\.5 before that: it would clear the lists\./.exec(last);
  assert.ok(sentence, `the line does not hold the sentence: ${last}`);
  assert.match(sentence[1], cause, `the line does not say what keeps the row out of the file: ${last}`);
  assert.doesNotMatch(last, START_ON_6_5, `the start on 6.5 clears these lists: ${last}`);
}
/** The words that an admin has to end a rename by hand, and the exception for a start that says to leave the entry. */
const END_IT = /removed the entry of this rename from "pendingSpaceOp"/;
const UNLESS_THE_LINE_SAYS_SO = /while the last line of a start says to leave the entry, leave it\)/;

/** The line says to repair what the rename met and to start this version again, and gives no other step: neither one by hand, nor 6.5, nor a backup. */
function saysToRepairAndLeaveTheEntry(last) {
  assert.match(last, /A rename or a deletion could not be finished, and links from before 5\.0 can depend on it: rename of '/);
  assert.match(last, /Repair what the reason names and start this version again\. Until then leave "pendingSpaceOp" in config\.json as it is, and do not start this data on 6\.5\./);
  assert.match(last, /06c-space-deletion-and-wipe-api\.md, "A rename or a deletion that could not be finished"/,`the line does not say where more stands: ${last}`);
  assert.doesNotMatch(last, START_ON_6_5, `6.5 would go on with the rename or drop it: ${last}`);
  assert.doesNotMatch(last, END_IT, `the start after that would ask one id alone, and clear the only copy of a link: ${last}`);
  assert.doesNotMatch(last, /backup/, `a restore does not end a rename: ${last}`);
}
/** No line of the whole start gives a step by hand that can lose a link, and the one that says how to end a rename says when not to. */
function saysNoStepByHand(run) {
  const lines = run.said().split('\n');
  const ending = lines.filter(l => /pendingSpaceOp/.test(l) && /remove/.test(l));
  assert.ok(ending.length > 0, 'fixture: the line on the held rename is not in the log');
  for (const line of ending) assert.match(line, UNLESS_THE_LINE_SAYS_SO, `the line says to remove the entry, against the last one: ${line}`);
  for (const line of lines) assert.doesNotMatch(line, /renameCollection|\$merge|\bdrop\(|[Mm]erge that collection|purge/, 'a step by hand while a list can depend on the rename');
}

describe('a start finishes what stands before it asks (the real entry process)', { skip }, () => {
  before(async () => {
    db = (await openTestMongo(SUITE)).getDb();
    ({ ONE_TIME_BOOT_MIGRATIONS: ONCE } = await import('../../server/dist/config/migrate-space-admin-grant.js'));
  });
  beforeEach(async () => { await db.dropDatabase(); });
  after(async () => {
    await closeTestMongo();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('the built-in space that the settings file does not list, with a list: its row is written without the mark, so that 6.5 converts it', T, async () => {
    await facts('general');
    await entity('general');
    settings({ general: false, spaces: [space('beside', MARKED)] });
    const data = await held('general');
    await started(async (run) => {
      const last = endedOver(run, 'general');
      assert.match(last, START_ON_6_5);
      assert.deepEqual(await held('general'), data, 'the start changed the records or the collections of the space');
      assert.deepEqual(savedRow('general'), { id: 'general', label: 'General', builtIn: true, folders: [] },
        '6.5 converts the spaces that the file lists without the mark, and adds this one marked when it is not listed');
    });
  });

  it('the same with a settings file that cannot be written: the file first, because 6.5 would take the space for converted', T, async () => {
    await facts('general');
    settings({ general: false });
    const [data, file] = [await held('general'), fs.readFileSync(CONFIG, 'utf8')];
    // The temporary file of a write is a directory, which fails for every user.
    fs.mkdirSync(`${CONFIG}.tmp`);
    try {
      await started(async (run) => {
        const last = endedOver(run, 'general');
        saysWhyTheRowIsNotWritten(last, /config\.json\.tmp/);
        assert.deepEqual(await held('general'), data);
        assert.equal(fs.readFileSync(CONFIG, 'utf8'), file, 'fixture: the settings file was written');
      });
    } finally { fs.rmSync(`${CONFIG}.tmp`, { recursive: true }); }
  });

  it('the same with a settings file that reserves the id for another kind of entry: what to take out of the file, and nowhere to purge the space', T, async () => {
    await facts('general');
    await entity('general');
    settings({ general: false, retiredSpaceIds: ['general'] });
    const [data, file] = [await held('general'), fs.readFileSync(CONFIG, 'utf8')];
    await started(async (run) => {
      const last = endedOver(run, 'general');
      saysWhyTheRowIsNotWritten(last, /its id stands in "retiredSpaceIds" of config\.json, which reserves it: take it out there/);
      assert.doesNotMatch(last, /writable/, `the file can be written, and the line blames it: ${last}`);
      assert.doesNotMatch(run.said(), /purge/, 'a purge of the id deletes the records whose links are asked for');
      assert.deepEqual(await held('general'), data);
      assert.equal(fs.readFileSync(CONFIG, 'utf8'), file);
    });
    // The step works.
    settings({ general: false });
    await started(async (run) => {
      assert.match(endedOver(run, 'general'), START_ON_6_5);
      assert.deepEqual(await held('general'), data);
    });
  });

  it('an interrupted rename of a marked and of an unmarked space with lists: both are finished, and stop the start under their new ids', T, async () => {
    // The facts of each have moved, its entity has not.
    for (const [from, to] of [['marked-old', 'marked-new'], ['plain-old', 'plain-new']]) { await facts(to); await entity(from); }
    settings({
      spaces: [space('marked-old', MARKED), space('plain-old')],
      pendingSpaceOp: { ...rename('marked-old', 'marked-new'), behind: rename('plain-old', 'plain-new') },
    });
    await started(async (run) => {
      const last = endedOver(run, 'marked-new', 'plain-new');
      assert.ok(!/'(?:marked|plain)-old'/.test(last), `a space is named by an id it no longer has: ${last}`);
      assert.match(last, START_ON_6_5);
      assert.equal(saved().pendingSpaceOp, undefined, 'the start left a rename standing that it can finish');
      assert.deepEqual(saved().spaces.map(s => [s.id, s.completeLinkage === true]), [['general', true], ['marked-new', false], ['plain-new', false]]);
      for (const to of ['marked-new', 'plain-new']) {
        assert.deepEqual(await listIn(`${to}_facts`, to), [ENTITY], `the list of ${to} was cleared`);
        assert.equal(await linkRecords(to), 0, 'a start made a link record');
        assert.equal(await db.collection(`${to}_entities`).countDocuments({ _id: ENTITY }), 1, `the entity of ${to} did not move`);
      }
    });
  });

  it('a held rename, its new id listed and marked, with lists there and their entities under the old id: no list is cleared', T, async () => {
    await facts('held-new');
    await entity('held-old');
    const pendingSpaceOp = rename('held-old', 'held-new', HELD);
    settings({ spaces: [space('held-old', MARKED), space('held-new', MARKED)], pendingSpaceOp });
    const [data, rows] = [await held('held-old', 'held-new'), saved().spaces];
    await started(async (run) => {
      saysToRepairAndLeaveTheEntry(endedOver(run, 'held-old', 'held-new'));
      saysNoStepByHand(run);
      assert.match(run.lastLine(), /given to another space/, 'the line does not say why the rename could not be finished');
      assert.deepEqual(await held('held-old', 'held-new'), data, 'the only copy of a link was cleared');
      assert.deepEqual([saved().spaces, saved().pendingSpaceOp], [rows, pendingSpaceOp]);
    });
  });

  it('a held rename without lists, behind an interrupted deletion: the deletion is finished, and the server starts with the rename as it was', T, async () => {
    // Without the mark and with a list: asked before its deletion is finished, it would stop the start.
    await facts('gone');
    await entity('gone');
    await facts('held-new', { list: [] });
    await entity('held-old');
    const standing = rename('held-old', 'held-new', HELD);
    settings({
      spaces: [space('gone'), space('held-old'), space('held-new', MARKED)],
      pendingSpaceOp: { type: 'delete', spaceId: 'gone', startedAt: AT, behind: standing },
    });
    await started(async (run) => {
      assert.ok(run.listened(), `an instance without a list was not served:\n${run.said().slice(-1500)}`);
      assert.deepEqual(saved().pendingSpaceOp, standing);
      assert.deepEqual(saved().spaces.map(s => [s.id, s.completeLinkage === true]), [['general', true], ['held-old', true], ['held-new', true]]);
      assert.deepEqual(await held('gone'), {}, 'a deleted space left collections');
      assert.deepEqual([await listIn('held-new_facts', 'held-new'), await db.collection('held-old_entities').countDocuments({ _id: ENTITY })], [[], 1],
        'a record of a space whose rename stands was changed');
    });
  });

  it('a held rename without lists beside a space with one: the rename is named with a way out that works, and the start on 6.5 is not', { timeout: 4 * START_MS }, async () => {
    await facts('held-new', { list: [] });
    await entity('held-old');
    await facts('has-a-list');
    const pendingSpaceOp = rename('held-old', 'held-new', HELD);
    settings({ spaces: [space('held-old', MARKED), space('held-new', MARKED), space('has-a-list')], pendingSpaceOp });
    const data = await held('has-a-list', 'held-old', 'held-new');
    await started(async (run) => {
      const last = endedOver(run, 'has-a-list', 'held-old', 'held-new');
      assert.match(last, /A rename could not be finished: 'held-old' to 'held-new' \(/);
      assert.match(last, /Neither id holds a link from before 5\.0\. It has to be finished or ended before the next step/);
      assert.match(last, END_IT, `the rename cannot be finished, and the line does not say how it is ended: ${last}`);
      assert.doesNotMatch(last, /leave "pendingSpaceOp" in config\.json as it is/, 'the line forbids the only step it names');
      assert.doesNotMatch(last, START_ON_6_5, `6.5 would go on with the rename or drop it: ${last}`);
      assert.match(last, /it then says the step for these/, `the operator of the space with the list is left without a step: ${last}`);
      assert.deepEqual(await held('has-a-list', 'held-old', 'held-new'), data);
      assert.deepEqual([savedRow('has-a-list'), saved().pendingSpaceOp], [space('has-a-list'), pendingSpaceOp]);
    });
    // Without the space with the list the same instance starts, and with it the step that the line names leads to the next one.
    settings({ spaces: [space('held-old', MARKED), space('held-new', MARKED)], pendingSpaceOp });
    await started(async (run) => { assert.ok(run.listened(), `an instance without a list was not served:\n${run.said().slice(-1500)}`); });
    settings({ spaces: [space('held-old', MARKED), space('held-new', MARKED), space('has-a-list')] });
    await started(async (run) => { assert.match(endedOver(run, 'has-a-list'), START_ON_6_5); });
  });

  it('a deletion that fails each time, of a marked space without a list: the server starts', T, async () => {
    await facts('stays-marked', { list: [] });
    settings({ spaces: [space('stays-marked', MARKED)], pendingSpaceOp: { type: 'delete', spaceId: 'stays-marked', startedAt: AT } });
    // The folder of the chunked uploads is a file, which fails for every user.
    const chunks = path.join(process.env['DATA_ROOT'], '.chunks');
    fs.rmSync(chunks, { recursive: true, force: true });
    fs.mkdirSync(process.env['DATA_ROOT'], { recursive: true });
    fs.writeFileSync(chunks, '');
    try {
      await started(async (run) => {
        assert.match(run.said(), /Could not complete pending delete/, 'fixture: the deletion was finished');
        assert.ok(run.listened(), `an instance without a list was not served:\n${run.said().slice(-1500)}`);
        assert.equal(saved().pendingSpaceOp?.spaceId, 'stays-marked');
      });
    } finally { fs.rmSync(chunks, { recursive: true, force: true }); }
  });

  it('a rename whose folder cannot be moved, with a list: after the repair the next start finishes it, every list still there, and says the step on 6.5', T, async () => {
    const [from, to] = ['blocked-old', 'blocked-new'];
    await facts(from);
    await entity(from);
    const pendingSpaceOp = rename(from, to);
    settings({ spaces: [space(from, MARKED)], pendingSpaceOp });
    const files = path.join(process.env['DATA_ROOT'], 'files');
    fs.mkdirSync(path.join(files, from), { recursive: true });
    fs.writeFileSync(path.join(files, from, 'a.txt'), 'a file of the space');
    // What stands under the new name is a file, so the folder cannot be moved there.
    fs.writeFileSync(path.join(files, to), '');
    await started(async (run) => {
      const last = endedOver(run, from, to);
      saysToRepairAndLeaveTheEntry(last);
      assert.match(last, /Could not move files directory/, `the line does not say what to repair: ${last}`);
      assert.deepEqual([await listIn(`${to}_facts`, from), saved().pendingSpaceOp?.newId], [[ENTITY], to]);
    });
    fs.rmSync(path.join(files, to));
    await started(async (run) => {
      const last = endedOver(run, to);
      assert.match(last, START_ON_6_5);
      assert.ok(!last.includes(`'${from}'`), `the space is named by an id it no longer has: ${last}`);
      assert.deepEqual([saved().pendingSpaceOp, savedRow(from)], [undefined, undefined], 'the rename was not finished after its cause was repaired');
      assert.deepEqual([await listIn(`${to}_facts`, from), await db.collection(`${to}_entities`).countDocuments({ _id: ENTITY })], [[ENTITY], 1], 'a list or what it names is gone');
      assert.equal(fs.readFileSync(path.join(files, to, 'a.txt'), 'utf8'), 'a file of the space');
    });
  });

  it('a rename that cannot be finished, because records stand under both ids, with lists under the new one: the last line holds the reason', T, async () => {
    await facts('stuck-new');
    await entity('stuck-new');
    await entity('stuck-old');
    settings({ spaces: [space('stuck-old', MARKED)], pendingSpaceOp: rename('stuck-old', 'stuck-new') });
    const data = await held('stuck-old', 'stuck-new');
    await started(async (run) => {
      const last = endedOver(run, 'stuck-old', 'stuck-new');
      saysToRepairAndLeaveTheEntry(last);
      assert.match(last, /Could not rename collection stuck-old_entities/, `the line does not say why the rename could not be finished: ${last}`);
      assert.deepEqual(await held('stuck-old', 'stuck-new'), data);
      assert.deepEqual([savedRow('stuck-old'), saved().pendingSpaceOp], [space('stuck-old', MARKED), rename('stuck-old', 'stuck-new')]);
    });
  });

  it('a registered network deletion of a space with a list, proposed by another member, stops the start: it would only leave the network', T, async () => {
    const id = 'leaves-the-network';
    await facts(id);
    await entity(id);
    const round = { roundId: 'r-1', type: 'space_deletion', spaceId: id, openedAt: AT, deadline: AT, votes: [], passed: true, concluded: true };
    const act = actEntry({ kind: 'delete', localId: id, networkId: 'net-1', rounds: [{ networkId: 'net-1', roundId: 'r-1' }], state: 'owed' });
    settings({
      spaces: [space(id)], pendingSpaceActs: [act],
      networks: [{ id: 'net-1', label: 'club', type: 'club', spaces: [id], members: [], pendingRounds: [round], createdAt: AT }],
    });
    const data = await held(id);
    await started(async (run) => {
      assert.match(endedOver(run, id), START_ON_6_5);
      assert.deepEqual(await held(id), data);
      assert.deepEqual([savedRow(id), saved().pendingSpaceActs, saved().networks[0].spaces], [space(id), [act], [id]]);
    });
  });

  it('data of 4.x that is started for the first time: no link was converted or removed, and that is what the log says', T, async () => {
    const id = 'from-4-x';
    await facts(id, { collection: `${id}_memories` });
    await entity(id);
    settings({ spaces: [space(id)] });
    await started(async (run) => {
      assert.match(endedOver(run, id), START_ON_6_5);
      assert.deepEqual([await listIn(`${id}_facts`, id), await linkRecords(id)], [[ENTITY], 0]);
      assert.deepEqual(savedRow(id), space(id));
      const errors = run.said().split('\n').filter(l => /ERROR/.test(l) && l.includes(id));
      assert.equal(errors.length, 1, run.said().slice(-1500));
      assert.match(errors[0], /[Nn]o link was converted or removed/);
      // The collection of its facts got today's name before the question, which a server of 4.x does not find.
      assert.doesNotMatch(run.said(), /[Nn]o record of (?:it|them) was changed|[Nn]othing (?:of it )?was changed/);
    });
  });
});
