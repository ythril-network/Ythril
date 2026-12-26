/**
 * A schema refusal of any length answers a bounded body: its first rows and sentences, and how many there are in all (Q-1256).
 *
 * ## What it prevents
 *
 * One mistake can contradict at every type below it, and one sentence can name every label of a schema. An answer that says all of it is far longer than the
 * schema, and no reader sees its end. A list that is only cut is no better: whoever reads it takes the first thousand for all.
 *
 * ## What holds
 *
 * - `causes.labels` and `causes.relations` hold at most 1,000 rows together; `causes.total` is there on every coded refusal and is the full number.
 * - `error` holds the first ten sentences and then `…(+N more)`, as the refusal of a failed parse does.
 * - A sentence that lists names or values lists ten and counts the rest.
 * - `failed`, for a program that calls `validateSpaceMeta`, holds twenty parts and then the count.
 * - A short refusal says everything it said before.
 *
 * Run: node --test testing/standalone/a-long-schema-refusal-names-the-first-and-counts-the-rest.test.js   (after the schema build)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { ring } from './_made-up-hierarchies.mjs';

const ON = Object.freeze({ before: true, after: true });
const ROWS = 1_000, SENTENCES = 10, NAMES = 10, PARTS = 20;

let schema;
before(async () => { schema = await import('../../schema/dist/internal.js'); });

const many = (n, make) => Object.fromEntries(Array.from({ length: n }, (_, i) => make(i)));
const saved = (after) => schema.typeSchemasRefusal(after, { library: [], rdf: ON, reserved: new Set() });
/** `n` types that each name a parent nobody declared: one row and one sentence for each. */
const orphans = (n) => many(n, i => [`t${i}`, { subTypeOf: [`gone${i}`] }]);
const more = (n) => `…(+${n} more)`;
/** The names a sentence quotes, after the `about` first ones: the type or label it is about. */
const quoted = (sentence, about = 1) => [...sentence.matchAll(/"([^"]+)"/g)].map(m => m[1]).slice(about);

describe('the rows and sentences of a refusal', () => {
  it('a refusal of a few contradictions names each of them, and their number', () => {
    const refusal = saved({ entity: orphans(3), edge: { a: { inverseOf: 'x' }, b: { inverseOf: 'x' } } });
    assert.deepEqual([refusal.causes.total, refusal.causes.labels.length, refusal.causes.relations.length], [5, 2, 3]);
    assert.equal(refusal.message.match(/which this space has no entity type of/g).length, 3);
    assert.ok(!refusal.message.includes('more)'), refusal.message);
    assert.equal(schema.typeSchemasRefusalBody(refusal).causes.total, 5, 'the body a door answers lost the number');
  });

  it('a contradiction at every type of a large schema: 1,000 rows, ten sentences, and the full number', () => {
    const refusal = saved({ entity: orphans(1_500) });
    assert.deepEqual([refusal.causes.total, refusal.causes.relations.length], [1_500, ROWS]);
    assert.equal(refusal.message.match(/which this space has no entity type of/g).length, SENTENCES);
    assert.ok(refusal.message.endsWith(more(1_500 - SENTENCES)), refusal.message.slice(-200));
  });

  it('labels and types share the 1,000 rows, and a list that is left out is still counted', () => {
    const labels = many(700, i => [`l${i}`, { inverseOf: `twice${i >> 1}` }]);
    const both = saved({ entity: orphans(600), edge: labels });
    assert.equal(both.causes.labels.length + both.causes.relations.length, ROWS);
    assert.equal(both.causes.total, 1_300);
    const full = saved({ entity: orphans(600), edge: many(1_400, i => [`l${i}`, { inverseOf: `twice${i >> 1}` }]) });
    assert.deepEqual([full.causes.labels.length, full.causes.relations?.length ?? 0, full.causes.total], [ROWS, 0, 2_000]);
  });

  it('one library entry counts its causes too', () => {
    const refusal = schema.entryDeclarationRefusal('edge', 'knows', { inverseOf: 'known', symmetric: true });
    assert.equal(refusal.causes.total, refusal.causes.labels.length);
  });

  it('a program that checks a meta is given twenty parts and the count', () => {
    const answer = schema.validateSpaceMeta({ typeSchemas: { edge: many(50, i => [`l${i}`, { inverseOf: `twice${i >> 1}` }]) } });
    assert.equal(answer.ok, false);
    assert.equal(answer.failed.length, PARTS + 1, answer.failed.join('\n').slice(0, 600));
    assert.deepEqual([answer.failed[0], answer.failed.at(-1)], ['edge:l0 — inverseOf', more(50 - PARTS)]);
  });
});

