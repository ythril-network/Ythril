/**
 * The ER model (`actualSchema`) answers the D-75 declarations an agent cannot read elsewhere: where each inherited property comes from, and
 * what each edge label reads as (Q-775, design 4.3; U-4).
 *
 * ## What it prevents
 *
 * The ER answer listed a type's properties from its effective schema without saying which came from an ancestor, so a reader could not tell
 * `Cat.legs` (declared by `Animal`) from a property `Cat` declares; and it said nothing of an edge label's inverse name, symmetry,
 * transitivity or cardinality, nor of the fixed `sameAs`/`differentFrom` while RDF is on. The type relations themselves are NOT repeated here:
 * `typeHierarchy` answers them on both meta doors, and a second answer of the same links would drift.
 *
 * ## What holds
 *
 * - `ErProperty.inheritedFrom` names the ancestor or equivalent a property comes from (the package's `inheritedFromOf` over the effective meta),
 *   and is absent on a property the type declares itself.
 * - `ErModel.labelReadings`, per declared label: `inverseName`, `symmetric`, `transitive`, `functional`, `inverseFunctional`, and `fixed` for
 *   a fixed RDF label; a flag that is false is left out, and a space with no edge types answers no `labelReadings`.
 * - The fields are additive and optional: a model of a space with neither has exactly the keys it had; `ErEntityType` gains no `subTypeOf`
 *   and no `equivalentTo` (read from the source of both the server's and the client's type).
 *
 * Run: node --test testing/standalone/the-er-model-answers-the-declarations.test.js   (after the schema and server builds)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempInstanceDir, removeInstanceDir } from './_vote-round-instance.mjs';

const ROOT = process.cwd();
let er, validation, dir;
after(() => removeInstanceDir(dir));
before(async () => {
  // The root the server modules read when they load: a folder of this run's own, never a path of the machine the test was written on.
  dir = tempInstanceDir('ythril-er-declarations-');
  validation = await import('../../server/dist/spaces/schema-validation.js');
  er = await import('../../server/dist/brain/er-model.js');
});

/** What the records of a space with two cats say, counted by the server's own function. */
const shapeOfTwoCats = () => er.observeErShape({
  spaceId: 'zoo', entities: [{ _id: 'c1', type: 'Cat' }, { _id: 'c2', type: 'Cat' }], edges: [], links: { facts: [], chrono: [], files: [] },
  truncated: null, totals: { entities: 2, edges: 0 },
});
const TYPES = {
  entity: {
    Animal: { propertySchemas: { legs: { type: 'number', required: true } } },
    Cat: { subTypeOf: ['Animal'], propertySchemas: { name: { type: 'string' } } },
  },
  edge: {
    owns: { inverseOf: 'ownedBy', functional: true },
    knows: { symmetric: true, transitive: true },
    holds: { inverseFunctional: true },
    near: {},
  },
};
const effective = (rdf) => validation.resolveMetaRefs({ ...(rdf ? { rdf: { enabled: true } } : {}), typeSchemas: structuredClone(TYPES) });
const modelOf = (meta) => er.joinDeclared(shapeOfTwoCats(), meta.typeSchemas.entity, er.erLabelReadingsOf(meta));

describe('the ER model answers the declarations', () => {
  it('an inherited property names where it comes from; an own one does not', () => {
    const model = modelOf(effective(true));
    const cat = model.entityTypes.find(t => t.type === 'Cat');
    assert.ok(cat, 'Cat is not in the model');
    assert.deepEqual(cat.properties.find(p => p.name === 'legs'), { name: 'legs', type: 'number', required: true, inheritedFrom: 'Animal' });
    assert.deepEqual(cat.properties.find(p => p.name === 'name'), { name: 'name', type: 'string', required: false });
    const animal = model.entityTypes.find(t => t.type === 'Animal');
    assert.equal(animal.properties.find(p => p.name === 'legs').inheritedFrom, undefined, 'Animal declares legs itself');
  });

  it('each declared label reads as it is declared, and the fixed labels show while RDF is on', () => {
    const { labelReadings } = modelOf(effective(true));
    assert.deepEqual(labelReadings?.owns, { inverseName: 'ownedBy', functional: true });
    assert.deepEqual(labelReadings?.knows, { symmetric: true, transitive: true });
    assert.deepEqual(labelReadings?.holds, { inverseFunctional: true });
    assert.deepEqual(labelReadings?.near, {});
    assert.equal(labelReadings?.sameAs?.fixed, true, `sameAs is not answered as fixed: ${JSON.stringify(labelReadings?.sameAs)}`);
    assert.equal(labelReadings?.sameAs?.symmetric, true);
    assert.equal(labelReadings?.differentFrom?.fixed, true);
    assert.equal(labelReadings?.ownedBy, undefined, 'an inverse name is no declared label: it is answered on the label it reads backwards');
  });

  it('with RDF off no fixed label is answered', () => {
    const { labelReadings } = modelOf(effective(false));
    assert.ok(labelReadings?.owns, 'the declared labels are answered with RDF off too');
    assert.equal(labelReadings.sameAs, undefined);
    assert.equal(labelReadings.differentFrom, undefined);
  });

  it('the fields are additive: a space with no edge types and nothing inherited answers exactly the keys it had', () => {
    const meta = validation.resolveMetaRefs({ typeSchemas: { entity: { Rock: { propertySchemas: { mass: { type: 'number' } } } } } });
    const model = er.joinDeclared(shapeOfTwoCats(), meta.typeSchemas.entity, er.erLabelReadingsOf(meta));
    assert.deepEqual(Object.keys(model).sort(), ['danglingByKind', 'danglingEdges', 'entityTypes', 'relationships', 'spaceId', 'totals', 'truncated']);
    assert.deepEqual(model.entityTypes.find(t => t.type === 'Rock').properties, [{ name: 'mass', type: 'number', required: false }]);
  });

  for (const file of ['server/src/brain/er-model.ts', 'client/src/app/core/er-model.types.ts']) {
    it(`${file}: the new fields are optional, and ErEntityType names no subTypeOf or equivalentTo (typeHierarchy answers them)`, () => {
      const src = readFileSync(join(ROOT, file), 'utf8');
      const body = (name) => new RegExp(String.raw`export interface ${name}\b[^{]*\{([\s\S]*?)\n\}`).exec(src)?.[1] ?? '';
      assert.match(body('ErProperty'), /\binheritedFrom\?:/, `${file}: ErProperty has no optional inheritedFrom`);
      assert.match(body('ErModel'), /\blabelReadings\?:/, `${file}: ErModel has no optional labelReadings`);
      const entity = body('ErEntityType');
      assert.ok(entity.length > 0, `${file}: interface ErEntityType not found`);
      assert.doesNotMatch(entity, /\b(?:subTypeOf|equivalentTo)\??:/, `${file}: ErEntityType answers a relation typeHierarchy answers`);
    });
  }
});
