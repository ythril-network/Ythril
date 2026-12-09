/**
 * A property a type inherits is written at the address of every type that NAMES it along the hierarchy, so a record carries the value at the
 * path of every exported property shape that targets it (bundle-277, H2 design answer; findings R3-F1, R3-F2, R3-F4, D1, D3, G3-1).
 *
 * ## The rule
 *
 * - **A namer** of `p` is a declarer of `p` that sets an `iri` on it, or that has no strict ancestor (never its equivalents) declaring `p`. An
 *   equivalent counts like any type inherited from.
 * - **The addresses** of `p` for a record of `T` are the namers' addresses (an `iri`, else `<vocab><kind>/<N>#<p>`), de-duplicated, in the order
 *   `[T, ...inheritanceOrder(T)]`; no declarer, an edge, a file or an untyped record: `T`'s own. **The primary** is the first: a shape's path.
 * - A redeclaration with no `iri` narrows the ancestor's property and names no address: it gets a shape at the namer's path and no OWL axiom.
 *
 * ## The defects this prevents
 *
 * - S1 (R3-F1) a diamond `Employee ⊂ [Person, Worker]`, both declaring `name2`, Worker requiring it: the Employee record wrote `Person#name2` only
 *   and failed Worker's shape; SPARQL `?s <Worker#name2> ?v` did not find it.
 * - S2 an Employee stating two different values at the two addresses: one is chosen silently, unless the import refuses it.
 * - S3 (R3-F2) a narrowing `Employee.name2 {enum}`: two `rdfs:range` and no `rdfs:domain` on `Person#name2`, and the import named Employee's
 *   shape `no-field`, so the narrowing was lost on the round trip.
 * - S4 (D1) a narrowing with no `type` was a term clash (`property-types-differ`, `definitions-differ` under a library namespace).
 * - S5 a narrowing of an ancestor's `iri` property read back as the sub-type's own `iri`.
 * - S6 a sub-type giving the property an `iri` of its own: its record left the ancestor's required path empty.
 * - S7 (R3-F4) an ancestor's equivalent declaring the property: Person records wrote `Person#ssn`, Employee records `Human#ssn`.
 * - S8 two equivalents both declaring it: one address written, the other type's shape unmet.
 * - S9 (G3-1) a redeclaration named a prefix after the sub-type.
 * - S10 any small hierarchy: every exported record conforms to the exported shapes (seeded and bounded; a failure names its seed).
 * - D3 a file that states a property at the sub-type's own address (`Employee#name2`, Employee no namer) is still read.
 * - R6-3 a unit or a tag at one address and another value at the other, on a property with no mark: the reader kept the unit's value (a number beside it was
 *   named `property-not-marked-as-quantity`) or the plain text and the tagged companion; it names `inherited-values-differ` and leaves the property out.
 *
 * The SHACL checks read the data graph with the ontology's `rdfs:subClassOf` statements, and an `owl:equivalentClass` read as `rdfs:subClassOf`
 * both ways: what an OWL reader entails, so a shape reaches every record its class reaches.
 *
 * Run: node --test testing/standalone/an-inherited-property-is-at-every-address-a-declaring-ancestor-names.test.js (after both builds)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { shaclResults } from './_rdf-shacl-conformance.mjs';
import { contextFor, groupsOf } from './_quads-to-ops-doors.mjs';

const { schemaGraph } = await import('../../server/dist/rdf/schema-owl-shacl.js');
const { recordTriples } = await import('../../server/dist/rdf/record-triples.js');
const { schemaFromRdf } = await import('../../server/dist/rdf/schema-from-rdf.js');
const { quadsToOps, recordKey } = await import('../../server/dist/rdf/quads-to-ops.js');
const { addressNames, termOfIri } = await import('../../server/dist/rdf/term-reverse.js');
const { termClashes, prefixesFor } = await import('../../server/dist/rdf/term-iri.js');
const { resolveMetaRefs } = await import('../../server/dist/spaces/schema-validation.js');
const { quadCandidates } = await import('../../server/dist/rdf/quad-candidates.js');
const { typeRelationIssues, effectiveTypeSchemas } = await import('../../schema/dist/internal.js');

const BASE = 'https://ythril.example.org/ld/space-h2/';
const VOCAB = `${BASE}vocab/`;
const FP = 'ab12'.repeat(16);
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';
const OWL = 'http://www.w3.org/2002/07/owl#';
const SH = 'http://www.w3.org/ns/shacl#';
const LABEL = `${RDFS}label`;
const rdf = { enabled: true, base: BASE, vocab: VOCAB, baseEpoch: 0 };
const meta = (entity, mode = 'strict') => ({ rdf, validationMode: mode, typeSchemas: { entity } });
const at = (type, prop) => `${VOCAB}entity/${type}#${prop}`;
const classOf = (type) => `${VOCAB}entity/${type}`;
const iri = (value) => ({ kind: 'iri', value });
const lit = (value) => ({ kind: 'literal', value });
const q = (s, p, o) => ({ subject: iri(s), predicate: iri(p), object: typeof o === 'string' ? iri(o) : o });
const record = (id, type, properties) => ({ _id: id, name: id, type, properties });

/** The record form of `docs`, entities all. */
function recordQuads(m, docs) {
  return docs.flatMap(d => recordTriples(m, 'entity', d, { edgeDetails: 'rdf12', era: {} }).quads);
}

