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
import { readFileSync } from 'node:fs';
import * as bench from '../data-model-3d-bench.mjs';
import { MOTION_REFUSAL, pageDriver, pickOnTop, picksHold, pencilsHold, requireReducedMotion, typeBoxesHold } from '../data-model-3d-bench.mjs';
import { Unmeasured, reuseOf } from '../_shared/bench-browser.mjs';
import * as px from './_data-model-bench-pixels.mjs';
import { enclosingBlockFrom } from './_structural-window.mjs';
import { readTrackedSources } from './_sources.mjs';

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

/** The opening row of the 2,000-type space (Q-1121): the page's longest task until the model is shown, held to 200 ms. */
describe('the data model bench opening row can fail', () => {
  const row = (shown, ...tasks) => bench.openingTaskHolds({ shown, tasks: tasks.map(([start, ms]) => ({ start, ms })) });

  it('fails on a task over 200 ms that began before the model was shown, and names when', () => {
    assert.deepEqual(row(9000, [100, 60], [4000, 250], [5000, 90]), { longest: 250, at: 4000, holds: false });
    assert.equal(row(9000, [100, 60], [4000, 200]).holds, true);
  });

  it('fails when the model was never shown, whatever the tasks', () => {
    assert.equal(row(undefined, [100, 60]).holds, false);
    assert.equal(row(0).holds, false);
  });

  it('takes no long task for none that was long, and leaves out one that began after the model was shown', () => {
    assert.equal(row(9000).holds, true);
    assert.equal(row(9000, [100, 60], [9100, 900]).longest, 60);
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

/**
 * The rows rewritten onto the WebGL2 canvas (Q-1118, C6, D8, V8, V10, V11). The CSS 3D page's boxes (.world .card), lines (.trace) and
 * elementFromPoint are gone: the bench reads the scene's display:none hook for what the scene says it drew, and judges what is drawn and what
 * is hit from the rendered pixels (an id pass replayed from the page's own GPU buffers), never from the pick's own geometry (round 4 passed
 * every point by measuring the pick with itself while the owner saw failures). Each case below is the trigger that makes its row fail.
 */
describe('the data model bench canvas rows can fail', () => {
  it('the type boxes row counts a box only where the id pass drew pixels of it: a box the hook lists but the GPU never drew is not drawn', () => {
    assert.equal(px.typeBoxesDrawn(['A', 'B', 'C'], new Map([['A', 40], ['B', 0], ['C', 12]])), 2, 'a listed box with no pixel counted as drawn');
    assert.equal(px.typeBoxesDrawn(['A', 'B'], new Map([['A', 3]])), 1, 'a listed box missing from the id pass counted as drawn');
    assert.equal(px.typeBoxesDrawn(['A', 'B'], new Map([['A', 3], ['B', 1]])), 2);
  });

  it('the line-ends row measures each drawn end against its box\'s drawn front face, fails an end over 2 px off, and fails on no end measured', () => {
    const r = { left: 10, top: 10, right: 110, bottom: 60 };
    assert.equal(px.offOutline(10, 30, r), 0, 'a point on the left edge is off the outline');
    assert.equal(px.offOutline(7, 30, r), 3, 'a point 3 px outside');
    assert.equal(px.offOutline(60, 35, r), 25, 'a point deep inside the face is on its outline');
    assert.equal(px.lineEndsHold([]), false, 'no end measured held');
    assert.equal(px.lineEndsHold([0.4, 2.5]), false, 'an end 2.5 px off held');
    assert.equal(px.lineEndsHold([0.4, 1.9]), true);
  });

  it('the hover judge takes the pixel truth: a box on top must be the hovered box, a line on top the hovered line, open space never a box', () => {
    assert.equal(px.hoverJudge({ top: 'n:A', hovered: 'p:A|B' }).ok, false, 'a line hovered over a box on top held');
    assert.equal(px.hoverJudge({ top: 'n:A', hovered: 'n:B' }).ok, false, 'another box hovered held');
    assert.equal(px.hoverJudge({ top: 'p:A|B', hovered: 'n:A' }).ok, false, 'a box hovered where a line is on top held');
    assert.equal(px.hoverJudge({ top: 'p:A|B', hovered: null }).ok, false, 'nothing hovered where a line is on top held');
    assert.equal(px.hoverJudge({ top: null, hovered: 'n:A' }).ok, false, 'open space hovering a box held');
    assert.equal(px.hoverJudge({ top: 'n:A', hovered: 'n:A' }).ok, true);
    assert.equal(px.hoverJudge({ top: 'p:A|B', hovered: 'p:A|B' }).ok, true);
    assert.equal(px.hoverJudge({ top: 'p:A|B', ties: ['p:A|C'], hovered: 'p:A|C' }).ok, true, 'either line of a tie on one trunk');
    assert.equal(px.hoverJudge({ top: null, hovered: 'p:A|B' }).ok, true, 'a line within reach of open space');
  });

  // Q-1120 drive 4: the routed view's hover row failed on a line at 295.5,400.5 that lay under the unjoined-kinds shelf button, an HTML control
  // over the canvas that takes the pointer there, so no hover could reach the scene; the row judged the page's control, not the pick
  it('a hover point under a page control is left out of the hover rows, and the bench asks before it moves the pointer (Q-1120 drive 4)', () => {
    assert.equal(px.pointReachesScene('CANVAS'), true, 'a point on the canvas was left out');
    assert.equal(px.pointReachesScene('BUTTON'), false, 'a point under the shelf button was judged');
    assert.equal(px.pointReachesScene('DIV'), false, 'a point under a page element was judged');
    assert.equal(px.pointReachesScene(undefined), false, 'a point outside the page was judged');
    const src = readFileSync(new URL('../data-model-3d-bench.mjs', import.meta.url), 'utf8');
    const loop = src.search(/for \(const p of pts\)/);
    assert.ok(loop >= 0, 'the bench has no hover point loop');
    const body = enclosingBlockFrom(src, src.indexOf('{', loop) + 1, 'the hover point loop');
    const asks = body.search(/pointReachesScene\(/), moves = body.search(/page\.mouse\.move\(/);
    assert.ok(asks >= 0 && moves >= 0 && asks < moves, 'the hover loop moves the pointer to a point it never asked pointReachesScene about');
  });

  // Q-1120 pre-ship lens: one `underControl` count served the cross row and the single row, so each printed the points left out of both
  it('a hover row prints the points left out of its own tally, never the other row\'s', () => {
    const cross = { right: 3, wrong: 0, points: 4, why: [], underControl: 1 }, single = { right: 8, wrong: 0, points: 8, why: [], underControl: 0 };
    assert.match(px.hoverRowText(cross), /^3 right, 0 wrong of 4 sampled \(1 under a page control left out\)$/, 'the row that lost a point did not say so');
    assert.equal(px.hoverRowText(single), '8 right, 0 wrong of 8 sampled', 'a row that lost no point printed the other row\'s count');
    assert.match(px.hoverRowText({ ...single, underControl: 5, why: ['a'] }), /\(5 under a page control left out\): a$/, 'the count and the first reason are both kept');
    const src = readFileSync(new URL('../data-model-3d-bench.mjs', import.meta.url), 'utf8');
    const loop = src.search(/for \(const p of pts\)/);
    const body = enclosingBlockFrom(src, src.indexOf('{', loop) + 1, 'the hover point loop');
    assert.ok(/\bt\.underControl\+\+/.test(body), 'the hover loop does not count a point left out in the tally of its own row');
    assert.ok(!/let underControl\b/.test(src), 'one count is shared by both hover rows again');
  });

  // the three cases below carry the `points` sampled that the Q-1120 adversarial round added to the row's input (a row once passed on 1 point of 12)
  it('a hit row fails on one wrong point and on no point judged', () => {
    assert.equal(px.hitsHold({ right: 0, wrong: 0, points: 12 }), false, 'no point judged held');
    assert.equal(px.hitsHold({ right: 40, wrong: 1, points: 41 }), false, 'one wrong hit held');
    assert.equal(px.hitsHold({ right: 40, wrong: 0, points: 40 }), true);
  });

  // Q-1120 adversarial round: with points under a page control left out and no floor, a row passed on `right > 0` of 12 points sampled
  it('a hit row fails when fewer than the named share of the points it sampled were judged, and the bench counts every point it samples', () => {
    assert.equal(px.hitsHold({ right: 1, wrong: 0, points: 12 }), false, '1 point of 12 judged held');
    assert.equal(px.hitsHold({ right: Math.ceil(px.HOVER_JUDGED_MIN * 12) - 1, wrong: 0, points: 12 }), false, 'a share under the floor held');
    assert.equal(px.hitsHold({ right: Math.ceil(px.HOVER_JUDGED_MIN * 12), wrong: 0, points: 12 }), true, 'a share at the floor failed');
    assert.equal(px.hitsHold({ right: 12, wrong: 0, points: 12 }), true, 'every point judged failed');
    const src = readFileSync(new URL('../data-model-3d-bench.mjs', import.meta.url), 'utf8');
    const loop = src.search(/for \(const p of pts\)/);
    const body = enclosingBlockFrom(src, src.indexOf('{', loop) + 1, 'the hover point loop');
    const counts = body.search(/\.points\+\+/), asks = body.search(/pointReachesScene\(/);
    assert.ok(counts >= 0 && asks >= 0 && counts < asks, 'the hover loop does not count a point as sampled before it may leave it out');
  });

  it('the colour row reads the drawn pixels: a hovered box\'s joined line under 3:1 against its surroundings fails, and so does no line read', () => {
    assert.equal(Math.round(px.contrastRatio([255, 255, 255], [0, 0, 0])), 21);
    assert.equal(px.contrastRatio([10, 20, 30], [10, 20, 30]), 1);
    assert.equal(px.litContrastHolds([]), false, 'no lit line read held');
    assert.equal(px.litContrastHolds([4.1, 2.9]), false, 'a 2.9:1 line held');
    assert.equal(px.litContrastHolds([4.1, 3.2]), true);
  });

  it('the CPU row fails with no frame timed and when the 95th percentile frame costs the page more than a 50 fps frame', () => {
    assert.equal(px.cpuFrameRow([]).holds, false, 'no frame timed held');
    assert.equal(px.cpuFrameRow([...Array(19).fill(4), 30, 30]).holds, false, 'a p95 of 30 ms held');
    assert.equal(px.cpuFrameRow([...Array(40).fill(4), 30]).holds, true, 'one slow frame in 41 failed the p95');
    assert.equal(px.cpuFrameRow([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 100]).p95, 19);
  });

  it('the help fold row fails when the canvas does not follow the scene\'s height, or a box is left outside it, or no box is read', () => {
    const ok = { sceneH: 500, canvasCssH: 500, canvasPxH: 750, ratio: 1.5, boxes: 20, outside: 0 };
    assert.equal(px.foldRefitHolds(ok), true);
    assert.equal(px.foldRefitHolds({ ...ok, canvasCssH: 640 }), false, 'a canvas taller than the folded scene held');
    assert.equal(px.foldRefitHolds({ ...ok, canvasPxH: 960 }), false, 'a drawing buffer not resized with the fold held');
    assert.equal(px.foldRefitHolds({ ...ok, outside: 1 }), false, 'a box left outside the scene held');
    assert.equal(px.foldRefitHolds({ ...ok, boxes: 0 }), false, 'no box read held');
  });

  it('a box counts as on screen only when its front face reaches strictly into the scene, as the scene\'s own rule counts it (Q-1120)', () => {
    const view = { width: 100, height: 80 }, hw = 10, hh = 6;
    assert.equal(px.onScreen({ x: 50, y: 40, hw, hh }, view), true, 'a face inside the scene');
    for (const c of [{ x: 5, y: 40 }, { x: 95, y: 40 }, { x: 50, y: 2 }, { x: 50, y: 78 }]) assert.equal(px.onScreen({ ...c, hw, hh }, view), true, `a face crossing an edge at ${c.x},${c.y}`);
    for (const c of [{ x: -hw, y: 40 }, { x: 100 + hw, y: 40 }, { x: 50, y: -hh }, { x: 50, y: 80 + hh }]) assert.equal(px.onScreen({ ...c, hw, hh }, view), false, `a face only touching an edge at ${c.x},${c.y}`);
    assert.equal(px.onScreen({ x: -50, y: 40, hw, hh }, view), false, 'a face wholly outside');
  });

  it('the zoomed rows read the worst overlap of two boxes on screen and the smallest name on screen, and a box off screen counts for neither (Q-1120)', () => {
    const view = { width: 400, height: 300 }, box = (x, y, nameH = 8) => ({ visible: true, face: { x, y, w: 100, h: 40 }, nameH });
    assert.deepEqual(px.openingRowsOf([box(10, 10), box(200, 10)], view), { worst: 0, minName: 8, onScreen: 2 });
    const crowded = px.openingRowsOf([box(10, 10), box(50, 10)], view);
    assert.ok(Math.abs(crowded.worst - 0.6) < 1e-9, `two faces sharing 60 % read ${crowded.worst}`);
    const off = px.openingRowsOf([box(10, 10), box(-100, 10, 2), box(-60, 200)], view);
    assert.deepEqual(off, { worst: 0, minName: 8, onScreen: 2 }, 'a box off screen (its face only touching the edge) was read');
    const offOverlap = px.openingRowsOf([box(300, 10), box(-100, 10), box(-100, 20)], view);
    assert.equal(offOverlap.worst, 0, 'two boxes overlapping each other off screen counted');
    assert.equal(px.openingRowsOf([], view).onScreen, 0);
    assert.ok(Number.isNaN(px.openingRowsOf([], view).minName), 'no box read gave a name height');
  });

  it('the overlap row fails when two boxes on screen overlap by 30 %, and when no box on screen was read (Q-1120)', () => {
    const view = { width: 400, height: 300 }, box = (x) => ({ visible: true, face: { x, y: 10, w: 100, h: 40 }, nameH: 8 });
    const at30 = px.openingRowsOf([box(10), box(80)], view);
    assert.ok(Math.abs(at30.worst - 0.3) < 1e-9, `two faces sharing 30 % read ${at30.worst}`);
    assert.equal(px.zoomOverlapHolds(at30), false, 'two boxes on screen overlapping by 30 % held');
    assert.equal(px.zoomOverlapHolds(px.openingRowsOf([box(10), box(85)], view)), true, 'an overlap of 25 % failed');
    assert.equal(px.zoomOverlapHolds(px.openingRowsOf([box(10), box(84)], view)), false, 'an overlap of 26 % held');
    assert.equal(px.zoomOverlapHolds(px.openingRowsOf([], view)), false, 'no box on screen held');
    assert.equal(px.zoomOverlapHolds({ worst: Number.NaN, onScreen: 3 }), false, 'an overlap not measured held');
    const hidden = px.openingRowsOf([box(10), box(-100), box(-100)], view);
    assert.equal(px.zoomOverlapHolds(hidden), true, 'boxes overlapping only off screen failed the row');
  });

  it('the name row fails when the smallest name on screen is under 7 px, with 6.9 px failing and 7 px holding (Q-1120)', () => {
    assert.equal(px.NAME_MIN_PX, 7);
    assert.equal(px.OPEN_COVER_MAX, 0.25);
    assert.equal(px.zoomNameHolds({ outcome: 'done', minName: 6.9 }), false, 'a smallest name of 6.9 px held');
    assert.equal(px.zoomNameHolds({ outcome: 'done', minName: 6.996 }), false, 'a name of 6.996 px held');
    assert.equal(px.zoomNameHolds({ outcome: 'done', minName: 7 }), true, 'a smallest name of exactly 7 px failed');
    assert.equal(px.zoomNameHolds({ outcome: 'done', minName: Number.NaN }), false, 'a name height not measured held');
  });

  it('the bench\'s move times are the scene\'s, and its two Q-1120 bars are the reading-view spec\'s (Q-1120 finding 5)', () => {
    const dir = '../../client/src/app/pages/brain/data-model/';
    const look = readFileSync(new URL(`${dir}look-defaults.ts`, import.meta.url), 'utf8');
    const benchSrc = readFileSync(new URL('../data-model-3d-bench.mjs', import.meta.url), 'utf8');
    const spec = readFileSync(new URL(`${dir}scene-geometry.reading-view.spec.ts`, import.meta.url), 'utf8');
    const num = (src, name) => Number(new RegExp(`\\b${name} = ([\\d.]+)`).exec(src)?.[1]);
    for (const name of ['OPEN_MS', 'HOME_MS', 'FOCUS_MS']) {
      assert.ok(Number.isFinite(num(look, name)), `${name} was not found in look-defaults.ts`);
      assert.equal(num(benchSrc, name), num(look, name), `the bench waits ${name} = ${num(benchSrc, name)} ms for a move the scene makes in ${num(look, name)} ms`);
    }
    assert.equal(num(spec, 'NAME_PX'), px.NAME_MIN_PX, 'the reading-view spec\'s name bar is not the bench\'s');
    assert.equal(num(spec, 'COVER_MAX'), px.OPEN_COVER_MAX, 'the reading-view spec\'s overlap bar is not the bench\'s');
    // Q-1120 adversarial round: the unstack reads the zoom a reader zooms to from its own copy of the 7 px rule, which nothing held to the bar
    const geometry = readFileSync(new URL(`${dir}scene-geometry.ts`, import.meta.url), 'utf8');
    assert.ok(Number.isFinite(num(geometry, 'READ_NAME_PX')), 'READ_NAME_PX was not found in scene-geometry.ts');
    assert.equal(num(geometry, 'READ_NAME_PX'), px.NAME_MIN_PX, 'the unstack zooms to a name the bench does not hold the page to');
  });

  // Q-1120 adversarial round: the row label said 1.15x whatever step the scene took
  it('the zoom-step row states the step the scene took, read from the walk, not a number the bench repeats', () => {
    const benchSrc = readFileSync(new URL('../data-model-3d-bench.mjs', import.meta.url), 'utf8');
    const row = benchSrc.split('\n').find((line) => line.includes('zoom steps (+,'));
    assert.ok(row, 'the zoom-step row was not found');
    assert.ok(!/zoom steps \(\+, [\d.]+x/.test(row), `the row label repeats a step the scene may change: ${row.trim()}`);
  });

  it('the step decision goes on under 7 px, is done at 7 px, and names the bound when a step did not change the zoom (Q-1120)', () => {
    assert.equal(px.zoomStepDecision(2.9, true), 'go on');
    assert.equal(px.zoomStepDecision(6.9, true), 'go on', '6.9 px was taken as enough');
    assert.equal(px.zoomStepDecision(7, true), 'done');
    assert.equal(px.zoomStepDecision(12, true), 'done');
    // Q-1120 finding 3: the zoom bound is named only at the scene's ZOOM_MAX, so a step passes the zoom it left
    assert.equal(px.zoomStepDecision(6.9, false, px.ZOOM_MAX), 'bound reached', 'a step that left the zoom at the bound went on');
    assert.equal(px.zoomStepDecision(2.9, false, px.ZOOM_MAX), 'bound reached');
    assert.equal(px.zoomStepDecision(7, false, px.ZOOM_MAX), 'done', 'a name already 7 px was refused for a step that did not change the zoom');
    assert.equal(px.zoomStepDecision(Number.NaN, true, 1.5), 'go on', 'no box on screen read as enough');
    assert.equal(px.zoomStepDecision(Number.NaN, false, px.ZOOM_MAX), 'bound reached');
  });

  it('a + that left the zoom under the scene\'s bound is unmeasured, never the bound, and an unmeasured walk fails both zoomed rows and says why (Q-1120 finding 3)', () => {
    const src = readFileSync(new URL('../../client/src/app/pages/brain/data-model/look-defaults.ts', import.meta.url), 'utf8');
    assert.equal(px.ZOOM_MAX, Number(/export const ZOOM_MIN = [\d.]+, ZOOM_MAX = ([\d.]+);/.exec(src)?.[1]), 'the bench\'s bound is not the scene\'s ZOOM_MAX');
    assert.equal(px.zoomStepDecision(6.9, false, 1.15), 'unmeasured', 'a + dropped while focus was in a field (the opening zoom) was taken as the bound');
    assert.equal(px.zoomStepDecision(2.9, false, 2.4), 'unmeasured', 'a zoom that stopped under the bound was taken as the bound');
    assert.equal(px.zoomStepDecision(6.9, false, px.ZOOM_MAX - 2e-3), 'unmeasured', 'a zoom 2e-3 under the bound was taken as the bound');
    assert.equal(px.zoomStepDecision(6.9, false, px.ZOOM_MAX - 5e-4), 'bound reached', 'a zoom within 1e-3 of the bound was refused as the bound');
    assert.equal(px.zoomStepDecision(Number.NaN, false, 1), 'unmeasured');
    assert.equal(px.zoomStepDecision(6.9, false, Number.NaN), 'unmeasured', 'a zoom not read was taken as the bound');
    assert.equal(px.zoomStepDecision(7, false, 1.15), 'done', 'a name already 7 px was refused for an unmoved zoom');
    assert.equal(px.zoomStepDecision(6.9, true, 1.3), 'go on');
    assert.equal(px.zoomNameHolds({ outcome: 'unmeasured', minName: 9 }), false, 'an unmeasured walk held the name row');
    assert.equal(px.zoomOverlapHolds({ outcome: 'unmeasured', worst: 0, onScreen: 4 }), false, 'an unmeasured walk held the overlap row');
    assert.equal(px.zoomOverlapHolds({ outcome: 'bound reached', worst: 0.1, onScreen: 4 }), true, 'the overlap row at the bound was refused');
    assert.equal(px.zoomOverlapHolds({ outcome: 'done', worst: 0.1, onScreen: 4 }), true);
    assert.match(px.zoomWalkNote({ outcome: 'unmeasured', steps: 0, zoom: 1.15, minName: 3.2 }), /unmeasured after 0 steps at zoom 1\.15.*3\.20 px.*under the bound 2\.5.*\+ did not reach the scene/);
    const bench = readFileSync(new URL('../data-model-3d-bench.mjs', import.meta.url), 'utf8');
    assert.match(bench, /zoomStepDecision\(read\.minName, changed, h\.cam\.zoom\)/, 'the walk does not pass the zoom to the step decision');
    assert.match(bench, /zoomOverlapHolds\(\{ \.\.\.read, outcome: decision \}\)/, 'the overlap row does not read how the walk ended');
  });

  it('a small box half covered by a big one reads 50 %, over the smaller box\'s area and not the larger (Q-1120 finding 2)', () => {
    const view = { width: 600, height: 400 };
    const big = { visible: true, face: { x: 10, y: 10, w: 200, h: 100 }, nameH: 9 }, small = { visible: true, face: { x: 185, y: 20, w: 50, h: 40 }, nameH: 9 };
    for (const order of [[big, small], [small, big]]) {
      const read = px.openingRowsOf(order, view);
      assert.ok(Math.abs(read.worst - 0.5) < 1e-9, `a small box half covered by a big one read ${read.worst}`);
      assert.equal(px.zoomOverlapHolds(read), false, 'half of a small box covered held');
    }
    const inside = px.openingRowsOf([big, { visible: true, face: { x: 50, y: 30, w: 50, h: 40 }, nameH: 9 }], view);
    assert.ok(Math.abs(inside.worst - 1) < 1e-9, `a small box wholly inside a big one read ${inside.worst}`);
  });

  it('only the part of a face inside the view counts, for the overlap and for the area it is taken over (Q-1120 finding 4)', () => {
    const view = { width: 400, height: 300 }, at = (x, y, w, h) => ({ visible: true, face: { x, y, w, h }, nameH: 9 });
    // two wide faces each cut by the left edge, overlapping 20 % as laid out but 100 % of the little each shows there
    const hugging = px.openingRowsOf([at(-90, 0, 100, 40), at(-10, 0, 100, 40)], view);
    assert.ok(Math.abs(hugging.worst - 1) < 1e-9, `two faces overlapping wholly where they are on screen read ${hugging.worst}`);
    assert.equal(px.zoomOverlapHolds(hugging), false, 'an overlap that is all of what one face shows held');
    // a tall face cut by the top edge laid over a wide one: 53 % as laid out, 20 % of the area on screen
    const cut = px.openingRowsOf([at(0, -40, 100, 45), at(10, -35, 20, 75)], view);
    assert.ok(Math.abs(cut.worst - 0.2) < 1e-9, `an overlap mostly above the view read ${cut.worst}`);
    assert.equal(px.zoomOverlapHolds(cut), true, 'an overlap that is mostly off screen failed the row');
    const src = readFileSync(new URL('./_data-model-bench-pixels.mjs', import.meta.url), 'utf8');
    assert.doesNotMatch(src, /scene-geometry\.ts `onScreen`/, 'the docblock names a rule the scene does not have');
    assert.match(src, /FrameAssembler\.inView/, 'the docblock does not name the scene\'s own rule');
  });

  it('a box the hook does not say is drawn is not counted for the overlap, the name or the boxes on screen (Q-1120 finding 5)', () => {
    const view = { width: 400, height: 300 }, at = (x, visible, nameH) => ({ visible, face: { x, y: 10, w: 100, h: 40 }, nameH });
    const read = px.openingRowsOf([at(10, true, 8), at(50, false, 2), at(200, true, 9)], view);
    assert.deepEqual(read, { worst: 0, minName: 8, onScreen: 2 }, 'a box under INVISIBLE_OPACITY was counted');
    assert.equal(px.openingRowsOf([at(10, false, 2)], view).onScreen, 0, 'a lone box that is not drawn was counted');
    assert.equal(px.openingRowsOf([{ face: { x: 10, y: 10, w: 100, h: 40 }, nameH: 8 }], view).onScreen, 0, 'a box the hook gave no drawn flag was counted');
  });

  it('a zoom walk that reached the bound fails the name row, even with a name close to 7 px, and a walk that ended done holds it (Q-1120)', () => {
    assert.equal(px.zoomNameHolds({ outcome: 'bound reached', minName: 6.9 }), false, 'a walk that reached the bound held');
    assert.equal(px.zoomNameHolds({ outcome: 'bound reached', minName: 7.4 }), false, 'a walk that reached the bound held on a name over 7 px');
    assert.equal(px.zoomNameHolds({ outcome: 'bound reached', minName: Number.NaN }), false);
    assert.equal(px.zoomNameHolds({ outcome: 'done', minName: 8.3 }), true);
    assert.match(px.zoomWalkNote({ outcome: 'bound reached', steps: 9, zoom: 2.5, minName: 5.1 }), /bound reached after 9 steps at zoom 2\.5.*5\.10 px.*no 7 px name/);
    assert.match(px.zoomWalkNote({ outcome: 'done', steps: 6, zoom: 2.2863, minName: 7.12 }), /done after 6 steps at zoom 2\.2863.*7\.12 px/);
    assert.doesNotMatch(px.zoomWalkNote({ outcome: 'done', steps: 6, zoom: 2.2863, minName: 7.12 }), /no 7 px name/);
  });

  it('the bench walks to the zoom the step decision stops at: Home first, one + per step, never a cap under the scene\'s bound (Q-1120)', () => {
    const src = readFileSync(new URL('../data-model-3d-bench.mjs', import.meta.url), 'utf8');
    assert.match(src, /zoomStepDecision\(/, 'the walk does not ask the step decision');
    assert.match(src, /keyboard\.press\('\+'\)/, 'the walk does not press +');
    assert.doesNotMatch(src, /MAX_ZOOM_STEPS|ZOOM_STEP_LIMIT|steps\s*<\s*\d+/, 'the walk is capped by a step count of its own');
  });

  it('the scene row fails unless the scene draws on one canvas with no CSS 3D world', () => {
    assert.equal(px.oneCanvasHolds({ canvases: 1, world: 0, cards: 0 }), true);
    assert.equal(px.oneCanvasHolds({ canvases: 0, world: 0, cards: 0 }), false, 'no canvas held');
    assert.equal(px.oneCanvasHolds({ canvases: 2, world: 0, cards: 0 }), false, 'two canvases held');
    assert.equal(px.oneCanvasHolds({ canvases: 1, world: 1, cards: 0 }), false, 'a CSS 3D world left held');
    assert.equal(px.oneCanvasHolds({ canvases: 1, world: 0, cards: 3 }), false, 'CSS 3D cards left held');
  });

  it('an id pass whose drawn boxes do not line up with the hook\'s boxes is a measurement not taken, never a guess', () => {
    const hook = [{ id: 'B', depth: 20, sx: 400, sy: 300 }, { id: 'A', depth: -50, sx: 100, sy: 100 }];
    const fronts = [{ cx: 101, cy: 99, w: 120, h: 60 }, { cx: 405, cy: 302, w: 140, h: 70 }];
    assert.deepEqual(px.nameBoxGroups(hook, fronts), ['A', 'B'], 'the far-to-near order did not name the groups');
    assert.throws(() => px.nameBoxGroups(hook, [fronts[0], fronts[0]]), Unmeasured, 'one hook box named two drawn boxes');
    assert.throws(() => px.nameBoxGroups(hook, [...fronts, { cx: 900, cy: 900, w: 100, h: 50 }]), Unmeasured, 'a drawn box no hook box stands for was named anyway');
    assert.deepEqual(px.nameBoxGroups(hook, fronts.slice(1)), ['B'], 'a hook box the GPU did not draw was not passed over');
  });
});

/**
 * Drive 2 of Q-1118 (f4212f1fd, Edge on the host GPU): rows that cried wolf, and rows that read a hook the scene does not write while it moves. A row
 * that fails for a defect of the bench hides the rows that are real (line ends at 2.26 px against a 2 px rule), so each case below is the trigger that
 * made a row measure the wrong thing.
 */
describe('the data model bench rows measure what they name (Q-1118, drive 2)', () => {
  const piece = (draw, ax, ay, bx, by) => ({ draw, ax, ay, bx, by });

  it('D2-2: the colour row reads a pixel the line fully covers, never the anti-aliased fringe of its 1.6 px width', () => {
    // a lit line on the ground #0d1117: the centre pixel of the line is the line's colour, its neighbours blend with the ground
    const ground = [13, 17, 23], line = [240, 246, 252], fringe = [72, 78, 87], edge = [31, 36, 44];
    assert.equal(typeof px.fullCoverPixel, 'function', 'the pixel rules export no fullCoverPixel');
    assert.deepEqual(px.fullCoverPixel([fringe, edge, line, fringe], ground), line, 'a fringe pixel was taken for the line');
    assert.equal(px.litContrastHolds([px.contrastRatio(fringe, ground)]), false, 'premise: the fringe is under 3:1 against the ground');
    assert.equal(px.litContrastHolds([px.contrastRatio(px.fullCoverPixel([fringe, edge, line], ground), ground)]), true, 'the covered pixel is over 3:1 against the ground');
    assert.equal(px.fullCoverPixel([], ground), null, 'no pixel read answered a colour');
    assert.equal(px.fullCoverPixel([line], null), null, 'no ring read answered a colour');
  });

  it('D2-2: a pixel is chosen by its contrast against the ground, so a line darker than its ground is read as well as a lighter one', () => {
    const ground = [240, 246, 252], dark = [20, 30, 40], fringe = [180, 190, 200];
    assert.deepEqual(px.fullCoverPixel([fringe, dark, fringe], ground), dark);
  });

  it('D2-3: a short line lying on the path of a longer one is not named the longer one (one hook line took the pieces of two)', () => {
    // sus.json: Check-Item-12|Jev-Decision-5 was given two pieces by the bench and has one. A piece whose ends lie on another line's path is
    // that line's only if it spans the line, end to end.
    const hook = [{ key: 'W', pts: [[40, 0], [60, 0]] }, { key: 'L', pts: [[0, 0], [100, 0]] }];
    assert.deepEqual(px.nameLineRuns([piece(1, 40, 0, 60, 0), piece(2, 100, 0, 0, 0)], hook), ['W', 'L'], 'the short line\'s piece was named the long line');
    assert.deepEqual(px.nameLineRuns([piece(1, 0, 0, 100, 0), piece(2, 60, 0, 40, 0)], [...hook].reverse()), ['L', 'W'], 'the order of the hook\'s lines changed the naming');
  });

  it('D2-3: two runs that both span one hook line are a measurement not taken for that line, never one line with two runs', () => {
    // X|Z is drawn once; X|Y then Y|Z meet end to end on its path and read as one run from X to Z
    const hook = [{ key: 'X|Z', pts: [[0, 0], [100, 0]] }];
    const names = px.nameLineRuns([piece(1, 0, 0, 100, 0), piece(2, 0, 0, 50, 0), piece(2, 50, 0, 100, 0)], hook);
    assert.ok(names.filter((n) => n === 'X|Z').length <= 1, `two runs were named X|Z: ${names.join(', ')}`);
    assert.deepEqual(names.slice(1), [null, null], 'a run of two other lines was named the line it lies on');
  });

  it('D2-3: a run is still named the line it follows, and a run no line spans stays unnamed', () => {
    const hook = [{ key: 'A|B', pts: [[0, 0], [50, 0], [50, 40]] }];
    assert.deepEqual(px.nameLineRuns([piece(1, 0.3, 0, 50, 0.4), piece(1, 50, 0.4, 50.2, 40)], hook), ['A|B', 'A|B'], 'a routed line\'s two pieces were not named');
    assert.deepEqual(px.nameLineRuns([piece(1, 300, 300, 340, 300)], hook), [null], 'a run on no line was named');
  });

  it('R7-1: a lit line is drawn twice in the hover frame (its casing, then itself, one draw); the lit pieces are named the line, and a box hovered where it lies on top is wrong', () => {
    // box B is hovered: its joined line X goes in the lit batch as a casing run and a lit run with the same ends (painter.ts, PASS_CASE then lit); Y likewise
    const hook = [{ key: 'X', pts: [[0, 0], [50, 0], [50, 40]] }, { key: 'Y', pts: [[0, 60], [100, 60]] }];
    const pieces = (draw) => [piece(draw, 0, 0, 50, 0), piece(draw, 50, 0, 50, 40)], y = (draw) => piece(draw, 0, 60, 100, 60);
    const segments = [...pieces(1), y(1), ...pieces(1), y(1)];
    const names = px.nameLineRuns(segments, hook);
    assert.deepEqual(names.slice(3), ['X', 'X', 'Y'], `the lit pieces of a line drawn with its casing were left unnamed: ${names.join(', ')}`);
    assert.deepEqual(names.slice(0, 3), [null, null, null], 'the casing pieces were named as the line, over its lit pieces');
    // the hook answers B where X is on top: the pick is wrong, and the row counts it (it skipped the point before, with top unnamed)
    const top = `p:${names[3]}`;
    assert.equal(px.hoverJudge({ top, hovered: 'n:B' }).ok, false, 'a box hovered where the lit line is on top held');
    assert.equal(px.hoverJudge({ top, hovered: 'p:X' }).ok, true);
  });

  it('R7-1: two runs of one draw that differ are still no one line\'s (the casing rule does not name an ambiguous pair)', () => {
    const hook = [{ key: 'X|Z', pts: [[0, 0], [100, 0]] }];
    const names = px.nameLineRuns([piece(1, 0, 0, 100, 0), piece(1, 0, 0, 50, 0), piece(1, 50, 0, 100, 0)], hook);
    assert.deepEqual(names, [null, null, null], `an ambiguous pair was named: ${names.join(', ')}`);
  });

  it('D2-5: the motion rows read the counts the scene writes while it moves: a missing count, or no box moving, fails', () => {
    assert.equal(typeof px.boxesMovingHold, 'function', 'the pixel rules export no boxesMovingHold');
    assert.equal(px.boxesMovingHold(null), false, 'no counts read held');
    assert.equal(px.boxesMovingHold({ moving: 0, undrawn: 0, shown: 30 }), false, 'no box moving held');
    assert.equal(px.boxesMovingHold({ moving: 12, undrawn: 0, shown: 30 }), true);
    assert.equal(px.flyingThroughHold(null), false, 'no counts read held');
    assert.equal(px.flyingThroughHold({ moving: 0, undrawn: 0, shown: 30 }), false, 'no box behind the camera held');
    assert.equal(px.flyingThroughHold({ moving: 0, undrawn: 30, shown: 0 }), false, 'every box behind the camera held');
    assert.equal(px.flyingThroughHold({ moving: 0, undrawn: 4, shown: 26 }), true);
  });

  it('D2-5: the counts are read from the hook\'s one counts item, and are null where the hook has none or it lacks a count', () => {
    assert.equal(typeof px.motionCountsOf, 'function', 'the pixel rules export no motionCountsOf');
    assert.deepEqual(px.motionCountsOf({ moving: '12', undrawn: '3', shown: '27' }), { moving: 12, undrawn: 3, shown: 27 });
    assert.equal(px.motionCountsOf(null), null, 'a hook with no counts item read as counts');
    assert.equal(px.motionCountsOf({ moving: '1' }), null, 'a counts item missing an attribute read as counts');
  });

  it('D2-6: routing is timed only on a page that renders no hook (the hook\'s upkeep is the bench\'s, not the reader\'s)', () => {
    assert.equal(typeof bench.requireHookOff, 'function', 'the bench exports no requireHookOff');
    assert.throws(() => bench.requireHookOff(true), (e) => e instanceof Unmeasured && e.message === bench.HOOK_REFUSAL, 'a page with the hook rendered was let through to time routing');
    assert.throws(() => bench.requireHookOff(undefined), Unmeasured, 'a page that answered nothing was let through');
    assert.doesNotThrow(() => bench.requireHookOff(false));
  });

  it('D2-6: the routing rows refuse a page that renders the hook, and the pick is made on the page opened with it off', () => {
    const src = readFileSync(new URL('../data-model-3d-bench.mjs', import.meta.url), 'utf8');
    const body = /async function routeStepTimes\([\s\S]*?\r?\n}\r?\n/.exec(src)?.[0] ?? '';
    assert.match(body, /requireHookOff\(/, 'routeStepTimes does not refuse a page that renders the hook');
    assert.match(body, /openTabWithoutHook\(page, space\)/, 'routeStepTimes does not open the tab with the hook off before it times the pick');
  });

  it('D2-6: the routing rows are not loosened: a 2.2 s first frame and a 2.2 s gap still fail them', () => {
    const r = bench.routingRowsHold({ press: 100, progress: [160, 190, 2400], frames: [16, 16, 2218] });
    assert.equal(r.frameHolds, false, 'a 2218 ms frame held');
    assert.equal(r.progressHolds, false, 'a 2210 ms gap held');
  });
});

/**
 * Drive 3 of Q-1118 (d59981d06, Chromium on the host GPU) and lens sweep B, fix round 7b: the bench could not attach its id pass to the painter
 * (nine groups unmeasured), judged hover on ambiguous pixels and against an id pass that is not the picture, read a colour row whose cause it could
 * not name, and read no pixel for the canvas focus band or the text on the faces. Each case below is the trigger that made its row wrong.
 */
const SHADER_DIR = '../../client/src/app/pages/brain/data-model/scene-gl/';
const shaderText = (name) => {
  const text = readFileSync(new URL(`${SHADER_DIR}painter-shaders.ts`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const m = new RegExp(`export const ${name} = \`([\\s\\S]*?)\`;`).exec(text);
  assert.ok(m, `painter-shaders.ts has no template literal named ${name}`);
  return m[1];
};

/**
 * The recorder installed on a stand-in for the page and its GL context: every GL call is logged, the painter's programs are registered with the
 * painter's own shader text, and one frame is recorded the way the painter draws it (box faces with colour, the faces' depth pass with the colour
 * mask off, then the lines). `capture()` then runs the bench's id passes against the logged context.
 */
function recorderOnFakeGl({ quadFragment = shaderText('QUAD_FRAGMENT') } = {}) {
  const log = [], P = {};
  for (const n of ['shaderSource', 'attachShader', 'useProgram', 'bindVertexArray', 'colorMask', 'clear', 'drawArraysInstanced']) P[n] = function (...a) { log.push([n, ...a]); };
  const names = ['window', 'WebGL2RenderingContext', 'HTMLCanvasElement', 'sessionStorage'], saved = names.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  Object.assign(globalThis, { window: { requestAnimationFrame: () => 0 }, WebGL2RenderingContext: { prototype: P }, HTMLCanvasElement: { prototype: { getContext() {} } }, sessionStorage: { getItem: () => null } });
  let dm;
  try { px.installGlRecorder(); dm = globalThis.window.__dmGl; } finally {
    for (const [k, d] of saved) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; }
  }
  let made = 0;
  const gl = new Proxy({ canvas: { clientWidth: 8 }, drawingBufferWidth: 8, drawingBufferHeight: 8 }, {
    get(t, name) {
      if (typeof name !== 'string' || name in t) return t[name];
      if (/^[A-Z0-9_]+$/.test(name)) return name;
      return (...a) => {
        log.push([name, ...a]);
        if (name.startsWith('create')) return { made: ++made, name };
        if (name === 'getParameter') return null;
        if (name === 'getShaderParameter') return true;
        if (name === 'getProgramParameter') return a[1] === 'ACTIVE_UNIFORMS' ? 0 : true;
        if (name === 'getVertexAttrib') return a[1] === 'VERTEX_ATTRIB_ARRAY_STRIDE' ? 48 : {};
        if (name === 'getVertexAttribOffset') return 0;
        if (name === 'getUniformLocation') return { uniform: a[1] };
        return undefined;
      };
    },
  });
  const quadProg = { name: 'painter quad' }, lineProg = { name: 'painter line' }, vao = { name: 'vao' };
  const shader = (text) => { const s = {}; P.shaderSource.call(gl, s, text); return s; };
  P.attachShader.call(gl, quadProg, shader(shaderText('QUAD_VERTEX'))); P.attachShader.call(gl, quadProg, shader(quadFragment));
  P.attachShader.call(gl, lineProg, shader(shaderText('LINE_VERTEX'))); P.attachShader.call(gl, lineProg, shader(shaderText('LINE_FRAGMENT')));
  P.clear.call(gl, 'COLOR_BUFFER_BIT');
  P.useProgram.call(gl, quadProg); P.bindVertexArray.call(gl, vao);
  P.drawArraysInstanced.call(gl, 'TRIANGLE_STRIP', 0, 4, 2);
  P.colorMask.call(gl, false, false, false, false);
  P.drawArraysInstanced.call(gl, 'TRIANGLE_STRIP', 0, 4, 2);
  P.colorMask.call(gl, true, true, true, true);
  P.useProgram.call(gl, lineProg);
  P.drawArraysInstanced.call(gl, 'TRIANGLE_STRIP', 0, 4, 3);
  log.length = 0;
  return { dm, log, quadProg, lineProg };
}

/** The draws of the log up to its first readPixels (the first id pass), each with the state it was issued in. */
function drawsOfFirstPass(log) {
  const end = log.findIndex((e) => e[0] === 'readPixels'), st = { test: false, mask: true, func: 'LESS', colour: true, prog: null, uDepthPass: null }, out = [];
  for (const [n, ...a] of log.slice(0, end < 0 ? log.length : end)) {
    if (n === 'enable' && a[0] === 'DEPTH_TEST') st.test = true;
    if (n === 'disable' && a[0] === 'DEPTH_TEST') st.test = false;
    if (n === 'depthMask') st.mask = a[0];
    if (n === 'depthFunc') st.func = a[0];
    if (n === 'colorMask') st.colour = a[0];
    if (n === 'useProgram') st.prog = a[0];
    if (n === 'uniform1f' && a[0]?.uniform === 'uDepthPass') st.uDepthPass = a[1];
    if (n === 'drawArraysInstanced') out.push({ ...st });
  }
  return out;
}

describe('the data model bench id pass follows the painter (Q-1118, drive 3, D3-1 and D3-2)', () => {
  it('D3-1: the id pass attaches to the painter\'s shaders as they stand, whatever its depth pass reads (nine groups were unmeasured)', () => {
    const { dm } = recorderOnFakeGl();
    assert.doesNotThrow(() => dm.capture(), 'the id pass could not attach to the painter\'s current shaders');
  });

  it('D3-1: the id pass does not read the depth pass\'s discard condition: a painter that decides depth another way still attaches', () => {
    const fs = shaderText('QUAD_FRAGMENT'), cond = 'vSolid < 0.5 || inside < 0.5';
    assert.ok(fs.includes(cond), 'premise: the painter\'s depth pass reads vSolid and inside');
    const { dm } = recorderOnFakeGl({ quadFragment: fs.replace(cond, 'c.a < 0.25') });
    assert.doesNotThrow(() => dm.capture(), 'a changed depth-pass condition stopped the id pass');
  });

  it('D3-1: a painter whose colour output the id pass cannot find stops the bench (a measurement not taken), never a guess', () => {
    const fs = shaderText('QUAD_FRAGMENT');
    const { dm } = recorderOnFakeGl({ quadFragment: fs.replace('o = c;', 'o = vec4(c.rgb, c.a);') });
    assert.throws(() => dm.capture(), /no longer has the anchor/, 'a quad output the patch does not know was patched anyway');
  });

  it('D3-2: the id pass is the picture: faces drawn in order without depth, then the painter\'s own depth pass, then the lines tested against it', () => {
    const { dm, log, quadProg, lineProg } = recorderOnFakeGl();
    dm.capture();
    const d = drawsOfFirstPass(log);
    assert.equal(d.length, 3, `the id pass drew ${d.length} draws of the frame's three`);
    assert.ok(d[0].prog !== quadProg && d[0].colour === true && d[0].test === false && d[0].mask === false,
      'the box faces were not drawn in painter order with no depth test and no depth write (a later face covers an earlier one)');
    assert.ok(d[1].prog === quadProg && d[1].colour === false && d[1].test === true && d[1].mask === true && d[1].func === 'LESS' && d[1].uDepthPass === 1,
      'the faces\' depth was not written by the painter\'s own depth pass (a face that writes no depth hid a line behind it)');
    assert.ok(d[2].prog !== lineProg && d[2].test === true && d[2].mask === false && d[2].func === 'LEQUAL',
      'the lines were not drawn in painter order, tested LEQUAL against the written depth, writing none');
  });

  /** A W x H grid of ids; `put` writes a rectangle. */
  const grid = (W, H) => { const a = new Int32Array(W * H); return { a, put: (x0, y0, x1, y1, id) => { for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) a[y * W + x] = id; } }; };
  const pointsOf = (dm, S, kind) => dm.sampleOf(S, 'seed', 10_000).filter((p) => p.kind === kind).map((p) => [Math.floor(p.x * S.ratio), Math.floor(p.y * S.ratio)]);

  it('D3-2: a box edge is sampled where the pixel and its 3x3 are one box, so the point is unambiguous and still beside the edge', () => {
    const { dm } = recorderOnFakeGl();
    assert.equal(typeof dm.sampleOf, 'function', 'the recorder exposes no sampleOf to judge');
    const W = 24, H = 24, A = grid(W, H), Lo = grid(W, H);
    A.put(0, 0, 11, H - 1, 5); A.put(12, 0, W - 1, H - 1, 6);
    const S = { A: A.a, Lo: Lo.a, W, H, ratio: 1, segs: new Map() }, xs = new Set(pointsOf(dm, S, 'boxEdge').map(([x]) => x));
    assert.ok(xs.has(10) && xs.has(13), `no point two pixels from the edge was sampled (${[...xs].sort((p, q) => p - q)})`);
    assert.ok(!xs.has(11) && !xs.has(12), `a pixel whose 3x3 holds two boxes was sampled: x ${[...xs].sort((p, q) => p - q)}`);
  });

  it('D3-2: open space is sampled only where its 3x3 is empty, never at the pixel beside a box', () => {
    const { dm } = recorderOnFakeGl();
    const W = 32, H = 24, A = grid(W, H), Lo = grid(W, H);
    A.put(12, 0, 12, H - 1, 9); Lo.put(12, 0, 12, H - 1, 9); A.put(15, 0, W - 1, H - 1, 5);
    const S = { A: A.a, Lo: Lo.a, W, H, ratio: 1, segs: new Map() }, xs = new Set(pointsOf(dm, S, 'open').map(([x]) => x));
    assert.ok(xs.size > 0 && xs.has(10), 'premise: open points beside the line were sampled');
    assert.ok(!xs.has(14), 'an open point one pixel from a box was sampled');
  });

  it('D3-2: a point on a line is sampled on the ribbon\'s centreline, never on its fringe where the pick and the pixel may differ by a pixel', () => {
    const { dm } = recorderOnFakeGl();
    const W = 40, H = 24, A = grid(W, H), Lo = grid(W, H), line = (1 << 20) | 1;
    A.put(0, 0, W - 1, H - 1, 5); A.put(0, 10, W - 1, 12, line); Lo.put(0, 10, W - 1, 12, line);
    const S = { A: A.a, Lo: Lo.a, W, H, ratio: 1, segs: new Map([['1:0', { ax: 0, ay: 11.5, bx: W, by: 11.5 }]]) };
    const rows = new Set(pointsOf(dm, S, 'lineOverBox').map(([, y]) => y));
    assert.deepEqual([...rows], [11], `the rows of a 3 px ribbon sampled: ${[...rows]}`);
  });

  it('D3-4: the colour row reads the frame with the pointer on the box: the id pass is taken again after the move, so the ring leaves out the lit lines it draws', () => {
    const src = readFileSync(new URL('../data-model-3d-bench.mjs', import.meta.url), 'utf8');
    const body = /async function litColours\([\s\S]*?\r?\n}\r?\n/.exec(src)?.[0] ?? '';
    const move = body.indexOf('mouse.move(f.h.canvas.left + box.atX'), again = body.indexOf('recaptureHovered(');
    assert.ok(move >= 0, 'premise: litColours moves the pointer onto the box');
    assert.ok(again > move, 'litColours reads the ring of a frame whose id pass was taken before the hover lit and widened the lines');
  });

  /**
   * D9-3 (drive 9): the hover rows moved the pointer from point to point and read the id pass taken at rest. With the pointer first on a box its joined
   * lines go lit (drawn last, layer 1), so the hook rightly named a lit line the rest id pass did not: the row judged the hook against another frame's
   * picture. It is a source check because the row needs a page: the id pass (a whole `drawnFrame`, which names the draws too: a lit line is another
   * draw than at rest) is taken again after each move, with the pointer where it is, and the point is read from that one.
   */
  it('D9-3: the hover rows take the id pass again after the pointer arrives at each point and read the point from that frame', () => {
    const src = readFileSync(new URL('../data-model-3d-bench.mjs', import.meta.url), 'utf8');
    const body = /async function hoverPoints\([\s\S]*?\r?\n}\r?\n/.exec(src)?.[0] ?? '';
    const loop = /for \(const p of pts\) \{([\s\S]*?)\r?\n  \}\r?\n/.exec(body)?.[1] ?? '';
    assert.ok(loop.length > 0, 'premise: hoverPoints loops over its points');
    const move = loop.indexOf('mouse.move('), again = loop.search(/drawnFrame\(page, \{ atRest: false \}\)/), read = loop.indexOf('__dmGl.at(');
    assert.ok(move >= 0 && read > move, 'premise: the row moves the pointer, then reads the id pass at the point');
    assert.ok(again > move && again < read, 'the row reads the point from an id pass taken before the pointer moved to it, or after it was read: the hook names what is drawn now, the picture what was drawn at rest');
    assert.ok(!/\bf\.nameOf\(/.test(loop), 'the row names the item on top by the rest frame\'s draws, which a lit line is not in');
    const frame = /async function drawnFrame\(page(?:, \{ atRest = true \} = \{\})?\) \{\r?\n([^\r\n]*)/.exec(src);
    assert.ok(frame && /atRest/.test(src.slice(src.indexOf('async function drawnFrame('), src.indexOf('async function drawnFrame(') + 400)), 'drawnFrame has no option to keep the pointer where it is');
    assert.ok(/if \(atRest\)[^\r\n]*mouse\.move\(1, 1\)/.test(src.slice(src.indexOf('async function drawnFrame('), src.indexOf('async function drawnFrame(') + 400)), 'drawnFrame moves the pointer away whatever the option says');
  });

  it('D3-4: the pixels read for a line are the line pixels of the frame, any lit line\'s, and the ring leaves out every line pixel', () => {
    const { dm } = recorderOnFakeGl();
    assert.equal(typeof dm.colourRing, 'function', 'the recorder exposes no colourRing');
    const W = 24, H = 24, A = grid(W, H), Lo = grid(W, H), lit = [240, 246, 252], ground = [13, 17, 23];
    A.put(0, 10, W - 1, 12, 7); Lo.put(0, 10, W - 1, 12, 7); A.put(0, 14, W - 1, 20, 8); Lo.put(0, 14, W - 1, 20, 8);
    const at = (dx, dy) => { const y = 11 + dy; return y >= 10 && y <= 12 || y >= 14 && y <= 20 ? lit : ground; };
    const r = dm.colourRing({ A: A.a, Lo: Lo.a, W }, 12, 11, 4, at);
    assert.ok(r.covered.length > 0 && r.covered.every((c) => c === lit), 'the line\'s own pixels were not read as covered');
    assert.ok(r.ring.length > 0 && r.ring.every((c) => c === ground), 'a lit line beside the ring was read as its surroundings');
  });

  /**
   * Q-1120 drive 6: the lit row's line pixel is the lit line as drawn, its colour over its casing (lit-line-contrast.spec.ts: "the line is composited
   * as the painter draws it: its colour at the lit opacity over its casing ... the ring is the face past the line's half width and its casing").
   * Drive 5 held Gate-10|Phase-9 at 2.33:1 on the pixel 25,36,48: a count plate drawn over the lit lines (no id pass draws the plates, so its pixels
   * were the line's), and on Phase-9|Question-2 the casing pixel 16,20,26 stood in for the line at 3.19:1 where the line itself read 2.50:1.
   */
  it('Q-1120 drive 6: the pixels read for a line leave out a lit line\'s casing and a count plate drawn over the line', () => {
    const { dm } = recorderOnFakeGl();
    const W = 24, H = 24, A = grid(W, H), Lo = grid(W, H), LC = grid(W, H), lit = [111, 176, 233], casing = [16, 20, 26], plate = [25, 36, 48], face = [106, 102, 81];
    const CORE = (5 << 20) | 8, CASE = (5 << 20) | 3, PLATE = (6 << 20) | 1;
    for (const g of [A, Lo, LC]) { g.put(0, 9, W - 1, 13, CASE); g.put(0, 10, W - 1, 12, CORE); }
    LC.put(12, 9, 14, 13, PLATE);
    const at = (dx, dy) => { const x = 12 + dx, y = 11 + dy; return x >= 12 && x <= 14 && y >= 9 && y <= 13 ? plate : y >= 10 && y <= 12 ? lit : y === 9 || y === 13 ? casing : face; };
    const r = dm.colourRing({ A: A.a, Lo: Lo.a, LC: LC.a, cased: new Set([CASE]), W }, 12, 11, 4, at);
    assert.ok(!r.covered.some((c) => c === plate), 'a pixel of a count plate drawn over the line was read as the line');
    assert.ok(!r.covered.some((c) => c === casing), 'a pixel of the line\'s casing was read as the line');
    assert.deepEqual(px.fullCoverPixel(r.covered, r.ring), lit, 'the line read is not the lit line as drawn');
  });

  it('D3-4: a failing colour row names its worst line and the two colours it compared, so the next drive reads the cause', () => {
    assert.equal(typeof px.worstLit, 'function', 'the pixel rules export no worstLit');
    assert.equal(px.worstLit([]), null);
    const w = px.worstLit([{ line: 'A|B', full: [240, 246, 252], ring: [13, 17, 23] }, { line: 'C|D', full: [120, 130, 140], ring: [110, 120, 130] }]);
    assert.equal(w.line, 'C|D');
    assert.ok(w.ratio < 1.2 && /C\|D/.test(px.worstLitText(w)) && /120,130,140/.test(px.worstLitText(w)) && /110,120,130/.test(px.worstLitText(w)), 'the worst line\'s text does not name the line and both colours');
  });
});

describe('the data model bench reads the canvas focus band and the text on the faces (Q-1118, lens B, L-I2)', () => {
  it('the band is probed outward from each edge of the drawn front face, at each offset, on the face\'s own corners', () => {
    assert.equal(typeof px.outwardProbes, 'function', 'the pixel rules export no outwardProbes');
    const p = px.outwardProbes([0, 0, 100, 0, 0, 50, 100, 50], [7, 13]);
    assert.deepEqual(p.top, [{ x: 50, y: -7 }, { x: 50, y: -13 }]);
    assert.deepEqual(p.bottom, [{ x: 50, y: 57 }, { x: 50, y: 63 }]);
    assert.deepEqual(p.left, [{ x: -7, y: 25 }, { x: -13, y: 25 }]);
    assert.deepEqual(p.right, [{ x: 107, y: 25 }, { x: 113, y: 25 }]);
  });

  it('the focus band row holds when a side was read and every side read is at least 3:1 against what lies beyond it', () => {
    assert.equal(px.FOCUS_BAND_CONTRAST, 3);
    assert.equal(px.bandHolds([]), false, 'no side read held');
    assert.equal(px.bandHolds([4.2, 2.9]), false, 'a side at 2.9:1 held');
    assert.equal(px.bandHolds([4.2, 3.0]), true);
  });

  /**
   * The ring and the casing as the painter draws them (scene-frame.ts BOX_BANDS.focus, focusCase; painter.ts): the accent over a casing in the page's
   * background at LIT_CASE_OPACITY, each pixel read over the ground beyond. The page background is dark, the ground a light grey (a thicket of grey
   * lines, Q-1118 drive 6, D6-2: the accent #ceff80 met it at 1.56:1 and the row failed although the casing was drawn).
   */
  const ACCENT = [206, 255, 128], PAGE_BG = [13, 17, 23], CASE_ALPHA = 0.85, LIGHT_GROUND = [190, 190, 190];
  const casingOver = (ground) => px.compositeOver(PAGE_BG, CASE_ALPHA, ground);
  /**
   * What the device pixels read across the focus band on one side of a box (R5-F2): the profile as the painter draws it, ground | casing | ring |
   * casing | ground by offset from the face's edge (CSS px, one device px at devicePixelRatio 1), seen through a pixel: each pixel is the area-weighted
   * blend of what it covers, 8-bit. `delta` is where the pixel grid falls: a face edge at x 100.6 puts a pixel boundary 0.6 px into every strip,
   * and a read of a point floors to the pixel holding it. `casing` false draws no casing (the ring meets the ground), a colour draws that casing.
   */
  function acrossBand(ground, { delta = 0, casing = true, groundIn = ground } = {}) {
    const at = px.FOCUS_RING_AT, ringEnd = at + px.FOCUS_RING_PX, c = px.FOCUS_CASE_PX;
    const strip = (g) => (casing === true ? casingOver(g) : casing === false ? g : casing);
    const profile = [[-1e3, at - c, groundIn], [at - c, at, strip(groundIn)], [at, ringEnd, ACCENT], [ringEnd, ringEnd + c, strip(ground)], [ringEnd + c, 1e3, ground]];
    const read = (s) => {
      const lo = s - delta, hi = lo + 1;
      return [0, 1, 2].map((k) => Math.round(profile.reduce((sum, [from, to, col]) => sum + Math.max(0, Math.min(hi, to) - Math.max(lo, from)) * col[k], 0)));
    };
    const p = px.focusProbes();
    return { ring: p.ring.map(read), ground, caseIn: p.caseIn.map(read), caseOut: p.caseOut.map(read) };
  }
  const drawnSide = (ground, delta = 0) => acrossBand(ground, { delta });

  it('the focus probes sit where the painter draws the casing alone and the ring, and every number comes from scene-frame.ts', () => {
    const src = readFileSync(new URL('../../client/src/app/pages/brain/data-model/scene-gl/scene-frame.ts', import.meta.url), 'utf8');
    const num = (name) => Number(new RegExp(`\\b${name} = (\\d+(?:\\.\\d+)?)`).exec(src)?.[1]);
    assert.equal(px.FOCUS_RING_AT, num('FOCUS_BAND_AT'), 'the bench puts the ring where scene-frame.ts does not');
    assert.equal(px.FOCUS_RING_PX, num('HEAVY_BAND_PX'), 'the bench gives the ring a width scene-frame.ts does not');
    assert.equal(px.FOCUS_CASE_PX, num('FOCUS_CASE_PX'), 'the bench gives the casing a reach scene-frame.ts does not');
    assert.match(src, /focus: \{ offset: FOCUS_BAND_AT, width: HEAVY_BAND_PX \}/, 'the focus ring is no longer FOCUS_BAND_AT wide HEAVY_BAND_PX');
    assert.match(src, /focusCase: \{ offset: FOCUS_BAND_AT - FOCUS_CASE_PX, width: HEAVY_BAND_PX \+ FOCUS_CASE_PX \+ FOCUS_CASE_PX \}/, 'the casing no longer reaches FOCUS_CASE_PX past the ring on each side');
    const looks = readFileSync(new URL('../../client/src/app/pages/brain/data-model/scene-gl/scene-looks.ts', import.meta.url), 'utf8');
    assert.equal(Number(/LIT_CASE_OPACITY = (\d+(?:\.\d+)?)/.exec(looks)?.[1]), CASE_ALPHA, 'the casing is drawn at another alpha than this test composites');
    const p = px.focusProbes();
    assert.deepEqual(p.caseIn, [3.5, 4.5, 5.5, 6.5], 'the inner casing is not read as the ground pixel before the 5 to 6 px strip and the three pixels across it');
    assert.deepEqual(p.ring, [6.5, 7.5], 'the ring pixels are not the two it fully covers');
    assert.deepEqual(p.caseOut, [7.5, 8.5, 9.5, 10.5], 'the outer casing is not read as the three pixels across the 8 to 9 px strip and the ground pixel after it');
    assert.ok(p.ground.every((g) => g > p.caseOut.at(-1) + 1), 'a ground probe lies inside the casing');
  });

  it('a ring that is 1.56:1 against a light ground holds by technique C40 when it sits on a casing in the page background at the drawn alpha, read on both sides of it', () => {
    assert.equal(typeof px.focusSideRead, 'function', 'the pixel rules export no focusSideRead');
    const side = drawnSide(LIGHT_GROUND), r = px.focusSideRead(side);
    assert.ok(px.contrastRatio(ACCENT, LIGHT_GROUND) < 3, 'the trigger is not a ring under 3:1 against the ground');
    assert.equal(r.by, 'casing');
    assert.ok(r.ground < 3 && r.casing >= 9, `ground ${r.ground}, casing ${r.casing}`);
    assert.equal(px.focusBandHolds([r]), true);
  });

  /**
   * R5-F2: the casing is one device px wide, so a face edge off the pixel grid puts no pixel wholly in it: at x 100.6 the pixel the old probe read
   * (the point 5.5 out, floored) was 0.6 casing and 0.4 ring, 3.8:1 against the ring, and a sound ring failed C40 by where the box sat. The casing's
   * colour is read through the pixels across the strip (the casing mixed with what lies each side of it), whatever the grid's phase.
   */
  it('a ring on its casing holds by technique C40 wherever the pixel grid falls, a face edge at x 100.6 included (R5-F2)', () => {
    for (let tenth = 0; tenth < 10; tenth++) {
      const delta = tenth / 10, r = px.focusSideRead(drawnSide(LIGHT_GROUND, delta));
      assert.equal(r.by, 'casing', `a sound ring failed with the pixel grid ${delta} px off the edge: ground ${r.ground}, casing ${r.casing}`);
      assert.ok(r.casing >= px.FOCUS_CASING_CONTRAST, `casing ${r.casing} at ${delta}`);
    }
    // the face edge at x 100.6 puts the pixel boundaries 0.4 px past each strip's start: the pixel read at 5.5 spans 5.4 to 6.4 out, 0.6 casing and 0.4 ring
    const trigger = drawnSide(LIGHT_GROUND, 0.1);
    assert.ok(px.contrastRatio(ACCENT, trigger.caseIn[2]) < px.FOCUS_CASING_CONTRAST / 2, 'the trigger is not a casing pixel that is a blend of casing and ring, under half the 9:1 it needs');
  });

  /**
   * Q-1120 drive 6: under the focused box's bottom side lay another box's face with text, so the colour beyond the outer casing changed from the
   * pixel beside the strip (130,138,146) to the one read after it (104,111,117). The strip's colour was solved against that far pixel and came out
   * light, 7.45:1 against the ring, where the casing the pixels show (about 39,47,48 on both sides of the ring) is 12:1. The pure colour beyond a
   * casing strip is the pixel beside it.
   */
  it('Q-1120 drive 6: a ring on its casing holds by technique C40 when the face beyond the casing changes colour a pixel past it, at every grid phase', () => {
    const drive6Bottom = { ring: [[206, 255, 128], [123, 152, 87]], ground: null, caseIn: [[106, 113, 122], [72, 79, 86], [112, 138, 82], [206, 255, 128]], caseOut: [[123, 152, 87], [84, 91, 98], [130, 138, 146], [104, 111, 117]] };
    const r6 = px.focusSideRead(drive6Bottom);
    assert.ok(r6.casing >= px.FOCUS_CASING_CONTRAST && r6.by === 'casing', `drive 6's bottom side read ${r6.casing}:1 against its casing`);
    const at = px.FOCUS_RING_AT, ringEnd = at + px.FOCUS_RING_PX, c = px.FOCUS_CASE_PX, near = [141, 150, 159], far = [60, 66, 72];
    const profile = [[-1e3, at - c, near], [at - c, at, casingOver(near)], [at, ringEnd, ACCENT], [ringEnd, ringEnd + c, casingOver(near)], [ringEnd + c, ringEnd + c + 2, near], [ringEnd + c + 2, 1e3, far]];
    for (let tenth = 0; tenth < 10; tenth++) {
      const delta = tenth / 10, read = (s) => [0, 1, 2].map((k) => Math.round(profile.reduce((sum, [from, to, col]) => sum + Math.max(0, Math.min(s - delta + 1, to) - Math.max(s - delta, from)) * col[k], 0)));
      const p = px.focusProbes(), r = px.focusSideRead({ ring: p.ring.map(read), ground: null, caseIn: p.caseIn.map(read), caseOut: p.caseOut.map(read) });
      assert.equal(r.by, 'casing', `a sound ring failed with the face beyond its casing changing a pixel out, grid phase ${delta}: casing ${r.casing}`);
    }
  });

  it('a ring over the ground with no casing between fails at every grid phase, at the 1.56:1 it has against the ground', () => {
    for (let tenth = 0; tenth < 10; tenth++) {
      const r = px.focusSideRead(acrossBand(LIGHT_GROUND, { delta: tenth / 10, casing: false }));
      assert.equal(r.by, null, `a ring with no casing held at grid phase ${tenth / 10}: ground ${r.ground}, casing ${r.casing}`);
      assert.ok(r.ground < 3 && r.casing < 3, `ground ${r.ground}, casing ${r.casing}`);
      assert.equal(px.focusBandHolds([r]), false);
    }
  });

  /**
   * D9-2 (drive 9): a casing that equals the ground (the page background over the page background) leaves the pixel before it pure, so "the casing is the
   * ground, the strip's share of the next pixel is f" and "the casing is that next pixel, f is 0" fit the three pixels alike; the solve took the second
   * and read the ring blend as the casing (yflows' right side, (195,242,122): 1.12:1 though the casing was drawn and the ring read 16:1 against it).
   * The pixels are drive 9's, read on the GPU at c0b230255; the ground is not read (a line lies there) so only the casing can hold the side.
   */
  const BG = [13, 17, 23], RING_BLEND = [195, 242, 122], BLEND_ROUNDED = [206, 255, 128];
  it('D9-2: a casing equal to the ground holds by technique C40 and is solved as the ground, not as the ring blend beside it', () => {
    const yflowsRight = { ring: [RING_BLEND, BLEND_ROUNDED], ground: null, caseIn: [BG, BG, BG, RING_BLEND], caseOut: [BLEND_ROUNDED, [24, 30, 29], BG, BG] };
    const r = px.focusSideRead(yflowsRight);
    assert.ok(r.casing >= px.FOCUS_CASING_CONTRAST, `the ring against its casing read ${r.casing}:1 (the casing is the ground, (13,17,23)); drive 8 read 1.12`);
    assert.equal(r.by, 'casing');
    const solved = px.casingColour(BG, [BG, BG, RING_BLEND], BLEND_ROUNDED, BG);
    assert.ok(solved.every((v, k) => Math.abs(v - BG[k]) < 2), `the casing was solved as ${solved.map(Math.round)}, the ring blend beside it, not the ground ${BG}`);
    // bench-dm-120's left side: the same pixels with the strip's share half a pixel in
    const left = px.focusSideRead({ ring: [[206, 255, 128], [148, 184, 97]], ground: null, caseIn: [BG, BG, [71, 88, 54], [206, 255, 128]], caseOut: [[148, 184, 97], BG, BG, BG] });
    assert.ok(left.casing >= px.FOCUS_CASING_CONTRAST && left.by === 'casing', `the left side read ${left.casing}:1 (drive 9 read 1.96)`);
  });

  it('D9-2: a side with no ring and no casing visible, as drive 9 read bench-dm-120\'s top and right under the lines, still fails', () => {
    const top = { ring: [[65, 72, 77], [73, 85, 73]], ground: null, caseIn: [[33, 37, 43], [48, 52, 59], [50, 55, 62], [65, 72, 77]], caseOut: [[73, 85, 73], [55, 65, 53], [45, 50, 54], [67, 66, 58]] };
    const right = { ring: [[43, 48, 55], [57, 63, 69]], ground: null, caseIn: [[43, 48, 55], [28, 33, 39], [29, 33, 39], [43, 48, 55]], caseOut: [[57, 63, 69], [76, 82, 90], [118, 126, 135], [137, 144, 152]] };
    for (const [name, side] of [['top', top], ['right', right]]) {
      const r = px.focusSideRead(side);
      assert.equal(r.by, null, `${name}: a ring covered by lines held (casing ${r.casing})`);
      assert.ok(r.casing < 3, `${name}: casing ${r.casing}`);
    }
  });

  it('D9-2: a casing equal to the ground is no casing drawn when the ground is light: the ring against it is the ring against the ground, and fails', () => {
    for (let tenth = 0; tenth < 10; tenth++) {
      const r = px.focusSideRead({ ...acrossBand(LIGHT_GROUND, { delta: tenth / 10, casing: false }), ground: null });
      assert.equal(r.by, null, `a ring with no casing held with no ground read, grid ${tenth / 10}: casing ${r.casing}`);
      assert.ok(r.casing < 3, `casing ${r.casing}`);
    }
  });

  it('a ring and a casing under 9:1 apart fail, and so does a casing read on one side of the ring only', () => {
    const grey = [120, 120, 120];
    for (const delta of [0, 0.6]) {
      const r = px.focusSideRead(acrossBand(LIGHT_GROUND, { delta, casing: grey }));
      assert.ok(r.casing > 3 && r.casing < 9, `the trigger is not a casing between 3:1 and 9:1 from the ring (grid ${delta}): ${r.casing}`);
      assert.equal(r.by, null);
      assert.equal(px.focusBandHolds([r]), false);
    }
    const one = px.focusSideRead({ ...drawnSide(LIGHT_GROUND), caseOut: null });
    assert.equal(one.casing, null, 'a casing read on one side only gave a ratio');
    assert.equal(one.by, null);
    assert.equal(px.focusBandHolds([one]), false, 'a side whose outer casing pixel was not read held');
  });

  it('a ring that stands out 3:1 from the ground holds by the ground, a side whose ground was not read can hold by the casing, and a row needs every side', () => {
    const dark = px.focusSideRead(drawnSide(PAGE_BG));
    assert.equal(dark.by, 'ground');
    const noGround = px.focusSideRead({ ...drawnSide(LIGHT_GROUND), ground: null });
    assert.equal(noGround.by, 'casing');
    assert.equal(noGround.ground, null);
    const bad = px.focusSideRead(acrossBand(LIGHT_GROUND, { casing: false }));
    assert.equal(px.focusBandHolds([dark, noGround]), true);
    assert.equal(px.focusBandHolds([dark, bad]), false, 'one side that fails held the row');
    assert.equal(px.focusBandHolds([]), false, 'no side read held');
    assert.equal(px.focusSideRead({ ring: [], ground: PAGE_BG, caseIn: null, caseOut: null }), null, 'a side with no ring pixel read answered a reading');
    assert.equal(px.focusSideRead({ ...drawnSide(LIGHT_GROUND), caseIn: [null, ...drawnSide(LIGHT_GROUND).caseIn.slice(1)] }).casing, null, 'a casing with a pixel of it not read gave a ratio');
  });

  it('the focus band row text names which reading held and the lowest ratio of each', () => {
    const a = px.focusSideRead(drawnSide(LIGHT_GROUND)), b = px.focusSideRead({ ...drawnSide(PAGE_BG), ring: [ACCENT] });
    const text = px.focusBandText([a, b]);
    assert.match(text, /1 by ring against casing/);
    assert.match(text, /1 by ring against ground/);
    assert.match(text, new RegExp(`lowest ring against ground ${Math.min(a.ground, b.ground).toFixed(2)}:1`));
    assert.match(text, new RegExp(`lowest ring against casing ${Math.min(a.casing, b.casing).toFixed(2)}:1`));
    assert.equal(px.focusBandText([]), 'no side read');
  });

  it('name, row and muted text on a face are tokens drawn at the face\'s opacity over the ground, against the face drawn the same way', () => {
    assert.equal(px.TEXT_CONTRAST, 4.5);
    assert.deepEqual(px.compositeOver([200, 100, 0], 0.5, [0, 100, 200]), [100, 100, 100]);
    const ground = [13, 17, 23], fill = [40, 60, 90, 0.5], tokens = { primary: [230, 237, 243], secondary: [201, 209, 217], muted: [139, 148, 158] };
    const full = px.faceTextRatios({ ground, fill, opacity: 1, tokens });
    assert.ok(full.name > 4.5 && full.row > 4.5 && full.muted > 4.5, `at full opacity: ${JSON.stringify(full)}`);
    assert.equal(px.faceTextHolds(full), true);
    const floor = px.faceTextRatios({ ground, fill, opacity: 0.1, tokens });
    assert.ok(floor.name < 1.3 && floor.muted < 1.3, `a face at the opacity floor reads near 1:1, which is its design: ${JSON.stringify(floor)}`);
    assert.equal(px.faceTextHolds(floor), false, 'text at 1.1:1 held 4.5:1');
    assert.equal(px.faceTextHolds({ name: 7, row: 6, muted: 4.4 }), false, 'muted text at 4.4:1 held');
    assert.equal(px.faceTextHolds(null), false, 'no face read held');
  });

  it('a CSS colour token is read as rgb, from hex and from rgb(), and anything else is a colour not read', () => {
    assert.equal(typeof px.parseCssColour, 'function', 'the pixel rules export no parseCssColour');
    assert.deepEqual(px.parseCssColour(' #e6edf3 '), [230, 237, 243]);
    assert.deepEqual(px.parseCssColour('#fff'), [255, 255, 255]);
    assert.deepEqual(px.parseCssColour('rgb(139, 148, 158)'), [139, 148, 158]);
    assert.equal(px.parseCssColour('var(--x)'), null);
    assert.equal(px.parseCssColour(''), null);
  });

  it('the bench has a row for the focus band and one for the text on the faces, each judged by those rules', () => {
    const src = readFileSync(new URL('../data-model-3d-bench.mjs', import.meta.url), 'utf8');
    assert.match(src, /async function focusBand\(/, 'the bench has no focus band probe');
    assert.match(src, /focusBandHolds\(/, 'the focus band row is not judged by focusBandHolds (ring against ground, or technique C40)');
    assert.match(src, /focusSideRead\(/, 'the focus band row reads no side by focusSideRead');
    assert.match(src, /focusProbes\(\)/, 'the focus band row takes its probe offsets from focusProbes, not from numbers of its own');
    assert.match(src, /async function faceText\(/, 'the bench has no face text probe');
    assert.match(src, /faceTextHolds\(/, 'the face text row is not judged by faceTextHolds');
    const lit = src.search(/await litColours\(page/);
    assert.ok(lit >= 0, 'the bench never reads the lit colours of a page');
    assert.match(enclosingBlockFrom(src, lit, 'the block the lit colours are read in'), /focusBand\(page/, 'the focus band probe does not run on the page that keeps the drawing buffer');
  });
});

/**
 * Drive 4 of Q-1118 (882b3e139, Chromium and Edge on the host GPU): three rows that read nothing because of the bench, not the scene. Each case is
 * the trigger that made the row measure the wrong thing.
 */
describe('the data model bench rows measure what they name (Q-1118, drive 4)', () => {
  /** Comments stripped, so a name in a docblock neither passes nor fails the rule. */
  const code = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

  it('D4-1: every app-* element the bench selects is a selector some component of the client declares', () => {
    const declared = new Set(readTrackedSources('client/src/app', { specs: false, floor: 100 })
      .flatMap(({ text }) => [...text.matchAll(/\bselector:\s*'([^']+)'/g)].flatMap((m) => m[1].split(',').map((s) => s.trim()))));
    assert.ok(declared.has('app-scene-3d'), 'the scan of client/src/app found no app-scene-3d selector: the scan is broken');
    const src = code(readFileSync(new URL('../data-model-3d-bench.mjs', import.meta.url), 'utf8'));
    const named = [...new Set([...src.matchAll(/(['"`])((?:(?!\1).)*)\1/g)].flatMap((m) => [...m[2].matchAll(/\bapp-[a-z0-9-]+/g)].map((x) => x[0])))];
    assert.ok(named.includes('app-scene-3d'), 'the bench names no app-scene-3d in a selector: the scan of the bench is broken');
    const unknown = named.filter((n) => !declared.has(n));
    assert.deepEqual(unknown, [], `the bench selects ${unknown.join(', ')}, which no client component declares (the focus band row found no list item: it selected app-sr-list, the list is app-data-model-sr-list)`);
  });

  it('D4-2: a drawn box is named by the front face the hook says it drew, not by the projection of its middle, which a near box carries off its front', () => {
    // a box close to the eye and off the view's axis: its middle projects 150 px from the front face drawn (the perspective scale differs by depth)
    const near = [{ id: 'Gate', depth: 500, sx: 392, sy: 139, face: { x: 182, y: 109, w: 120, h: 60 } }];
    const drawn = [{ cx: 242, cy: 139, w: 120, h: 60 }];
    assert.deepEqual(px.nameBoxGroups(near, drawn), ['Gate'], 'a box whose middle lies outside its drawn front was not named by the front');
    // two boxes whose middles lie each inside the other's front: the middle names them crossed, the faces name them right
    const crossed = [
      { id: 'A', depth: -10, sx: 262, sy: 100, face: { x: 140, y: 70, w: 120, h: 60 } },
      { id: 'B', depth: 10, sx: 200, sy: 100, face: { x: 200, y: 70, w: 120, h: 60 } },
    ];
    const fronts = [{ cx: 200, cy: 100, w: 120, h: 60 }, { cx: 260, cy: 100, w: 120, h: 60 }];
    assert.deepEqual(px.nameBoxGroups(crossed, fronts), ['A', 'B'], 'one box took the name of the one drawn where its middle projects');
    // a front no face stands for is a measurement not taken, never the nearest guess
    assert.throws(() => px.nameBoxGroups(near, [{ cx: 600, cy: 400, w: 120, h: 60 }]), Unmeasured, 'a front far from every face was named anyway');
    assert.throws(() => px.nameBoxGroups(near, [drawn[0], drawn[0]]), Unmeasured, 'one face named two drawn boxes');
    // a box the hook gives no face (not in the frame) is judged as before, by its middle
    assert.deepEqual(px.nameBoxGroups([{ id: 'X', depth: 0, sx: 100, sy: 100, face: { x: 0, y: 0, w: 0, h: 0 } }], [{ cx: 101, cy: 99, w: 120, h: 60 }]), ['X']);
  });

  it('D4-2: the bench reads each box\'s face from the hook, so the names can use it', () => {
    const src = code(readFileSync(new URL('../data-model-3d-bench.mjs', import.meta.url), 'utf8'));
    assert.match(src, /faceX/, 'hookRead reads no faceX: nameBoxGroups gets no face');
    assert.match(src, /faceW/, 'hookRead reads no faceW: nameBoxGroups gets no face');
  });

  it('D4-4: a count read mid-motion is the one taken 260 ms after the press, and a late read is a measurement not taken', () => {
    assert.equal(typeof px.midMotionCounts, 'function', 'the pixel rules export no midMotionCounts');
    const counts = { moving: 31, undrawn: 0, shown: 31 };
    assert.deepEqual(px.midMotionCounts(counts, 262, 700), counts);
    // the bench clicked through a wait for the hook to list the selection, which the scene writes once its boxes have landed (D8): "260 ms" was 260 ms after the move ended
    assert.throws(() => px.midMotionCounts({ moving: 0, undrawn: 0, shown: 31 }, 960, 700), Unmeasured, 'a read after the move had ended was judged');
    assert.throws(() => px.midMotionCounts(counts, 120, 700), Unmeasured, 'a read before the sample time was judged');
    assert.throws(() => px.midMotionCounts(counts, 262, 200), Unmeasured, 'a sample time past the move\'s own duration was judged');
    assert.equal(px.midMotionCounts(null, 262, 700), null, 'counts not read were turned into a number');
  });

  it('D4-4: the pick and Escape rows time their sample from the press on the page\'s clock, never from a click that waits for the hook', () => {
    const src = code(readFileSync(new URL('../data-model-3d-bench.mjs', import.meta.url), 'utf8'));
    const body = /async function focusAndMotion\([\s\S]*?\n}\r?\n/.exec(src)?.[0] ?? '';
    assert.ok(body.length > 200, 'focusAndMotion was not found in the bench');
    assert.doesNotMatch(body, /\bclickBox\(/, 'focusAndMotion clicks through clickBox, which returns only once the hook lists the selection (after the move)');
    assert.doesNotMatch(body, /\bwait\(260\)/, 'focusAndMotion samples a fixed wait after the click returned');
    assert.match(body, /countsAfterPress\(/, 'focusAndMotion does not read its counts through the press clock');
  });
});

/**
 * A press is judged by the selection it made, however long the page takes to show it (Q-1061 diagnosis). The measured defect: on the 120-type
 * space the hook lists a press as selected only once the scene stands still and every box has been asked of the pick; idle that took 1.7 to 2.2 s,
 * and the wait for it ran 3.3 to 9.0 s while the page was busy. The bench gave a press 5 s, so on a slower machine a press that did select its box
 * was counted a miss and undone, and the bench stopped with "only 1 of 5 boxes could be picked".
 */
describe('the data model bench counts a press that selected its box, however late the hook shows it', () => {
  /** The longest press-to-shown wait the diagnosis measured on an idle machine, ms. */
  const MEASURED_SLOWEST_SHOWN_MS = 9010;
  /**
   * A page as pageDriver sees it after a press on the canvas: the hook shows `selected` `shownAfter` ms after the press. Its wait answers as the
   * browser's would: shown within the caller's timeout, else a timeout error. Each wait's options are logged.
   */
  const pressedPage = ({ shownAfter, selected }) => {
    const waits = [];
    let reads = 0;
    return {
      waits,
      evaluate: async () => (reads++ === 0 ? 'canvas' : selected),
      waitForFunction: async (_fn, _arg, opts) => {
        waits.push(opts);
        if (shownAfter > opts.timeout) throw new Error(`Timeout ${opts.timeout}ms exceeded.`);
      },
    };
  };

  it('a press whose selection shows after the slowest measured wait is the box, not a miss', async () => {
    const page = pressedPage({ shownAfter: MEASURED_SLOWEST_SHOWN_MS, selected: ['Assignment-10'] });
    assert.equal(await pageDriver(page).pressedOn('Assignment-10'), 'Assignment-10',
      `a press that selected Assignment-10 ${MEASURED_SLOWEST_SHOWN_MS} ms later was counted a miss`);
  });

  it('a press that shows no selection at all is still a miss, and the miss names how long the bench waited for it', async () => {
    const page = pressedPage({ shownAfter: Number.POSITIVE_INFINITY, selected: [] });
    const on = await pageDriver(page).pressedOn('Assignment-10');
    assert.match(on, /^the canvas, with no box selected/, `a press that selected nothing was not a miss: ${on}`);
    assert.ok(on.includes(`within ${page.waits[0].timeout} ms`), `the miss does not name the wait it gave the hook: ${on}`);
  });

  it('the wait does not ask the page each frame, on a page whose frames are already busy', async () => {
    const page = pressedPage({ shownAfter: 0, selected: ['Assignment-10'] });
    await pageDriver(page).pressedOn('Assignment-10');
    assert.equal(page.waits.length, 1);
    assert.notEqual(page.waits[0].polling, 'raf', 'the press wait polls on every animation frame');
  });
});
