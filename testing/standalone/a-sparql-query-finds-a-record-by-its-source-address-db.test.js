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
import { shopMeta, shopTurtle, entityNamed, recordAddress, select, valuesOf, holdToRecords, buildIndex, P1, P2, F1, O1 } from './_source-address-fixture.mjs';

const skip = await mongoSkipReason();
const S = 'srcaddrsparql';
const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';

describe('a SPARQL query finds a record by its source address (real routes, real MongoDB)', { skip, timeout: 180_000 }, () => {
  let d, reader, at;
  const v = `${baseOf(S)}vocab/`;
  before(async () => {
    d = await openRdfImportDoors({ suite: 'src_addr_sparql', spaces: [{ id: S, meta: shopMeta(S) }] });
    const writer = await d.mint('src-addr-sparql-writer', { [S]: d.row({ knowledge: 'write', schema: 'read' }) });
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
});
