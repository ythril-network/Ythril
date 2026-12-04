/**
 * Every list shape the doors issue is served by an index at 40 000 records, with no in-memory sort, or it is named in the reasons list
 * below with its reason (bundle-29, Q-104).
 *
 * ## The finding this holds
 *
 * Both list doors (`POST /api/filter` and MCP `filter`) read a page through `queryBrain`: landing order by default, or a `sort=` field
 * of `SORTABLE_FIELDS` ordered by `toMongoSort`, narrowed by a type, an edge label or a tag. Only landing order had an index. Every
 * `sort=` page sorted the whole collection in memory, and with 768-dimension vectors in the documents that sort spilled to disk at
 * 40 000 (406 ms against 10 ms at 4 000, probe run2); a rare exact tag read 12 000 documents to return 12; the folder listing's path
 * range had no index at all.
 *
 * ## What is derived, with a floor
 *
 * - **The collections:** `SEQ_CARRYING` (`util/seq.ts`) that `SORTABLE_FIELDS` names: every list collection.
 * - **The orders:** `LANDING_ORDER`, and for each field of `SORTABLE_FIELDS` both directions through `toMongoSort`; an ascending sort
 *   is read as `queryBrain` reads it, the present segment first (`{ field: { $ne: null } }`).
 * - **The equality filters:** each collection's type field (`TYPE_FIELD` over `COLLECTION_SUFFIX`: `label` on the edges), the `type`
 *   convenience as `conveniencePredicate` builds it, and an exact tag on every collection `convenienceFieldsFor` says carries tags; each
 *   in landing order. A convenience whose predicate is not an equality is a shape too, and must be in the reasons list.
 * - **The depth:** the front page, and the page 90 % deep (check (d): a deep page fetches no more documents than it holds).
 * - **The indexes:** `SPACE_INDEXES`, built by the server's own `buildSpaceIndex`, so what is declared is what is measured.
 * - **The assertion:** an `IXSCAN`, no stage named exactly `SORT`, at most a page of documents examined, and at most the skip plus two
 *   pages of keys. A planted order no index serves must fail the same check (the positive control).
 *
 * ## Seen red
 *
 * On 6a666efc4 every `sort=` shape, ascending and descending, front and deep: a blocking `SORT` over the collection; the exact rare tag on
 * entities, edges and chrono: no index; the folder listing's prefix range: a collection scan.
 *
 * Database: `ythril_harness_listshapes`. Run: node --test testing/standalone/every-list-shape-is-index-served-db.test.js (a prior
 * `npm run build` in server/).
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';

const skip = await mongoSkipReason();

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'b29-list-shapes-'));
process.env['CONFIG_PATH'] = path.join(tmpDir, 'config.json');

const SPACE = 'b29-shapes';
const ROWS = 40_000;
const PAGE = 50;
const DEEP = Math.floor(ROWS * 0.9);
const SHAPE_FLOOR = 80;
const RARE_TAG = 'rare-tag';
const RARE_ROWS = 12;
const POS0 = 1_790_000_000_000_000;

/**
 * THE REASONS LIST: a list shape the doors issue that no index serves, each with why and when it is looked at again. The gate reads it:
 * a derived shape in it is not driven, an entry with no reason or past its date fails, and an entry naming no derived shape fails.
 */
const WITHOUT_AN_INDEX = Object.freeze([
  { shape: 'convenience:tag', reviewBy: '2027-06-30',
    reason: 'a substring over the tag array (`tagContains`) is no index bound; the read walks the landing order to the page under the list read deadline. An exact tag is `filter: { tags }`, which is index-served' },
  { shape: 'convenience:description', reviewBy: '2027-06-30', reason: 'a substring over free text is no index bound; the read walks the landing order under the list read deadline' },
  { shape: 'convenience:properties', reviewBy: '2027-06-30', reason: 'a substring over every property value is an $expr, which no index can serve; it carries the shorter scan deadline' },
  { shape: 'convenience:search', reviewBy: '2027-06-30', reason: 'a substring over the searchable text fields is no index bound; the read walks the landing order under the list read deadline' },
  { shape: 'equality filter + sort=', reviewBy: '2027-06-30',
    reason: 'bounded by the rows the filter matches; one index per (filter, sort field) pair is the product of both lists, on every write' },
  { shape: 'sort=properties.<quantity>', reviewBy: '2027-06-30',
    reason: 'a quantity is marked by a space schema at run time; its index belongs to the schema change that marks it, not to this declaration' },
]);

let mongo, seqMod, listSort, conveniences, ttl, knowledge, indexes, spaceColl, liveRow, listing;
const shapes = [];

/** Every stage name in an explain plan, at any depth. */
const stagesOf = (plan) => [...JSON.stringify(plan).matchAll(/"stage":"([A-Z_]+)"/g)].map(m => m[1]);
const iso = (i) => new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString();

