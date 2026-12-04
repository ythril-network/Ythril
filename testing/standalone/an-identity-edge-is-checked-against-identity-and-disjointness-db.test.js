/**
 * With RDF on, an identity edge is checked against the identity edges and the types already held (Q-774, D-75 row C2).
 *
 * ## The rule
 *
 * `sameAs` says two records are one thing, `differentFrom` that they are not (OWL 2 SameIndividual, DifferentIndividuals), and a type's
 * `disjointWith` that nothing is both (DisjointClasses). A space holding `A sameAs B` and `A differentFrom B`, or calling an Employee the same
 * as a Company its schema declares disjoint, is inconsistent for every reasoner reading it. So, in a space with RDF on:
 *
 * - `sameAs A-B` is refused (`identity_disjoint_types`) when a typed member of A's `sameAs` class and one of B's are of disjoint types (through
 *   the type closure: a subtype, an untyped member between them), and (`identity_contradiction`) when a `differentFrom` edge spans the classes;
 * - `differentFrom A-B` is refused (`identity_contradiction`) when a `sameAs` chain joins A and B;
 * - the check is ONE joint bounded walk from both ends (depth 3, 200 documents), so a chain of up to 6 hops is found; past the bound the write
 *   passes with `identity_not_checked`, which never refuses (U-3: for `differentFrom` only when neither class completes; a lone record beside
 *   a long class is certainly not joined);
 * - the same check on every door: a single write, a bulk's own planned identity edges (refused at the second item), the dry run, an arrival
 *   (recorded, never refused) and `graph_merge` (a merge says the two records are one);
 * - warn reports and stores, off says nothing, RDF off has no identity labels at all;
 * - the walk reads through `frontierEdgeQuery`, so a fork row is never a class member; and it costs at most 3 hop finds plus 2 reads (the
 *   `differentFrom` edges and the members' types), and nothing for any other label.
 *
 * Assertions are on the codes and params each row carries and on the stored edges, never on a count alone.
 *
 * ## Seen red at 179a8fbff
 *
 * Every refusal row: nothing checks an identity edge, so each is stored and no row names an identity code; the command-count rows: there is
 * no `identityWant` in identity-checks.js (the module does not exist).
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/an-identity-edge-is-checked-against-identity-and-disjointness-db.test.js
 * (requires a prior `npm run build` in schema/ and server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openPushDoor, build } from './_push-door.mjs';
import { bare } from './_bare.mjs';

const skip = await mongoSkipReason();

const SUITE = 'identitycheck';
const STRICT = 'id-strict';
const WARN = 'id-warn';
const OFF = 'id-off';
const PLAIN = 'id-rdf-off';
const BASE = 'https://ythril.test/ld/';
const rdf = (id) => ({ enabled: true, base: `${BASE}${id}/`, vocab: `${BASE}${id}/vocab/`, baseEpoch: 0 });

/**
 * Employee is a Person; a Person is never a Company. `likes` is a plain label. With RDF off a space declares no edge label (so `sameAs` and
 * `differentFrom` are plain labels an open allowlist takes) and no type relation (which RDF off refuses).
 */
const typeSchemas = (rdfOn) => (rdfOn ? {
  entity: { Person: { disjointWith: ['Company'] }, Employee: { subTypeOf: ['Person'] }, Company: {}, Thing: {} },
  edge: { likes: {} },
} : { entity: { Person: {}, Employee: {}, Company: {}, Thing: {} } });
const SPACES = [
  { id: STRICT, mode: 'strict', rdf: true }, { id: WARN, mode: 'warn', rdf: true },
  { id: OFF, mode: 'off', rdf: true }, { id: PLAIN, mode: 'strict', rdf: false },
];

const id = (n) => `eeeeeeee-0000-4000-8000-${String(n).padStart(12, '0')}`;
const P1 = id(1); const E1 = id(2); const K1 = id(3); const U1 = id(4); const Z = id(5); const H = id(6); const X = id(7); const C = id(8);
/** A chain A[0] sameAs A[1] sameAs ... (untyped records). */
const A = Array.from({ length: 9 }, (_, i) => id(100 + i));

