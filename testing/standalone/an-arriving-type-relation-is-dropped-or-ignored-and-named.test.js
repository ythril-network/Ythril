/**
 * A peer's layer is never refused whole for a type relation (Q-770): a contradiction the layer holds ALONE is dropped and named, and a relation
 * whose target is missing (or whose space has RDF off) is kept, ignored by the closure and named, so it heals when the target arrives.
 *
 * ## What it prevents
 *
 * The strict body refuses a relation on an edge type and a type naming itself, so a layer carrying one would be refused whole and the member
 * would lose every other type of the space. A cycle or a contradicting disjointness is the save doors' to refuse, so a layer carrying one would
 * reach the closure, which must read the same set the save refuses. A missing target is different: it may come with another layer or the
 * space's own definitions, so dropping it at arrival would lose the relation until the peer sent it again.
 *
 * Each field goes, never its type, and the verdict is the same in any key order: the arrival reader and the save doors use one table.
 *
 * Run: node --test testing/standalone/an-arriving-type-relation-is-dropped-or-ignored-and-named.test.js   (after the schema build)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

let schema;
before(async () => {
  schema = await import('../../schema/dist/internal.js');
});

const LAYER = Object.freeze({ typeSchemas: {
  entity: {
    A: { subTypeOf: ['B'] }, B: { subTypeOf: ['A'] },
    Self: { description: 'names itself', subTypeOf: ['Self'] },
    Animal: { propertySchemas: { legs: { type: 'number' } } },
    Cat: { subTypeOf: ['Animal'], disjointWith: ['Animal'], propertySchemas: { whiskers: { type: 'number' } } },
    Orphan: { subTypeOf: ['Nowhere'] },
    Keep: { description: 'kept as it is' },
  },
  edge: { owns: { description: 'an edge label', subTypeOf: ['holds'] } },
} });
const DROPPED = ['edge:owns.subTypeOf', 'entity:A.subTypeOf', 'entity:B.subTypeOf', 'entity:Cat.disjointWith', 'entity:Self.subTypeOf'];
const reversed = (meta) => ({ typeSchemas: Object.fromEntries(Object.entries(meta.typeSchemas)
  .map(([k, m]) => [k, Object.fromEntries(Object.entries(m).reverse())])) });

describe('a contradiction a layer holds alone is dropped and named', () => {
  it('the fields go, their types and every other type stay, and each dropped field is named', () => {
    const read = schema.readPeerMeta(structuredClone(LAYER));
    assert.equal(read.ok, true, read.message);
    assert.deepEqual([...read.contradictory].sort(), DROPPED);
    const entity = read.meta.typeSchemas.entity;
    assert.deepEqual(entity.A, {});
    assert.deepEqual(entity.Self, { description: 'names itself' });
    assert.deepEqual(entity.Cat, { subTypeOf: ['Animal'], propertySchemas: { whiskers: { type: 'number' } } });
    assert.deepEqual(entity.Keep, { description: 'kept as it is' });
    assert.deepEqual(read.meta.typeSchemas.edge.owns, { description: 'an edge label' });
  });

  it('the same fields are dropped in reversed key order', () => {
    const read = schema.readPeerMeta(reversed(structuredClone(LAYER)));
    assert.equal(read.ok, true, read.message);
    assert.deepEqual([...read.contradictory].sort(), DROPPED);
  });

  it('a missing target is not the layer\'s to judge: kept', () => {
    const read = schema.readPeerMeta(structuredClone(LAYER));
    assert.deepEqual(read.meta.typeSchemas.entity.Orphan, { subTypeOf: ['Nowhere'] });
    assert.ok(!read.contradictory.includes('entity:Orphan.subTypeOf'), 'a missing target was dropped at arrival');
  });
});

describe('a kept relation the closure cannot use is ignored and named, and heals when its target arrives', () => {
  it('a missing target: ignored and named; the next layer brings it and the type is a subtype with no re-send', () => {
    assert.equal(typeof schema.typeClosure, 'function', 'typeClosure is not exported by the schema package');
    const alone = schema.typeClosure({ entity: { Orphan: { subTypeOf: ['Nowhere'] } } }, true);
    assert.deepEqual([...alone.ignored], ['entity:Orphan.subTypeOf']);
    assert.deepEqual([...alone.ancestorsOf('entity', 'Orphan')], []);
    const healed = schema.typeClosure({ entity: { Orphan: { subTypeOf: ['Nowhere'] }, Nowhere: {} } }, true);
    assert.deepEqual([...healed.ignored], []);
    assert.deepEqual([...healed.ancestorsOf('entity', 'Orphan')], ['Nowhere']);
    assert.deepEqual([...healed.subtypesOf('entity', 'Nowhere')], ['Orphan']);
  });

  it('RDF off: every relation is kept, ignored and named', () => {
    const map = { entity: { Animal: {}, Cat: { subTypeOf: ['Animal'] } } };
    const off = schema.typeClosure(map, false);
    assert.deepEqual([...off.ignored], ['entity:Cat.subTypeOf']);
    assert.deepEqual([...off.ancestorsOf('entity', 'Cat')], []);
    assert.deepEqual([...schema.typeClosure(map, true).ancestorsOf('entity', 'Cat')], ['Animal']);
  });

  it('a cycle two layers make together ends the walk and is ignored, and equivalents read both ways', () => {
    const merged = { entity: { A: { subTypeOf: ['B'] }, B: { subTypeOf: ['A'] }, C: { subTypeOf: ['A'] }, Felis: { equivalentTo: ['Cat'] }, Cat: {} } };
    const closure = schema.typeClosure(merged, true);
    assert.deepEqual([...closure.ignored].sort(), ['entity:A.subTypeOf', 'entity:B.subTypeOf']);
    assert.deepEqual([...closure.ancestorsOf('entity', 'C')], ['A']);
    assert.deepEqual([...closure.equivalentsOf('entity', 'Cat')], ['Felis']);
    assert.deepEqual([...closure.readingOf('entity', 'Cat')].sort(), ['Cat', 'Felis']);
  });
});
