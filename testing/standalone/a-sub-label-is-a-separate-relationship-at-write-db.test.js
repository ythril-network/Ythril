/**
 * A sub-label is a separate relationship at write: `Mia owns Fluffy` and `Mia relatedTo Fluffy` are two stored edges, a write of the one is no
 * duplicate of the other, and a functional label's guard counts its own label only (Q-778, bundle-278; design g; the owner's rule of D-75: one
 * stored edge per relationship, and a sub-label is a different one).
 *
 * ## What it prevents
 *
 * The write side finds "the stored edge this write lands on" through `spellingsOf`: the label, a symmetric label's reverse, an inverse name's turned
 * row. That is the identity of ONE relationship. A label hierarchy is read at traversal and at SPARQL, and a hierarchy that leaked into that
 * identity would make a write of `relatedTo` find the `owns` edge as its duplicate: the write converges on it, the broader statement is never
 * stored, and a later removal of `owns` leaves the pair with no `relatedTo` at all. Likewise a functional sub-label's guard would count the
 * parent's edges against it.
 *
 * ## What holds
 *
 * - The precondition, read from the space's own readings (not assumed): `relatedTo` reads `owns` and `owns` is read under `relatedTo`.
 * - `relatedTo` written between two records that hold an `owns` edge (the broader first, the narrower first, and on every door: the function, MCP
 *   `save_edge` and REST) is stored under its own id, as its own edge; the `owns` edge is untouched.
 * - A `functional` sub-label under a plain parent: the guard of `manager` counts `manager` edges only, so any number of `partner` edges from the same
 *   subject are stored, carry no marker, and a second `manager` is still refused.
 *
 * ## Seen red
 *
 * Expected on 3794ee33b: every case starts from the precondition, which is the missing behaviour (`readingOf` is not on the readings), so each is red
 * for it; the write assertions after it pin what must not change (they hold on 3794ee33b, where nothing reads the hierarchy, and must hold after).
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/a-sub-label-is-a-separate-relationship-at-write-db.test.js
 * (requires a prior `npm run build` in schema/ and server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openPushDoor, build } from './_push-door.mjs';
import { listenApp } from '../_shared/in-process-app.mjs';
import { CAPABILITIES } from './_capability-map.mjs';

const skip = await mongoSkipReason();

const SUITE = 'sublabelwrite';
const STRICT = 'sl-strict';
const GUARD = '_functionalGuard';

const MIA = 'eeeeeeee-0000-4000-8000-00000000a1a1';
const FLUFFY = 'eeeeeeee-0000-4000-8000-0000000f1f1f';
const REX = 'eeeeeeee-0000-4000-8000-00000000e4e4';
const BOB = 'eeeeeeee-0000-4000-8000-00000000b0b0';
const CY = 'eeeeeeee-0000-4000-8000-00000000c0c0';
const DAN = 'eeeeeeee-0000-4000-8000-00000000d0d0';
const NAMES = { [MIA]: 'Mia', [FLUFFY]: 'Fluffy', [REX]: 'Rex', [BOB]: 'Bob', [CY]: 'Cy', [DAN]: 'Dan' };

const typeSchemas = () => ({
  entity: { Person: {}, Pet: {} },
  edge: {
    relatedTo: {},
    owns: { subLabelOf: ['relatedTo'] },
    partner: {},
    manager: { functional: true, subLabelOf: ['partner'] },
  },
});

let door, server, base, adminKey, callTool, ADMIN, upsertEdge, edgeIdFor, functionalSubjectKey, labelReadingsOfSpace;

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
  ({ labelReadingsOfSpace } = await import('../../server/dist/spaces/schema-stamp.js'));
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
    build.entity(STRICT, CY, 3, { name: 'Cy', type: 'Person' }),
    build.entity(STRICT, DAN, 3, { name: 'Dan', type: 'Person' }),
    build.entity(STRICT, FLUFFY, 3, { name: 'Fluffy', type: 'Pet' }),
    build.entity(STRICT, REX, 3, { name: 'Rex', type: 'Pet' }),
  ]);
  // Every case starts from the precondition, so none of them can pass on a space whose hierarchy nothing reads: the write rows would then pin
  // "separate" for labels that are not related at all.
  const readings = labelReadingsOfSpace(STRICT);
  assert.deepEqual(readings.readingOf?.('relatedTo'), ['owns', 'relatedTo'], 'the readings of the space do not read the sub-label under its parent');
  assert.deepEqual(readings.superOf?.('owns'), ['relatedTo']);
  assert.deepEqual(readings.readingOf?.('partner'), ['manager', 'partner']);
  assert.deepEqual(readings.superOf?.('manager'), ['partner']);
}

/** Every edge stored: `from label to`, with its id and marker, sorted. */
async function stored() {
  const rows = await door.coll(STRICT, 'edges').find({}).toArray();
  return rows.map(e => ({ text: `${NAMES[e.from] ?? e.from} ${e.label} ${NAMES[e.to] ?? e.to}`, _id: e._id, seq: e.seq, marker: e[GUARD] })).sort((a, b) => a.text.localeCompare(b.text));
}
const texts = (rows) => rows.map(r => r.text);

