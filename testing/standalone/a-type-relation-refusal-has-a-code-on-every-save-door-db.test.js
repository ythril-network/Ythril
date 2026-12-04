/**
 * A refused type relation answers a code and structured causes on every door that saves or checks a type schema (drive finding DR3).
 *
 * ## What it prevents
 *
 * The refusals of `subTypeOf`, `equivalentTo` and `disjointWith` at save (a cycle, a disjointness the hierarchy contradicts, a dangling target,
 * a target of another kind) answered only `{ error: <English> }`. A client cannot word that in German or Polish, and the owner's rule for these
 * refusals is that they are always capable and expected, as the switch-off refusal is (`rdf_switch_off_refused`). The one refusal is the
 * package's (`typeSchemasRefusal`), so the code and the causes are written once, and EVERY door answers them: the space PATCH, `schema_update`,
 * `PUT .../schema`, the single-type PUT, the create doors (`POST /api/spaces`, `save_space`), both dry-run doors and the library's group apply.
 *
 * ## What holds
 *
 * - Each door, for each contradiction, answers 422 with `code: 'type_relation_refused'` and `causes.relations`: the kind, the type that declares
 *   the relation, the field, the reason, and the other type it names. All doors and all contradictions are one table, so weakening one door, or
 *   all together, fails a row.
 * - The sentence (`error`) is still there beside the code, for a caller that reads only that.
 * - Q-775: a refused LABEL declaration answers `label_declaration_refused` and `causes.labels` (`{label, field, reason, other}`) on the same
 *   doors, one label row per door: the dry-run doors, the library's group apply and the type DELETE included.
 *
 * - Q-775 review F1: a type's OWN contradiction (an inverse name beside `symmetric`), alone and beside a cross-label one, answers the label code
 *   with every cause on every door, and so does the library entry save (POST, PUT, PATCH); a malformed shape stays a 400 parse refusal.
 *
 * Run: node --test testing/standalone/a-type-relation-refusal-has-a-code-on-every-save-door-db.test.js  (server and schema builds, the test MongoDB)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { tempInstanceDir, callRoute } from './_vote-round-instance.mjs';
import { bootSchemaInstance, INLINE_DOORS, CREATE_DOOR, VALIDATE_DOORS } from './_schema-doors.mjs';

const dir = tempInstanceDir('ythril-relation-code-');
const skip = await mongoSkipReason();
const SPACE = 'zoo';
const AUTH = { rights: { instanceAdmin: true, perSpace: {} } };
const CODE = 'type_relation_refused';
const LABEL_CODE = 'label_declaration_refused';
/** What the space holds: a Cat below an Animal, a fact type `Tag` for the other-kind row, and an edge label `ownedBy` for the label row. */
const SEED = Object.freeze({ entity: { Animal: {}, Cat: { subTypeOf: ['Animal'] } }, fact: { Tag: {} }, edge: { ownedBy: {} } });
/** A space whose two labels name one inverse that is a label too: removing that label leaves the name claimed twice. */
const KIN = 'kin';
const KIN_SEED = Object.freeze({ edge: { parentOf: { inverseOf: 'childOf' }, fatherOf: { inverseOf: 'childOf' }, childOf: {} } });
/** The label row: the offending label first (the single-type door writes it), naming as its inverse a label the space holds. */
const LABEL_ROW = Object.freeze({
  typeSchemas: { edge: { owns: { inverseOf: 'ownedBy' }, ownedBy: {} }, entity: { Animal: {}, Cat: { subTypeOf: ['Animal'] } }, fact: { Tag: {} } },
  want: [{ label: 'owns', field: 'inverseOf', reason: 'names-a-label', other: 'ownedBy' }],
});
/**
 * A type's OWN contradiction (an inverse name beside `symmetric`, which a type decides alone) and the same body beside a cross-label one. The
 * strict body used to refuse the first as zod issues (no code), and, beside a cross-label contradiction, answered the issues alone, so the
 * second cause was never named (Q-775 review F1). The single-type door writes the first label only.
 */
