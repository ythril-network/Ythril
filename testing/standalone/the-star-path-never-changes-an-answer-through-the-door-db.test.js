/**
 * Turning `sparql.starPath` on never changes what the SPARQL door answers to a query the star router accepts (Q-961, slice S5; the door's
 * answer is what a user gets: `server/src/rdf/star/engine.ts`, `server/src/rdf/sparql-answer.ts`).
 *
 * ## The rule
 *
 * One seeded space, every query asked of the real door twice, once with `sparql.starPath` `on` and once `off`. For each query:
 *
 * 1. **The star path answered.** Under `on` the answer's `Server-Timing` names the phase `star`, for every query the router accepts, so a
 *    silent fallback to the existing engine cannot make the comparison pass.
 * 2. **The same status.** And, for a refusal, the same body (so the same code) and `Retry-After`.
 * 3. **The same rows.** Same variables and same rows as bags; an ordered, sliced query tie-aware: the order key at every position is the
 *    key `off`'s whole ordered answer (the query without its LIMIT and OFFSET) has there, and each row is one `off` gives with that key.
 *
 * The queries: 200 seeded draws of each BSBM star template (Q1, Q3, Q4, Q5, Q8); the seeded corpus of generated stars
 * (`benchmarks/rdf/star-queries.mjs`) over the space's own vocabulary; and fixed edge cases: OPTIONAL, UNION, a leaf hop with one and with
 * two objects, FILTERs and constants over a plain literal and an `xsd:string` literal of the same text, ordered queries with ties under
 * LIMIT and OFFSET, the row cap, the index read cap and the deadline, and a reader without the files right beside one with it. Since S10
 * also a hop with an IRI and a string constant object, an anchored pattern with a constant object (a gate, open and closed, inside a UNION),
 * an anchored variable projected, a hop subject or the star variable, and the LUBM Q7, Q8, Q12 and Q13 shapes over the space's vocabulary.
 *
 * ## Seen red
 *
 * On 88800eb29 no query differs, so the spec was proven able to fail by a planted mutation: with the evaluator's join of a bound term to its
 * `xsd:string` twin dropped from the built `server/dist/rdf/star/evaluate.js` (`twin >= 0 && has(allowed, twin)` made `false`), the twin case
 * fails at its first line, `twin join: the rows as bags`. The mutation is removed again. The S10 case, on 544b1990c: fails at
 * `hop-constant IRI: the star path answers (200)`, its Server-Timing naming no `star` phase (the router refused the shape). The S11a cases
 * (the row bound passed to the evaluator) on 6d0e96496: the row-bound case (plain, DISTINCT, ORDER BY and OFFSET at bound n - 1 and n)
 * passed before, as it must (the walk's stop changes no answer); the case over both the row bound and the read cap fails at `on refuses
 * for the row bound, as off does: 413 ... sparql_too_much_read` (the star path bound the whole answer and met the cap first). The S11b1
 * case (odd terms, an unbound cell, the byte meter and the row bound, answered from term ids) on 3f408cc27: fails at its first line, `the
 * door counts the answers it metered and wrote from term ids (sparqlStarIdCounts)`; the other cases pass with the odd terms planted.
 * The S11b2 case (plain stars answered by the columnar loop, counted by `columnarAnswers` around each request; a filter, OPTIONAL, UNION,
 * ORDER BY and a hop off it; the row bound, the read cap and the files right alike) on b6091c66f: fails at its first line, `the evaluator
 * counts the answers its columnar loop gave (columnarAnswers)`. The S11b3 case (escaped and multi-byte values, the body sent as the id
 * writer's bytes) on 9f6ff3e48: fails at `the star path's body was sent as the bytes the id writer built (NaN)`; its rows answer alike
 * before it, and the S11b1 case passes with the S11b3 terms planted.
 *
 * The cases that answer again after writes (S13b1, S13b2, S13c and S13d) are files of their own, each below the CI job limit by itself:
 * the four `the-star-path-answers-alike-at-the-door-after-writes-over-held-subjects-for-...-db` files, `the-star-path-answers-alike-after-writes-of-new-terms-db`,
 * `the-star-path-answers-alike-after-a-load-under-writes-db`
 * and the two `...-after-a-fold-for-...-db` files; the cases they answer again are `_star-door.mjs`'s, the ones this file runs. Their seen-red lines are in their
 * own files.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-star-path-never-changes-an-answer-through-the-door-db.test.js
 */
import { describe, it } from 'node:test';
import { skip, openDoorSpace, defineCases, cases } from './_star-door.mjs';

describe('the star path never changes an answer through the door', { skip }, () => {
  openDoorSpace('q961-door-base');
  defineCases();
  // Declared here, not in the helper: node records a test under the file that calls `it`, and CI's gate that every test file ran reads that.
  for (const [name, fn] of cases) it(name, fn);
});
