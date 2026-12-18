/**
 * After writes over subjects and terms the star path's snapshot holds, BSBM Q1's draws answer alike from the snapshot and its overlay of
 * the writes (Q-961, slice S13b1; the cases are `_star-door.mjs`'s, the rule is in
 * `the-star-path-never-changes-an-answer-through-the-door-db.test.js`). One file held every case after these writes until it took 868 s in
 * a 4-CPU container run as CI runs its shard, past 80 % of its unit's 900 s bound; Q3 and Q4 are
 * `...-after-writes-over-held-subjects-for-the-bsbm-q3-and-q4-draws-db`, Q5 and Q8 `...-for-the-bsbm-q5-and-q8-draws-db`, and every case
 * that is not a template's draws `...-for-the-seeded-corpus-and-the-named-cases-db`.
 *
 * The writes are `writesOverHeldSubjectsThenCases`'s; each case must be answered by the star path from the snapshot loaded before them. On
 * 9277ad55b the one file failed at its first read, `after the writes the star path answers from the snapshot loaded before them`.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-star-path-answers-alike-at-the-door-after-writes-over-held-subjects-for-the-bsbm-q1-draws-db.test.js
 */
import { describe, it } from 'node:test';
import { skip, openDoorSpace, defineCases, writesOverHeldSubjectsThenCases } from './_star-door.mjs';

describe('the star path answers Q1 draws alike after writes over the subjects and terms its snapshot holds', { skip }, () => {
  openDoorSpace('q961-door-held-q1');
  defineCases();

  it('S13b1: after writes over subjects and terms the snapshot holds, Q1 draws answer alike from the snapshot and its overlay',
    () => writesOverHeldSubjectsThenCases(n => n.startsWith('Q1:')));
});
