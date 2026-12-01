/**
 * The RDF import stores language-tagged and UCUM-typed literals as companion keys, under the mode table, and an export then import gives back
 * the same records (Q-1001, bundle-391, design Q2, Q5, Q6, Q8).
 *
 * ## The defect this prevents
 *
 * Before this bundle a file holding `"Chair"`, `"Stuhl"@de` and `"kursi"@ar--rtl` on one property, or `"600 g"^^cdt:ucum` beside `0.6`, was
 * refused as `several-values` in every mode: nothing landed, and a space's own export could not be imported back into the records it came
 * from. A decimal stated alone onto a record that stores `weight@unit: g` would have been read as grams.
 *
 * ## What it holds
 *
 * - A marked type: three languages and a plain value land as four keys (a tag canonicalised); two values of one language are `several-values`;
 *   a UCUM literal with its echo lands as the stored value and unit, an echo that disagrees refuses in every mode, a decimal alone is in the
 *   usual unit, a converge of a decimal alone onto a stored unit states the usual unit, an unreadable UCUM lexical is `datatype-refused`, and a
 *   file of the earlier form (companion predicates, the raw number) gives the same record.
 * - An unmarked type: strict refuses with the named reasons; warn and off keep the keys the naming rule gives and record the reason.
 * - The inference marks a column of tagged literals as languages and a column of UCUM literals as a quantity in the unit the file's numbers are in (the first unit it reads when there is no number).
 * - The round trip: the record form written as Turtle and JSON-LD, read back and translated, states the record's properties.
 *
 * Run: node --test testing/standalone/an-rdf-import-reads-languages-and-units-into-companion-keys.test.js (after the server build)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fn, reverse, forwardQuads, groupsOf, contextFor, assertAccounted, iri, lit, tagged, q } from './_quads-to-ops-doors.mjs';
import { namesAt } from './_rdf-import-spool-doors.mjs';

const termIri = await import('../../server/dist/rdf/term-iri.js');
const translator = await import('../../server/dist/rdf/quads-to-ops.js');
const ser = await import('../../server/dist/rdf/serialize.js');
const parse = await import('../../server/dist/rdf/parse.js');
const infer = await import('../../server/dist/rdf/schema-from-data.js');
const reasons = await import('../../server/dist/rdf/import-reasons.js');

const XSD = 'http://www.w3.org/2001/XMLSchema#';
const CDT_UCUM = 'https://w3id.org/cdt/ucum';
const BASE = 'https://ythril.example.org/ld/s91/';
const metaWith = (marked) => ({
  rdf: { enabled: true, base: BASE, vocab: `${BASE}vocab/`, baseEpoch: 0 },
  validationMode: 'strict',
  typeSchemas: {
    entity: {
      Product: {
        propertySchemas: marked
          ? { label: { type: 'string', carries: { kind: 'languages' } }, weight: { type: 'number', carries: { kind: 'quantity', unit: 'kg' } } }
          : { label: { type: 'string' }, weight: { type: 'number' } },
      },
    },
  },
});
const MARKED = metaWith(true);
const UNMARKED = metaWith(false);
const SUBJECT = termIri.recordIri(MARKED, 'entity', 'p1');
const prop = (name) => termIri.resolveTermIri(MARKED, 'entity', 'Product', name);
const base = () => forwardQuads(MARKED, [['entity', { _id: 'p1', name: 'Chair', type: 'Product', tags: [] }]], 'reification').quads;
const ucum = (v) => lit(v, CDT_UCUM);
const dec = (v) => lit(v, `${XSD}decimal`);

/** The one operation and the reasons of the quads of `p1` with `extra` statements, in `mode`, against `meta`; `storedProps`: a converge. */
function translate(extra, { meta = MARKED, mode = 'strict', storedProps } = {}) {
  const quads = [...base(), ...extra.map(([p, o]) => q(SUBJECT, p, o))];
  const names = reverse.addressNames(meta);
  const stored = new Map([[translator.recordKey('entity', 'p1'), { doc: { _id: 'p1', ...(storedProps ? { properties: storedProps } : {}) }, links: {} }]]);
  const ctx = contextFor({ meta, names, quads, mode, stored });
  const groups = groupsOf(quads, names);
  assert.equal(groups.length, 1);
  const out = fn('quadsToOps')(groups[0], ctx);
  assertAccounted(groups[0], out, 'p1');
  return { op: out.ops[0], reasons: out.reasons.map(r => `${r.code}|${r.outcome}${r.kept ? '|kept' : ''}`).sort() };
}

