/**
 * The type-relation code reads a peer's names safely, costs a bounded amount on a long chain, and keeps no answer for a type the space never
 * declared (Q-770, Q-771, Q-772; sweeps A and B: SA1, SA2, SA3, SB5).
 *
 * ## What it prevents
 *
 * - **SA1.** The fold keyed plain objects by property name, so a property called `toString` made `patterns['toString'] ??= []` find a function and
 *   throw for the whole space (a peer's layer can plant it), and a name like `__proto__` was read as a prototype, not a property.
 * - **SA2.** The refusal table walked the ancestors again for every pair of declarers of every type, so a chain of N types sharing a property cost
 *   about N^5 steps: seconds at 60 types, on every save, arrival and sync cycle.
 * - **SA3.** The closure memoised every answer under the type a caller sent, declared or not, so a filter naming made-up types grew it without end.
 * - **SB5.** `typeHierarchy` listed every ancestor and subtype of every type, which is N^2 names on a chain; the direct links carry the same facts.
 *
 * ## What holds
 *
 * - A property named `toString`, `constructor`, `hasOwnProperty` or `__proto__` folds like any other: the pattern is a conjunction, the nearest
 *   declarer's is `pattern`, and `Object.prototype` is untouched.
 * - A 60-type chain whose every type declares the same property is judged in under the stated time, with the same issues as a short one.
 * - Asking the closure for an undeclared type answers it as itself and stores nothing.
 * - `parentsOf` and `childrenOf` answer the declared links only.
 *
 * Run: node --test testing/standalone/a-type-relation-fold-holds-any-name-and-stays-cheap.test.js   (after the schema build)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

let schema;
before(async () => {
  schema = await import('../../schema/dist/internal.js');
});

/** The longest a 60-type chain may take to judge, ms: the cost is then linear in the pairs, not the fifth power of the chain. */
const CHAIN_MS = 1500;
const CHAIN = 60;

const chain = (n) => {
  const entity = {};
  for (let i = 0; i < n; i++) {
    entity[`T${i}`] = { ...(i > 0 ? { subTypeOf: [`T${i - 1}`] } : {}), propertySchemas: { p: { type: 'string', enum: ['a', 'b', 'c'], ...(i % 2 === 1 ? { pattern: '^a' } : {}) } } };
  }
  return { entity };
};