const routeOfSaveEdge = () => {
  const row = CAPABILITIES.find(([, t]) => t === 'save_edge');
  assert.ok(row, 'no capability row names save_edge');
  const [method, route] = row[2].split(' ');
  return { method, route: route.replace(':spaceId', STRICT) };
};

/** The doors that create an edge: the function, the MCP tool, the REST route. Each answers whether the write was accepted. */
const DOORS = [
  ['upsertEdge', async (from, to, label) => { try { await upsertEdge(STRICT, from, to, label); return { ok: true, text: '' }; } catch (e) { return { ok: false, text: String(e?.message ?? e) }; } }],
  ['MCP save_edge', async (from, to, label) => {
    const caller = { rights: ADMIN, ip: '127.0.0.1', authMethod: 'pat', oidcSubject: null, transport: 'mcp', tokenId: 't', tokenLabel: 't' };
    const out = await callTool({ name: 'save_edge', args: { space: STRICT, from, to, label }, caller });
    return { ok: out.result.isError !== true, text: JSON.stringify(out.result) };
  }],
  ['REST save_edge', async (from, to, label) => {
    const { method, route } = routeOfSaveEdge();
    const r = await fetch(`${base}${route}`, { method, headers: { Authorization: `Bearer ${adminKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ from, to, label }) });
    const text = await r.text();
    return { ok: r.status < 400, text: `${r.status} ${text}` };
  }],
];

describe('a sub-label is a separate relationship at write', { skip }, () => {
  it('the precondition: the space reads its hierarchy (relatedTo reads owns; owns is read under relatedTo; partner reads manager)', async () => {
    await seed();
  });

  for (const [name, send] of DOORS) {
    it(`${name}: relatedTo between two records that hold an owns edge is no duplicate and is stored as its own edge, the owns edge untouched`, async () => {
      await seed();
      await upsertEdge(STRICT, MIA, FLUFFY, 'owns');
      const [owns] = await stored();
      const r = await send(MIA, FLUFFY, 'relatedTo');
      assert.ok(r.ok, `the write of the broader label was refused: ${r.text.slice(0, 400)}`);
      const rows = await stored();
      assert.deepEqual(texts(rows), ['Mia owns Fluffy', 'Mia relatedTo Fluffy'], 'the write of relatedTo converged on the owns edge, or stored it as another');
      const own = rows.find(x => x.text === 'Mia owns Fluffy');
      const broad = rows.find(x => x.text === 'Mia relatedTo Fluffy');
      assert.equal(own._id, owns._id, 'the owns edge was re-keyed');
      assert.equal(own.seq, owns.seq, 'the owns edge was written again');
      assert.equal(broad._id, edgeIdFor(MIA, FLUFFY, 'relatedTo'), 'the relatedTo edge is not stored under its own derived id');
      assert.notEqual(broad._id, own._id);
    });

    it(`${name}: owns between two records that hold a relatedTo edge is stored as its own edge, the relatedTo edge untouched`, async () => {
      await seed();
      await upsertEdge(STRICT, MIA, REX, 'relatedTo');
      const [broadBefore] = await stored();
      const r = await send(MIA, REX, 'owns');
      assert.ok(r.ok, `the write of the narrower label was refused: ${r.text.slice(0, 400)}`);
      const rows = await stored();
      assert.deepEqual(texts(rows), ['Mia owns Rex', 'Mia relatedTo Rex']);
      const broad = rows.find(x => x.text === 'Mia relatedTo Rex');
      assert.equal(broad._id, broadBefore._id, 'the relatedTo edge was re-keyed');
      assert.equal(broad.seq, broadBefore.seq, 'the relatedTo edge was written again');
    });
  }

  it('a functional sub-label under a plain parent: the guard counts manager edges only, partner edges are stored, carry no marker, and a second manager is refused', async () => {
    await seed();
    await upsertEdge(STRICT, MIA, BOB, 'manager');
    await upsertEdge(STRICT, MIA, CY, 'partner');
    await upsertEdge(STRICT, MIA, DAN, 'partner');
    let refusal;
    try { await upsertEdge(STRICT, MIA, CY, 'manager'); } catch (e) { refusal = e; }
    assert.ok(refusal, 'a second manager for Mia was stored');
    const rows = await stored();
    assert.deepEqual(texts(rows), ['Mia manager Bob', 'Mia partner Cy', 'Mia partner Dan']);
    assert.equal(rows.find(r => r.text === 'Mia manager Bob').marker, functionalSubjectKey(MIA, 'manager'), 'the manager edge does not carry the guard of (Mia, manager)');
    assert.deepEqual(rows.filter(r => r.text.includes(' partner ')).map(r => r.marker), [undefined, undefined], 'a partner edge carries a functional marker');
  });

  it('a functional sub-label is not blocked by its parent\'s edges: manager is stored beside partner edges of the same subject and the same far end', async () => {
    await seed();
    await upsertEdge(STRICT, MIA, BOB, 'partner');
    await upsertEdge(STRICT, MIA, CY, 'partner');
    await upsertEdge(STRICT, MIA, BOB, 'manager');
    const rows = await stored();
    assert.deepEqual(texts(rows), ['Mia manager Bob', 'Mia partner Bob', 'Mia partner Cy']);
    assert.equal(rows.find(r => r.text === 'Mia manager Bob').marker, functionalSubjectKey(MIA, 'manager'));
  });
});