/** The predicates the record form states for the record `id`. */
const predicatesOf = (quads, id) => quads.filter(x => x.subject.value === `${BASE}entity/${id}`).map(x => x.predicate.value);

/**
 * The SHACL results of the records `docs` against the exported shapes of `m`, each record typed with every class an OWL reader entails from
 * the ontology: up its `rdfs:subClassOf` statements and across its `owl:equivalentClass` statements either way. The types are written out,
 * not the hierarchy: the validator's own subclass walk does not end on two classes that are each other's subclass.
 */
async function shaclOf(m, docs) {
  const shapes = schemaGraph(m, FP).quads;
  const up = new Map();
  const link = (a, b) => (up.get(a) ?? up.set(a, new Set()).get(a)).add(b);
  for (const x of shapes) {
    if (x.object.kind !== 'iri' || x.subject.kind !== 'iri') continue;
    if (x.predicate.value === `${RDFS}subClassOf`) link(x.subject.value, x.object.value);
    if (x.predicate.value === `${OWL}equivalentClass`) { link(x.subject.value, x.object.value); link(x.object.value, x.subject.value); }
  }
  const records = recordQuads(m, docs);
  const entailed = [];
  for (const x of records) {
    if (x.predicate.value !== RDF_TYPE) continue;
    const seen = new Set([x.object.value]);
    const stack = [x.object.value];
    while (stack.length > 0) for (const c of up.get(stack.pop()) ?? []) if (!seen.has(c)) { seen.add(c); stack.push(c); entailed.push(q(x.subject.value, RDF_TYPE, c)); }
  }
  return shaclResults(shapes, [...records, ...entailed]);
}

/** The schema export of `m` read back into an empty space with the same names. */
function schemaBack(m) {
  return schemaFromRdf(schemaGraph(m, FP).quads, { from: ['declared', 'shacl'], mode: 'generate', names: addressNames({ rdf }) });
}

/** `quads` translated as a file of this space, every record of `stored` stored, `minted` the ids of foreign subjects. */
function translate(m, quads, { stored = [], minted = [] } = {}) {
  const names = addressNames(m);
  const ctx = contextFor({
    meta: resolveMetaRefs(m), names, quads, mode: m.validationMode,
    stored: new Map(stored.map(id => [recordKey('entity', id), { doc: { _id: id } }])),
    minted: new Map(minted.map(([key, id]) => [key, { kind: 'entity', id }])),
  });
  const ops = [];
  const reasons = [];
  for (const group of groupsOf(quads, names)) {
    const out = quadsToOps(group, ctx);
    ops.push(...out.ops);
    reasons.push(...out.reasons);
  }
  return { ops, reasons };
}

