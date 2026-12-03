/**
 * An edge written under an inverse name is stored as the ONE declared edge, and a symmetric reverse write lands on the edge already
 * stored (Q-767, D-75 row A3; bundle-274 design "Q-767 (A3)", re-anchored in design-rebased.md).
 *
 * ## The rule
 *
 * Owner, D-75: one stored edge per relationship. `owns` declares `inverseOf: 'ownedBy'`, so `Fluffy ownedBy Mia` IS `Mia owns Fluffy`: every
 * door that writes an edge stores it as `Mia owns Fluffy`, under the id the declared write would have (`edgeIdFor(Mia, Fluffy, 'owns')`, the
 * end kinds swapped with the ends), and says so in its answer (`normalisedFrom`, the label and ends as they were sent). A strict space
 * refuses nothing for the inverse name: the endpoint and functional rules judge the declared edge. A symmetric label (`marriedTo`) read
 * backwards is the edge already stored, found in the same read (the reverse triplet rides the one `$or`), so it costs no extra command.
 * A sync arrival is stored as the peer sent it (my instance is my data).
 *
 * ## What each case would catch
 *
 * - every create door (REST edge create, MCP `save_edge`, REST bulk and MCP `save_bulk` top-level edges, inline `edges` on a REST entity
 *   create and on a bulk item) in strict, warn and off: the stored row is the declared triplet with the declared id, and no row carries
 *   the inverse name. A door that skips the planner's normalisation stores a second spelling of the relationship.
 * - a fact-ended edge: the end kinds swap with the ends, or the id is not the declared write's (probe-id-and-older-reader.mjs).
 * - a second inverse write onto a stored edge (REST, bulk top-level, bulk inline, inline): converges, answers 200/207 with no error row,
 *   never "was not among the edges its era was read for" (the fourth planner entry, `meantEdgesFor`, normalising too).
 * - the relabel (REST PATCH) onto the inverse name, for an edge this instance wrote (re-keyed onto the declared id) and for a
 *   peer-authored one (rewritten in place, ends and label swapped in the same write).
 * - endpoints judged on the declared edge: `Fluffy ownedBy Mia` (Pet to Person sent, Person to Pet declared) passes `owns`'s endpoints,
 *   `Mia ownedBy Fluffy` is refused in strict.
 * - functional: under a functional `keeps`, a `keptBy` naming the same keeper is counted against that keeper, sequentially (refused)
 *   and concurrently (at most one lands).
 * - symmetric: a reverse write lands on the stored edge with the same command count as the same-direction write; two directions in one
 *   bulk body store one edge (U9).
 * - the answers: `normalisedFrom` on the REST create, on the bulk `normalised` rows, and on the inline answer of `applyConnections`.
 * - a sync arrival under the inverse name is stored as sent (green on the base by design: it pins that the normalisation stays off sync).
 *
 * Not here: RDF import and SPARQL update (they reach `planEdge`, which the identity-site gate pins as `planner`), the MCP tool answer's
 * `normalisedFrom` (S5's file), the record doors' own answers of the inline `normalisedFrom` (outside this slice's files; the answer of
 * `applyConnections` is asserted instead), and an edge with a unit era (the converge rows already fail when `meantEdgesFor` does not
 * normalise: it throws for any stored edge it was not made for, era or none).
 *
 * ## Seen red at 93b28802d
 *
 * Every row but the sync arrival: the unchanged planner stores `Fluffy ownedBy Mia` under the label `ownedBy` (a second identity), so each
 * door's store holds the inverse row and no declared one; the reverse symmetric write mints a second edge; the PATCH stores `ownedBy`;
 * the answers carry no `normalisedFrom`; the endpoint and functional refusals do not fire (the inverse name declares no rule).
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/an-edge-written-under-an-inverse-name-is-the-declared-edge-db.test.js
 * (requires a prior `npm run build` in schema/ and server/)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openPushDoor, build } from './_push-door.mjs';
import { listenApp } from '../_shared/in-process-app.mjs';

const skip = await mongoSkipReason();

const SUITE = 'inversewrite';
const STRICT = 'iw-strict';
const WARN = 'iw-warn';
const OFF = 'iw-off';
const MODES = { [STRICT]: 'strict', [WARN]: 'warn', [OFF]: 'off' };
const SPACES = Object.keys(MODES);

const MIA = 'dddddddd-0000-4000-8000-00000000a1a1';
const BOB = 'dddddddd-0000-4000-8000-00000000b0b0';
const FLUFFY = 'dddddddd-0000-4000-8000-0000000f1f1f';
const REX = 'dddddddd-0000-4000-8000-00000000e4e4';
const NOTE = 'dddddddd-0000-4000-8000-0000000fac71';

/** The schema every space declares: `owns` with an inverse name and endpoints, `keeps` functional with one, `cites` with one, `marriedTo` symmetric. */
const typeSchemas = () => ({
  entity: { Person: {}, Pet: {} },
  fact: { note: {} },
  edge: {
    owns: { inverseOf: 'ownedBy', endpoints: { from: ['Person'], to: ['Pet'] } },
    keeps: { inverseOf: 'keptBy', functional: true },
    cites: { inverseOf: 'citedBy' },
    marriedTo: { symmetric: true },
  },
});

