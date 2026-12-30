/**
 * A link in a 4.x list that leads to a fact lying only under the collection name from before 5.0 waits for the merge of the two collections, wherever it
 * lies, and asking for it costs a start one read of a space that has no such collection.
 *
 * ## The rule
 *
 * `a-start-converts-no-links-and-names-the-way-out-db` and `the-link-conversion-leaves-a-space-under-an-act-alone-db` hold the rule for one list on one
 * record. Here it is held where a shorter read would miss it or ask too much:
 *
 * - **Behind more than one page,** of the records that list links and of the facts in the older collection: the space is told to merge first, by a
 *   start, marked or not, and by the conversion script.
 * - **Beside the tombstone of that link, or on a deleted file:** no reason to merge. The link was removed on purpose, or no conversion makes one of it.
 * - **The cost:** a marked space without the older collection is asked one read for it, however many records it holds.
 *
 * ## How it fails on the unchanged code
 *
 * The first two spaces are marked, or cleared, and the script calls the unmarked one converted.
 *
 * Run: `node --test testing/standalone/a-list-that-names-an-older-fact-waits-for-the-merge-db.test.js` (a Mongo the harness accepts, a prior
 * `npm run build` in server/).
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';

const skip = await mongoSkipReason();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-older-fact-'));
process.env['CONFIG_PATH'] = path.join(tmpDir, 'config.json');

/** The fact that only the older collection holds; its id sorts behind those of the others there. */
const FACT = 'ffffffff-0000-4000-8000-000000000071';
/** More rows than one page of a read holds. */
const ROWS = 230;
const LISTS = [['chrono', 'marked'], ['chrono', 'unmarked'], ['files', 'marked'], ['files', 'unmarked']]
  .map(([collection, state]) => ({ id: `${state}-${collection}-behind-a-page`, collection, isMarked: state === 'marked' }));
const REMOVED = 'marked-link-to-it-was-removed';
const GONE_FILE = 'marked-deleted-file-names-it';
const FEW = 'marked-with-few-records';
const MANY = 'marked-with-many-records';
const MARKED = [...LISTS.filter(l => l.isMarked).map(l => l.id), REMOVED, GONE_FILE, FEW, MANY];
const SPACES = [...LISTS.map(l => l.id), REMOVED, GONE_FILE, FEW, MANY];

let mongo, db, loader, outcome;
/** The collection each read of the start asked. */
const reads = [];
const ofSpace = (id) => reads.filter(name => name.startsWith(`${id}_`)).sort();
const marked = (id) => loader.getConfig().spaces.find(s => s.id === id).completeLinkage === true;
const row = (spaceId, collection, _id, over = {}) => ({
  _id, spaceId, seq: 1, ...{ facts: { fact: 'a fact' }, chrono: { title: 'an entry' }, files: { path: `${_id}.md` } }[collection], ...over,
});
const many = (make) => Array.from({ length: ROWS }, (_, i) => make(`0-${String(i).padStart(4, '0')}`));
const insert = (spaceId, collection, rows, name = collection) => db.collection(`${spaceId}_${name}`).insertMany(rows.map(([_id, over]) => row(spaceId, collection, _id, over)));