/** The properties the translation of the record form of `doc` gives back. */
function propertiesBack(m, doc) {
  const { ops, reasons } = translate(m, recordQuads(m, [doc]), { stored: [doc._id] });
  assert.deepEqual(reasons.map(r => r.code), [], `the record form of ${doc._id} read back with reasons`);
  return ops.find(op => op.id === doc._id)?.fields?.properties;
}

const DIAMOND = meta({
  Person: { propertySchemas: { name2: { type: 'string' } } },
  Worker: { propertySchemas: { name2: { type: 'string', required: true } } },
  Employee: { subTypeOf: ['Person', 'Worker'] },
});

describe('S1 a diamond: the record writes every namer\'s address', () => {
  const eve = record('e1', 'Employee', { name2: 'Eve E.' });

  it('the Employee record states name2 at Person\'s and at Worker\'s address', () => {
    const predicates = predicatesOf(recordQuads(DIAMOND, [eve]), 'e1');
    assert.ok(predicates.includes(at('Person', 'name2')), `no Person#name2: ${JSON.stringify(predicates)}`);
    assert.ok(predicates.includes(at('Worker', 'name2')), `no Worker#name2: ${JSON.stringify(predicates)}`);
  });

  it('the record conforms to the exported shapes', async () => {
    assert.deepEqual(await shaclOf(DIAMOND, [eve]), []);
  });

  it('the schema and the record come back equal', () => {
    const back = schemaBack(DIAMOND);
    assert.deepEqual(back.refusals, []);
    assert.deepEqual(back.typeSchemas.entity, DIAMOND.typeSchemas.entity);
    assert.deepEqual(propertiesBack(DIAMOND, eve), { name2: 'Eve E.' });
  });

  it('SPARQL `?s <Worker#name2> ?v` reads the Employee records', () => {
    const finds = quadCandidates([{ termType: 'Variable', value: 's' }, { termType: 'NamedNode', value: at('Worker', 'name2') }, { termType: 'Variable', value: 'v' }, undefined], { meta: DIAMOND });
    // L4-9: a find that walks every entity would pass any check; the Employee records are found by a filter on their type (the type itself, or a list that has it).
    const names = (type) => (typeof type === 'string' ? [type] : Array.isArray(type?.$in) ? type.$in : []);
    assert.ok(finds.some(f => f.kind === 'entity' && !f.walk && names(f.filter?.type).includes('Employee')), `no find reads the Employee records by their type: ${JSON.stringify(finds)}`);
  });
});

describe('S2 two addresses of one property with two values', () => {
  const X = 'http://ex.org/x';
  const file = (a, b) => [
    q(X, RDF_TYPE, classOf('Employee')), q(X, LABEL, lit('Xan')),
    ...(a === undefined ? [] : [q(X, at('Person', 'name2'), lit(a))]),
    ...(b === undefined ? [] : [q(X, at('Worker', 'name2'), lit(b))]),
  ];

  it('a strict import refuses them with inherited-values-differ', () => {
    const { reasons } = translate(DIAMOND, file('a', 'b'), { minted: [[X, 'm-x']] });
    const hit = reasons.find(r => r.code === 'inherited-values-differ');
    assert.ok(hit, `no inherited-values-differ: ${JSON.stringify(reasons.map(r => r.code))}`);
    assert.equal(hit.outcome, 'refused');
  });

  it('one value at both addresses is the property, and one address alone is enough', () => {
    for (const [a, b] of [['a', 'a'], ['a', undefined], [undefined, 'b']]) {
      const { ops, reasons } = translate(DIAMOND, file(a, b), { minted: [[X, 'm-x']] });
      assert.deepEqual(reasons.map(r => r.code), [], `${a}/${b}`);
      assert.deepEqual(ops[0]?.fields?.properties, { name2: a ?? b }, `${a}/${b}`);
    }
  });
});

