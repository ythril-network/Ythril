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
 * ## The fix round (the C2 review's findings F1 to F6, S1, S2, T1, T3, N1), seen red at fa55c0d7a
 *
 * - F1 an edge being relabelled is never evidence against itself (a relabel between sameAs and differentFrom, REST and MCP, both ways);
 * - F2 an edge a batch deletes is not read back by the walk (a delete then a write of the other label, both ways);
 * - F3 a hub end never hides what is already known: the two ends' own types and a direct differentFrom are judged first;
 * - F4 one hub cuts only its own ask of a joint load: the ordinary item of a bulk is judged beside the hub item;
 * - F5, N1 a read set asked about an identity edge nobody loaded is a ReadSetMiss (a 409), worded for a lost race and a schema save alike;
 * - F6 the MCP text of a strict write carries the line of a check that was not made;
 * - S1 the doors that relink an edge onto a record (fork resolve, the merge's settle) warn of the identity and count rules it breaks;
 * - S2 a merge judges a relinked identity edge as it will stand after (the survivor's type, never the absorbed record's);
 * - T1 a 6-hop chain is found from both ends (a pin: green on the unchanged code), T3 the bulk row is held by its code.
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
import { eachInOwnRequest } from './_own-request.mjs';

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
  edge: { likes: {}, owns: { functional: true } },
} : { entity: { Person: {}, Employee: {}, Company: {}, Thing: {} } });
const SPACES = [
  { id: STRICT, mode: 'strict', rdf: true }, { id: WARN, mode: 'warn', rdf: true },
  { id: OFF, mode: 'off', rdf: true }, { id: PLAIN, mode: 'strict', rdf: false },
];

const id = (n) => `eeeeeeee-0000-4000-8000-${String(n).padStart(12, '0')}`;
const P1 = id(1); const E1 = id(2); const K1 = id(3); const U1 = id(4); const Z = id(5); const H = id(6); const X = id(7); const C = id(8); const P2 = id(9);
/** A chain A[0] sameAs A[1] sameAs ... (untyped records). */
const A = Array.from({ length: 9 }, (_, i) => id(100 + i));

let door, callTool, ADMIN, edgeIdFor, upsertEdge, bulkWrite, updateEdgeById, getSpaceMeta;

before(async () => {
  if (skip) return;
  door = await openPushDoor({
    suite: SUITE, monitorCommands: true,
    spaces: SPACES.map(s => ({ id: s.id, label: s.id, folders: [], meta: {
      suppressEmbeddings: true, validationMode: s.mode, typeSchemas: typeSchemas(s.rdf), ...(s.rdf ? { rdf: rdf(s.id) } : {}),
    } })),
  });
  // Each write below is called where a door calls it, so each call is one write request, as each REST request and each MCP tool call is (strict mode refuses
  // a write no request holds): the doors open it (`writeRequestMiddleware`, `mcp/router.ts`), and these functions are what the doors call.
  callTool = eachInOwnRequest((await import('../../server/dist/mcp/call-tool.js')).callTool);
  const { SPACE_AREAS } = await import('../../server/dist/config/rights-shape.js');
  ADMIN = { instanceAdmin: true, createSpaces: true, perSpace: {}, floor: Object.fromEntries(SPACE_AREAS.map(a => [a, 'admin'])) };
  ({ edgeIdFor } = await import('../../server/dist/brain/edge-id.js'));
  const edges = await import('../../server/dist/brain/edges.js');
  upsertEdge = eachInOwnRequest(edges.upsertEdge);
  updateEdgeById = eachInOwnRequest(edges.updateEdgeById);
  bulkWrite = eachInOwnRequest((await import('../../server/dist/brain/bulk.js')).bulkWrite);
  ({ getSpaceMeta } = await import('../../server/dist/spaces/schema-validation.js'));
});

after(async () => { await door?.close(); });

