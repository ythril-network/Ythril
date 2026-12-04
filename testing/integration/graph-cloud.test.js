/**
 * The whole-space cloud in one compact read (Q-1070): `GET /api/brain/spaces/:spaceId/graph-cloud` answers every entity of a space or a
 * personal view with its name and type, every edge between two of them as a pair of record indexes with its label, the count of the edges it
 * left out because an end is not an entity, and a revision a client keys its cache on.
 *
 * ## What each block holds the route to
 *
 * - **The filter door's answer.** The same entity ids, names and types, and the same entity-to-entity edges, as `filter` returns for the same
 *   space and for the same personal view: the cloud is a compact spelling of what the filter door already answers, never a second reading
 *   of the space with its own rules.
 * - **The edges it leaves out are counted.** An edge with a fact or chrono end is not in the cloud and is in `edgesLeftOut`.
 * - **The revision.** A write changes it, and so does a delete of a record that is not the newest: a delete raises no `seq`, so only the
 *   counts the revision carries can tell it. The same revision is the `ETag`, and a request whose `If-None-Match` holds it answers 304 with
 *   no body.
 * - **Read access.** A token that reaches no knowledge of the space is refused, as the filter door refuses it.
 * - **The size budget (DEC-F48-2).** At 20k records and 1.6 edges per record (the y-flows ratio), names as long as y-flows' on average, the
 *   raw answer is at most 2 MB.
 *
 * ## Its time alone
 *
 * Alone it takes 56 s (measured 2026-12-04). The size budget's 20k records and 32k edges are written through the bulk door, 500 to a call;
 * that is nearly all of it.
 *
 * Run: node --test testing/integration/graph-cloud.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'url';
import { INSTANCES, post, req, del, delWithBody, readCollection } from '../sync/helpers.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIGS = path.join(__dirname, '..', 'sync', 'configs');
const RUN = Date.now();

const SPACE = `graph-cloud-${RUN}`;
const OTHER = `graph-cloud-other-${RUN}`;
const BIG = `graph-cloud-big-${RUN}`;
const VIEW_NAME = `graph-cloud-view-${RUN}`;
const VIEW = `@${VIEW_NAME}`;
const FOUR = (r) => ({ knowledge: r, files: r, schema: r, dataQuality: r });

/** DEC-F48-2: the raw answer at 20k records is at most this many bytes. */
const SIZE_BUDGET_BYTES = 2_000_000;
const BIG_RECORDS = 20_000;
const BIG_EDGES_PER_RECORD = 1.6;
/** The mean name length of the y-flows export the budget was set on (31.8 characters). */
const YFLOWS_MEAN_NAME = 31.8;
/** What one bulk array takes (`BULK_MAX_PER_TYPE`). */
const BULK_BATCH = 500;
/** A page of the filter door: through a personal view `skip + limit` is held to 1000 (`PROXY_PAGE_CEILING`). */
const FILTER_PAGE = 1000;

let token;
const created = [];
const cloudPath = (space) => `/api/brain/spaces/${encodeURIComponent(space)}/graph-cloud`;

/** The cloud as the route answers it: status, body, the raw text and its `ETag`. */
async function cloud(space, { as = token, headers = {} } = {}) {
  const r = await req(INSTANCES.a, as, cloudPath(space), { method: 'GET', headers });
  const text = await r.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  return { status: r.status, body, text, etag: r.headers.get('etag') };
}

async function makeSpace(id) {
  const r = await post(INSTANCES.a, token, '/api/spaces', { id, label: id });
  assert.equal(r.status, 201, `space create failed: ${JSON.stringify(r.body)}`);
  created.push(id);
}

/** One bulk write that must land whole: every item written, none refused. */
async function bulk(space, body) {
  const r = await post(INSTANCES.a, token, `/api/brain/spaces/${space}/bulk`, body);
  // 207 is the bulk door's answer for a batch it took item by item; `errors` says whether any item was refused.
  assert.ok([200, 201, 207].includes(r.status), `bulk ${space}: ${r.status} ${JSON.stringify(r.body).slice(0, 500)}`);
  assert.equal(r.body.errors?.length ?? 0, 0, `bulk ${space} refused items: ${JSON.stringify(r.body.errors).slice(0, 500)}`);
  return r.body;
}

/** Every row of one collection through the filter door, paged until `total` is read. */
async function filterAll(space, collection, projection) {
  const rows = [];
  for (;;) {
    const r = await readCollection(INSTANCES.a, token, space, collection, { projection, limit: FILTER_PAGE, skip: rows.length });
    assert.equal(r.status, 200, `filter ${collection} on ${space}: ${JSON.stringify(r.body)}`);
    rows.push(...r.results);
    if (r.results.length === 0 || rows.length >= r.body.total) return rows;
  }
}

