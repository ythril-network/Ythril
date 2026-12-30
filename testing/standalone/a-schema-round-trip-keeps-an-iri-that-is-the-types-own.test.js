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
 * - R6-4 an `iri` the walk could not place was named `too-large` and also taken: the ledger counts a statement both taken and named as taken, so the
 *   data import's report (counts only) did not count it among the statements not taken. A statement named too-large is not taken.
 *
 * Run: node --test testing/standalone/a-schema-round-trip-keeps-an-iri-that-is-the-types-own.test.js (after both builds)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const { schemaGraph } = await import('../../server/dist/rdf/schema-owl-shacl.js');
const { schemaFromRdf } = await import('../../server/dist/rdf/schema-from-rdf.js');
const { addressNames } = await import('../../server/dist/rdf/term-reverse.js');
const { termClashes } = await import('../../server/dist/rdf/term-iri.js');
const { ClassLines, INHERITED_FROM_MAX } = await import('../../server/dist/rdf/schema-from-rdf-class-lines.js');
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

/** What the statements `quads` make a class inherit from, by the class's address: how many classes, whether one is among them, and whether the walk was cut. */
function inheritedBy(quads) {
  const store = new Store();
  for (const q of quads) store.add(q);
  const lines = new ClassLines(store);
  return (address) => {
    const held = lines.above(store.node(iri(address)));
    return { size: held.size, cut: held.cut, has: (other) => held.has(store.node(iri(other))) };
  };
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

  // L5-5: a time bound on the walk, and the whole chain read class by class: one `it`, since a second over the same chain would fail with the first or not at all.
  it('a chain of classes gives each class at most the bound, and its nearest ancestors; a walk that stopped at the bound says so', { timeout: 30_000 }, () => {
    assert.equal(typeof INHERITED_FROM_MAX, 'number', 'INHERITED_FROM_MAX is not exported by schema-from-rdf-class-lines: the walk has no bound');
    const above = inheritedBy(chain);
    let total = 0;
    for (let i = 0; i < DEPTH; i++) {
      const held = above(cls(i));
      total += held.size;
      assert.ok(held.size <= INHERITED_FROM_MAX, `C${i} inherits from ${held.size} classes, past the bound ${INHERITED_FROM_MAX}`);
      assert.ok(held.has(cls(i + 1)), `C${i} does not inherit from its parent`);
      assert.equal(held.cut, DEPTH - i > INHERITED_FROM_MAX, `C${i}: the walk's cut is not said exactly`);
    }
    assert.ok(total <= DEPTH * INHERITED_FROM_MAX, `${total} classes inherited from in all, past ${DEPTH} times the bound`);
  });
});

describe('L5-1 a class whose parent has many equivalents', () => {
  const OWL_EQ = 'http://www.w3.org/2002/07/owl#equivalentClass';
  const c = (name) => `https://ext.example.org/f/${name}`;

  it('300 equivalents of one parent give an answer of at most the bound, and the walk says it stopped', { timeout: 30_000 }, () => {
    const quads = [{ subject: iri(c('Child')), predicate: iri(`${RDFS}subClassOf`), object: iri(c('Parent')) }];
    for (let i = 0; i < 300; i++) quads.push({ subject: iri(c('Parent')), predicate: iri(OWL_EQ), object: iri(c(`E${i}`)) });
    const held = inheritedBy(quads)(c('Child'));
    assert.ok(held.size <= INHERITED_FROM_MAX, `inherits from ${held.size} classes, past the bound ${INHERITED_FROM_MAX}`);
    assert.ok(held.has(c('Parent')), 'the parent is not inherited from');
    assert.equal(held.cut, true, 'the cut is not said');
  });

  it('a class with 256 ancestors exactly is no cut', { timeout: 30_000 }, () => {
    const quads = Array.from({ length: INHERITED_FROM_MAX }, (_, i) => ({ subject: iri(c('Child')), predicate: iri(`${RDFS}subClassOf`), object: iri(c(`P${i}`)) }));
    const held = inheritedBy(quads)(c('Child'));
    assert.equal(held.size, INHERITED_FROM_MAX);
    assert.equal(held.cut, false);
  });
});

describe('R5-3 an inherited iri whose holder lies past the bound of the walk is named, never kept without a word', () => {
  const X = 'https://ext.example.org/far-x';
  // Employee subTypeOf 32 parents, each of 8 parents, the last of which has Q: Q is the 289th class from Employee, past the 256 the walk takes.
  const types = { Q: { propertySchemas: { x: { type: 'string', iri: X } } }, Employee: { subTypeOf: Array.from({ length: 32 }, (_, i) => `P${i}`), propertySchemas: { x: { required: true } } } };
  for (let i = 0; i < 32; i++) types[`P${i}`] = { subTypeOf: Array.from({ length: 8 }, (_, j) => `G${i}_${j}`) };
  for (let i = 0; i < 32; i++) for (let j = 0; j < 8; j++) types[`G${i}_${j}`] = i === 31 && j === 7 ? { subTypeOf: ['Q'] } : {};
  const m = meta(types);

  it('the iri Employee states at Q\'s address is named too-large, with the property it is of', { timeout: 60_000 }, () => {
    assertHeld(m);
    const back = schemaBack(m);
    const named = back.notTaken.filter(n => n.why === 'too-large' && n.where?.type === 'Employee' && n.where?.prop === 'x');
    assert.equal(named.length, 1, `the iri is kept with no reason: ${JSON.stringify(back.notTaken.map(n => `${n.why}:${n.where?.type}.${n.where?.prop}`).slice(0, 12))}`);
    assert.match(named[0].message, /256/, 'the bound is not named');
  });

  // R6-4: a statement named too-large is not also taken. Taken wins in the ledger's counts, so a statement both taken and named dropped out of the counts of
  // the statements not taken, which are all the data import's report carries of its schema step.
  it('the iri named too-large is not taken: it is not in the schema, and the counts say it was not taken', { timeout: 60_000 }, () => {
    const back = schemaBack(m);
    const takenIri = back.taken.filter(t => t.field === 'iri' && t.where?.type === 'Employee' && t.where?.prop === 'x');
    assert.deepEqual(takenIri, [], 'the iri named too-large was taken as well');
    assert.equal(back.typeSchemas.entity.Employee.propertySchemas.x.iri, undefined, 'the iri named too-large is in the schema');
    const named = back.notTaken.filter(n => n.why === 'too-large' && n.where?.type === 'Employee' && n.where?.prop === 'x');
    assert.ok(back.counts.notTaken >= named.length, `the counts say ${back.counts.notTaken} statements were not taken, ${named.length} are named too-large`);
    // F1 (round 8) asked for the exact count. The statement named too-large is Employee's `sh:path` of the property (the only statement that gives Employee an
    // iri here), and no other entry takes it: Q's own `sh:path` is a statement of its own. Each entry of the named list is one statement, so the count is the
    // list's length, and no taken entry holds the statement the named one is of.
    assert.equal(back.counts.notTaken, back.notTaken.length, `the counts say ${back.counts.notTaken} statements were not taken, ${back.notTaken.length} are named`);
    const statement = (e) => JSON.stringify([e.subject, e.constraint, e.object]);
    const heldTaken = back.taken.filter(t => named.some(n => statement(n) === statement(t)));
    assert.deepEqual(heldTaken.map(t => `${t.field}:${t.where?.type}.${t.where?.prop}`), [], 'the statement named too-large is counted taken (as the declaration of the property)');
  });
});