let door, server, base, adminKey, callTool, ADMIN, edgeIdFor, upsertEdge, applyConnections, authorRef;

before(async () => {
  if (skip) return;
  door = await openPushDoor({
    suite: SUITE, monitorCommands: true,
    spaces: SPACES.map(id => ({ id, label: id, folders: [], completeLinkage: true,
      meta: { suppressEmbeddings: true, validationMode: MODES[id], typeSchemas: typeSchemas() } })),
  });
  ({ callTool } = await import('../../server/dist/mcp/call-tool.js'));
  const { SPACE_AREAS } = await import('../../server/dist/config/rights-shape.js');
  ADMIN = { instanceAdmin: true, createSpaces: true, perSpace: {}, floor: Object.fromEntries(SPACE_AREAS.map(a => [a, 'admin'])) };
  adminKey = (await (await import('../../server/dist/auth/tokens.js')).createToken({ name: 'admin', admin: true })).plaintext;
  ({ edgeIdFor } = await import('../../server/dist/brain/edge-id.js'));
  ({ upsertEdge } = await import('../../server/dist/brain/edges.js'));
  ({ applyConnections } = await import('../../server/dist/brain/write-connections.js'));
  ({ authorRef } = await import('../../server/dist/config/author.js'));
  server = await listenApp();
  base = server.url;
});

after(async () => {
  await server?.close();
  await door?.close();
});

/** Empty the space and store the four entities and the fact every case names. */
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

/** Every edge stored in the space, as `{ _id, from, to, label, fromKind?, toKind? }`, sorted by id: identities, never a count. */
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

/** A bulk answer's verdict: refused when any error row is not a `schema_warning:` (a warn space reports, it does not refuse). */
const bulkRefusal = (body) => (Array.isArray(body?.errors) ? body.errors : []).filter(e => !String(e.reason).startsWith('schema_warning'));

/**
 * Every door that creates an edge, each `(space, edge) => { refused, normalisedFrom, text }` where `edge` is `{ from, to, label, toKind? }`.
 * `normalisedFrom` is what the door's answer says, or the string 'not-asserted' where that answer is another slice's (the MCP tool's).
 * An inline door writes the edge from a NEW record when `from` is the placeholder `NEW`, or from a stored one by its id.
 */
