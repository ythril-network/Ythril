/**
 * The count `functional` and `inverseFunctional` judge holds whatever spelling the edge is stored or written in, on every door and through a schema
 * save that lands between the planner's read and its judgement (bundle-276, Q-773 fix round: F2, S1, S2, S3, T1, T2).
 *
 * ## What is asserted
 *
 * - **F2: a merge counts a row stored under an inverse name as the declared edge it is.** `Fluffy ownedBy Bob` (a row from before the declaration)
 *   is `Bob owns Fluffy`; merging Rex (who `Mia owns`) into Fluffy gives Fluffy a second owner, and the merge says so (`inverse_functional`), as it does
 *   for `functional` (`Mia keptBy Fluffy` is Fluffy's `keeps`). The planner and the dry run already turn such a row round; the merge did not.
 * - **S1: a schema save between the want and the refusal is a replan, never a 500.** A label that became inverse-functional (or functional) after
 *   `edgeWant` read the schema is not a label the read set loaded a count for; the plan used to throw a plain Error ("never loaded"). It is the 409 a
 *   stale read is answered with (`WriteConflict`), and the write, tried again, is judged by the new rule.
 * - **S2: edges into a record the batch mints are counted**, under the inverse name or the declared one, inline or as a top-level `$ref` edge: the
 *   second owner of a minted pet is refused (`inverse_functional`) and never stored.
 * - **S3: a `$ref` library edge type that is inverse-functional** is counted and guarded as an inline one is: refused, stamped, reported by the merge
 *   and by the dry run.
 * - **T1: an edge noted deleted BEFORE its object was loaded** frees the object (the label is not yet held at objects when the delete is noted, so
 *   the load must meet it again): the write is planned and stamped, not refused. Also for a row stored under the inverse name.
 * - **T2: REST in strict mode refuses a second owner with the code, field and params MCP does** (`inverse_functional`, `inverseFunctional`, `label`,
 *   `count`).
 *
 * Assertions are on identities (the rows a refusal carries, the edges stored), never on a count alone.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/a-count-at-an-end-holds-in-every-spelling-and-door-db.test.js
 * (requires a prior `npm run build` in schema/ and server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openPushDoor, build } from './_push-door.mjs';
import { listenApp } from '../_shared/in-process-app.mjs';

const skip = await mongoSkipReason();

const SUITE = 'countspelling';
const STRICT = 'cs-strict';
const AT = '2026-11-01T00:00:00.000Z';

const MIA = 'ffffffff-0000-4000-8000-00000000a1a1';
const BOB = 'ffffffff-0000-4000-8000-00000000b0b0';
const ANN = 'ffffffff-0000-4000-8000-00000000a222';
const FLUFFY = 'ffffffff-0000-4000-8000-0000000f1f1f';
const REX = 'ffffffff-0000-4000-8000-00000000e4e4';
const IF_GUARD = '_inverseFunctionalGuard';
const NAMES = { [MIA]: 'Mia', [BOB]: 'Bob', [ANN]: 'Ann', [FLUFFY]: 'Fluffy', [REX]: 'Rex' };

/** `owns`: one owner per pet (read backwards as `ownedBy`); `keeps`: one thing kept per subject (read backwards as `keptBy`); `adopts`: the library's. */
const typeSchemas = () => ({
  entity: { Person: {}, Pet: {} },
  edge: {
    owns: { inverseOf: 'ownedBy', inverseFunctional: true, endpoints: { from: ['Person'], to: ['Pet'] } },
    keeps: { inverseOf: 'keptBy', functional: true },
    adopts: { $ref: 'library:lib-adopts' },
  },
});

let door, server, base, adminKey, callTool, ADMIN, upsertEdge, edgeIdFor, getConfig, functionalSubjectKey;

