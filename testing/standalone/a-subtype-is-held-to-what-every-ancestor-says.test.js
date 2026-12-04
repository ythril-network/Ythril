/**
 * A subtype is held to what EVERY ancestor says, one by one, never to what the nearest or the first of them says (Q-772, slice 2 review G1,
 * G5, G6, T2, T3).
 *
 * ## What it prevents
 *
 * - **G1: parents that disagree folded into a schema that admits what one of them refuses.** The conflict table compared each declarer of a
 *   property with the FIRST one only, so a conflict between the second and the third parent, or between two parents when the type declares
 *   the property itself, was never found. Two parents with `enum: ['a']` and `enum: ['b']` folded to `enum: []`, which the validator skips,
 *   so any value passed; a number against a string folded to the number's. The table compares every pair of declarers, and an enum whose
 *   intersection over all of them is empty is refused though each pair overlaps. Patterns are a conjunction: every declarer's pattern
 *   must match, the fold keeps each, the validator checks each. An empty enum can no longer reach an effective schema (asserted below as
 *   an invariant over every row, refused or not).
 * - **G5: an ancestor whose library `$ref` no longer resolves, dropped without a word.** A `Cat` below it was judged by its own schema alone.
 *   It gets the ancestor's own violation (unresolved reference), naming the ancestor.
 * - **G6: a required row naming the wrong type.** `Cat < Pet < Animal`, `Pet` declares `legs` without `required`, `Animal` requires it: the
 *   row said "required by Pet". The fold records, per constraint, the type that contributed it.
 * - **T2: a bound read in another declarer's unit.** A subtype that narrows an inherited quantity's `maximum` without a unit of its own
 *   is read in the unit the property carries; pinned.
 * - **T3: a property's `description` and `renamedFrom` (presentation and storage history) inherited.** They are not: only constraints are.
 *
 * Run: node --test testing/standalone/a-subtype-is-held-to-what-every-ancestor-says.test.js   (after the schema and server builds)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { tempInstanceDir } from './_vote-round-instance.mjs';
import { bootSchemaInstance } from './_schema-doors.mjs';

const dir = tempInstanceDir('ythril-subtype-every-ancestor-');
let inst, validation, schema;
before(async () => {
  inst = await bootSchemaInstance(dir, {
    spaces: [{ id: 'general', label: 'General', builtIn: true, folders: [] }],
  });
  validation = await import('../../server/dist/spaces/schema-validation.js');
  schema = await import('../../schema/dist/internal.js');
});
after(() => inst?.close());

const ON = Object.freeze({ before: true, after: true });
const E = (entity) => ({ entity });
const meta = (entity, extra = {}) => ({ validationMode: 'strict', rdf: { enabled: true }, typeSchemas: { entity }, ...extra });
const effective = (entity) => validation.resolveMetaRefs(meta(entity));
const entity = (type, properties, name = 'Tom') => ({ name, type, properties });

/** Every property schema of an effective map, with the place it sits at. */
function propertiesOf(typeSchemas) {
  return Object.entries(typeSchemas.entity ?? {}).flatMap(([t, s]) => Object.entries(s.propertySchemas ?? {}).map(([p, ps]) => [`${t}.${p}`, ps]));
}

