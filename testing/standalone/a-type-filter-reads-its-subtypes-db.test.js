/**
 * Asking `filter` for a type answers its subtypes and equivalents, per member, in one index-served query (Q-771). Real routes, real MongoDB.
 *
 * ## What it prevents
 *
 * The relation `Cat subTypeOf Animal` is stored (Q-770) and a `Cat` is held to `Animal` (Q-772), but `type: 'Animal'` matched the string
 * `Animal` alone, so "every Animal" missed every `Cat`. The owner's rule: "'all Animals' is one type $in [Animal, Cat, Dog] query, never a
 * walk". Held here:
 * - `type: 'Animal'` answers Animal, Cat, Dog and Felis (equivalent of Cat) on MCP `filter` and on `POST /api/filter` alike (sandwiched);
 *   `exactType: true` answers Animal alone on both; a raw `filter: {type: 'Animal'}` stays literal; `exactType` without `type` is refused;
 * - a space with no relations sends today's predicate byte for byte;
 * - through a personal view each member expands with ITS OWN hierarchy, and `deriveStatus` reads each member's due-date policy (it read the
 *   view's id, which has no meta, so every member's `whenDuePasses: nothing` read as overdue);
 * - `explain`: every input stage an IXSCAN on the `{type, pos, _id}` compound under a SORT_MERGE, no SORT stage, and no more documents
 *   examined than the page plus one;
 * - `typeHierarchy` on `space_meta` and `GET /api/spaces/:id/meta`, keyed per kind, only for a space that declares a relation, and
 *   server-owned: a GET-then-PATCH that carries it back is taken, and it is never stored.
 *
 * Run: node --test testing/standalone/a-type-filter-reads-its-subtypes-db.test.js   (after the schema and server builds, harness Mongo up)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openPushDoor } from './_push-door.mjs';
import { openViewDoors, rowsOf } from './_view-doors.mjs';
import { rdfMeta } from './_rdf-export-doors.mjs';

const skip = await mongoSkipReason();
const SUITE = 'typereading';
/** The space that declares the hierarchy: Cat and Dog below Animal, Felis the same as Cat; a passed due date means nothing here. */
const ZOO = 'typezoo';
/** A space with the same type names and no relation; a passed due date means overdue (the default). */
const PLAIN = 'typeplain';
/** Rows seeded per type in ZOO, and the page the explain reads. */
const PER_TYPE = 120;
const LIMIT = 50;

const kg = { type: 'number', carries: { kind: 'quantity', unit: 'kg' } };
const g = { type: 'number', carries: { kind: 'quantity', unit: 'g' } };
const ZOO_TYPES = { entity: { Animal: { propertySchemas: { weight: kg } }, Cat: { subTypeOf: ['Animal'] }, Dog: { subTypeOf: ['Animal'] }, Felis: { equivalentTo: ['Cat'] }, Rock: {} } };
const ZOO_META = rdfMeta(ZOO, { typeSchemas: ZOO_TYPES, whenDuePasses: 'nothing' });
const PLAIN_META = { suppressEmbeddings: true, validationMode: 'warn', typeSchemas: { entity: { Animal: { propertySchemas: { weight: kg } }, Cat: { propertySchemas: { weight: g } } } } };

let seq = 0;
const AUTHOR = { instanceId: 'type-reading-test', instanceLabel: 'type reading' };
/** A stored entity of `type` in `space`, landing after every one before it. */
const entity = (space, type, i) => {
  seq++;
  return { _id: `${space}-${type}-${i}`, spaceId: space, name: `${type} ${i}`, type, tags: [], properties: {}, pos: seq * 10, seq,
    createdAt: '2026-01-02T03:04:05.000Z', updatedAt: '2026-01-02T03:04:05.000Z', author: AUTHOR };
};
/** A stored chrono of type `goal` whose due moment passed a year ago, still `upcoming`. */
const passedGoal = (space) => {
  seq++;
  return { _id: `${space}-goal`, spaceId: space, title: `goal of ${space}`, kind: 'milestone', type: 'goal', status: 'upcoming',
    startsAt: '2025-01-01T00:00:00.000Z', tags: [], properties: {}, entityIds: [], pos: seq * 10, seq,
    createdAt: '2025-01-01T00:00:00.000Z', updatedAt: '2025-01-01T00:00:00.000Z', author: AUTHOR };
};

