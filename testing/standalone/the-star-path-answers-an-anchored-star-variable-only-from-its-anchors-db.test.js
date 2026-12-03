/**
 * The star evaluator answers a star whose variable an anchored pattern binds (`?x a :P . :U :alum ?x`, LUBM Q13) with only the subjects the
 * anchored pattern names, as Comunica does (Q-961, slice S10; `server/src/rdf/star/evaluate.ts`, `server/src/rdf/star/plan.ts`).
 *
 * ## The rule
 *
 * An anchored pattern whose object is the star variable restricts the star to the anchored pattern's objects: a subject the anchored subject
 * does not name answers nothing, and a named subject answers once per anchored match. The evaluator must never cross those objects into its
 * rows and then bind every candidate again, which answers every subject of the star once per anchored object.
 *
 * The space is the evaluator's BSBM-shaped space (`_star-evaluator.mjs`): the anchored subject is a product, the anchored predicate
 * `productFeature`, so the star variable is a feature; products, reviews and persons are the subjects outside the anchors. Each case
 * compares the evaluator's answer with Comunica's over the SPARQL door, for a SELECT that leaves the star variable out, a SELECT that
 * projects it, and an ASK whose right answer is false.
 *
 * ## Seen red
 *
 * On 544b1990c: the SELECT without the star variable fails at `anchored star, not projected: the rows as bags` (every labelled subject,
 * once per feature of prod-0); the projected SELECT at `the router refused the query: anchored-object`; the ASK at `anchored star, ASK: the
 * ASK's answer` (true !== false).
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-star-path-answers-an-anchored-star-variable-only-from-its-anchors-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace, snapshotOf, comunica, evaluated, sameAnswer } from './_star-evaluator.mjs';

const skip = await mongoSkipReason();
const S = 'q961-anchored-star';
let sp, snap;

async function same(text, label) {
  const ours = await evaluated(snap, text);
  const theirs = await comunica(sp.d, sp.readKey, S, text);
  if (typeof theirs.boolean === 'boolean') assert.equal(ours.boolean, theirs.boolean, `${label}: the ASK's answer`);
  else sameAnswer(ours, theirs, label);
  return { ours, theirs };
}

describe('the star path answers an anchored star variable only from its anchors', { skip }, () => {
  before(async () => {
    sp = await openStarSpace('q961-anchored-star', S);
    snap = await snapshotOf(S);
  });
  after(async () => { await sp?.d.close(); });

  it('a SELECT that leaves the star variable out answers only the anchored subjects, once each', async () => {
    const i = sp.iri;
    const { ours, theirs } = await same(`SELECT ?n WHERE { ?f <${i.label}> ?n . <${sp.at('prod-0')}> <${i.feature}> ?f }`, 'anchored star, not projected');
    assert.ok(theirs.rows.length >= 2 && theirs.rows.length <= 6, `prod-0 has two to six features, each with one name (${theirs.rows.length})`);
    assert.equal(ours.rows.length, theirs.rows.length);
  });

  it('a SELECT that projects the star variable answers each anchored subject once', async () => {
    const i = sp.iri;
    const { theirs } = await same(`SELECT ?f ?n WHERE { ?f <${i.label}> ?n . <${sp.at('prod-0')}> <${i.feature}> ?f }`, 'anchored star, projected');
    assert.ok(theirs.rows.every(r => /\/feat-\d+$/.test(r[0])), 'only features answer');
  });

  it('an ASK whose anchored subjects hold none of the star patterns answers false', async () => {
    const i = sp.iri;
    // Features state no numeric1; products do: only an evaluator that answers outside the anchors says true.
    const { theirs } = await same(`ASK { ?f <${i.num1}> ?v . <${sp.at('prod-0')}> <${i.feature}> ?f }`, 'anchored star, ASK');
    assert.equal(theirs.boolean, false);
    const held = await same(`ASK { ?f <${i.label}> ?v . <${sp.at('prod-0')}> <${i.feature}> ?f }`, 'anchored star, ASK true');
    assert.equal(held.theirs.boolean, true);
  });
});
