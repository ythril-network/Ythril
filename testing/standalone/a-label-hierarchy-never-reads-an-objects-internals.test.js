/**
 * An edge label named like an object's internals (`__proto__`, `constructor`, `prototype`) neither joins a hierarchy nor is read through the
 * object's prototype (Q-778 final lens 1: no test pinned it).
 *
 * ## What it prevents
 *
 * The closure walks `subLabelOf` and `equivalentLabel` as keys of a plain map. A name that reaches the object's internals instead of a data
 * property would read the prototype as a label, or be written onto it. The body refuses such a name in either field, and the readings answer a name
 * the map does not declare as themselves, through an own-key check.
 *
 * ## The rows
 *
 * - The strict body refuses each internal name in `subLabelOf` and in `equivalentLabel`.
 * - The readings of a map that declares none of them answer each as itself, with no sub-label and nothing above it.
 * - A map that declares a label named `__proto__` as an own key (from JSON text, as a stored schema reads) neither throws nor changes any object's prototype.
 *
 * Run: node --test testing/standalone/a-label-hierarchy-never-reads-an-objects-internals.test.js   (after the schema build)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

const INTERNALS = ['__proto__', 'constructor', 'prototype'];
let schema;
before(async () => { schema = await import('../../schema/dist/internal.js'); });

describe('a label hierarchy and an object\'s internals', () => {
  for (const field of ['subLabelOf', 'equivalentLabel']) {
    for (const name of INTERNALS) {
      it(`the strict body refuses ${name} in ${field}`, () => {
        const body = JSON.parse(`{"edge":{"owns":{"${field}":["${name}"]}}}`);
        assert.equal(schema.TypeSchemasZ.safeParse(body).success, false, `${name} was accepted in ${field}`);
      });
    }
  }

  it('the readings answer an internal name as itself: no sub-label, nothing above it', () => {
    const readings = schema.labelReadings({ owns: {}, holds: { subLabelOf: ['owns'] } });
    for (const name of INTERNALS) {
      assert.deepEqual([...readings.readingOf(name)], [name]);
      assert.deepEqual([...readings.superOf(name)], []);
    }
    assert.deepEqual([...readings.readingOf('owns')], ['holds', 'owns']);
  });

  it('a map with an own label named __proto__ reads without throwing, and no prototype changes', () => {
    const edges = JSON.parse('{"__proto__":{"description":"own"},"owns":{"subLabelOf":["__proto__"]}}');
    assert.ok(Object.hasOwn(edges, '__proto__'), 'the premise: the key is an own key');
    const before = Object.keys(Object.prototype).length;
    let readings;
    assert.doesNotThrow(() => { readings = schema.labelReadings(edges); });
    assert.doesNotThrow(() => schema.labelDeclarationIssues(edges, new Set()));
    assert.ok(readings.readingOf('owns').includes('owns'));
    assert.equal(Object.keys(Object.prototype).length, before, 'Object.prototype gained a key');
    assert.equal(Object.getPrototypeOf({}), Object.prototype);
  });
});