const fmt = (a) => `${a.status ?? ''} ${(a.text ?? '').slice(0, 300)}`;
const ids = (a) => rowsOf(a).map(r => r._id).sort();
const typesOf = (a) => [...new Set(rowsOf(a).map(r => `${r.spaceId}:${r.type}`))].sort();
/** Every stage name of an explain plan, at any depth. */
const stagesOf = (plan) => [...JSON.stringify(plan).matchAll(/"stage":"([A-Z_]+)"/g)].map(m => m[1]);
/** The index each IXSCAN of an explain plan read, at any depth. */
function ixscansOf(plan) {
  const out = [];
  (function walk(node) {
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (!node || typeof node !== 'object') return;
    if (node.stage === 'IXSCAN') out.push(node.indexName);
    Object.values(node).forEach(walk);
  })(plan);
  return out;
}

describe('a type filter reads its subtypes and equivalents, per member, in one indexed query (Q-771)', { skip, timeout: 300_000 }, () => {
  let d, admin;
  // Only the fields the cases read, under a budget that holds the page: MCP's default budget cuts 480 rows, and a cut page compares as a
  // difference.
  const ASKED = { limit: 1000, projection: { type: 1, spaceId: 1 }, maxChars: 1_000_000 };
  const doors = {
    mcp: (args) => d.mcp(admin.key, 'filter', { ...ASKED, ...args }),
    rest: (args) => d.rest(admin.key, 'POST', '/api/filter', { ...ASKED, ...args }),
  };
  /** One question on both doors, sandwiched (REST, MCP, REST): the two REST answers agree, and MCP answers the same rows. */
  async function bothDoors(args) {
    const r1 = await doors.rest(args);
    const m = await doors.mcp(args);
    const r2 = await doors.rest(args);
    assert.equal(r1.status, 200, `POST /api/filter ${JSON.stringify(args)}: ${fmt(r1)}`);
    assert.ok(!m.isError, `MCP filter ${JSON.stringify(args)}: ${fmt(m)}`);
    assert.deepEqual(ids(r2), ids(r1), 'the REST answer moved between the two sides of the sandwich');
    assert.deepEqual(ids(m), ids(r1), `MCP and POST /api/filter answer different rows for ${JSON.stringify(args)}`);
    return r1;
  }

  before(async () => {
    const spaces = [{ id: ZOO, meta: ZOO_META }, { id: PLAIN, meta: PLAIN_META }];
    d = await openViewDoors({
      suite: SUITE, spaces: spaces.map(s => s.id),
      openDoor: () => openPushDoor({ suite: SUITE, spaces: spaces.map(s => ({ id: s.id, label: s.id, folders: [], meta: s.meta })) }),
    });
    admin = await d.mint('typereading-admin', {}, { admin: true });
    const zoo = [];
    for (let i = 0; i < PER_TYPE; i++) for (const t of ['Animal', 'Cat', 'Dog', 'Felis', 'Rock']) zoo.push(entity(ZOO, t, i));
    await d.door.coll(ZOO, 'entities').insertMany(zoo);
    await d.door.coll(PLAIN, 'entities').insertMany([entity(PLAIN, 'Animal', 0), entity(PLAIN, 'Cat', 0)]);
    await d.door.coll(ZOO, 'chrono').insertOne(passedGoal(ZOO));
    await d.door.coll(PLAIN, 'chrono').insertOne(passedGoal(PLAIN));
    const created = await d.rest(admin.key, 'POST', '/api/views', { name: 'zoo', members: [ZOO, PLAIN] });
    assert.equal(created.status, 201, `POST /api/views: ${fmt(created)}`);
  });
  after(async () => { await d?.close(); });

  it('`type` answers the type, its subtypes and its equivalents on both doors; `exactType: true` answers the type alone', async () => {
    const wide = await bothDoors({ space: ZOO, collection: 'entities', type: 'Animal' });
    assert.deepEqual(typesOf(wide), [`${ZOO}:Animal`, `${ZOO}:Cat`, `${ZOO}:Dog`, `${ZOO}:Felis`], `type: 'Animal' answered ${typesOf(wide)}`);
    assert.equal(rowsOf(wide).length, 4 * PER_TYPE);
    const viaEquivalent = await bothDoors({ space: ZOO, collection: 'entities', type: 'Felis' });
    assert.deepEqual(typesOf(viaEquivalent), [`${ZOO}:Cat`, `${ZOO}:Felis`], 'an equivalent reads its class');
    const exact = await bothDoors({ space: ZOO, collection: 'entities', type: 'Animal', exactType: true });
    assert.deepEqual(typesOf(exact), [`${ZOO}:Animal`], `exactType: true answered ${typesOf(exact)}`);
  });

  it('a raw `filter: {type}` predicate stays literal', async () => {
    const raw = await bothDoors({ space: ZOO, collection: 'entities', filter: { type: 'Animal' } });
    assert.deepEqual(typesOf(raw), [`${ZOO}:Animal`], `filter: {type: 'Animal'} answered ${typesOf(raw)}`);
  });

  it('`exactType` without `type` is refused on both doors, naming `type`', async () => {
    const r = await doors.rest({ space: ZOO, collection: 'entities', exactType: true });
    const m = await doors.mcp({ space: ZOO, collection: 'entities', exactType: true });
    assert.equal(r.status, 400, `POST /api/filter answered ${fmt(r)}`);
    assert.match(r.text, /exactType[\s\S]*`type`/, r.text);
    assert.ok(m.isError, `MCP answered ${fmt(m)}`);
    assert.match(m.text, /exactType[\s\S]*`type`/, m.text);
  });

  it('a space with no relations reads a type as itself and sends today\'s predicate byte for byte', async () => {
    const { typeReadingOf } = await import('../../server/dist/spaces/type-reading.js');
    const { EXACT_TYPE } = await import('../../server/dist/brain/list-conveniences.js');
    const { resolvePredicate } = await import('../../server/dist/brain/list-decorations.js');
    const { getSpaceMeta } = await import('../../server/dist/spaces/schema-validation.js');
    assert.equal(typeReadingOf(getSpaceMeta(PLAIN), 'entities', false), EXACT_TYPE, 'a space with no relation must read every type exactly');
    const plain = resolvePredicate('entities', { type: 'Animal' }, {}, PLAIN);
    assert.equal(JSON.stringify(plain.predicate), '{"$and":[{"type":"Animal"}]}');
    const zoo = resolvePredicate('entities', { type: 'Animal' }, {}, ZOO);
    assert.equal(JSON.stringify(zoo.predicate), '{"$and":[{"type":{"$in":["Animal","Cat","Dog","Felis"]}}]}');
    const plainRows = await bothDoors({ space: PLAIN, collection: 'entities', type: 'Animal' });
    assert.deepEqual(typesOf(plainRows), [`${PLAIN}:Animal`]);
  });

  it('through a view, each member expands `type` with its own hierarchy', async () => {
    const a = await bothDoors({ space: '@zoo', collection: 'entities', type: 'Animal' });
    assert.deepEqual(typesOf(a), [`${PLAIN}:Animal`, `${ZOO}:Animal`, `${ZOO}:Cat`, `${ZOO}:Dog`, `${ZOO}:Felis`],
      `the view answered ${typesOf(a)}: ${PLAIN}'s Cat is no Animal there, and ${ZOO}'s are`);
  });

  it('SB4: a sort by a quantity through a view is judged over what each member reads `type` as: a subtype\'s unit counts', async () => {
    const sorted = { collection: 'entities', sort: 'properties.weight', dir: 'asc' };
    // ZOO reads Animal as Animal, Cat, Dog and Felis (all kg here); PLAIN's own Cat marks grams, and its Animal alone is asked of it.
    const view = await doors.rest({ ...sorted, space: '@zoo', type: 'Animal' });
    const viaMcp = await doors.mcp({ ...sorted, space: '@zoo', type: 'Animal' });
    assert.equal(view.status, 400, `POST /api/filter let a view sort by weight over members whose subtypes mark kg and g: ${fmt(view)}`);
    assert.match(view.text, /weight is a quantity in[\s\S]*g \(Cat\)/, view.text);
    assert.ok(viaMcp.isError, `MCP let the view sort by weight: ${fmt(viaMcp)}`);
    assert.match(viaMcp.text, /weight is a quantity in[\s\S]*g \(Cat\)/, viaMcp.text);
    const alone = await doors.rest({ ...sorted, space: PLAIN, type: 'Animal' });
    assert.doesNotMatch(alone.text, /so its values do not order together/,`PLAIN alone reads Animal as itself, in kg: ${fmt(alone)}`);
  });

  it('`deriveStatus` through a view reads each member\'s due-date policy', async () => {
    const a = await bothDoors({ space: '@zoo', collection: 'chrono', deriveStatus: true, filter: { status: 'overdue' } });
    assert.deepEqual(ids(a), [`${PLAIN}-goal`], `overdue through the view answered ${ids(a)}: ${ZOO} says a passed date means nothing`);
    const upcoming = await bothDoors({ space: '@zoo', collection: 'chrono', deriveStatus: true, filter: { status: 'upcoming' } });
    assert.deepEqual(ids(upcoming), [`${ZOO}-goal`], `upcoming through the view answered ${ids(upcoming)}`);
  });

  it('explain: one IXSCAN per type on the {type, pos, _id} compound under a SORT_MERGE, no SORT, a page of documents', async () => {
    const { resolvePredicate } = await import('../../server/dist/brain/list-decorations.js');
    const { LANDING_ORDER } = await import('../../server/dist/brain/list-sort.js');
    const { predicate } = resolvePredicate('entities', { type: 'Animal' }, {}, ZOO);
    const plan = await d.door.coll(ZOO, 'entities').find(predicate).sort({ ...LANDING_ORDER }).limit(LIMIT).explain('executionStats');
    const winning = plan.queryPlanner?.winningPlan ?? plan;
    const stages = stagesOf(winning);
    assert.ok(stages.includes('SORT_MERGE'), `no SORT_MERGE: ${stages.join('>')}`);
    assert.ok(!stages.includes('SORT'), `an in-memory SORT: ${stages.join('>')}`);
    const scans = ixscansOf(winning);
    assert.equal(scans.length, 4, `${scans.length} IXSCAN(s) for four types: ${stages.join('>')}`);
    assert.deepEqual([...new Set(scans)], ['type_1_pos_1__id_1'], `an input stage read another index: ${scans}`);
    assert.equal(stages.filter(s => s !== 'IXSCAN' && !['LIMIT', 'FETCH', 'SORT_MERGE'].includes(s)).length, 0, `another input stage: ${stages.join('>')}`);
    const examined = plan.executionStats.totalDocsExamined;
    assert.ok(examined <= LIMIT + 1, `${examined} documents examined for a page of ${LIMIT}`);
    assert.equal(plan.executionStats.nReturned, LIMIT);
  });

  describe('typeHierarchy', () => {
    it('space_meta and GET /api/spaces/:id/meta answer it keyed per kind, alike', async () => {
      const r = await d.rest(admin.key, 'GET', `/api/spaces/${ZOO}/meta`);
      const m = await d.mcp(admin.key, 'space_meta', { space: ZOO });
      assert.equal(r.status, 200, fmt(r));
      const hierarchy = r.body?.typeHierarchy;
      assert.ok(hierarchy, `GET /api/spaces/${ZOO}/meta has no typeHierarchy: ${fmt(r)}`);
      // The direct links only: Felis is Animal's subtype through Cat, which the walk of `children` and `equivalents` derives.
      assert.deepEqual(hierarchy.entity?.Animal, { parents: [], children: ['Cat', 'Dog'], equivalents: [], disjointWith: [] });
      assert.deepEqual(hierarchy.entity?.Cat, { parents: ['Animal'], children: [], equivalents: ['Felis'], disjointWith: [] });
      assert.equal(hierarchy.entity?.Rock, undefined, 'a type with no relation is not listed');
      const mcpBody = m.structured ?? JSON.parse(m.text);
      assert.deepEqual(mcpBody.typeHierarchy, hierarchy, 'space_meta answers another typeHierarchy than the REST door');
    });

    it('is absent for a space with no relations', async () => {
      const r = await d.rest(admin.key, 'GET', `/api/spaces/${PLAIN}/meta`);
      assert.equal(r.status, 200, fmt(r));
      assert.equal('typeHierarchy' in r.body, false, `a space with no relations answered typeHierarchy: ${JSON.stringify(r.body.typeHierarchy)}`);
    });

    it('is server-owned: a PATCH carrying it back is taken, and it is never stored', async () => {
      const got = await d.rest(admin.key, 'GET', `/api/spaces/${ZOO}/meta`);
      const patched = await d.rest(admin.key, 'PATCH', `/api/spaces/${ZOO}`,
        { meta: { typeHierarchy: got.body.typeHierarchy, purpose: 'type reading' } });
      assert.equal(patched.status, 200, `PATCH with typeHierarchy: ${fmt(patched)}`);
      const stored = d.loader.getConfig().spaces.find(s => s.id === ZOO).meta;
      assert.equal('typeHierarchy' in stored, false, 'typeHierarchy was stored in the meta');
    });
  });
});
