/**
 * A start converts no links: a space that still holds the 4.x link lists is named with the way out, and any other space is marked.
 *
 * ## The rule
 *
 * Until 5.0 a link was an id in a list on the fact, the chrono entry or the file. The 5.x and 6.x starts turned the lists into link records and
 * marked the space (`completeLinkage`). From 7.0 on no start does; `dropLinkArrays` (`server/src/db/drop-link-arrays.ts`) asks each unmarked space
 * one question instead:
 *
 * - **It holds a list with a link in it:** nothing of the space is touched and it stays unmarked. One ERROR line names every such space and the
 *   version whose start converts it.
 * - **It holds none:** there is nothing to convert, so it is marked, and its connections can be read. An empty list and the list of a deleted
 *   file hold nothing a conversion would turn into a link.
 * - **Its facts lie under the name from before 5.0 as well, with a link:** it stays unmarked, and a line of its own says that the two collections have
 *   to be merged first. Marked, it would lose the links of the merged facts at the next start.
 * - **A list names a fact that lies only under the name from before 5.0:** the same line, whether the space is marked or not. No conversion looks
 *   there, so each would write a link that leads nowhere; after the merge the link can be converted.
 * - **It cannot be read:** it stays unmarked and is named with the reason, and the space after it is still asked.
 *
 * A marked space is asked as well, because facts can have been copied into it since. A listed link that is a record, was removed (its tombstone
 * stands) or names a record that is gone is a left-over, and the lists are cleared (`the-retired-arrays-leave-the-disk-db.test.js`). Any other
 * one is the only copy of a link: nothing of the space is cleared, the mark goes, and the ERROR line names the space.
 *
 * Run: `node --test testing/standalone/a-start-converts-no-links-and-names-the-way-out-db.test.js` (a Mongo the harness accepts, a prior
 * `npm run build` in server/).
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';

const skip = await mongoSkipReason();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-start-links-'));
// The loader reads CONFIG_PATH when it is first imported.
process.env['CONFIG_PATH'] = path.join(tmpDir, 'config.json');

const ENTITY = 'aaaaaaaa-0000-4000-8000-000000000061';
const FACT = 'aaaaaaaa-0000-4000-8000-000000000062';
const ENTRY = 'aaaaaaaa-0000-4000-8000-000000000063';
/** What each list names: the collection and the row of a record that exists. */
const TARGET_OF = {
  entityIds: ['entities', { _id: ENTITY, name: 'E', type: 'thing', seq: 1 }],
  memoryIds: ['facts', { _id: FACT, fact: 'a listed fact', seq: 1 }],
  chronoIds: ['chrono', { _id: ENTRY, title: 'a listed entry', seq: 1 }],
};