describe('a marked type', () => {
  it('three languages and a plain value land as four keys, the tag in canonical case', () => {
    const { op, reasons: r } = translate([[prop('label'), lit('Chair')], [prop('label'), tagged('Stuhl', 'de')], [prop('label'), tagged('kursi', 'ar--rtl')], [prop('label'), tagged('Seat', 'en-gb')]]);
    assert.deepEqual(r, []);
    assert.deepEqual(op.fields.properties, { label: 'Chair', 'label@de': 'Stuhl', 'label@ar--rtl': 'kursi', 'label@en-GB': 'Seat' });
  });
  for (const [a, b] of [[['a', 'de'], ['b', 'DE']], [['a', 'ar'], ['b', 'ar--rtl']]]) {
    it(`"${a[0]}"@${a[1]} with "${b[0]}"@${b[1]} is several values of one language`, () => {
      const { reasons: r } = translate([[prop('label'), tagged(...a)], [prop('label'), tagged(...b)]]);
      assert.deepEqual(r, ['several-values|refused']);
    });
  }
  it('"600 g"^^cdt:ucum with its echo 0.6 lands as 600 in g, the echo taken', () => {
    const { op, reasons: r } = translate([[prop('weight'), ucum('600 g')], [prop('weight'), dec('0.6')]]);
    assert.deepEqual(r, []);
    assert.deepEqual(op.fields.properties, { weight: 600, 'weight@unit': 'g' });
  });
  for (const mode of ['strict', 'warn', 'off']) {
    it(`${mode}: an echo that disagrees refuses`, () => {
      const { reasons: r } = translate([[prop('weight'), ucum('600 g')], [prop('weight'), dec('0.7')]], { mode });
      assert.deepEqual(r, ['quantity-echo-disagrees|refused']);
    });
  }
  it('a decimal alone is the value in the usual unit, with no unit key', () => {
    const { op } = translate([[prop('weight'), dec('0.6')]]);
    assert.deepEqual(op.fields.properties, { weight: 0.6 });
  });
  it('a decimal alone converging onto a stored unit states the usual unit', () => {
    const { op } = translate([[prop('weight'), dec('0.6')]], { storedProps: { weight: 600, 'weight@unit': 'g' } });
    assert.deepEqual(op.fields.properties, { weight: 0.6, 'weight@unit': 'kg' });
  });
  it('"600 grams"^^cdt:ucum is no UCUM value', () => {
    const { reasons: r } = translate([[prop('weight'), ucum('600 grams')]]);
    assert.deepEqual(r, ['datatype-refused|refused']);
  });
  it('a file of the earlier form (companion predicates, the raw number) gives the same record', () => {
    const { op, reasons: r } = translate([[prop('label'), lit('Chair')], [prop('label@de'), lit('Stuhl')], [prop('weight'), dec('600')], [prop('weight@unit'), lit('g')]]);
    assert.deepEqual(r, []);
    assert.deepEqual(op.fields.properties, { label: 'Chair', 'label@de': 'Stuhl', weight: 600, 'weight@unit': 'g' });
  });
});

describe('an unmarked type', () => {
  const extra = [[prop('label'), lit('Chair')], [prop('label'), tagged('Stuhl', 'de')], [prop('weight'), ucum('600 g')], [prop('weight'), dec('0.6')]];
  it('strict refuses with the reasons that name the mark', () => {
    const { reasons: r } = translate(extra, { meta: UNMARKED });
    assert.ok(r.includes('property-not-marked-for-languages|refused'), r.join());
    assert.ok(r.includes('property-not-marked-as-quantity|refused'), r.join());
  });
  for (const mode of ['warn', 'off']) {
    it(`${mode}: keeps the keys the naming rule gives and records the reason`, () => {
      const { op, reasons: r } = translate(extra, { meta: UNMARKED, mode });
      assert.ok(r.includes('property-not-marked-for-languages|recorded|kept'), r.join());
      assert.ok(r.includes('property-not-marked-as-quantity|recorded|kept'), r.join());
      assert.deepEqual(op.fields.properties, { label: 'Chair', 'label@de': 'Stuhl', weight: 600, 'weight@unit': 'g' });
    });
  }
  it('every new reason is a row of the table, with its modes', () => {
    const t = reasons.IMPORT_REASONS;
    assert.deepEqual(t['property-not-marked-for-languages']?.refusesIn, ['strict']);
    assert.deepEqual(t['property-not-marked-as-quantity']?.refusesIn, ['strict']);
    assert.deepEqual(t['quantity-echo-disagrees']?.refusesIn, ['strict', 'warn', 'off']);
    assert.deepEqual(t['language-tag-invalid']?.refusesIn, ['strict']);
  });
});

