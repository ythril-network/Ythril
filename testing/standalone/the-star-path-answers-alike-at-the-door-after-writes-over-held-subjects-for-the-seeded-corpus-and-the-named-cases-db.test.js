/**
 * After writes over subjects and terms the star path's snapshot holds, every case that is not a BSBM template's draws (the seeded corpus of
 * generated stars, the edge cases, the literal twins, the S10 shapes, the files right, the row and read bounds, the byte meter and the
 * refusals) answers alike from the snapshot and its overlay of the writes (Q-961, slice S13b1; the cases are `_star-door.mjs`'s, the rule
 * is in `the-star-path-never-changes-an-answer-through-the-door-db.test.js`). The templates' draws after these writes are
 * `...-after-writes-over-held-subjects-for-the-bsbm-q1-draws-db`, which says why they are split, `...-for-the-bsbm-q3-and-q4-draws-db` and
 * `...-for-the-bsbm-q5-and-q8-draws-db`.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-star-path-answers-alike-at-the-door-after-writes-over-held-subjects-for-the-seeded-corpus-and-the-named-cases-db.test.js
 */
import { describe, it } from 'node:test';
import { skip, openDoorSpace, defineCases, writesOverHeldSubjectsThenCases } from './_star-door.mjs';

describe('the star path answers the corpus and the named cases alike after writes over the subjects and terms its snapshot holds', { skip }, () => {
  openDoorSpace('q961-door-held-rest');
  defineCases();

  it('S13b1: after writes over subjects and terms the snapshot holds, the corpus and the named cases answer alike from the snapshot and its overlay',
    () => writesOverHeldSubjectsThenCases(n => !/^Q\d+:/.test(n)));
});
