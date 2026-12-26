/**
 * A refusal of a type relation carries a code and structured causes, and the client words every reason (drive finding DR3).
 *
 * ## What it prevents
 *
 * The refusals of `subTypeOf`, `equivalentTo` and `disjointWith` at save answered only English prose, so the client could not word them in
 * German or Polish, and the owner's rule is that these refusals are always capable and expected (as the RDF switch warnings are). The code
 * and the causes are built where the refusal is, in the package (`typeSchemasRefusal`), and the body a door answers is built once
 * (`typeSchemasRefusalBody`). A reason the table gains with no words in a language is a raw reason on a screen, so the words are derived from
 * the reasons the source declares.
 *
 * ## What holds
 *
 * - Each contradiction the relation table finds is one cause of a refusal with the code `type_relation_refused`: the kind, the type that
 *   declares it, the field, the reason and the other type it names (`other`), whatever the order the keys arrived in.
 * - The body a door answers is `{ error, code, causes }`; a refusal that is no relation (or that also holds another part) answers `{ error }`
 *   alone and its prose stands, so the code never hides a part a client cannot word.
 * - Every `TypeRelationReason` of `schema/src/type-closure.ts` has its sentence in en, de and pl under `rdf.refusal.typeRelation.<reason>`,
 *   and no sentence is left for a reason that is gone.
 *
 * Run: node --test testing/standalone/a-type-relation-refusal-carries-a-code-and-causes.test.js   (after the schema build)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const CODE = 'type_relation_refused';
const ON = Object.freeze({ before: true, after: true });
const E = (entity, extra = {}) => ({ entity, ...extra });

let schema;
before(async () => { schema = await import('../../schema/dist/internal.js'); });

const key = (c) => `${c.kind}:${c.type}.${c.field}:${c.reason}:${c.other ?? c.name ?? ''}`;

/** One map per contradiction the owner's checks name, and the reasons it must give. */
const MAPS = [
  ['a cycle', E({ A: { subTypeOf: ['B'] }, B: { subTypeOf: ['A'] } }), ['cycle', 'cycle']],
  ['a disjoint clash', E({ Animal: {}, Cat: { subTypeOf: ['Animal'], disjointWith: ['Animal'] } }), ['disjoint-with-related']],
  ['a disjoint equivalent', E({ A: { equivalentTo: ['B'], disjointWith: ['B'] }, B: {} }), ['disjoint-with-equivalent']],
  ['a dangling target', E({ Cat: { subTypeOf: ['Animal'] } }), ['missing']],
  ['a relation across kinds', { entity: { Cat: { subTypeOf: ['Animal'] } }, fact: { Animal: {} } }, ['other-kind']],
  ['a self relation', E({ Cat: { subTypeOf: ['Cat'] } }), ['self']],
  ['a property redefined', E({ Animal: { propertySchemas: { legs: { type: 'number' } } }, Cat: { subTypeOf: ['Animal'], propertySchemas: { legs: { type: 'string' } } } }), ['redefined-type']],
];

