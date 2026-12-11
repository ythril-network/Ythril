/**
 * The Data model bench's rows can fail (bundle-432, review-1061 findings 1, 4, 6 and 7).
 *
 * ## What it prevents
 *
 * testing/data-model-3d-bench.mjs is the release gate for the Data model tab, and a gate that is always red or always green proves nothing.
 * The review found both: every pick was timed with motion on, so it waited for the boxes' fixed move and missed its budget on every run; and
 * four rows could never fail: "every pick a different box" compared a set's size with itself, a missing pencil was only reported, the type
 * boxes drawn were only reported, and a reused space was matched by its record count alone, so one seeded with the wrong types passed. The
 * bench cannot run on CI (it needs a browser), so its rules live in pure helpers this file exercises, each with the trigger that broke it.
 *
 * Run: node --test testing/standalone/the-data-model-bench-rows-can-fail.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MOTION_REFUSAL, picksHold, pencilsHold, requireReducedMotion, typeBoxesHold } from '../data-model-3d-bench.mjs';
import { Unmeasured, reuseOf } from '../_shared/bench-browser.mjs';

describe('the data model bench rows can fail', () => {
  it('a pick is timed only when the page prefers reduced motion, and the refusal is a measurement not taken (exit 2)', () => {
    assert.throws(() => requireReducedMotion(false), (e) => e instanceof Unmeasured && e.message === MOTION_REFUSAL,
      'a page with motion on was let through to time picks');
    assert.throws(() => requireReducedMotion(undefined), Unmeasured, 'a page whose matchMedia answered nothing was let through');
    assert.doesNotThrow(() => requireReducedMotion(true));
  });

  it('the picks row fails on a box picked twice or on fewer picks than the samples', () => {
    assert.equal(picksHold([1, 2, 3], ['A', 'B', 'A'], 3), false, 'a box picked twice held');
    assert.equal(picksHold([1, 2], ['A', 'B'], 3), false, 'two picks of three held');
    assert.equal(picksHold([1, 2, 3], ['A', 'B'], 3), false, 'three times for two boxes held');
    assert.equal(picksHold([1, 2, 3], ['A', 'B', 'C'], 3), true);
  });

  it('the pencil row fails when no pencil is drawn, or one is misplaced', () => {
    assert.equal(pencilsHold({ n: 0, bad: 0 }), false, 'no pencil drawn held');
    assert.equal(pencilsHold({ n: 5, bad: 1 }), false, 'a misplaced pencil held');
    assert.equal(pencilsHold({ n: 5, bad: 0 }), true);
  });

  it('the type boxes row fails unless every type is drawn', () => {
    assert.equal(typeBoxesHold(119, 120), false, 'a type not drawn held');
    assert.equal(typeBoxesHold(121, 120), false, 'a box too many held');
    assert.equal(typeBoxesHold(120, 120), true);
  });

  it('a space is reused only when its records and its types match; wrong types are seeded again, wrong records refused', () => {
    const want = { counts: [2400], types: 120 };
    assert.equal(reuseOf({ records: 2400, types: 24 }, want), 'reseed', 'a space with the wrong types was reused');
    assert.equal(reuseOf({ records: 2400, types: 120 }, want), 'reuse');
    assert.equal(reuseOf({ records: 10, types: 120 }, want), 'refuse');
    assert.equal(reuseOf(null, want), 'seed');
    assert.equal(reuseOf({ records: 2400, types: 24 }, { counts: [2400] }), 'reuse', 'a caller naming no types has its space reused on records');
  });
});