before(async () => {
  if (skip) return;
  door = await openPushDoor({
    suite: SUITE,
    spaces: [{ id: STRICT, label: STRICT, folders: [], completeLinkage: true, meta: { suppressEmbeddings: true, validationMode: 'strict', typeSchemas: typeSchemas() } }],
  });
  ({ callTool } = await import('../../server/dist/mcp/call-tool.js'));
  const { SPACE_AREAS } = await import('../../server/dist/config/rights-shape.js');
  ADMIN = { instanceAdmin: true, createSpaces: true, perSpace: {}, floor: Object.fromEntries(SPACE_AREAS.map(a => [a, 'admin'])) };
  adminKey = (await (await import('../../server/dist/auth/tokens.js')).createToken({ name: 'admin', admin: true })).plaintext;
  ({ upsertEdge } = await import('../../server/dist/brain/edges.js'));
  ({ edgeIdFor } = await import('../../server/dist/brain/edge-id.js'));
  ({ functionalSubjectKey } = await import('../../server/dist/brain/functional-subject.js'));
  ({ getConfig } = await import('../../server/dist/config/loader.js'));
  const { saveSchemaLibrary } = await import('../../server/dist/config/loader.js');
  saveSchemaLibrary([{ name: 'lib-adopts', knowledgeType: 'edge', typeName: 'adopts', schema: { inverseFunctional: true }, createdAt: AT, updatedAt: AT }]);
  server = await listenApp();
  base = server.url;
});

after(async () => {
  await server?.close();
  await door?.close();
});

async function seed() {
  await door.wipe(STRICT);
  await door.setCounter(STRICT, 10);
  await door.coll(STRICT, 'entities').insertMany([
    build.entity(STRICT, MIA, 3, { name: 'Mia', type: 'Person' }),
    build.entity(STRICT, BOB, 3, { name: 'Bob', type: 'Person' }),
    build.entity(STRICT, ANN, 3, { name: 'Ann', type: 'Person' }),
    build.entity(STRICT, FLUFFY, 3, { name: 'Fluffy', type: 'Pet' }),
    build.entity(STRICT, REX, 3, { name: 'Rex', type: 'Pet' }),
  ]);
}

/** Every edge stored, as `from label to`, sorted. */
async function edgesIn() {
  const rows = await door.coll(STRICT, 'edges').find({}, { projection: { from: 1, to: 1, label: 1 } }).toArray();
  return rows.map(e => `${NAMES[e.from] ?? e.from} ${e.label} ${NAMES[e.to] ?? e.to}`).sort();
}

async function mcp(name, args) {
  const caller = { rights: ADMIN, ip: '127.0.0.1', authMethod: 'pat', oidcSubject: null, transport: 'mcp', tokenId: 't', tokenLabel: 't' };
  const out = await callTool({ name, args, caller });
  const text = (out.result.content ?? []).map(c => c.text ?? '').join('\n');
  return { status: out.status, body: out.result.structuredContent ?? {}, text, isError: out.result.isError === true };
}

