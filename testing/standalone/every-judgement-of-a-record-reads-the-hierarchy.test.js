/**
 * Every place that judges or shapes a record by its type's declaration reads the EFFECTIVE schema, the hierarchy folded in (Q-772, slice 2
 * review G2, G3, G4, T1).
 *
 * ## What it prevents
 *
 * A bundle that holds records to their ancestors on some doors only is the failure the slice exists to prevent. Each row is a door that
 * judged without the hierarchy:
 *
 * - **G2: a dry run of a proposed meta without `rdf`.** The refusal was judged by the space's switch, the fold by the proposal's own (absent)
 *   one, so a `Cat` missing its ancestor's required `legs` passed the dry run a save would refuse the records of. The proposal's effective
 *   meta takes the space's stored `rdf` when the proposal leaves it out: one helper, used by the refusal and by the fold.
 * - **G3: the RDF import translation.** It read the schemas with the library references inlined and nothing folded, so a property a `Cat`
 *   inherits was `any` to the translation: its literal was read by no declared type, its marks (`carries`) and merge functions were not
 *   found. It reads the effective meta.
 * - **G4: the extraction's endpoint pre-check.** It matched an endpoint by `allowed.includes(type)`: a subtype, an equivalent and the
 *   `entity:` spelling the instance admits were refused before anything was written. It asks the one `endpointAllows` the instance's edge
 *   validator asks.
 * - **T1: a record judged by the version it carries.** The version's text holds no switch field, but a version written with RDF on holds
 *   the fixed definitions (its text is the stamp text), so it is folded whatever the space's switch is now; judged by the current switch,
 *   a switch-off after the stamp judged its records without the fold. A version written while off can hold kept declarations (Q-1069) and
 *   is not folded.
 *
 * Run: node --test testing/standalone/every-judgement-of-a-record-reads-the-hierarchy.test.js   (after the schema and server builds)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { tempInstanceDir } from './_vote-round-instance.mjs';
import { bootSchemaInstance } from './_schema-doors.mjs';
import { RDF_FIXED_DEFINITIONS } from '../../schema/dist/internal.js';

const dir = tempInstanceDir('ythril-judgement-hierarchy-');
const RIGHTS = { instanceAdmin: true, perSpace: {} };
const ZOO = {
  Animal: { propertySchemas: { legs: { type: 'number', required: true } } },
  Cat: { subTypeOf: ['Animal'], propertySchemas: { whiskers: { type: 'number' } } },
};
let inst, validation, door, step, against, extraction;
before(async () => {
  inst = await bootSchemaInstance(dir, { spaces: [
    { id: 'general', label: 'General', builtIn: true, folders: [] },
    { id: 'zoo', label: 'Zoo', folders: [], meta: { validationMode: 'strict', rdf: { enabled: true }, typeSchemas: { entity: structuredClone(ZOO) } } },
    { id: 'plain', label: 'Plain', folders: [], meta: { validationMode: 'strict', typeSchemas: { entity: { Animal: structuredClone(ZOO.Animal) } } } },
  ] });
  validation = await import('../../server/dist/spaces/schema-validation.js');
  door = await import('../../server/dist/spaces/schema-validate-door.js');
  step = await import('../../server/dist/spaces/rdf-import-schema-step.js');
  against = await import('../../server/dist/spaces/schema-validate-against.js');
  extraction = await import('../../server/dist/extractor/validate-extraction.js');
});
after(() => inst?.close());

const entity = (type, properties, name = 'Tom') => ({ name, type, properties });

describe('G2: a dry run of a proposed meta that leaves rdf out is judged by the space\'s switch, refusal and fold alike', () => {
  const check = (spaceId, meta, record) => door.beginSchemaValidate({
    spaceId, memberIds: [spaceId], body: { meta, sample: { kind: 'entity', record } }, rights: RIGHTS, callerKey: 'g2',
  });

  it('on a space with RDF on, a Cat missing its ancestor\'s required legs is reported by the proposal that names no rdf', async () => {
    const out = await check('zoo', { validationMode: 'strict', typeSchemas: { entity: structuredClone(ZOO) } }, entity('Cat', {}));
    assert.equal(out.status, 200, out.error);
    const rows = out.answer.violations.flatMap(v => v.violations);
    assert.deepEqual(rows.map(r => `${r.code}@${r.field}`), ['required@properties.legs'], 'the proposal was not folded with the space\'s RDF switch');
    assert.equal(rows[0].inheritedFrom, 'Animal');
  });

  it('on a space with RDF off, the same proposal is refused for its relation, as a save refuses it', async () => {
    const out = await check('plain', { validationMode: 'strict', typeSchemas: { entity: structuredClone(ZOO) } }, entity('Cat', {}));
    assert.equal(out.status, 422);
    assert.match(out.error, /RDF off/);
  });

  it('a proposal that says rdf for itself is judged by it, not by the space\'s', async () => {
    const out = await check('plain', { validationMode: 'strict', rdf: { enabled: true }, typeSchemas: { entity: structuredClone(ZOO) } }, entity('Cat', {}));
    assert.equal(out.status, 200, out.error);
    assert.deepEqual(out.answer.violations.flatMap(v => v.violations).map(r => r.field), ['properties.legs']);
  });
});

describe('G3: the RDF import translation reads the effective meta', () => {
  const decided = () => ({ skip: new Set(), notAsked: new Set(), leaveOut: new Set() });
  const stored = () => ({ validationMode: 'strict', rdf: { enabled: true }, typeSchemas: { entity: structuredClone(ZOO) } });

  it('a property a Cat inherits is declared on the Cat the translation reads', async () => {
    const by = await step.translationBy(stored().typeSchemas, stored(), async function* () {}, [], decided());
    assert.deepEqual(by.meta.typeSchemas.entity.Cat.propertySchemas.legs, { type: 'number', required: true },
      'the translation read the Cat by its own declaration: its inherited property is any');
  });

  it('what the planners judge by stays the stored form: the Cat declares no legs of its own there', async () => {
    const by = await step.translationBy(stored().typeSchemas, stored(), async function* () {}, [], decided());
    assert.equal(by.planSchema.entity.Cat.propertySchemas.legs, undefined);
  });
});

describe('G4: the extraction pre-check asks the instance\'s own endpoint rule', () => {
  const entry = (knowledgeType, typeName, schema) => ({ knowledgeType, typeName, schema });
  const schemaOf = (to) => [
    entry('entity', 'person', { propertySchemas: {} }), entry('entity', 'organization', { propertySchemas: {} }),
    entry('entity', 'company', { subTypeOf: ['organization'], propertySchemas: {} }), entry('entity', 'place', { propertySchemas: {} }),
    entry('edge', 'works_at', { endpoints: { from: ['person'], to } }),
    entry('chrono', 'event', { propertySchemas: {} }), entry('fact', 'utterance', { propertySchemas: {} }),
  ];
  const fileOf = (acmeType) => ({
    conversationId: 'conv-x', sessions: [{ date: '2023-05-08', text: 'Ada: hello' }],
    entities: [
      { key: 'ada', type: 'person', name: 'Ada', description: 'An engineer who joined Acme in March 2021.' },
      { key: 'acme', type: acmeType, name: 'Acme', description: "Ada's employer since March 2021." },
    ],
    edges: [{ label: 'works_at', from: 'ada', to: 'acme', properties: { since: '2021-03-01' } }],
    chrono: [{ key: 'joined', type: 'event', title: 'Ada joined Acme', date: '2021-03-01', status: 'completed', entities: ['ada'] }],
    claims: [{ text: 'Ada started working at Acme in March 2021.', speaker: 'Ada', statedOn: '2023-05-08', entities: ['ada', 'acme'], chrono: ['joined'], sourceTurns: ['D1:1'] }],
  });
  /** What the instance's edge validator says of the same ends, over the same schema (RDF on: the schema declares a relation). */
  const instanceRefuses = (to, acmeType) => {
    const meta = validation.resolveMetaRefs({ validationMode: 'strict', rdf: { enabled: true }, typeSchemas: {
      entity: { person: {}, organization: {}, company: { subTypeOf: ['organization'] }, place: {} }, edge: { works_at: { endpoints: { from: ['person'], to } } } } });
    return validation.validateEdge(meta, { label: 'works_at', properties: {} }, { fromType: 'person', toType: acmeType }).some(r => r.code === 'endpoint_type');
  };
  const ROWS = [
    ['a subtype of the listed type', ['organization'], 'company'],
    ['the entity: spelling of the listed type', ['entity:organization'], 'organization'],
    ['a subtype of the entity: spelling', ['entity:organization'], 'company'],
    ['a type unrelated to the listed one', ['organization'], 'place'],
  ];
  for (const [name, to, acmeType] of ROWS) {
    it(`${name}: the extraction says what the instance says`, () => {
      const problems = extraction.validateExtraction(fileOf(acmeType), schemaOf(to), 'strict').filter(p => p.includes('works_at'));
      const refused = instanceRefuses(to, acmeType);
      assert.equal(problems.length > 0, refused, `the instance ${refused ? 'refuses' : 'admits'} it and the extraction says: ${JSON.stringify(problems)}`);
    });
  }

  it('the one rule is exported by the validator\'s module and the extraction reads no endpoint list by hand', async () => {
    assert.equal(typeof validation.endpointAllows, 'function', 'the endpoint rule is not exported by the module the edge validator is in');
    const { readFileSync } = await import('node:fs');
    const text = readFileSync(new URL('../../server/src/extractor/validate-extraction.ts', import.meta.url), 'utf8');
    assert.ok(!/allowed\.includes\(/.test(text), 'the extraction matches an endpoint list by hand');
  });
});

