/**
 * The import reads a property a record states at the addresses of several of its types as one value, and answers what it cannot join by the
 * reason that names it (bundle-277, R4-4, L4-3, L4-4, L4-7; the H2 design answer).
 *
 * ## The rule
 *
 * - One value at several addresses is the property; one address alone is enough.
 * - A plain property with two different values at two addresses is `inherited-values-differ`: refused in a strict import, recorded in warn and off
 *   with the property left out (L4-3: the strict half is the H2 spec's S2).
 * - A property with a mark (`carries`: languages or quantity) is not joined: two different values at two addresses are `several-values`, refused in
 *   every mode (L4-4), and the same value at both reads as one (L4-7: the round trip of the record form).
 * - A property with no mark whose value carries a unit is answered by the reason that names the mark, whether it is stated at one address or at two
 *   (R4-4: two quads of one value gave `several-values`, and the value was lost).
 * - A property with no mark whose values differ across two addresses (a unit value and a plain one, two texts, two tags) is `inherited-values-differ`, and in
 *   warn the property is left out whole, its tagged and unit keys too (R6-3: it was `several-values`, or the unit value was kept).
 * - Such values are compared per language (a tag spelled `en` and `EN` is one) and the untagged and unit values apart: when one address holds every other's
 *   values, a language only that address states is its value, as a value one address alone states is; a language at each address, or a tagged value at one
 *   and a plain one at the other, is two values (F3, U1 of round 8).
 *
 * The translation reads the effective meta (the hierarchy folded in), as the import does: `resolveMetaRefs`.
 *
 * Run: node --test testing/standalone/a-property-at-several-addresses-is-read-as-one-value.test.js (after both builds)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { contextFor, groupsOf } from './_quads-to-ops-doors.mjs';

const { recordTriples } = await import('../../server/dist/rdf/record-triples.js');
const { quadsToOps, recordKey } = await import('../../server/dist/rdf/quads-to-ops.js');
const { addressNames } = await import('../../server/dist/rdf/term-reverse.js');
const { resolveMetaRefs } = await import('../../server/dist/spaces/schema-validation.js');

const BASE = 'https://ythril.example.org/ld/space-h2b/';
const VOCAB = `${BASE}vocab/`;
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const LABEL = 'http://www.w3.org/2000/01/rdf-schema#label';
const CDT_UCUM = 'https://w3id.org/cdt/ucum';
const XSD_DECIMAL = 'http://www.w3.org/2001/XMLSchema#decimal';
const rdf = { enabled: true, base: BASE, vocab: VOCAB, baseEpoch: 0 };
const meta = (entity, mode = 'strict') => ({ rdf, validationMode: mode, typeSchemas: { entity } });
const at = (type, prop) => `${VOCAB}entity/${type}#${prop}`;
const classOf = (type) => `${VOCAB}entity/${type}`;
const iri = (value) => ({ kind: 'iri', value });
const lit = (value, datatype) => ({ kind: 'literal', value, ...(datatype === undefined ? {} : { datatype }) });
const q = (s, p, o) => ({ subject: iri(s), predicate: iri(p), object: typeof o === 'string' ? iri(o) : o });
const X = 'http://ex.org/x';

/** `quads` translated as a file of this space: the operations and the reasons, and that every statement is accounted for. */
function translate(m, quads, { stored = [], minted = [[X, 'm-x']] } = {}) {
  const names = addressNames(m);
  const ctx = contextFor({
    meta: resolveMetaRefs(m), names, quads, mode: m.validationMode,
    stored: new Map(stored.map(id => [recordKey('entity', id), { doc: { _id: id } }])),
    minted: new Map(minted.map(([key, id]) => [key, { kind: 'entity', id }])),
  });
  const ops = [];
  const reasons = [];
  let taken = 0;
  let notTaken = 0;
  for (const group of groupsOf(quads, names)) {
    const out = quadsToOps(group, ctx);
    ops.push(...out.ops);
    reasons.push(...out.reasons);
    taken += out.taken;
    notTaken += out.notTaken.length;
  }
  const inReasons = reasons.reduce((n, r) => n + r.quads.length, 0);
  assert.equal(taken + notTaken + inReasons, quads.length, 'every statement is taken, left out or in a reason');
  return { ops, reasons };
}

/** A file of one Employee that states the property `p` at Person's address with `a` and at Worker's with `b` (an absent value states nothing). */
const file = (p, a, b) => [
  q(X, RDF_TYPE, classOf('Employee')), q(X, LABEL, lit('Xan')),
  ...(a ?? []).map(o => q(X, at('Person', p), o)),
  ...(b ?? []).map(o => q(X, at('Worker', p), o)),
];

