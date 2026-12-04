/**
 * The effective meta every validator is handed folds each type with its ancestors and equivalents, is computed once per schema version, and
 * cannot be dropped by a caller (Q-772).
 *
 * ## What it prevents
 *
 * A type declared `subTypeOf: ['Animal']` stores the relation (Q-770), but a validator that reads the type's own schema holds a `Cat` to
 * `Cat` alone: a `Cat` without `Animal`'s required `legs` is stored in a strict space. Each forgettable part has a row here:
 * - the FOLD: required united, enums intersected, bounds tightened, a scalar (a default) from the nearest declarer, ancestor rules under
 *   `<Ancestor>.<rule>`, the naming pattern inherited; storage policy (`retention`) not inherited; an ancestor unchanged by its subtypes;
 *   RDF off folds nothing;
 * - the VALIDATORS read it: a `Cat` missing `legs` is refused with a row that names `Animal`, an inherited rule runs under its key, an
 *   inherited enum refuses, an inherited default fills;
 * - the ENDPOINTS: `endpoints.from: ['Animal']` admits a `Cat` and an equivalent of a `Cat`; an `edge:` member is not a type and is never
 *   widened (D-80);
 * - the GUARD: a validator handed a meta that declares a relation and was not made by `resolveMetaRefs` throws, so a door that hands the
 *   stored meta fails loudly instead of judging by the type alone;
 * - the FROZEN result: a caller that writes into the effective meta throws, instead of corrupting the memo every later write reads;
 * - the MEMO: `getSpaceMeta` runs per result row on read paths, so the fold is made once per stored meta object, made again when a
 *   library entry a `$ref` names is edited, and a space with no `$ref`, no RDF and no relation gets its stored object back.
 *
 * Run: node --test testing/standalone/the-effective-meta-is-computed-once-per-schema-version.test.js   (after the schema and server builds)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { tempInstanceDir } from './_vote-round-instance.mjs';
import { bootSchemaInstance } from './_schema-doors.mjs';

/** Freeze every level, so a fold that writes into the stored object throws here instead of corrupting it. */
function deepFrozen(value) {
  if (value && typeof value === 'object') { for (const v of Object.values(value)) deepFrozen(v); Object.freeze(value); }
  return value;
}

const ANIMAL = Object.freeze({
  namingPattern: '^[A-Z]',
  retention: { days: 30 },
  propertySchemas: {
    legs: { type: 'number', required: true, minimum: 0 },
    colour: { type: 'string', enum: ['black', 'ginger'] },
    sound: { type: 'string', default: 'quiet' },
  },
  rules: { 'has-legs': { rule: 'self.properties.legs >= 2', message: 'an animal stands on two legs or more' } },
});
const PET = Object.freeze({ subTypeOf: ['Animal'], propertySchemas: { owner: { type: 'string', required: true } } });
const CAT = Object.freeze({
  subTypeOf: ['Pet'],
  propertySchemas: { legs: { type: 'number', maximum: 4 }, colour: { type: 'string' }, whiskers: { type: 'number' } },
  rules: { 'has-legs': { rule: 'self.properties.legs <= 4', message: 'a cat has at most four legs' } },
});
const FELIS = Object.freeze({ equivalentTo: ['Cat'] });

/** A strict space with RDF `rdf`, the hierarchy `Cat < Pet < Animal`, `Felis` equivalent to `Cat`, a `Rock`, and three edge labels. */
const zooMeta = (rdf = true) => deepFrozen({
  validationMode: 'strict',
  ...(rdf ? { rdf: { enabled: true } } : {}),
  typeSchemas: {
    entity: { Animal: structuredClone(ANIMAL), Pet: structuredClone(PET), Cat: structuredClone(CAT), Felis: structuredClone(FELIS), Rock: {} },
    edge: {
      feeds: { endpoints: { from: ['Animal'] } },
      purrsAt: { endpoints: { from: ['entity:Cat'] } },
      qualifies: { endpoints: { from: ['edge:Animal'] } },
    },
  },
});

const dir = tempInstanceDir('ythril-effective-meta-');
const AT = '2026-11-01T00:00:00.000Z';
const entry = (schema) => ({ name: 'zoo-animal', knowledgeType: 'entity', typeName: 'Animal', schema: structuredClone(schema), createdAt: AT, updatedAt: AT });

let inst, validation, schema;
before(async () => {
  inst = await bootSchemaInstance(dir, {
    spaces: [
      { id: 'general', label: 'General', builtIn: true, folders: [] },
      { id: 'zoo', label: 'Zoo', folders: [], meta: { validationMode: 'strict', rdf: { enabled: true },
        typeSchemas: { entity: { Animal: { $ref: 'library:zoo-animal' }, Cat: { subTypeOf: ['Animal'] } } } } },
      { id: 'plain', label: 'Plain', folders: [], meta: { validationMode: 'strict', typeSchemas: { entity: { Person: { propertySchemas: { age: { type: 'number' } } } } } } },
    ],
    library: [entry({ propertySchemas: { legs: { type: 'number' } } })],
  });
  validation = await import('../../server/dist/spaces/schema-validation.js');
  schema = await import('../../schema/dist/internal.js');
});
after(() => inst?.close());