const DOORS = {
  'REST POST /edges': async (space, e) => {
    const r = await rest('POST', `/api/brain/spaces/${space}/edges`, e);
    return { refused: r.status >= 400, normalisedFrom: r.body?.normalisedFrom, text: r.text };
  },
  'MCP save_edge': async (space, e) => {
    const r = await mcp('save_edge', { space, ...e });
    return { refused: r.isError || r.status >= 400, normalisedFrom: 'not-asserted', text: r.text };
  },
  'REST POST /bulk (edges)': async (space, e) => {
    const r = await rest('POST', `/api/brain/spaces/${space}/bulk`, { edges: [e] });
    const bad = bulkRefusal(r.body);
    return { refused: r.status >= 400 || bad.length > 0, normalisedFrom: r.body?.normalised?.find(n => n.type === 'edge' && n.index === 0)?.normalisedFrom, text: r.text };
  },
  'MCP save_bulk (edges)': async (space, e) => {
    const r = await mcp('save_bulk', { space, edges: [e] });
    const bad = bulkRefusal(r.body);
    return { refused: r.isError || bad.length > 0, normalisedFrom: r.body?.normalised?.find(n => n.type === 'edge' && n.index === 0)?.normalisedFrom, text: r.text };
  },
  'REST POST /bulk (an entity item\'s inline edges)': async (space, e) => {
    const { item, from } = inlineItem(space, e);
    const r = await rest('POST', `/api/brain/spaces/${space}/bulk`, { entities: [item] });
    const bad = bulkRefusal(r.body);
    const row = r.body?.normalised?.find(n => n.type === 'entity' && n.index === 0 && n.edge === 0);
    return { refused: r.status >= 400 || bad.length > 0, normalisedFrom: row?.normalisedFrom, text: r.text, from };
  },
  'REST POST /entities (inline edges)': async (space, e) => {
    const { item, from } = inlineItem(space, e);
    const r = await rest('POST', `/api/brain/spaces/${space}/entities`, item);
    // The record door's own answer is outside this slice; the inline answer is asserted on `applyConnections` below.
    return { refused: r.status >= 400, normalisedFrom: 'not-asserted', text: r.text, from };
  },
};

/** The entity body an inline door sends: `e.from` addresses a stored entity by id; its own name and type are the stored ones. */
function inlineItem(space, e) {
  const stored = { [MIA]: ['Mia', 'Person'], [BOB]: ['Bob', 'Person'], [FLUFFY]: ['Fluffy', 'Pet'], [REX]: ['Rex', 'Pet'] }[e.from];
  if (!stored) throw new Error(`inline fixture: ${e.from} is not a seeded entity`);
  return { from: e.from, item: { id: e.from, name: stored[0], type: stored[1], edges: [{ to: e.to, label: e.label, ...(e.toKind ? { toKind: e.toKind } : {}) }] } };
}

/** The declared edge's identity, as a stored row is read back. */
const declared = (from, to, label, fromKind, toKind) => ({
  _id: edgeIdFor(from, to, label, fromKind, toKind), from, to, label, ...(fromKind ? { fromKind } : {}), ...(toKind ? { toKind } : {}),
});

describe('every door stores an inverse write as the declared edge, in every validation mode', { skip }, () => {
  for (const [name, write] of Object.entries(DOORS)) {
    for (const space of SPACES) {
      it(`${name} — ${MODES[space]}: Fluffy ownedBy Mia is stored as Mia owns Fluffy, with its id`, async () => {
        await seed(space);
        const a = await write(space, { from: FLUFFY, to: MIA, label: 'ownedBy' });
        assert.equal(a.refused, false, `refused: ${a.text.slice(0, 400)}`);
        assert.deepEqual(await edgesIn(space), [declared(MIA, FLUFFY, 'owns')]);
        if (a.normalisedFrom !== 'not-asserted') {
          assert.deepEqual(a.normalisedFrom, { label: 'ownedBy', from: FLUFFY, to: MIA }, `the answer does not say what was normalised: ${a.text.slice(0, 400)}`);
        }
      });
    }
  }

  it('a fact-ended edge swaps its end kinds with its ends: Mia citedBy the note is the note cites Mia, under that id', async () => {
    await seed(STRICT);
    const a = await DOORS['REST POST /edges'](STRICT, { from: MIA, to: NOTE, toKind: 'fact', label: 'citedBy' });
    assert.equal(a.refused, false, a.text);
    assert.deepEqual(await edgesIn(STRICT), [declared(NOTE, MIA, 'cites', 'fact', undefined)]);
  });
});

