/**
 * The star evaluator prunes by the ranges an anchored product's values set, before it binds any candidate (Q-961, slice S4c, finding E2;
 * `server/src/rdf/star/evaluate.ts`).
 *
 * ## The rule
 *
 * BSBM's Q5 anchors a product, and filters the candidates' `numeric1` and `numeric2` against the anchored values plus or minus a constant
 * (`FILTER (?sim1 < (?orig1 + 120) && ?sim1 > (?orig1 - 120))`). The filter compares two variables, so the plan keeps it; once the anchored
 * values are known it is also a range on the predicate's value column, and the candidates are cut to it before any is bound. The filter
 * stays the exact test, so the answer is Comunica's. For fifty draws of Q5 from a seeded generator over the space's products:
 *
 * 1. the answer equals Comunica's, ordered tie-aware (the floor);
 * 2. the evaluator binds no candidate outside the two ranges and the shared features: it examines at most as many subjects as Comunica
 *    gives distinct products for the same query without its label and its `!=` (the anchored product itself is in range, so it is counted).
 *
 * The count is the forgettable guard: a pruning that dropped a candidate the filter keeps fails rule 1; one that keeps a candidate outside
 * the ranges fails rule 2.
 *
 * ## Seen red
 *
 * On 5ad0ecbcf, the space seeded and indexed: rule 2 fails on the first draw that has candidates outside the ranges; the first failing line
 * is kept in the S4c return.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-star-evaluator-binds-no-candidate-outside-the-ranges-an-anchored-value-sets-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace, snapshotOf, comunica, evaluated, sameAnswer, unsliced, seeded } from './_star-evaluator.mjs';

const skip = await mongoSkipReason();
const S = 'q961-eval-ranges';
const DRAWS = 50;
const RANGE_ONE = 120;
const RANGE_TWO = 170;
const SLICE = 5;
let sp, snap;

/** Q5 as BSBM writes it, in the space's addresses, anchored on `product`. */
const q5 = (iri, product, withLabel) => `SELECT DISTINCT ?product ${withLabel ? '?productLabel' : ''} WHERE {
  ${withLabel ? `?product <${iri.label}> ?productLabel . FILTER (<${product}> != ?product)` : ''}
  <${product}> <${iri.feature}> ?prodFeature .
  ?product <${iri.feature}> ?prodFeature .
  <${product}> <${iri.num1}> ?origProperty1 .
  ?product <${iri.num1}> ?simProperty1 .
  FILTER (?simProperty1 < (?origProperty1 + ${RANGE_ONE}) && ?simProperty1 > (?origProperty1 - ${RANGE_ONE}))
  <${product}> <${iri.num2}> ?origProperty2 .
  ?product <${iri.num2}> ?simProperty2 .
  FILTER (?simProperty2 < (?origProperty2 + ${RANGE_TWO}) && ?simProperty2 > (?origProperty2 - ${RANGE_TWO}))
}${withLabel ? ` ORDER BY ?productLabel LIMIT ${SLICE}` : ''}`;

describe('the star evaluator binds no candidate outside the ranges an anchored value sets', { skip }, () => {
  before(async () => {
    sp = await openStarSpace('q961-eval-ranges', S);
    snap = await snapshotOf(S);
  });
  after(async () => { await sp?.d.close(); });

  it(`Q5, ${DRAWS} draws: the answer is Comunica's and no candidate outside the two ranges is bound`, async () => {
    const rnd = seeded(961_005);
    let pruned = 0;
    let nonEmpty = 0;
    for (let i = 0; i < DRAWS; i++) {
      const product = sp.at(sp.products[Math.floor(rnd() * 30)]);
      const text = q5(sp.iri, product, true);
      const ours = await evaluated(snap, text);
      const theirs = await comunica(sp.d, sp.readKey, S, text);
      const whole = await comunica(sp.d, sp.readKey, S, unsliced(text));
      sameAnswer(ours, theirs, `Q5 draw ${i}`, { key: 1, offset: 0, limit: SLICE }, whole);
      const inRange = await comunica(sp.d, sp.readKey, S, q5(sp.iri, product, false));
      assert.ok(ours.stats.examined <= inRange.rows.length,
        `Q5 draw ${i}: ${ours.stats.examined} candidates were bound, ${inRange.rows.length} are inside the two ranges and share a feature`);
      if (ours.stats.examined < sp.products.length) pruned++;
      if (theirs.rows.length > 0) nonEmpty++;
    }
    assert.ok(nonEmpty >= DRAWS / 5, `at least a fifth of the draws have rows (${nonEmpty})`);
    assert.ok(pruned > 0, 'the evaluator bound fewer candidates than the space has products in some draw');
  });
});