const entity = (type, properties, name = 'Tom') => ({ name, type, properties });
const codesAt = (rows) => rows.map(r => `${r.code}@${r.field}`).sort();

describe('the fold: a type is its own definition and every ancestor\'s and equivalent\'s, as a conjunction', () => {
  it('Cat < Pet < Animal folds required, bounds, enum, default, rules and naming pattern, and names where each came from', () => {
    const cat = validation.resolveMetaRefs(zooMeta()).typeSchemas.entity.Cat;
    assert.deepEqual(cat.propertySchemas.legs, { type: 'number', maximum: 4, required: true, minimum: 0 });
    assert.deepEqual(cat.propertySchemas.colour, { type: 'string', enum: ['black', 'ginger'] });
    assert.deepEqual(cat.propertySchemas.owner, { type: 'string', required: true });
    assert.deepEqual(cat.propertySchemas.sound, { type: 'string', default: 'quiet' });
    assert.deepEqual(cat.propertySchemas.whiskers, { type: 'number' });
    assert.deepEqual(Object.keys(cat.rules).sort(), ['Animal.has-legs', 'has-legs']);
    assert.equal(cat.namingPattern, '^[A-Z]');
    assert.equal(cat.retention, undefined, 'retention is the type\'s storage policy, not a constraint on its members');
    assert.deepEqual({ ...schema.inheritedFromOf(cat) }, {
      'legs.required': 'Animal', 'legs.minimum': 'Animal', 'colour.enum': 'Animal', owner: 'Pet', 'owner.required': 'Pet', sound: 'Animal', namingPattern: 'Animal',
    });
  });

  it('an equivalent is folded both ways, and an ancestor is unchanged by its subtypes', () => {
    const effective = validation.resolveMetaRefs(zooMeta()).typeSchemas.entity;
    assert.deepEqual(effective.Felis.propertySchemas, effective.Cat.propertySchemas, 'Felis is not Cat\'s definition');
    assert.deepEqual(effective.Animal, ANIMAL, 'Animal changed because it has subtypes');
    assert.deepEqual(effective.Rock, {});
  });

  it('with RDF off nothing is folded, and the stored object is handed back', () => {
    const off = zooMeta(false);
    assert.equal(validation.resolveMetaRefs(off), off);
    assert.deepEqual(validation.validateEntity(off, entity('Cat', {})), [], 'a Cat with RDF off was held to Animal');
  });
});

describe('the validators read the fold', () => {
  const meta = () => validation.resolveMetaRefs(zooMeta());

  it('a Cat missing Animal\'s required legs is refused with a row that names Animal; Pet\'s owner names Pet', () => {
    const rows = validation.validateEntity(meta(), entity('Cat', { colour: 'black' }));
    const legs = rows.find(r => r.field === 'properties.legs');
    assert.ok(legs, `no row for legs: ${JSON.stringify(rows)}`);
    assert.equal(legs.code, 'required');
    assert.equal(legs.inheritedFrom, 'Animal');
    assert.equal(rows.find(r => r.field === 'properties.owner')?.inheritedFrom, 'Pet');
  });

  it('an inherited enum refuses, an inherited bound refuses, the own bound still refuses, and the naming pattern is Animal\'s', () => {
    const rows = validation.validateEntity(meta(), entity('Cat', { legs: 5, owner: 'Ann', colour: 'white' }, 'tom'));
    assert.deepEqual(codesAt(rows), ['enum@properties.colour', 'maximum@properties.legs', 'naming_pattern@name', 'rule@rules.has-legs']);
    const below = validation.validateEntity(meta(), entity('Cat', { legs: -1, owner: 'Ann' }));
    assert.deepEqual(codesAt(below), ['minimum@properties.legs', 'rule@rules.Animal.has-legs']);
  });

  it('Animal\'s rule runs on a Cat under its key, and a Cat in order passes', () => {
    const rows = validation.validateEntity(meta(), entity('Cat', { legs: 1, owner: 'Ann' }));
    assert.deepEqual(codesAt(rows), ['rule@rules.Animal.has-legs']);
    assert.deepEqual(validation.validateEntity(meta(), entity('Cat', { legs: 4, owner: 'Ann', colour: 'ginger', whiskers: 12 })), []);
  });

  it('a Cat gets Animal\'s default, exactly as it is held to Animal\'s requirement', () => {
    assert.deepEqual(validation.applyPropertyDefaults(meta().typeSchemas.entity.Cat, { legs: 4 }), { legs: 4, sound: 'quiet' });
  });
});

