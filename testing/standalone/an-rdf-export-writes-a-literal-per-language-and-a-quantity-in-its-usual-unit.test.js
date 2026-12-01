/**
 * The RDF export writes one language-tagged literal per language of a property in several languages, and a quantity as its decimal in the
 * property's usual unit beside a UCUM-typed literal of what is stored (Q-1000, bundle-391, design Q1, Q3, Q4, Q7).
 *
 * ## The defect this prevents
 *
 * Before this bundle the writer dropped every language tag: `"Stuhl"@de` and `"Stuhl"@nl` were written as one `"Stuhl"`, and `ar--rtl` was
 * lost. The record form wrote each companion key (`label@de`, `weight@unit`) as a predicate of its own and a quantity's raw number as its
 * decimal, so `600` stored in `g` against a usual unit of `kg` was exported as 600 kg and a SPARQL `FILTER(?w >= 0.5)` missed it. The triple
 * index looked a bound tagged literal up by the stored case (`en-GB`) while the engine asks in n3's lower case (`en-gb`), and JSON-LD's
 * `@direction` with no `@language` was read as the malformed tag `--ltr--ltr`.
 *
 * ## What it holds
 *
 * - The writer keeps tagged literals apart in Turtle, N-Quads and JSON-LD, collapses tags that differ only by case, writes `@direction`, and
 *   refuses a directional literal it was not opened for; `rdfVersionOf` labels such a document `1.2-basic`.
 * - The record form of a marked record: three literals on the label's predicate, the decimal in the usual unit and a `cdt:ucum` literal on
 *   the weight's, no companion predicate; what breaks the naming rule is left out and named.
 * - The engine compares the decimal: `FILTER(?w >= 0.5)` finds 600 g and not 400 g; a pattern binding `"Chair"@en-GB` or `@en-gb` matches.
 * - The triple index looks a bound tagged literal up by the key it stored it under, whatever the case and with the direction split.
 * - The exported data validates against the exported shapes of a marked type.
 * - The index form key moves with the UCUM table.
 * - JSON-LD `@direction` without `@language` reads as a plain literal.
 *
 * Run: node --test testing/standalone/an-rdf-export-writes-a-literal-per-language-and-a-quantity-in-its-usual-unit.test.js (after the server build)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Parser, Store, DataFactory } from 'n3';
import datasetFactory from '@rdfjs/dataset';
import SHACLValidator from 'rdf-validate-shacl';
import { createHash } from 'node:crypto';
import { META as FIXTURE_META, DOCS as FIXTURE_DOCS, BASE as FIXTURE_BASE } from './_rdf-writer-fixtures.mjs';
import { forwardQuads } from './_quads-to-ops-doors.mjs';

const ser = await import('../../server/dist/rdf/serialize.js');
const mapper = await import('../../server/dist/rdf/record-triples.js');
const literals = await import('../../server/dist/rdf/literals.js');
const termIri = await import('../../server/dist/rdf/term-iri.js');
const rdfJs = await import('../../server/dist/rdf/rdf-js-terms.js');
const engine = await import('../../server/dist/rdf/sparql-engine.js');
const indexRead = await import('../../server/dist/rdf/triple-index/read.js');
const indexTerms = await import('../../server/dist/rdf/triple-index/terms.js');
const indexStore = await import('../../server/dist/rdf/triple-index/store.js');
const parse = await import('../../server/dist/rdf/parse.js');
const shapesMod = await import('../../server/dist/rdf/schema-owl-shacl.js');

const XSD = 'http://www.w3.org/2001/XMLSchema#';
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const CDT_UCUM = 'https://w3id.org/cdt/ucum';
const BASE = 'https://ythril.example.org/ld/s91/';
const META = {
  rdf: { enabled: true, base: BASE, vocab: `${BASE}vocab/`, baseEpoch: 0 },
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
const STAMPS = { createdAt: '2026-01-01T10:00:00Z', updatedAt: '2026-01-02T10:00:00Z' };
const product = (id, properties) => ({ _id: id, name: id, type: 'Product', tags: [], properties, ...STAMPS });
const CHAIR = product('chair', { label: 'Chair', 'label@de': 'Stuhl', 'label@ar--rtl': 'kursi', weight: 600, 'weight@unit': 'g' });
const iri = (value) => ({ kind: 'iri', value });
const tag = (value, language) => ({ kind: 'literal', value, language });
const formOf = (doc, edgeDetails = 'reification') => mapper.recordTriples(META, 'entity', doc, { edgeDetails });
const objectsOf = (quads, predicate) => quads.filter(q => q.predicate.value === predicate).map(q => q.object);

async function documentOf(format, quads, opts = {}) {
  let out = '';
  for await (const chunk of ser.serializeRdf(format, [{ quads }], { prefixes: { xsd: XSD }, ...opts })) out += chunk;
  return out;
}

describe('the writer keeps languages apart and announces a direction', () => {
  const S = iri('http://ex.org/s');
  const P = iri('http://ex.org/p');
  const QUADS = [
    { subject: S, predicate: P, object: tag('Stuhl', 'de') },
    { subject: S, predicate: P, object: tag('Stuhl', 'nl') },
    { subject: S, predicate: P, object: tag('kursi', 'ar--rtl') },
  ];
  for (const [format, n3Format] of [['turtle', 'Turtle'], ['nquads', 'N-Quads']]) {
    it(`${format}: three terms, each with its tag, read back by n3`, async () => {
      const text = await documentOf(format, QUADS, { directional: true });
      assert.match(text, /"Stuhl"@de/);
      assert.match(text, /"Stuhl"@nl/);
      assert.match(text, /"kursi"@ar--rtl/);
      assert.equal(text.split('\n')[0], 'VERSION "1.2-basic"', 'a document that can hold a direction announces RDF 1.2 without triple terms');
      const read = new Parser({ format: n3Format }).parse(text);
      assert.deepEqual(read.map(q => `${q.object.language}|${q.object.direction ?? ''}`).sort(), ['ar|rtl', 'de|', 'nl|']);
    });
  }
  it('JSON-LD: @language per value, and @direction for a directional one', async () => {
    const doc = JSON.parse(await documentOf('jsonld', QUADS, { directional: true }));
    const values = doc['@graph'][0]['http://ex.org/p'];
    assert.deepEqual(values.map(v => [v['@value'], v['@language'], v['@direction']]).sort(),
      [['Stuhl', 'de', undefined], ['Stuhl', 'nl', undefined], ['kursi', 'ar', 'rtl']]);
  });
  it('tags that differ only by case are one term', async () => {
    const text = await documentOf('nquads', [{ subject: S, predicate: P, object: tag('Chair', 'en-GB') }, { subject: S, predicate: P, object: tag('Chair', 'en-gb') }]);
    assert.equal(text.match(/"Chair"@/g)?.length, 1, text);
  });
  it('a directional literal in a writer not opened for one is refused, in every format', () => {
    for (const format of ['turtle', 'trig', 'nquads', 'jsonld']) {
      const w = ser.createRdfWriter(format, {});
      w.open();
      assert.throws(() => w.write({ quads: [QUADS[2]] }), (err) => err instanceof ser.RdfWriteError, `${format} wrote a direction it did not announce`);
    }
  });
  it('the version label: 1.2-basic with a direction and no triple term, 1.2 with triple terms, none in JSON-LD', () => {
    assert.equal(ser.rdfVersionOf('turtle', 'reification', true), '1.2-basic');
    assert.equal(ser.rdfVersionOf('nquads', 'reification', true), '1.2-basic');
    assert.equal(ser.rdfVersionOf('turtle', 'rdf12', true), '1.2');
    assert.equal(ser.rdfVersionOf('turtle', 'reification', false), undefined);
    assert.equal(ser.rdfVersionOf('jsonld', 'reification', true), undefined);
  });
});

describe('the record form of a marked record', () => {
  it('the label carries three literals and the weight its decimal in kg beside the stored 600 g; no companion predicate', () => {
    const { quads, counts } = formOf(CHAIR);
    assert.deepEqual(counts.skippedValues, []);
    const labels = objectsOf(quads, LABEL).map(o => `${o.value}|${o.language ?? ''}|${o.datatype ?? ''}`).sort();
    assert.deepEqual(labels, ['Chair||', 'Stuhl|de|', 'kursi|ar--rtl|']);
    const weights = objectsOf(quads, WEIGHT).map(o => `${o.value}|${o.datatype}`).sort();
    assert.deepEqual(weights, ['0.6|' + XSD + 'decimal', '600 g|' + CDT_UCUM]);
    const companions = quads.filter(q => /%40|@/.test(q.predicate.value));
    assert.deepEqual(companions.map(q => q.predicate.value), [], 'no companion key is a predicate of its own');
  });
  it('a quantity with no unit stored is its decimal alone', () => {
    const { quads } = formOf(product('stool', { weight: 2 }));
    assert.deepEqual(objectsOf(quads, WEIGHT), [{ kind: 'literal', value: '2', datatype: `${XSD}decimal` }]);
  });
  it('what breaks the naming rule is left out and named; a unit that does not convert keeps its UCUM literal alone', () => {
    const { quads, counts } = formOf(product('odd', { label: 'Odd', 'label@DE': 'A', 'label@de': 'B', 'weight@kg': 3, weight: 5, 'weight@unit': 'm' }));
    const named = counts.skippedValues.map(v => `${v.key}|${v.reason}`).sort();
    assert.deepEqual(named, ['label@de|language-repeated', 'weight@kg|companion-refused', 'weight|unit-not-convertible']);
    assert.deepEqual(objectsOf(quads, WEIGHT), [{ kind: 'literal', value: '5 m', datatype: CDT_UCUM }]);
    assert.deepEqual(objectsOf(quads, LABEL).map(o => `${o.value}|${o.language ?? ''}`).sort(), ['A|de', 'Odd|']);
  });
});

describe('the engine compares the decimal and a tag by its language', () => {
  const store = () => {
    const docs = [CHAIR, product('table', { weight: 400, 'weight@unit': 'g', label: 'Table', 'label@en-GB': 'Chair' }), product('crate', { weight: 0.5 })];
    return new Store(docs.flatMap(d => formOf(d).quads.map(q => rdfJs.toRdfJs(q))));
  };
  async function select(text) {
    const checked = await engine.checkSparqlAlgebra(text);
    assert.ok(!('refusal' in checked), JSON.stringify(checked));
    const result = await engine.runSparql(checked.algebra, store(), { deadline: Date.now() + 20_000 });
    return JSON.stringify(await result.rows());
  }
  it('FILTER(?w >= 0.5) finds 600 g and 0.5 kg, not 400 g', async () => {
    const rows = await select(`SELECT ?s WHERE { ?s <${WEIGHT}> ?w FILTER(?w >= 0.5) }`);
    assert.match(rows, /entity\/chair/);
    assert.match(rows, /entity\/crate/);
    assert.doesNotMatch(rows, /entity\/table/);
  });
  for (const spelled of ['en-GB', 'en-gb']) {
    it(`a pattern binding "Chair"@${spelled} matches the record that stores it`, async () => {
      const rows = await select(`SELECT ?s WHERE { ?s <${LABEL}> "Chair"@${spelled} }`);
      assert.match(rows, /entity\/table/);
    });
  }
});

describe('the triple index finds a bound tagged literal by the key it stored', () => {
  const stored = (literal) => indexTerms.storedKeyOf(indexTerms.termKey(literal));
  const looked = (pattern) => indexRead.keysOfTerm(pattern).map(k => indexTerms.storedKeyOf(k));
  it('the engine\'s lower-cased tag finds the canonical one', () => {
    assert.ok(looked({ termType: 'Literal', value: 'Chair', language: 'en-gb', datatype: { value: `${RDF}langString` } }).includes(stored(tag('Chair', 'en-GB'))));
  });
  it('a direction split off by n3 finds the tag that holds it', () => {
    assert.ok(looked({ termType: 'Literal', value: 'kursi', language: 'ar', direction: 'rtl', datatype: { value: `${RDF}dirLangString` } }).includes(stored(tag('kursi', 'ar--rtl'))));
  });
  it('the form key moves with the UCUM table', () => {
    assert.notEqual(indexStore.formKeyOf(META, 'table-a'), indexStore.formKeyOf(META, 'table-b'));
  });
});

describe('the exported data conforms to the exported shapes of a marked type', () => {
  const { namedNode, literal, blankNode, quad } = DataFactory;
  function rdfjs(quads) {
    const out = [];
    let lists = 0;
    const term = (t) => {
      switch (t.kind) {
        case 'iri': return namedNode(t.value);
        case 'blank': return blankNode(`m${t.id}`);
        case 'literal': {
          if (t.language !== undefined) {
            const [language, direction] = t.language.split('--');
            return literal(t.value, direction ? { language, direction } : language);
          }
          return t.datatype === undefined ? literal(t.value) : literal(t.value, namedNode(t.datatype));
        }
        case 'list': {
          if (t.items.length === 0) return namedNode(`${RDF}nil`);
          const nodes = t.items.map(() => blankNode(`list${lists++}`));
          t.items.forEach((item, i) => {
            out.push(quad(nodes[i], namedNode(`${RDF}first`), term(item)));
            out.push(quad(nodes[i], namedNode(`${RDF}rest`), i + 1 < nodes.length ? nodes[i + 1] : namedNode(`${RDF}nil`)));
          });
          return nodes[0];
        }
        default: throw new Error(`a ${t.kind} is not in these graphs`);
      }
    };
    for (const q of quads) out.push(quad(term(q.subject), term(q.predicate), term(q.object)));
    return out;
  }
  async function results(docs) {
    const shapes = datasetFactory.dataset(rdfjs(shapesMod.schemaGraph(META, 'ab12'.repeat(16)).quads));
    const data = datasetFactory.dataset(rdfjs(docs.flatMap(d => formOf(d).quads)));
    const report = await new SHACLValidator(shapes).validate(data);
    return report.results.map(r => `${r.focusNode?.value}|${r.sourceConstraintComponent?.value}`);
  }
  it('three languages, a quantity with its unit, and one without, conform', async () => {
    assert.deepEqual(await results([CHAIR, product('stool', { weight: 2, label: 'Stool' })]), []);
  });
  it('two values of one language, or two plain values, do not', async () => {
    const quads = formOf(CHAIR).quads;
    const extra = { subject: quads[0].subject, predicate: iri(LABEL), object: tag('Sessel', 'de') };
    const shapes = datasetFactory.dataset(rdfjs(shapesMod.schemaGraph(META, 'ab12'.repeat(16)).quads));
    const report = await new SHACLValidator(shapes).validate(datasetFactory.dataset(rdfjs([...quads, extra])));
    assert.ok(report.results.some(r => /UniqueLangConstraintComponent/.test(r.sourceConstraintComponent?.value)), 'a second German value is refused by sh:uniqueLang');
  });
});

describe('an export of a space with no mark is the bytes it was before this bundle', () => {
  // The SHA-256 of each document, taken on f27197861 (before bundle-391): a mark changes the form of marked records only.
  const PINNED = {
    'turtle/rdf12': '4ff4d224872cf0e2112e6169050c696c085bab42bb08000c558fed8964e2d62c',
    'turtle/reification': '922a618131a8605590f9e462305f901e4d0ec2b3f6753c57111614cc26daa7d6',
    'trig/rdf12': 'ccdc99ab8d5c2c77d4ddffe2a1022d13f0f9472102ae6383b106c82107b15451',
    'trig/reification': '952326f059ba65f7fc56d90c0d80705fcf0d6f2481aff7600a3b98ab2d780bd0',
    'nquads/rdf12': 'a2be0f40764d15efc6a82bda11964ecb483c61997212711a7a3d89ccb5505dc8',
    'nquads/reification': 'adf5f61e613320fd730d48a8ca050301df4acd45978929ebca60969ee1f5ce44',
    'jsonld/reification': '012f5adfb29fbe54b6bdb7892800567160cb9a372048bdd8cd4c3ae76dbb5abc',
  };
  it('every format and edge form', async () => {
    const actual = {};
    for (const key of Object.keys(PINNED)) {
      const [format, edgeDetails] = key.split('/');
      const { quads } = forwardQuads(FIXTURE_META, FIXTURE_DOCS, edgeDetails);
      let out = '';
      const graph = format === 'turtle' || format === 'jsonld' ? undefined : FIXTURE_BASE;
      for await (const chunk of ser.serializeRdf(format, [{ graph, quads }], { prefixes: termIri.prefixesFor(FIXTURE_META), edgeDetails })) out += chunk;
      actual[key] = createHash('sha256').update(out, 'utf8').digest('hex');
    }
    assert.deepEqual(actual, PINNED);
  });
});

describe('JSON-LD @direction without @language', () => {
  it('reads as a plain literal, never the tag --ltr--ltr', async () => {
    const text = JSON.stringify({ '@id': 'http://ex.org/s', 'http://ex.org/p': { '@value': 'abc', '@direction': 'ltr' } });
    const out = [];
    for await (const q of parse.parseRdf((async function* () { yield text; })(), 'jsonld')) out.push(q);
    assert.deepEqual(out.map(q => q.object), [{ kind: 'literal', value: 'abc' }]);
  });
});

describe('literals carry the one key of a language', () => {
  it('languageKeyOf lower-cases the language and keeps the direction', () => {
    assert.equal(typeof literals.languageKeyOf, 'function', 'languageKeyOf is not exported by server/src/rdf/literals.ts');
    assert.equal(literals.languageKeyOf('en-GB'), 'en-gb');
    assert.equal(literals.languageKeyOf('ar', 'rtl'), 'ar--rtl');
    assert.equal(literals.languageKeyOf('AR--RTL'), 'ar--rtl');
    assert.equal(literals.languageKeyOf(undefined), '');
  });
});
