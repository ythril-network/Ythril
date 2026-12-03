/**
 * One relationship is one stored edge, whatever the door, the race or the relabel (D-75, bundle-274 pre-ship findings A1, R1, R2, R3, R4).
 *
 * ## The rule
 *
 * Owner, D-75: one stored edge per relationship, and a duplicate that reached his data stays there. `owns` declares `inverseOf: 'ownedBy'`,
 * `marriedTo` is symmetric. The relationship `Mia owns Fluffy` has three spellings a store can hold: `Mia owns Fluffy`, a row stored under the
 * inverse name before the declaration (`Fluffy ownedBy Mia`, kept as stored), and for a symmetric label its reverse (`Bob marriedTo Mia` for
 * `Mia marriedTo Bob`). One function (`tripletsToRead`, `write-plan/edge-declared-form.ts`) names them, and every finder of a stored edge asks it.
 *
 * ## What each case would catch
 *
 * - A1: a legacy `Fluffy ownedBy Mia` row, then the declared write `Mia owns Fluffy` through each create door (REST, MCP `save_edge`, bulk top
 *   level, bulk inline): one stored edge, the legacy row as stored. Under a functional label the legacy row counts against its declared
 *   subject (a second `keeps` from Mia is refused, the same relationship converges).
 * - R1: two writers of the two directions of a symmetric label, both having read before either commits (`planAndCommit` with a barrier in the
 *   planner): one stored edge, in a strict space and in an `off` one. Without a guard that spans both directions both insert, under two ids.
 * - R2: a relabel onto a symmetric label whose reverse is stored, and onto a label whose inverse-name row is stored, is answered 409
 *   `edge_identity_taken` (the answer an exact-id collision already gets) and changes nothing.
 * - R3: a relabel that also corrects an end kind keeps the corrected kind.
 * - R4: a merge that relinks onto an edge the survivor holds as the symmetric reverse, or as a row under the inverse name, leaves one edge.
 * - Second review (F1-F3, S1, S2): a kind correction, alone or with a relabel, restamps the symmetric guard from the kinds the row is left with,
 *   and a stale symmetric guard is healed like a stale functional one; a patch onto a functional label counts a legacy inverse-name row, as the
 *   create doors do; a batch that deletes that row and writes the declared edge is not refused; healing a stale functional guard keeps a live
 *   symmetric guard; the guard index build thins duplicate symmetric guards too.
 *
 * Seen red at 00eb5afa4: see the commit message of the test commit.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/one-relationship-is-one-stored-edge-whatever-the-door-db.test.js   (after the schema and server builds)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openPushDoor, build } from './_push-door.mjs';
import { listenApp } from '../_shared/in-process-app.mjs';

const skip = await mongoSkipReason();

const SUITE = 'onerelationship';
const STRICT = 'or-strict';
const OFF = 'or-off';
const MODES = { [STRICT]: 'strict', [OFF]: 'off' };

const MIA = 'dddddddd-0000-4000-8000-00000000a1a1';
const BOB = 'dddddddd-0000-4000-8000-00000000b0b0';
const FLUFFY = 'dddddddd-0000-4000-8000-0000000f1f1f';
const REX = 'dddddddd-0000-4000-8000-00000000e4e4';
const NOTE = 'dddddddd-0000-4000-8000-0000000fac71';

const typeSchemas = () => ({
  entity: { Person: {}, Pet: {} },
  fact: { note: {} },
  edge: {
    owns: { inverseOf: 'ownedBy', endpoints: { from: ['Person'], to: ['Pet'] } },
    keeps: { inverseOf: 'keptBy', functional: true },
    cites: { inverseOf: 'citedBy' },
    marriedTo: { symmetric: true },
    bff: { symmetric: true, functional: true },
  },
});

let door, server, base, adminKey, callTool, ADMIN, edgeIdFor, upsertEdge, planAndCommit, planModule, ReadSet, planDelete, ensureEdgeGuardIndex, symmetricPairKey, functionalSubjectKey;

before(async () => {
  if (skip) return;
  door = await openPushDoor({
    suite: SUITE, monitorCommands: true,
    spaces: Object.keys(MODES).map(id => ({ id, label: id, folders: [], completeLinkage: true,
      meta: { suppressEmbeddings: true, validationMode: MODES[id], typeSchemas: typeSchemas() } })),
  });
  ({ callTool } = await import('../../server/dist/mcp/call-tool.js'));
  const { SPACE_AREAS } = await import('../../server/dist/config/rights-shape.js');
  ADMIN = { instanceAdmin: true, createSpaces: true, perSpace: {}, floor: Object.fromEntries(SPACE_AREAS.map(a => [a, 'admin'])) };
  adminKey = (await (await import('../../server/dist/auth/tokens.js')).createToken({ name: 'admin', admin: true })).plaintext;
  ({ edgeIdFor } = await import('../../server/dist/brain/edge-id.js'));
  ({ upsertEdge } = await import('../../server/dist/brain/edges.js'));
  ({ planAndCommit } = await import('../../server/dist/brain/write-plan/plan-and-commit.js'));
  planModule = await import('../../server/dist/brain/write-plan/plan-edge.js');
  ({ ReadSet } = await import('../../server/dist/brain/write-plan/read-set.js'));
  ({ planDelete } = await import('../../server/dist/brain/write-plan/plan-delete.js'));
  ({ ensureEdgeGuardIndex } = await import('../../server/dist/spaces/edge-guard-index.js'));
  ({ symmetricPairKey } = await import('../../server/dist/brain/symmetric-pair.js'));
  ({ functionalSubjectKey } = await import('../../server/dist/brain/functional-subject.js'));
  server = await listenApp();
  base = server.url;
});

after(async () => {
  await server?.close();
  await door?.close();
});

async function seed(space) {
  await door.wipe(space);
  await door.setCounter(space, 10);
  await door.coll(space, 'entities').insertMany([
    build.entity(space, MIA, 3, { name: 'Mia', type: 'Person' }),
    build.entity(space, BOB, 3, { name: 'Bob', type: 'Person' }),
    build.entity(space, FLUFFY, 3, { name: 'Fluffy', type: 'Pet' }),
    build.entity(space, REX, 3, { name: 'Rex', type: 'Pet' }),
  ]);
  await door.coll(space, 'facts').insertOne(build.fact(space, NOTE, 3, { fact: 'a note', type: 'note' }));
}

/** Every stored edge as `{ _id, from, to, label, fromKind?, toKind? }`, sorted by id: identities, never a count. */
async function edgesIn(space) {
  const rows = await door.coll(space, 'edges').find({}, { projection: { from: 1, to: 1, label: 1, fromKind: 1, toKind: 1 } }).toArray();
  return rows.sort((a, b) => (a._id < b._id ? -1 : 1));
}