/** What the filter door says the cloud must hold: the entities by id, and the entity-to-entity edges as `from>to:label`, counted. */
async function filterDoorCloud(space) {
  const entities = await filterAll(space, 'entities', { _id: 1, name: 1, type: 1 });
  const edges = await filterAll(space, 'edges', { _id: 1, from: 1, to: 1, label: 1 });
  const byId = new Map(entities.map((e) => [e._id, { name: e.name ?? '', type: e.type ?? '' }]));
  const kept = new Map();
  let leftOut = 0;
  for (const e of edges) {
    if (!byId.has(e.from) || !byId.has(e.to)) { leftOut++; continue; }
    const key = `${e.from}>${e.to}:${e.label}`;
    kept.set(key, (kept.get(key) ?? 0) + 1);
  }
  return { byId, kept, leftOut };
}

/** The same three things read off a cloud answer. */
function cloudAsRead(body) {
  const byId = new Map(body.ids.map((id, i) => [id, { name: body.names[i], type: body.types[body.type[i]] }]));
  const kept = new Map();
  for (let e = 0; e < body.edgeLabel.length; e++) {
    const key = `${body.ids[body.edges[e * 2]]}>${body.ids[body.edges[e * 2 + 1]]}:${body.labels[body.edgeLabel[e]]}`;
    kept.set(key, (kept.get(key) ?? 0) + 1);
  }
  return { byId, kept, leftOut: body.edgesLeftOut };
}

const ids = {};

before(async () => {
  token = fs.readFileSync(path.join(CONFIGS, 'a', 'token.txt'), 'utf8').trim();
  await makeSpace(SPACE);
  await makeSpace(OTHER);
  // Written FIRST, joined to nothing: a later delete of it lowers a count and raises no `seq`, which is the case the revision must still see.
  const old = await bulk(SPACE, { entities: [{ $ref: 'old', name: `cloud old ${RUN}`, type: 'Note', suppressEmbeddings: true }] });
  ids.old = old.refs.old.id;
  const body = await bulk(SPACE, {
    entities: [
      { $ref: 'e1', name: `cloud alpha ${RUN}`, type: 'Phase', suppressEmbeddings: true },
      { $ref: 'e2', name: `cloud beta ${RUN}`, type: 'Gate', suppressEmbeddings: true },
      { $ref: 'e3', name: `cloud gamma ${RUN}`, type: 'Phase', suppressEmbeddings: true },
      { $ref: 'e4', name: `cloud delta ${RUN}`, type: 'Pitfall', suppressEmbeddings: true },
      { $ref: 'e5', name: `cloud epsilon ${RUN}`, suppressEmbeddings: true, type: 'Gate' },
    ],
    facts: [{ $ref: 'f1', fact: `cloud fact ${RUN}`, suppressEmbeddings: true }],
    chrono: [{ $ref: 'c1', title: `cloud chrono ${RUN}`, type: 'event', startsAt: new Date().toISOString(), suppressEmbeddings: true }],
    edges: [
      { from: '$ref:e1', to: '$ref:e2', label: 'contains', suppressEmbeddings: true },
      { from: '$ref:e2', to: '$ref:e3', label: 'follows', suppressEmbeddings: true },
      { from: '$ref:e1', to: '$ref:e3', label: 'contains', suppressEmbeddings: true },
      { from: '$ref:e4', to: '$ref:e4', label: 'refers-to', suppressEmbeddings: true },
      { from: '$ref:e1', to: '$ref:f1', toKind: 'fact', label: 'about', suppressEmbeddings: true },
      { from: '$ref:c1', fromKind: 'chrono', to: '$ref:e2', label: 'about', suppressEmbeddings: true },
    ],
  });
  for (const k of ['e1', 'e2', 'e3', 'e4', 'e5', 'f1', 'c1']) ids[k] = body.refs[k].id;
  const other = await bulk(OTHER, {
    entities: [
      { $ref: 'o1', name: `cloud other one ${RUN}`, type: 'Convention', suppressEmbeddings: true },
      { $ref: 'o2', name: `cloud other two ${RUN}`, type: 'Phase', suppressEmbeddings: true },
    ],
    edges: [{ from: '$ref:o1', to: '$ref:o2', label: 'checks', suppressEmbeddings: true }],
  });
  ids.o1 = other.refs.o1.id;
  const view = await post(INSTANCES.a, token, '/api/views', { name: VIEW_NAME, members: [SPACE, OTHER] });
  assert.equal(view.status, 201, JSON.stringify(view.body));
});