async function rest(method, path, body) {
  const r = await fetch(`${base}${path}`, {
    method, headers: { Authorization: `Bearer ${adminKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const text = await r.text();
  let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: r.status, body: parsed, text };
}

/** Every object in `value` (and in any JSON text inside it) that carries a `code`, found at any depth. */
function codedRows(value, found = []) {
  if (typeof value === 'string') {
    try { const parsed = JSON.parse(value); if (parsed !== null && typeof parsed === 'object') codedRows(parsed, found); } catch { /* prose */ }
  } else if (Array.isArray(value)) {
    for (const v of value) codedRows(v, found);
  } else if (value !== null && typeof value === 'object') {
    if (typeof value.code === 'string') found.push(value);
    for (const v of Object.values(value)) codedRows(v, found);
  }
  return found;
}
/** The distinct rows with `code`, as `{ field, params }`: what two doors must agree on (an answer says a row in its body and again in its text). */
const distinct = (rows) => [...new Map(rows.map(r => [JSON.stringify(r), r])).values()];
const rowsOf = (code, ...sources) => distinct(sources.flatMap(s => codedRows(s)).filter(r => r.code === code).map(r => ({ field: r.field, params: r.params })));

describe('F2: a merge counts a row stored under an inverse name as the declared edge', { skip }, () => {
  it('inverseFunctional: Fluffy ownedBy Bob is Bob owns Fluffy; merging Mia\'s Rex into Fluffy gives Fluffy a second owner', async () => {
    await seed();
    await door.coll(STRICT, 'edges').insertOne(build.edge(STRICT, 'legacy-owned-by', 4, { from: FLUFFY, to: BOB, label: 'ownedBy' }));
    await upsertEdge(STRICT, MIA, REX, 'owns');
    const r = await mcp('graph_merge', { space: STRICT, survivorId: FLUFFY, absorbedId: REX, resolutions: [] });
    assert.deepEqual(rowsOf('inverse_functional', r.body, r.text), [{ field: 'inverseFunctional', params: { label: 'owns', count: 1 } }],
      `the merge does not report the second owner of Fluffy: ${r.text.slice(0, 500)}`);
  });

  it('functional: Mia keptBy Fluffy is Fluffy keeps Mia; merging Ann\'s Rex into Fluffy gives Fluffy a second thing kept', async () => {
    await seed();
    await door.coll(STRICT, 'edges').insertOne(build.edge(STRICT, 'legacy-kept-by', 4, { from: MIA, to: FLUFFY, label: 'keptBy' }));
    await upsertEdge(STRICT, REX, ANN, 'keeps');
    const r = await mcp('graph_merge', { space: STRICT, survivorId: FLUFFY, absorbedId: REX, resolutions: [] });
    assert.deepEqual(rowsOf('functional', r.body, r.text), [{ field: 'functional', params: { label: 'keeps', count: 1 } }],
      `the merge does not report the second thing Fluffy keeps: ${r.text.slice(0, 500)}`);
  });
});

describe('S1: a schema save between the want and the judgement is a replan, never a 500', { skip }, () => {
  const space = () => getConfig().spaces.find(s => s.id === STRICT);
  /** The space's schema with `owns` and `keeps` carrying (or not) the rules the save lands. */
  const withRules = (on) => {
    const t = typeSchemas();
    if (!on) { delete t.edge.owns.inverseFunctional; delete t.edge.keeps.functional; }
    return { ...space().meta, typeSchemas: t };
  };

  async function plannedAcrossASave(sent, store) {
    const { edgeWant, planEdge } = await import('../../server/dist/brain/write-plan/plan-edge.js');
    const { planAndCommitOne } = await import('../../server/dist/brain/write-plan/plan-and-commit.js');
    await seed();
    const original = space().meta;
    try {
      space().meta = withRules(false);
      await store();
      const want = edgeWant(STRICT, sent);
      space().meta = withRules(true);
      try { await planAndCommitOne(STRICT, want, (view) => planEdge(STRICT, sent, view)); return null; } catch (err) { return err; }
    } finally { space().meta = original; }
  }

  for (const [rule, code, sent, store] of [
    ['inverseFunctional', 'inverse_functional', { from: MIA, to: FLUFFY, label: 'owns' }, () => upsertEdge(STRICT, BOB, FLUFFY, 'owns')],
    ['functional', 'functional', { from: MIA, to: ANN, label: 'keeps' }, () => upsertEdge(STRICT, MIA, FLUFFY, 'keeps')],
  ]) {
    it(`${rule}: the write is answered as a conflict (409) naming nothing "never loaded", and tried again it is refused by the new rule`, async () => {
      const { WriteConflict } = await import('../../server/dist/brain/write-plan/types.js');
      const err = await plannedAcrossASave(sent, store);
      assert.ok(err instanceof WriteConflict, `answered ${err?.name}: ${err?.message}`);
      assert.doesNotMatch(err.message, /never loaded/);
      // the remedy the 409 names: the same write, asked again against the schema as it now stands
      const again = await rest('POST', `/api/brain/spaces/${STRICT}/edges`, sent);
      assert.ok(again.status >= 400 && again.status < 500, `asked again, REST answered ${again.status}: ${again.text.slice(0, 300)}`);
      assert.equal(rowsOf(code, again.body).length, 1, `asked again, the refusal is not ${code}: ${again.text.slice(0, 300)}`);
    });
  }
});

describe('S2: edges into a record the batch mints are counted', { skip }, () => {
  const MINTED = 'Rocky';
  const ownersOfRocky = async () => (await edgesIn()).filter(e => e.endsWith(` owns ${MINTED}`) || e.startsWith(`${MINTED} `));
  const DOORS = {
    'a bulk entity with two inline edges under the inverse name': () => rest('POST', `/api/brain/spaces/${STRICT}/bulk`, {
      entities: [{ name: MINTED, type: 'Pet', edges: [{ to: MIA, label: 'ownedBy' }, { to: BOB, label: 'ownedBy' }] }] }),
    'a bulk of an entity and two top-level $ref edges under the inverse name': () => rest('POST', `/api/brain/spaces/${STRICT}/bulk`, {
      entities: [{ name: MINTED, type: 'Pet', $ref: 'r' }],
      edges: [{ from: '$ref:r', to: MIA, label: 'ownedBy' }, { from: '$ref:r', to: BOB, label: 'ownedBy' }] }),
    'a bulk of an entity and two top-level $ref edges under the declared name': () => rest('POST', `/api/brain/spaces/${STRICT}/bulk`, {
      entities: [{ name: MINTED, type: 'Pet', $ref: 'r' }],
      edges: [{ from: MIA, to: '$ref:r', label: 'owns' }, { from: BOB, to: '$ref:r', label: 'owns' }] }),
    'a new entity with two inline edges under the inverse name (the record door)': () => rest('POST', `/api/brain/spaces/${STRICT}/entities`, {
      name: MINTED, type: 'Pet', edges: [{ to: MIA, label: 'ownedBy' }, { to: BOB, label: 'ownedBy' }] }),
  };
  for (const [name, write] of Object.entries(DOORS)) {
    it(`${name}: the second owner is refused as inverse_functional and at most one owner is stored`, async () => {
      await seed();
      const r = await write();
      assert.ok(rowsOf('inverse_functional', r.body, r.text).length > 0 || /inverse_functional|inverseFunctional/.test(r.text), `no second-owner refusal: ${r.status} ${r.text.slice(0, 500)}`);
      const stored = await ownersOfRocky();
      assert.ok(stored.length <= 1, `Rocky has ${stored.length} owners stored: ${stored.join(', ')}`);
    });
  }
});

describe('S3: a $ref library edge type that is inverse-functional is counted and guarded', { skip }, () => {
  it('strict refuses a second adopter of Fluffy with inverse_functional, count 1, and stamps the first with the guard of (Fluffy, adopts)', async () => {
    await seed();
    await upsertEdge(STRICT, BOB, FLUFFY, 'adopts');
    const first = await door.coll(STRICT, 'edges').findOne({ from: BOB, label: 'adopts' });
    assert.equal(typeof first?.[IF_GUARD], 'string', `the library edge type's first edge carries no ${IF_GUARD}: ${JSON.stringify(first)}`);
    let err = null;
    try { await upsertEdge(STRICT, MIA, FLUFFY, 'adopts'); } catch (e) { err = e; }
    assert.ok(err, 'a second adopter of Fluffy was stored');
    const rows = [...(err.check?.refusing ?? []), ...(err.check?.introduced ?? [])].filter(v => v.code === 'inverse_functional');
    assert.deepEqual(distinct(rows.map(v => ({ field: v.field, params: v.params }))), [{ field: 'inverseFunctional', params: { label: 'adopts', count: 1 } }]);
    assert.deepEqual(await edgesIn(), ['Bob adopts Fluffy']);
  });

  it('the merge and the dry run report two adopters', async () => {
    await seed();
    await upsertEdge(STRICT, BOB, FLUFFY, 'adopts');
    await upsertEdge(STRICT, MIA, REX, 'adopts');
    const merged = await mcp('graph_merge', { space: STRICT, survivorId: FLUFFY, absorbedId: REX, resolutions: [] });
    assert.deepEqual(rowsOf('inverse_functional', merged.body, merged.text), [{ field: 'inverseFunctional', params: { label: 'adopts', count: 1 } }], merged.text.slice(0, 400));
    await seed();
    await door.coll(STRICT, 'edges').insertMany([
      build.edge(STRICT, 'stored-bob', 4, { from: BOB, to: FLUFFY, label: 'adopts' }),
      build.edge(STRICT, 'stored-mia', 4, { from: MIA, to: FLUFFY, label: 'adopts' }),
    ]);
    const answer = (await mcp('schema_validate', { space: STRICT })).body;
    const found = (answer.violations ?? []).filter(v => v.collection === 'edges').map(v => v._id).sort();
    assert.deepEqual(found, ['stored-bob', 'stored-mia'], `the dry run: ${JSON.stringify(answer).slice(0, 500)}`);
  });
});