describe('G1: every pair of declarers is compared, and the refusal is the save\'s', () => {
  const ROWS = [
    ['two parents with enums that do not meet, the child declaring the property itself', E({
      Big: { propertySchemas: { size: { enum: ['a'] } } }, Small: { propertySchemas: { size: { enum: ['b'] } } },
      Cat: { subTypeOf: ['Big', 'Small'], propertySchemas: { size: { type: 'string' } } } }), 1, ['Cat', 'Big', 'Small']],
    ['a number against a string between two parents, the child declaring the property itself', E({
      Big: { propertySchemas: { size: { type: 'number' } } }, Small: { propertySchemas: { size: { type: 'string' } } },
      Cat: { subTypeOf: ['Big', 'Small'], propertySchemas: { size: { required: true } } } }), 1, ['Cat', 'Big', 'Small']],
    ['three parents, the conflict between the second and the third', E({
      P: { propertySchemas: { x: { required: true } } }, Q: { propertySchemas: { x: { type: 'number' } } }, R: { propertySchemas: { x: { type: 'string' } } },
      C: { subTypeOf: ['P', 'Q', 'R'] } }), 1, ['C', 'Q', 'R']],
    ['three enums that each meet another and have no value in common', E({
      P: { propertySchemas: { x: { enum: ['a', 'b'] } } }, Q: { propertySchemas: { x: { enum: ['b', 'c'] } } }, R: { propertySchemas: { x: { enum: ['a', 'c'] } } },
      C: { subTypeOf: ['P', 'Q', 'R'] } }), 1, ['C', 'P', 'Q', 'R']],
    ['two patterns are no conflict: a conjunction', E({
      Big: { propertySchemas: { code: { pattern: '^a' } } }, Small: { propertySchemas: { code: { pattern: 'z$' } } },
      Cat: { subTypeOf: ['Big', 'Small'], propertySchemas: { code: { type: 'string' } } } }), 0, []],
  ];

  for (const [name, map, count, names] of ROWS) {
    it(`${name}: ${count === 0 ? 'no reason' : 'refused at save naming each type'}`, () => {
      const got = schema.typeRelationIssues(map, true);
      assert.equal(got.length, count, `${name}: ${JSON.stringify(got.map(i => `${i.type}.${i.field}:${i.reason}`))}`);
      const refusal = schema.typeSchemasRefusal(map, { library: [], rdf: ON });
      if (count === 0) {
        assert.equal(refusal, null, `a conjunction of patterns was refused: ${refusal?.message}`);
        return;
      }
      assert.ok(refusal, `${name}: the save did not refuse it`);
      for (const n of names) assert.ok(refusal.message.includes(`"${n}"`), `${name}: the refusal does not name ${n}: ${refusal.message}`);
      const reversed = Object.fromEntries(Object.entries(map.entity).reverse());
      assert.equal(schema.typeSchemasRefusal({ entity: reversed }, { library: [], rdf: ON })?.message ?? null, refusal.message, 'the refusal depends on key order');
    });
  }

  it('the effective schema of no row holds an empty enum, whether the row is refused or not', () => {
    for (const [name, map] of ROWS) {
      const folded = schema.effectiveTypeSchemas(map, true);
      for (const [at, ps] of propertiesOf(folded)) {
        assert.ok(!Array.isArray(ps.enum) || ps.enum.length > 0, `${name}: ${at} folded to an empty enum, which the validator skips (anything passes)`);
      }
    }
  });

  it('patterns are a conjunction: the fold keeps both, and a value must match each', () => {
    const m = effective(ROWS[4][1].entity);
    assert.deepEqual(validation.validateEntity(m, entity('Cat', { code: 'abz' })), [], 'a value that meets both patterns was refused');
    const onlyFirst = validation.validateEntity(m, entity('Cat', { code: 'ab' }));
    assert.deepEqual(onlyFirst.map(r => `${r.code}:${r.params?.pattern}`), ['pattern:z$'], 'the second ancestor\'s pattern was not checked');
    const onlySecond = validation.validateEntity(m, entity('Cat', { code: 'zz' }));
    assert.deepEqual(onlySecond.map(r => `${r.code}:${r.params?.pattern}`), ['pattern:^a'], 'the first ancestor\'s pattern was not checked');
  });
});

