/**
 * After writes that fold the snapshot, the refusals, the edge cases and the first fifty BSBM Q1 draws answer alike from the folded
 * snapshot and its overlay (Q-961, slice S13d, design e10 through the door; the cases are `_star-door.mjs`'s, the rule is in
 * `the-star-path-never-changes-an-answer-through-the-door-db.test.js`, which held this case until CI's 30-minute job limit cut the shard
 * that ran its 978 s whole). The other Q1 draws and the Q5 draws are
 * `the-star-path-answers-alike-at-the-door-after-a-fold-for-q1-draws-50-to-99-db.test.js`, `...-after-a-fold-for-q1-draws-100-to-149-db`,
 * `...-after-a-fold-for-q1-draws-150-to-199-db`, `...-after-a-fold-for-the-first-q5-draws-db` and `...-after-a-fold-for-the-last-q5-draws-db`:
 * the writes and the fold take a second, the cases over the grown space minutes, so each file takes a part. This file held Q1's draws 0 to
 * 99 until it took 670 s in Full run 48998900651 and 721 s in a 4-CPU container run as CI runs its shard, past 80 % of its unit's 900 s
 * bound; fifty Q1 draws take about 350 s so.
 *
 * Over 8 192 statements written (new products tied on the ORDER BY label, numbers and labels changed, feature edges deleted) fold the
 * snapshot; the refusal case, the edge cases and Q1's draws 0 to 49 then run again from the folded snapshot and its overlay. On 7886be650
 * it fails at `the engine counts the folds it ran (starFolds)`.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-star-path-answers-alike-at-the-door-after-a-fold-for-the-refusals-edge-cases-and-first-q1-draws-db.test.js
 */
import { describe, it } from 'node:test';
import { skip, openDoorSpace, defineCases, writesThatFoldThenCases } from './_star-door.mjs';

describe('the star path answers the refusals, the edge cases and the first Q1 draws alike after writes that fold the snapshot', { skip }, () => {
  openDoorSpace('q961-door-fold-edge');
  defineCases();

  it('S13d: after writes that fold the snapshot, the refusals, the edge cases and Q1 draws 0 to 49 answer alike from the folded snapshot and its overlay',
    () => writesThatFoldThenCases(n => n.startsWith('a row cap') || n.startsWith('the edge cases') || n.startsWith('Q1:'), { Q1: [0, 50] }));
});