describe('the refusal of a relation carries the code and the causes', () => {
  for (const [name, map, reasons] of MAPS) {
    it(`${name}: the code, and one cause per issue the table finds`, () => {
      const refusal = schema.typeSchemasRefusal(map, { library: [], rdf: ON });
      assert.equal(refusal?.code, CODE, `no code: ${refusal?.message}`);
      assert.deepEqual(refusal.causes.relations.map(key).sort(), schema.typeRelationIssues(map, true).map(key).sort());
      assert.deepEqual(refusal.causes.relations.map(c => c.reason).sort(), [...reasons].sort());
      for (const c of refusal.causes.relations) assert.deepEqual(Object.keys(c).filter(k => !['kind', 'type', 'field', 'reason', 'other'].includes(k)), [], 'a cause carries a key the wire does not name');
    });
  }

  it('the causes are the same in reversed key order', () => {
    const map = MAPS[0][1];
    const reversed = E(Object.fromEntries(Object.entries(map.entity).reverse()));
    const sortedOf = (m) => schema.typeSchemasRefusal(m, { library: [], rdf: ON }).causes.relations.map(key).sort();
    assert.deepEqual(sortedOf(reversed), sortedOf(map));
  });

  it('the body a door answers is the sentence, the code and the causes; a refusal of another kind answers the sentence alone', () => {
    assert.equal(typeof schema.typeSchemasRefusalBody, 'function', 'typeSchemasRefusalBody is not exported by the package');
    const refusal = schema.typeSchemasRefusal(E({ Cat: { subTypeOf: ['Animal'] } }), { library: [], rdf: ON });
    assert.deepEqual(schema.typeSchemasRefusalBody(refusal), { error: refusal.message, code: CODE, causes: refusal.causes });
    const plain = schema.typeSchemasRefusal({ edge: { sameAs: { symmetric: false } } }, { library: [], rdf: ON });
    assert.ok(plain, 'an own sameAs while RDF is on was accepted');
    assert.deepEqual(schema.typeSchemasRefusalBody(plain), { error: plain.message });
  });

  it('a switch-off is no refusal of any code while it keeps the declarations; one that changes a declaration is refused rdf-off', () => {
    const kept = E({ A: {}, B: { subTypeOf: ['A'] } });
    assert.equal(schema.typeSchemasRefusal(kept, { library: [], before: kept, rdf: { before: true, after: false } }), null);
    const changed = schema.typeSchemasRefusal(E({ A: {}, C: {}, B: { subTypeOf: ['A', 'C'] } }), { library: [], before: kept, rdf: { before: true, after: false } });
    assert.equal(changed?.code, CODE);
    assert.deepEqual(changed.causes.relations.map(r => `${r.type}.${r.field} ${r.reason}`), ['B.subTypeOf rdf-off']);
  });

  it('a missing target names the library group that supplies it in the sentence, and the cause carries only the types', () => {
    const library = [{ name: 'zoo-animal', knowledgeType: 'entity', typeName: 'Animal', schemaGroup: 'zoo', schema: {} }];
    const refusal = schema.typeSchemasRefusal(E({ Cat: { subTypeOf: ['Animal'] } }), { library, rdf: ON });
    assert.match(refusal.message, /library group "zoo"/);
    assert.deepEqual(refusal.causes.relations, [{ kind: 'entity', type: 'Cat', field: 'subTypeOf', reason: 'missing', other: 'Animal' }]);
  });

  it('a refusal that also holds another part (a label declaration) keeps its prose and carries no relation code', () => {
    const refusal = schema.typeSchemasRefusal({ ...E({ Cat: { subTypeOf: ['Animal'] } }), edge: { sameAs: { symmetric: false } } }, { library: [], rdf: ON });
    assert.ok(refusal);
    assert.equal(refusal.code, undefined, 'a mixed refusal claimed the relation code, which would hide the other part from a client');
    assert.equal(schema.typeSchemasRefusalBody(refusal).causes, undefined);
  });
});

describe('every reason of the relation table is worded in en, de and pl', () => {
  /** The members a file's union names itself; the reasons of a property stand beside the judgement of properties, and the relations' union takes them in. */
  const unionOf = (file, type) => new RegExp(`export type ${type} =([^;]+);`).exec(readFileSync(join(ROOT, 'schema/src', file), 'utf8'))?.[1] ?? '';
  const relations = unionOf('type-closure.ts', 'TypeRelationReason');
  const reasons = [...`${relations}${unionOf('property-conflicts.ts', 'PropertyReason')}`.matchAll(/'([a-z-]+)'/g)].map(m => m[1]);

  it('the reasons are read from the source (a floor, so a reader that finds none cannot pass)', () => {
    assert.ok(reasons.length >= 15, `only ${reasons.length} reasons found`);
    assert.ok(reasons.includes('cycle') && reasons.includes('missing') && reasons.includes('other-kind') && reasons.includes('redefined-type'));
    assert.match(relations, /\bPropertyReason\b/, 'the reasons of a property are no part of the union any more');
  });

  for (const lang of ['en', 'de', 'pl']) {
    it(`${lang}: one sentence per reason, naming its type, and none for a reason that is gone`, () => {
      const dict = JSON.parse(readFileSync(join(ROOT, 'client/public/assets/i18n', `${lang}.json`), 'utf8'));
      const prefix = 'rdf.refusal.typeRelation.';
      assert.ok(typeof dict['rdf.refusal.type_relation_refused'] === 'string', `${lang}: no headline for ${CODE}`);
      for (const r of reasons) {
        const sentence = dict[`${prefix}${r}`];
        assert.equal(typeof sentence, 'string', `${lang}: no sentence for the reason ${r}`);
        assert.match(sentence, /\{\{type\}\}/, `${lang}: the sentence for ${r} does not name its type`);
      }
      const stale = Object.keys(dict).filter(k => k.startsWith(prefix) && !k.slice(prefix.length).includes('.') && !reasons.includes(k.slice(prefix.length)));
      assert.deepEqual(stale, [], `${lang}: sentences for reasons the table no longer gives`);
    });
  }
});
