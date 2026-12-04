/**
 * A space with RDF on reads the fixed definitions `sameAs` (symmetric, transitive) and `differentFrom` (symmetric) in its effective meta and
 * its fingerprint, never in its stored or sent meta; an existing space stays byte-identical until it is switched (Q-769).
 *
 * ## What it prevents
 *
 * The fixed definitions are merged at read time, never written ("permitted by construction rather than seeded into each space", the owner
 * ruling quoted in `server/src/spaces/schema-validation.ts`). Each forgettable part has a row here:
 * - a merge placed inside the send form (`inlineResolvableRefs`) ships the definitions to every peer, and one placed before the early returns
 *   of `resolveMetaRefs` misses a space with RDF on and no `typeSchemas` at all (design B-769-1);
 * - an allowlist that counts a fixed definition closes the edge labels of a space that declared none, so every label it wrote before is
 *   refused the moment RDF is switched on (design B-769-2);
 * - a fingerprint that does not move on the switch names a schema the records are no longer judged by; one that moves for a space that was
 *   never switched restamps every record of every space on upgrade;
 * - an own `sameAs` beside the fixed one makes the label mean two things: it is refused at every save door while RDF is on, in both orders;
 * - switching RDF off while the space still uses it is refused in one shape that names each cause (the declarations here; the stored edges in
 *   `switching-rdf-off-is-refused-while-the-space-uses-it-db.test.js`).
 *
 * Run: node --test testing/standalone/an-rdf-space-has-the-fixed-definitions.test.js   (after the schema and server builds)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { tempInstanceDir } from './_vote-round-instance.mjs';
import { bootSchemaInstance, INLINE_DOORS, CREATE_DOOR, VALIDATE_DOORS } from './_schema-doors.mjs';

const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

/** Freeze every level, so a merge that writes into the stored object throws here instead of corrupting it. */
function deepFrozen(value) {
  if (value && typeof value === 'object') { for (const v of Object.values(value)) deepFrozen(v); Object.freeze(value); }
  return value;
}

/** The schemas a space can have, each with RDF absent, off and on. */
const SHAPES = Object.freeze({
  'no schema': {},
  'entity types only': { typeSchemas: { entity: { Person: {} } } },
  'an edge allowlist': { typeSchemas: { entity: { Person: {} }, edge: { knows: { description: 'who knows whom' } } } },
});
const RDF = Object.freeze({ absent: undefined, off: { enabled: false }, on: { enabled: true } });
const metaOf = (shape, rdf) => deepFrozen({ ...structuredClone(SHAPES[shape]), ...(RDF[rdf] ? { rdf: structuredClone(RDF[rdf]) } : {}) });

const dir = tempInstanceDir('ythril-rdf-fixed-');
const SPACE = 'linked';
const PLAIN = 'plain';

let inst, schema, validation, stamp, memo;
before(async () => {
  inst = await bootSchemaInstance(dir, {
    spaces: [
      { id: SPACE, label: 'Linked', folders: [], meta: { rdf: { enabled: true }, typeSchemas: { entity: { Person: {} } } } },
      { id: PLAIN, label: 'Plain', folders: [], meta: { typeSchemas: { entity: { Person: {} } } } },
      { id: 'general', label: 'General', builtIn: true, folders: [] },
    ],
  });
  schema = await import('../../schema/dist/internal.js');
  validation = await import('../../server/dist/spaces/schema-validation.js');
  stamp = await import('../../server/dist/spaces/schema-stamp.js');
  memo = await import('../../server/dist/spaces/schema-closure-memo.js');
});
after(() => inst?.close());

const fingerprint = (meta) => stamp.schemaFingerprintOf({ meta });
/** The fingerprint d710bf7cb gives a meta: the hash of the send form's text. A space never switched on must keep it. */
const fingerprintBefore = (meta) => sha256(schema.schemaFingerprintTextOf(validation.inlineResolvableRefs(meta)));

