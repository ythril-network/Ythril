/**
 * A schema body that is BOTH malformed and contradictory answers the shape parse's 400, never the 422 of the declaration refusal, on every door that
 * parses and then judges declarations (Q-765, Q-775; found by the C3 fix round review, Pa).
 *
 * ## The rule
 *
 * `docs/integration-guide/06b-schema-library-api.md` promises 400 for a body that does not parse and 422 `label_declaration_refused` for a body that
 * parses and contradicts itself. A caller fixing a body reads the first answer and resends: it must be the shape's, which the declaration
 * refusal cannot even read past (a contradiction inside a malformed type is judged on a type the parse refuses). The declarations are judged only
 * on what parsed.
 *
 * ## The rows
 *
 * - ONE TYPE both ways: `edge.knows` declares `inverseOf` and `symmetric` (a contradiction) and a property pattern that is a ReDoS (malformed).
 * - TWO TYPES: `edge.knows` contradicts and `entity.RedosNamed` carries a ReDoS naming pattern.
 *
 * Each on every door that parses a schema meta: the space PATCH, `schema_update`, `PUT .../schema`, the single-type PUT (the one-type row only), the
 * create door and `save_space`, and the library's POST, PUT and PATCH (the one-type row only).
 *
 * ## A pin, not a red
 *
 * The review suspected the PATCH ran the declaration refusal before the parse. It does not: every door's body parse (`UpdateSpaceBody`,
 * `PutSchemaBody`, `CreateSpaceBody`, the library bodies) is the whole meta body and runs first, so each row is green at b2cd1a08d. The spec holds that
 * outcome, with the contradiction alone (the controls) refused 422 on the same doors so a row cannot pass by the contradiction going unjudged.
 *
 * Run: node --test testing/standalone/a-body-malformed-and-contradictory-is-refused-by-its-parse-first-db.test.js
 * (requires a prior server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { tempInstanceDir } from './_vote-round-instance.mjs';
import { bootSchemaInstance } from './_schema-doors.mjs';
import { REDOS_PATTERN } from './_invalid-schema-fixtures.mjs';

const dir = tempInstanceDir('ythril-parse-first-');
const skip = await mongoSkipReason();
const SPACE = 'sch';

const MALFORMED_PROPERTY = { propertySchemas: { turn: { type: 'string', pattern: REDOS_PATTERN } } };
const ONE_TYPE = { typeSchemas: { edge: { knows: { inverseOf: 'known', symmetric: true, ...MALFORMED_PROPERTY } } } };
const TWO_TYPES = { typeSchemas: { edge: { knows: { inverseOf: 'known', symmetric: true } }, entity: { RedosNamed: { namingPattern: REDOS_PATTERN } } } };
const MAP_DOORS = ['space-patch', 'mcp-schema-update', 'put-schema', 'space-create', 'mcp-save-space'];
/** A space that already holds 40 rules for its entities (each valid alone). */
const SEEDED = 'seeded';
const SEEDED_RULES = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`s${i}`, { rule: 'true', message: 'm', kinds: ['entity', 'edge'] }]));