const OWN_ROW = Object.freeze({
  typeSchemas: { edge: { knows: { inverseOf: 'known', symmetric: true } }, entity: { Animal: {}, Cat: { subTypeOf: ['Animal'] } }, fact: { Tag: {} } },
  want: [{ label: 'knows', field: 'symmetric', reason: 'inverse-and-symmetric' }],
  sentence: /declares both inverseOf/,
});
const MIXED_ROW = Object.freeze({
  typeSchemas: { edge: { knows: { inverseOf: 'known', symmetric: true }, owns: { inverseOf: 'ownedBy' }, ownedBy: {} }, entity: { Animal: {}, Cat: { subTypeOf: ['Animal'] } }, fact: { Tag: {} } },
  want: [{ label: 'knows', field: 'symmetric', reason: 'inverse-and-symmetric' }, { label: 'owns', field: 'inverseOf', reason: 'names-a-label', other: 'ownedBy' }],
  sentence: /declares both inverseOf[\s\S]*already an edge label/,
});
/** The entry a library save is handed: the same own contradiction, filed as the edge label it would be a type of. */
const ENTRY = Object.freeze({ knowledgeType: 'edge', typeName: 'knows', schema: { inverseOf: 'known', symmetric: true } });
const labelKey = (c) => `${c.label}.${c.field}:${c.reason}:${c.other ?? ''}`;
const sortedLabels = (cs) => [...(cs ?? [])].sort((a, b) => labelKey(a).localeCompare(labelKey(b)));

/**
 * Each contradiction as the map a door is handed (the offending type first, so the single-type door writes it), and the causes it must answer.
 * The other types come from what the space holds, so every door judges the same map.
 */
const ROWS = [
  { name: 'a cycle', typeSchemas: { entity: { Animal: { subTypeOf: ['Cat'] }, Cat: { subTypeOf: ['Animal'] } }, fact: { Tag: {} } },
    want: [{ kind: 'entity', type: 'Animal', field: 'subTypeOf', reason: 'cycle', other: 'Cat' }, { kind: 'entity', type: 'Cat', field: 'subTypeOf', reason: 'cycle', other: 'Animal' }] },
  { name: 'a disjoint clash', typeSchemas: { entity: { Cat: { subTypeOf: ['Animal'], disjointWith: ['Animal'] }, Animal: {} }, fact: { Tag: {} } },
    want: [{ kind: 'entity', type: 'Cat', field: 'disjointWith', reason: 'disjoint-with-related', other: 'Animal' }] },
  { name: 'a dangling target', typeSchemas: { entity: { Cat: { subTypeOf: ['Ghost'] }, Animal: {} }, fact: { Tag: {} } },
    want: [{ kind: 'entity', type: 'Cat', field: 'subTypeOf', reason: 'missing', other: 'Ghost' }] },
  { name: 'a relation across kinds', typeSchemas: { entity: { Cat: { subTypeOf: ['Tag'] }, Animal: {} }, fact: { Tag: {} } },
    want: [{ kind: 'entity', type: 'Cat', field: 'subTypeOf', reason: 'other-kind', other: 'Tag' }] },
];
const DOORS = [...INLINE_DOORS, CREATE_DOOR, 'mcp-save-space', ...VALIDATE_DOORS];
/** A NEW space says its own RDF setting with its schema (it has no switch yet); every other door judges by the zoo's, which is on. */
const NEW_SPACE_RDF = Object.freeze({ enabled: true, base: 'https://ythril.example.org/ld/zoo-new/', vocab: 'https://ythril.example.org/ld/zoo-new/vocab/', baseEpoch: 0 });
const ZOO_RDF = Object.freeze({ enabled: true, base: 'https://ythril.example.org/ld/zoo/', vocab: 'https://ythril.example.org/ld/zoo/vocab/', baseEpoch: 0 });
const metaFor = (door, typeSchemas) => ({
  typeSchemas: structuredClone(typeSchemas),
  ...(door === CREATE_DOOR || door === 'mcp-save-space' ? { rdf: { ...NEW_SPACE_RDF } } : {}),
});
const sortKey = (c) => `${c.kind}:${c.type}.${c.field}:${c.reason}:${c.other ?? ''}`;