// R6-3: a tag or a unit on a property the record states at two addresses. Values that differ between the addresses are no one value: the reader names
// `inherited-values-differ` and leaves the property out (warn and off), whatever the other address's value looks like (a number beside a unit, a plain
// text beside a tagged one), as it does for two plain values.
describe('R6-3 an unmarked property with a unit or a tag at one address and another value at the other', () => {
  const UCUM = 'https://w3id.org/cdt/ucum';
  const DECIMAL = 'http://www.w3.org/2001/XMLSchema#decimal';
  const X = 'http://ex.org/x6';
  const WARNED = meta({
    Person: { propertySchemas: { w: { type: 'number' }, name2: { type: 'string' } } },
    Worker: { propertySchemas: { w: { type: 'number' }, name2: { type: 'string' } } },
    Employee: { subTypeOf: ['Person', 'Worker'] },
  }, 'warn');
  const file = (...statements) => [q(X, RDF_TYPE, classOf('Employee')), q(X, LABEL, lit('Xan')), ...statements];
  const run = (statements) => translate(WARNED, file(...statements), { minted: [[X, 'm-x']] });
  const tagged = (value, language) => ({ kind: 'literal', value, language });
  const typed = (value, datatype) => ({ kind: 'literal', value, datatype });

  const cases = [
    ['a unit at one address and a number at the other', [q(X, at('Person', 'w'), typed('5 kg', UCUM)), q(X, at('Worker', 'w'), typed('7', DECIMAL))], ['w', 'w@unit']],
    ['a tagged text at one address and a plain one at the other', [q(X, at('Person', 'name2'), tagged('a', 'en')), q(X, at('Worker', 'name2'), lit('b'))], ['name2', 'name2@en']],
    ['two units at the two addresses', [q(X, at('Person', 'w'), typed('5 kg', UCUM)), q(X, at('Worker', 'w'), typed('6 kg', UCUM))], ['w', 'w@unit']],
    ['two tagged texts of one language at the two addresses', [q(X, at('Person', 'name2'), tagged('a', 'en')), q(X, at('Worker', 'name2'), tagged('b', 'en'))], ['name2', 'name2@en']],
  ];
  for (const [what, statements, keys] of cases) {
    it(`${what}: inherited-values-differ, recorded, and the property is left out`, () => {
      const { ops, reasons } = run(statements);
      const hit = reasons.find(r => r.code === 'inherited-values-differ');
      assert.ok(hit, `no inherited-values-differ: ${JSON.stringify(reasons.map(r => `${r.code}:${r.outcome}`))}`);
      assert.equal(hit.outcome, 'recorded');
      const properties = ops[0]?.fields?.properties ?? {};
      assert.deepEqual(keys.filter(k => k in properties), [], `the property is not left out: ${JSON.stringify(properties)}`);
    });
  }

  it('the same unit, or the same tagged text, at both addresses is one value: no reason of difference, kept under the naming rule', () => {
    const unit = run([q(X, at('Person', 'w'), typed('5 kg', UCUM)), q(X, at('Worker', 'w'), typed('5 kg', UCUM))]);
    assert.equal(unit.reasons.find(r => r.code === 'inherited-values-differ'), undefined);
    assert.deepEqual(unit.ops[0]?.fields?.properties, { w: 5, 'w@unit': 'kg' });
    const tag = run([q(X, at('Person', 'name2'), tagged('a', 'en')), q(X, at('Worker', 'name2'), tagged('a', 'en'))]);
    assert.equal(tag.reasons.find(r => r.code === 'inherited-values-differ'), undefined);
    assert.deepEqual(tag.ops[0]?.fields?.properties, { 'name2@en': 'a' });
  });
});