describe('T1: a record judged by the version it carries is judged with the hierarchy that version declared', () => {
  const version = (typeSchemas) => ({ meta: { typeSchemas }, reach: { places: [] } });
  const settings = (rdf) => ({ validationMode: 'strict', ...(rdf ? { rdf: { enabled: true } } : {}) });

  it('a version written with RDF on (its text holds the fixed definitions) is folded after a switch-off; one written while off is not (Q-1069)', () => {
    assert.equal(typeof against.versionMetaFor, 'function', 'no helper makes a version\'s meta for the stamp judge');
    const fixed = { sameAs: { ...RDF_FIXED_DEFINITIONS.sameAs }, differentFrom: { ...RDF_FIXED_DEFINITIONS.differentFrom } };
    for (const rdf of [true, false]) {
      const on = against.versionMetaFor(settings(rdf), version({ entity: structuredClone(ZOO), edge: fixed }).meta);
      assert.deepEqual(validation.validateEntity(on, entity('Cat', {})).map(r => r.field), ['properties.legs'],
        `RDF ${rdf ? 'on' : 'off'} now: the Cat of a version written with RDF on was judged without its ancestor`);
      const off = against.versionMetaFor(settings(rdf), version({ entity: structuredClone(ZOO) }).meta);
      assert.deepEqual(validation.validateEntity(off, entity('Cat', {})).map(r => r.field), [],
        `RDF ${rdf ? 'on' : 'off'} now: the Cat of a version written while RDF was off was held to an ancestor its version never folded`);
    }
  });

  it('a version with no relation is judged as before, and the current settings still decide the mode', () => {
    const m = against.versionMetaFor(settings(false), { typeSchemas: { entity: { Animal: structuredClone(ZOO.Animal) } } });
    assert.equal(m.validationMode, 'strict');
    assert.deepEqual(validation.validateEntity(m, entity('Animal', {})).map(r => r.field), ['properties.legs']);
    assert.equal(m.rdf, undefined, 'a version that declares nothing was given the switch it never had');
  });
});
