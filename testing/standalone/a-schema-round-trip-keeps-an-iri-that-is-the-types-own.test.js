/**
 * A schema read back from its OWL export keeps an `iri` that is the type's own, and drops only the `iri` that names an ancestor's property
 * (bundle-277, R4-3, L4-8, L4-2; the H2 design answer, Q2).
 *
 * ## The rule
 *
 * A property shape of a sub-type whose path is the address a class it INHERITS FROM holds a property at, and whose property has the same name as
 * that class's, is the sub-type's redeclaration of the ancestor's property: its address is the ancestor's, so it is no `iri` of the sub-type's own.
 * A class inherits from the classes its `rdfs:subClassOf` statements reach and the equivalents of those, never from its own equivalents: two
 * equivalent types that both declare a property both name its address, and a sub-type's other property at the same `iri` is its own.
 *
 * ## The defects this prevents
 *
 * - R4-3 (a) `Person equivalentTo Human`, both `ssn {iri: X}`, X outside the vocabulary: each type dropped its `iri` because its equivalent held the
 *   address: both came back at a derived address.
 * - R4-3 (b) `Person.title {iri: N}`, `Employee subTypeOf Person`, `Employee.label {iri: N}`: Employee's `label` lost its `iri`, the check matching
 *   the address alone and never the property's name.
 * - L4-8 a narrowing under an `owl:equivalentClass` ancestor (`Employee subTypeOf Person`, `Person equivalentTo Human`, `Human.ssn`, `Employee.ssn
 *   {required}`) had no test: the walk was exercised through `rdfs:subClassOf` only.
 * - L4-2 the set of classes a class inherits from was the whole closure per class: a chain of N classes held N squared entries (a chain of 20000
 *   ran a container out of memory). A walk is bounded, so a deeper chain costs the bound per class, and a class past it is read by what is within it.
 *
 * Run: node --test testing/standalone/a-schema-round-trip-keeps-an-iri-that-is-the-types-own.test.js (after both builds)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const { schemaGraph } = await import('../../server/dist/rdf/schema-owl-shacl.js');
const { schemaFromRdf } = await import('../../server/dist/rdf/schema-from-rdf.js');
const { addressNames } = await import('../../server/dist/rdf/term-reverse.js');
const { termClashes } = await import('../../server/dist/rdf/term-iri.js');
const drafts = await import('../../server/dist/rdf/schema-from-rdf-drafts.js');
const { Store } = await import('../../server/dist/rdf/schema-from-rdf-store.js');
const { typeRelationIssues } = await import('../../schema/dist/internal.js');

const BASE = 'https://ythril.example.org/ld/space-r43/';
const VOCAB = `${BASE}vocab/`;
const FP = 'ab12'.repeat(16);
const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';
const rdf = { enabled: true, base: BASE, vocab: VOCAB, baseEpoch: 0 };
const meta = (entity) => ({ rdf, validationMode: 'strict', typeSchemas: { entity } });
const iri = (value) => ({ kind: 'iri', value });

/** The schema export of `m` read back into an empty space with the same names. */
function schemaBack(m) {
  return schemaFromRdf(schemaGraph(m, FP).quads, { from: ['declared', 'shacl'], mode: 'generate', names: addressNames({ rdf }) });
}

/** `m` is a schema a space holds: no relation issue, no term clash. */
function assertHeld(m) {
  assert.deepEqual(typeRelationIssues(m.typeSchemas, true), []);
  assert.deepEqual(termClashes(m), []);
}

describe('R4-3 (a) two equivalent types that share an iri outside the vocabulary', () => {
  const X = 'https://ext.example.org/ssn';
  const m = meta({
    Person: { equivalentTo: ['Human'], propertySchemas: { ssn: { type: 'string', iri: X } } },
    Human: { propertySchemas: { ssn: { type: 'string', iri: X } } },
  });

  it('comes back equal: each type keeps its iri', () => {
    assertHeld(m);
    const back = schemaBack(m);
    assert.deepEqual(back.refusals, []);
    assert.deepEqual(back.typeSchemas.entity, m.typeSchemas.entity);
  });
});