describe('a second inverse write converges onto the stored edge', { skip }, () => {
  for (const name of ['REST POST /edges', 'REST POST /bulk (edges)', 'REST POST /bulk (an entity item\'s inline edges)', 'REST POST /entities (inline edges)']) {
    it(`${name}: Mia owns Fluffy is stored; Fluffy ownedBy Mia lands on it and is accepted`, async () => {
      await seed(STRICT);
      const first = await DOORS['REST POST /edges'](STRICT, { from: MIA, to: FLUFFY, label: 'owns' });
      assert.equal(first.refused, false, first.text);
      const again = await DOORS[name](STRICT, { from: FLUFFY, to: MIA, label: 'ownedBy' });
      assert.equal(again.refused, false, `refused (an era read for the raw triplet answers 500): ${again.text.slice(0, 400)}`);
      assert.doesNotMatch(again.text, /was not among the edges its era was read for/);
      assert.deepEqual(await edgesIn(STRICT), [declared(MIA, FLUFFY, 'owns')]);
    });
  }
});

describe('a relabel onto the inverse name swaps the ends', { skip }, () => {
  it('an edge this instance wrote is re-keyed onto the declared id', async () => {
    await seed(STRICT);
    const made = await rest('POST', `/api/brain/spaces/${STRICT}/edges`, { from: MIA, to: BOB, label: 'keeps' });
    assert.equal(made.status, 201, made.text);
    const r = await rest('PATCH', `/api/brain/spaces/${STRICT}/edges/${made.body._id}`, { label: 'keptBy' });
    assert.ok(r.status < 300, r.text);
    // `Mia keptBy Bob` is `Bob keeps Mia`.
    assert.deepEqual(await edgesIn(STRICT), [declared(BOB, MIA, 'keeps')]);
  });

  it('a peer-authored edge is rewritten in place, ends, kinds and label in one write', async () => {
    await seed(STRICT);
    const id = edgeIdFor(MIA, NOTE, 'cites', undefined, 'fact');
    await door.coll(STRICT, 'edges').insertOne(build.edge(STRICT, id, 4, { from: MIA, to: NOTE, toKind: 'fact', label: 'cites' }));
    const r = await rest('PATCH', `/api/brain/spaces/${STRICT}/edges/${id}`, { label: 'citedBy' });
    assert.ok(r.status < 300, r.text);
    assert.deepEqual(await edgesIn(STRICT), [{ _id: id, from: NOTE, to: MIA, label: 'cites', fromKind: 'fact' }]);
  });
});

describe('the endpoint and functional rules judge the declared edge', { skip }, () => {
  it('endpoints: Fluffy ownedBy Mia passes owns (Person to Pet); Mia ownedBy Fluffy is refused in strict', async () => {
    await seed(STRICT);
    const fits = await DOORS['REST POST /edges'](STRICT, { from: FLUFFY, to: MIA, label: 'ownedBy' });
    assert.equal(fits.refused, false, fits.text);
    const wrong = await DOORS['REST POST /edges'](STRICT, { from: MIA, to: FLUFFY, label: 'ownedBy' });
    assert.equal(wrong.refused, true, `Pet owns Person was stored: ${wrong.text.slice(0, 300)}`);
    assert.deepEqual(await edgesIn(STRICT), [declared(MIA, FLUFFY, 'owns')]);
  });

  it('functional, sequential: Mia keeps Fluffy stored, Rex keptBy Mia is refused against Mia', async () => {
    await seed(STRICT);
    const first = await DOORS['REST POST /edges'](STRICT, { from: MIA, to: FLUFFY, label: 'keeps' });
    assert.equal(first.refused, false, first.text);
    const second = await DOORS['REST POST /edges'](STRICT, { from: REX, to: MIA, label: 'keptBy' });
    assert.equal(second.refused, true, `a second edge under the functional label was stored: ${second.text.slice(0, 300)}`);
    assert.deepEqual(await edgesIn(STRICT), [declared(MIA, FLUFFY, 'keeps')]);
  });

  it('functional, concurrent: of Fluffy keptBy Mia and Rex keptBy Mia, at most one lands', async () => {
    await seed(STRICT);
    await Promise.allSettled([
      upsertEdge(STRICT, FLUFFY, MIA, 'keptBy'),
      upsertEdge(STRICT, REX, MIA, 'keptBy'),
    ]);
    const stored = await edgesIn(STRICT);
    assert.equal(stored.length, 1, `stored: ${JSON.stringify(stored)}`);
    assert.ok([declared(MIA, FLUFFY, 'keeps'), declared(MIA, REX, 'keeps')].some(d => JSON.stringify(d) === JSON.stringify(stored[0])),
      `the one stored edge is not a declared keeps from Mia: ${JSON.stringify(stored[0])}`);
  });
});