const NARROWED = meta({
  Person: { propertySchemas: { name2: { type: 'string' } } },
  Employee: { subTypeOf: ['Person'], propertySchemas: { name2: { enum: ['a', 'b'] } } },
});

describe('S3 a redeclaration with no iri narrows the ancestor\'s property', () => {
  const quads = schemaGraph(NARROWED, FP).quads;
  const about = (s, p) => quads.filter(x => x.subject.value === s && x.predicate.value === p);

  it('Person#name2 has one domain, Person, and one range', () => {
    assert.deepEqual(about(at('Person', 'name2'), `${RDFS}domain`).map(x => x.object.value), [classOf('Person')]);
    assert.equal(about(at('Person', 'name2'), `${RDFS}range`).length, 1);
  });

  it('Employee\'s shape has the path Person#name2 and its sh:in', () => {
    const shape = `${BASE}schema/shape/entity/Employee#name2`;
    assert.deepEqual(about(shape, `${SH}path`).map(x => x.object.value), [at('Person', 'name2')]);
    assert.equal(about(shape, `${SH}in`).length, 1);
  });

  it('the import gives Employee its narrowing back, and names no shape no-field', () => {
    const back = schemaBack(NARROWED);
    assert.deepEqual(back.refusals, []);
    assert.deepEqual(back.typeSchemas.entity?.Employee?.propertySchemas?.name2, { enum: ['a', 'b'] });
    assert.deepEqual(back.notTaken.filter(n => n.why === 'no-field'), []);
    assert.deepEqual(back.typeSchemas.entity, NARROWED.typeSchemas.entity);
  });
});

describe('S4 (D1) a narrowing with no type is no term clash', () => {
  it('under the space\'s vocab and under a library namespace', () => {
    const m = meta({ Person: { propertySchemas: { name2: { type: 'number' } } }, Employee: { subTypeOf: ['Person'], propertySchemas: { name2: { minimum: 18 } } } });
    assert.deepEqual(typeRelationIssues(m.typeSchemas, true), []);
    assert.deepEqual(termClashes(m), []);
    assert.deepEqual(termClashes(m, [{ iri: VOCAB }]), []);
    const LIB = 'https://lib.example.org/ns/';
    const lib = meta({ Person: { propertySchemas: { name2: { type: 'number', iri: `${LIB}Person#name2` } } }, Employee: { subTypeOf: ['Person'], propertySchemas: { name2: { minimum: 18 } } } });
    assert.deepEqual(termClashes(lib, [{ iri: LIB }]), []);
  });
});

describe('S5 a narrowing of an ancestor\'s iri property', () => {
  const NAME = 'http://schema.org/name';
  const m = meta({ Person: { propertySchemas: { name2: { type: 'string', iri: NAME } } }, Employee: { subTypeOf: ['Person'], propertySchemas: { name2: { required: true } } } });

  it('Employee\'s shape has the path schema:name, and the import gives Employee no iri', () => {
    const quads = schemaGraph(m, FP).quads;
    assert.deepEqual(quads.filter(x => x.subject.value === `${BASE}schema/shape/entity/Employee#name2` && x.predicate.value === `${SH}path`).map(x => x.object.value), [NAME]);
    const back = schemaBack(m);
    assert.deepEqual(back.refusals, []);
    assert.deepEqual(back.typeSchemas.entity?.Employee?.propertySchemas?.name2, { required: true });
    assert.deepEqual(back.typeSchemas.entity, m.typeSchemas.entity);
  });
});

describe('S6 a sub-type that gives the property an iri of its own', () => {
  const OWN = 'https://other.example.org/name2';
  const m = meta({ Person: { propertySchemas: { name2: { type: 'string', required: true } } }, Employee: { subTypeOf: ['Person'], propertySchemas: { name2: { type: 'string', iri: OWN } } } });
  const eve = record('e1', 'Employee', { name2: 'Eve E.' });

  it('the record writes both addresses and conforms', async () => {
    const predicates = predicatesOf(recordQuads(m, [eve]), 'e1');
    assert.ok(predicates.includes(OWN) && predicates.includes(at('Person', 'name2')), JSON.stringify(predicates));
    assert.deepEqual(await shaclOf(m, [eve]), []);
    assert.deepEqual(propertiesBack(m, eve), { name2: 'Eve E.' });
  });
});

