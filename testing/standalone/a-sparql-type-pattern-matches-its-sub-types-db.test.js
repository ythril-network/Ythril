/**
 * A SPARQL type pattern matches the type's sub-types and equivalents, and `<x> a ?c` answers the record's type with its super-types and
 * equivalents (bundle-277, Q-1099; design 1B, F5; amendment A5; SPARQL 1.1 Entailment Regimes with OWL 2 RL cax-sco and cax-eqc).
 *
 * ## The rule
 *
 * `cat` and `dog` declare `subTypeOf: ['animal']`, `feline` declares `equivalentTo: ['cat']`; `plant` is related to none. Over the SPARQL
 * query door, on the records path and on the triple-index path:
 *
 * - `?x a animal` matches the animal, the cat and the dog, and never the plant;
 * - `?x a cat` matches the cat and the feline (an equivalent), and `?x a feline` the same two;
 * - `<fluffy> a ?c` answers cat and animal (and feline), beside the record's own classes;
 * - `?x a animal` is one find over the type and its sub-types (A5: one `$in`), so its read stays within the records it matches.
 *
 * - A type that matches ENTAILED_PATTERNS_MAX types (itself, its sub-types and equivalents) is answered; one that matches one more is refused
 *   too-large, 413 (A23).
 *
 * No transitive closure of an edge label and no owl:sameAs substitution (the D-75 cost rule): those stay out of scope here.
 *
 * ## Seen red
 *
 * Expected on 05fb57eb7: the source matches the stored type only, so `?x a animal` answers [tiny] and `<fluffy> a ?c` no animal.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-sparql-type-pattern-matches-its-sub-types-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openSparqlDoors, rdfMeta, baseOf } from './_sparql-doors.mjs';
import { holdToRecords, buildIndex, valuesOf } from './_source-address-fixture.mjs';
import { collectionsOf, findsOn } from './_triple-index-read.mjs';

const skip = await mongoSkipReason();
const S = 'q1099-types';
const STAMP = '2026-03-04T05:06:07.000Z';
const SCHEMAS = { entity: { animal: {}, cat: { subTypeOf: ['animal'] }, dog: { subTypeOf: ['animal'] }, feline: { equivalentTo: ['cat'] }, plant: {} } };
const entity = (id, name, type) => ({ _id: id, spaceId: S, name, type, properties: {}, seq: 1, createdAt: STAMP, updatedAt: STAMP });
const cls = (type) => `${baseOf(S)}vocab/entity/${type}`;
const rec = (id) => `${baseOf(S)}entity/${id}`;

const CASES = [
  ['?x a animal: the type and its sub-types, never an unrelated type', `SELECT ?x WHERE { ?x a <${cls('animal')}> }`, 'x', [rec('fluffy'), rec('rex'), rec('tiny')].sort(), { exact: false, absent: [rec('oak')] }],
  ['?x a cat: the type and its equivalent', `SELECT ?x WHERE { ?x a <${cls('cat')}> }`, 'x', [rec('felix'), rec('fluffy')].sort(), { exact: true }],
  ['?x a feline: the type and its equivalent', `SELECT ?x WHERE { ?x a <${cls('feline')}> }`, 'x', [rec('felix'), rec('fluffy')].sort(), { exact: true }],
  ['?x a dog: a sub-type alone has no super-type\'s records', `SELECT ?x WHERE { ?x a <${cls('dog')}> }`, 'x', [rec('rex')], { exact: true }],
  ['<fluffy> a ?c: its type, its super-type and its equivalent', `SELECT ?c WHERE { <${rec('fluffy')}> a ?c }`, 'c', [cls('animal'), cls('cat'), cls('feline')].sort(), { exact: false, absent: [cls('dog'), cls('plant')] }],
];

/*
 * A23: the sub-patterns one pattern is rewritten into are capped (ENTAILED_PATTERNS_MAX, server/src/rdf/entailing-quad-source.ts). For `?x a C` the
 * sub-patterns are the types it matches, C itself and every sub-type and equivalent of it. Two spaces: one whose `animal` matches exactly the cap in
 * types (answered), one whose `animal` matches one more (refused too-large, 413 as an edge pattern's is). The constant is read before the doors open,
 * since the fixture is built from it; the case asserts it is exported.
 */
const capModule = await import('../../server/dist/rdf/entailing-quad-source.js').catch(() => ({}));
const CAP = Number.isInteger(capModule.ENTAILED_PATTERNS_MAX) && capModule.ENTAILED_PATTERNS_MAX >= 2 && capModule.ENTAILED_PATTERNS_MAX <= 5_000 ? capModule.ENTAILED_PATTERNS_MAX : 2;
const AT = 'q1099-types-at';
const PAST = 'q1099-types-past';
/** `animal` and `n - 1` sub-types of it: a pattern on `animal` matches `n` types. */
const animalsOf = (n) => ({ entity: { animal: {}, ...Object.fromEntries(Array.from({ length: n - 1 }, (_, i) => [`sub${i}`, { subTypeOf: ['animal'] }])) } });

