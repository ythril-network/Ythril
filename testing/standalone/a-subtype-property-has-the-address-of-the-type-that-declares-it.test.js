/**
 * A property a sub-type inherits has the address of the nearest ancestor that declares it, and the reverse reading, the export and the import
 * agree (bundle-277 final review, H2; 06i "What a record of a subtype is held to": a property's `iri` comes "from the nearest that declares them").
 *
 * ## The defect this prevents
 *
 * `Employee subTypeOf Person`, `name2` declared by Person alone. An Employee record's `name2` was written at `.../Employee#name2`, and Person's
 * property shape (`.../Person#name2`, required) never saw it: a record the server accepted failed its super-type's shape. The same fault
 * made the import read `Person#name2` as a property of another type, for a record of Employee.
 *
 * Run: node --test testing/standalone/a-subtype-property-has-the-address-of-the-type-that-declares-it.test.js (after both builds)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const { resolveTermIri } = await import('../../server/dist/rdf/term-iri.js');
const { addressNames, termOfIri } = await import('../../server/dist/rdf/term-reverse.js');
const { namersOfProperty, holdersOfNamer } = await import('../../server/dist/rdf/property-home.js');
/** The first namer of a property for a type: the type whose address is the primary one (the H2 design answer's rule). */
const propertyHomeOf = (...args) => namersOfProperty(...args)[0];

const BASE = 'https://ythril.example.org/ld/space-1/';
const VOCAB = `${BASE}vocab/`;
const meta = (entity) => ({ rdf: { enabled: true, base: BASE, vocab: VOCAB, baseEpoch: 0 }, typeSchemas: { entity } });
const at = (type, prop) => `${VOCAB}entity/${type}#${prop}`;
const SHARED = 'https://rdf.example.org/shared/name2';