async function rest(method, path, body) {
  const r = await fetch(`${base}${path}`, {
    method, headers: { Authorization: `Bearer ${adminKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const text = await r.text();
  let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: r.status, body: parsed, text };
}

async function mcp(name, args) {
  const caller = { rights: ADMIN, ip: '127.0.0.1', authMethod: 'pat', oidcSubject: null, transport: 'mcp', tokenId: 't', tokenLabel: 't' };
  const out = await callTool({ name, args, caller });
  const text = (out.result.content ?? []).map(c => c.text ?? '').join('\n');
  return { status: out.status, body: out.result.structuredContent ?? {}, text, isError: out.result.isError === true };
}

const bulkRefusal = (body) => (Array.isArray(body?.errors) ? body.errors : []).filter(e => !String(e.reason).startsWith('schema_warning'));

const NAMES = { [MIA]: ['Mia', 'Person'], [BOB]: ['Bob', 'Person'], [FLUFFY]: ['Fluffy', 'Pet'], [REX]: ['Rex', 'Pet'] };
const inlineItem = (e) => ({ id: e.from, name: NAMES[e.from][0], type: NAMES[e.from][1], edges: [{ to: e.to, label: e.label }] });

/** Every create door: `(space, { from, to, label }) => { refused, text }`. */
const DOORS = {
  'REST POST /edges': async (space, e) => {
    const r = await rest('POST', `/api/brain/spaces/${space}/edges`, e);
    return { refused: r.status >= 400, text: r.text };
  },
  'MCP save_edge': async (space, e) => {
    const r = await mcp('save_edge', { space, ...e });
    return { refused: r.isError || r.status >= 400, text: r.text };
  },
  'REST POST /bulk (edges)': async (space, e) => {
    const r = await rest('POST', `/api/brain/spaces/${space}/bulk`, { edges: [e] });
    return { refused: r.status >= 400 || bulkRefusal(r.body).length > 0, text: r.text };
  },
  'REST POST /bulk (an entity item\'s inline edges)': async (space, e) => {
    const r = await rest('POST', `/api/brain/spaces/${space}/bulk`, { entities: [inlineItem(e)] });
    return { refused: r.status >= 400 || bulkRefusal(r.body).length > 0, text: r.text };
  },
};

const row = (from, to, label, fromKind, toKind) => ({
  _id: edgeIdFor(from, to, label, fromKind, toKind), from, to, label, ...(fromKind ? { fromKind } : {}), ...(toKind ? { toKind } : {}),
});
const legacyDoc = (space, from, to, label) => build.edge(space, edgeIdFor(from, to, label), 4, { from, to, label });

describe('a row stored under the inverse name before the declaration is the relationship a declared write names (A1)', { skip }, () => {
  for (const [name, write] of Object.entries(DOORS)) {
    it(`${name}: Mia owns Fluffy beside a stored Fluffy ownedBy Mia is that row, and no second edge`, async () => {
      await seed(STRICT);
      await door.coll(STRICT, 'edges').insertOne(legacyDoc(STRICT, FLUFFY, MIA, 'ownedBy'));
      const a = await write(STRICT, { from: MIA, to: FLUFFY, label: 'owns' });
      assert.equal(a.refused, false, `refused: ${a.text.slice(0, 300)}`);
      assert.deepEqual(await edgesIn(STRICT), [row(FLUFFY, MIA, 'ownedBy')], 'the declared write minted a second edge beside the legacy row');
    });
  }

  it('the inverse-name write lands on the legacy row too: Fluffy ownedBy Mia over a stored Fluffy ownedBy Mia is one row', async () => {
    await seed(STRICT);
    await door.coll(STRICT, 'edges').insertOne(legacyDoc(STRICT, FLUFFY, MIA, 'ownedBy'));
    const a = await DOORS['REST POST /edges'](STRICT, { from: FLUFFY, to: MIA, label: 'ownedBy' });
    assert.equal(a.refused, false, a.text);
    assert.deepEqual(await edgesIn(STRICT), [row(FLUFFY, MIA, 'ownedBy')]);
  });

  it('functional: a legacy Fluffy keptBy Mia counts as Mia keeps Fluffy: a second keeps from Mia is refused, the same relationship converges', async () => {
    await seed(STRICT);
    await door.coll(STRICT, 'edges').insertOne(legacyDoc(STRICT, FLUFFY, MIA, 'keptBy'));
    const second = await DOORS['REST POST /edges'](STRICT, { from: MIA, to: REX, label: 'keeps' });
    assert.equal(second.refused, true, `a second edge under the functional label was stored: ${second.text.slice(0, 300)}`);
    const same = await DOORS['REST POST /edges'](STRICT, { from: MIA, to: FLUFFY, label: 'keeps' });
    assert.equal(same.refused, false, `the relationship the legacy row already is was refused: ${same.text.slice(0, 300)}`);
    assert.deepEqual(await edgesIn(STRICT), [row(FLUFFY, MIA, 'keptBy')]);
  });
});

describe('two writers of the two directions of a symmetric label store one edge (R1)', { skip }, () => {
  for (const space of [STRICT, OFF]) {
    it(`${MODES[space]}: both read before either commits, one edge is stored`, async () => {
      await seed(space);
      const { edgeWant, planEdge } = planModule;
      let arrived = 0;
      let release;
      const gate = new Promise(r => { release = r; });
      const writer = (input) => planAndCommit(space, edgeWant(space, input), async (view) => {
        const planned = await planEdge(space, input, view);
        if (++arrived === 2) release();
        await gate;
        return planned;
      }, 2);
      const [a, b] = await Promise.all([writer({ from: MIA, to: BOB, label: 'marriedTo' }), writer({ from: BOB, to: MIA, label: 'marriedTo' })]);
      assert.ok(a.outcome.ok && b.outcome.ok, `a writer failed: ${JSON.stringify([a.outcome, b.outcome])}`);
      const stored = await edgesIn(space);
      assert.equal(stored.length, 1, `the relationship is stored ${stored.length} times: ${JSON.stringify(stored)}`);
    });
  }

  it('the same two writes through save_edge, in a Promise.all, store one edge', async () => {
    await seed(STRICT);
    await Promise.all([upsertEdge(STRICT, MIA, BOB, 'marriedTo'), upsertEdge(STRICT, BOB, MIA, 'marriedTo')]);
    assert.equal((await edgesIn(STRICT)).length, 1);
  });
});

describe('a relabel never leaves a relationship stored twice (R2) and keeps a corrected end kind (R3)', { skip }, () => {
  it('onto a symmetric label whose reverse is stored: 409 edge_identity_taken, both rows as they were', async () => {
    await seed(STRICT);
    const reverse = await rest('POST', `/api/brain/spaces/${STRICT}/edges`, { from: BOB, to: MIA, label: 'marriedTo' });
    assert.equal(reverse.status, 201, reverse.text);
    const other = await rest('POST', `/api/brain/spaces/${STRICT}/edges`, { from: MIA, to: BOB, label: 'cites' });
    assert.equal(other.status, 201, other.text);
    const r = await rest('PATCH', `/api/brain/spaces/${STRICT}/edges/${other.body._id}`, { label: 'marriedTo' });
    assert.equal(r.status, 409, `the relabel was answered ${r.status}: ${r.text.slice(0, 300)}`);
    assert.equal(r.body?.error, 'edge_identity_taken', r.text);
    assert.deepEqual(await edgesIn(STRICT), [row(BOB, MIA, 'marriedTo'), row(MIA, BOB, 'cites')].sort((x, y) => (x._id < y._id ? -1 : 1)));
  });

  it('onto a label whose inverse-name row is stored: 409 edge_identity_taken', async () => {
    await seed(STRICT);
    await door.coll(STRICT, 'edges').insertOne(legacyDoc(STRICT, FLUFFY, MIA, 'ownedBy'));
    const other = await rest('POST', `/api/brain/spaces/${STRICT}/edges`, { from: MIA, to: FLUFFY, label: 'cites' });
    assert.equal(other.status, 201, other.text);
    const r = await rest('PATCH', `/api/brain/spaces/${STRICT}/edges/${other.body._id}`, { label: 'owns' });
    assert.equal(r.status, 409, `the relabel was answered ${r.status}: ${r.text.slice(0, 300)}`);
    assert.equal(r.body?.error, 'edge_identity_taken', r.text);
    assert.equal((await edgesIn(STRICT)).length, 2);
  });

  it('a relabel that also corrects an end kind keeps the kind (update_edge { label, fromKind })', async () => {
    await seed(OFF);
    // An entity and a fact that share an id: the edge's end is stored as the entity, and the patch corrects it to the fact.
    await door.coll(OFF, 'entities').insertOne(build.entity(OFF, NOTE, 3, { name: 'Twin', type: 'Person' }));
    const made = await upsertEdge(OFF, NOTE, BOB, 'plain');
    const r = await mcp('update_edge', { space: OFF, id: made._id, label: 'cites', fromKind: 'fact' });
    assert.equal(r.isError, false, r.text);
    const stored = await door.coll(OFF, 'edges').find({}).toArray();
    assert.equal(stored.length, 1);
    assert.equal(stored[0].label, 'cites');
    assert.equal(stored[0].fromKind, 'fact', 'the relabel dropped the end kind the patch corrected');
  });
});

describe('a merge leaves one edge where the survivor already holds the relationship in another spelling (R4)', { skip }, () => {
  const merge = (space, survivorId, absorbedId) => mcp('graph_merge', { space, survivorId, absorbedId, resolutions: [] });

  it('Bob into Rex, with Mia marriedTo Bob and Rex marriedTo Mia: one marriedTo edge between Mia and Rex', async () => {
    await seed(STRICT);
    await upsertEdge(STRICT, MIA, BOB, 'marriedTo');
    await upsertEdge(STRICT, REX, MIA, 'marriedTo');
    const m = await merge(STRICT, REX, BOB);
    assert.equal(m.isError, false, m.text.slice(0, 400));
    const stored = await edgesIn(STRICT);
    assert.equal(stored.length, 1, `the merge left the relationship stored ${stored.length} times: ${JSON.stringify(stored)}`);
  });

  it('Fluffy into Rex, with Mia owns Fluffy and a legacy Rex ownedBy Mia: one edge', async () => {
    await seed(STRICT);
    await upsertEdge(STRICT, MIA, FLUFFY, 'owns');
    await door.coll(STRICT, 'edges').insertOne(legacyDoc(STRICT, REX, MIA, 'ownedBy'));
    const m = await merge(STRICT, REX, FLUFFY);
    assert.equal(m.isError, false, m.text.slice(0, 400));
    const stored = await edgesIn(STRICT);
    assert.equal(stored.length, 1, `the merge left the relationship stored ${stored.length} times: ${JSON.stringify(stored)}`);
  });
});

describe('a kind correction keeps the symmetric guard true to the row (F1)', { skip }, () => {
  const twin = (space) => door.coll(space, 'facts').insertOne(build.fact(space, BOB, 3, { fact: 'a fact that shares the id of Bob', type: 'note' }));

  it('PATCH { toKind: fact } on Mia marriedTo Bob, then Bob marriedTo Mia between entities: a second relationship, stored (no 409)', async () => {
    await seed(STRICT);
    await twin(STRICT);
    const made = await upsertEdge(STRICT, MIA, BOB, 'marriedTo');
    const patched = await rest('PATCH', `/api/brain/spaces/${STRICT}/edges/${made._id}`, { toKind: 'fact' });
    assert.equal(patched.status, 200, patched.text.slice(0, 300));
    const back = await DOORS['REST POST /edges'](STRICT, { from: BOB, to: MIA, label: 'marriedTo' });
    assert.equal(back.refused, false, `the second relationship was refused: ${back.text.slice(0, 300)}`);
    // The corrected row keeps the id it was stored under (a kind patch is in place); the new one is the entity-ended relationship.
    const stored = (await edgesIn(STRICT)).sort((x, y) => (x.from < y.from ? -1 : 1));
    assert.deepEqual(stored.map(({ _id, ...rest }) => rest), [
      { from: MIA, to: BOB, label: 'marriedTo', toKind: 'fact' }, { from: BOB, to: MIA, label: 'marriedTo' },
    ]);
  });

  it('PATCH { label: marriedTo, toKind: fact } on Mia cites Bob (no swap), then Bob marriedTo Mia between entities: stored (no 409)', async () => {
    await seed(STRICT);
    await twin(STRICT);
    const made = await rest('POST', `/api/brain/spaces/${STRICT}/edges`, { from: MIA, to: BOB, label: 'cites' });
    assert.equal(made.status, 201, made.text);
    const patched = await rest('PATCH', `/api/brain/spaces/${STRICT}/edges/${made.body._id}`, { label: 'marriedTo', toKind: 'fact' });
    assert.equal(patched.status, 200, patched.text.slice(0, 300));
    const back = await DOORS['REST POST /edges'](STRICT, { from: BOB, to: MIA, label: 'marriedTo' });
    assert.equal(back.refused, false, `the second relationship was refused: ${back.text.slice(0, 300)}`);
    assert.equal((await edgesIn(STRICT)).length, 2);
  });

  it('a stale symmetric guard on a stored row (an older build\'s) is healed: the write it refused lands, and the holder keeps no guard it does not earn', async () => {
    await seed(STRICT);
    await twin(STRICT);
    const stale = symmetricPairKey({ from: MIA, to: BOB, label: 'marriedTo' });
    const holderId = edgeIdFor(MIA, BOB, 'marriedTo', undefined, 'fact');
    await door.coll(STRICT, 'edges').insertOne({ ...build.edge(STRICT, holderId, 4, { from: MIA, to: BOB, label: 'marriedTo', toKind: 'fact' }), _symmetricGuard: stale });
    const back = await DOORS['REST POST /edges'](STRICT, { from: BOB, to: MIA, label: 'marriedTo' });
    assert.equal(back.refused, false, `a phantom symmetric guard refused a legitimate write: ${back.text.slice(0, 300)}`);
    const holder = await door.coll(STRICT, 'edges').findOne({ _id: holderId }, { projection: { _symmetricGuard: 1 } });
    assert.notEqual(holder._symmetricGuard, stale, 'the phantom guard was left on its holder');
    assert.equal((await edgesIn(STRICT)).length, 2);
  });
});

describe('a patch onto a functional label counts a legacy inverse-name row as the create doors do (F2), and a swap in one batch is not refused (F3)', { skip }, () => {
  it('PATCH Mia cites Rex to { label: keeps } beside a legacy Fluffy keptBy Mia is refused, as save_edge Mia keeps Rex is', async () => {
    await seed(STRICT);
    await door.coll(STRICT, 'edges').insertOne(legacyDoc(STRICT, FLUFFY, MIA, 'keptBy'));
    const control = await DOORS['REST POST /edges'](STRICT, { from: MIA, to: REX, label: 'keeps' });
    assert.equal(control.refused, true, `premise: the create door must refuse a second keeps from Mia: ${control.text.slice(0, 200)}`);
    const other = await rest('POST', `/api/brain/spaces/${STRICT}/edges`, { from: MIA, to: REX, label: 'cites' });
    assert.equal(other.status, 201, other.text);
    const r = await rest('PATCH', `/api/brain/spaces/${STRICT}/edges/${other.body._id}`, { label: 'keeps' });
    assert.ok(r.status >= 400, `the relabel onto the functional label was accepted (${r.status}): ${r.text.slice(0, 300)}`);
    assert.deepEqual((await edgesIn(STRICT)).map(e => e.label).sort(), ['cites', 'keptBy']);
  });

  // The SPARQL Update plans its deletes before the writes' wants are loaded; a caller that loads the want first meets the other order.
  for (const order of ['the delete planned before the functional subject is loaded', 'the functional subject loaded before the delete is planned']) {
    it(`a batch that deletes the legacy Fluffy keptBy Mia and writes Mia keeps Rex plans both: the deleted row is no other edge at Mia (${order})`, async () => {
      await seed(STRICT);
      const legacy = legacyDoc(STRICT, FLUFFY, MIA, 'keptBy');
      await door.coll(STRICT, 'edges').insertOne(legacy);
      const input = { from: MIA, to: REX, label: 'keeps' };
      const view = new ReadSet(STRICT);
      await view.load({ records: { edge: [legacy._id] } });
      if (order.startsWith('the functional')) await view.load(planModule.edgeWant(STRICT, input));
      planDelete(view, 'edge', legacy._id);
      if (order.startsWith('the delete')) await view.load(planModule.edgeWant(STRICT, input));
      const planned = await planModule.planEdge(STRICT, input, view);
      assert.equal(planned.plan.op, 'insert', 'the write was not planned as the insert it is');
      assert.equal(planned.plan.doc.from, MIA);
      assert.equal(planned.plan.doc.to, REX);
    });
  }
});

describe('healing and thinning a guard touch only the guard that is stale (S1, S2)', { skip }, () => {
  it('S1: healing a phantom functional guard keeps the holder\'s live symmetric guard', async () => {
    await seed(STRICT);
    const pair = symmetricPairKey({ from: MIA, to: BOB, label: 'bff' });
    const holderId = edgeIdFor(MIA, BOB, 'bff');
    // The holder's functional guard names Rex's subject, not its own (a phantom); its symmetric guard is its own.
    await door.coll(STRICT, 'edges').insertOne({ ...build.edge(STRICT, holderId, 4, { from: MIA, to: BOB, label: 'bff' }), _functionalGuard: functionalSubjectKey(REX, 'bff'), _symmetricGuard: pair });
    await upsertEdge(STRICT, REX, FLUFFY, 'bff');
    const holder = await door.coll(STRICT, 'edges').findOne({ _id: holderId }, { projection: { _functionalGuard: 1, _symmetricGuard: 1 } });
    assert.equal(holder._functionalGuard, undefined, 'the phantom functional guard was not cleared');
    assert.equal(holder._symmetricGuard, pair, 'healing the functional guard dropped the live symmetric guard');
  });

  it('S2: the guard index build thins duplicate symmetric guards, completes, and the index stands', async () => {
    await seed(STRICT);
    const edges = door.coll(STRICT, 'edges');
    await edges.dropIndex('_symmetricGuard_1').catch(() => {});
    const pair = symmetricPairKey({ from: MIA, to: BOB, label: 'marriedTo' });
    // The two directions of one relationship, both stamped (an insert race before the index existed).
    await edges.insertMany([
      { ...build.edge(STRICT, edgeIdFor(MIA, BOB, 'marriedTo'), 4, { from: MIA, to: BOB, label: 'marriedTo' }), _symmetricGuard: pair },
      { ...build.edge(STRICT, edgeIdFor(BOB, MIA, 'marriedTo'), 4, { from: BOB, to: MIA, label: 'marriedTo' }), _symmetricGuard: pair },
    ]);
    await ensureEdgeGuardIndex(STRICT);
    const holders = (await edges.find({ _symmetricGuard: pair }).toArray()).map(e => e._id);
    assert.equal(holders.length, 1, `the duplicate symmetric guards were left in place: ${JSON.stringify(holders)}`);
    assert.ok((await edges.indexes()).some(ix => ix.key._symmetricGuard === 1 && ix.unique === true), 'the symmetric guard index was not built');
  });
});