describe('a body both malformed and contradictory is answered by its parse', { skip }, () => {
  let inst;
  before(async () => {
    await openTestMongo('parse_first');
    inst = await bootSchemaInstance(dir, {
      spaces: [
        { id: SPACE, label: 'Schema space', folders: [], meta: { validationMode: 'strict' } },
        { id: SEEDED, label: 'Seeded space', folders: [], meta: { validationMode: 'strict', rules: SEEDED_RULES } },
        { id: 'general', label: 'General', builtIn: true, folders: [] },
      ],
    });
  });
  after(async () => {
    inst?.close();
    await closeTestMongo();
  });

  const parseRefusal = (door, row, answer) => {
    assert.equal(answer.refused, true, `${door} stored ${row}`);
    assert.equal(answer.status, 400, `${door} answered ${answer.status} for ${row}, not the parse's 400: ${answer.text.slice(0, 300)}`);
    assert.ok(!/label_declaration_refused|type_relation_refused/.test(`${answer.text} ${JSON.stringify(answer.body ?? null)}`), `${door} answered the declaration refusal for ${row}: ${answer.text.slice(0, 300)}`);
  };

  // The controls: the contradiction ALONE is the declaration refusal on each of these doors, so the rows below can only pass by the parse answering first.
  for (const door of MAP_DOORS) {
    it(`control: ${door} answers 422 label_declaration_refused for the contradiction alone`, async () => {
      inst.reset();
      const answer = await inst.doors[door](SPACE, { typeSchemas: { edge: TWO_TYPES.typeSchemas.edge } });
      assert.equal(answer.status, 422, `${door}: ${answer.text.slice(0, 300)}`);
      // The tools carry the code in `structuredContent`, the routes in the body.
      assert.match(`${answer.text} ${JSON.stringify(answer.body ?? null)}`, /label_declaration_refused/);
    });
  }

  for (const door of [...MAP_DOORS, 'put-single-type']) {
    it(`${door} answers 400 for a type malformed and contradictory at once`, async () => {
      inst.reset();
      parseRefusal(door, 'one type both ways', await inst.doors[door](SPACE, ONE_TYPE));
    });
  }
  for (const door of MAP_DOORS) {
    it(`${door} answers 400 for a body of two types, one malformed and one contradictory`, async () => {
      inst.reset();
      parseRefusal(door, 'two types', await inst.doors[door](SPACE, TWO_TYPES));
    });
  }
  // A body that carries both rule sets is read as a whole by the body's own parse, which refuses it before any merged meta exists. The rows below are
  // that shape; the rows after them (`STORED`) put one set in the store and the other in the body, which only the parse of the MERGED meta judges
  // (`applicableRuleIssues`): there the door must reach that parse before the declaration refusal (fix round 3, H2).
  // A malformation the body's own parse cannot see: each rule is valid alone, and 40 of the type's own beside 40 of the space's for its kind are
  // more than the 50 that may apply to one record. A door that refuses that body ALONE must answer the same for it beside a contradiction: its
  // parse, not the declaration refusal, answers first.
  const rulesOf = (prefix, extra = {}) => Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`${prefix}${i}`, { rule: 'true', message: 'm', ...extra }]));
  const LATE_MALFORMED = { rules: rulesOf('s', { kinds: ['entity'] }), typeSchemas: { entity: { Many: { rules: rulesOf('t') } } } };
  const LATE_AND_CONTRADICTORY = { rules: LATE_MALFORMED.rules, typeSchemas: { ...LATE_MALFORMED.typeSchemas, edge: TWO_TYPES.typeSchemas.edge } };
  // The doors whose body cannot carry this malformation, each with what drops it. Asserted, never skipped: the CI gate refuses a skip, and a
  // door that starts refusing the body alone must leave this table, so its row is held to the parse-first answer.
  const LATE_NOT_MALFORMED = { 'put-schema': 'the whole-map PUT sends typeSchemas alone, so the body\'s 40 space rules never reach it' };
  const lateRefused = [];
  for (const door of MAP_DOORS) {
    it(`${door} answers a body malformed past the body's parse and contradictory as it answers the malformation alone`, async () => {
      inst.reset();
      const alone = await inst.doors[door](SPACE, LATE_MALFORMED);
      inst.reset();
      const both = await inst.doors[door](SPACE, LATE_AND_CONTRADICTORY);
      if (LATE_NOT_MALFORMED[door]) {
        assert.equal(alone.refused, false, `${door} refuses the rules alone, so it leaves LATE_NOT_MALFORMED (${LATE_NOT_MALFORMED[door]}): ${alone.text.slice(0, 200)}`);
        return;
      }
      lateRefused.push(door);
      assert.equal(alone.status, 400, `${door} answers ${alone.status} for the rules alone: ${alone.text.slice(0, 200)}`);
      parseRefusal(door, 'a body malformed past the body parse beside a contradiction', both);
    });
  }
  it('the table is read: the space PATCH refuses the rule count that the body parse leaves to the merged meta', () => {
    assert.ok(lateRefused.includes('space-patch'), `refused alone by: ${lateRefused.join(', ') || 'no door'}`);
  });

  // The space already HOLDS 40 rules for its entities; the body names 40 more on a type, which no parse of the body alone can count.
  const STORED_MALFORMED = { typeSchemas: { entity: { Many: { rules: rulesOf('t') } } } };
  const STORED_AND_CONTRADICTORY = { typeSchemas: { ...STORED_MALFORMED.typeSchemas, edge: TWO_TYPES.typeSchemas.edge } };
  // The single-type door takes one type: an edge label that carries the 40 rules, alone and beside its own contradiction.
  const STORED_ONE_TYPE = { typeSchemas: { edge: { knows: { rules: rulesOf('t') } } } };
  const STORED_ONE_TYPE_AND_CONTRADICTORY = { typeSchemas: { edge: { knows: { rules: rulesOf('t'), inverseOf: 'known', symmetric: true } } } };
  const STORED_NOT_MALFORMED = { 'mcp-save-space': 'save_space writes a new space, which holds none of the seeded space\'s rules' };
  const storedRefused = [];
  for (const door of [...MAP_DOORS.filter(d => d !== 'space-create'), 'put-single-type']) {
    it(`${door} answers a body malformed only beside the rules the space holds and contradictory as it answers the malformation alone`, async () => {
      const single = door === 'put-single-type';
      inst.reset();
      const alone = await inst.doors[door](SEEDED, single ? STORED_ONE_TYPE : STORED_MALFORMED);
      inst.reset();
      const both = await inst.doors[door](SEEDED, single ? STORED_ONE_TYPE_AND_CONTRADICTORY : STORED_AND_CONTRADICTORY);
      if (STORED_NOT_MALFORMED[door]) {
        assert.equal(alone.refused, false, `${door} refuses the rules alone, so it leaves STORED_NOT_MALFORMED (${STORED_NOT_MALFORMED[door]}): ${alone.text.slice(0, 200)}`);
        return;
      }
      storedRefused.push(door);
      assert.equal(alone.status, 400, `${door} answers ${alone.status} for the rules alone: ${alone.text.slice(0, 200)}`);
      parseRefusal(door, 'a body malformed only beside the stored rules, beside a contradiction', both);
    });
  }
  it('the table is read: the space PATCH, the whole-map PUT and the single-type PUT refuse the rule count of a body beside the stored rules', () => {
    for (const door of ['space-patch', 'put-schema', 'put-single-type']) assert.ok(storedRefused.includes(door), `${door} is not among the doors that refuse it alone: ${storedRefused.join(', ') || 'no door'}`);
  });

  for (const verb of ['post', 'put', 'patch']) {
    it(`the library ${verb.toUpperCase()} answers 400 for an entry malformed and contradictory at once`, async () => {
      inst.reset();
      const entry = { name: 'fixture-entry', knowledgeType: 'edge', typeName: 'knows', schema: ONE_TYPE.typeSchemas.edge.knows };
      if (verb !== 'post') {
        const made = await inst.library.post({ name: 'fixture-entry', knowledgeType: 'edge', typeName: 'knows', schema: {} });
        assert.equal(made.refused, false, `the control entry was refused: ${made.text}`);
      }
      const answer = verb === 'post' ? await inst.library.post(entry)
        : verb === 'put' ? await inst.library.put('fixture-entry', { knowledgeType: 'edge', typeName: 'knows', schema: entry.schema })
          : await inst.library.patch('fixture-entry', { schema: entry.schema });
      parseRefusal(`library ${verb}`, 'one entry both ways', answer);
    });
  }
});
