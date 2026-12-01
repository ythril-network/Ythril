/**
 * A SPARQL Update keeps a literal's base direction, and INSERT DATA and DELETE DATA of a tagged or a `cdt:ucum` value become the record writes
 * the naming rule gives (Q-1000, Q-1001, bundle-391: review of afe7834ce finding 4, sweep a test gap 3).
 *
 * ## The defect this prevents
 *
 * The change set's literal passed through `termOf` in `sparql-update-plan.ts`, a second copy of the RDF/JS conversion that read n3's
 * `language` and never its `direction`: `INSERT DATA { <R> :label "kursi"@ar--rtl }` stored `label@ar`, and `DELETE DATA` of a stored
 * `"kursi"@ar--rtl` compared `ar` with `ar--rtl` and found nothing. One conversion (`fromRdfJs`) now serves the engine's rows, the quad
 * source and the change set.
 *
 * ## What it holds
 *
 * Over a stored marked record, each Update text is checked and evaluated into its change set (`changeSetOf`), converted as the plan converts it
 * (`modelQuad`) and turned into record writes (`subjectChanges`):
 * - INSERT DATA of `"kursi"@ar--rtl` sets `label@ar--rtl`; of `"Stuhl"@de` sets `label@de`; of a `cdt:ucum` value with its decimal sets the
 *   value and its unit.
 * - DELETE DATA of a stored `"kursi"@ar--rtl` removes exactly `label@ar--rtl`; of a stored `"Stuhl"@de` removes `label@de`; of the stored
 *   `cdt:ucum` value with its decimal removes the value and its unit.
 *
 * Run: node --test testing/standalone/a-sparql-update-keeps-a-direction-and-reads-a-tagged-and-a-ucum-value.test.js (after the server build)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { Store, DataFactory } from 'n3';
import { loadDistModule, needModule } from './_load-dist-module.mjs';
import { fn, reverse, mapper } from './_quads-to-ops-doors.mjs';

const termIri = await import('../../server/dist/rdf/term-iri.js');
const rdfJs = await import('../../server/dist/rdf/rdf-js-terms.js');
const changes = await import('../../server/dist/rdf/subject-changes.js');

const { namedNode, literal, quad } = DataFactory;
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const CDT_UCUM = 'https://w3id.org/cdt/ucum';
const BASE = 'https://ythril.example.org/ld/s91u/';
const META = {
  rdf: { enabled: true, base: BASE, vocab: `${BASE}vocab/`, baseEpoch: 0 },
  validationMode: 'strict',
  typeSchemas: {
    entity: {
      Product: {
        propertySchemas: {
          label: { type: 'string', carries: { kind: 'languages' } },
          weight: { type: 'number', carries: { kind: 'quantity', unit: 'kg' } },
        },
      },
    },
  },
};
const LABEL = termIri.resolveTermIri(META, 'entity', 'Product', 'label');
const WEIGHT = termIri.resolveTermIri(META, 'entity', 'Product', 'weight');
const WHEN = { createdAt: '2026-01-01T10:00:00Z', updatedAt: '2026-01-02T10:00:00Z' };
const doc = (id, properties) => ({ _id: id, name: id, type: 'Product', tags: [], properties, ...WHEN });
const DOCS = {
  p1: doc('p1', { label: 'Chair', 'label@de': 'Stuhl', 'label@ar--rtl': 'kursi', weight: 600, 'weight@unit': 'g' }),
  p2: doc('p2', { label: 'Stool' }),
};
const at = (id) => `${BASE}entity/${id}`;

/** The space's graph holding the form of every stored record, as the engine reads it. */
const source = () => new Store(Object.values(DOCS).flatMap(d => mapper.recordTriples(META, 'entity', d, { edgeDetails: 'reification' }).quads.map(x => rdfJs.toRdfJs(x, BASE))));

let engine, evalMod, planMod;
before(async () => {
  engine = await loadDistModule('../../server/dist/rdf/sparql-engine.js', import.meta.url);
  evalMod = await loadDistModule('../../server/dist/rdf/sparql-update-eval.js', import.meta.url);
  planMod = needModule(await loadDistModule('../../server/dist/rdf/sparql-update-plan.js', import.meta.url), ['modelQuad'], 'the update plan\'s conversion of a change set\'s statement');
});