describe('R4-3 (b) a sub-type\'s other-named property at an ancestor\'s iri', () => {
  const N = 'http://schema.org/name';
  const m = meta({
    Person: { propertySchemas: { title: { type: 'string', iri: N } } },
    Employee: { subTypeOf: ['Person'], propertySchemas: { label: { type: 'string', iri: N } } },
  });

  it('comes back equal: Employee\'s label keeps its iri', () => {
    assertHeld(m);
    const back = schemaBack(m);
    assert.deepEqual(back.refusals, []);
    assert.deepEqual(back.typeSchemas.entity, m.typeSchemas.entity);
  });
});

describe('L4-8 a narrowing under an equivalent of an ancestor', () => {
  const m = meta({
    Person: { equivalentTo: ['Human'] },
    Human: { propertySchemas: { ssn: { type: 'string' } } },
    Employee: { subTypeOf: ['Person'], propertySchemas: { ssn: { required: true } } },
  });

  it('comes back equal: Employee narrows ssn and has no iri', () => {
    assertHeld(m);
    const back = schemaBack(m);
    assert.deepEqual(back.refusals, []);
    assert.deepEqual(back.typeSchemas.entity, m.typeSchemas.entity);
    assert.deepEqual(back.notTaken.filter(n => n.why === 'no-field'), []);
  });

  it('the same under an ancestor\'s iri outside the vocabulary', () => {
    const X = 'https://ext.example.org/ssn';
    const withIri = meta({
      Person: { equivalentTo: ['Human'] },
      Human: { propertySchemas: { ssn: { type: 'string', iri: X } } },
      Employee: { subTypeOf: ['Person'], propertySchemas: { ssn: { required: true } } },
    });
    assertHeld(withIri);
    const back = schemaBack(withIri);
    assert.deepEqual(back.refusals, []);
    assert.deepEqual(back.typeSchemas.entity, withIri.typeSchemas.entity);
  });
});

describe('L4-2 the classes a class inherits from are a bounded walk', () => {
  const DEPTH = 3_000;
  const cls = (i) => `https://ext.example.org/c/C${i}`;
  const chain = Array.from({ length: DEPTH }, (_, i) => ({ subject: iri(cls(i)), predicate: iri(`${RDFS}subClassOf`), object: iri(cls(i + 1)) }));

  it('a chain of classes gives each class at most the bound, and its nearest ancestors', () => {
    const { classesInheritedFrom, INHERITED_FROM_MAX } = drafts;
    assert.equal(typeof INHERITED_FROM_MAX, 'number', 'INHERITED_FROM_MAX is not exported by schema-from-rdf-drafts: the walk has no bound');
    const ctx = { store: new Store(chain) };
    for (const i of [0, 1, 500, DEPTH - 300, DEPTH - 1]) {
      const held = classesInheritedFrom(ctx, cls(i));
      assert.ok(held.size <= INHERITED_FROM_MAX, `C${i} inherits from ${held.size} classes, past the bound ${INHERITED_FROM_MAX}`);
      assert.ok(held.has(cls(i + 1)), `C${i} does not inherit from its parent`);
    }
  });

  it('a whole file of the chain, each class with a property shape, is read without a walk of the whole chain per class', () => {
    const { INHERITED_FROM_MAX } = drafts;
    assert.equal(typeof INHERITED_FROM_MAX, 'number', 'INHERITED_FROM_MAX is not exported by schema-from-rdf-drafts: the walk has no bound');
    const ctx = { store: new Store(chain) };
    let total = 0;
    for (let i = 0; i < DEPTH; i++) total += drafts.classesInheritedFrom(ctx, cls(i)).size;
    assert.ok(total <= DEPTH * INHERITED_FROM_MAX, `${total} classes inherited from in all, past ${DEPTH} times the bound`);
  });
});
