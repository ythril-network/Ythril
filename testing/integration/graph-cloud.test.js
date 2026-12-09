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
 * - **Read access.** A token that reaches no knowledge of the space is refused, as the filter door refuses it. A token that reads one member of
 *   a view and not the other is answered that member's records only: reading a view's members unchecked would leak the other member's.
 *
 * The size budget (DEC-F48-2) is `graph-cloud-size.test.js`: its 20k records took most of this file's time and are their own file.
 *
 * ## Its time alone
 *
 * Alone it takes 17 s (measured 2026-12-04). That was at 2 CPUs with the stack up.
 *
 * Run: node --test testing/integration/graph-cloud.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'url';
import { INSTANCES, post, patch, del, delWithBody, readCollection } from '../sync/helpers.js';
import * as probe from '../_shared/graph-cloud-probe.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIGS = path.join(__dirname, '..', 'sync', 'configs');
const RUN = Date.now();

const SPACE = `graph-cloud-${RUN}`;
const OTHER = `graph-cloud-other-${RUN}`;
const VIEW_NAME = `graph-cloud-view-${RUN}`;
const VIEW = `@${VIEW_NAME}`;
const FOUR = (r) => ({ knowledge: r, files: r, schema: r, dataQuality: r });

/** A page of the filter door: through a personal view `skip + limit` is held to 1000 (`PROXY_PAGE_CEILING`). */
const FILTER_PAGE = 1000;

let token;
const created = [];
const cloud = (space, opts) => probe.cloud(token, space, opts);
const makeSpace = (id) => probe.makeSpace(token, created, id);
const bulk = (space, body) => probe.bulk(token, space, body);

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

describe('without kinds=all the answer is today\'s (bundle-443)', () => {
  // GUARD: passes on the base by design. It pins the old shape an open tab reads, so the opt-in cannot widen it for a request that did not ask.
  it('GUARD: no kinds, memberKindRecords, links or cut, entities alone, and a request for all=1 alone changes nothing', async () => {
    const plain = await cloud(SPACE);
    const allOnly = await cloud(SPACE, { query: 'all=1' });
    for (const r of [plain, allOnly]) {
      assert.equal(r.status, 200, r.text.slice(0, 500));
      for (const field of ['kinds', 'memberKindRecords', 'links', 'linkLabel', 'cut']) assert.ok(!(field in r.body), `${field} is in an answer that did not ask for kinds=all`);
      assert.ok(r.body.ids.includes(ids.e1) && !r.body.ids.includes(ids.f1) && !r.body.ids.includes(ids.c1), 'the records are entities alone');
      assert.ok(r.body.edgesLeftOut >= 2, 'the edges to a fact and from a chrono entry are still counted, not drawn');
    }
    assert.deepEqual(allOnly.body.ids, plain.body.ids);
  });
});

