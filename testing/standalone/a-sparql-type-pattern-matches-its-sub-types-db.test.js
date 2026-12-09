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

let d, admin;

describe('a SPARQL type pattern matches its sub-types', { skip, timeout: 180_000 }, () => {
  before(async () => {
    d = await openSparqlDoors({ suite: 'b277-q1099-types', spaces: [{ id: S, meta: rdfMeta(S, { typeSchemas: SCHEMAS }) }] });
    admin = await d.mint('q1099-types-admin', {}, { admin: true });
    await d.seed(S, 'entity', [
      entity('tiny', 'Tiny', 'animal'), entity('fluffy', 'Fluffy', 'cat'), entity('rex', 'Rex', 'dog'), entity('felix', 'Felix', 'feline'), entity('oak', 'Oak', 'plant'),
    ]);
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
});
