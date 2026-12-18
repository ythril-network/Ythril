/**
 * After writes over subjects and terms the star path's snapshot holds, BSBM Q3's and Q4's draws answer alike from the snapshot and its
 * overlay of the writes (Q-961, slice S13b1; the cases are `_star-door.mjs`'s, the rule is in
 * `the-star-path-never-changes-an-answer-through-the-door-db.test.js`). The other cases after these writes are
 * `...-after-writes-over-held-subjects-for-the-bsbm-q1-draws-db`, which says why they are split, `...-for-the-bsbm-q5-and-q8-draws-db` and
 * `...-for-the-seeded-corpus-and-the-named-cases-db`.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-star-path-answers-alike-at-the-door-after-writes-over-held-subjects-for-the-bsbm-q3-and-q4-draws-db.test.js
 */
import { describe, it } from 'node:test';
import { skip, openDoorSpace, defineCases, writesOverHeldSubjectsThenCases } from './_star-door.mjs';

describe('the star path answers Q3 and Q4 draws alike after writes over the subjects and terms its snapshot holds', { skip }, () => {
  openDoorSpace('q961-door-held-q3-q4');
  defineCases();

  it('S13b1: after writes over subjects and terms the snapshot holds, Q3 and Q4 draws answer alike from the snapshot and its overlay',
    () => writesOverHeldSubjectsThenCases(n => n.startsWith('Q3:') || n.startsWith('Q4:')));
});