let d, admin;

describe('a SPARQL type pattern matches its sub-types', { skip, timeout: 180_000 }, () => {
  before(async () => {
    d = await openSparqlDoors({
      suite: 'b277-q1099-types',
      spaces: [{ id: S, meta: rdfMeta(S, { typeSchemas: SCHEMAS }) }, { id: AT, meta: rdfMeta(AT, { typeSchemas: animalsOf(CAP) }) }, { id: PAST, meta: rdfMeta(PAST, { typeSchemas: animalsOf(CAP + 1) }) }],
      monitorCommands: true,
    });
    admin = await d.mint('q1099-types-admin', {}, { admin: true });
    await d.seed(S, 'entity', [
      entity('tiny', 'Tiny', 'animal'), entity('fluffy', 'Fluffy', 'cat'), entity('rex', 'Rex', 'dog'), entity('felix', 'Felix', 'feline'), entity('oak', 'Oak', 'plant'),
    ]);
    for (const space of [AT, PAST]) await d.seed(space, 'entity', [{ ...entity('lone', 'Lone', 'sub0'), spaceId: space }, { ...entity('top', 'Top', 'animal'), spaceId: space }]);
  });
  after(async () => { await d?.close(); });

  for (const path of ['records', 'index']) {
    it(`${path} path: every type case answers the sub-types and equivalents its rule names`, async () => {
      if (path === 'records') await holdToRecords(d, S); else await buildIndex(S);
      const wrong = [];
      for (const [name, query, variable, expected, { exact, absent = [] }] of CASES) {
        const r = await d.sparqlPost(admin.key, S, query);
        assert.equal(r.status, 200, `${name}: ${r.text.slice(0, 300)}`);
        const got = valuesOf(r, variable);
        if (exact ? JSON.stringify(got) !== JSON.stringify(expected) : !expected.every(e => got.includes(e))) wrong.push(`${path} path: ${name}: got ${JSON.stringify(got)}, expected ${exact ? '' : 'at least '}${JSON.stringify(expected)}`);
        for (const a of absent) if (got.includes(a)) wrong.push(`${path} path: ${name}: answers ${a}`);
        if (new Set(got).size !== got.length) wrong.push(`${path} path: ${name}: a row answered twice: ${JSON.stringify(got)}`);
      }
      assert.deepEqual(wrong, [], wrong.join('\n'));
    });
  }

  // A5: `?x a C` is one `$in` find over C and its sub-types, never one find per type. `animal` matches four types here (animal, cat, dog and the
  // feline equivalent of cat), so a rewrite into one pattern per type reads four times; a planner's one sizing read may add a find.
  it('records path: ?x a animal over four matching types is one find of the records, not one per type (A5)', async () => {
    await holdToRecords(d, S);
    const names = await collectionsOf(d, S);
    let r;
    const commands = await d.door.commandsDuring(async () => { r = await d.sparqlPost(admin.key, S, CASES[0][1]); });
    assert.equal(r.status, 200, `${r.status} ${r.text.slice(0, 300)}`);
    assert.ok(valuesOf(r, 'x').includes(rec('rex')), 'the sub-types are matched (the control for the find count)');
    const finds = names.records.flatMap(c => findsOn(commands, c));
    assert.ok(finds.length >= 1, `the records are read: ${commands.join('; ')}`);
    assert.ok(finds.length <= 2, `?x a animal read the records ${finds.length} times: one $in find, not one per matching type`);
  });

  for (const path of ['records', 'index']) {
    it(`${path} path: a type that matches exactly ENTAILED_PATTERNS_MAX types is answered, one that matches one more is refused too-large (A23)`, async () => {
      assert.ok(Number.isInteger(capModule.ENTAILED_PATTERNS_MAX) && capModule.ENTAILED_PATTERNS_MAX >= 2, 'ENTAILED_PATTERNS_MAX is not exported by server/src/rdf/entailing-quad-source.ts');
      for (const space of [AT, PAST]) { if (path === 'records') await holdToRecords(d, space); else await buildIndex(space); }
      const query = (space) => `SELECT ?x WHERE { ?x a <${baseOf(space)}vocab/entity/animal> }`;
      const at = await d.sparqlPost(admin.key, AT, query(AT));
      assert.equal(at.status, 200, `${path} path: a type matching exactly the cap of ${CAP} types: ${at.status} ${at.text.slice(0, 300)}`);
      assert.deepEqual(valuesOf(at, 'x'), [`${baseOf(AT)}entity/lone`, `${baseOf(AT)}entity/top`].sort(), `${path} path: the answer at the cap`);
      const past = await d.sparqlPost(admin.key, PAST, query(PAST));
      assert.equal(past.status, 413, `${path} path: a type matching ${CAP + 1} types, one past the cap: ${past.status} ${past.text.slice(0, 300)}`);
    });
  }
});