let door, callTool, ADMIN, edgeIdFor, upsertEdge, bulkWrite;

before(async () => {
  if (skip) return;
  door = await openPushDoor({
    suite: SUITE, monitorCommands: true,
    spaces: SPACES.map(s => ({ id: s.id, label: s.id, folders: [], meta: {
      suppressEmbeddings: true, validationMode: s.mode, typeSchemas: typeSchemas(s.rdf), ...(s.rdf ? { rdf: rdf(s.id) } : {}),
    } })),
  });
  ({ callTool } = await import('../../server/dist/mcp/call-tool.js'));
  const { SPACE_AREAS } = await import('../../server/dist/config/rights-shape.js');
  ADMIN = { instanceAdmin: true, createSpaces: true, perSpace: {}, floor: Object.fromEntries(SPACE_AREAS.map(a => [a, 'admin'])) };
  ({ edgeIdFor } = await import('../../server/dist/brain/edge-id.js'));
  ({ upsertEdge } = await import('../../server/dist/brain/edges.js'));
  ({ bulkWrite } = await import('../../server/dist/brain/bulk.js'));
});

after(async () => { await door?.close(); });

async function seed(space) {
  await door.wipe(space);
  await door.setCounter(space, 10);
  await door.coll(space, 'entities').insertMany([
    build.entity(space, P1, 3, { name: 'Pia', type: 'Person' }),
    build.entity(space, E1, 3, { name: 'Emil', type: 'Employee' }),
    build.entity(space, K1, 3, { name: 'Konzern', type: 'Company' }),
    bare(build.entity(space, U1, 3, { name: 'Unknown', type: undefined })),
    build.entity(space, Z, 3, { name: 'Zed', type: 'Thing' }),
    build.entity(space, H, 3, { name: 'Hub', type: 'Thing' }),
    build.entity(space, X, 3, { name: 'Xavier', type: 'Thing' }),
    build.entity(space, C, 3, { name: 'Carla', type: 'Thing' }),
    ...A.map((a, i) => build.entity(space, a, 3, { name: `A${i}`, type: 'Thing' })),
  ]);
}

/** Store identity edges directly (as a peer or a restore would have), each `[from, label, to]`. */
async function stored(space, ...edges) {
  await door.coll(space, 'edges').insertMany(edges.map(([from, label, to, extra = {}]) =>
    build.edge(space, edgeIdFor(from, to, label), 4, { from, to, label, ...extra })));
}
/** A `sameAs` chain over `nodes`, stored. */
const chain = (space, nodes) => stored(space, ...nodes.slice(1).map((n, i) => [nodes[i], 'sameAs', n]));

async function mcp(name, args) {
  const caller = { rights: ADMIN, ip: '127.0.0.1', authMethod: 'pat', oidcSubject: null, transport: 'mcp', tokenId: 't', tokenLabel: 't' };
  const out = await callTool({ name, args, caller });
  const text = (out.result.content ?? []).map(c => c.text ?? '').join('\n');
  return { status: out.status, body: out.result.structuredContent ?? {}, text, isError: out.result.isError === true };
}

const rowsOf = (err) => [...(err?.check?.refusing ?? []), ...(err?.check?.introduced ?? [])];
const identityRows = (rows) => rows.filter(v => String(v.code).startsWith('identity_'));
/** Write and answer the identity rows of the refusal it threw (`[]` when it was stored, or refused for no identity row). */
async function refusedWith(write) {
  // A row is in `refusing` and in `introduced` both: each row once.
  try { await write(); return []; } catch (err) {
    return [...new Map(identityRows(rowsOf(err)).map(v => [JSON.stringify([v.code, v.params]), { code: v.code, params: v.params }])).values()];
  }
}
const hasEdge = async (space, from, label, to) => (await door.coll(space, 'edges').countDocuments({
  $or: [{ from, to, label }, { from: to, to: from, label }] })) > 0;

