/**
 * After writes that fold the snapshot, BSBM Q1's draws 50 to 99 answer alike from the folded snapshot and its overlay (Q-961, slice
 * S13d, design e10 through the door; the cases are `_star-door.mjs`'s, the rule is in
 * `the-star-path-never-changes-an-answer-through-the-door-db.test.js`). The refusals, the edge cases and Q1's draws 0 to 49 are
 * `the-star-path-answers-alike-at-the-door-after-a-fold-for-the-refusals-edge-cases-and-first-q1-draws-db.test.js`, which held these draws
 * too until it took 670 s in Full run 48998900651 and 721 s in a 4-CPU container run as CI runs its shard, past 80 % of its unit's 900 s
 * bound; Q1's later draws are `...-after-a-fold-for-q1-draws-100-to-149-db` and `...-after-a-fold-for-q1-draws-150-to-199-db`, the Q5
 * draws `...-after-a-fold-for-the-first-q5-draws-db` and `...-after-a-fold-for-the-last-q5-draws-db`.
 *
 * The same writes and fold as those files (over 8 192 statements; a second of the run); Q1's draws 50 to 99 then run again from the
 * folded snapshot and its overlay. On 7886be650 it fails at `the engine counts the folds it ran (starFolds)`.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-star-path-answers-alike-at-the-door-after-a-fold-for-q1-draws-50-to-99-db.test.js
 */
import { describe, it } from 'node:test';
import { skip, openDoorSpace, defineCases, writesThatFoldThenCases } from './_star-door.mjs';

describe('the star path answers Q1 draws 50 to 99 alike after writes that fold the snapshot', { skip }, () => {
  openDoorSpace('q961-door-fold-q1-mid');
  defineCases();

  it('S13d: after writes that fold the snapshot, Q1 draws 50 to 99 answer alike from the folded snapshot and its overlay',
    () => writesThatFoldThenCases(n => n.startsWith('Q1:'), { Q1: [50, 100] }));
});