describe('G5: an ancestor whose $ref does not resolve is never skipped', () => {
  it('a subtype gets the ancestor\'s unresolved-reference violation, naming it; the ancestor\'s own record gets the same one', () => {
    const m = validation.resolveMetaRefs(meta({ Animal: { $ref: 'library:gone' }, Cat: { subTypeOf: ['Animal'], propertySchemas: { whiskers: { type: 'number' } } } }));
    const own = validation.validateEntity(m, entity('Animal', {}));
    assert.deepEqual(own.map(r => r.code), ['ref_unresolved']);
    const rows = validation.validateEntity(m, entity('Cat', { whiskers: 12 }));
    assert.deepEqual(rows.map(r => r.code), ['ref_unresolved'], 'a Cat below an ancestor that does not resolve was judged by its own schema alone');
    assert.equal(rows[0].inheritedFrom, 'Animal');
    assert.equal(rows[0].field, '$ref');
  });
});

describe('G6: a constraint names the type that contributed it', () => {
  it('Cat < Pet < Animal: Pet declares legs without required, Animal requires it: the row names Animal', () => {
    const m = effective({
      Animal: { propertySchemas: { legs: { type: 'number', required: true } } },
      Pet: { subTypeOf: ['Animal'], propertySchemas: { legs: { type: 'number' } } },
      Cat: { subTypeOf: ['Pet'] },
    });
    const row = validation.validateEntity(m, entity('Cat', {})).find(r => r.field === 'properties.legs');
    assert.ok(row, 'no row for legs');
    assert.equal(row.code, 'required');
    assert.equal(row.inheritedFrom, 'Animal', `the row names ${row.inheritedFrom}, not the type that requires it`);
  });

  it('a requirement the type makes itself names no ancestor', () => {
    const m = effective({ Animal: { propertySchemas: { legs: { type: 'number' } } }, Cat: { subTypeOf: ['Animal'], propertySchemas: { legs: { required: true } } } });
    const row = validation.validateEntity(m, entity('Cat', {})).find(r => r.field === 'properties.legs');
    assert.equal(row.inheritedFrom, undefined);
  });
});

describe('T2: a bound a subtype narrows is read in the unit the property carries', () => {
  const m = () => effective({
    Animal: { propertySchemas: { weight: { type: 'number', carries: { kind: 'quantity', unit: 'kg' }, minimum: 1 } } },
    Cat: { subTypeOf: ['Animal'], propertySchemas: { weight: { maximum: 10 } } },
  });
  it('5000 g is 5 kg and passes; 20 kg is over the narrowed maximum; 500 g is under the inherited minimum', () => {
    assert.deepEqual(validation.validateEntity(m(), entity('Cat', { weight: 5000, 'weight@unit': 'g' })), []);
    assert.deepEqual(validation.validateEntity(m(), entity('Cat', { weight: 20 })).map(r => r.code), ['maximum']);
    assert.deepEqual(validation.validateEntity(m(), entity('Cat', { weight: 500, 'weight@unit': 'g' })).map(r => r.code), ['minimum']);
  });
});

describe('T3: only constraints are inherited, never a property\'s description or earlier names', () => {
  it('Cat\'s effective legs holds Animal\'s constraints and iri, and neither its description nor its renamedFrom', () => {
    const animal = { propertySchemas: { legs: { type: 'number', required: true, description: 'how many it stands on', renamedFrom: ['limbs'], iri: 'https://zoo.example/legs' } } };
    const cat = schema.effectiveTypeSchemas({ entity: { Animal: animal, Cat: { subTypeOf: ['Animal'], propertySchemas: { legs: { maximum: 4 } } }, Dog: { subTypeOf: ['Animal'] } } }, true).entity;
    assert.deepEqual(cat.Cat.propertySchemas.legs, { maximum: 4, type: 'number', required: true, iri: 'https://zoo.example/legs' });
    assert.deepEqual(cat.Dog.propertySchemas.legs, { type: 'number', required: true, iri: 'https://zoo.example/legs' }, 'an inherited-whole property took its description or its earlier names');
    assert.deepEqual(cat.Animal, animal, 'the ancestor changed');
  });
});