const diamond = (props, mode) => meta({
  Person: { propertySchemas: { ...props } },
  Worker: { propertySchemas: { ...props } },
  Employee: { subTypeOf: ['Person', 'Worker'] },
}, mode);

describe('L4-3 two values of a plain property at two addresses, in warn and off', () => {
  for (const mode of ['warn', 'off']) {
    it(`${mode}: inherited-values-differ is recorded, the property is left out, every statement is answered`, () => {
      const m = diamond({ name2: { type: 'string' } }, mode);
      const { ops, reasons } = translate(m, file('name2', [lit('a')], [lit('b')]));
      assert.deepEqual(reasons.map(r => r.code), ['inherited-values-differ']);
      assert.equal(reasons[0].outcome, 'recorded');
      assert.equal(reasons[0].quads.length, 2);
      assert.equal(ops[0]?.fields?.properties?.name2, undefined, 'the property is left out');
    });
  }

  it('strict: refused, for the control', () => {
    const { reasons } = translate(diamond({ name2: { type: 'string' } }, 'strict'), file('name2', [lit('a')], [lit('b')]));
    assert.deepEqual(reasons.map(r => `${r.code}:${r.outcome}`), ['inherited-values-differ:refused']);
  });
});

describe('L4-4 a marked property at two addresses is not joined', () => {
  const marked = { label: { type: 'string', carries: { kind: 'languages' } } };

  for (const mode of ['strict', 'warn', 'off']) {
    it(`${mode}: two different values are several-values, refused`, () => {
      const { reasons } = translate(diamond(marked, mode), file('label', [lit('Chair')], [lit('Seat')]));
      assert.ok(reasons.some(r => r.code === 'several-values' && r.outcome === 'refused'), JSON.stringify(reasons.map(r => `${r.code}:${r.outcome}`)));
      assert.ok(!reasons.some(r => r.code === 'inherited-values-differ'), 'a marked property is no inherited-values-differ');
    });
  }

  it('the same value at both addresses is one value', () => {
    const { ops, reasons } = translate(diamond(marked, 'strict'), file('label', [lit('Chair')], [lit('Chair')]));
    assert.deepEqual(reasons, []);
    assert.deepEqual(ops[0]?.fields?.properties, { label: 'Chair' });
  });
});

describe('L4-7 a marked property in a diamond reads back what the record form wrote', () => {
  const m = diamond({
    label: { type: 'string', carries: { kind: 'languages' } },
    weight: { type: 'number', carries: { kind: 'quantity', unit: 'kg' } },
  });

  function propertiesBack(doc) {
    const quads = recordTriples(m, 'entity', doc, { edgeDetails: 'rdf12', era: {} }).quads;
    const { ops, reasons } = translate(m, quads, { stored: [doc._id] });
    assert.deepEqual(reasons.map(r => r.code), [], 'the record form read back with reasons');
    return ops.find(op => op.id === doc._id)?.fields?.properties;
  }

  it('languages: every tagged value comes back, from the statements at both addresses', () => {
    const doc = { _id: 'e1', name: 'Eve', type: 'Employee', properties: { label: 'Chair', 'label@de': 'Stuhl' } };
    assert.deepEqual(propertiesBack(doc), doc.properties);
  });

  it('quantity: the value and its unit come back', () => {
    const doc = { _id: 'e1', name: 'Eve', type: 'Employee', properties: { weight: 600, 'weight@unit': 'g' } };
    assert.deepEqual(propertiesBack(doc), doc.properties);
  });
});

describe('R4-4 a unit-carrying value of a property with no mark, at two addresses', () => {
  const plain = { weight: { type: 'number' } };
  const kg = lit('2 kg', CDT_UCUM);

  it('one address: property-not-marked-as-quantity, and in warn the value is kept', () => {
    const { ops, reasons } = translate(diamond(plain, 'warn'), file('weight', [kg], undefined));
    assert.deepEqual(reasons.map(r => r.code), ['property-not-marked-as-quantity']);
    assert.equal(ops[0]?.fields?.properties?.weight, 2);
  });

  it('two addresses with the one value: the same reason, not several-values, and the value is kept in warn', () => {
    const { ops, reasons } = translate(diamond(plain, 'warn'), file('weight', [kg, lit('2', XSD_DECIMAL)], [kg, lit('2', XSD_DECIMAL)]));
    assert.ok(!reasons.some(r => r.code === 'several-values'), `several-values: ${JSON.stringify(reasons.map(r => r.code))}`);
    assert.ok(reasons.some(r => r.code === 'property-not-marked-as-quantity'), JSON.stringify(reasons.map(r => r.code)));
    assert.equal(ops[0]?.fields?.properties?.weight, 2, 'the value is lost');
  });

  // R6-3 (06f: two values of one property at two addresses are `inherited-values-differ`, the property left out in warn): was `several-values`.
  it('two addresses with two different values are inherited-values-differ, and the property is left out in warn', () => {
    const { ops, reasons } = translate(diamond(plain, 'warn'), file('weight', [kg], [lit('3 kg', CDT_UCUM)]));
    assert.ok(reasons.some(r => r.code === 'inherited-values-differ'), JSON.stringify(reasons.map(r => r.code)));
    assert.deepEqual(['weight', 'weight@unit'].filter(k => k in (ops[0]?.fields?.properties ?? {})), [], 'the property is not left out');
  });
});

