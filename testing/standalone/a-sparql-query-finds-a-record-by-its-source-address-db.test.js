/**
 * A SPARQL query that names a record by its source address answers as the source graph would (Q-967, design §5 T2, §1b, D6).
 *
 * ## The defect
 *
 * An imported record kept its file's address nowhere, so every query binding a product address (BSBM Q2, Q5, Q7) answered 0 rows. Resolving the
 * address inside the quad source was probed and broken (design §1a): a VALUES row and a FILTER constant never reach the source. The address is
 * resolved in the parsed algebra before the engine runs.
 *
 * ## What this spec holds, on the records path and on the triple-index path
 *
 * - Subject bound (Q2 shape), object bound (Q7 shape), `FILTER (<P1> != ?p)` (Q5 shape), `VALUES`, a bare `BIND` and `sameTerm` answer as the
 *   source graph would.
 * - `?r owl:sameAs <P1>` finds the record (the object of `owl:sameAs` asks by the address and is left as written).
 * - `STR(<P1>)` stays P1's own text: a constant inside another function is never replaced.
 *
 * Run: node --test testing/standalone/a-sparql-query-finds-a-record-by-its-source-address-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openRdfImportDoors, baseOf } from './_rdf-import-doors.mjs';
import { shopMeta, shopTurtle, entityNamed, recordAddress, select, valuesOf, update, holdToRecords, buildIndex, P1, P2, F1, O1 } from './_source-address-fixture.mjs';

const skip = await mongoSkipReason();
const S = 'srcaddrsparql';
const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';

describe('a SPARQL query finds a record by its source address (real routes, real MongoDB)', { skip, timeout: 180_000 }, () => {
  let d, reader, at, writer;
  const v = `${baseOf(S)}vocab/`;
  before(async () => {
    d = await openRdfImportDoors({ suite: 'src_addr_sparql', spaces: [{ id: S, meta: shopMeta(S) }] });
    writer = await d.mint('src-addr-sparql-writer', { [S]: d.row({ knowledge: 'write', schema: 'read' }) });
    reader = await d.mint('src-addr-sparql-reader', { [S]: d.row({ knowledge: 'read', schema: 'read' }) });
    const r = await d.importRest(writer.key, S, shopTurtle(S));
    assert.equal(r.body?.status, 'completed', r.text.slice(0, 500));
    at = {};
    for (const [name, key] of [['Alpha', 'p1'], ['Beta', 'p2'], ['Shiny', 'f1'], ['Offer one', 'o1']]) at[key] = recordAddress(S, 'entity', (await entityNamed(d, S, name))._id);
  });
  after(async () => { await d?.close(); });

  /** Each case: the query, the variable read, and what the source graph answers (an address answered is the record's own). */
  const cases = () => [
    ['subject bound (BSBM Q2 shape)', `SELECT ?l WHERE { <${P1}> <${RDFS}label> ?l }`, 'l', ['Alpha']],
    ['object bound (BSBM Q7 shape)', `SELECT ?p WHERE { ?p <${v}edge/hasFeature> <${F1}> }`, 'p', [at.p1, at.p2].sort()],
    ['FILTER (<P1> != ?p) (BSBM Q5 shape)', `SELECT ?p WHERE { ?p <${v}edge/hasFeature> ?f . FILTER (<${P1}> != ?p) }`, 'p', [at.p2]],
    ['VALUES', `SELECT ?l WHERE { VALUES ?p { <${P2}> } ?p <${RDFS}label> ?l }`, 'l', ['Beta']],
    ['a bare BIND', `SELECT ?l WHERE { BIND(<${O1}> AS ?o) ?o <${RDFS}label> ?l }`, 'l', ['Offer one']],
    ['sameTerm', `SELECT ?l WHERE { ?p <${RDFS}label> ?l . FILTER sameTerm(?p, <${P2}>) }`, 'l', ['Beta']],
    ['?r owl:sameAs <P1>', `SELECT ?r WHERE { ?r <http://www.w3.org/2002/07/owl#sameAs> <${P1}> }`, 'r', [at.p1]],
    ['STR(<P1>) stays the address\'s own text', `SELECT ?s WHERE { BIND(STR(<${P1}>) AS ?s) }`, 's', [P1]],
  ];

  for (const path of ['records', 'index']) {
    it(`${path} path: every case answers as the source graph would`, async () => {
      if (path === 'records') await holdToRecords(d, S); else await buildIndex(S);
      const wrong = [];
      for (const [name, query, variable, expected] of cases()) {
        const a = await select(d, reader.key, S, query);
        assert.equal(a.status, 200, `${name}: ${a.text.slice(0, 300)}`);
        const got = valuesOf(a, variable);
        if (JSON.stringify(got) !== JSON.stringify(expected)) wrong.push(`${name}: got ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`);
      }
      assert.deepEqual(wrong, [], wrong.join('\n'));
    });
  }

  /*
   * Q-1098 (A2): owl:sameAs has two meanings in one space, a record's source address (Q-967) and a sameAs edge between two records
   * (owl:differentFrom has the edge's only). A query finds each for what it is, on both paths, and an Update DELETE reaches each for what it
   * is: the edge as every other edge label's statement is answered, the address as an address, neither touching the other.
   */
  const OWL = 'http://www.w3.org/2002/07/owl#';
  const idOf = async (name) => (await entityNamed(d, S, name))._id;
  /**
   * The ids of the two edges: an edge's identity is its triplet (`edgeIdFor`), which is the id the server itself gives it, so a seeded edge has the
   * one a written edge has. The Update finds a stored edge by its `spaceId` and its triplet (from, to, label), whatever the id: what the DELETE case
   * answered a no-op for was an edge seeded without `spaceId`, which the read filters on, so a stored edge carries it and a seeded one carries it too.
   */
  const edgeIds = async () => {
    const { edgeIdFor } = await import('../../server/dist/brain/edge-id.js');
    const alpha = await idOf('Alpha');
    return { same: edgeIdFor(alpha, await idOf('Beta'), 'sameAs'), diff: edgeIdFor(alpha, await idOf('Offer one'), 'differentFrom') };
  };
  /** The sameAs and differentFrom edges, put back as they were before each case. */
  async function seedEdges() {
    const ids = await edgeIds();
    await d.col(d.spaceCollection(S, 'edges')).deleteMany({ _id: { $in: [ids.same, ids.diff] } });
    await d.seed(S, 'edge', [
      { _id: ids.same, spaceId: S, from: await idOf('Alpha'), to: await idOf('Beta'), label: 'sameAs' },
      { _id: ids.diff, spaceId: S, from: await idOf('Alpha'), to: await idOf('Offer one'), label: 'differentFrom' },
    ]);
  }

  for (const path of ['records', 'index']) {
    it(`${path} path: a query finds each meaning of owl:sameAs, and owl:differentFrom between records`, async () => {
      await seedEdges();
      if (path === 'records') await holdToRecords(d, S); else await buildIndex(S);
      const wrong = [];
      for (const [name, query, variable, expected] of [
        ['<p1> owl:sameAs ?x: its source address and the record its edge names', `SELECT ?x WHERE { <${at.p1}> <${OWL}sameAs> ?x }`, 'x', [P1, at.p2].sort()],
        ['?x owl:sameAs <p2>: the edge by its object', `SELECT ?x WHERE { ?x <${OWL}sameAs> <${at.p2}> }`, 'x', [at.p1]],
        ['?r owl:sameAs <P1>: the address still finds its record only', `SELECT ?r WHERE { ?r <${OWL}sameAs> <${P1}> }`, 'r', [at.p1]],
        ['<p1> owl:differentFrom ?y', `SELECT ?y WHERE { <${at.p1}> <${OWL}differentFrom> ?y }`, 'y', [at.o1]],
      ]) {
        const a = await select(d, reader.key, S, query);
        assert.equal(a.status, 200, `${name}: ${a.text.slice(0, 300)}`);
        const got = valuesOf(a, variable);
        if (JSON.stringify(got) !== JSON.stringify(expected)) wrong.push(`${name}: got ${JSON.stringify(got)}, expected ${JSON.stringify(expected)}`);
      }
      assert.deepEqual(wrong, [], wrong.join('\n'));
    });
  }

  it('an Update DELETE reaches each meaning for what it is: the edge as an edge, the address as an address', async () => {
    const ids = await edgeIds();
    const edges = () => d.col(d.spaceCollection(S, 'edges')).find({ _id: { $in: [ids.same, ids.diff] } }).map(e => e._id).toArray();
    await seedEdges();
    await holdToRecords(d, S);
    // The control: the same removal for an edge of an own label (Alpha hasFeature Shiny), answered as an edge's asserted triple is.
    const features = await d.col(d.spaceCollection(S, 'edges')).countDocuments({ label: 'hasFeature' });
    const control = await update(d, writer.key, S, `DELETE DATA { <${at.p1}> <${v}edge/hasFeature> <${at.f1}> }`);
    const featuresLeft = await d.col(d.spaceCollection(S, 'edges')).countDocuments({ label: 'hasFeature' });
    for (const [what, statement, id] of [['owl:sameAs', `${OWL}sameAs`, ids.same], ['owl:differentFrom', `${OWL}differentFrom`, ids.diff]]) {
      await seedEdges();
      const object = id === ids.same ? at.p2 : at.o1;
      const a = await update(d, writer.key, S, `DELETE DATA { <${at.p1}> <${statement}> <${object}> }`);
      assert.equal(a.status, control.status, `${what} between two records is answered ${a.status} ${a.text.slice(0, 1200)}, an edge of an own label ${control.status} ${control.text.slice(0, 1200)}`);
      assert.equal(a.body?.code, control.body?.code, `${what}: ${a.text.slice(0, 300)}`);
      assert.equal((await edges()).includes(id), featuresLeft === features, `${what}: the edge was ${featuresLeft === features ? 'removed' : 'kept'}, where an own label's edge was not`);
    }
    await seedEdges();
    assert.ok(((await entityNamed(d, S, 'Alpha')).sourceAddresses ?? []).includes(P1), 'the fixture: Alpha holds the source address before the removal');
    const removed = await update(d, writer.key, S, `DELETE DATA { <${at.p1}> <${OWL}sameAs> <${P1}> }`);
    assert.equal(removed.status, 200, `removing the source address: ${removed.status} ${removed.text.slice(0, 300)}`);
    assert.deepEqual((await edges()).sort(), [ids.same, ids.diff].sort(), 'removing the source address removed an edge');
    // A2: the address is reached as an address, so it leaves the record that held it (an Update that only skipped the statement leaves it).
    assert.ok(!((await entityNamed(d, S, 'Alpha')).sourceAddresses ?? []).includes(P1), 'the DELETE of the address did not remove it from Alpha\'s sourceAddresses');
  });
});