describe('the inference marks languages and quantities', () => {
  const EX = 'http://data.example/';
  const file = [
    `<${EX}a> a <${EX}Product> ; <${EX}label> "Chair", "Stuhl"@de, "kursi"@ar--rtl ; <${EX}weight> "600 g"^^<${CDT_UCUM}> .`,
    `<${EX}b> a <${EX}Product> ; <${EX}label> "Table", "Tisch"@de ; <${EX}weight> "2 kg"^^<${CDT_UCUM}>, "2"^^<${XSD}decimal> .`,
  ].join('\n');
  it('a column of tagged text is languages, a column of UCUM values a quantity in the unit its echo is in (kg: 2 kg beside 2), though g is read first', async () => {
    const names = await namesAt('https://data.example.org/ld/infer91/');
    const quads = [];
    for await (const qd of parse.parseRdf((async function* () { yield file; })(), 'turtle')) quads.push(qd);
    const bySubject = new Map();
    for (const qd of quads) {
      const key = qd.subject.value;
      if (!bySubject.has(key)) bySubject.set(key, { key, subject: qd.subject, quads: [] });
      bySubject.get(key).quads.push(qd);
    }
    const groups = [...bySubject.values()];
    const source = { groups: async function* () { yield* groups; }, skip: new Set(), namesOf: () => names, blankNodes: 'refuse' };
    const classes = await infer.gatherClasses(source, { predicates: 1000, classes: 1000 });
    const out = await infer.inferFromData(source, classes, { typeSchemas: {}, names },
      { minSupport: 2, minConfidence: 0, functional: false, maxPredicates: 1000, maxPairs: 100000 });
    const productType = out.built.find(b => b.kind === 'entity' && b.name === 'Product');
    assert.ok(productType, JSON.stringify(out.inferred));
    const props = productType.def.propertySchemas;
    assert.deepEqual(props.label?.carries, { kind: 'languages' }, JSON.stringify(out.inferred));
    assert.equal(props.label?.type, 'string');
    assert.deepEqual(props.weight?.carries, { kind: 'quantity', unit: 'kg' }, JSON.stringify(out.inferred));
    assert.equal(props.weight?.type, 'number');
  });
});

describe('an export then import gives back the same records', () => {
  const DOC = { _id: 'p1', name: 'Chair', type: 'Product', tags: [], properties: { label: 'Chair', 'label@de': 'Stuhl', 'label@ar--rtl': 'kursi', 'label@en-GB': 'Seat', weight: 600, 'weight@unit': 'g' } };
  const DOC2 = { _id: 'p2', name: 'Stool', type: 'Product', tags: [], properties: { weight: 2 } };
  for (const format of ['turtle', 'jsonld']) {
    it(`${format}`, async () => {
      const { quads } = forwardQuads(MARKED, [['entity', DOC], ['entity', DOC2]], 'reification');
      let text = '';
      for await (const chunk of ser.serializeRdf(format, [{ quads }], { prefixes: termIri.prefixesFor(MARKED), directional: true })) text += chunk;
      const read = [];
      for await (const qd of parse.parseRdf((async function* () { yield text; })(), format)) read.push(qd);
      const names = reverse.addressNames(MARKED);
      const stored = new Map([['p1', DOC], ['p2', DOC2]].map(([id]) => [translator.recordKey('entity', id), { doc: { _id: id }, links: {} }]));
      const ctx = contextFor({ meta: MARKED, names, quads: read, stored });
      const got = {};
      for (const group of groupsOf(read, names)) {
        const out = fn('quadsToOps')(group, ctx);
        assert.deepEqual(out.reasons.map(r => r.code), [], `${format}: no reason`);
        for (const op of out.ops) got[op.id] = op.fields.properties;
      }
      assert.deepEqual(got, { p1: DOC.properties, p2: DOC2.properties });
    });
  }
});