/** The record writes `text` plans over the stored records. */
async function plan(text) {
  const { checkSparqlUpdateAlgebra } = needModule(engine, ['checkSparqlUpdateAlgebra'], 'the SPARQL engine\'s update check');
  const { changeSetOf } = needModule(evalMod, ['changeSetOf'], 'the update evaluation');
  const checked = await checkSparqlUpdateAlgebra(text, BASE);
  assert.ok(!('refusal' in checked), JSON.stringify(checked));
  const set = await changeSetOf(checked.algebra, source(), BASE, { deadline: Date.now() + 20_000 });
  const stored = new Map(Object.values(DOCS).map(d => [fn('recordKey')('entity', d._id), { doc: d, links: {} }]));
  const ctx = { meta: META, names: reverse.addressNames(META), mode: 'strict', stored, minted: new Map() };
  const out = changes.subjectChanges(ctx, set.removed.map(planMod.modelQuad), set.inserted.map(planMod.modelQuad), { stated: () => true });
  return { out, set };
}
const reasonCodes = (out) => out.reasons.map(r => r.code);

describe('a SPARQL Update over a marked record', () => {
  it('n3 splits the direction the record form keeps in its tag, and the one conversion joins it again', () => {
    const t = rdfJs.toRdfJsTerm({ kind: 'literal', value: 'kursi', language: 'ar--rtl' });
    assert.equal(t.language, 'ar');
    assert.equal(t.direction, 'rtl');
    assert.equal(rdfJs.fromRdfJsTerm(t).language, 'ar--rtl');
  });
  it('modelQuad keeps the direction of a literal the change set holds', async () => {
    const x = quad(namedNode(at('p2')), namedNode(LABEL), literal('kursi', { language: 'ar', direction: 'rtl' }));
    assert.equal(planMod.modelQuad(x).object.language, 'ar--rtl');
  });
  it('INSERT DATA of "kursi"@ar--rtl sets label@ar--rtl', async () => {
    const { out } = await plan(`INSERT DATA { <${at('p2')}> <${LABEL}> "kursi"@ar--rtl }`);
    assert.deepEqual(reasonCodes(out), []);
    assert.deepEqual(out.ops.map(o => o.id), ['p2']);
    assert.equal(out.ops[0].fields.properties['label@ar--rtl'], 'kursi', JSON.stringify(out.ops[0].fields.properties));
    assert.equal(out.ops[0].fields.properties['label@ar'], undefined);
  });
  it('INSERT DATA of "Sessel"@de sets label@de', async () => {
    const { out } = await plan(`INSERT DATA { <${at('p2')}> <${LABEL}> "Sessel"@de }`);
    assert.deepEqual(reasonCodes(out), []);
    assert.equal(out.ops[0].fields.properties['label@de'], 'Sessel');
  });
  it('INSERT DATA of a cdt:ucum value with its decimal sets the value and its unit', async () => {
    const { out } = await plan(`INSERT DATA { <${at('p2')}> <${WEIGHT}> "2 kg"^^<${CDT_UCUM}>, "2"^^<${XSD}decimal> }`);
    assert.deepEqual(reasonCodes(out), []);
    assert.equal(out.ops[0].fields.properties.weight, 2);
    assert.equal(out.ops[0].fields.properties['weight@unit'], 'kg');
  });
  it('DELETE DATA of the stored "kursi"@ar--rtl removes exactly label@ar--rtl', async () => {
    const { out } = await plan(`DELETE DATA { <${at('p1')}> <${LABEL}> "kursi"@ar--rtl }`);
    assert.deepEqual(reasonCodes(out), []);
    assert.deepEqual(out.noops, [], 'the stored statement is found');
    assert.deepEqual(out.ops[0].deleteFields, ['properties.label@ar--rtl']);
  });
  it('DELETE DATA of the stored "Stuhl"@de removes exactly label@de', async () => {
    const { out } = await plan(`DELETE DATA { <${at('p1')}> <${LABEL}> "Stuhl"@de }`);
    assert.deepEqual(reasonCodes(out), []);
    assert.deepEqual(out.ops[0].deleteFields, ['properties.label@de']);
  });
  it('DELETE DATA of the stored cdt:ucum value and its decimal removes the value and its unit', async () => {
    const { out } = await plan(`DELETE DATA { <${at('p1')}> <${WEIGHT}> "600 g"^^<${CDT_UCUM}>, "0.6"^^<${XSD}decimal> }`);
    assert.deepEqual(reasonCodes(out), []);
    assert.deepEqual([...out.ops[0].deleteFields].sort(), ['properties.weight', 'properties.weight@unit']);
  });
});
