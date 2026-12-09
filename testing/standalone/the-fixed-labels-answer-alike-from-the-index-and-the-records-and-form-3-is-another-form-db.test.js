/**
 * The sameAs and differentFrom edges answer `owl:sameAs` and `owl:differentFrom` alike from the triple index and from the records, and an
 * index built under form version 3 reads as another form until it is rebuilt (bundle-277, Q-1098; amendments A3, A27; the Q-1000 precedent
 * a-triple-index-built-under-form-version-2-is-another-form-until-rebuilt-db).
 *
 * ## Why the form changes
 *
 * The fixed-term row of term-iri.ts changes the stored predicate of every sameAs and differentFrom edge (record-triples.ts) while the meta does
 * not change, so `formKeyOf(meta)` would not move by itself and an index written before the change would keep answering the vocabulary's
 * edge/sameAs. RDF_FORM_VERSION goes from 3 to 4: an index of form 3 reads `other-form`, its queries read the records meanwhile, and a rebuild
 * writes the current form. Read from rebuild.ts at 05fb57eb7 for A27: it holds one build lease per space (BUILD_LEASE_MS) and states no bound
 * on rebuilds across spaces; the CHANGELOG sentence is to say what the implementation then holds.
 *
 * ## Seen red
 *
 * Expected on 05fb57eb7: the index and the records state the edges under `<vocab>edge/sameAs`, so `?a owl:sameAs ?b` answers no row; and
 * the form-3 key is the current key, so the bent index still reads as `index`.
 *
 * Run: node --test testing/standalone/the-fixed-labels-answer-alike-from-the-index-and-the-records-and-form-3-is-another-form-db.test.js
 *      (server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openSparqlDoors, rdfMeta, baseOf, rowTexts } from './_sparql-doors.mjs';
import { buildIndexes, bendState, landAll, entityDoc, edgeDoc } from './_triple-index-read.mjs';
import { indexState } from './_triple-index.mjs';

const skip = await mongoSkipReason();
const S = 'tix-fixed-form3';
const OWL = 'http://www.w3.org/2002/07/owl#';
const at = (id) => `uri:${baseOf(S)}entity/${id}`;
// Both fixed labels are symmetric, and the query door reads a symmetric label from both ends (Q-1099, A20): one stored edge, two rows.
const ASKS = [
  [`SELECT ?a ?b WHERE { ?a <${OWL}sameAs> ?b }`, [`a=${at('ada')} b=${at('bea')}`, `a=${at('bea')} b=${at('ada')}`]],
  [`SELECT ?a ?b WHERE { ?a <${OWL}differentFrom> ?b }`, [`a=${at('ada')} b=${at('cy')}`, `a=${at('cy')} b=${at('ada')}`]],
];

describe('the fixed labels from the index and from the records, and an index of form 3', { skip }, () => {
  let d, read, canonical, store, schemaPackage, admin;
  before(async () => {
    d = await openSparqlDoors({ suite: 'b277-tix-form3', spaces: [{ id: S, meta: rdfMeta(S, { typeSchemas: { entity: { Person: {} } } }) }] });
    read = await import('../../server/dist/rdf/triple-index/read.js');
    canonical = await import('../../server/dist/util/canonical-json.js');
    store = await import('../../server/dist/rdf/triple-index/store.js');
    // The table version formKeyOf defaults to (store.ts reads it from the schema package's ucum module).
    schemaPackage = await import('../../schema/dist/ucum.js');
    admin = await d.mint('tix-form3-admin', {}, { admin: true });
    await landAll(d, S, [
      ['entities', entityDoc(S, 'ada', 'Ada', 'Person')], ['entities', entityDoc(S, 'bea', 'Bea', 'Person')], ['entities', entityDoc(S, 'cy', 'Cy', 'Person')],
      ['edges', edgeDoc(S, 'k-same', 'ada', 'bea', 'sameAs')], ['edges', edgeDoc(S, 'k-diff', 'ada', 'cy', 'differentFrom')],
    ]);
    await buildIndexes([S]);
  });
  after(async () => { await d?.close(); });

  async function metaOf() {
    const config = await import('../../server/dist/config/loader.js');
    const state = (await import('../../server/dist/rdf/rdf-space-state.js')).rdfSpaceState(config.getConfig(), S, undefined, () => '');
    assert.ok(state.ok, 'the space reads as RDF');
    return state.meta;
  }
  const verdict = async () => read.indexVerdict(S, await metaOf(), Date.now() + 30_000);
  const answers = async () => {
    const out = [];
    for (const [ask] of ASKS) {
      const r = await d.sparqlPost(admin.key, S, ask);
      assert.equal(r.status, 200, r.text.slice(0, 300));
      out.push(rowTexts(r.body));
    }
    return out;
  };

  it('answer alike from both paths, and an index of form 3 is another form until rebuilt', async () => {
    assert.equal((await verdict()).read, 'index', 'the index of the current form is read');
    const fromIndex = await answers();
    assert.deepEqual(fromIndex[0], ASKS[0][1], `the index answers no owl:sameAs row: ${JSON.stringify(fromIndex)}`);
    assert.deepEqual(fromIndex[1], ASKS[1][1], 'the index answers no owl:differentFrom row');

    const meta = await metaOf();
    const formThree = canonical.canonicalJsonHash({ formVersion: 3, ucumTable: schemaPackage.UCUM_TABLE_VERSION, meta });
    assert.notEqual(formThree, store.formKeyOf(meta), 'the current form is still version 3: an index written before the fixed-term row is read as current');
    await bendState(d, S, { formKey: formThree });
    assert.equal((await indexState(d, S)).formKey, formThree);
    assert.deepEqual(await verdict(), { read: 'records', why: 'other-form' });
    assert.deepEqual(await answers(), fromIndex, 'the records path answers what the index path answers');

    await buildIndexes([S]);
    assert.equal((await indexState(d, S)).formKey, store.formKeyOf(meta), 'the rebuild writes the current form\'s key');
    assert.equal((await verdict()).read, 'index');
    assert.deepEqual(await answers(), fromIndex);
  });
});
