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
import * as bench from '../data-model-3d-bench.mjs';
import { MOTION_REFUSAL, pickOnTop, picksHold, pencilsHold, requireReducedMotion, typeBoxesHold } from '../data-model-3d-bench.mjs';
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

/**
 * The two routing rows held to the owner's budgets (Q-1115, pre-ship sweep U1): progress seen each second or less, and no frame over 200 ms while
 * routing runs. The frame row held over an empty frame list (`Math.max(0, ...[])` is 0), so a pick whose frames were never recorded passed it, as the
 * progress row beside it never did.
 */
describe('the data model bench routing rows can fail', () => {
  const rows = (progress, frames) => {
    assert.equal(typeof bench.routingRowsHold, 'function', 'the bench exports no routingRowsHold');
    return bench.routingRowsHold({ press: 100, progress, frames });
  };

  it('the progress row fails with no progress mark, and with a first mark or a gap over a second', () => {
    assert.equal(rows([], [16]).progressHolds, false, 'no progress mark held');
    assert.equal(rows([1200], [16]).progressHolds, false, 'a first mark 1100 ms after the press held');
    assert.equal(rows([300, 1400], [16]).progressHolds, false, 'a gap of 1100 ms held');
    assert.equal(rows([300, 1300], [16]).progressHolds, true);
  });

  it('the frame row fails when no frame was recorded, holds a 150 ms frame and fails a 250 ms one', () => {
    assert.equal(rows([300], []).frameHolds, false, 'a pick with no frame recorded held');
    assert.equal(rows([300], [16, 150]).frameHolds, true, 'a 150 ms frame did not hold');
    assert.equal(rows([300], [16, 250]).frameHolds, false, 'a 250 ms frame held');
  });
});

/**
 * The bench's one way to click a box (Q-1115, perf round 4). The measured defect: on the 120-type space the bench found Phase-6 clickable, and
 * 626 ms later, when its click landed, the details panel (dp-schema-unavailable) had opened over it, so no press reached the scene and the bench
 * stopped with "only 1 of 5 boxes could be picked". The helper waits for the panel to stand still, reads the topmost element at the box's centre in
 * the same turn as it arms the press, clicks there, and tries again after the panel settles when the press reached anything but the box.
 */
describe('the data model bench clicks a box only when it is on top at the click', () => {
  /** A page as the helper sees it: `tops` and `presses` are what each try finds, in order; every call is logged. */
  const fakePage = ({ tops, presses, at = (i) => ({ x: 10 + i, y: 20 + i }) }) => {
    const calls = [];
    let arms = 0, clicks = 0;
    return {
      calls,
      settled: async () => { calls.push('settled'); },
      arm: async (id) => { const i = arms++; calls.push(`arm ${id}`); return { ...at(i), top: tops[i] }; },
      click: async (x, y) => { clicks++; calls.push(`click ${x},${y}`); },
      pressedOn: async () => { calls.push('pressedOn'); return presses[clicks - 1]; },
      undo: async () => { calls.push('undo'); },
    };
  };

  it('a press the panel took is tried again after the panel settles, and the second click lands on the box', async () => {
    const page = fakePage({ tops: ['Phase-6', 'Phase-6'], presses: ['dp-schema-unavailable', 'Phase-6'] });
    const at = await pickOnTop(page, 'Phase-6');
    assert.deepEqual(page.calls, ['settled', 'arm Phase-6', 'click 10,20', 'pressedOn', 'undo', 'settled', 'arm Phase-6', 'click 11,21', 'pressedOn'],
      'the press the panel took was not undone and tried again after the panel settled');
    assert.deepEqual(at, { x: 11, y: 21, top: 'Phase-6' });
  });

  it('R8: a press that reached another box is a real click that selected it: it is undone before the next try, so the timed pick does not start from that selection', async () => {
    const page = fakePage({ tops: ['Phase-6', 'Phase-6'], presses: ['Gate-2', 'Phase-6'] });
    await pickOnTop(page, 'Phase-6');
    const wrong = page.calls.indexOf('pressedOn'), second = page.calls.indexOf('click 11,21');
    assert.ok(page.calls.slice(wrong, second).includes('undo'), `the press on another box was not undone before the next click: ${page.calls.join(' | ')}`);
    assert.equal(page.calls.includes('undo', second), false, 'a press that landed on the box was undone');
  });

  it('a box under another element at the check is not clicked: the helper waits for the panel and reads the top again', async () => {
    const page = fakePage({ tops: ['dp-schema-unavailable', 'Phase-6'], presses: ['Phase-6'] });
    await pickOnTop(page, 'Phase-6');
    assert.deepEqual(page.calls, ['settled', 'arm Phase-6', 'settled', 'arm Phase-6', 'click 11,21', 'pressedOn'], 'a box that was not on top was clicked');
  });

  it('clicks where the check of the same try found the box, never where an earlier try found it', async () => {
    const page = fakePage({ tops: ['Line', 'Phase-6'], presses: ['Phase-6'], at: (i) => (i === 0 ? { x: 1, y: 1 } : { x: 300, y: 400 }) });
    await pickOnTop(page, 'Phase-6');
    assert.ok(page.calls.includes('click 300,400') && !page.calls.includes('click 1,1'), `the click used a stale place: ${page.calls.join(' | ')}`);
  });

  it('a box that never comes on top is a measurement not taken (exit 2), naming the box and what lay over it', async () => {
    const page = fakePage({ tops: ['dp-schema-unavailable', 'dp-schema-unavailable', 'dp-schema-unavailable', 'dp-schema-unavailable'], presses: [] });
    await assert.rejects(pickOnTop(page, 'Phase-6', 4), (e) => e instanceof Unmeasured && /Phase-6/.test(e.message) && /dp-schema-unavailable/.test(e.message),
      'a box that was never on top did not stop the bench as unmeasured');
    assert.equal(page.calls.filter((c) => c === 'settled').length, 4, 'the helper did not wait for the panel before each try');
  });
});