async function seed(space) {
  await door.wipe(space);
  await door.setCounter(space, 10);
  await door.coll(space, 'entities').insertMany([
    build.entity(space, P1, 3, { name: 'Pia', type: 'Person' }),
    build.entity(space, E1, 3, { name: 'Emil', type: 'Employee' }),
    build.entity(space, K1, 3, { name: 'Konzern', type: 'Company' }),
    build.entity(space, P2, 3, { name: 'Pam', type: 'Person' }),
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

  it('differentFrom across a 6-hop chain, the longest the joint walk meets, from both ends (T1)', async () => {
    await seed(STRICT);
    await chain(STRICT, A.slice(0, 7));
    for (const [from, to] of [[A[0], A[6]], [A[6], A[0]]]) {
      const rows = await refusedWith(() => upsertEdge(STRICT, from, to, 'differentFrom'));
      assert.deepEqual(rows.map(r => [r.code, r.params.via]), [['identity_contradiction', 6]], JSON.stringify(rows));
    }
    assert.equal(await hasEdge(STRICT, A[0], 'differentFrom', A[6]), false);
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
    // The refusal's own row, by its code: a match on the label alone (`differentFrom` is in every reason) cannot fail when the check is gone.
    assert.match(JSON.stringify(res.errors[0].violation ?? {}), /"code":"identity_contradiction"/);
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

  it('a class past depth 3: at most 3 hop finds, then only the differentFrom read at the two ends (F3), and no types read', async () => {
    await seed(STRICT);
    await chain(STRICT, A.slice(0, 8));
    const { ReadSet } = await import('../../server/dist/brain/write-plan/read-set.js');
    const { identityWant } = await import('../../server/dist/brain/write-plan/identity-checks.js');
    const commands = await door.commandsDuring(() => new ReadSet(STRICT).load(identityWant(STRICT, 'sameAs', A[0], X)));
    assert.deepEqual(commands, Array(4).fill(`find ${STRICT}_edges`));
  });

  it('any other label, or RDF off: no command at all', async () => {
    await seed(STRICT);
    const { ReadSet } = await import('../../server/dist/brain/write-plan/read-set.js');
    const { identityWant } = await import('../../server/dist/brain/write-plan/identity-checks.js');
    assert.deepEqual(await door.commandsDuring(() => new ReadSet(STRICT).load(identityWant(STRICT, 'likes', A[0], X))), []);
    assert.deepEqual(await door.commandsDuring(() => new ReadSet(PLAIN).load(identityWant(PLAIN, 'sameAs', A[0], X))), []);
  });
});

/** The codes of refusal rows, in order. */
const codesOf = (rows) => rows.map(r => r.code);

describe('F1: an edge being relabelled is never evidence against itself', { skip }, () => {
  const doors = {
    'REST PATCH (updateEdgeById)': async (space, edgeId, label) => updateEdgeById(space, edgeId, { label }),
    'MCP update_edge': async (space, edgeId, label) => {
      const r = await mcp('update_edge', { space, id: edgeId, label });
      if (r.isError) throw Object.assign(new Error(r.text), { text: r.text });
      return r;
    },
  };
  for (const [name, relabel] of Object.entries(doors)) {
    for (const [from, to] of [['sameAs', 'differentFrom'], ['differentFrom', 'sameAs']]) {
      it(`${name}: ${from} to ${to} on a lone stored edge is stored`, async () => {
        await seed(STRICT);
        await stored(STRICT, [A[0], from, A[1]]);
        await relabel(STRICT, edgeIdFor(A[0], A[1], from), to);
        assert.deepEqual([await hasEdge(STRICT, A[0], from, A[1]), await hasEdge(STRICT, A[0], to, A[1])], [false, true]);
      });
    }
  }

  it('a relabel that does contradict is still refused: likes to differentFrom across a sameAs chain', async () => {
    await seed(STRICT);
    await chain(STRICT, A.slice(0, 3));
    await stored(STRICT, [A[0], 'likes', A[2]]);
    const rows = await refusedWith(() => updateEdgeById(STRICT, edgeIdFor(A[0], A[2], 'likes'), { label: 'differentFrom' }));
    assert.deepEqual(codesOf(rows), ['identity_contradiction'], JSON.stringify(rows));
    assert.equal(await hasEdge(STRICT, A[0], 'likes', A[2]), true);
    assert.equal(await hasEdge(STRICT, A[0], 'differentFrom', A[2]), false);
  });
});

describe('F2: an identity edge deleted earlier in the same batch is not read back by the walk', { skip }, () => {
  /** Plan the delete of the stored `fromLabel` edge A0-A1, then ask the identity of the `toLabel` edge between them, as a batch does. */
  async function swapped(fromLabel, toLabel) {
    const { ReadSet } = await import('../../server/dist/brain/write-plan/read-set.js');
    const { planDelete } = await import('../../server/dist/brain/write-plan/plan-delete.js');
    const { identityWant } = await import('../../server/dist/brain/write-plan/identity-checks.js');
    await seed(STRICT);
    await stored(STRICT, [A[0], fromLabel, A[1]]);
    const view = new ReadSet(STRICT);
    const gone = edgeIdFor(A[0], A[1], fromLabel);
    await view.load({ records: { edge: [gone] } });
    planDelete(view, 'edge', gone);
    await view.load(identityWant(STRICT, toLabel, A[0], A[1]));
    return view.identityOf({ from: A[0], to: A[1], label: toLabel }, getSpaceMeta(STRICT)).map(v => v.code);
  }

  it('delete sameAs, then write differentFrom between the same two: clean', async () => {
    assert.deepEqual(await swapped('sameAs', 'differentFrom'), []);
  });

  it('delete differentFrom, then write sameAs between the same two: clean', async () => {
    assert.deepEqual(await swapped('differentFrom', 'sameAs'), []);
  });

  it('an edge deleted and written again in one batch is held again (noteWritten clears the memory)', async () => {
    const { ReadSet } = await import('../../server/dist/brain/write-plan/read-set.js');
    const { planDelete } = await import('../../server/dist/brain/write-plan/plan-delete.js');
    const { identityWant } = await import('../../server/dist/brain/write-plan/identity-checks.js');
    await seed(STRICT);
    await stored(STRICT, [A[0], 'sameAs', A[1]]);
    const view = new ReadSet(STRICT);
    const id = edgeIdFor(A[0], A[1], 'sameAs');
    await view.load({ records: { edge: [id] } });
    planDelete(view, 'edge', id);
    view.noteWritten('edge', { _id: id, from: A[0], to: A[1], label: 'sameAs' }, false);
    await view.load(identityWant(STRICT, 'differentFrom', A[0], A[1]));
    assert.deepEqual(view.identityOf({ from: A[0], to: A[1], label: 'differentFrom' }, getSpaceMeta(STRICT)).map(v => v.code), ['identity_contradiction']);
  });
});

describe('F3: a hub end never hides a contradiction already known', { skip }, () => {
  const spokes = (hub, n = 201) => Array.from({ length: n }, (_, i) => [hub, 'sameAs', `spoke-${i}`]);

  it('a Person hub: sameAs to a Company is refused identity_disjoint_types, either way round, not stored with identity_not_checked', async () => {
    await seed(STRICT);
    await stored(STRICT, ...spokes(P1));
    for (const [from, to] of [[P1, K1], [K1, P1]]) {
      const rows = await refusedWith(() => upsertEdge(STRICT, from, to, 'sameAs'));
      assert.deepEqual(codesOf(rows), ['identity_disjoint_types'], `${from} sameAs ${to}: ${JSON.stringify(rows)}`);
    }
    assert.equal(await hasEdge(STRICT, P1, 'sameAs', K1), false);
  });

  it('a hub with a stored direct differentFrom: sameAs between the two is refused identity_contradiction naming it', async () => {
    await seed(STRICT);
    await stored(STRICT, ...spokes(H), [H, 'differentFrom', X]);
    for (const [from, to] of [[H, X], [X, H]]) {
      const rows = await refusedWith(() => upsertEdge(STRICT, from, to, 'sameAs'));
      assert.deepEqual(rows.map(r => [r.code, r.params.other, r.params.via]), [['identity_contradiction', edgeIdFor(H, X, 'differentFrom'), 1]], `${from} sameAs ${to}: ${JSON.stringify(rows)}`);
    }
    assert.equal(await hasEdge(STRICT, H, 'sameAs', X), false);
  });

  it('a hub with nothing against it is still stored with identity_not_checked', async () => {
    await seed(STRICT);
    await stored(STRICT, ...spokes(H));
    const r = await mcp('save_edge', { space: STRICT, from: X, to: H, label: 'sameAs' });
    assert.equal(r.isError, false, r.text);
    assert.match(JSON.stringify(r.body), /identity_not_checked/);
    assert.equal(await hasEdge(STRICT, X, 'sameAs', H), true);
  });
});

describe('F4: one hub cuts only its own identity edge of the same load', { skip }, () => {
  it('a bulk of sameAs X to a 401-spoke hub and differentFrom across a stored chain: the second is judged (refused), the first is stored', async () => {
    await seed(STRICT);
    await stored(STRICT, ...Array.from({ length: 401 }, (_, i) => [H, 'sameAs', `spoke-${i}`]));
    await chain(STRICT, A.slice(0, 3));
    const res = await bulkWrite(STRICT, { edges: [{ from: X, to: H, label: 'sameAs' }, { from: A[0], to: A[2], label: 'differentFrom' }] });
    // The refused rows carry `violation`; a stored row that only warns carries `warning` (the hub's, identity_not_checked).
    const refused = res.errors.filter(e => e.violation);
    assert.deepEqual(refused.map(e => [e.type, e.index]), [['edge', 1]], JSON.stringify(res.errors));
    assert.match(JSON.stringify(refused[0].violation), /"code":"identity_contradiction"/);
    assert.match(JSON.stringify(res.errors.filter(e => e.index === 0)), /identity_not_checked/);
    assert.deepEqual([await hasEdge(STRICT, X, 'sameAs', H), await hasEdge(STRICT, A[0], 'differentFrom', A[2])], [true, false]);
  });

  it('the same bulk the other way round is judged alike (the order of the items is no part of the answer)', async () => {
    await seed(STRICT);
    await stored(STRICT, ...Array.from({ length: 401 }, (_, i) => [H, 'sameAs', `spoke-${i}`]));
    await chain(STRICT, A.slice(0, 3));
    const res = await bulkWrite(STRICT, { edges: [{ from: A[0], to: A[2], label: 'differentFrom' }, { from: X, to: H, label: 'sameAs' }] });
    assert.deepEqual(res.errors.filter(e => e.violation).map(e => [e.type, e.index]), [['edge', 0]], JSON.stringify(res.errors));
    assert.deepEqual([await hasEdge(STRICT, X, 'sameAs', H), await hasEdge(STRICT, A[0], 'differentFrom', A[2])], [true, false]);
  });
});

describe('F5 and N1: a stale read is a retryable conflict worded for both causes', { skip }, () => {
  it('asking the read set about an identity edge nobody loaded is a ReadSetMiss naming the edge', async () => {
    await seed(STRICT);
    const { ReadSet, ReadSetMiss } = await import('../../server/dist/brain/write-plan/read-set.js');
    const asked = { from: A[0], to: A[1], label: 'sameAs' };
    assert.throws(() => new ReadSet(STRICT).identityOf(asked, getSpaceMeta(STRICT)),
      (err) => err instanceof ReadSetMiss && err.edge.from === A[0] && err.edge.to === A[1] && err.edge.label === 'sameAs');
  });

  it('a write whose want was built before RDF went on is answered 409 (WriteConflict), never a plain error', async () => {
    await seed(STRICT);
    const { planAndCommitOne } = await import('../../server/dist/brain/write-plan/plan-and-commit.js');
    await assert.rejects(planAndCommitOne(STRICT, {}, async (view) => {
      view.identityOf({ from: A[0], to: A[1], label: 'sameAs' }, getSpaceMeta(STRICT));
      throw new Error('the plan went on past a question its read never answered');
    }), (err) => err?.name === 'WriteConflict');
  });

  it('the conflict says another write or a schema save changed what was read, and not that it lost twice', async () => {
    const { WriteConflict } = await import('../../server/dist/brain/write-plan/types.js');
    const said = new WriteConflict('edge', 'e-1').message;
    assert.match(said, /another write/);
    assert.match(said, /schema/);
    assert.doesNotMatch(said, /twice/);
    assert.match(said, /nothing was written/);
  });
});

describe('F6: the MCP text of a strict write names a check that was not made', { skip }, () => {
  it('strict, past the bound: the text carries the identity_not_checked line, as warn does', async () => {
    await seed(STRICT);
    await stored(STRICT, ...Array.from({ length: 201 }, (_, i) => [H, 'sameAs', `spoke-${i}`]));
    const r = await mcp('save_edge', { space: STRICT, from: X, to: H, label: 'sameAs' });
    assert.equal(r.isError, false, r.text);
    // The text alone: the structured answer carries the row too, so a match over both says nothing about the text.
    assert.match(r.text, /Schema: identity — 'sameAs' was not checked against the identity edges already held/, r.text);
  });

  it('strict, a clean identity edge: the text says nothing of the schema', async () => {
    await seed(STRICT);
    const r = await mcp('save_edge', { space: STRICT, from: Z, to: X, label: 'sameAs' });
    assert.equal(r.isError, false, r.text);
    assert.doesNotMatch(r.text, /Schema:/);
  });
});

describe('S2: a merge judges each relinked identity edge as it will stand after it', { skip }, () => {
  it('an absorbed Company with sameAs to a Person, merged into a Person: no identity_disjoint_types', async () => {
    await seed(STRICT);
    await stored(STRICT, [K1, 'sameAs', P2]);
    const r = await mcp('graph_merge', { space: STRICT, survivorId: P1, absorbedId: K1, resolutions: [] });
    assert.doesNotMatch(JSON.stringify(r.body) + r.text, /identity_disjoint_types/, `warned by the absorbed record's type: ${r.text.slice(0, 400)}`);
  });

  it('an absorbed Person with sameAs to a Company, merged into a Person: the contradiction the merge makes is warned (pin)', async () => {
    await seed(STRICT);
    await stored(STRICT, [P2, 'sameAs', K1]);
    const r = await mcp('graph_merge', { space: STRICT, survivorId: P1, absorbedId: P2, resolutions: [] });
    assert.match(JSON.stringify(r.body) + r.text, /identity_disjoint_types/, r.text.slice(0, 400));
  });

  it('an absorbed Company with sameAs to a Company, merged into a Person: warned, the survivor is the Person (pin)', async () => {
    await seed(STRICT);
    await stored(STRICT, [K1, 'sameAs', C]);
    await door.coll(STRICT, 'entities').updateOne({ _id: C }, { $set: { type: 'Company' } });
    const r = await mcp('graph_merge', { space: STRICT, survivorId: P1, absorbedId: K1, resolutions: [] });
    assert.match(JSON.stringify(r.body) + r.text, /identity_disjoint_types/, r.text.slice(0, 400));
  });
});

describe('S1: the doors that relink an edge onto a record say what the relink broke, and never refuse it', { skip }, () => {
  let log, resolveFork, forkIdFor, authoredContentHash, settle;
  before(async () => {
    ({ log } = await import('../../server/dist/util/log.js'));
    resolveFork = eachInOwnRequest((await import('../../server/dist/brain/forks.js')).resolveFork);
    ({ forkIdFor } = await import('../../server/dist/sync/upsert-plan.js'));
    ({ authoredContentHash } = await import('../../server/dist/sync/authored-content.js'));
    settle = eachInOwnRequest((await import('../../server/dist/brain/gone-entity-references.js')).settleReferencesToRemovedEntity);
  });

  async function warned(run) {
    const lines = []; const orig = log.warn;
    log.warn = (...a) => { lines.push(a.join(' ')); };
    try { await run(); } finally { log.warn = orig; }
    return lines.join('\n');
  }

  /** An entity fork of `parent` (a different name) as the derivation wants it. */
  const forkOfEntity = (parent, name) => {
    const row = build.entity(STRICT, 'x', 5, { name, type: 'Thing' });
    const forkId = forkIdFor(parent, 5, authoredContentHash('entities', row).text);
    return { ...row, _id: forkId, forkOf: parent, forkAt: 5 };
  };
  async function resolveToParent(parent, fork) {
    const stored = await door.coll(STRICT, 'entities').findOne({ _id: parent });
    return resolveFork(STRICT, { kind: 'entity', forkId: fork._id, keep: 'parent', ifMatchSeq: fork.seq, ifMatchParentSeq: stored.seq });
  }

  it('fork resolve: the fork edge `differentFrom Z` lands beside the parent\'s `sameAs Z`, stored and warned as identity_contradiction', async () => {
    await seed(STRICT);
    const fork = forkOfEntity(A[3], 'Another Name');
    await door.coll(STRICT, 'entities').insertOne(fork);
    await stored(STRICT, [A[3], 'sameAs', Z], [fork._id, 'differentFrom', Z]);
    const said = await warned(() => resolveToParent(A[3], fork));
    assert.equal(await hasEdge(STRICT, A[3], 'differentFrom', Z), true, 'the relink was refused or lost');
    assert.match(said, /identity_contradiction/, said);
  });

  it('fork resolve: the fork edge `owns W` lands beside the parent\'s `owns Z` (functional), stored and warned', async () => {
    await seed(STRICT);
    const fork = forkOfEntity(A[4], 'Another Name');
    await door.coll(STRICT, 'entities').insertOne(fork);
    await stored(STRICT, [A[4], 'owns', Z], [fork._id, 'owns', X]);
    const said = await warned(() => resolveToParent(A[4], fork));
    assert.equal(await hasEdge(STRICT, A[4], 'owns', X), true, 'the relink was refused or lost');
    assert.match(said, /functional/, said);
  });

  it('merge settle: an edge written to the absorbed id meanwhile is moved, stored and warned as identity_contradiction', async () => {
    await seed(STRICT);
    const gone = id(900);
    await stored(STRICT, [A[3], 'sameAs', Z], [gone, 'differentFrom', Z]);
    const said = await warned(() => settle(STRICT, gone, { survivorId: A[3], maxRelinks: 100 }));
    assert.equal(await hasEdge(STRICT, A[3], 'differentFrom', Z), true, 'the settle did not move the edge');
    assert.match(said, /identity_contradiction/, said);
  });

  it('merge settle: a functional edge moved beside the survivor\'s own is stored and warned', async () => {
    await seed(STRICT);
    const gone = id(901);
    await stored(STRICT, [A[4], 'owns', Z], [gone, 'owns', X]);
    const said = await warned(() => settle(STRICT, gone, { survivorId: A[4], maxRelinks: 100 }));
    assert.equal(await hasEdge(STRICT, A[4], 'owns', X), true, 'the settle did not move the edge');
    assert.match(said, /functional/, said);
  });

  it('a relink that breaks nothing says nothing of the rules', async () => {
    await seed(STRICT);
    const gone = id(902);
    await stored(STRICT, [gone, 'sameAs', Z]);
    const said = await warned(() => settle(STRICT, gone, { survivorId: A[3], maxRelinks: 100 }));
    assert.equal(await hasEdge(STRICT, A[3], 'sameAs', Z), true);
    assert.doesNotMatch(said, /identity_|functional/, said);
  });
});

/** The identity codes of the rows a bulk answered, by item index: a refusal's `violation` rows and a warn row's `warning`. */
const codesAt = (res, index) => res.errors.filter(e => e.index === index)
  .flatMap(e => [...(e.violation?.introduced ?? []), ...(e.violation?.violations ?? []), ...(e.warning ? [e.warning] : [])].map(v => v.code))
  .filter(c => String(c).startsWith('identity_'));

describe('R1: a heavy ask that fell back never cuts another ask of the same load (bundle-276 C2 fix round)', { skip }, () => {
  const B = Array.from({ length: 5 }, (_, i) => id(200 + i));
  const W = id(300);
  it('the review\'s bulk [sameAs A0-Z, differentFrom B0-B4] over a 195-leaf hub on B0: the sameAs is refused identity_contradiction (A2 differentFrom W, Z sameAs W)', async () => {
    await seed(STRICT);
    await door.coll(STRICT, 'entities').insertMany(B.map((b, i) => build.entity(STRICT, b, 3, { name: `B${i}`, type: 'Thing' })));
    await stored(STRICT,
      [A[0], 'sameAs', A[1]], [A[1], 'sameAs', A[2]], [A[2], 'differentFrom', W], [Z, 'sameAs', W],
      ...B.slice(1).map((n, i) => [B[i], 'sameAs', n]),
      ...Array.from({ length: 195 }, (_, i) => [B[0], 'sameAs', `leaf-${i}`]));
    const res = await bulkWrite(STRICT, { edges: [{ from: A[0], to: Z, label: 'sameAs' }, { from: B[0], to: B[4], label: 'differentFrom' }] });
    assert.deepEqual(codesAt(res, 0).filter(c => c !== 'identity_not_checked'), ['identity_contradiction'], `the sameAs was not refused for the contradiction: ${JSON.stringify(res.errors).slice(0, 700)}`);
    assert.equal(await hasEdge(STRICT, A[0], 'sameAs', Z), false, 'a contradiction was stored, with only a warning');
  });
});

describe('Sa: an inline sameAs is judged by the type its record will have (bundle-276 C2 fix round)', { skip }, () => {
  const sameAsCompany = [{ to: K1, label: 'sameAs' }];
  it('a NEW Person with an inline sameAs to a Company (disjoint) is refused identity_disjoint_types and nothing is stored', async () => {
    await seed(STRICT);
    const before = await door.coll(STRICT, 'entities').countDocuments({});
    const r = await mcp('save_entity', { space: STRICT, name: 'Neu', type: 'Person', edges: sameAsCompany, checkDuplicates: false });
    assert.equal(r.isError, true, `a Person the same as a Company was stored: ${r.text.slice(0, 300)}`);
    assert.match(JSON.stringify(r.body) + r.text, /identity_disjoint_types/, r.text.slice(0, 400));
    assert.equal(await door.coll(STRICT, 'entities').countDocuments({}), before, 'the record was stored');
  });

  it('a stored Thing re-typed to Person in the same call, with an inline sameAs to a Company, is refused', async () => {
    await seed(STRICT);
    const r = await mcp('update_entity', { space: STRICT, id: Z, type: 'Person', edges: sameAsCompany });
    assert.equal(r.isError, true, `the re-typed record was stored beside the sameAs: ${r.text.slice(0, 300)}`);
    assert.match(JSON.stringify(r.body) + r.text, /identity_disjoint_types/, r.text.slice(0, 400));
    assert.equal(await hasEdge(STRICT, Z, 'sameAs', K1), false);
  });

  it('a stored Person re-typed to Thing, with an inline sameAs to a Company, is stored: the type it will have is no Person', async () => {
    await seed(STRICT);
    const r = await mcp('update_entity', { space: STRICT, id: P1, type: 'Thing', edges: sameAsCompany });
    assert.equal(r.isError, false, `judged by the stored type, not the one it will have: ${r.text.slice(0, 300)}`);
    assert.equal(await hasEdge(STRICT, P1, 'sameAs', K1), true);
  });

  it('a new Person with an inline sameAs to another Person is stored (the control)', async () => {
    await seed(STRICT);
    const r = await mcp('save_entity', { space: STRICT, name: 'Neu', type: 'Person', edges: [{ to: P2, label: 'sameAs' }], checkDuplicates: false });
    assert.equal(r.isError, false, r.text.slice(0, 300));
  });
});

describe('Sb: a merge judges a relinked identity edge by its ends\' types even past a hub (bundle-276 C2 fix round)', { skip }, () => {
  it('an absorbed Person with sameAs to a Company that is a 450-spoke hub, merged into a Person: identity_disjoint_types, not identity_not_checked', async () => {
    await seed(STRICT);
    await stored(STRICT, [P2, 'sameAs', K1], ...Array.from({ length: 450 }, (_, i) => [K1, 'sameAs', `spoke-${i}`]));
    const r = await mcp('graph_merge', { space: STRICT, survivorId: P1, absorbedId: P2, resolutions: [] });
    const said = JSON.stringify(r.body) + r.text;
    assert.match(said, /identity_disjoint_types/, `the relinked edge was not judged by its ends' types: ${said.slice(0, 500)}`);
  });
});

describe('Sc: a bulk item whose read never covered its identity edge is the write conflict, not the internal text (bundle-276 C2 fix round)', { skip }, () => {
  it('a ReadSetMiss on an item answers the single doors\' write-conflict sentence, and nothing is stored', async () => {
    await seed(STRICT);
    const { ReadSet } = await import('../../server/dist/brain/write-plan/read-set.js');
    const { WriteConflict } = await import('../../server/dist/brain/write-plan/types.js');
    const load = ReadSet.prototype.load;
    // The want was built before the schema gained RDF, as a schema save between the read and the plan leaves it: no identity edge is loaded.
    ReadSet.prototype.load = function loadWithoutIdentity(want, ...rest) { const { identity: _identity, ...others } = want; return load.call(this, others, ...rest); };
    let res;
    try {
      res = await bulkWrite(STRICT, { edges: [{ from: A[0], to: A[1], label: 'sameAs' }] });
    } finally { ReadSet.prototype.load = load; }
    assert.equal(res.errors.length, 1, JSON.stringify(res.errors));
    assert.doesNotMatch(res.errors[0].reason, /never loaded|read set/, `the internal text reached the caller: ${res.errors[0].reason}`);
    // The sentence of the conflict the single doors answer (409): the same class, so the same words, naming the edge THIS test wrote (never the id the answer carries).
    const conflict = new WriteConflict('edge', edgeIdFor(A[0], A[1], 'sameAs')).message;
    assert.equal(res.errors[0].reason, conflict, res.errors[0].reason);
    assert.equal(await hasEdge(STRICT, A[0], 'sameAs', A[1]), false);
  });
});

describe('G1: a bulk item refused for its new type leaves that type noted for no later item (bundle-276 SPARQL fix round)', { skip }, () => {
  // P1 is a Person, Z a Thing joined to it by a stored `Z sameAs P1`, K1 a Company, P2 a Person.
  const retype = (type, to) => ({ id: P1, name: 'Pia', type, edges: [{ to, label: 'sameAs' }] });

  it('item 1 re-types the Person to a Company with sameAs to a Person (refused); item 2 `Z sameAs Company` is refused identity_disjoint_types, judged by the Person P1 still is', async () => {
    await seed(STRICT);
    await stored(STRICT, [Z, 'sameAs', P1]);
    const res = await bulkWrite(STRICT, { entities: [retype('Company', P2)], edges: [{ from: Z, to: K1, label: 'sameAs' }] });
    assert.deepEqual(res.errors.filter(e => e.violation).map(e => [e.type, e.index]).sort(), [['edge', 0], ['entity', 0]], JSON.stringify(res.errors).slice(0, 900));
    assert.equal(await hasEdge(STRICT, Z, 'sameAs', K1), false, 'a Person and a Company were stored as one thing');
    assert.equal((await door.coll(STRICT, 'entities').findOne({ _id: P1 })).type, 'Person');
  });

  it('item 1 re-types the Person to a Company with sameAs to a Company and is stored; item 2 `Z sameAs Person` is refused: the member is a Company now (pin of the accepted item)', async () => {
    await seed(STRICT);
    await stored(STRICT, [Z, 'sameAs', P1]);
    const res = await bulkWrite(STRICT, { entities: [retype('Company', K1)], edges: [{ from: Z, to: P2, label: 'sameAs' }] });
    assert.equal((await door.coll(STRICT, 'entities').findOne({ _id: P1 })).type, 'Company', JSON.stringify(res.errors).slice(0, 600));
    assert.equal(await hasEdge(STRICT, Z, 'sameAs', P2), false, `the member re-typed in this bulk was judged by its old type: ${JSON.stringify(res.errors).slice(0, 600)}`);
  });
});

describe('K1: a record this bulk mints counts by its type for the later identity edges (bundle-276 fix round 6)', { skip }, () => {
  // Z is a stored Thing, P1 a stored Person. The new Company `$ref:m` joins Z by a sameAs (accepted); then `Z sameAs P1` would join a Company and a
  // Person through Z.
  const minted = { $ref: 'm', name: 'Mint', type: 'Company' };
  const joinsZ = { from: '$ref:m', to: Z, label: 'sameAs' };

  it('new Company sameAs Z, then Z sameAs a Person in one bulk: the second is refused identity_disjoint_types and not stored', async () => {
    await seed(STRICT);
    const res = await bulkWrite(STRICT, { entities: [minted], edges: [joinsZ, { from: Z, to: P1, label: 'sameAs' }] });
    assert.deepEqual(res.errors.map(e => [e.type, e.index]), [['edge', 1]], JSON.stringify(res.errors).slice(0, 700));
    assert.deepEqual(codesAt(res, 1), ['identity_disjoint_types'], JSON.stringify(res.errors).slice(0, 700));
    assert.equal(await hasEdge(STRICT, Z, 'sameAs', P1), false, 'a Company and a Person were stored as one thing');
    assert.equal(await door.coll(STRICT, 'entities').countDocuments({ name: 'Mint' }), 1, 'the first item was not stored');
  });

  it('the same with the Person on the other end (P1 sameAs Z) is refused alike', async () => {
    await seed(STRICT);
    const res = await bulkWrite(STRICT, { entities: [minted], edges: [joinsZ, { from: P1, to: Z, label: 'sameAs' }] });
    assert.deepEqual(codesAt(res, 1), ['identity_disjoint_types'], JSON.stringify(res.errors).slice(0, 700));
    assert.equal(await hasEdge(STRICT, P1, 'sameAs', Z), false);
  });

  it('a new Person in place of the Company is no contradiction: `Z sameAs P1` is stored (the control)', async () => {
    await seed(STRICT);
    const res = await bulkWrite(STRICT, { entities: [{ ...minted, type: 'Person' }], edges: [joinsZ, { from: Z, to: P1, label: 'sameAs' }] });
    assert.deepEqual(res.errors, [], JSON.stringify(res.errors).slice(0, 700));
    assert.equal(await hasEdge(STRICT, Z, 'sameAs', P1), true);
  });
});

describe('Ka: a re-typed record refused at commit for its version ceiling (bundle-276 fix round 6)', { skip }, () => {
  it('the Person at the ceiling re-typed to Thing, then `P1 sameAs Company` in one bulk: no Person is stored as one thing with a Company', async () => {
    await seed(STRICT);
    const { MAX_INGEST_SEQ } = await import('../../server/dist/util/seq.js');
    await door.coll(STRICT, 'entities').updateOne({ _id: P1 }, { $set: { seq: MAX_INGEST_SEQ } });
    const res = await bulkWrite(STRICT, { entities: [{ id: P1, name: 'Pia', type: 'Thing' }], edges: [{ from: P1, to: K1, label: 'sameAs' }] });
    const stored = (await door.coll(STRICT, 'entities').findOne({ _id: P1 })).type;
    const joined = await hasEdge(STRICT, P1, 'sameAs', K1);
    assert.ok(!(stored === 'Person' && joined), `a ${stored} and a Company were stored as one thing: ${JSON.stringify(res.errors).slice(0, 700)}`);
  });
});

describe('S2 (final review): one busy record never switches the evidence check off for the other sameAs of its load', { skip }, () => {
  it('a bulk of sameAs H-Z, H holding 401 differentFrom edges, and sameAs C-X over a stored differentFrom C-X: the second is refused, the first stored with identity_not_checked', async () => {
    await seed(STRICT);
    await stored(STRICT, ...Array.from({ length: 401 }, (_, i) => [H, 'differentFrom', `far-${i}`]), [C, 'differentFrom', X]);
    const res = await bulkWrite(STRICT, { edges: [{ from: H, to: Z, label: 'sameAs' }, { from: C, to: X, label: 'sameAs' }] });
    assert.deepEqual(codesAt(res, 1), ['identity_contradiction'], `the ordinary sameAs was passed as not checked: ${JSON.stringify(res.errors).slice(0, 700)}`);
    assert.deepEqual(codesAt(res, 0), ['identity_not_checked'], JSON.stringify(res.errors).slice(0, 700));
    assert.deepEqual([await hasEdge(STRICT, H, 'sameAs', Z), await hasEdge(STRICT, C, 'sameAs', X)], [true, false]);
  });
});

describe('L1.1 (final review): a relink warning judges a bounded number of edges and says how many it did not', { skip }, () => {
  it('520 moved edges: the line names the 20 not judged', async () => {
    await seed(STRICT);
    const { log } = await import('../../server/dist/util/log.js');
    const { warnOfRelinkBreaks } = await import('../../server/dist/brain/relink-references.js');
    const lines = []; const orig = log.warn;
    log.warn = (...a) => { lines.push(a.join(' ')); };
    try { await warnOfRelinkBreaks(STRICT, 'probe', P1, Array.from({ length: 520 }, (_, i) => `moved-${i}`)); } finally { log.warn = orig; }
    assert.ok(lines.some(l => /20 of the 520 edge\(s\)/.test(l) && /not judged/.test(l)), `no line says how many were not judged: ${JSON.stringify(lines)}`);
  });
});

describe('S5 (final review): a merge names the first stored edge of the chain as `other`', { skip }, () => {
  it('the survivor C absorbs A0, A0 differentFrom X, X sameAs C stored: the warning names the stored sameAs, never a made-up merge edge', async () => {
    await seed(STRICT);
    await stored(STRICT, [A[0], 'differentFrom', X], [X, 'sameAs', C]);
    const r = await mcp('graph_merge', { space: STRICT, survivorId: C, absorbedId: A[0], resolutions: [] });
    const said = JSON.stringify(r.body) + r.text;
    assert.match(said, /identity_contradiction/, said.slice(0, 500));
    assert.doesNotMatch(said, /merge:/, `a made-up edge id is named: ${said.slice(0, 500)}`);
    assert.ok(said.includes(edgeIdFor(X, C, 'sameAs')), `the stored sameAs ${edgeIdFor(X, C, 'sameAs')} is not named: ${said.slice(0, 500)}`);
  });
});

describe('S1 and S4 (final review): what the write checks cannot see is stated, and the dry run finds it', { skip }, () => {
  it('S1: sameAs and differentFrom A-B written at once can both be stored, and the dry run names the contradiction on both edges', async () => {
    await seed(STRICT);
    const pairs = Array.from({ length: 12 }, (_, i) => [id(400 + 2 * i), id(401 + 2 * i)]);
    await door.coll(STRICT, 'entities').insertMany(pairs.flat().map((n, i) => build.entity(STRICT, n, 3, { name: `R${i}`, type: 'Thing' })));
    await Promise.allSettled(pairs.flatMap(([a, b]) => [upsertEdge(STRICT, a, b, 'sameAs'), upsertEdge(STRICT, a, b, 'differentFrom')]));
    const both = [];
    for (const [a, b] of pairs) if (await hasEdge(STRICT, a, 'sameAs', b) && await hasEdge(STRICT, a, 'differentFrom', b)) both.push([a, b]);
    assert.ok(both.length > 0, 'no pair of 12 raced into both labels: the race the guide documents (06i) was not met, so this run proves nothing about it');
    const answer = (await mcp('schema_validate', { space: STRICT })).body;
    const found = new Set((answer.violations ?? []).filter(v => v.collection === 'edges' && identityRows(v.violations).length > 0).map(v => v._id));
    for (const [a, b] of both) {
      assert.ok(found.has(edgeIdFor(a, b, 'sameAs')) && found.has(edgeIdFor(a, b, 'differentFrom')), `the dry run does not name the contradiction of ${a} and ${b}`);
    }
  });

  it('S4: a record re-typed after it was joined by sameAs is stored unjudged, and the dry run names the pair', async () => {
    await seed(STRICT);
    await stored(STRICT, [P1, 'sameAs', P2]);
    const updateEntityById = eachInOwnRequest((await import('../../server/dist/brain/entities.js')).updateEntityById);
    await updateEntityById(STRICT, P1, { type: 'Company' });
    assert.equal((await door.coll(STRICT, 'entities').findOne({ _id: P1 })).type, 'Company', 'the re-type was refused: the doc and the spec disagree');
    const answer = (await mcp('schema_validate', { space: STRICT })).body;
    const found = Object.fromEntries((answer.violations ?? []).filter(v => v.collection === 'edges').map(v => [v._id, identityRows(v.violations).map(r => r.code)]));
    assert.deepEqual(found[edgeIdFor(P1, P2, 'sameAs')], ['identity_disjoint_types'], `the dry run: ${JSON.stringify(answer).slice(0, 500)}`);
  });
});