describe('T1: an edge noted deleted before its object was loaded frees the object', { skip }, () => {
  async function plannedAfterDelete(storedId) {
    const { ReadSet } = await import('../../server/dist/brain/write-plan/read-set.js');
    const { edgeWant, planEdge } = await import('../../server/dist/brain/write-plan/plan-edge.js');
    const view = new ReadSet(STRICT);
    await view.load({ records: { edge: [storedId] } });
    view.noteDeleted('edge', storedId);
    const mias = { from: MIA, to: FLUFFY, label: 'owns' };
    await view.load(edgeWant(STRICT, mias));
    return planEdge(STRICT, mias, view);
  }

  it('Bob owns Fluffy, deleted in the batch first: Mia owns Fluffy is planned as an insert with the guard of (Fluffy, owns)', async () => {
    await seed();
    await upsertEdge(STRICT, BOB, FLUFFY, 'owns');
    const out = await plannedAfterDelete(edgeIdFor(BOB, FLUFFY, 'owns'));
    assert.equal(out.plan.op, 'insert');
    assert.equal(out.plan.doc[IF_GUARD], functionalSubjectKey(FLUFFY, 'owns'));
  });

  it('a row stored under the inverse name (Fluffy ownedBy Bob), deleted in the batch first, frees Fluffy too', async () => {
    await seed();
    await door.coll(STRICT, 'edges').insertOne(build.edge(STRICT, 'legacy-owned-by', 4, { from: FLUFFY, to: BOB, label: 'ownedBy' }));
    const out = await plannedAfterDelete('legacy-owned-by');
    assert.equal(out.plan.op, 'insert');
  });

  it('control: the same write with the edge NOT deleted is refused', async () => {
    await seed();
    await upsertEdge(STRICT, BOB, FLUFFY, 'owns');
    let err = null;
    try { await upsertEdge(STRICT, MIA, FLUFFY, 'owns'); } catch (e) { err = e; }
    assert.ok(err, 'a second owner was stored');
  });
});