describe('a list that names an older fact waits for the merge (real MongoDB)', { skip }, () => {
  before(async () => {
    mongo = await openTestMongo('olderfact');
    db = mongo.getDb();
    for (const { id, collection } of LISTS) {
      await insert(id, 'facts', [['served']]);
      await insert(id, 'facts', [...many(_id => [_id]), [FACT]], 'memories');
      // Each of the others names a fact that lies in neither collection, so its link is settled.
      await insert(id, collection, [...many(_id => [_id, { memoryIds: [`gone-${_id}`] }]), ['lists-it', { memoryIds: [FACT] }]]);
    }
    const { linkIdFor } = await import('../../server/dist/brain/link-id.js');
    for (const id of [REMOVED, GONE_FILE]) await insert(id, 'facts', [[FACT]], 'memories');
    await insert(REMOVED, 'chrono', [['lists-it', { memoryIds: [FACT] }]]);
    await db.collection(`${REMOVED}_tombstones`).insertOne({
      _id: linkIdFor('lists-it', 'chrono', FACT, 'fact'), spaceId: REMOVED, type: 'link', seq: 3, deletedAt: '2026-01-01T00:00:00.000Z',
    });
    await insert(GONE_FILE, 'files', [['lists-it', { memoryIds: [FACT], deletedAt: '2026-01-01T00:00:00.000Z' }]]);
    for (const collection of ['facts', 'chrono', 'files']) {
      await insert(FEW, collection, [['one']]);
      await insert(MANY, collection, many(_id => [_id]));
    }

    fs.writeFileSync(process.env['CONFIG_PATH'], JSON.stringify({
      instanceId: 'older-fact-test', instanceLabel: 'test', tokens: [], networks: [],
      spaces: SPACES.map(id => ({ id, label: id, folders: [], ...(MARKED.includes(id) ? { completeLinkage: true } : {}) })),
    }), { mode: 0o600 });
    loader = await import('../../server/dist/config/loader.js');
    loader.loadConfig();
    const { dropLinkArrays } = await import('../../server/dist/db/drop-link-arrays.js');
    const proto = Object.getPrototypeOf(db.collection('probe'));
    const { find } = proto;
    // The driver's `findOne` goes through `find`, so this sees both.
    proto.find = function noted(...args) { reads.push(this.collectionName); return Reflect.apply(find, this, args); };
    try { outcome = await dropLinkArrays(); } finally { proto.find = find; }
  });
  after(async () => {
    await closeTestMongo();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  for (const { id, collection, isMarked } of LISTS) {
    it(`a start: the last of ${ROWS + 1} lists in ${collection} names it, in ${isMarked ? 'a marked' : 'an unmarked'} space`, async () => {
      assert.deepEqual([outcome.mergeFirst.includes(id), outcome.unconverted.includes(id), marked(id)], [true, false, false], JSON.stringify(outcome));
      assert.equal(await db.collection(`${id}_${collection}`).countDocuments({ memoryIds: { $exists: true } }), ROWS + 1, 'the start cleared a list');
    });
  }

  it('a start: a link that was removed, or that a deleted file lists, is no reason to merge', async () => {
    assert.deepEqual([marked(REMOVED), marked(GONE_FILE), outcome.mergeFirst.filter(id => id === REMOVED || id === GONE_FILE)], [true, true, []]);
    assert.equal(await db.collection(`${REMOVED}_chrono`).countDocuments({ memoryIds: { $exists: true } }), 0, 'a left-over list was not cleared');
  });

  it('a start: a marked space without the older collection is asked one read for it, and none per record', () => {
    const asked = (id) => ['chrono', 'facts', 'files', 'memories'].map(c => `${id}_${c}`);
    assert.deepEqual([ofSpace(FEW), ofSpace(MANY)], [asked(FEW), asked(MANY)]);
  });

  it('the script: the unmarked spaces are left as they are, and each is named with the merge and the place of its steps, at every run', async () => {
    const unmarked = LISTS.filter(l => !l.isMarked).map(({ id }) => ({ id }));
    const { convertAndMarkSpaces } = await import('../../server/dist/brain/links-conversion.js');
    // A link record to the fact, written by the first run, would answer the question of the second.
    for (const run of ['first', 'second']) {
      const { failedSpaces } = await convertAndMarkSpaces(unmarked);
      assert.deepEqual([failedSpaces.map(f => f.spaceId), unmarked.map(({ id }) => marked(id))], [unmarked.map(({ id }) => id), [false, false]], `the ${run} run`);
      for (const { spaceId, reason } of failedSpaces) assert.match(reason, new RegExp(`${spaceId}_memories.*[Mm]erge.*04g-links-api\\.md`));
    }
    for (const { id } of unmarked) assert.equal(await db.collection(`${id}_links`).countDocuments({}), 0, 'a link was written to a fact the space does not serve');
  });
});
