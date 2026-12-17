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
import { MOTION_REFUSAL, pickOnTop, picksHold, pencilsHold, requireReducedMotion, typeBoxesHold } from '../data-model-3d-bench.mjs';
import { Unmeasured, reuseOf } from '../_shared/bench-browser.mjs';
import * as px from './_data-model-bench-pixels.mjs';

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

  it('a hit row fails on one wrong point and on no point judged', () => {
    assert.equal(px.hitsHold({ right: 0, wrong: 0 }), false, 'no point judged held');
    assert.equal(px.hitsHold({ right: 40, wrong: 1 }), false, 'one wrong hit held');
    assert.equal(px.hitsHold({ right: 40, wrong: 0 }), true);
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