describe('kinds=all answers every kind (bundle-443)', () => {
  it('a fact and a chrono entry are records of their kind, named by their text and title, after the entities of their member', async () => {
    const r = await cloud(SPACE, { query: 'kinds=all' });
    assert.equal(r.status, 200, r.text.slice(0, 500));
    assert.deepEqual(r.body.kinds, probe.CLOUD_KINDS, 'the kinds table, in REF_KINDS order');
    const kindOf = probe.recordKinds(r.body);
    assert.equal(kindOf.length, r.body.ids.length, 'every record has a kind');
    assert.equal(r.body.memberRecords[0], r.body.ids.length, 'memberRecords is the sum of the member\'s four counts');
    const at = (id) => r.body.ids.indexOf(id);
    assert.equal(kindOf[at(ids.e1)], 'entity');
    assert.equal(kindOf[at(ids.f1)], 'fact', 'the fact is a fact record, not an entity');
    assert.equal(kindOf[at(ids.c1)], 'chrono', 'the chrono entry is a chrono record');
    assert.equal(r.body.names[at(ids.f1)], `cloud fact ${RUN}`, 'a fact is named by its text');
    assert.equal(r.body.names[at(ids.c1)], `cloud chrono ${RUN}`, 'a chrono entry is named by its title');
    assert.equal(r.body.types[r.body.type[at(ids.f1)]], '', 'a non-entity record carries the empty type');
    assert.ok(at(ids.e5) < at(ids.f1) && at(ids.f1) < at(ids.c1), 'inside a member: entities, then facts, then chrono');
    assert.equal(r.body.edgesLeftOut, 0, 'every end of the seeded edges is now a record the cloud draws');
    assert.ok(!('cut' in r.body), 'nothing was cut');
  });

  it('an edge from an entity to a fact, and one from a chrono entry to an entity, are drawn with their label and not counted as left out', async () => {
    const r = await cloud(SPACE, { query: 'kinds=all' });
    assert.equal(r.status, 200, r.text.slice(0, 500));
    const drawn = probe.linesOf(r.body, r.body.edges, r.body.edgeLabel).map((l) => `${l.from}>${l.to}:${l.label}`);
    assert.ok(drawn.includes(`${ids.e1}>${ids.f1}:about`), `entity to fact not drawn: ${drawn.join(' ')}`);
    assert.ok(drawn.includes(`${ids.c1}>${ids.e2}:about`), `chrono to entity not drawn: ${drawn.join(' ')}`);
    assert.ok(drawn.includes(`${ids.e1}>${ids.e2}:contains`), 'an entity-to-entity edge is still drawn');
  });

  it('a view answers member by member with each member\'s four counts, and the second member\'s records follow every record of the first', async () => {
    const r = await cloud(VIEW, { query: 'kinds=all' });
    assert.equal(r.status, 200, r.text.slice(0, 500));
    const kindOf = probe.recordKinds(r.body);
    const members = r.body.members, perMember = r.body.memberKindRecords;
    assert.equal(perMember.length, members.length * 4);
    for (let m = 0; m < members.length; m++) {
      assert.equal(perMember.slice(m * 4, (m + 1) * 4).reduce((a, b) => a + b, 0), r.body.memberRecords[m], `memberRecords[${m}] is the sum of its four`);
    }
    const first = members.indexOf(SPACE), second = members.indexOf(OTHER);
    const fact = r.body.ids.indexOf(ids.f1), otherEntity = r.body.ids.indexOf(ids.o1);
    assert.ok(fact >= 0 && kindOf[fact] === 'fact', 'the fact of the first member is in the view cloud as a fact');
    assert.equal(kindOf[otherEntity], 'entity');
    assert.ok(first < second ? fact < otherEntity : fact > otherEntity, 'a member\'s records are one block: the fact does not come after the other member\'s entities');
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

  it('answers a view through a token that reads one member and not the other with that member alone', async () => {
    // The caller's own view of [SPACE, OTHER], made while the token reads both; then the token comes to read SPACE only, as a narrowed token does.
    const made = await post(INSTANCES.a, token, '/api/tokens', {
      name: `cloud-narrowed-${RUN}`, rights: { instanceAdmin: false, createSpaces: false, floor: null, perSpace: { [SPACE]: FOUR('read'), [OTHER]: FOUR('read') } },
    });
    assert.equal(made.status, 201, `mint: ${JSON.stringify(made.body)}`);
    const own = made.body.plaintext, tokenId = made.body.token.id;
    const name = `${VIEW_NAME}-narrowed`;
    const view = await post(INSTANCES.a, own, '/api/views', { name, members: [SPACE, OTHER] });
    assert.equal(view.status, 201, JSON.stringify(view.body));
    try {
      const both = await cloud(`@${name}`, { as: own });
      assert.equal(both.status, 200, both.text.slice(0, 300));
      assert.deepEqual([...both.body.members].sort(), [SPACE, OTHER].sort(), 'while the token reads both, the view answers both');
      assert.ok(both.body.ids.includes(ids.o1), 'a record of the second member is in the answer while it may be read');

      const narrowed = await patch(INSTANCES.a, token, `/api/tokens/${tokenId}`, {
        rights: { instanceAdmin: false, createSpaces: false, floor: null, perSpace: { [SPACE]: FOUR('read') } },
      });
      assert.equal(narrowed.status, 200, `narrow: ${JSON.stringify(narrowed.body)}`);
      const only = await cloud(`@${name}`, { as: own });
      assert.equal(only.status, 200, only.text.slice(0, 300));
      assert.deepEqual(only.body.members, [SPACE]);
      assert.ok(only.body.ids.includes(ids.e1), 'the member it reads is answered');
      assert.ok(!only.body.ids.includes(ids.o1), 'no record of the member it cannot read reached the caller');
      assert.ok(!only.text.includes(OTHER), 'the member it cannot read is not named');
      assert.equal(only.body.memberRecords.reduce((a, b) => a + b, 0), only.body.ids.length);
    } finally {
      await del(INSTANCES.a, own, `/api/views/${encodeURIComponent(`@${name}`)}`).catch(() => {});
    }
  });
});