/** The six lists, by the collection of the record that held them: a space with a link in any one of them is held back. */
const OLD_LISTS = [
  ['facts', 'entityIds'], ['chrono', 'entityIds'], ['chrono', 'memoryIds'],
  ['files', 'entityIds'], ['files', 'memoryIds'], ['files', 'chronoIds'],
];
const HOLDING = OLD_LISTS.map(([collection, list]) => ({ id: `holds-${collection}-${list.toLowerCase()}`, collection, list }));
const NONE = 'holds-none';
const EMPTY = 'holds-empty-lists';
const GONE = 'holds-a-deleted-files-list';
const UNREADABLE = 'cannot-be-read';
/** Its facts lie under today's name and, with a link, under the name from before 5.0 as well: what the rename of the collection leaves for a person. */
const TWICE = 'holds-two-facts-collections';
const TWICE_NO_LINK = 'holds-two-without-a-link';
/** Marked as converted, with a fact that lists a link: whether the list is a left-over depends on what else is known of that link. */
const MARKED_NOWHERE = 'marked-link-nowhere-else';
const MARKED_CHRONO = 'marked-entry-link-nowhere-else';
const MARKED_RECORD = 'marked-link-is-a-record';
const MARKED_REMOVED = 'marked-link-was-removed';
const MARKED_TARGET_GONE = 'marked-target-is-gone';
const MARKED = [MARKED_NOWHERE, MARKED_CHRONO, MARKED_RECORD, MARKED_REMOVED, MARKED_TARGET_GONE];
/** Marked, with the one unsettled link of each list on the last record, behind more records than one page of the read holds. */
const LONG = OLD_LISTS.map(([collection, list]) => ({ id: `long-${collection}-${list.toLowerCase()}`, collection, list }));
const LONG_ROWS = 230;
/** Marked, with the only listed link on a deleted file: no conversion ever made a link of it. */
const MARKED_GONE_FILE = 'marked-deleted-file';
/** A list names a fact that lies only in the older of two facts collections. */
const UNMERGED = ['chrono', 'files'].flatMap(collection => [true, false].map(isMarked => ({
  id: `${isMarked ? 'marked' : 'unmarked'}-${collection}-lists-an-older-fact`, collection, isMarked,
})));
/** The same, where that link is a record already, and where the fact lies in both collections. */
const OLDER_RECORD = 'marked-older-fact-has-its-record';
const OLDER_IN_BOTH = 'marked-older-fact-is-served-too';
const WITH_MARK = [...MARKED, ...LONG.map(l => l.id), MARKED_GONE_FILE, ...UNMERGED.filter(u => u.isMarked).map(u => u.id), OLDER_RECORD, OLDER_IN_BOTH];
const LAST = 'comes-last';
const SPACES = [...WITH_MARK, ...UNMERGED.filter(u => !u.isMarked).map(u => u.id), ...HOLDING.map(h => h.id), NONE, EMPTY, GONE, UNREADABLE, TWICE, TWICE_NO_LINK, LAST];

let mongo, loader, outcome;
const lines = [];

