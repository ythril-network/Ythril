/**
 * The RDF export names every value it leaves out, writes no unit or tag its readers cannot hold, and its shapes hold for the data it writes
 * (Q-1000, bundle-391: review of afe7834ce findings 3 and 6; sweep a finding 1; sweep b finding 1).
 *
 * ## The defects this prevents
 *
 * - **A shape the export's own data breaks.** A property in several languages with an `enum` or a `pattern` got `sh:in` / `sh:pattern` on
 *   every value, so a valid `"Stuhl"@de` violated its own shape; a quantity with an `enum` or a `pattern` broke on its `cdt:ucum` literal. The
 *   constraints sit on the plain string member (languages) and the number members (a quantity) only.
 * - **A stored unit lost with no word.** A stored `weight@unit` with no `weight` was dropped from the export with no skip reason.
 * - **A unit or a tag the import refuses, written raw.** A unit longer than the UCUM code bound was written as a `cdt:ucum` literal; the writer
 *   printed `@` and any tag it was handed. The record form writes nothing of such a unit and names it; the writer throws `RdfWriteError` for a
 *   tag that is no well-formed language tag.
 *
 * Run: node --test testing/standalone/an-rdf-export-never-writes-what-its-shapes-or-its-readers-cannot-hold.test.js (after the server build)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { shaclResults } from './_rdf-shacl-conformance.mjs';

const ser = await import('../../server/dist/rdf/serialize.js');
const mapper = await import('../../server/dist/rdf/record-triples.js');
const termIri = await import('../../server/dist/rdf/term-iri.js');
const shapesMod = await import('../../server/dist/rdf/schema-owl-shacl.js');

const CDT_UCUM = 'https://w3id.org/cdt/ucum';
const BASE = 'https://ythril.example.org/ld/s91x/';
const metaWith = (label, weight) => ({
  rdf: { enabled: true, base: BASE, vocab: `${BASE}vocab/`, baseEpoch: 0 },
  typeSchemas: {
    entity: {
      Product: {
        propertySchemas: {
          label: { type: 'string', carries: { kind: 'languages' }, ...label },
          weight: { type: 'number', carries: { kind: 'quantity', unit: 'kg' }, ...weight },
        },
      },
    },
  },
});
const META = metaWith({}, {});
const WEIGHT = termIri.resolveTermIri(META, 'entity', 'Product', 'weight');
const STAMPS = { createdAt: '2026-01-01T10:00:00Z', updatedAt: '2026-01-02T10:00:00Z' };
const product = (id, properties) => ({ _id: id, name: id, type: 'Product', tags: [], properties, ...STAMPS });
const formOf = (doc, meta = META) => mapper.recordTriples(meta, 'entity', doc, { edgeDetails: 'reification' });
const objectsOf = (quads, predicate) => quads.filter(q => q.predicate.value === predicate).map(q => q.object);
const named = (counts) => counts.skippedValues.map(v => `${v.key}|${v.reason}`).sort();

describe('the shapes of a marked property hold for the data the export writes', () => {
  const GRAPH = 'ab12'.repeat(16);
  const CHAIR = product('chair', { label: 'Chair', 'label@de': 'Stuhl', 'label@ar--rtl': 'kursi', weight: 600, 'weight@unit': 'g' });
  const cases = [
    ['an enum on a property in several languages', metaWith({ enum: ['Chair', 'Seat'] }, {})],
    ['a pattern on a property in several languages', metaWith({ pattern: '^[A-Z][a-z]+$' }, {})],
    ['an enum on a quantity', metaWith({}, { enum: [0.6, 1] })],
    ['a pattern on a quantity', metaWith({}, { pattern: '^[a-z]+$' })],
  ];
  for (const [what, meta] of cases) {
    it(`${what}: a conforming record conforms`, async () => {
      assert.deepEqual(await shaclResults(shapesMod.schemaGraph(meta, GRAPH).quads, formOf(CHAIR, meta).quads), []);
    });
  }
  it('an enum still refuses the plain value outside it, and a quantity its decimal outside it', async () => {
    const meta = metaWith({ enum: ['Seat'] }, { enum: [1] });
    const results = await shaclResults(shapesMod.schemaGraph(meta, GRAPH).quads, formOf(CHAIR, meta).quads);
    // The plain "Chair" is no member of ['Seat'] and the decimal 0.6 none of [1]: the string member and the number members fail, so each property's choice fails.
    assert.equal(results.filter(r => /OrConstraintComponent/.test(r)).length, 2, `no enum is held: ${results.join()}`);
    assert.equal(new Set(results.map(r => r.split('|')[0])).size, 1, 'one record is named');
  });
});

describe('every value the record form leaves out is named', () => {
  it('a stored weight@unit with no weight is named companion-refused', () => {
    const { quads, counts } = formOf(product('orphan', { 'weight@unit': 'g' }));
    assert.deepEqual(named(counts), ['weight@unit|companion-refused']);
    assert.deepEqual(objectsOf(quads, WEIGHT), []);
  });
  it('a weight@unit beside a null weight is named too', () => {
    const { counts } = formOf(product('orphan', { weight: null, 'weight@unit': 'g' }));
    assert.deepEqual(named(counts), ['weight@unit|companion-refused']);
  });
  it('a unit beside its weight is written with it and named by nothing', () => {
    const { counts } = formOf(product('whole', { weight: 600, 'weight@unit': 'g' }));
    assert.deepEqual(named(counts), []);
  });
});

describe('the export writes no unit longer than a UCUM code', () => {
  it('a 70-character unit writes no cdt:ucum literal and is named unit-not-convertible', () => {
    const unit = 'a'.repeat(70);
    const { quads, counts } = formOf(product('long', { weight: 5, 'weight@unit': unit }));
    assert.equal(objectsOf(quads, WEIGHT).filter(o => o.datatype === CDT_UCUM).length, 0, JSON.stringify(objectsOf(quads, WEIGHT)));
    assert.deepEqual(named(counts), ['weight|unit-not-convertible']);
  });
  it('a unit of exactly the bound that does not convert keeps its UCUM literal alone, as before', () => {
    const { quads } = formOf(product('edge', { weight: 5, 'weight@unit': 'm' }));
    assert.deepEqual(objectsOf(quads, WEIGHT), [{ kind: 'literal', value: '5 m', datatype: CDT_UCUM }]);
  });
});

describe('the writer prints a tag only when it is a well-formed language tag', () => {
  const S = { kind: 'iri', value: 'http://ex.org/s' };
  const P = { kind: 'iri', value: 'http://ex.org/p' };
  const one = (language) => ({ quads: [{ subject: S, predicate: P, object: { kind: 'literal', value: 'x', language } }] });
  const write = (format, batch) => {
    const w = ser.createRdfWriter(format, { directional: true });
    w.open();
    return w.write(batch);
  };
  for (const language of ['de de', 'en"x', '-de', 'de-', 'de--up', '@x', 'd\ne']) {
    for (const format of ['turtle', 'trig', 'nquads', 'jsonld']) {
      it(`${format}: ${JSON.stringify(language)} is refused with RdfWriteError`, () => {
        assert.throws(() => write(format, one(language)), err => err instanceof ser.RdfWriteError);
      });
    }
  }
  for (const language of ['de', 'en-GB', 'zh-Hant-TW', 'ar--rtl', 'en-gb--ltr', 'x-private']) {
    it(`${JSON.stringify(language)} is written`, () => {
      assert.match(write('nquads', one(language)), /"x"@/);
    });
  }
});