describe('strict, RDF on: sameAs across disjoint types is refused, either way round', { skip }, () => {
  it('Person sameAs Company, direct', async () => {
    await seed(STRICT);
    for (const [from, to] of [[P1, K1], [K1, P1]]) {
      assert.deepEqual(await refusedWith(() => upsertEdge(STRICT, from, to, 'sameAs')),
        [{ code: 'identity_disjoint_types', params: from === P1 ? { fromType: 'Person', toType: 'Company', disjointOf: 'Person' } : { fromType: 'Company', toType: 'Person', disjointOf: 'Person' } }]);
    }
    assert.equal(await hasEdge(STRICT, P1, 'sameAs', K1), false);
  });

  it('Employee sameAs Company: disjoint through the subtype', async () => {
    await seed(STRICT);
    for (const [from, to] of [[E1, K1], [K1, E1]]) {
      const rows = await refusedWith(() => upsertEdge(STRICT, from, to, 'sameAs'));
      assert.deepEqual(rows.map(r => r.code), ['identity_disjoint_types'], `${from} sameAs ${to}: ${JSON.stringify(rows)}`);
    }
  });

  it('Employee sameAs an untyped record that is already sameAs a Company: found across the classes', async () => {
    await seed(STRICT);
    await stored(STRICT, [U1, 'sameAs', K1]);
    for (const [from, to] of [[E1, U1], [U1, E1]]) {
      const rows = await refusedWith(() => upsertEdge(STRICT, from, to, 'sameAs'));
      assert.deepEqual(rows.map(r => r.code), ['identity_disjoint_types'], `${from} sameAs ${to}: ${JSON.stringify(rows)}`);
    }
  });
});

describe('strict, RDF on: differentFrom across a sameAs chain, and sameAs across a differentFrom', { skip }, () => {
  it('differentFrom across a 3-hop chain is refused with identity_contradiction, via 3, either way round', async () => {
    await seed(STRICT);
    await chain(STRICT, A.slice(0, 4));
    for (const [from, to] of [[A[0], A[3]], [A[3], A[0]]]) {
      const rows = await refusedWith(() => upsertEdge(STRICT, from, to, 'differentFrom'));
      assert.deepEqual(rows.map(r => [r.code, r.params.label, r.params.via]), [['identity_contradiction', 'differentFrom', 3]], JSON.stringify(rows));
    }
    assert.equal(await hasEdge(STRICT, A[0], 'differentFrom', A[3]), false);
  });

  it('differentFrom across a 5-hop chain: the joint walk still meets it', async () => {
    await seed(STRICT);
    await chain(STRICT, A.slice(0, 6));
    for (const [from, to] of [[A[0], A[5]], [A[5], A[0]]]) {
      const rows = await refusedWith(() => upsertEdge(STRICT, from, to, 'differentFrom'));
      assert.deepEqual(rows.map(r => [r.code, r.params.via]), [['identity_contradiction', 5]], JSON.stringify(rows));
    }
  });

  it('sameAs where a differentFrom already spans the two classes is refused, naming that edge', async () => {
    await seed(STRICT);
    await stored(STRICT, [A[0], 'sameAs', A[1]], [A[2], 'differentFrom', A[1]]);
    for (const [from, to] of [[A[0], A[2]], [A[2], A[0]]]) {
      const rows = await refusedWith(() => upsertEdge(STRICT, from, to, 'sameAs'));
      assert.deepEqual(rows.map(r => [r.code, r.params.label, r.params.other]), [['identity_contradiction', 'sameAs', edgeIdFor(A[2], A[1], 'differentFrom')]], JSON.stringify(rows));
    }
  });

  it('a fork row is never a class member: differentFrom beside an unchosen sameAs version is stored', async () => {
    await seed(STRICT);
    await stored(STRICT, [A[0], 'sameAs', A[1], { forkOf: 'some-chosen-edge' }]);
    assert.deepEqual(await refusedWith(() => upsertEdge(STRICT, A[0], A[1], 'differentFrom')), []);
    assert.equal(await hasEdge(STRICT, A[0], 'differentFrom', A[1]), true);
  });
});