describe('an endpoint that names a type admits its subtypes and equivalents, and never widens an edge: member', () => {
  const edge = (label, fromType) => validation.validateEdge(validation.resolveMetaRefs(zooMeta()), { label, properties: {} }, { fromType });
  const endpointRows = (rows) => rows.filter(r => r.code === 'endpoint_type').length;

  it('from: [Animal] admits Animal, a Cat (two steps down) and Felis (equivalent of a Cat); a Rock is refused', () => {
    assert.equal(endpointRows(edge('feeds', 'Animal')), 0);
    assert.equal(endpointRows(edge('feeds', 'Cat')), 0, 'a Cat was refused where an Animal is admitted');
    assert.equal(endpointRows(edge('feeds', 'Felis')), 0, 'an equivalent of a Cat was refused where an Animal is admitted');
    assert.equal(endpointRows(edge('feeds', 'Rock')), 1);
    assert.equal(endpointRows(edge('feeds', null)), 1, 'an untyped end was admitted');
  });

  it('from: [entity:Cat] admits Felis, and not Animal (an ancestor is no subtype)', () => {
    assert.equal(endpointRows(edge('purrsAt', 'Felis')), 0);
    assert.equal(endpointRows(edge('purrsAt', 'Animal')), 1);
  });

  it('from: [edge:Animal] is an edge member and passes untouched: a Cat is not admitted by it', () => {
    assert.equal(endpointRows(edge('qualifies', 'Cat')), 1);
  });
});

describe('the guard: a validator handed a meta no maker made throws when the meta declares a relation', () => {
  it('each validator throws on the stored meta of a space with relations, and on the in-memory one', () => {
    const stored = inst.loader.getConfig().spaces.find(s => s.id === 'zoo').meta;
    for (const meta of [stored, zooMeta()]) {
      assert.throws(() => validation.validateEntity(meta, entity('Cat', {})), /not effective/);
      assert.throws(() => validation.validateFact(meta, { type: 'x', properties: {} }), /not effective/);
      assert.throws(() => validation.validateChrono(meta, { type: 'x', title: 't', properties: {} }), /not effective/);
      assert.throws(() => validation.validateEdge(meta, { label: 'feeds', properties: {} }, {}), /not effective/);
    }
  });

  it('a plain meta with no relation passes as before, and so does the effective one', () => {
    assert.deepEqual(validation.validateEntity({ typeSchemas: { entity: { Person: {} } } }, entity('Person', {})), []);
    assert.doesNotThrow(() => validation.validateEntity(validation.resolveMetaRefs(zooMeta()), entity('Cat', {})));
  });
});

describe('the effective meta is frozen, and made once per schema version', () => {
  it('a caller that writes into it throws, and the stored meta is untouched', () => {
    const stored = inst.loader.getConfig().spaces.find(s => s.id === 'zoo').meta;
    const before_ = JSON.stringify(stored);
    const effective = validation.getSpaceMeta('zoo');
    assert.throws(() => { effective.typeSchemas.entity.Dog = {}; }, TypeError);
    assert.throws(() => { effective.typeSchemas = {}; }, TypeError);
    assert.throws(() => { effective.validationMode = 'off'; }, TypeError);
    assert.equal(JSON.stringify(stored), before_);
    stored.validationMode = 'strict'; // the stored meta itself is never frozen: a config write still edits it
  });

  it('two reads of an unchanged space fold once and answer the same object', () => {
    const a = validation.getSpaceMeta('zoo');
    const builds = validation.effectiveMetaBuildCount();
    const b = validation.getSpaceMeta('zoo');
    assert.equal(b, a);
    assert.equal(validation.effectiveMetaBuildCount(), builds, 'the second read folded again');
  });

  it('a library edit of a $ref ancestor folds again, and the subtype holds the new definition', async () => {
    const a = validation.getSpaceMeta('zoo');
    assert.equal(a.typeSchemas.entity.Cat.propertySchemas.legs.required, undefined);
    const builds = validation.effectiveMetaBuildCount();
    const answer = await inst.library.put('zoo-animal', { knowledgeType: 'entity', typeName: 'Animal', schema: { propertySchemas: { legs: { type: 'number', required: true } } } });
    assert.equal(answer.refused, false, answer.text.slice(0, 300));
    const b = validation.getSpaceMeta('zoo');
    assert.notEqual(b, a, 'the fold of the old library entry was served');
    assert.equal(validation.effectiveMetaBuildCount(), builds + 1);
    assert.equal(b.typeSchemas.entity.Cat.propertySchemas.legs.required, true);
    assert.equal(schema.inheritedFromOf(b.typeSchemas.entity.Cat)?.['legs'], 'Animal');
  });

  it('a space with no $ref, no RDF and no relation gets its stored object back', () => {
    const stored = inst.loader.getConfig().spaces.find(s => s.id === 'plain').meta;
    assert.equal(validation.getSpaceMeta('plain'), stored);
  });
});
