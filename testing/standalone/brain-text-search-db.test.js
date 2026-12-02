/**
 * Database-level test: the brain freetext filter (2b-iii-a) matches a substring across the WHOLE
 * paginated set, and treats the query as a literal — against a real MongoDB.
 *
 * The docked column filter needs the match to span every page, not just the visible rows (same reason
 * the sort had to be server-side). And the escaping only matters if MongoDB really would interpret an
 * un-escaped value as a pattern — a JS matcher can't show that. Both are asserted here against the
 * real `col()` via the #371 harness, through the real `listEntities`.
 *
 * Run: `npm run test:up` first, then
 *      node --test testing/standalone/brain-text-search-db.test.js
 */

import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';

const skip = await mongoSkipReason();
const SPACE = 'general';

let mongo, listEntities, textSearchOr, SEARCHABLE_FIELDS, entities, files;

async function insertEntity(_id, name, description = '') {
  await entities.insertOne({ _id, spaceId: SPACE, name, description, type: 'x', createdAt: '2026-01-01T00:00:00.000Z', seq: 1 });
}

/** Run listEntities with a freetext search, walking all pages → the full matched set (ids). */
async function searchAllPages(query, pageSize = 2) {
  const or = textSearchOr(query, ['name', 'description']);
  const filter = or ?? {};
  const ids = [];
  for (let skipN = 0; ; skipN += pageSize) {
    const page = await listEntities(SPACE, filter, pageSize, skipN, { field: 'name', dir: 1 });
    if (page.length === 0) break;
    ids.push(...page.map(e => String(e._id)));
    if (page.length < pageSize) break;
  }
  return ids.sort();
}

describe('brain freetext search — against a real MongoDB', { skip }, () => {
  before(async () => {
    mongo = await openTestMongo('braintextsearch');
    const query = await import('../../server/dist/brain/query.js');
    const { toMongoSort } = await import('../../server/dist/brain/list-sort.js');
    // The one list door (`queryBrain`, behind `POST /api/filter` and MCP `filter`); the entity list function it replaced had no caller.
    listEntities = (space, filter, limit, skip, sort) => query.queryBrain(space, 'entities', filter, undefined, limit, 5000, skip, sort ? toMongoSort(sort) : undefined);
    ({ textSearchOr, SEARCHABLE_FIELDS } = await import('../../server/dist/brain/text-search.js'));
    entities = mongo.col(`${SPACE}_entities`);
    files = mongo.col(`${SPACE}_files`);
  });
  after(async () => { await closeTestMongo(); });
  beforeEach(async () => { await entities.deleteMany({}); await files.deleteMany({}); });

  it('matches a substring across a PAGE BOUNDARY, not just the visible page', async () => {
    // Six names contain "ana"; page size 2 → three pages. A page-only filter would miss the rest.
    await insertEntity('e1', 'Banana');
    await insertEntity('e2', 'Ananas');
    await insertEntity('e3', 'Havana');
    await insertEntity('e4', 'Grape');       // no match
    await insertEntity('e5', 'Cabana');
    await insertEntity('e6', 'Nirvana');
    await insertEntity('e7', 'Analog');
    const ids = await searchAllPages('ana');
    assert.deepEqual(ids, ['e1', 'e2', 'e3', 'e5', 'e6', 'e7']);
  });

  it('is case-insensitive', async () => {
    await insertEntity('u1', 'Kubernetes');
    assert.deepEqual(await searchAllPages('KUBER'), ['u1']);
  });

  it('matches the description field too, not only the name', async () => {
    await insertEntity('d1', 'Widget', 'a load-bearing gizmo');
    await insertEntity('d2', 'Gadget', 'unrelated');
    assert.deepEqual(await searchAllPages('gizmo'), ['d1']);
  });

  it('treats the query as a LITERAL — a `.` does not match any character', async () => {
    await insertEntity('l1', 'a.b');   // literal dot
    await insertEntity('l2', 'axb');   // would match if `.` were a wildcard
    assert.deepEqual(await searchAllPages('a.b'), ['l1'], '`.` must be literal, so axb is NOT matched');
  });

  it('a regex payload is a literal, so `a+` does NOT match a run of a-s (distinguishes escaped)', async () => {
    // As a pattern `a+` matches "aaa"; escaped it is the literal two chars "a+", which appear nowhere.
    // This fails if escaping is removed — unlike a payload that matches nothing either way.
    await insertEntity('r1', 'aaa');
    assert.deepEqual(await searchAllPages('a+'), [], '`a+` must be literal — "aaa" is not the string "a+"');
  });

  it('empty search returns the full set (no narrowing)', async () => {
    await insertEntity('a1', 'Alpha');
    await insertEntity('a2', 'Beta');
    assert.deepEqual(await searchAllPages(''), ['a1', 'a2']);
  });

  // Slice 4b: file-meta list gains the same freetext filter, over path + description.
  it('files freetext matches path and description (SEARCHABLE_FIELDS.files)', async () => {
    const insertFile = (id, path, description = '') =>
      files.insertOne({ _id: id, spaceId: SPACE, path, description, tags: [], sizeBytes: 0, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' });
    await insertFile('f1', 'docs/readme.md', 'project intro');
    await insertFile('f2', 'src/main.ts', 'entry point');
    await insertFile('f3', 'notes/todo.txt', 'the readme is stale');  // matches on description
    const found = async (q) => {
      const filter = textSearchOr(q, SEARCHABLE_FIELDS.files) ?? {};
      return (await files.find(filter).toArray()).map(f => String(f._id)).sort();
    };
    assert.deepEqual(await found('readme'), ['f1', 'f3'], 'path (f1) + description (f3)');
    assert.deepEqual(await found('main.ts'), ['f2'], 'path substring');
    assert.deepEqual(await found('a.b'), [], 'literal dot — no wildcard match');
  });
});