describe('a type relation reads any property name, stays cheap on a chain, and keeps nothing for an undeclared type', () => {
  for (const name of ['toString', 'constructor', 'hasOwnProperty', '__proto__']) {
    it(`SA1: a property named ${name} folds with its pattern, and Object.prototype is untouched`, () => {
      const props = (pattern) => JSON.parse(`{"${name}": {"type": "string", "pattern": "${pattern}"}}`);
      const typeSchemas = { entity: {
        Animal: { propertySchemas: props('^a') },
        Cat: { subTypeOf: ['Animal'], propertySchemas: props('^b') },
        Lion: { subTypeOf: ['Cat'] },
      } };
      const folded = schema.effectiveTypeSchemas(typeSchemas, true);
      const own = (o, k) => Object.getOwnPropertyDescriptor(o, k)?.value;
      const cat = own(own(folded.entity, 'Cat'), 'propertySchemas');
      assert.equal(own(cat, name)?.pattern, '^b', `Cat did not keep its own pattern for ${name}`);
      assert.deepEqual(schema.alsoPatternsOf(own(cat, name)), ['^a'], `Cat did not take its ancestor's pattern for ${name}`);
      const lion = own(own(folded.entity, 'Lion'), 'propertySchemas');
      assert.equal(own(lion, name)?.pattern, '^b', `Lion did not inherit ${name}`);
      assert.deepEqual(schema.alsoPatternsOf(own(lion, name)), ['^a']);
      assert.equal(typeof Object.prototype.toString, 'function');
      assert.equal(Object.hasOwn(Object.prototype, 'pattern'), false);
      assert.deepEqual(Object.getPrototypeOf(cat), Object.prototype, `a property named ${name} replaced the prototype of the folded properties`);
    });
  }

  it('SA1: the refusal table and the closure take the same names', () => {
    const typeSchemas = { entity: {
      Animal: { propertySchemas: { toString: { type: 'string' } } },
      Cat: { subTypeOf: ['Animal'], propertySchemas: { toString: { type: 'number' } } },
    } };
    const issues = schema.typeRelationIssues(typeSchemas, true);
    assert.deepEqual(issues.map(i => `${i.type}:${i.field}:${i.reason}`), ['Cat:propertySchemas.toString:redefined-type']);
  });

  it(`SA2: a ${CHAIN}-type chain sharing one property is judged in under ${CHAIN_MS} ms, with the issues of a short one`, () => {
    const short = schema.typeRelationIssues(chain(4), true);
    assert.deepEqual(short, [], 'a chain whose types agree on the property has no issue');
    const started = Date.now();
    const issues = schema.typeRelationIssues(chain(CHAIN), true);
    const took = Date.now() - started;
    assert.deepEqual(issues, []);
    assert.ok(took < CHAIN_MS, `${took} ms for a chain of ${CHAIN} types`);
    const disagreeing = chain(CHAIN);
    disagreeing.entity[`T${CHAIN - 1}`].propertySchemas.p.type = 'number';
    const started2 = Date.now();
    const found = schema.typeRelationIssues(disagreeing, true);
    assert.ok(Date.now() - started2 < CHAIN_MS, `${Date.now() - started2} ms for a chain of ${CHAIN} types with one disagreement`);
    assert.ok(found.length > 0, 'a property redefined at the bottom of the chain was not found');
    assert.deepEqual([...new Set(found.map(i => `${i.type}:${i.reason}`))], [`T${CHAIN - 1}:redefined-type`], 'named at the type that redefines it, and only there');
  });

  it('SA3: asking the closure for an undeclared type answers it as itself and stores nothing', () => {
    const closure = schema.typeClosure(chain(5), true);
    const before = closure.memoSize();
    for (let i = 0; i < 1000; i++) {
      assert.deepEqual(closure.readingOf('entity', `Nope${i}`), [`Nope${i}`]);
      assert.deepEqual(closure.ancestorsOf('entity', `Nope${i}`), []);
      assert.deepEqual(closure.subtypesOf('entity', `Nope${i}`), []);
      assert.deepEqual(closure.equivalentsOf('entity', `Nope${i}`), []);
    }
    assert.equal(closure.memoSize(), before, `${closure.memoSize() - before} answers kept for types nobody declared`);
    assert.deepEqual(closure.readingOf('entity', 'T1'), ['T1', 'T2', 'T3', 'T4']);
    assert.ok(closure.memoSize() > before, 'a declared type is memoised');
  });

  it('SB5: parentsOf and childrenOf answer the declared links only, never the closure', () => {
    const closure = schema.typeClosure({ entity: { A: {}, B: { subTypeOf: ['A'] }, C: { subTypeOf: ['B'] }, D: { subTypeOf: ['B'] }, E: { equivalentTo: ['C'] } } }, true);
    assert.deepEqual(closure.parentsOf('entity', 'C'), ['B']);
    assert.deepEqual(closure.parentsOf('entity', 'E'), [], 'an equivalent has no parent of its own declared');
    assert.deepEqual(closure.childrenOf('entity', 'A'), ['B']);
    assert.deepEqual(closure.childrenOf('entity', 'B'), ['C', 'D']);
    assert.deepEqual(closure.childrenOf('entity', 'C'), []);
    assert.deepEqual(closure.ancestorsOf('entity', 'C'), ['A', 'B'], 'the closure is still derivable');
    assert.deepEqual(closure.parentsOf('entity', 'Nope'), []);
  });
});