describe('a refused type relation answers a code and causes on every door', { skip, timeout: 300_000 }, () => {
  let inst, schemaLibraryRouter;
  before(async () => {
    await openTestMongo('relation_code');
    inst = await bootSchemaInstance(dir, {
      spaces: [
        { id: SPACE, label: 'Zoo', folders: [], meta: { rdf: { ...ZOO_RDF }, typeSchemas: structuredClone(SEED) } },
        { id: KIN, label: 'Kin', folders: [], meta: { typeSchemas: structuredClone(KIN_SEED) } },
        { id: 'general', label: 'General', builtIn: true, folders: [] },
      ],
      library: [
        { name: 'pets-cat', knowledgeType: 'entity', typeName: 'Kitten', schemaGroup: 'pets', schema: { subTypeOf: ['Ghost'] } },
        { name: 'kin-owns', knowledgeType: 'edge', typeName: 'owns', schemaGroup: 'kin', schema: { inverseOf: 'ownedBy' } },
      ],
    });
    ({ schemaLibraryRouter } = await import('../../server/dist/api/schema-library.js'));
  });
  after(async () => {
    inst?.close();
    await closeTestMongo();
  });
  beforeEach(() => inst.reset());

  for (const row of ROWS) {
    describe(row.name, () => {
      for (const door of DOORS) {
        it(`${door}: 422, ${CODE}, and the causes`, async () => {
          const answer = await inst.doors[door](SPACE, metaFor(door, row.typeSchemas));
          assert.equal(answer.status, 422, `${door} answered ${answer.status}: ${answer.text.slice(0, 400)}`);
          assert.equal(answer.body?.code, CODE, `${door} carries no code: ${answer.text.slice(0, 400)}`);
          assert.match(String(answer.body?.error), /declares|cycle/, `${door}: the sentence is gone: ${answer.text.slice(0, 400)}`);
          assert.deepEqual([...(answer.body?.causes?.relations ?? [])].sort((a, b) => sortKey(a).localeCompare(sortKey(b))),
            [...row.want].sort((a, b) => sortKey(a).localeCompare(sortKey(b))), `${door}: ${answer.text.slice(0, 400)}`);
        });
      }
    });
  }

  describe('a label declaration (Q-775)', () => {
    for (const door of DOORS) {
      it(`${door}: 422, ${LABEL_CODE}, and the label causes`, async () => {
        const answer = await inst.doors[door](SPACE, metaFor(door, LABEL_ROW.typeSchemas));
        assert.equal(answer.status, 422, `${door} answered ${answer.status}: ${answer.text.slice(0, 400)}`);
        assert.equal(answer.body?.code, LABEL_CODE, `${door} carries no label code: ${answer.text.slice(0, 400)}`);
        assert.match(String(answer.body?.error), /declares inverseOf/, `${door}: the sentence is gone: ${answer.text.slice(0, 400)}`);
        assert.deepEqual(sortedLabels(answer.body?.causes?.labels), sortedLabels(LABEL_ROW.want), `${door}: ${answer.text.slice(0, 400)}`);
        assert.equal(answer.body?.issues, undefined, `${door}: a schema refusal carries \`issues\`, which the client reads as zod issues`);
      });
    }

    for (const row of [OWN_ROW, MIXED_ROW]) {
      const which = row === OWN_ROW ? 'a type\'s own contradiction' : 'an own and a cross-label contradiction together';
      for (const door of DOORS) {
        it(`${door}: ${which} answers 422, ${LABEL_CODE}, and every cause`, async () => {
          const answer = await inst.doors[door](SPACE, metaFor(door, row.typeSchemas));
          assert.equal(answer.status, 422, `${door} answered ${answer.status}: ${answer.text.slice(0, 400)}`);
          assert.equal(answer.body?.code, LABEL_CODE, `${door} carries no label code: ${answer.text.slice(0, 400)}`);
          // The single-type door writes the first label of the map only, so it names that label's sentence and causes.
          assert.match(String(answer.body?.error), door === 'put-single-type' ? OWN_ROW.sentence : row.sentence, `${door}: the sentence is gone: ${answer.text.slice(0, 400)}`);
          const want = door === 'put-single-type' ? row.want.filter(c => c.label === row.want[0].label) : row.want;
          assert.deepEqual(sortedLabels(answer.body?.causes?.labels), sortedLabels(want), `${door}: ${answer.text.slice(0, 400)}`);
          assert.equal(answer.body?.issues, undefined, `${door}: a schema refusal carries \`issues\`, which the client reads as zod issues`);
        });
      }
    }

    it('the strict body still refuses a malformed shape as a 400 parse refusal, with zod issues and no code (the move takes the declaration check only)', async () => {
      const shaped = { edge: { knows: { inverseOf: 5 } } };
      for (const door of ['space-patch', 'mcp-schema-update', 'put-schema', 'put-single-type']) {
        const answer = await inst.doors[door](SPACE, { typeSchemas: structuredClone(shaped) });
        assert.equal(answer.status, 400, `${door} answered ${answer.status}: ${answer.text.slice(0, 400)}`);
        assert.notEqual(answer.body?.code, LABEL_CODE, `${door}: a malformed shape answered the label code: ${answer.text.slice(0, 400)}`);
        assert.ok(JSON.stringify(answer.body ?? answer.text).includes('inverseOf'), `${door}: the parse refusal does not name the field: ${answer.text.slice(0, 400)}`);
      }
    });

    describe('the library entry save (POST, PUT, PATCH)', () => {
      const wantEntry = [{ label: 'knows', field: 'symmetric', reason: 'inverse-and-symmetric' }];
      const answersLabelRefusal = (answer, what) => {
        assert.equal(answer.status, 422, `${what} answered ${answer.status}: ${answer.text.slice(0, 400)}`);
        assert.equal(answer.body?.code, LABEL_CODE, `${what} carries no label code: ${answer.text.slice(0, 400)}`);
        assert.match(String(answer.body?.error), /declares both inverseOf/, `${what}: the sentence is gone: ${answer.text.slice(0, 400)}`);
        assert.deepEqual(sortedLabels(answer.body?.causes?.labels), sortedLabels(wantEntry), `${what}: ${answer.text.slice(0, 400)}`);
        assert.equal(answer.body?.issues, undefined, `${what}: a schema refusal carries \`issues\`, which the client reads as zod issues`);
      };

      it('POST: an entry that contradicts itself answers the label code and causes, and stores nothing', async () => {
        answersLabelRefusal(await inst.library.post({ name: 'knows-both', ...structuredClone(ENTRY) }), 'POST');
        assert.equal(inst.heldEntry('knows-both'), undefined, 'the entry was stored');
      });

      it('PUT: a new entry that contradicts itself answers the label code and causes, and stores nothing', async () => {
        answersLabelRefusal(await inst.library.put('knows-both', structuredClone(ENTRY)), 'PUT');
        assert.equal(inst.heldEntry('knows-both'), undefined, 'the entry was stored');
      });

      it('PATCH: a change that makes the entry contradict itself answers the label code and causes, and keeps the entry as it was', async () => {
        const held = inst.heldEntry('kin-owns');
        answersLabelRefusal(await inst.library.patch('kin-owns', { typeName: 'knows', schema: { symmetric: true, inverseOf: 'known' } }), 'PATCH');
        assert.deepEqual(inst.heldEntry('kin-owns'), held, 'the entry changed');
      });

      it('a malformed entry shape is still a 400 parse refusal, never the label code', async () => {
        const answer = await inst.library.post({ name: 'knows-bad', knowledgeType: 'edge', typeName: 'knows', schema: { inverseOf: 5 } });
        assert.equal(answer.status, 400, answer.text.slice(0, 400));
        assert.notEqual(answer.body?.code, LABEL_CODE, answer.text.slice(0, 400));
      });
    });

    it('the library group apply: a group entry whose inverse names a label the space holds answers the label code and causes', async () => {
      const answer = await callRoute(schemaLibraryRouter, 'post', '/groups/:group/apply', { params: { group: 'kin' }, body: { spaceId: SPACE }, authToken: AUTH });
      assert.equal(answer.code, 422, JSON.stringify(answer.body));
      assert.equal(answer.body?.code, LABEL_CODE, JSON.stringify(answer.body));
      assert.deepEqual(answer.body?.causes?.labels, [{ label: 'owns', field: 'inverseOf', reason: 'names-a-label', other: 'ownedBy' }]);
    });

    it('the type DELETE: removing a label two inverses name leaves it claimed twice, and answers the label code and causes', async () => {
      const { spacesRouter } = await import('../../server/dist/api/spaces.js');
      const answer = await callRoute(spacesRouter, 'delete', '/:id/meta/typeSchemas/:knowledgeType/:typeName',
        { params: { id: KIN, knowledgeType: 'edge', typeName: 'childOf' }, authToken: { ...AUTH, id: 'label-code-delete' } });
      assert.equal(answer.code, 422, JSON.stringify(answer.body));
      assert.equal(answer.body?.code, LABEL_CODE, JSON.stringify(answer.body));
      assert.deepEqual(sortedLabels(answer.body?.causes?.labels), sortedLabels([
        { label: 'fatherOf', field: 'inverseOf', reason: 'claimed-twice', other: 'childOf' },
        { label: 'parentOf', field: 'inverseOf', reason: 'claimed-twice', other: 'childOf' },
      ]));
    });
  });

  it('the library group apply: a group entry naming a type the space lacks answers the code and the causes', async () => {
    const answer = await callRoute(schemaLibraryRouter, 'post', '/groups/:group/apply', { params: { group: 'pets' }, body: { spaceId: SPACE }, authToken: AUTH });
    assert.equal(answer.code, 422, JSON.stringify(answer.body));
    assert.equal(answer.body?.code, CODE, JSON.stringify(answer.body));
    assert.deepEqual(answer.body?.causes?.relations, [{ kind: 'entity', type: 'Kitten', field: 'subTypeOf', reason: 'missing', other: 'Ghost' }]);
    assert.equal(typeof answer.body?.error, 'string');
  });

  it('the type DELETE: removing the target a relation names answers the code and the causes', async () => {
    const { spacesRouter } = await import('../../server/dist/api/spaces.js');
    const answer = await callRoute(spacesRouter, 'delete', '/:id/meta/typeSchemas/:knowledgeType/:typeName',
      { params: { id: SPACE, knowledgeType: 'entity', typeName: 'Animal' }, authToken: { ...AUTH, id: 'relation-code-delete' } });
    assert.equal(answer.code, 422, JSON.stringify(answer.body));
    assert.equal(answer.body?.code, CODE, JSON.stringify(answer.body));
    assert.deepEqual(answer.body?.causes?.relations, [{ kind: 'entity', type: 'Cat', field: 'subTypeOf', reason: 'missing', other: 'Animal' }]);
  });

  it('a refusal that is not a type relation carries no such code (an own definition of a fixed label)', async () => {
    const answer = await inst.doors['space-patch'](SPACE, { typeSchemas: { edge: { sameAs: { symmetric: false } } } });
    assert.equal(answer.refused, true, answer.text);
    assert.notEqual(answer.body?.code, CODE, answer.text);
  });
});
