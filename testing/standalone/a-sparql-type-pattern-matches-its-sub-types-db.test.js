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
 *   too-large, 413 (A23), and the refusal names the type pattern that was too wide (Q6).
 * - The answer streams (Q2): `SELECT ?x WHERE { ?x a <animal> } LIMIT 10` over a type with more records than the read cap answers its 10 rows
 *   where the stored form streams and answers, on the records path and on the index path (which reads a first page, never every row).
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
import { readFile } from 'node:fs/promises';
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
 * since the fixture is built from it, and read as text of the built file: importing the module there would load the server's config loader before the
 * door sets its CONFIG_PATH, and the door's setup would read /config/config.json. The case asserts it is exported.
 */
const EXPORTED_CAP = Number(/export const ENTAILED_PATTERNS_MAX = (\d+);/.exec(await readFile(new URL('../../server/dist/rdf/entailing-quad-source.js', import.meta.url), 'utf8').catch(() => ''))?.[1]);
const CAP = Number.isInteger(EXPORTED_CAP) && EXPORTED_CAP >= 2 && EXPORTED_CAP <= 5_000 ? EXPORTED_CAP : 2;
const AT = 'q1099-types-at';
const PAST = 'q1099-types-past';
const BIG = 'q1099-types-big';
/** The cats `BIG` holds, more than the records a query of the records path may read there, and more rows than the index's first page. */
const BIG_CATS = 300;
const BIG_CAP = 100;
/** `animal` and `n - 1` sub-types of it: a pattern on `animal` matches `n` types. */
const animalsOf = (n) => ({ entity: { animal: {}, ...Object.fromEntries(Array.from({ length: n - 1 }, (_, i) => [`sub${i}`, { subTypeOf: ['animal'] }])) } });

let d, admin;

describe('a SPARQL type pattern matches its sub-types', { skip, timeout: 180_000 }, () => {
  before(async () => {
    d = await openSparqlDoors({
      suite: 'b277-q1099-types',
      spaces: [{ id: S, meta: rdfMeta(S, { typeSchemas: SCHEMAS }) }, { id: AT, meta: rdfMeta(AT, { typeSchemas: animalsOf(CAP) }) }, { id: PAST, meta: rdfMeta(PAST, { typeSchemas: animalsOf(CAP + 1) }) }, { id: BIG, meta: rdfMeta(BIG, { typeSchemas: { entity: { animal: {}, cat: { subTypeOf: ['animal'] } } } }) }],
      monitorCommands: true,
    });
    admin = await d.mint('q1099-types-admin', {}, { admin: true });
    await d.seed(S, 'entity', [
      entity('tiny', 'Tiny', 'animal'), entity('fluffy', 'Fluffy', 'cat'), entity('rex', 'Rex', 'dog'), entity('felix', 'Felix', 'feline'), entity('oak', 'Oak', 'plant'),
    ]);
    await d.seed(BIG, 'entity', Array.from({ length: BIG_CATS }, (_, i) => ({ ...entity(`cat${String(i).padStart(3, '0')}`, `Cat ${i}`, 'cat'), spaceId: BIG })));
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

  // Q2: the batched read of a type's patterns streams, so a query that stops early (LIMIT) reads no more than it takes. The records path reads its one
  // merged find through the row generator; the index path reads its one find a page at a time, the first page small.
  for (const path of ['records', 'index']) {
    it(`${path} path: LIMIT 10 over a type with more records than the read cap answers 10 rows, and reads less than the whole type (Q2)`, async () => {
      if (path === 'records') await holdToRecords(d, BIG); else await buildIndex(BIG);
      const { createQuadSource } = await import('../../server/dist/rdf/quad-source.js');
      const { entailingQuadSource } = await import('../../server/dist/rdf/entailing-quad-source.js');
      const { checkSparqlAlgebra, runSparql } = await import('../../server/dist/rdf/sparql-engine.js');
      const caller = { id: 'q1099-big', admin: true, rights: { instanceAdmin: true } };
      const open = (maxRecordsRead) => entailingQuadSource(createQuadSource({ members: [BIG], caller }, { deadline: Date.now() + 60_000, maxRecordsRead }));
      const asked = async (source, limit) => {
        const checked = await checkSparqlAlgebra(`SELECT ?x WHERE { ?x a <${baseOf(BIG)}vocab/entity/animal> }${limit ? ` LIMIT ${limit}` : ''}`);
        assert.ok('algebra' in checked, JSON.stringify(checked));
        return (await runSparql(checked.algebra, source, { deadline: Date.now() + 60_000 })).rows();
      };
      const limited = open(BIG_CAP);
      let rows;
      try { rows = await asked(limited, 10); } catch (err) { assert.fail(`${path} path: LIMIT 10 over ${BIG_CATS} cats with a read cap of ${BIG_CAP} was refused: ${err.code ?? ''} ${err.message}`); }
      assert.equal(rows.length, 10, `${path} path: LIMIT 10 answered ${rows.length} rows`);
      assert.equal(new Set(rows.map(r => r.x.value)).size, 10, `${path} path: a row answered twice`);
      if (path === 'index') {
        const whole = open(BIG_CAP);
        await asked(whole, 0);
        assert.ok(limited.indexRowsRead() < whole.indexRowsRead(), `index path: LIMIT 10 read ${limited.indexRowsRead()} rows of the index, the whole type ${whole.indexRowsRead()}: the batched read does not stream`);
      } else {
        assert.ok(limited.recordsRead() <= 20, `records path: LIMIT 10 read ${limited.recordsRead()} records, not the ${BIG_CATS} of the type`);
      }
    });
  }

  for (const path of ['records', 'index']) {
    it(`${path} path: a type that matches exactly ENTAILED_PATTERNS_MAX types is answered, one that matches one more is refused too-large (A23)`, async () => {
      assert.ok(Number.isInteger(EXPORTED_CAP) && EXPORTED_CAP >= 2, 'ENTAILED_PATTERNS_MAX is not exported by server/src/rdf/entailing-quad-source.ts');
      for (const space of [AT, PAST]) { if (path === 'records') await holdToRecords(d, space); else await buildIndex(space); }
      const query = (space) => `SELECT ?x WHERE { ?x a <${baseOf(space)}vocab/entity/animal> }`;
      const at = await d.sparqlPost(admin.key, AT, query(AT));
      assert.equal(at.status, 200, `${path} path: a type matching exactly the cap of ${CAP} types: ${at.status} ${at.text.slice(0, 300)}`);
      assert.deepEqual(valuesOf(at, 'x'), [`${baseOf(AT)}entity/lone`, `${baseOf(AT)}entity/top`].sort(), `${path} path: the answer at the cap`);
      const past = await d.sparqlPost(admin.key, PAST, query(PAST));
      assert.equal(past.status, 413, `${path} path: a type matching ${CAP + 1} types, one past the cap: ${past.status} ${past.text.slice(0, 300)}`);
      // Q6: the refusal names the type that matched too many, so a caller knows which pattern to narrow.
      assert.match(past.text, /the type .*animal/, `${path} path: the refusal names no type: ${past.text.slice(0, 300)}`);
    });
  }
});