describe('S7 (R3-F4) a property an ancestor\'s equivalent declares', () => {
  const m = meta({ Person: { equivalentTo: ['Human'] }, Human: { propertySchemas: { ssn: { type: 'string', required: true } } }, Employee: { subTypeOf: ['Person'] } });
  const docs = [record('p1', 'Person', { ssn: '1' }), record('e1', 'Employee', { ssn: '2' })];

  it('Person and Employee records both write Human#ssn, and conform', async () => {
    const quads = recordQuads(m, docs);
    for (const id of ['p1', 'e1']) assert.deepEqual(predicatesOf(quads, id).filter(p => p.endsWith('#ssn')), [at('Human', 'ssn')], id);
    assert.deepEqual(await shaclOf(m, docs), []);
  });

  it('the reverse reads Human#ssn as each one\'s property', () => {
    const read = termOfIri(at('Human', 'ssn'), addressNames(m));
    assert.deepEqual(read.owners.map(o => `${o.type}.${o.prop}`).sort(), ['Employee.ssn', 'Human.ssn', 'Person.ssn']);
    assert.deepEqual(propertiesBack(m, docs[0]), { ssn: '1' });
    assert.deepEqual(propertiesBack(m, docs[1]), { ssn: '2' });
  });
});

describe('S8 two equivalents that both declare the property', () => {
  const m = meta({ Person: { equivalentTo: ['Human'], propertySchemas: { ssn: { type: 'string' } } }, Human: { propertySchemas: { ssn: { type: 'string', required: true } } } });
  const ada = record('p1', 'Person', { ssn: '1' });

  it('the record writes both addresses, conforms, and both round trips are equal', async () => {
    const predicates = predicatesOf(recordQuads(m, [ada]), 'p1');
    assert.ok(predicates.includes(at('Person', 'ssn')) && predicates.includes(at('Human', 'ssn')), JSON.stringify(predicates));
    assert.deepEqual(await shaclOf(m, [ada]), []);
    const back = schemaBack(m);
    assert.deepEqual(back.refusals, []);
    assert.deepEqual(back.typeSchemas.entity, m.typeSchemas.entity);
    assert.deepEqual(propertiesBack(m, ada), { ssn: '1' });
  });
});

describe('S9 (G3-1) a redeclaration names no prefix', () => {
  it('the prefixes name Person\'s document after Person, and none after Employee', () => {
    const prefixes = prefixesFor(NARROWED);
    assert.ok(!Object.values(prefixes).includes(`${VOCAB}entity/Employee#`), JSON.stringify(prefixes));
    assert.ok(!Object.hasOwn(prefixes, 'employee'), JSON.stringify(prefixes));
    assert.equal(prefixes.person, `${VOCAB}entity/Person#`);
  });
});

describe('D3 a file that states the property at the sub-type\'s own address', () => {
  it('is still read: the value lands on the record, no reason', () => {
    const X = 'http://ex.org/x';
    const { ops, reasons } = translate(NARROWED, [q(X, RDF_TYPE, classOf('Employee')), q(X, LABEL, lit('Xan')), q(X, at('Employee', 'name2'), lit('a'))], { minted: [[X, 'm-x']] });
    assert.deepEqual(reasons.map(r => r.code), []);
    assert.deepEqual(ops[0]?.fields?.properties, { name2: 'a' });
  });
});

// -- S10: small hierarchies, seeded ---------------------------------------------------------------------------------------------------------

/** A seeded generator of numbers in [0, 1): the same seed gives the same hierarchy on every run. */
function random(seed) {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; };
}