describe('a sentence that lists names or values lists ten and counts the rest', () => {
  const relations = (entity) => schema.typeRelationIssues({ entity }, true);
  const labels = (edge, entity = {}) => schema.labelDeclarationIssues(edge, new Set(), schema.entityAncestorsIn({ entity }, true));
  const of = (issues, reason) => { const found = issues.filter(i => i.reason === reason); assert.ok(found.length > 0, `nothing was found for ${reason}`); return found; };
  const N = 60;

  it('the others on a ring, of types and of labels', () => {
    const edge = Object.fromEntries(Object.entries(ring(N)).map(([l, { subTypeOf }]) => [l, { subLabelOf: subTypeOf }]));
    for (const issue of [...of(relations(ring(N)), 'cycle'), ...of(labels(edge), 'sub-label-cycle')]) {
      assert.equal(quoted(issue.message).length, NAMES, issue.message);
      assert.ok(issue.message.includes(more(N - 1 - NAMES)), issue.message);
    }
  });

  it('every label that claims one inverse name', () => {
    const issues = of(labels(many(N, i => [`l${i}`, { inverseOf: 'one' }])), 'claimed-twice');
    assert.equal(issues.length, N, 'each claimant is still named by its own row');
    // Ten claimants and the name they claim.
    for (const { message } of issues) { assert.equal(quoted(message, 0).length, NAMES + 1, message); assert.ok(message.includes(more(N - NAMES)), message); }
  });

  it('the parents a sub-label names and nobody declared', () => {
    const [issue] = of(labels({ low: { subLabelOf: Array.from({ length: 32 }, (_, i) => `gone${i}`) } }), 'sub-label-missing');
    assert.equal(quoted(issue.message).length, NAMES, issue.message);
    assert.ok(issue.message.includes(more(32 - NAMES)), issue.message);
  });

  it('the types below two disjoint ones', () => {
    const [issue] = of(relations({ A: {}, B: { disjointWith: ['A'] }, ...many(N, i => [`t${i}`, { subTypeOf: ['A', 'B'] }]) }), 'shared-subtype');
    assert.equal(quoted(issue.message).length, NAMES + 1, issue.message);
    assert.ok(issue.message.includes(more(N - NAMES)), issue.message);
  });

  it('the allowed values of two declarations, and the types whose lists have none in common', () => {
    const values = (n, name) => ({ propertySchemas: { p: { enum: Array.from({ length: n }, (_, i) => `${name}${i}`) } } });
    const [two] = of(relations({ High: values(N, 'a'), Low: { subTypeOf: ['High'], ...values(N, 'b') } }), 'enum-empty');
    assert.ok(two.message.includes('"a9"') && !two.message.includes('"a10"') && !two.message.includes('"b10"'), two.message);
    assert.equal(two.message.split(more(N - NAMES)).length, 3, `each of the two lists says how many it leaves out: ${two.message}`);
    // Every type leaves out another value, so any few lists meet and all of them together do not.
    const all = Array.from({ length: 30 }, (_, i) => `v${i}`);
    const lists = many(30, i => [`L${String(i).padStart(2, '0')}`, { propertySchemas: { p: { enum: all.filter((_, k) => k !== i) } } }]);
    const [none] = of(relations({ ...lists, Below: { subTypeOf: Object.keys(lists) } }), 'enum-empty');
    assert.ok(none.message.length < 5_000, `the sentence has ${none.message.length} characters`);
    assert.ok(none.message.includes(more(30 - NAMES)), none.message.slice(-300));
  });

  it('the library entries a schema names that are not there, and those of another kind', () => {
    const entity = many(N, i => [`t${i}`, { $ref: `library:shared${i}` }]);
    const refusedWith = (library) => schema.typeSchemasRefusal({ entity }, { library, rdf: ON, reserved: new Set() }).message;
    const missing = refusedWith([]), ofEdges = refusedWith(Array.from({ length: N }, (_, i) => ({ name: `shared${i}`, knowledgeType: 'edge', typeName: `e${i}`, schema: {} })));
    assert.equal(missing.match(/shared\d+/g).length, NAMES, missing);
    assert.equal(ofEdges.match(/is filed under edge/g).length, NAMES, ofEdges);
    for (const sentence of [missing, ofEdges]) assert.ok(sentence.includes(more(N - NAMES)), sentence);
  });

  it('the types whose rules a type inherits', () => {
    const rules = (i) => ({ rules: Object.fromEntries(Array.from({ length: 2 }, (_, k) => [`r${i}_${k}`, { rule: 'true', message: 'm' }])) });
    const refusal = saved({ entity: many(31, i => [`t${i}`, { ...(i === 0 ? {} : { subTypeOf: [`t${i - 1}`] }), ...rules(i) }]) });
    const sentence = refusal.message.match(/62 rules apply to the entity type "t30"[^.]*\./)?.[0];
    assert.ok(sentence, refusal.message.slice(0, 600));
    assert.equal(quoted(sentence).length, NAMES, sentence);
    assert.ok(sentence.includes(more(30 - NAMES)), sentence);
  });
});