describe('a space that is not switched on is byte-identical', () => {
  for (const shape of Object.keys(SHAPES)) {
    for (const rdf of ['absent', 'off']) {
      it(`${shape}, RDF ${rdf}: the effective meta is the stored object, the send form is too, and the fingerprint is today's`, () => {
        const meta = metaOf(shape, rdf);
        assert.equal(validation.resolveMetaRefs(meta), meta, 'the effective meta of a space with RDF not on is not the stored object');
        assert.equal(validation.inlineResolvableRefs(meta), meta, 'the send form of a space with RDF not on is not the stored object');
        assert.equal(fingerprint(meta), fingerprintBefore(meta), 'the fingerprint of a space with RDF not on moved');
      });
    }
  }
});

describe('switching on', () => {
  for (const shape of Object.keys(SHAPES)) {
    it(`${shape}: the effective meta holds sameAs and differentFrom, the stored and the sent meta do not`, () => {
      const meta = metaOf(shape, 'on');
      const effective = validation.resolveMetaRefs(meta);
      assert.deepEqual(
        { symmetric: effective.typeSchemas?.edge?.sameAs?.symmetric, transitive: effective.typeSchemas?.edge?.sameAs?.transitive },
        { symmetric: true, transitive: true }, 'sameAs is not in the effective meta as symmetric and transitive');
      assert.equal(effective.typeSchemas?.edge?.differentFrom?.symmetric, true, 'differentFrom is not in the effective meta as symmetric');
      assert.equal(effective.typeSchemas?.edge?.differentFrom?.transitive, undefined, 'differentFrom reads transitive');
      assert.equal(meta.typeSchemas?.edge?.sameAs, undefined, 'the stored meta was given sameAs');
      const sent = validation.inlineResolvableRefs(meta);
      assert.equal(sent.typeSchemas?.edge?.sameAs, undefined, 'the send form carries sameAs');
      assert.equal(sent.typeSchemas?.edge?.differentFrom, undefined, 'the send form carries differentFrom');
    });

    it(`${shape}: off, on, on, off, on gives exactly two fingerprints, and on is not off`, () => {
      const seen = ['off', 'on', 'on', 'off', 'on'].map(rdf => fingerprint(metaOf(shape, rdf)));
      assert.equal(new Set(seen).size, 2, `the sequence gave ${new Set(seen).size} fingerprints`);
      assert.notEqual(seen[1], seen[0], 'switching on did not change the fingerprint');
      assert.equal(seen[3], seen[0], 'switching off did not give the fingerprint back');
    });
  }

  it('the package merge returns any meta whose RDF is not on as itself, and never overwrites an own definition', () => {
    assert.equal(typeof schema.withRdfFixedDefinitions, 'function', 'withRdfFixedDefinitions is not exported by the schema package');
    const off = metaOf('an edge allowlist', 'off');
    assert.equal(schema.withRdfFixedDefinitions(off), off);
    const own = deepFrozen({ rdf: { enabled: true }, typeSchemas: { edge: { sameAs: { description: 'own' } } } });
    const merged = schema.withRdfFixedDefinitions(own);
    assert.deepEqual(merged.typeSchemas.edge.sameAs, { description: 'own' }, 'the merge overwrote an own definition');
    assert.equal(merged.typeSchemas.edge.differentFrom.symmetric, true);
    assert.equal(schema.isFixedDefinition('edge', 'sameAs', merged.typeSchemas.edge.differentFrom), false);
    assert.equal(schema.isFixedDefinition('edge', 'differentFrom', merged.typeSchemas.edge.differentFrom), true);
    assert.equal(schema.isFixedDefinition('edge', 'sameAs', own.typeSchemas.edge.sameAs), false, 'an own sameAs reads as the fixed one');
  });
});