/** One record of `part`: every sortable field filled, the type field, the tags (twelve rows carry the rare one). */
function recordOf(part, i) {
  const doc = {
    _id: `${part.slice(0, 2)}${String(i).padStart(6, '0')}`, spaceId: SPACE, seq: i + 1, pos: POS0 + ((i * 7919) % ROWS) * 10,
    tags: i % 3001 === 5 && i < RARE_ROWS * 3001 ? [RARE_TAG] : [`t${i % 1000}`], type: `v${i % 20}`,
  };
  for (const field of listSort.SORTABLE_FIELDS[part]) doc[field] = field === 'weight' ? (i % 100) / 100 : `${field}-${String((i * 104729) % ROWS).padStart(6, '0')}`;
  if (part === 'edges') Object.assign(doc, { from: `en${i}`, to: `en${i + 1}`, label: `v${i % 20}` });
  if (part === 'links') Object.assign(doc, { from: `fa${i}`, fromKind: 'fact', to: `en${i}`, toKind: 'entity' });
  if (part === 'files') doc.path = `d${i % 100}/f${String(i).padStart(6, '0')}.md`;
  for (const f of ['createdAt', 'updatedAt', 'startsAt', 'endsAt']) if (f in doc) doc[f] = iso((i * 104729) % ROWS);
  return doc;
}

/** The list parts: the position-carrying collections the sort list names. */
const listParts = () => seqMod.SEQ_CARRYING.filter(p => listSort.SORTABLE_FIELDS[p]);

/** Every list shape, derived from the code: `{ label, part, filter, sort, skip, reason? }`. */
function deriveShapes() {
  const out = [];
  const reasonOf = (shape) => WITHOUT_AN_INDEX.find(r => r.shape === shape);
  for (const part of listParts()) {
    for (const skipN of [0, DEEP]) {
      const at = skipN ? ' 90% deep' : '';
      out.push({ label: `${part} landing order${at}`, part, filter: {}, sort: { ...listSort.LANDING_ORDER }, skip: skipN });
      for (const field of listSort.SORTABLE_FIELDS[part]) {
        out.push({ label: `${part} sort=${field} desc${at}`, part, filter: {}, sort: listSort.toMongoSort({ field, dir: -1 }), skip: skipN });
        out.push({ label: `${part} sort=${field} asc${at} (present segment)`, part, filter: { [field]: { $ne: null } }, sort: listSort.toMongoSort({ field, dir: 1 }), skip: skipN });
      }
    }
    const kind = Object.entries(knowledge.COLLECTION_SUFFIX).find(([, p]) => p === part)?.[0];
    const equalities = new Map();
    if (kind) equalities.set(`${ttl.TYPE_FIELD[kind]} (the type field)`, { [ttl.TYPE_FIELD[kind]]: 'v3' });
    if (conveniences.convenienceFieldsFor(part)) {
      equalities.set('exact tag', { tags: RARE_TAG });
      for (const key of conveniences.CONVENIENCE_KEYS) {
        const built = conveniences.conveniencePredicate(part, { [key]: key === 'type' ? 'v3' : RARE_TAG }, {}, conveniences.EXACT_TYPE);
        if ('error' in built) continue;
        // The module joins its clauses under `$and`; one clause alone is the predicate the store plans.
        const pred = Array.isArray(built.predicate['$and']) && built.predicate['$and'].length === 1 ? built.predicate['$and'][0] : built.predicate;
        const isEquality = Object.keys(pred).length > 0 && Object.values(pred).every(v => typeof v === 'string');
        if (isEquality) equalities.set(`convenience ${key}`, pred);
        else out.push({ label: `${part} convenience ${key}`, part, filter: pred, sort: { ...listSort.LANDING_ORDER }, skip: 0, reason: reasonOf(`convenience:${key}`) ?? null, reasonKey: `convenience:${key}` });
      }
    }
    for (const [what, filter] of equalities) out.push({ label: `${part} ${what} = X in landing order`, part, filter, sort: { ...listSort.LANDING_ORDER }, skip: 0 });
  }
  return out;
}

/** What is wrong with one shape's plan: `[]` when an index serves it within the bound. */
async function problemsOf(shape) {
  const coll = mongo.getDb().collection(spaceColl.spaceCollection(SPACE, shape.part));
  const plan = await coll.find(shape.filter).sort(shape.sort).skip(shape.skip).limit(PAGE).explain('executionStats');
  const stages = stagesOf(plan.queryPlanner?.winningPlan ?? plan);
  const docs = plan.executionStats?.totalDocsExamined ?? Infinity;
  const keys = plan.executionStats?.totalKeysExamined ?? Infinity;
  const problems = [];
  if (!stages.includes('IXSCAN')) problems.push(`no IXSCAN (${stages.join('>')})`);
  if (stages.includes('SORT')) problems.push('a blocking SORT');
  if (docs > PAGE) problems.push(`${docs} documents examined for a page of ${PAGE}`);
  if (keys > shape.skip + 2 * PAGE) problems.push(`${keys} keys examined for skip ${shape.skip} + ${PAGE}`);
  return problems;
}