describe('a property a sub-type inherits is at the address of the nearest ancestor that declares it', () => {
  it('an inherited property is at the ancestor\'s derived address, and the ancestor\'s own is unchanged', () => {
    const m = meta({ Person: { propertySchemas: { name2: { type: 'string' } } }, Employee: { subTypeOf: ['Person'] } });
    assert.equal(resolveTermIri(m, 'entity', 'Employee', 'name2'), at('Person', 'name2'));
    assert.equal(resolveTermIri(m, 'entity', 'Person', 'name2'), at('Person', 'name2'));
  });

  it('an inherited property is at the iri the ancestor gives it', () => {
    const m = meta({ Person: { propertySchemas: { name2: { type: 'string', iri: SHARED } } }, Employee: { subTypeOf: ['Person'] } });
    assert.equal(resolveTermIri(m, 'entity', 'Employee', 'name2'), SHARED);
  });

  it('a sub-type that redeclares a property with no iri keeps the ancestor\'s address, whether the ancestor gives an iri or not', () => {
    const redeclared = { propertySchemas: { name2: { type: 'string' } } };
    const withIri = meta({ Person: { propertySchemas: { name2: { type: 'string', iri: SHARED } } }, Employee: { subTypeOf: ['Person'], ...redeclared } });
    assert.equal(resolveTermIri(withIri, 'entity', 'Employee', 'name2'), SHARED);
    const derived = meta({ Person: { propertySchemas: { name2: { type: 'string' } } }, Employee: { subTypeOf: ['Person'], ...redeclared } });
    assert.equal(resolveTermIri(derived, 'entity', 'Employee', 'name2'), at('Person', 'name2'));
  });

  it('the nearest declarer is the one the fold takes, also where the way to it runs through an equivalent', () => {
    // Employee's level 1 is B and its equivalent Staff; level 2 is A (Staff's parent) and Z (B's parent), in code-unit order: A is nearer than Z.
    // A walk that cannot pass through an equivalent reaches Z first and puts A last, naming Z's address for a property the fold takes from A.
    const m = meta({
      Employee: { subTypeOf: ['B'], equivalentTo: ['Staff'] },
      Staff: { subTypeOf: ['A'] },
      B: { subTypeOf: ['Z'] },
      A: { propertySchemas: { p: { type: 'string' } } },
      Z: { propertySchemas: { p: { type: 'string' } } },
    });
    assert.equal(propertyHomeOf(m, 'entity', 'Employee', 'p'), 'A');
    assert.equal(resolveTermIri(m, 'entity', 'Employee', 'p'), at('A', 'p'));
  });

  it('a sub-type that sets its own iri uses its own', () => {
    const own = 'https://rdf.example.org/employee/name2';
    const m = meta({ Person: { propertySchemas: { name2: { type: 'string', iri: SHARED } } }, Employee: { subTypeOf: ['Person'], propertySchemas: { name2: { type: 'string', iri: own } } } });
    assert.equal(resolveTermIri(m, 'entity', 'Employee', 'name2'), own);
    assert.equal(resolveTermIri(m, 'entity', 'Person', 'name2'), SHARED);
  });

  it('through two levels, the nearest ancestor that declares the property gives the address', () => {
    const m = meta({
      Person: { propertySchemas: { name2: { type: 'string' }, age: { type: 'number', iri: 'https://rdf.example.org/shared/age' } } },
      Employee: { subTypeOf: ['Person'], propertySchemas: { badge: { type: 'string' } } },
      Manager: { subTypeOf: ['Employee'] },
    });
    assert.equal(resolveTermIri(m, 'entity', 'Manager', 'name2'), at('Person', 'name2'));
    assert.equal(resolveTermIri(m, 'entity', 'Manager', 'age'), 'https://rdf.example.org/shared/age');
    assert.equal(resolveTermIri(m, 'entity', 'Manager', 'badge'), at('Employee', 'badge'));
  });

  it('a key no ancestor declares stays at the sub-type\'s own derived address', () => {
    const m = meta({ Person: { propertySchemas: { name2: { type: 'string' } } }, Employee: { subTypeOf: ['Person'] } });
    assert.equal(resolveTermIri(m, 'entity', 'Employee', 'nick'), at('Employee', 'nick'));
  });

  it('a type with no relation, an untyped entity and an equivalent pair keep the rule they had', () => {
    const plain = meta({ Person: { propertySchemas: { name2: { type: 'string' } } } });
    assert.equal(resolveTermIri(plain, 'entity', 'Person', 'name2'), at('Person', 'name2'));
    assert.equal(resolveTermIri(plain, 'entity', null, 'x'), `${VOCAB}entity#x`);
    // Two equivalent types are one class, each naming its own property: the walk never goes in a circle.
    const twins = meta({ A: { equivalentTo: ['B'], propertySchemas: { p: { type: 'string' } } }, B: { propertySchemas: { p: { type: 'string' } } } });
    assert.equal(resolveTermIri(twins, 'entity', 'A', 'p'), at('A', 'p'));
    assert.equal(resolveTermIri(twins, 'entity', 'B', 'p'), at('B', 'p'));
  });

  it('the home of a property is the type that declares it, and its holders are that type and every type below it', () => {
    const m = meta({ Person: { propertySchemas: { name2: { type: 'string' } } }, Employee: { subTypeOf: ['Person'], propertySchemas: { badge: { type: 'string' } } } });
    assert.equal(propertyHomeOf(m, 'entity', 'Employee', 'name2'), 'Person');
    assert.equal(propertyHomeOf(m, 'entity', 'Employee', 'badge'), 'Employee');
    assert.deepEqual([holdersOfNamer(m, 'entity', 'Person'), holdersOfNamer(m, 'entity', 'Employee')], [['Employee', 'Person'], ['Employee']]);
  });
});

describe('the reverse reading names every type that holds the address', () => {
  const m = meta({ Person: { propertySchemas: { name2: { type: 'string' } } }, Employee: { subTypeOf: ['Person'] }, Visitor: {} });
  const names = addressNames(m);

  it('the ancestor\'s property address answers the ancestor and the sub-type that inherits it', () => {
    const read = termOfIri(at('Person', 'name2'), names);
    assert.equal(read.answer, 'term');
    assert.deepEqual(read.owners.map(o => `${o.type}.${o.prop}`).sort(), ['Employee.name2', 'Person.name2']);
  });

  it('a type that holds no such property is not an owner', () => {
    const read = termOfIri(at('Person', 'name2'), names);
    assert.ok(!read.owners.some(o => o.type === 'Visitor'));
  });

  it('every address the forward rule writes for a held property is read back to an owner that holds it', () => {
    for (const type of ['Person', 'Employee']) {
      const read = termOfIri(resolveTermIri(m, 'entity', type, 'name2'), names);
      assert.equal(read.answer, 'term');
      assert.ok(read.owners.some(o => o.type === type && o.prop === 'name2'), `${type}.name2 is not an owner of its own address`);
    }
  });
});