after(async () => {
  await del(INSTANCES.a, token, `/api/views/${encodeURIComponent(VIEW)}`).catch(() => {});
  for (const id of created.reverse()) {
    await delWithBody(INSTANCES.a, token, `/api/spaces/${id}`, { confirm: true }).catch(() => {});
  }
});

describe('the cloud answers what the filter door answers', () => {
  it('a space: the same entity ids, names and types, and the same entity-to-entity edges', async () => {
    const r = await cloud(SPACE);
    assert.equal(r.status, 200, r.text.slice(0, 500));
    const want = await filterDoorCloud(SPACE);
    const got = cloudAsRead(r.body);
    assert.deepEqual([...got.byId.keys()].sort(), [...want.byId.keys()].sort());
    for (const [id, rec] of want.byId) assert.deepEqual(got.byId.get(id), rec, `record ${id}`);
    assert.deepEqual(new Map([...got.kept].sort()), new Map([...want.kept].sort()));
    // Read by identity as well as by sameness: the seeded records and edges are there, so the comparison above is not over two empty reads.
    assert.ok(got.byId.has(ids.e1) && got.byId.has(ids.e5), 'the seeded entities are in the cloud');
    assert.equal(got.kept.get(`${ids.e1}>${ids.e2}:contains`), 1);
    assert.equal(got.kept.get(`${ids.e4}>${ids.e4}:refers-to`), 1, 'an edge from a record to itself is an entity-to-entity edge and is kept');
    assert.deepEqual(r.body.members, [SPACE]);
    assert.equal(r.body.space, SPACE);
  });

  it('a personal view: what the filter door answers for that view, every member in it', async () => {
    const r = await cloud(VIEW);
    assert.equal(r.status, 200, r.text.slice(0, 500));
    const want = await filterDoorCloud(VIEW);
    const got = cloudAsRead(r.body);
    assert.deepEqual([...got.byId.keys()].sort(), [...want.byId.keys()].sort());
    for (const [id, rec] of want.byId) assert.deepEqual(got.byId.get(id), rec, `record ${id}`);
    assert.deepEqual(new Map([...got.kept].sort()), new Map([...want.kept].sort()));
    assert.ok(got.byId.has(ids.e1) && got.byId.has(ids.o1), 'records of both members are in the view cloud');
    assert.deepEqual([...r.body.members].sort(), [SPACE, OTHER].sort());
    assert.equal(r.body.memberRecords.reduce((a, b) => a + b, 0), r.body.ids.length, 'each record belongs to one member');
  });
});

describe('the edges left out', () => {
  it('an edge with a fact or chrono end is not in the cloud and is counted', async () => {
    const r = await cloud(SPACE);
    assert.equal(r.status, 200, r.text.slice(0, 500));
    const want = await filterDoorCloud(SPACE);
    const got = cloudAsRead(r.body);
    assert.equal(r.body.edgesLeftOut, want.leftOut);
    assert.ok(r.body.edgesLeftOut >= 2, `the fact and chrono edges are counted: ${r.body.edgesLeftOut}`);
    for (const key of got.kept.keys()) {
      assert.ok(!key.includes(ids.f1) && !key.includes(ids.c1), `an edge with a non-entity end is in the cloud: ${key}`);
    }
  });
});

describe('the revision', () => {
  it('is the ETag, and changes on a write and on a delete that raises no seq', async () => {
    const before = await cloud(SPACE);
    assert.equal(before.status, 200, before.text.slice(0, 500));
    assert.equal(typeof before.body.revision, 'string');
    assert.ok(before.body.revision.length > 0);
    assert.equal(before.etag, `"${before.body.revision}"`);

    await bulk(SPACE, { entities: [{ name: `cloud zeta ${RUN}`, type: 'Gate', suppressEmbeddings: true }] });
    const written = await cloud(SPACE);
    assert.notEqual(written.body.revision, before.body.revision, 'a write changes the revision');

    // The oldest record, joined to nothing: deleting it raises no `seq` anywhere, so only a count can carry it.
    const gone = await del(INSTANCES.a, token, `/api/brain/spaces/${SPACE}/entities/${ids.old}`);
    assert.ok(gone.status === 200 || gone.status === 204, `delete: ${gone.status} ${JSON.stringify(gone.body)}`);
    const deleted = await cloud(SPACE);
    assert.ok(!deleted.body.ids.includes(ids.old), 'the deleted record is out of the cloud');
    assert.notEqual(deleted.body.revision, written.body.revision, 'a delete changes the revision');
  });

  it('answers 304 with no body to an If-None-Match holding the current revision, and 200 to a stale one', async () => {
    const now = await cloud(SPACE);
    assert.equal(now.status, 200, now.text.slice(0, 500));
    const same = await cloud(SPACE, { headers: { 'If-None-Match': now.etag } });
    assert.equal(same.status, 304);
    assert.equal(same.text, '', 'a 304 carries no body');
    const stale = await cloud(SPACE, { headers: { 'If-None-Match': '"not-the-revision"' } });
    assert.equal(stale.status, 200, stale.text.slice(0, 500));
    assert.equal(stale.body.revision, now.body.revision);
  });
});