describe('the allowlist: a fixed definition is no type of the space\'s own', () => {
  const edge = (label) => ({ from: 'a', to: 'b', label });
  const refused = (meta, label) => validation.validateEdge(validation.resolveMetaRefs(meta), edge(label)).some(v => v.code === 'type_not_allowed');

  for (const shape of ['no schema', 'entity types only']) {
    it(`${shape}, switched on: every label it accepted before is still accepted, and so are the fixed ones`, () => {
      const meta = metaOf(shape, 'on');
      assert.ok(validation.resolveMetaRefs(meta)?.typeSchemas?.edge?.sameAs, 'the effective meta holds no sameAs, so the allowlist row asks nothing');
      assert.equal(validation.kindHasAllowlist(validation.resolveMetaRefs(meta)?.typeSchemas, 'edge'), false, 'the fixed definitions closed the edge labels');
      for (const label of ['worksWith', 'sameAs', 'differentFrom']) assert.equal(refused(meta, label), false, `${label} was refused`);
      assert.equal(refused(metaOf(shape, 'off'), 'worksWith'), false);
    });
  }

  it('an own allowlist admits the fixed labels beside its own and refuses any other', () => {
    const meta = metaOf('an edge allowlist', 'on');
    assert.equal(refused(meta, 'knows'), false);
    assert.equal(refused(meta, 'sameAs'), false, 'sameAs was refused beside an own allowlist');
    assert.equal(refused(meta, 'differentFrom'), false);
    assert.equal(refused(meta, 'worksWith'), true, 'an undeclared label was admitted beside an own allowlist');
    assert.equal(refused(metaOf('an edge allowlist', 'off'), 'sameAs'), true, 'sameAs was admitted with RDF off');
  });
});

describe('the fixed definitions are part of every RDF space\'s fingerprint, so their words are pinned (slice 1 review S2)', () => {
  it('a change to a fixed definition, a description included, moves the fingerprint of every space with RDF on: ship it deliberately', () => {
    assert.deepEqual(JSON.parse(JSON.stringify(schema.RDF_FIXED_DEFINITIONS)), {
      sameAs: { description: 'owl:sameAs: the two records describe one thing. Fixed while RDF is on; read symmetric and transitive.', symmetric: true, transitive: true },
      differentFrom: { description: 'owl:differentFrom: the two records describe different things. Fixed while RDF is on; read symmetric.', symmetric: true },
    });
  });
});

describe('the label readings follow the switch', () => {
  it('sameAs reads symmetric and transitive in a space with RDF on, and as nothing declared in one with RDF off', () => {
    const on = memo.labelReadingsFor(stamp.readMetaForWrite(SPACE));
    assert.deepEqual(on.of('sameAs'), { stored: 'sameAs', flipped: false, symmetric: true, transitive: true, inverseFunctional: false });
    assert.deepEqual(on.of('differentFrom'), { stored: 'differentFrom', flipped: false, symmetric: true, transitive: false, inverseFunctional: false });
    assert.equal(memo.labelReadingsFor(stamp.readMetaForWrite(PLAIN)).of('sameAs'), undefined);
  });

  it('the meta door\'s fingerprint is the stamp a write makes', () => {
    const space = inst.loader.getConfig().spaces.find(s => s.id === SPACE);
    assert.equal(stamp.schemaFingerprintOf(space), stamp.readMetaForWrite(SPACE).stamp.fp);
    assert.notEqual(stamp.schemaFingerprintOf(space), fingerprintBefore(space.meta), 'the switched space has the fingerprint of an unswitched one');
  });
});