describe('T2: REST in strict mode refuses a second owner with the code, field and params MCP does', { skip }, () => {
  it('Mia owns Fluffy after Bob owns Fluffy: inverse_functional, inverseFunctional, { label: owns, count: 1 }, on both doors', async () => {
    await seed();
    await upsertEdge(STRICT, BOB, FLUFFY, 'owns');
    const viaRest = await rest('POST', `/api/brain/spaces/${STRICT}/edges`, { from: MIA, to: FLUFFY, label: 'owns' });
    assert.ok(viaRest.status >= 400 && viaRest.status < 500, `REST answered ${viaRest.status}: ${viaRest.text.slice(0, 400)}`);
    const viaMcp = await mcp('save_edge', { space: STRICT, from: MIA, to: FLUFFY, label: 'owns' });
    assert.equal(viaMcp.isError, true, viaMcp.text);
    const expected = [{ field: 'inverseFunctional', params: { label: 'owns', count: 1 } }];
    assert.deepEqual(rowsOf('inverse_functional', viaMcp.body, viaMcp.text), expected, `MCP: ${viaMcp.text.slice(0, 400)}`);
    assert.deepEqual(rowsOf('inverse_functional', viaRest.body), expected, `REST: ${viaRest.text.slice(0, 400)}`);
    assert.deepEqual(await edgesIn(), ['Bob owns Fluffy']);
  });
});
