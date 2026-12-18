/**
 * After writes that fold the snapshot, BSBM Q1's draws 150 to 199 answer alike from the folded snapshot and its overlay (Q-961, slice
 * S13d, design e10 through the door; the cases are `_star-door.mjs`'s, the rule is in
 * `the-star-path-never-changes-an-answer-through-the-door-db.test.js`). The refusals, the edge cases and Q1's first draws are
 * `the-star-path-answers-alike-at-the-door-after-a-fold-for-the-refusals-edge-cases-and-first-q1-draws-db.test.js`; the Q5 draws are
 * `...-after-a-fold-for-the-first-q5-draws-db` and `...-after-a-fold-for-the-last-q5-draws-db`; Q1's draws 100 to 149 are
 * `...-after-a-fold-for-q1-draws-100-to-149-db`. One file held Q1's draws 100 to 199 and all of Q5's until Full run 48998900651, where it
 * ran past its unit's 900 s time bound in CI; Q1's draws 100 to 199 alone then still took 392 s on 2 CPUs beside four other files, twice
 * each Q5 half.
 *
 * The same writes and fold as those files (over 8 192 statements; a second of the run); Q1's draws 150 to 199 then run again from the
 * folded snapshot and its overlay. On 7886be650 it fails at `the engine counts the folds it ran (starFolds)`.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-star-path-answers-alike-at-the-door-after-a-fold-for-q1-draws-150-to-199-db.test.js
 */
import { describe, it } from 'node:test';
import { skip, openDoorSpace, defineCases, writesThatFoldThenCases } from './_star-door.mjs';

describe('the star path answers Q1 draws 150 to 199 alike after writes that fold the snapshot', { skip }, () => {
  openDoorSpace('q961-door-fold-q1-late-b');
  defineCases();

  it('S13d: after writes that fold the snapshot, Q1 draws 150 to 199 answer alike from the folded snapshot and its overlay',
    () => writesThatFoldThenCases(n => n.startsWith('Q1:'), { Q1: [150, 200] }));
});