describe('strict, RDF on: past the bound the write passes with identity_not_checked', { skip }, () => {
  it('a hub of 201 sameAs edges: sameAs to it is stored, with identity_not_checked (bound documents)', async () => {
    await seed(STRICT);
    await stored(STRICT, ...Array.from({ length: 201 }, (_, i) => [H, 'sameAs', `spoke-${i}`]));
    const r = await mcp('save_edge', { space: STRICT, from: X, to: H, label: 'sameAs' });
    assert.equal(r.isError, false, r.text);
    const found = JSON.stringify(r.body) + r.text;
    assert.match(found, /identity_not_checked/, `no not-checked warning: ${found.slice(0, 400)}`);
    assert.match(found, /"bound":"documents"/, `not cut by documents: ${found.slice(0, 400)}`);
    assert.equal(await hasEdge(STRICT, X, 'sameAs', H), true);
  });

  it('differentFrom of a lone record against a 7-hop class is stored clean: the lone side completes', async () => {
    await seed(STRICT);
    await chain(STRICT, A.slice(0, 8));
    const r = await mcp('save_edge', { space: STRICT, from: Z, to: A[0], label: 'differentFrom' });
    assert.equal(r.isError, false, r.text);
    assert.doesNotMatch(JSON.stringify(r.body) + r.text, /identity_/);
    assert.equal(await hasEdge(STRICT, Z, 'differentFrom', A[0]), true);
  });
});

describe('a bulk sees its own planned identity edges', { skip }, () => {
  it('sameAs A-B then differentFrom A-B in one bulk: refused at item 2', async () => {
    await seed(STRICT);
    const res = await bulkWrite(STRICT, { edges: [{ from: A[0], to: A[1], label: 'sameAs' }, { from: A[0], to: A[1], label: 'differentFrom' }] });
    assert.deepEqual(res.errors.map(e => [e.type, e.index]), [['edge', 1]], JSON.stringify(res.errors));
    assert.match(res.errors[0].reason + JSON.stringify(res.errors[0].violation ?? {}), /identity_contradiction|differentFrom/);
    assert.deepEqual([await hasEdge(STRICT, A[0], 'sameAs', A[1]), await hasEdge(STRICT, A[0], 'differentFrom', A[1])], [true, false]);
  });
});

describe('the modes: warn reports and stores, off and RDF off say nothing', { skip }, () => {
  it('warn: differentFrom across a chain is stored and reported', async () => {
    await seed(WARN);
    await chain(WARN, A.slice(0, 3));
    const r = await mcp('save_edge', { space: WARN, from: A[0], to: A[2], label: 'differentFrom' });
    assert.equal(r.isError, false, r.text);
    assert.match(JSON.stringify(r.body) + r.text, /identity_contradiction/);
    assert.equal(await hasEdge(WARN, A[0], 'differentFrom', A[2]), true);
  });

  for (const space of [OFF, PLAIN]) {
    it(`${space}: differentFrom across a chain is stored, and nothing is said`, async () => {
      await seed(space);
      await chain(space, A.slice(0, 3));
      const r = await mcp('save_edge', { space, from: A[0], to: A[2], label: 'differentFrom' });
      assert.equal(r.isError, false, r.text);
      assert.doesNotMatch(JSON.stringify(r.body) + r.text, /identity_/);
      assert.equal(await hasEdge(space, A[0], 'differentFrom', A[2]), true);
    });
  }
});