describe('a symmetric reverse write lands on the stored edge', { skip }, () => {
  it('Bob marriedTo Mia lands on Mia marriedTo Bob, with the commands of a same-direction write', async () => {
    await seed(STRICT);
    await upsertEdge(STRICT, MIA, BOB, 'marriedTo');
    const same = await door.commandsDuring(() => upsertEdge(STRICT, MIA, BOB, 'marriedTo', undefined, undefined, 'same'));
    const reverse = await door.commandsDuring(() => upsertEdge(STRICT, BOB, MIA, 'marriedTo', undefined, undefined, 'reverse'));
    assert.deepEqual(await edgesIn(STRICT), [declared(MIA, BOB, 'marriedTo')]);
    const finds = (cs) => cs.filter(c => c.startsWith('find ')).length;
    assert.equal(finds(reverse), finds(same), `the reverse write read more: same ${JSON.stringify(same)}, reverse ${JSON.stringify(reverse)}`);
    assert.equal(reverse.length, same.length, `the reverse write cost more commands: same ${JSON.stringify(same)}, reverse ${JSON.stringify(reverse)}`);
  });

  it('two directions in one bulk body store one edge (U9)', async () => {
    await seed(STRICT);
    const r = await rest('POST', `/api/brain/spaces/${STRICT}/bulk`, {
      edges: [{ from: MIA, to: BOB, label: 'marriedTo' }, { from: BOB, to: MIA, label: 'marriedTo', description: 'reverse' }],
    });
    assert.deepEqual(bulkRefusal(r.body), [], r.text);
    assert.deepEqual(await edgesIn(STRICT), [declared(MIA, BOB, 'marriedTo')]);
    const row = r.body?.normalised?.find(n => n.type === 'edge' && n.index === 1);
    assert.deepEqual(row?.normalisedFrom, { label: 'marriedTo', from: BOB, to: MIA }, r.text);
  });
});

describe('the inline answer says which edge was normalised', { skip }, () => {
  it('applyConnections answers normalisedFrom for each inline edge it stored under its declared form', async () => {
    await seed(STRICT);
    const done = await applyConnections(STRICT, FLUFFY, 'entity', { edges: [{ to: MIA, label: 'ownedBy' }, { to: BOB, label: 'marriedTo' }] }, authorRef());
    assert.deepEqual(done.normalised, [{ edge: 0, normalisedFrom: { label: 'ownedBy', from: FLUFFY, to: MIA } }]);
    assert.deepEqual(await edgesIn(STRICT), [declared(MIA, FLUFFY, 'owns'), declared(FLUFFY, BOB, 'marriedTo')]
      .sort((a, b) => (a._id < b._id ? -1 : 1)));
  });
});

describe('a sync arrival is stored as the peer sent it', { skip }, () => {
  it('an edge arriving under the inverse name keeps its label and ends', async () => {
    await seed(STRICT);
    const id = edgeIdFor(FLUFFY, MIA, 'ownedBy');
    const r = await door.push('/edges', build.edge(STRICT, id, 5, { from: FLUFFY, to: MIA, label: 'ownedBy' }), { spaceId: STRICT });
    assert.ok(r.code < 300, JSON.stringify(r.body));
    assert.deepEqual(await edgesIn(STRICT), [{ _id: id, from: FLUFFY, to: MIA, label: 'ownedBy' }]);
  });
});