before(async () => {
  if (skip) return;
  fs.writeFileSync(process.env['CONFIG_PATH'], JSON.stringify({ spaces: [{ id: SPACE, label: 'S' }], networks: [], tokens: [] }, null, 2));
  mongo = await openTestMongo('listshapes');
  (await import('../../server/dist/config/loader.js')).loadConfig();
  seqMod = await import('../../server/dist/util/seq.js');
  listSort = await import('../../server/dist/brain/list-sort.js');
  conveniences = await import('../../server/dist/brain/list-conveniences.js');
  ttl = await import('../../server/dist/brain/ttl.js');
  knowledge = await import('../../server/dist/config/types-knowledge.js');
  indexes = await import('../../server/dist/spaces/space-indexes.js');
  spaceColl = await import('../../server/dist/db/space-collection.js');
  liveRow = await import('../../server/dist/files/live-file-row.js');
  listing = await import('../../server/dist/files/merged-listing.js');
  for (const part of listParts()) {
    const coll = mongo.getDb().collection(spaceColl.spaceCollection(SPACE, part));
    for (let at = 0; at < ROWS; at += 10_000) {
      await coll.insertMany(Array.from({ length: Math.min(10_000, ROWS - at) }, (_, j) => recordOf(part, at + j)), { ordered: false });
    }
    for (const ix of indexes.SPACE_INDEXES.filter(i => i.part === part)) {
      try { await indexes.buildSpaceIndex(SPACE, ix); } catch { /* a declared index this fixture cannot satisfy is not this gate's subject */ }
    }
  }
  shapes.push(...deriveShapes());
});
after(async () => {
  await closeTestMongo();
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ }
});

describe('every list shape is index-served at 40 000 records (Q-104)', { skip, timeout: 900_000 }, () => {
  it('the shapes are derived from the code, above the floor', () => {
    assert.ok(shapes.length >= SHAPE_FLOOR, `only ${shapes.length} list shapes derived (floor ${SHAPE_FLOOR}): the derivation lost its sources`);
    assert.ok(shapes.some(s => s.label.includes('sort=')) && shapes.some(s => s.label.includes('= X')), 'no sort or equality shape derived');
  });

  it('the reasons list: each entry has a reason and a review date not passed, and each convenience entry names a derived shape', () => {
    const today = new Date().toISOString().slice(0, 10);
    const findings = [];
    for (const r of WITHOUT_AN_INDEX) {
      if (!r.reason || r.reason.length < 20) findings.push(`${r.shape}: no reason`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(r.reviewBy ?? '') || r.reviewBy < today) findings.push(`${r.shape}: review date ${r.reviewBy} missing or passed`);
      if (r.shape.startsWith('convenience:') && !shapes.some(s => s.reasonKey === r.shape)) findings.push(`${r.shape}: names no shape the doors issue`);
    }
    for (const s of shapes.filter(x => x.reasonKey && !x.reason)) findings.push(`${s.label}: not index-served by its nature and not in the reasons list`);
    console.log(`# reasons list: ${WITHOUT_AN_INDEX.length} entries`);
    assert.deepEqual(findings, [], findings.join('; '));
  });

  it('(a) every front-page shape: an IXSCAN, no blocking SORT, at most a page of documents', async () => {
    const failures = [];
    for (const s of shapes.filter(x => x.skip === 0 && !x.reasonKey)) {
      const problems = await problemsOf(s);
      if (problems.length) failures.push(`${s.label}: ${problems.join('; ')}`);
    }
    assert.deepEqual(failures, [], `${failures.length} list shape(s) not served by an index`);
  });

  it('(d) a deep page fetches no more documents than it holds, on every order', async () => {
    const failures = [];
    for (const s of shapes.filter(x => x.skip > 0)) {
      const problems = await problemsOf(s);
      if (problems.length) failures.push(`${s.label}: ${problems.join('; ')}`);
    }
    assert.deepEqual(failures, [], `${failures.length} deep page(s) not served by an index`);
  });

  it('the check fails a planted order no index serves (positive control)', async () => {
    const planted = { label: 'facts sort=fact (planted)', part: 'facts', filter: {}, sort: { fact: -1, pos: -1, _id: -1 }, skip: 0 };
    const problems = await problemsOf(planted);
    assert.ok(problems.some(p => p.includes('SORT')), `the planted order passed the check: ${problems.join('; ') || 'no problem found'}`);
  });

  it('(e) the folder listing\'s path range is index-served: it examines only the rows under the folder', async () => {
    const prefix = listing.dirPrefix('d7');
    const coll = mongo.getDb().collection(spaceColl.spaceCollection(SPACE, 'files'));
    const filter = { ...liveRow.LIVE_FILE_ROW, path: { $gte: prefix, $lt: prefix + '￿' } };
    const plan = await coll.find(filter, { projection: { _id: 1, path: 1, sizeBytes: 1, embeddingStatus: 1, tags: 1 } }).explain('executionStats');
    const rows = ROWS / 100;
    const stages = stagesOf(plan.queryPlanner.winningPlan);
    assert.equal(plan.executionStats.nReturned, rows, 'the fixture lost its folder');
    assert.ok(stages.includes('IXSCAN') && !stages.includes('COLLSCAN'), `the prefix range is not an index scan (${stages.join('>')})`);
    assert.ok(plan.executionStats.totalDocsExamined <= rows, `${plan.executionStats.totalDocsExamined} documents examined for the ${rows} under the folder`);
  });
});
