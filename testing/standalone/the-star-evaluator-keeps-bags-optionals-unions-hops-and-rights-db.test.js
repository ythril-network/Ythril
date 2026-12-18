/**
 * The star evaluator keeps SPARQL's semantics where a shortcut would lose them (Q-961, slice S4, contract rows 2 and 4;
 * `server/src/rdf/star/evaluate.ts`).
 *
 * ## The rules
 *
 * 1. **Bags.** A row Comunica gives twice (a product once per feature, projected without the feature), the evaluator gives twice.
 * 2. **OPTIONAL groups are left joins**: a row without the optional statement stays, unbound; a group of two patterns binds only when both
 *    hold; two groups each bind on their own.
 * 3. **UNION** concatenates its branches, a row in both branches twice.
 * 4. **Kept filters**: `!bound` over an OPTIONAL group, `langMatches` over language-tagged texts, `!=` against a constant.
 * 5. **Leaf hops**: a hop whose predicate has one object per subject reads the single-valued column (subject to object), a hop whose
 *    predicate has two objects for some subject reads the forward list; both give Comunica's rows. The answer counts which it read.
 * 6. **Rights (the forgettable guard).** A statement only file records state is absent from the answer of a reader without the files right
 *    and present with it, as Comunica answers each reader through the SPARQL door.
 *
 * Each case compares with Comunica over the same space (`_star-evaluator.mjs`).
 *
 * ## Seen red
 *
 * On e45dd64f6 (no evaluator), the space seeded and indexed: every case fails at the import of `server/dist/rdf/star/evaluate.js`
 * (ERR_MODULE_NOT_FOUND).
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-star-evaluator-keeps-bags-optionals-unions-hops-and-rights-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace, snapshotOf, comunica, evaluated, sameAnswer } from './_star-evaluator.mjs';

const skip = await mongoSkipReason();
const S = 'q961-eval-sem';
let sp, snap, iri;

/** The evaluator's and Comunica's answers to `text` for one reader, compared as bags; answers the evaluator's. */
async function same(text, label, files = false) {
  const ours = await evaluated(snap, text, { files });
  const theirs = await comunica(sp.d, files ? sp.filesKey : sp.readKey, S, text);
  sameAnswer(ours, theirs, label);
  return { ours, theirs };
}

describe('the star evaluator keeps bags, OPTIONAL groups, UNIONs, kept filters, hops and rights', { skip }, () => {
  before(async () => {
    sp = await openStarSpace('q961-eval-sem', S);
    iri = sp.iri;
    snap = await snapshotOf(S);
  });
  after(async () => { await sp?.d.close(); });

  it('a duplicate row Comunica keeps, the evaluator keeps', async () => {
    const { ours } = await same(`SELECT ?product WHERE { ?product <${iri.feature}> ?f . ?product <${iri.productType}> <${iri.types[0]}> }`, 'bag');
    assert.ok(ours.rows.length > new Set(ours.rows.map(r => r[0])).size, 'the answer holds a product more than once');
  });

  it('OPTIONAL groups are left joins, one pattern or two, each group on its own', async () => {
    const { ours } = await same(`SELECT ?review ?r1 ?r2 ?d WHERE { ?review <${iri.reviewDay}> ?d .
      OPTIONAL { ?review <${iri.rating1}> ?r1 } OPTIONAL { ?review <${iri.rating2}> ?r2 . ?review <${iri.rating3}> ?r3 } }`, 'optional');
    assert.ok(ours.rows.some(r => r[1] === '-') && ours.rows.some(r => r[1] !== '-'), 'some reviews have rating1 and some do not');
    assert.ok(ours.rows.some(r => r[2] === '-') && ours.rows.some(r => r[2] !== '-'), 'some reviews bind the two-pattern group and some do not');
  });

  it('!bound over an OPTIONAL group keeps only the rows the group did not bind', async () => {
    const { ours } = await same(`SELECT ?product ?n1 WHERE { ?product <${iri.num1}> ?n1 . OPTIONAL { ?product <${iri.num3}> ?n3 } FILTER (!bound(?n3)) }`, '!bound');
    assert.ok(ours.rows.length > 0, 'some products have no numeric3');
  });

  it('UNION concatenates its branches, a row in both twice', async () => {
    const { ours } = await same(`SELECT ?product WHERE { { ?product <${iri.productType}> <${iri.types[0]}> . ?product <${iri.num1}> ?a . FILTER (?a > 100) }
      UNION { ?product <${iri.productType}> <${iri.types[0]}> . ?product <${iri.num2}> ?b . FILTER (?b > 100) } }`, 'union');
    assert.ok(ours.rows.length > new Set(ours.rows.map(r => r[0])).size, 'a product in both branches is there twice');
  });

  it('langMatches keeps the texts of the asked language, and != a constant keeps every other subject', async () => {
    const { ours } = await same(`SELECT ?review ?text WHERE { ?review <${iri.text}> ?text . FILTER langMatches(lang(?text), "EN") }`, 'langMatches');
    assert.ok(ours.rows.length > 0 && ours.rows.every(r => r[1].endsWith('@en')), 'only the texts tagged en');
    await same(`SELECT ?product WHERE { ?product <${iri.num1}> ?n . FILTER (?product != <${sp.at('prod-3')}>) }`, '!=');
  });

  it('a leaf hop with one object per subject reads the single-valued column; with two, the forward list', async () => {
    const one = await same(`SELECT ?review ?name WHERE { ?review <${iri.reviewer}> ?who . ?who <${iri.label}> ?name }`, 'hop, one object');
    assert.ok(one.ours.stats.hopColumn > 0 && one.ours.stats.hopForward === 0, `the label hop read the column: ${JSON.stringify(one.ours.stats)}`);
    const two = await same(`SELECT ?review ?friend WHERE { ?review <${iri.reviewer}> ?who . ?who <${iri.knows}> ?friend }`, 'hop, two objects');
    assert.ok(two.ours.stats.hopForward > 0 && two.ours.stats.hopColumn === 0, `the knows hop read the forward list: ${JSON.stringify(two.ours.stats)}`);
    const people = new Map();
    for (const [review, friend] of two.ours.rows) people.set(review, [...(people.get(review) ?? []), friend]);
    assert.ok([...people.values()].some(f => f.length === 2), 'some reviewer knows two people');
  });

  it('a statement only files state is absent without the files right and present with it', async () => {
    assert.ok(sp.fileRows.length > 0, 'the space has statements only file records state');
    const p = sp.keyOf(sp.fileRows[0].p).slice(1);
    const text = `SELECT ?f ?v WHERE { ?f <${p}> ?v }`;
    const without = await same(text, 'rights: without files', false);
    const withFiles = await same(text, 'rights: with files', true);
    assert.equal(without.ours.rows.length, 0, 'nothing of it without the files right');
    const want = sp.fileRows.filter(r => r.p === sp.fileRows[0].p).map(r => sp.keyOf(r.o));
    assert.equal(withFiles.ours.rows.length, want.length, 'every statement of it with the files right');
  });
});