describe('an own definition of a fixed label is refused while RDF is on', () => {
  const OWN = { edge: { sameAs: { description: 'own' } } };
  const ON = { before: true, after: true };

  it('declared while on, and switched on while declared: one check on the state the write leaves', () => {
    const declared = schema.typeSchemasRefusal(OWN, { library: [], rdf: ON });
    assert.ok(declared, 'an own sameAs was accepted while RDF is on');
    assert.match(declared.message, /'sameAs' is a fixed definition of a space with RDF on/);
    const switched = schema.typeSchemasRefusal({}, { library: [], after: OWN, before: OWN, rdf: { before: false, after: true } });
    assert.ok(switched, 'switching on beside an own sameAs was accepted');
    assert.match(switched.message, /'sameAs'/);
    assert.equal(schema.typeSchemasRefusal(OWN, { library: [], rdf: { before: false, after: false } }), null, 'an own sameAs was refused with RDF off');
  });

  it('an own label whose inverse is a fixed label is refused while on', () => {
    const refusal = schema.typeSchemasRefusal({ edge: { alias: { inverseOf: 'sameAs' } } }, { library: [], rdf: ON });
    assert.ok(refusal, 'inverseOf: sameAs was accepted while RDF is on');
    assert.match(refusal.message, /"alias"/);
    assert.match(refusal.message, /"sameAs"/);
  });

  it('the package\'s offline check refuses it the same way', () => {
    const out = schema.validateSpaceMeta({ rdf: { enabled: true }, typeSchemas: OWN });
    assert.equal(out.ok, false, 'validateSpaceMeta accepted an own sameAs with RDF on');
    assert.match(out.message, /fixed definition/);
  });

  describe('at every save door', () => {
    beforeEach(() => inst.reset());
    for (const door of [...INLINE_DOORS, CREATE_DOOR, ...VALIDATE_DOORS]) {
      it(`${door}: refused 422 naming sameAs, and nothing stored`, async () => {
        const before = inst.heldTypes(SPACE);
        const meta = { ...(door === CREATE_DOOR ? { rdf: { enabled: true } } : {}), typeSchemas: { edge: { sameAs: { description: 'own' } } } };
        const out = await inst.doors[door](SPACE, meta);
        assert.equal(out.status, 422, `${door}: ${out.text}`);
        assert.match(out.text, /sameAs/);
        assert.deepEqual(inst.heldTypes(SPACE), before, `${door} stored something`);
      });
    }
  });
});

describe('switching RDF off while relations are declared is a warning, not a refusal (Q-1069)', () => {
  const RELATED = { entity: { Animal: {}, Cat: { subTypeOf: ['Animal'] }, Felis: { equivalentTo: ['Cat'] } } };

  it('a switch-off that keeps the declarations unchanged is no refusal of any code', () => {
    const refusal = schema.typeSchemasRefusal({}, { library: [], after: RELATED, before: RELATED, rdf: { before: true, after: false } });
    assert.equal(refusal, null, `switching off beside kept declarations was refused: ${JSON.stringify(refusal)}`);
    assert.equal(schema.rdfSwitchOffRefusal, undefined, 'the retired switch-off refusal is still exported by the schema package');
  });

  it('the package builds the one warning row: the declarations, the stored edges per label, and no "remove first"', () => {
    assert.equal(typeof schema.rdfSwitchWarning, 'function', 'rdfSwitchWarning is not exported by the schema package');
    const off = schema.rdfSwitchWarning('off', { declarations: ['entity:Cat.subTypeOf'], storedEdges: { sameAs: 2, differentFrom: 1 }, counted: true }, 'zoo');
    assert.equal(off.code, 'rdf_switched_off');
    assert.deepEqual(off.declarations, ['entity:Cat.subTypeOf']);
    assert.deepEqual(off.storedEdges, { sameAs: 2, differentFrom: 1 });
    assert.equal(off.counted, true);
    assert.match(off.message, /2 sameAs edges/);
    assert.match(off.message, /1 differentFrom edge\b/);
    assert.doesNotMatch(off.message, /first/i, 'the warning still tells the user to clear something first');
    assert.equal(schema.rdfSwitchWarning('off', { declarations: [], storedEdges: { sameAs: 0, differentFrom: 0 }, counted: true }, 'zoo'), null,
      'a space that uses nothing of RDF was warned');
  });

  it('the switch-on row points to the stored-data dry run, and a caller who may not read records is told no count', () => {
    const on = schema.rdfSwitchWarning('on', { declarations: [], storedEdges: { sameAs: 1, differentFrom: 0 }, counted: true, nameEdges: false }, 'zoo');
    assert.equal(on.code, 'rdf_switched_on');
    assert.deepEqual(on.dryRun, { method: 'POST', path: '/api/spaces/zoo/validate-schema', tool: 'schema_validate', body: { against: 'current' } });
    assert.equal(on.storedEdges, undefined, 'the count was named to a caller who may not read records');
    assert.doesNotMatch(on.message, /sameAs edge/);
  });
});