describe('the dry run, an arrival and the merge report it', { skip }, () => {
  it('the dry run reports a stored contradiction on both edges', async () => {
    await seed(STRICT);
    await stored(STRICT, [A[0], 'sameAs', A[1]], [A[0], 'differentFrom', A[1]], [A[2], 'likes', A[3]]);
    const answer = (await mcp('schema_validate', { space: STRICT })).body;
    const found = Object.fromEntries((answer.violations ?? []).filter(v => v.collection === 'edges')
      .map(v => [v._id, identityRows(v.violations).map(r => r.code)]));
    assert.deepEqual(found, {
      [edgeIdFor(A[0], A[1], 'sameAs')]: ['identity_contradiction'], [edgeIdFor(A[0], A[1], 'differentFrom')]: ['identity_contradiction'],
    }, `the dry run: ${JSON.stringify(answer).slice(0, 500)}`);
  });

  it('an arrival is recorded, never refused', async () => {
    await seed(STRICT);
    await stored(STRICT, [A[0], 'sameAs', A[1]]);
    const recording = await import('../../server/dist/sync/arrival-recording.js');
    const docs = [build.edge(STRICT, edgeIdFor(A[0], A[1], 'differentFrom'), 4, { from: A[0], to: A[1], label: 'differentFrom' })];
    const watch = await recording.watchArrivals(STRICT, 'edges', docs, 'push');
    const recorded = watch === null ? new Map() : recording.recordedOf(watch, docs, 'push');
    assert.deepEqual(identityRows(recorded.get(docs[0]) ?? []).map(r => r.code), ['identity_contradiction']);
    const r = await door.push('/edges', docs[0], { spaceId: STRICT });
    assert.ok(r.code < 300, `an arriving contradiction was refused: ${JSON.stringify(r.body).slice(0, 300)}`);
  });

  it('graph_merge reports the contradiction a merge makes (Carla sameAs A1, and the absorbed A0 differentFrom A1)', async () => {
    await seed(STRICT);
    await stored(STRICT, [A[0], 'differentFrom', A[1]], [C, 'sameAs', A[1]]);
    const r = await mcp('graph_merge', { space: STRICT, survivorId: C, absorbedId: A[0], resolutions: [] });
    assert.match(JSON.stringify(r.body) + r.text, /identity_contradiction/, `the merge does not report it: ${r.text.slice(0, 400)}`);
  });
});

describe('the walk costs at most 3 hop finds and 2 reads, and nothing for any other label', { skip }, () => {
  const finds = (commands, space, coll) => commands.filter(c => c === `find ${space}_${coll}`).length;

  it('sameAs of a two-hop class: at most 3 hop finds plus the differentFrom read on edges, one type read on entities, nothing else', async () => {
    await seed(STRICT);
    await chain(STRICT, A.slice(0, 3));
    const { ReadSet } = await import('../../server/dist/brain/write-plan/read-set.js');
    const { identityWant } = await import('../../server/dist/brain/write-plan/identity-checks.js');
    const view = new ReadSet(STRICT);
    const commands = await door.commandsDuring(() => view.load(identityWant(STRICT, 'sameAs', A[0], X)));
    assert.ok(commands.length >= 1, 'monitoring saw nothing: every ceiling below would pass vacuously');
    assert.deepEqual({ edges: finds(commands, STRICT, 'edges') <= 4, entities: finds(commands, STRICT, 'entities') <= 1, total: commands.length <= 5 },
      { edges: true, entities: true, total: true }, commands.join(', '));
  });

  it('a class past depth 3: at most 3 hop finds and no read after them', async () => {
    await seed(STRICT);
    await chain(STRICT, A.slice(0, 8));
    const { ReadSet } = await import('../../server/dist/brain/write-plan/read-set.js');
    const { identityWant } = await import('../../server/dist/brain/write-plan/identity-checks.js');
    const commands = await door.commandsDuring(() => new ReadSet(STRICT).load(identityWant(STRICT, 'sameAs', A[0], X)));
    assert.deepEqual(commands, Array(3).fill(`find ${STRICT}_edges`));
  });

  it('any other label, or RDF off: no command at all', async () => {
    await seed(STRICT);
    const { ReadSet } = await import('../../server/dist/brain/write-plan/read-set.js');
    const { identityWant } = await import('../../server/dist/brain/write-plan/identity-checks.js');
    assert.deepEqual(await door.commandsDuring(() => new ReadSet(STRICT).load(identityWant(STRICT, 'likes', A[0], X))), []);
    assert.deepEqual(await door.commandsDuring(() => new ReadSet(PLAIN).load(identityWant(PLAIN, 'sameAs', A[0], X))), []);
  });
});
