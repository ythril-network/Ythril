/**
 * The star evaluator answers each BSBM star query exactly as Comunica does over the same space (Q-961, slice S4, contract rows 1 to 5;
 * `server/src/rdf/star/evaluate.ts`). This is the floor: a fast wrong answer is worse than a slow right one.
 *
 * ## The rule
 *
 * For each BSBM Explore query the router sends to the engine (Q1, Q3, Q4 a UNION of two stars, Q5 anchored on a product, Q8 with a leaf hop
 * and four OPTIONAL groups), written in the space's own addresses, and for at least fifty parameter draws each from a seeded generator over
 * the space's data, the evaluator's rows over the space's star snapshot are rows Comunica gives over the SPARQL door: equal as bags, and for
 * an ordered query in the same order, ties compared tie-aware (`_star-evaluator.mjs`, `sameAnswer`). Q8 is drawn twice: as BSBM writes it
 * (its `langMatches` filter keeps the texts tagged `en`) and without that filter, so its hop and OPTIONAL groups meet many rows. The
 * templates and draws are `_star-evaluator.mjs`'s (`bsbmTemplates`, `bsbmDraw`), which the star path's spec (S2) draws from too.
 *
 * ## Seen red
 *
 * On e45dd64f6 (no evaluator), the space seeded and indexed: every case fails at the import of `server/dist/rdf/star/evaluate.js`
 * (ERR_MODULE_NOT_FOUND).
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-star-evaluator-answers-each-bsbm-star-query-as-comunica-does-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace, snapshotOf, comunica, evaluated, sameAnswer, unsliced, seeded, bsbmTemplates, bsbmDraw, bsbmFacts, BSBM_STAR_QUERIES } from './_star-evaluator.mjs';

const skip = await mongoSkipReason();
const S = 'q961-eval-bsbm';
const DRAWS = 50;
let sp, snap, facts;

describe('the star evaluator answers each BSBM star query as Comunica does', { skip }, () => {
  before(async () => {
    sp = await openStarSpace('q961-eval-bsbm', S);
    snap = await snapshotOf(S);
    facts = await bsbmFacts(sp, S);
  });
  after(async () => { await sp?.d.close(); });

  for (const name of BSBM_STAR_QUERIES) {
    it(`${name}: ${DRAWS} draws answer as Comunica answers, ordered tie-aware`, async () => {
      const t = bsbmTemplates(sp.iri)[name];
      const rnd = seeded(name.length * 7919 + name.charCodeAt(1));
      let nonEmpty = 0;
      for (let i = 0; i < DRAWS; i++) {
        const text = t.text(bsbmDraw(rnd, facts, sp.iri.types));
        const ours = await evaluated(snap, text);
        const theirs = await comunica(sp.d, sp.readKey, S, text);
        const whole = await comunica(sp.d, sp.readKey, S, unsliced(text));
        sameAnswer(ours, theirs, `${name} draw ${i}`, { key: t.key, offset: t.offset, limit: t.limit }, whole);
        if (theirs.rows.length > 0) nonEmpty++;
      }
      assert.ok(nonEmpty >= DRAWS / 5, `${name}: at least a fifth of the draws have rows (${nonEmpty})`);
    });
  }
});
