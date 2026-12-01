/**
 * A triple index built under form version 2 reads as `other-form` and is rebuilt as the current form, and a SPARQL query over a tagged literal
 * and a quantity answers alike from the records and from the index (Q-1000, bundle-391: sweep a, test gap 3; review suspicions).
 *
 * ## The defect this prevents
 *
 * Bundle-391 raised `RDF_FORM_VERSION` to 3 (languages as tagged literals, a quantity as its decimal in the usual unit and a `cdt:ucum`
 * literal). An index written before it holds the old form's rows, so a SPARQL query read from it would answer a quantity's raw number and
 * find no tagged literal. Its key (`formKeyOf`) must differ from the current form's, so `indexVerdict` answers `other-form` (the query reads
 * the records) until a rebuild writes the current key, and then `index`. The query answers the same from both: the production quad source
 * compares a bound `"kursi"@ar--rtl` by its language key with the direction, on the records path and on the index path.
 *
 * Run: node --test testing/standalone/a-triple-index-built-under-form-version-2-is-another-form-until-rebuilt-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openSparqlDoors, rdfMeta, rowTexts } from './_sparql-doors.mjs';
import { buildIndexes, bendState, landAll, entityDoc } from './_triple-index-read.mjs';
import { indexState } from './_triple-index.mjs';

const skip = await mongoSkipReason();
const S = 'tix-form2';
const TYPES = { entity: { Product: { propertySchemas: { label: { type: 'string', carries: { kind: 'languages' } }, weight: { type: 'number', carries: { kind: 'quantity', unit: 'kg' } } } } } };

describe('a triple index built under form version 2', { skip }, () => {
  let d, read, canonical, store, admin, termIri;
  before(async () => {
    d = await openSparqlDoors({ suite: 'b391-tix-form2', spaces: [{ id: S, meta: rdfMeta(S, { typeSchemas: TYPES }) }] });
    read = await import('../../server/dist/rdf/triple-index/read.js');
    canonical = await import('../../server/dist/util/canonical-json.js');
    store = await import('../../server/dist/rdf/triple-index/store.js');
    termIri = await import('../../server/dist/rdf/term-iri.js');
    admin = await d.mint('tix-form2-admin', {}, { admin: true });
    await landAll(d, S, [['entities', entityDoc(S, 'k1', 'Chair', 'Product', { label: 'Chair', 'label@ar--rtl': 'kursi', 'label@de': 'Stuhl', weight: 600, 'weight@unit': 'g' })]]);
    await buildIndexes([S]);
  });
  after(async () => { await d?.close(); });

  /** The meta the space's queries read by (the same reader the SPARQL door asks). */
  async function metaOf() {
    const config = await import('../../server/dist/config/loader.js');
    const state = (await import('../../server/dist/rdf/rdf-space-state.js')).rdfSpaceState(config.getConfig(), S, undefined, () => '');
    assert.ok(state.ok, 'the space reads as RDF');
    return state.meta;
  }
  const verdict = async () => read.indexVerdict(S, await metaOf(), Date.now() + 30_000);
  const answer = async (text) => {
    const r = await d.sparqlPost(admin.key, S, text);
    assert.equal(r.status, 200, r.text.slice(0, 300));
    return rowTexts(r.body);
  };

  it('reads as other-form, then as the index once rebuilt, and a query answers the same from both', async () => {
    const meta = await metaOf();
    const label = termIri.resolveTermIri(meta, 'entity', 'Product', 'label');
    const weight = termIri.resolveTermIri(meta, 'entity', 'Product', 'weight');
    const asks = [
      `SELECT ?s WHERE { ?s <${label}> "kursi"@ar--rtl }`,
      `SELECT ?s WHERE { ?s <${label}> "Stuhl"@DE }`,
      `SELECT ?s WHERE { ?s <${weight}> ?w FILTER(?w >= 0.5 && ?w < 0.7) }`,
    ];
    const built = await verdict();
    assert.equal(built.read, 'index', `the index of the current form is read: ${JSON.stringify(built)}`);
    const fromIndex = [];
    for (const ask of asks) fromIndex.push(await answer(ask));
    for (const rows of fromIndex) assert.equal(rows.length, 1, `the index answers the chair: ${JSON.stringify(fromIndex)}`);

    const formTwo = canonical.canonicalJsonHash({ formVersion: 2, meta });
    assert.notEqual(formTwo, store.formKeyOf(meta), 'the current form is not version 2\'s');
    await bendState(d, S, { formKey: formTwo });
    assert.equal((await indexState(d, S)).formKey, formTwo);
    assert.deepEqual(await verdict(), { read: 'records', why: 'other-form' });
    const fromRecords = [];
    for (const ask of asks) fromRecords.push(await answer(ask));
    assert.deepEqual(fromRecords, fromIndex, 'the records path answers what the index path answers');

    await buildIndexes([S]);
    assert.equal((await indexState(d, S)).formKey, store.formKeyOf(meta), 'the rebuild writes the current form\'s key');
    assert.equal((await verdict()).read, 'index');
  });
});