describe('read access', () => {
  it('refuses a token that reaches the space with no knowledge read, and one that does not reach it', async () => {
    const mint = async (name, perSpace) => {
      const r = await post(INSTANCES.a, token, '/api/tokens', { name: `${name}-${RUN}`, rights: { instanceAdmin: false, createSpaces: false, floor: null, perSpace } });
      assert.equal(r.status, 201, `mint ${name}: ${JSON.stringify(r.body)}`);
      return r.body.plaintext;
    };
    const filesOnly = await mint('cloud-files-only', { [SPACE]: { ...FOUR('none'), files: 'read' } });
    const elsewhere = await mint('cloud-elsewhere', { [OTHER]: FOUR('read') });
    for (const [who, as] of [['files read only', filesOnly], ['no reach', elsewhere]]) {
      const r = await cloud(SPACE, { as });
      assert.equal(r.status, 403, `${who}: ${r.status} ${r.text.slice(0, 300)}`);
      assert.ok(!r.body?.ids, `${who}: no record reached the refused caller`);
      const door = await readCollection(INSTANCES.a, as, SPACE, 'entities', { limit: 1 });
      assert.notEqual(door.status, 200, `${who}: the filter door refuses it too`);
    }
    const reader = await mint('cloud-reader', { [SPACE]: FOUR('read') });
    assert.equal((await cloud(SPACE, { as: reader })).status, 200, 'a knowledge reader is answered');
  });
});

describe('the size budget', () => {
  it(`a ${BIG_RECORDS}-record space answers at most ${SIZE_BUDGET_BYTES} bytes raw`, async () => {
    await makeSpace(BIG);
    const typeNames = ['Phase', 'Gate', 'Work-Item', 'Check-Item', 'Jev-Decision', 'Question', 'Convention', 'Assignment', 'Flow', 'Pitfall'];
    const labels = ['contains', 'follows', 'checks', 'refers-to', 'watch-for', 'calls', 'measured-by', 'resolves'];
    const recordIds = [];
    for (let start = 0; start < BIG_RECORDS; start += BULK_BATCH) {
      const entities = [];
      for (let i = start; i < Math.min(start + BULK_BATCH, BIG_RECORDS); i++) {
        const type = typeNames[i % typeNames.length];
        entities.push({ $ref: `r${i}`, name: `synthetic ${type.toLowerCase()} record ${String(i).padStart(6, '0')}`, type, suppressEmbeddings: true });
      }
      const body = await bulk(BIG, { entities });
      for (let i = start; i < start + entities.length; i++) recordIds.push(body.refs[`r${i}`].id);
    }
    let seed = 20261204;
    const next = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return Math.floor((seed / 4294967296) * n); };
    const edgeCount = Math.round(BIG_RECORDS * BIG_EDGES_PER_RECORD);
    for (let start = 0; start < edgeCount; start += BULK_BATCH) {
      const edges = [];
      for (let e = start; e < Math.min(start + BULK_BATCH, edgeCount); e++) {
        const a = next(BIG_RECORDS);
        let b = next(BIG_RECORDS);
        if (b === a) b = (a + 1) % BIG_RECORDS;
        edges.push({ from: recordIds[a], to: recordIds[b], label: labels[e % labels.length], suppressEmbeddings: true });
      }
      await bulk(BIG, { edges });
    }
    const r = await cloud(BIG);
    assert.equal(r.status, 200, r.text.slice(0, 500));
    assert.equal(r.body.ids.length, BIG_RECORDS);
    assert.equal(r.body.edgeLabel.length, edgeCount);
    const meanName = r.body.names.reduce((n, s) => n + s.length, 0) / r.body.names.length;
    assert.ok(meanName >= YFLOWS_MEAN_NAME, `the names are as long as y-flows' on average: ${meanName}`);
    const bytes = Buffer.byteLength(r.text, 'utf8');
    console.log(`graph-cloud: ${BIG_RECORDS} records, ${edgeCount} edges answer ${bytes} bytes raw`);
    assert.ok(bytes <= SIZE_BUDGET_BYTES, `${bytes} bytes is over the ${SIZE_BUDGET_BYTES}-byte budget`);
  });
});
