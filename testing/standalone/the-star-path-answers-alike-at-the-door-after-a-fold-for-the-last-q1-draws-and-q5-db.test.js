/**
 * After writes that fold the snapshot, the last hundred BSBM Q1 draws and the Q5 draws answer alike from the folded snapshot and its
 * overlay (Q-961, slice S13d, design e10 through the door; the cases are `_star-door.mjs`'s, the rule is in
 * `the-star-path-never-changes-an-answer-through-the-door-db.test.js`, which held this case until CI's 30-minute job limit cut the shard
 * that ran its 978 s whole). The refusals, the edge cases and Q1's first draws are
 * `the-star-path-answers-alike-at-the-door-after-a-fold-for-the-refusals-edge-cases-and-first-q1-draws-db.test.js`, so neither file runs past 300 s.
 *
 * The same writes and fold as that file (over 8 192 statements; a second of the run); Q1's draws 100 to 199 and the Q5 draws then run
 * again from the folded snapshot and its overlay. On 7886be650 it fails at `the engine counts the folds it ran (starFolds)`.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-star-path-answers-alike-at-the-door-after-a-fold-for-the-last-q1-draws-and-q5-db.test.js
 */
import { describe, it } from 'node:test';
import { skip, openDoorSpace, defineCases, writesThatFoldThenCases } from './_star-door.mjs';

describe('the star path answers the last Q1 draws and Q5 alike after writes that fold the snapshot', { skip }, () => {
  openDoorSpace('q961-door-fold-q1-q5');
  defineCases();

  it('S13d: after writes that fold the snapshot, Q1 draws 100 to 199 and the Q5 draws answer alike from the folded snapshot and its overlay',
    () => writesThatFoldThenCases(n => n.startsWith('Q1:') || n.startsWith('Q5:'), { Q1: [100, 200] }));
});