const row = (space, collection, over = {}) => ({
  _id: `${space}-${collection}`, spaceId: space, seq: 1,
  ...(collection === 'facts' ? { fact: 'a fact' } : collection === 'chrono' ? { title: 'an entry' } : { path: `${space}.md` }), ...over,
});
const marked = id => loader.getConfig().spaces.find(s => s.id === id)?.completeLinkage === true;
const errorLines = () => lines.filter(l => /\[ERROR/.test(l));

describe('a start converts no links (real MongoDB)', { skip }, () => {
  before(async () => {
    mongo = await openTestMongo('startlinks');
    const db = mongo.getDb();
    for (const { id, collection, list } of HOLDING) {
      await db.collection(`${id}_entities`).insertOne({ _id: ENTITY, spaceId: id, name: 'E', type: 'thing', seq: 1 });
      // The list lies on the last of the space's records, so a read that stops at the first one shows.
      await db.collection(`${id}_${collection}`).insertMany([row(id, collection), row(id, collection, { _id: `${id}-with-a-link`, [list]: [ENTITY], seq: 2 })]);
    }
    await db.collection(`${NONE}_facts`).insertOne(row(NONE, 'facts'));
    for (const c of ['facts', 'chrono', 'files']) {
      await db.collection(`${EMPTY}_${c}`).insertOne(row(EMPTY, c, Object.fromEntries(OLD_LISTS.filter(([of]) => of === c).map(([, list]) => [list, []]))));
    }
    await db.collection(`${GONE}_files`).insertOne(row(GONE, 'files', { entityIds: [ENTITY], deletedAt: '2026-01-01T00:00:00.000Z' }));
    // A view whose one source record its pipeline cannot convert: every read that reaches the record fails.
    await db.collection('startlinks_source').insertOne(row(UNREADABLE, 'facts', { entityIds: [ENTITY], a: 'not a number' }));
    await db.createCollection(`${UNREADABLE}_facts`, { viewOn: 'startlinks_source', pipeline: [{ $match: { $expr: { $gt: [{ $toInt: '$a' }, 0] } } }] });
    for (const [id, over] of [[TWICE, { entityIds: [ENTITY] }], [TWICE_NO_LINK, {}]]) {
      await db.collection(`${id}_facts`).insertOne(row(id, 'facts'));
      await db.collection(`${id}_memories`).insertOne(row(id, 'facts', { _id: `${id}-older`, ...over }));
    }
    await db.collection(`${LAST}_facts`).insertOne(row(LAST, 'facts'));
    const { linkIdFor } = await import('../../server/dist/brain/link-id.js');
    for (const id of MARKED) {
      const [collection, kind] = id === MARKED_CHRONO ? ['chrono', 'chrono'] : ['facts', 'fact'];
      if (id !== MARKED_TARGET_GONE) await db.collection(`${id}_entities`).insertOne({ _id: ENTITY, spaceId: id, name: 'E', type: 'thing', seq: 1 });
      // The row before it lists a link that is settled, so a read that stops at the first list shows.
      const settled = row(id, collection, { entityIds: ['bbbbbbbb-0000-4000-8000-000000000061'] });
      const listing = row(id, collection, { _id: `${id}-with-a-link`, entityIds: [ENTITY], seq: 2 });
      await db.collection(`${id}_${collection}`).insertMany([settled, listing]);
      const linkId = linkIdFor(listing._id, kind, ENTITY, 'entity');
      if (id === MARKED_RECORD) await db.collection(`${id}_links`).insertOne({ _id: linkId, spaceId: id, from: listing._id, fromKind: kind, to: ENTITY, toKind: 'entity', seq: 3 });
      if (id === MARKED_REMOVED) await db.collection(`${id}_tombstones`).insertOne({ _id: linkId, spaceId: id, type: 'link', seq: 3, deletedAt: '2026-01-01T00:00:00.000Z' });
    }
    for (const { id, collection, list } of LONG) {
      const [of, target] = TARGET_OF[list];
      await db.collection(`${id}_${of}`).insertOne({ ...target, spaceId: id });
      // Each of these names a record that is gone, so its link is settled; the ids sort before the one that is not.
      await db.collection(`${id}_${collection}`).insertMany([
        ...Array.from({ length: LONG_ROWS }, (_, i) => row(id, collection, { _id: `0-${String(i).padStart(4, '0')}`, path: `${i}.md`, [list]: [`gone-${i}`] })),
        row(id, collection, { _id: 'with-a-link', [list]: [target._id] }),
      ]);
    }
    await db.collection(`${MARKED_GONE_FILE}_entities`).insertOne({ _id: ENTITY, spaceId: MARKED_GONE_FILE, name: 'E', type: 'thing', seq: 1 });
    await db.collection(`${MARKED_GONE_FILE}_files`).insertMany([
      row(MARKED_GONE_FILE, 'files', { entityIds: ['gone'] }),
      row(MARKED_GONE_FILE, 'files', { _id: 'deleted', path: 'deleted.md', entityIds: [ENTITY], deletedAt: '2026-01-01T00:00:00.000Z' }),
    ]);
    for (const { id, collection } of [...UNMERGED, { id: OLDER_RECORD, collection: 'chrono' }, { id: OLDER_IN_BOTH, collection: 'chrono' }]) {
      await db.collection(`${id}_facts`).insertOne(row(id, 'facts'));
      await db.collection(`${id}_memories`).insertOne(row(id, 'facts', { _id: FACT }));
      await db.collection(`${id}_${collection}`).insertOne(row(id, collection, { _id: 'lists-it', memoryIds: [FACT] }));
    }
    await db.collection(`${OLDER_RECORD}_links`).insertOne({
      _id: linkIdFor('lists-it', 'chrono', FACT, 'fact'), spaceId: OLDER_RECORD, from: 'lists-it', fromKind: 'chrono', to: FACT, toKind: 'fact', seq: 3,
    });
    await db.collection(`${OLDER_IN_BOTH}_facts`).insertOne(row(OLDER_IN_BOTH, 'facts', { _id: FACT }));

    fs.writeFileSync(process.env['CONFIG_PATH'], JSON.stringify({
      instanceId: 'start-links-test', instanceLabel: 'test', tokens: [], networks: [],
      spaces: SPACES.map(id => ({ id, label: id, folders: [], ...(WITH_MARK.includes(id) ? { completeLinkage: true } : {}) })),
    }), { mode: 0o600 });
    loader = await import('../../server/dist/config/loader.js');
    loader.loadConfig();
    const { dropLinkArrays } = await import('../../server/dist/db/drop-link-arrays.js');
    const { subscribeLogLines } = await import('../../server/dist/util/log.js');
    const unsubscribe = subscribeLogLines(l => lines.push(l));
    try { outcome = await dropLinkArrays(); } finally { unsubscribe(); }
  });

  after(async () => {
    await closeTestMongo();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  for (const { id, collection, list } of HOLDING) {
    it(`a link in ${collection}.${list} holds the space back, with nothing of it touched`, async () => {
      assert.equal(marked(id), false, 'the space was marked while a list still holds a link');
      assert.deepEqual((await mongo.getDb().collection(`${id}_${collection}`).findOne({ _id: `${id}-with-a-link` }))[list], [ENTITY]);
      assert.equal(await mongo.getDb().collection(`${id}_links`).countDocuments({}), 0, 'a start wrote a link');
      assert.ok(outcome.unconverted.includes(id), JSON.stringify(outcome));
    });
  }

  it('one ERROR line names every space held back, and the version whose start converts it', () => {
    const naming = errorLines().filter(l => HOLDING.some(h => l.includes(h.id)));
    assert.equal(naming.length, 1, `expected one line, got:\n${naming.join('\n')}`);
    for (const { id } of HOLDING) assert.ok(naming[0].includes(id), `${id} is not named: ${naming[0]}`);
    assert.match(naming[0], /6\.5/, 'the line does not say which version converts the space');
    for (const id of [NONE, EMPTY, GONE, LAST]) assert.ok(!naming[0].includes(id), `${id} holds nothing to convert and is named: ${naming[0]}`);
  });

  it('a space whose old facts collection still holds a link is held back and told to merge the two first', () => {
    assert.equal(marked(TWICE), false, 'the space was marked: once the two are merged, the next start would clear the links');
    const naming = errorLines().filter(l => l.includes(TWICE));
    assert.equal(naming.length, 1, lines.join('\n'));
    assert.match(naming[0], /_memories/, 'the line does not say where the links are');
    assert.match(naming[0], /[Mm]erge/, 'the line does not say what to do');
    assert.ok(!HOLDING.some(h => naming[0].includes(h.id)), 'a start on 6.5 is no way out for this space, so it needs a line of its own');
  });

  for (const [id, holds] of [[NONE, 'no list'], [TWICE_NO_LINK, 'an old facts collection without a link'], [EMPTY, 'only empty lists'], [GONE, 'only the list of a deleted file'], [LAST, 'no list, after one that cannot be read']]) {
    it(`a space with ${holds} is marked`, async () => {
      assert.equal(marked(id), true, JSON.stringify(outcome));
      const { linkConversionRefusal } = await import('../../server/dist/brain/link-adjacency.js');
      assert.equal(linkConversionRefusal(loader.getConfig().spaces.find(s => s.id === id)), null, 'its connections cannot be read');
    });
  }

  for (const [id, collection] of [[MARKED_NOWHERE, 'facts'], [MARKED_CHRONO, 'chrono']]) {
    it(`a marked space whose listed link is nowhere else (${collection}) keeps the list, loses the mark and is named with the way out`, async () => {
      assert.deepEqual((await mongo.getDb().collection(`${id}_${collection}`).findOne({ _id: `${id}-with-a-link` })).entityIds, [ENTITY],
        'the start cleared the only copy of a link');
      assert.equal(marked(id), false, 'the space still says that every link of it is a record');
      const naming = errorLines().filter(l => l.includes(id));
      assert.equal(naming.length, 1, lines.join('\n'));
      assert.match(naming[0], /6\.5/, 'the line does not say which version converts the space');
      assert.ok(outcome.unconverted.includes(id), JSON.stringify(outcome));
    });
  }

  for (const { id, collection, list } of LONG) {
    it(`a marked space with one unsettled link in ${collection}.${list}, behind ${LONG_ROWS} settled ones, keeps every list and loses the mark`, async () => {
      assert.equal(marked(id), false, 'the read did not reach the last list');
      assert.equal(await mongo.getDb().collection(`${id}_${collection}`).countDocuments({ [`${list}.0`]: { $exists: true } }), LONG_ROWS + 1);
      assert.ok(outcome.unconverted.includes(id), JSON.stringify(outcome));
    });
  }

  it('a marked space whose only listed link is that of a deleted file is cleared and stays marked', async () => {
    assert.equal(marked(MARKED_GONE_FILE), true, 'the list of a deleted file took the mark off');
    assert.equal(await mongo.getDb().collection(`${MARKED_GONE_FILE}_files`).countDocuments({ entityIds: { $exists: true } }), 0);
  });

  for (const { id, collection, isMarked } of UNMERGED) {
    it(`a ${isMarked ? 'marked' : 'unmarked'} space whose ${collection} list names a fact only the older collection holds keeps the list and is told to merge first`, async () => {
      assert.deepEqual((await mongo.getDb().collection(`${id}_${collection}`).findOne({ _id: 'lists-it' })).memoryIds, [FACT], 'the start cleared the only copy of a link');
      assert.equal(marked(id), false, 'the space says that every link of it is a record');
      assert.deepEqual([outcome.mergeFirst.includes(id), outcome.unconverted.includes(id)], [true, false], JSON.stringify(outcome));
      const naming = errorLines().filter(l => l.includes(id));
      assert.equal(naming.length, 1, lines.join('\n'));
      assert.match(naming[0], /[Mm]erge/, 'a conversion before the merge writes a link that leads nowhere, and the line does not say to merge');
    });
  }

  it('a list that names an older fact is no reason to merge when its link is a record, or when the fact is served as well', async () => {
    assert.equal(marked(OLDER_RECORD), true, JSON.stringify(outcome));
    assert.equal(await mongo.getDb().collection(`${OLDER_RECORD}_chrono`).countDocuments({ memoryIds: { $exists: true } }), 0, 'a left-over list was not cleared');
    assert.deepEqual([outcome.mergeFirst.includes(OLDER_IN_BOTH), outcome.unconverted.includes(OLDER_IN_BOTH)], [false, true], JSON.stringify(outcome));
  });

  for (const [id, why] of [[MARKED_RECORD, 'is a record'], [MARKED_REMOVED, 'was removed'], [MARKED_TARGET_GONE, 'names a record that is gone']]) {
    it(`a marked space whose listed link ${why} is cleared and stays marked`, async () => {
      assert.equal(await mongo.getDb().collection(`${id}_facts`).countDocuments({ entityIds: { $exists: true } }), 0, 'a left-over list was not cleared');
      assert.equal(marked(id), true, 'a space with nothing to convert lost its mark, so its connections cannot be read');
    });
  }

  it('a space that cannot be read stays unmarked and is named with the reason', () => {
    assert.equal(marked(UNREADABLE), false, 'a space nobody could read was marked');
    const failure = outcome.failed.find(f => f.spaceId === UNREADABLE);
    assert.ok(failure?.reason, `the space is not among the failures: ${JSON.stringify(outcome)}`);
    assert.equal(lines.filter(l => l.includes(`'${UNREADABLE}'`)).length, 1, lines.join('\n'));
  });

  it('the refusal of a link read says the way out', async () => {
    const { linkConversionRefusal } = await import('../../server/dist/brain/link-adjacency.js');
    const said = linkConversionRefusal(loader.getConfig().spaces.find(s => s.id === HOLDING[0].id));
    assert.match(String(said), new RegExp(HOLDING[0].id));
    assert.match(String(said), /6\.5/, 'the refusal does not say which version converts the space');
    assert.match(String(said), /[Rr]estart/, 'a space that has nothing left to convert is marked by the next start, and the refusal does not say so');
    assert.doesNotMatch(String(said), /[Ee]very start/, 'the refusal promises a conversion no start makes');
  });
});