const SEEDS = Array.from({ length: 300 }, (_, i) => i + 1);
const MAX_TYPES = 6;
const PROPS = ['p', 'q'];
const VALUES = ['a', 'b', 'c'];

/** The entity types of one seed: at most {@link MAX_TYPES}, each with parents among the earlier ones, now and then an equivalent, a few properties. */
function hierarchyOf(seed) {
  const r = random(seed);
  const n = 2 + Math.floor(r() * (MAX_TYPES - 1));
  const names = Array.from({ length: n }, (_, i) => `T${i}`);
  const types = {};
  names.forEach((name, i) => {
    const def = {};
    const parents = names.slice(0, i).filter(() => r() < 0.4);
    if (parents.length > 0) def.subTypeOf = parents;
    if (i > 0 && r() < 0.2) def.equivalentTo = [names[Math.floor(r() * i)]];
    const props = {};
    for (const p of PROPS) {
      if (r() >= 0.45) continue;
      const ps = {};
      if (r() < 0.7) ps.type = 'string';
      if (r() < 0.35) ps.required = true;
      if (r() < 0.3) { const members = VALUES.filter(() => r() < 0.6); if (members.length > 0) ps.enum = members; }
      if (r() < 0.2) ps.iri = `https://ext.example.org/${name}/${p}`;
      props[p] = ps;
    }
    if (Object.keys(props).length > 0) def.propertySchemas = props;
    types[name] = def;
  });
  return types;
}

// The import translates under the EFFECTIVE meta (the hierarchy folded into each type, `resolveMetaRefs`), while the record form is written under the
// stored one: a folded copy of an ancestor's property, and of an equivalent's, must give no record another property or another address.
describe('S11 a record of a small hierarchy reads back under the effective meta as it was written under the stored one', () => {
  it(`over ${SEEDS.length} seeded hierarchies, every type's record`, () => {
    let judged = 0;
    for (const seed of SEEDS) {
      const types = hierarchyOf(seed);
      const m = meta(types);
      if (typeRelationIssues(m.typeSchemas, true).length > 0 || termClashes(m).length > 0) continue;
      const effective = effectiveTypeSchemas(m.typeSchemas, true).entity;
      for (const [i, type] of Object.keys(types).entries()) {
        const properties = {};
        for (const [p, ps] of Object.entries(effective[type]?.propertySchemas ?? {})) properties[p] = Array.isArray(ps.enum) ? ps.enum[0] : 'v';
        const doc = record(`r${i}`, type, properties);
        assert.deepEqual(propertiesBack(m, doc) ?? {}, properties, `seed ${seed}: the ${type} record of ${JSON.stringify(types)}`);
        judged++;
      }
    }
    assert.ok(judged > 0, 'no hierarchy was judged');
  });
});

describe('S10 every exported record of a small hierarchy conforms to the exported shapes', () => {
  it(`over ${SEEDS.length} seeded hierarchies of at most ${MAX_TYPES} types`, async () => {
    let judged = 0;
    for (const seed of SEEDS) {
      const types = hierarchyOf(seed);
      const m = meta(types);
      // A schema the save refuses is no space: only what a space can hold is judged.
      if (typeRelationIssues(m.typeSchemas, true).length > 0 || termClashes(m).length > 0) continue;
      const effective = effectiveTypeSchemas(m.typeSchemas, true).entity;
      const docs = Object.keys(types).map((type, i) => {
        const properties = {};
        for (const [p, ps] of Object.entries(effective[type]?.propertySchemas ?? {})) properties[p] = Array.isArray(ps.enum) ? ps.enum[0] : 'v';
        return record(`r${i}`, type, properties);
      });
      const results = await shaclOf(m, docs);
      assert.deepEqual(results, [], `seed ${seed}: the records of ${JSON.stringify(types)} fail their shapes`);
      judged++;
    }
    assert.ok(judged >= SEEDS.length / 3, `only ${judged} of ${SEEDS.length} hierarchies were schemas a space holds: the generator drifted`);
  });
});