// F3, U1 (round 8; 06f: "one value at both, or at one alone, is its value; two values are refused"): the values of an unmarked property are compared per
// language and the plain or unit value apart; where one address holds every other's values, a language only it states is its value, and a tag spelled in two
// cases is one language.
describe('F3 an unmarked property tagged in two languages, at two addresses', () => {
  const plain = { name2: { type: 'string' } };
  const tagged = (v, lang) => ({ kind: 'literal', value: v, language: lang });
  const keys = (ops) => Object.keys(ops[0]?.fields?.properties ?? {}).sort();

  it('a language only one address states is kept, beside the one both state', () => {
    const { ops, reasons } = translate(diamond(plain, 'warn'), file('name2', [tagged('a', 'en'), tagged('b', 'de')], [tagged('a', 'en')]));
    assert.ok(!reasons.some(r => r.code === 'inherited-values-differ'), `inherited-values-differ: ${JSON.stringify(reasons.map(r => r.code))}`);
    assert.deepEqual(keys(ops), ['name2@de', 'name2@en'], 'a language was left out');
    assert.deepEqual([ops[0].fields.properties['name2@en'], ops[0].fields.properties['name2@de']], ['a', 'b']);
  });

  it('two values of one language at two addresses still differ, and the property is left out', () => {
    const { ops, reasons } = translate(diamond(plain, 'warn'), file('name2', [tagged('a', 'en')], [tagged('b', 'en')]));
    assert.ok(reasons.some(r => r.code === 'inherited-values-differ'), JSON.stringify(reasons.map(r => r.code)));
    assert.deepEqual(keys(ops), [], 'the property is not left out');
  });

  it('a language at each address, neither holding the other\'s, is two values: they differ (06f: two values)', () => {
    const { ops, reasons } = translate(diamond(plain, 'warn'), file('name2', [tagged('a', 'en')], [tagged('b', 'de')]));
    assert.ok(reasons.some(r => r.code === 'inherited-values-differ'), JSON.stringify(reasons.map(r => r.code)));
    assert.deepEqual(keys(ops), [], 'the property is not left out');
  });

  it('a tag spelled in two cases is one language: the same value is one value', () => {
    const { ops, reasons } = translate(diamond(plain, 'warn'), file('name2', [tagged('a', 'en')], [tagged('a', 'EN')]));
    assert.ok(!reasons.some(r => r.code === 'inherited-values-differ'), `inherited-values-differ: ${JSON.stringify(reasons.map(r => r.code))}`);
    assert.deepEqual(keys(ops), ['name2@en']);
  });
});

describe('R5-2 a unit-carrying value at one address and a plain value at another, of a property with no mark', () => {
  const plain = { w: { type: 'number' } };
  const kg = lit('5 kg', CDT_UCUM);
  const seven = lit('7', XSD_DECIMAL);
  const words = (reasons) => JSON.stringify(reasons.map(r => `${r.code}:${r.outcome}:${r.quads.map(x => x.object.value).join('|')}`));

  for (const [where, a, b] of [['first', [kg], [seven]], ['second', [seven], [kg]]]) {
    // R6-3 (06f: differing values at two addresses are `inherited-values-differ` and the property is left out in warn): the unit value was kept and the
    // plain one answered `property-not-marked-as-quantity`.
    it(`the unit at the ${where} address: the two values differ, so the reason says so over both and the property is left out in warn`, () => {
      const { ops, reasons } = translate(diamond(plain, 'warn'), file('w', a, b));
      const differ = reasons.filter(r => r.code === 'inherited-values-differ');
      assert.equal(differ.length, 1, `no single inherited-values-differ: ${words(reasons)}`);
      assert.ok(['5 kg', '7'].every(v => differ[0].quads.some(x => x.object.value === v)), `the reason does not cover both values: ${words(reasons)}`);
      assert.deepEqual(['w', 'w@unit'].filter(k => k in (ops[0]?.fields?.properties ?? {})), [], 'the property is not left out');
    });
  }
});
