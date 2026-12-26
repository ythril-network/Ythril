#!/usr/bin/env node
/**
 * The Data model tab's browser bench (bundle-432, Q-1061 and Q-1109): orbit frame rate and pick time against their budgets, and every check of
 * the green-lit mockup that only a browser can make, each a named row with its measured value.
 *
 * ## Why this cannot run on CI
 *
 * Frame rate, pick time, layout, hit tests and computed colour need a browser on real hardware, and CI has no browser. The client specs hold the
 * rules a spec can hold: the scene writes its settled mark once per pick (scene-3d.marks.spec.ts), the camera keys and bounds (camera.spec.ts),
 * the routes' shapes (orthogonal-router.spec.ts) and the mockup checks ported to jsdom (scene-3d.ported.spec.ts). This measures the rest, and its
 * table goes into the pull request that changes the tab. It is named a bench, not a spec, as testing/graph-cloud-bench.mjs is: a tracked
 * `.spec.mjs` that no CI job runs is refused by scripts/unrun-tests.mjs.
 *
 * ## The budgets (design-1061, Q-1061)
 *
 * - orbit: a median of at least 50 frames a second at 1280x900, with nothing selected and with a box selected;
 * - pick: from the pointer press on a box to the scene's settled mark, a median of at most 450 ms over 5 picks, each of a different box, with
 *   the page preferring reduced motion.
 * Both are measured on two spaces: `bench-dm-yflows` (the y-flows types and joins, client/src/app/core/diagram-layout/yflows-model.fixture.json)
 * and `bench-dm-120` (120 types, 2,400 records, 1.6 edges a record, testing/_shared/synthetic-graph-seed.mjs); a row holds each space's
 * type boxes drawn to its number of types.
 * - opening (Q-1121): on `bench-dm-2000` (2,000 types), no task of the page over 200 ms from the navigation to `data-model:model-shown`, the mark
 *   the scene writes with its first picture. The time until then is reported.
 *
 * ## Why picks are timed under reduced motion
 *
 * With motion on, the settled mark waits for the boxes' move to the focus plane (FOCUS_MS, look-defaults.ts), so a pick's time is that fixed animation
 * plus the scene's work and can never meet the pick budget, which is shorter: the bench exited 1 on every run (review-1061 finding 1). Under reduced motion the
 * boxes land at once, and the time is the scene's own work. The bench emulates reduced motion before it opens the tab for the budgets, and
 * every timed pick first asks the page; a page that does not prefer reduced motion is refused (exit 2, MOTION_REFUSAL), never timed. The
 * mockup's rows that check the pick and Escape are animated run after it, with motion on again.
 *
 * ## How it measures
 *
 * The scene writes the W3C User Timing mark `data-model:selection-settled` when a new selection's boxes have arrived on the focus plane
 * (client/src/app/pages/brain/data-model/data-model-marks.ts). The bench clears it before each pick, records the pointer press in the page, and
 * waits at most PICK_LIMIT_MS for the mark: a pick that writes none is not measured (exit 2), never a slow pass.
 * testing/standalone/the-data-model-bench-reads-the-mark-the-scene-writes.test.js holds the name below equal to the scene's.
 * Orbit: a left drag across the scene for 5 s while the page counts animation frames; the median of the 1 s windows.
 * Routing steps (Q-1115): with motion on, one pick on each space is watched until its routing ends; the scene writes `data-model:route-step` for
 * each step drawn that changes the lines and `data-model:route-progress` in each frame in which the router went on, new state or not. The bench
 * reports the time to the first step and the gaps between steps drawn, and holds two things: the longest gap between two progress marks to one
 * second (progress seen each second or less) and the longest frame up to the last routing mark to 200 ms.
 *
 * The mockup's browser-only checks (E:/TMP/Ythril/scratch/b432/sweep/return-1109.md, port cases 1-12, 14, 16-23; case 13, the right click, and
 * the relationship and field search hits are dropped by the owner) follow as rows. A row with an expected value is held (`held` or `FAILED`); a
 * row whose threshold the mockup set on its own sliders, not the shipped look, is `reported` until one is chosen.
 *
 * ## Reading a scene drawn on one WebGL2 canvas (Q-1118, C6, D8, V8, V10, V11)
 *
 * The scene draws its boxes, lines and counts on one canvas, so there is no page element per box or line to read. Before the app loads, the
 * bench's init script (testing/standalone/_data-model-bench-pixels.mjs, `installGlRecorder`) sets the page global `ythrilSceneHook`, so the
 * scene renders its display:none hook list (one `li[data-box]` per box and `li[data-line]` per line, written from the scene's snapshot), and
 * records each frame's draws. The hook says what the scene believes it drew; what was drawn and what a pointer hits are judged from the
 * rendered pixels: an id pass replays the last frame from the page's own GPU buffers and shaders with each instance's id as its colour, so the
 * id at a pixel is the item drawn nearest the viewer there. The type-box row counts boxes the GPU drew; the line-end rows measure the ends the
 * GPU drew against the front faces the GPU drew; the hover rows move the pointer to points taken from the id pass and judge what the hook
 * then names hovered against the item on top at that pixel, never against the pick's own geometry (mockup round 4 passed every point that way
 * while lines behind a box took the hover); the colour row reads the canvas (its drawing buffer kept) round a hovered box's lines. Speed rows
 * add the page's script ms per frame in its animation-frame callbacks while orbiting; the help-mode fold rows hold the canvas to the folded
 * scene at 900 and 700 px high. The tab opens on the whole model, where no layout can draw
 * 120 names readable, so Q-1120's readability rows are read where a reader zooms to: from the opening view (Home pressed, so an earlier row's
 * camera is not the start) the bench presses `+` one step at a time (1.15x, camera.ts KEY_ZOOM_STEP) until the smallest drawn name of the boxes
 * on screen (the hook's data-name-h, drawn boxes only, the part of each face inside the view) is at least 7 px high (`zoomStepDecision`), with no
 * step count of its own: a step that leaves the hook's data-zoom as it was at the scene's bound (look-defaults.ts ZOOM_MAX) means the bound is
 * reached, and a walk that ends there without a 7 px name fails the name row; a step that leaves it under the bound (the + dropped, as when focus
 * is in a field) is unmeasured and fails both rows. At the view the walk ends on, the worst overlap of two front faces on screen is held to 25 %, on both
 * spaces, and the steps taken and the final zoom are reported.
 * testing/standalone/the-data-model-bench-reads-the-mark-the-scene-writes.test.js holds every hook attribute the bench reads to one the scene
 * writes; testing/standalone/the-data-model-bench-rows-can-fail.test.js holds a trigger case for each row's rule.
 *
 * ## Running it
 *
 * 1. Boot a scratch instance built from the checkout under test, never the owner's own (`/verify` describes one). The bench refuses a base that
 *    is not loopback, and port 3210, unless BENCH_ALLOW_INSTANCE names that exact base.
 * 2. `npm run build:client` first, so the server serves the bundle under test.
 * 3. Put an admin token in a file outside the checkout and name it in BENCH_TOKEN_FILE.
 * 4. `BENCH_BASE=http://127.0.0.1:3270 BENCH_TOKEN_FILE=<file> BENCH_PROFILE_ROOT=<a scratch folder> node testing/data-model-3d-bench.mjs`
 *    It seeds its spaces once (suppressed embeddings, the bulk door), reuses them when their record and type counts match, seeds one again
 *    whose records match but types do not, and refuses one whose record count does not. BENCH_OUT=<file> also writes the table as JSON.
 *
 * Needs `playwright` available and Edge installed (`channel: 'msedge'`), as testing/graph-cloud-bench.mjs does.
 *
 * Exit 0: every budget met and every check held. 1: a budget missed or a check failed, named in the table. 2: a measurement could not be taken
 * (a mark that never came, a refused seed, an unsafe base), named on stderr; never a pass.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { BULK_BATCH, SYNTHETIC_LABELS, seedSyntheticGraph, syntheticTypeNames } from './_shared/synthetic-graph-seed.mjs';
import { unsafeBase } from './_shared/scratch-base.mjs';
import { Unmeasured, benchApi, browser as openBrowser, median, orbitFps as sharedOrbitFps } from './_shared/bench-browser.mjs';
import {
  CPU_FRAME_MS, HOVER_JUDGED_MIN, LINE_END_PX, LIT_CONTRAST, MID_MOTION_MS, boxesMovingHold, contrastRatio, cpuFrameRow, flyingThroughHold, foldRefitHolds, fullCoverPixel, hitsHold, hoverJudge, hoverRowText,
  installGlRecorder, litContrastHolds, lineEndsHold, midMotionCounts, motionCountsOf, nameBoxGroups, nameLineRuns, offOutline, oneCanvasHolds, pointReachesScene, typeBoxesDrawn,
  NAME_MIN_PX, OPEN_COVER_MAX, openingRowsOf, zoomNameHolds, zoomOverlapHolds, zoomStepDecision, zoomWalkNote,
  FOCUS_BAND_CONTRAST, FOCUS_CASING_CONTRAST, TEXT_CONTRAST, faceTextHolds, faceTextRatios, focusBandHolds, focusBandText, focusProbes, focusSideRead, outwardProbes, parseCssColour,
  worstLit, worstLitText,
} from './standalone/_data-model-bench-pixels.mjs';

/** The marks the scene writes, spelled as data-model-marks.ts spells them: a pick settled (its boxes landed, its first step drawn), and each routing step drawn. */
const SETTLED_MARK = 'data-model:selection-settled';
const STEP_MARK = 'data-model:route-step';
/** The routing's progress: written in each frame in which the router went on, with a new state to draw or not. */
const PROGRESS_MARK = 'data-model:route-progress';
/** The mounted scene's first picture is drawn: the end of a large space's opening (Q-1121). */
const SHOWN_MARK = 'data-model:model-shown';
/** How long the 2,000-type space may take to be shown before the bench gives up on it: its places are found in minutes on a slow machine, ms. */
const SHOWN_LIMIT_MS = 600_000;
/** How long a page may take to mount the scene of a space that is placed as it opens, ms. */
const MOUNT_LIMIT_MS = 30_000;
/** How long a pick's routing may run before the bench stops watching its steps (the 120-type pick took up to 29 s before Q-1113 to Q-1115), ms. */
const ROUTING_LIMIT_MS = 60_000;

const BUDGET = { orbitFps: 50, pickMs: 450, progressGapMs: 1000, frameMs: 200 };
const VIEW = { width: 1280, height: 900 };
const SPACES = { yflows: 'bench-dm-yflows', t120: 'bench-dm-120' };
/** The y-flows-shaped space: this many records of each type, and this many facts linked to its first types (so the Memories box is drawn). */
const PER_TYPE = 3, FACTS = 4;
/** The 120-type space. */
const T120 = { types: 120, records: 2400 };
/** The 2,000-type space, which only the opening rows read (Q-1121): its places are found off the page's thread. */
const T2000 = { space: 'bench-dm-2000', types: 2000, records: 8000 };

const ORBIT_MS = 5_000;
const PICK_SAMPLES = 5;
/** How long a pick may take to write its mark before the bench gives up on it, ms. */
const PICK_LIMIT_MS = 5_000;
/** The scene's own move times (look-defaults.ts: OPEN_MS, HOME_MS, FOCUS_MS) and a margin, so a read after a move reads where it ended, ms. */
const OPEN_MS = 1200, HOME_MS = 400, FOCUS_MS = 700, SETTLE_MARGIN_MS = 300;
/** The mockup's sizes for the page-fits case. */
const FIT_SIZES = [[1280, 900], [1600, 1000], [1100, 700]];
/** The window heights the help-mode fold is measured at (V11), at VIEW's width. */
const FOLD_HEIGHTS = [900, 700];
const WHEEL_NOTCH = 100;

/**
 * The page must prefer reduced motion before a pick is timed (review-1061 finding 1). With motion on, the settled mark waits for the boxes'
 * FOCUS_MS move, so a pick's time measures a fixed animation, never the scene's own work, and no pick can meet its budget.
 */
export const MOTION_REFUSAL = 'the page does not prefer reduced motion, so a timed pick would wait for the boxes\' move and measure the animation, not the scene: picks are timed only under reduced motion';

/** Throws (exit 2) with MOTION_REFUSAL unless the page's `matchMedia('(prefers-reduced-motion: reduce)').matches` is true. */
export function requireReducedMotion(matches) {
  if (matches !== true) throw new Unmeasured(MOTION_REFUSAL);
}

/**
 * The page must render no hook before routing is timed (Q-1118 drive 2, D2-6). The hook is a display:none list of every box and line, rebuilt
 * while a route plays (a frame's lines are the one thing it is written for in motion, scene-3d.component.ts `hookRows`): on 120 types that is 2,800
 * list items and a point lookup for each, 14 to 24 times in one pick, in the page's own frames. A reader's page has none of it, so a frame timed
 * with it measures the bench; the orbit rows are timed with the hook off for the same reason (`openTabWithoutHook`).
 */
export const HOOK_REFUSAL = 'the page renders the scene\'s test hook, so a timed routing would measure the hook\'s upkeep (thousands of list items rewritten in the page\'s own frames), not the scene: routing is timed only with the hook off';

/** Throws (exit 2) with HOOK_REFUSAL unless `rendered` (is a `.scene-hook` in the page) is false. */
export function requireHookOff(rendered) {
  if (rendered !== false) throw new Unmeasured(HOOK_REFUSAL);
}

/** The picks row holds when `samples` picks were timed, each of a different box: a box picked twice, or a pick short, fails it. */
export function picksHold(times, picked, samples) {
  return times.length === samples && picked.length === samples && new Set(picked).size === samples;
}

/** The pencil row holds when pencils were drawn and none is misplaced; a token without the schema right draws none, and that fails. */
export function pencilsHold({ n, bad }) {
  return n > 0 && bad === 0;
}

/** The type-boxes row holds when every type of the space is drawn as a box, and no more. */
export function typeBoxesHold(drawn, expected) {
  return drawn === expected;
}

/**
 * The two routing rows of a pick with motion on, held to the owner's budgets (Q-1115): the longest gap between progress (the press to the first mark,
 * then mark to mark) at most BUDGET.progressGapMs, and the longest frame while routing at most BUDGET.frameMs. `progress` is the marks' times and
 * `frames` the frames' durations in the routing window; an empty list is a measurement not made, so it fails its row: neither `Math.max(first,
 * ...[])` nor `Math.max(0, ...[])` may turn nothing into a pass.
 */
export function routingRowsHold({ press, progress, frames }) {
  const gaps = progress.slice(1).map((t, i) => t - progress[i]);
  const gap = progress.length ? Math.max(progress[0] - press, ...gaps) : Infinity;
  const frame = frames.length ? Math.max(...frames) : Infinity;
  return { gap, frame, progressHolds: gap <= BUDGET.progressGapMs, frameHolds: frame <= BUDGET.frameMs };
}

/**
 * The opening row of a large space (Q-1121): the page's longest task from the navigation to the model shown, at most BUDGET.frameMs. `shown` is
 * the mark's time and `tasks` the page's long tasks (`start`, `ms`); a task under 50 ms is in no such list, so an empty one means none was long.
 * A model never shown fails the row, and a task that began after it was shown is not the opening's.
 */
export function openingTaskHolds({ shown, tasks }) {
  if (!(shown > 0)) return { longest: Infinity, at: 0, holds: false };
  const { ms: longest, start: at } = tasks.filter((t) => t.start <= shown).reduce((a, b) => (b.ms > a.ms ? b : a), { ms: 0, start: 0 });
  return { longest, at, holds: longest <= BUDGET.frameMs };
}

const base = (process.env.BENCH_BASE ?? 'http://127.0.0.1:3270').replace(/\/$/, '');
const tokenFile = process.env.BENCH_TOKEN_FILE;
const profileRoot = process.env.BENCH_PROFILE_ROOT ?? os.tmpdir();
let token = '';
const { bulk, ensureSpace } = benchApi(base, () => token);

/** The y-flows types and joins: PER_TYPE records a type, one edge for each join, and FACTS facts linked to the first types. */
async function seedYflows() {
  const model = JSON.parse(readFileSync(new URL('../client/src/app/core/diagram-layout/yflows-model.fixture.json', import.meta.url), 'utf8'));
  const entities = model.names.flatMap((type) => Array.from({ length: PER_TYPE }, (_, k) => ({ $ref: `${type}#${k}`, name: `${type.toLowerCase()} record ${k}`, type, suppressEmbeddings: true })));
  const ids = new Map();
  for (let start = 0; start < entities.length; start += BULK_BATCH) {
    const part = entities.slice(start, start + BULK_BATCH), answer = await bulk(SPACES.yflows, { entities: part });
    for (const e of part) ids.set(e.$ref, answer.refs[e.$ref].id);
  }
  // a type joined to itself joins its first record to its second
  const edges = model.pairs.map(([a, b], i) => ({ from: ids.get(`${a}#0`), to: ids.get(`${b}#${a === b ? 1 : 0}`), label: SYNTHETIC_LABELS[i % SYNTHETIC_LABELS.length], suppressEmbeddings: true }));
  await bulk(SPACES.yflows, { edges });
  const facts = Array.from({ length: FACTS }, (_, i) => ({ fact: `bench fact ${i}`, linkEntities: [ids.get(`${model.names[i % 2]}#0`)], suppressEmbeddings: true }));
  await bulk(SPACES.yflows, { facts });
  return model.names.length * PER_TYPE;
}

/** Edge on a fresh profile with a touch screen, so the one-finger row can dispatch touch pointers. */
const browser = () => openBrowser({ base, token, profileRoot, prefix: 'data-model-bench-', viewport: VIEW, hasTouch: true });

// waits-differently: a browser page's own animation (the opening move, a box's travel, a wheel notch's zoom) runs for a fixed time the scene
// sets, and the bench measures what the page shows after it; the measured moments themselves are read from the scene's User Timing mark.
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** In the page: what the scene's display:none hook says it drew (V8): the camera, each box and each line, in the canvas's CSS px. */
function hookRead() {
  const num = (v) => (v === undefined ? null : Number(v));
  const canvas = document.querySelector('app-scene-3d canvas.gl'), c = canvas?.getBoundingClientRect() ?? { left: 0, top: 0, width: 0, height: 0 };
  const cd = document.querySelector('app-scene-3d .scene-hook li[data-camera]')?.dataset ?? {};
  const boxes = [...document.querySelectorAll('app-scene-3d .scene-hook li[data-box]')].map((e) => {
    const d = e.dataset;
    return { id: d.node, type: d.type ?? null, kind: d.kind ?? null, sx: +d.sx, sy: +d.sy, w: +d.w, h: +d.h, depth: +d.depth, op: +d.drawnOp,
      visible: d.visible === '1', sel: d.sel === '1', end: d.end === '1', hover: d.hover === '1', focused: d.focused === '1', atX: num(d.atX), atY: num(d.atY), pen: d.pen ?? null,
      face: { x: +d.faceX, y: +d.faceY, w: +d.faceW, h: +d.faceH }, nameH: +d.nameH };
  });
  const lines = [...document.querySelectorAll('app-scene-3d .scene-hook li[data-line]')].map((e) => {
    const d = e.dataset, route = d.route === '1', x1 = +d.x1, y1 = +d.y1, x2 = +d.x2, y2 = +d.y2;
    return { key: d.pair, a: d.a, b: d.b, link: d.link ?? null, x1, y1, x2, y2, z1: +d.z1, z2: +d.z2, op: +d.op, hidden: d.hidden === '1', route,
      pts: route && d.pts ? JSON.parse(d.pts) : [[x1, y1], [x2, y2]], broken: route && !d.pts, hover: d.hover === '1', focused: d.focused === '1', atX: num(d.atX), atY: num(d.atY) };
  });
  // the counts item is written each frame the scene moves, where the boxes and lines above wait for it to stand still (D8)
  const mc = document.querySelector('app-scene-3d .scene-hook li[data-counts]')?.dataset;
  const counts = mc ? { moving: mc.moving, undrawn: mc.undrawn, shown: mc.shown } : null;
  return { canvas: { left: c.left, top: c.top, width: c.width, height: c.height }, cam: { turn: +cd.turn, tilt: +cd.tilt, zoom: +cd.zoom, px: +cd.px, py: +cd.py, fly: +cd.fly }, boxes, lines, counts };
}
const hookOf = (page) => page.evaluate(hookRead);
// hookRead's boxes carry `nameH`: the hook's data-name-h, the drawn name's height in CSS px (the zoomed rows' name row)
/** What the hook says is hovered: `n:<box>`, `p:<line>` or null. */
const hoveredOf = (h) => { const b = h.boxes.find((x) => x.hover); if (b) return `n:${b.id}`; const l = h.lines.find((x) => x.hover); return l ? `p:${l.key}` : null; };

/** Open the Data model tab on `space`; resolves once the scene's hook lists its boxes and the opening move has ended. */
async function openTab(page, space) {
  await page.goto(`${base}/brain?space=${encodeURIComponent(space)}&tab=data-model`);
  try { await page.waitForSelector('app-scene-3d .scene-hook li[data-box][data-visible]', { state: 'attached', timeout: 30_000 }); } catch {
    const shown = await page.locator('.dm-state, app-error-state, app-webgl2-unavailable').allInnerTexts().catch(() => []);
    throw new Unmeasured(`the Data model tab of ${space} drew no box; it showed: ${shown.join(' | ') || 'nothing'}`);
  }
  await wait(OPEN_MS + SETTLE_MARGIN_MS);
}

const settle = () => wait(FOCUS_MS + SETTLE_MARGIN_MS);
const escape = async (page) => { await page.keyboard.press('Escape'); await settle(); };
/** Two animation frames and a margin, so the hook has been written after a pointer move. */
const frames = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 30)))));

/** The camera as the hook writes it. */
const camOf = async (page) => (await hookOf(page)).cam;

/**
 * The drawn type boxes in hook order with where a click on each lands: the point the scene's hook gives for it (where its pick answers that
 * box), in page px, and what lies on top of the page there (`top`: the box's id when it is the scene's canvas, else the element's first class or
 * tag). A box with no such point is not `clickable`. `only` names one box to read. Runs in the page. This finds a place to click, never a hit
 * row's truth: those are judged from the rendered pixels (hoverPoints).
 */
function boxesAt(only) {
  const canvas = document.querySelector('app-scene-3d canvas.gl'), c = canvas.getBoundingClientRect();
  const name = (t) => (t === canvas ? 'canvas' : t ? (t.classList?.[0] ?? t.tagName?.toLowerCase() ?? 'a node') : null);
  return [...document.querySelectorAll('app-scene-3d .scene-hook li[data-box][data-type]')].filter((e) => only === null || e.dataset.node === only).map((e) => {
    const d = e.dataset, id = d.node, hidden = d.visible !== '1';
    if (d.atX === undefined) return { id, x: 0, y: 0, hidden, clickable: false, top: 'no point where the pick answers it' };
    const x = c.left + Number(d.atX), y = c.top + Number(d.atY), top = name(document.elementFromPoint(x, y));
    return { id, x, y, hidden, clickable: top === 'canvas', top: top === 'canvas' ? id : top };
  });
}
const boxesOf = (page) => page.evaluate(boxesAt, null);

/** How long nothing outside the scene may change (the details panel landing, its words filling in, its rect moving) before a box is clicked, ms. */
const PANEL_QUIET_MS = 500;
/** How long the bench waits for that quiet before it goes on to the click, whose own check still guards, ms. */
const PANEL_SETTLE_LIMIT_MS = 10_000;
/** How many times a box is tried before the bench gives up on it (exit 2). */
const PICK_TRIES = 4;

/**
 * Click box `id` only when it is on top at the click (Q-1115, perf round 4), through `driver`: before each try the page settles (`settled`), then
 * `arm` arms the press watch and reads a point of the box where it is on top (boxesAt; `top`: the box's id, else what lies over its centre); the
 * click goes where that same try found the box, and `pressedOn` names what the press reached. A box not on top, or a press that reached
 * anything else, is tried again after the press is undone (`driver.undo`, Escape: it may have selected another box) and the page settles. Answers the place clicked; a box never reached in `tries` is a measurement not taken.
 *
 * What it prevents: on the 120-type space the bench found Phase-6 clickable, and 626 ms later, when its click landed, the details panel had opened
 * over it: no press reached the scene, and the bench stopped with "only 1 of 5 boxes could be picked".
 */
export async function pickOnTop(driver, id, tries = PICK_TRIES) {
  const seen = [];
  for (let i = 0; i < tries; i++) {
    await driver.settled();
    const at = await driver.arm(id);
    if (at.top !== id) { seen.push(`the topmost element at its centre was ${at.top ?? 'none'}`); continue; }
    await driver.click(at.x, at.y);
    const on = await driver.pressedOn();
    if (on === id) return at;
    seen.push(`the press reached ${on ?? 'nothing'}`);
    // a press that reached another box (or a line) is a real click that changed the selection: undone, so the next try starts from none
    await driver.undo();
  }
  throw new NotOnTop(`${id} could not be clicked in ${tries} tries: ${seen.join('; ')}`);
}

/** pickOnTop's refusal: a box never on top at its click, a measurement not taken (exit 2) unless the caller picks another box. */
export class NotOnTop extends Unmeasured {}

/** Waits until nothing outside the scene has changed for PANEL_QUIET_MS and the details panel's rect stands still (at most PANEL_SETTLE_LIMIT_MS). */
async function pageSettled(page) {
  await page.evaluate(() => {
    if (window.__benchQuiet) return;
    const q = window.__benchQuiet = { at: performance.now(), rect: '' };
    const inScene = (n) => (n.nodeType === 1 ? n : n.parentElement)?.closest('app-scene-3d');
    new MutationObserver((list) => { if (list.some((m) => !inScene(m.target))) q.at = performance.now(); })
      .observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  });
  try {
    await page.waitForFunction((quiet) => {
      const q = window.__benchQuiet, p = document.querySelector('app-details-panel'), rect = p ? JSON.stringify(p.getBoundingClientRect()) : '';
      const still = rect === q.rect;
      q.rect = rect;
      return still && performance.now() - q.at >= quiet;
    }, PANEL_QUIET_MS, { timeout: PANEL_SETTLE_LIMIT_MS, polling: 100 });
  } catch { /* a page that never goes quiet: the check at the click still guards */ }
}

/**
 * How long a press on the canvas may take to show as a selection in the hook, ms. The hook is written only once the scene stands still, and each
 * write asks the pick for every box: on 120 types it showed a press 1.7 to 2.2 s later on an idle machine, and the wait for it ran 3.3 to 9.0 s
 * while the page was busy (Q-1061 diagnosis). At 5 s a machine with a third of that CPU counted a press that did select its box as a miss, undid
 * it with Escape, and stopped with "only 1 of 5 boxes could be picked". The pick's time is read from the marks, never from this wait.
 */
const PRESS_SHOWN_MS = 30_000;

/** How often the press wait asks the page whether the hook shows a selection, ms: not each frame, on a page whose frames are already busy. */
const PRESS_POLL_MS = 100;

/**
 * pickOnTop's driver on a page. `prepare`, a function run in the page with `arg`, sets up before each arm what a caller watches (a timed pick's
 * press and marks). A press on the canvas reached the box the hook then lists as selected; elsewhere, the element's first class or tag.
 */
export const pageDriver = (page, prepare, arg) => ({
  settled: () => pageSettled(page),
  arm: async (id) => {
    if (prepare) await page.evaluate(prepare, arg);
    await page.evaluate(armPress);
    const [box] = await page.evaluate(boxesAt, id);
    return box && !box.hidden ? { x: box.x, y: box.y, top: box.top } : { x: 0, y: 0, top: null };
  },
  click: (x, y) => page.mouse.click(x, y),
  pressedOn: async (id) => {
    const on = await page.evaluate(() => window.__benchPressOn ?? null);
    if (on !== 'canvas') return on;
    try {
      await page.waitForFunction(() => !!document.querySelector('app-scene-3d .scene-hook li[data-box][data-sel]'), null, { timeout: PRESS_SHOWN_MS, polling: PRESS_POLL_MS });
    } catch { return `the canvas, with no box selected within ${PRESS_SHOWN_MS} ms`; }
    const sel = await page.evaluate(() => [...document.querySelectorAll('app-scene-3d .scene-hook li[data-box][data-sel]')].map((e) => e.dataset.node));
    return id !== undefined && sel.includes(id) ? id : sel[0];
  },
  undo: () => page.keyboard.press('Escape'),
});

/** In the page: a watch that names what the next press reaches: the scene's canvas, or the element's first class or tag. */
function armPress() {
  window.__benchPressOn = undefined;
  document.addEventListener('pointerdown', (e) => {
    const t = e.target;
    window.__benchPressOn = t?.matches?.('app-scene-3d canvas.gl') ? 'canvas' : (t?.classList?.[0] ?? t?.tagName?.toLowerCase() ?? null);
  }, { once: true, capture: true });
}

/** Click box `id` when it is on top at the click (pickOnTop); `prepare` and `arg` as pageDriver's. */
const clickBox = (page, id, prepare, arg) => {
  const driver = pageDriver(page, prepare, arg);
  return pickOnTop({ ...driver, pressedOn: () => driver.pressedOn(id) }, id);
};

/** One timed pick of box `id`: ms from the pointer press to the settled mark. Refuses (exit 2) a page with motion on: see MOTION_REFUSAL. */
async function timedPick(page, box) {
  requireReducedMotion(await page.evaluate(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches));
  await clickBox(page, box.id, (mark) => {
    performance.clearMarks(mark);
    window.__benchPress = null;
    document.querySelector('app-scene-3d .scene').addEventListener('pointerdown', () => { window.__benchPress = performance.now(); }, { once: true, capture: true });
  }, SETTLED_MARK);
  try {
    await page.waitForFunction((mark) => performance.getEntriesByName(mark, 'mark').length > 0, SETTLED_MARK, { timeout: PICK_LIMIT_MS, polling: 'raf' });
  } catch {
    throw new Unmeasured(`a pick of ${box.id} wrote no ${SETTLED_MARK} mark within ${PICK_LIMIT_MS} ms`);
  }
  const t = await page.evaluate((mark) => ({ press: window.__benchPress, mark: performance.getEntriesByName(mark, 'mark')[0].startTime }), SETTLED_MARK);
  if (t.press === null) throw new Unmeasured(`the click on ${box.id} reached no pointerdown on the scene`);
  return t.mark - t.press;
}

/**
 * Waits until a pick of `box` has written its settled mark and the scene's status no longer says it routes (the hairline went with Q-1118): the
 * router's first state has arrived. Unmeasured when that takes more than ROUTING_LIMIT_MS.
 */
async function routingEnded(page, box, space) {
  try {
    await page.waitForFunction((mark) => performance.getEntriesByName(mark, 'mark').length > 0 && !document.querySelector('app-scene-3d .route-status')?.textContent?.trim(), SETTLED_MARK, { timeout: ROUTING_LIMIT_MS, polling: 100 });
  } catch {
    throw new Unmeasured(`a pick of ${box.id} on ${space} did not finish routing within ${ROUTING_LIMIT_MS} ms`);
  }
}

/**
 * A pick with motion on, watched until its routing ends (Q-1115): the time from the press to the settled mark (the boxes landed and the first
 * routing step drawn), the gaps between the route-step marks, and the longest animation frame from the press to the last step's mark. The
 * owner asked for progress seen each second or less: the longest gap between progress marks (BUDGET.progressGapMs) and the longest frame
 * (BUDGET.frameMs) are held checks (`routingRowsHold`); the first step's time and the gaps between route steps are reported.
 *
 * The tab is opened with the hook off and the box clicked where `box` (read from a page with the hook on, the opening view being the same) stands:
 * the frames timed are the reader's (D2-6). The status that ends the watch goes empty when the router's first state arrives, not when its
 * progress ends; the window the frames are cut at is the last progress mark.
 */
async function routeStepTimes(page, box, space) {
  await openTabWithoutHook(page, space);
  requireHookOff(await page.evaluate(() => !!document.querySelector('app-scene-3d .scene-hook')));
  await page.evaluate(({ settled, step, progress }) => {
    performance.clearMarks(settled);
    performance.clearMarks(step);
    performance.clearMarks(progress);
    Object.assign(window, { __benchPress: null, __benchFrames: [], __benchStop: false });
    document.querySelector('app-scene-3d .scene').addEventListener('pointerdown', () => {
      window.__benchPress = performance.now();
      let last = window.__benchPress;
      // each frame with the moment it ended (the page's own clock, the marks' clock), so the window can be cut at the last step's mark
      const tick = (t) => { window.__benchFrames.push({ end: t, ms: t - last }); last = t; if (!window.__benchStop) requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    }, { once: true, capture: true });
  }, { settled: SETTLED_MARK, step: STEP_MARK, progress: PROGRESS_MARK });
  await page.mouse.click(box.x, box.y);
  await routingEnded(page, box, space);
  const t = await page.evaluate(({ settled, step, progress }) => {
    window.__benchStop = true;
    const marks = (name) => performance.getEntriesByName(name, 'mark').map((e) => e.startTime);
    return { press: window.__benchPress, settled: performance.getEntriesByName(settled, 'mark')[0]?.startTime, steps: marks(step), progress: marks(progress), frames: window.__benchFrames };
  }, { settled: SETTLED_MARK, step: STEP_MARK, progress: PROGRESS_MARK });
  if (t.press === null || t.settled === undefined) throw new Unmeasured(`the pick of ${box.id} on ${space} reached no pointerdown or wrote no ${SETTLED_MARK} mark`);
  const gapsOf = (list) => list.slice(1).map((s, i) => s - list[i]);
  const stepGaps = gapsOf(t.steps), progressGaps = gapsOf(t.progress);
  const lastMark = Math.max(t.settled, ...t.steps, ...t.progress);
  // the window ends at the routing's last mark: the frames after it are the lines settling, not the routing, and the poll that saw the routing
  // end came up to 100 ms later (review round 2, F8)
  const inRouting = t.frames.filter((f) => f.end <= lastMark).map((f) => f.ms);
  reportRow(`${space}: pick to first routing step drawn, motion on (${box.id}; includes the boxes' ${FOCUS_MS} ms move)`, `${Math.round(t.settled - t.press)} ms`);
  reportRow(`${space}: longest gap between routing steps drawn (${t.steps.length} steps, median ${stepGaps.length ? Math.round(median(stepGaps)) : 0} ms)`, `${Math.round(Math.max(0, ...stepGaps))} ms`);
  // the owner's "progress seen each second or less" and no frame of the page over 200 ms while routing runs with motion on: no mark, or no frame
  // recorded, is a row that fails (routingRowsHold)
  const { gap, frame, progressHolds, frameHolds } = routingRowsHold({ press: t.press, progress: t.progress, frames: inRouting });
  budgetRow(`${space}: longest gap between routing progress marks (${t.progress.length} marks, median ${progressGaps.length ? Math.round(median(progressGaps)) : 0} ms)`, Math.round(gap), BUDGET.progressGapMs, 'ms', progressHolds);
  budgetRow(`${space}: longest frame from the press to the last routing mark, motion on`, Math.round(frame), BUDGET.frameMs, 'ms', frameHolds);
  await settle();
}

/** PICK_SAMPLES picks, each meant for a box not picked before in this run, in list order; answers the times and the boxes picked, as a list. */
async function picks(page) {
  const picked = [], times = [], tried = [];
  let seen = 'no box read', firstMiss = '';
  for (let tries = 0, misses = 0; times.length < PICK_SAMPLES && tries < 4 * PICK_SAMPLES; tries++) {
    // the next box is looked for once the page has settled from the last pick (its details panel landed): read before that, on 120 types a
    // frame takes over a second, and no box stood clear yet (Q-1115, perf round 4)
    await pageSettled(page);
    const all = await boxesOf(page), next = all.find((b) => !picked.includes(b.id) && !tried.includes(b.id) && !b.hidden && b.clickable);
    seen = `${all.filter((b) => b.clickable && !b.hidden).length} of ${all.length} boxes clickable, ${picked.length} picked${tried.length ? `, ${tried.join(', ')} never on top at the click` : ''}`;
    if (!next && ++misses < PICK_TRIES) continue;
    if (!next) break;
    let time;
    try { time = await timedPick(page, next); } catch (e) {
      // a box found clear that something else covered by the click (pickOnTop's tries): another box is picked instead, never this one timed late
      if (!(e instanceof NotOnTop)) throw e;
      tried.push(next.id);
      firstMiss ||= e.message;
      continue;
    }
    picked.push(next.id);
    times.push(time);
    await settle();
  }
  if (times.length < PICK_SAMPLES) throw new Unmeasured(`only ${times.length} of ${PICK_SAMPLES} boxes could be picked (${seen})${firstMiss ? `; the first miss: ${firstMiss}` : ''}`);
  return { times, picked };
}

/** Median frames a second while a left drag turns the scene round, with the page's script ms in each frame's animation-frame callbacks. */
async function orbitFps(page, modifiers = {}) {
  await page.evaluate(() => { window.__dmCpu.clear(); window.__dmCpuOn = true; });
  const fps = await sharedOrbitFps(page, { target: 'app-scene-3d .scene', ms: ORBIT_MS, shift: !!modifiers.shift });
  const cpu = await page.evaluate(() => { window.__dmCpuOn = false; return [...window.__dmCpu.values()]; });
  return { fps, cpu };
}

/** A drag from (x0, y0) by (dx, dy) in steps, with the given button and Shift. */
async function drag(page, x0, y0, dx, dy, { button = 'left', shift = false } = {}) {
  await page.mouse.move(x0, y0);
  if (shift) await page.keyboard.down('Shift');
  await page.mouse.down({ button });
  for (let i = 1; i <= 10; i++) await page.mouse.move(x0 + (dx * i) / 10, y0 + (dy * i) / 10);
  await page.mouse.up({ button });
  if (shift) await page.keyboard.up('Shift');
  await wait(100);
}

const rows = [];
/** A budget row: met or MISSED. */
const budgetRow = (measure, value, budget, unit, meets) => rows.push({ measure, value, expected: `${budget} ${unit}`, unit, verdict: meets ? 'met' : 'MISSED' });
/** A mockup check: held or FAILED; `expected` says what held means. */
const checkRow = (measure, value, expected, holds) => rows.push({ measure, value, expected, unit: '', verdict: holds ? 'held' : 'FAILED' });
/** A value the mockup measured against its own sliders: reported until a threshold for the shipped look is chosen. */
const reportRow = (measure, value) => rows.push({ measure, value, expected: 'none yet', unit: '', verdict: 'reported' });

/**
 * The frame as the GPU drew it (pixels.mjs `installGlRecorder`): the pointer is moved off the canvas first so nothing is hovered (`atRest`; with
 * `atRest: false` it stays where it is, for a row that reads a frame the pointer's hover has changed: the lines a hovered box joins are lit, drawn
 * last, and are other draws than at rest), the last frame's id passes are taken, and each drawn item is named: a box group (its quads, read far
 * to near) by the hook's box it lines up with, a line's pieces by the hook line whose screen path holds them. Answers the hook, the drawn fronts by box, the line pieces by line, and
 * `nameOf(key)` for an id pass key.
 */
async function drawnFrame(page, { atRest = true } = {}) {
  if (atRest) { await page.mouse.move(1, 1); await wait(250); }
  await frames(page);
  const h = await hookOf(page);
  let cap;
  try { cap = await page.evaluate(() => window.__dmGl.capture()); } catch (e) { throw new Unmeasured(`the id pass could not be taken: ${e.message}`); }
  const frontW = Math.max(0, ...cap.quads.filter((q) => q.mode === 2).map((q) => q.w));
  const groups = [];
  let cur = null;
  for (const q of cap.quads) {
    const self = q.mode === 2 && q.w < frontW, band = q.mode === 3;
    if (!cur || (cur.front && !self && !band)) groups.push(cur = { keys: [], front: null });
    cur.keys.push(`${q.draw}:${q.i}`);
    if (q.mode === 2 && !self) cur.front = q;
  }
  const drawnGroups = groups.filter((g) => g.front);
  const rect = (q) => { const xs = [q.c[0], q.c[2], q.c[4], q.c[6]], ys = [q.c[1], q.c[3], q.c[5], q.c[7]]; return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) }; };
  const fronts = drawnGroups.map((g) => { const r = rect(g.front); return { cx: (r.left + r.right) / 2, cy: (r.top + r.bottom) / 2, w: r.right - r.left, h: r.bottom - r.top, r, op: g.front.op, quad: g.front.c }; });
  const names = nameBoxGroups(h.boxes.filter((b) => b.visible), fronts);
  const keyName = new Map(), frontOf = new Map();
  drawnGroups.forEach((g, i) => { for (const k of g.keys) keyName.set(k, `n:${names[i]}`); frontOf.set(names[i], fronts[i]); });
  const shown = h.lines.filter((l) => !l.hidden);
  const lineNames = nameLineRuns(cap.segments, shown);
  const piecesOf = new Map();
  cap.segments.forEach((s, i) => { const n = lineNames[i]; if (!n) return; keyName.set(`${s.draw}:${s.i}`, `p:${n}`); (piecesOf.get(n) ?? piecesOf.set(n, []).get(n)).push(s); });
  const pixels = await page.evaluate(() => window.__dmGl.pixels());
  const byName = new Map();
  for (const [k, n] of Object.entries(pixels)) { const nm = keyName.get(k); if (nm) byName.set(nm, (byName.get(nm) ?? 0) + n); }
  return { h, cap, frontOf, piecesOf, byName, unnamedPieces: lineNames.filter((n) => n === null).length, nameOf: (k) => (k ? keyName.get(k) ?? `unnamed ${k}` : null) };
}

/**
 * Each type box of the hook (visible or not) counted as drawn when the GPU drew pixels of it on top, or drew its front on the canvas (a box
 * behind nearer glass); `missing` names the first boxes not drawn.
 */
function drawnTypeBoxes(f) {
  const ids = f.h.boxes.filter((b) => b.type !== null).map((b) => b.id);
  const W = f.h.canvas.width, H = f.h.canvas.height, counts = new Map();
  for (const id of ids) {
    const fr = f.frontOf.get(id), onCanvas = !!fr && fr.r.right > 0 && fr.r.left < W && fr.r.bottom > 0 && fr.r.top < H;
    counts.set(id, (f.byName.get(`n:${id}`) ?? 0) + (onCanvas ? 1 : 0));
  }
  const missing = ids.filter((id) => !counts.get(id)).map((id) => `${id}${f.h.boxes.find((b) => b.id === id)?.visible ? '' : ' (hook: not visible)'}`);
  return { listed: ids.length, drawn: typeBoxesDrawn(ids, counts), missing: missing.slice(0, 3) };
}

const unmeasured = [];
/**
 * Runs one group of rows; a measurement it could not take (`Unmeasured`) is kept as an UNMEASURED row and the bench goes on to the next group,
 * so one space's missing pick does not hide the other rows. The bench still exits 2 when any group was unmeasured, never 0 or 1.
 */
async function group(label, fn) {
  try { await fn(); } catch (e) {
    if (!(e instanceof Unmeasured)) throw e;
    unmeasured.push(`${label}: ${e.message}`);
    rows.push({ measure: `${label}: could not measure`, value: e.message.slice(0, 400), expected: 'a measurement', unit: '', verdict: 'UNMEASURED' });
  }
}

/** Opens the tab with the scene's hook off (the user's page), so the speed rows measure no hook upkeep; the canvas has drawn once the move ends. */
async function openTabWithoutHook(page, space, limitMs = MOUNT_LIMIT_MS) {
  await page.evaluate(() => sessionStorage.setItem('dmBenchHook', '0'));
  try {
    await page.goto(`${base}/brain?space=${encodeURIComponent(space)}&tab=data-model`);
    await page.waitForSelector('app-scene-3d canvas.gl', { timeout: limitMs });
    await wait(OPEN_MS + SETTLE_MARGIN_MS);
  } finally { await page.evaluate(() => sessionStorage.removeItem('dmBenchHook')); }
}

/**
 * The opening of the 2,000-type space (Q-1121): how long until the model is shown, and the page's longest task up to then. The page keeps its
 * long tasks from the navigation on (`buffered`), so none before the observer is missed. A page whose places were found on its own thread, as when
 * no worker starts, is not what the row is for: no worker started is a measurement not made.
 */
async function openingOfALargeSpace(page) {
  let workers = 0;
  const started = () => { workers++; };
  page.on('worker', started);
  try { await openTabWithoutHook(page, T2000.space, SHOWN_LIMIT_MS); } finally { page.off('worker', started); }
  if (!workers) throw new Unmeasured(`${T2000.space}: the page started no worker, so its places were found on the page's own thread`);
  try { await page.waitForFunction((mark) => performance.getEntriesByName(mark, 'mark').length > 0, SHOWN_MARK, { timeout: PICK_LIMIT_MS }); } catch {
    throw new Unmeasured(`the scene of ${T2000.space} was mounted and wrote no ${SHOWN_MARK} mark`);
  }
  const read = await page.evaluate((mark) => new Promise((done) => {
    if (!PerformanceObserver.supportedEntryTypes.includes('longtask')) { done(null); return; }
    const tasks = [];
    new PerformanceObserver((list) => tasks.push(...list.getEntries().map((e) => ({ start: e.startTime, ms: e.duration })))).observe({ type: 'longtask', buffered: true });
    setTimeout(() => done({ tasks, shown: performance.getEntriesByName(mark, 'mark')[0].startTime }), 500);
  }), SHOWN_MARK);
  if (!read) throw new Unmeasured('this browser reports no long tasks');
  const { longest, at, holds } = openingTaskHolds(read);
  reportRow(`${T2000.space}: from the navigation to the model shown (${T2000.types} types)`, `${Math.round(read.shown)} ms`);
  budgetRow(`${T2000.space}: the page's longest task until the model is shown (at ${Math.round(at)} ms; ${read.tasks.length} tasks over 50 ms)`, Math.round(longest), BUDGET.frameMs, 'ms', holds);
}

/** Case 2, 3 and the pick budget on one space of `types` types, in a page that prefers reduced motion (see MOTION_REFUSAL). */
async function budgets(page, space, types) {
  await group(`${space}: type boxes`, async () => {
    await openTab(page, space);
    const { listed, drawn, missing } = drawnTypeBoxes(await drawnFrame(page));
    checkRow(`${space}: type boxes drawn, read from the GPU's id pass (${listed} in the hook)`, `${drawn}${missing.length ? `, not drawn: ${missing.join(', ')}` : ''}`, `${types}, one a type`, typeBoxesHold(drawn, types));
  });
  // the orbit and its script time on the user's page: the hook's upkeep is the bench's, not the user's
  await group(`${space}: orbit`, async () => {
    await openTabWithoutHook(page, space);
    const idle = await orbitFps(page);
    budgetRow(`${space}: orbit, nothing selected (median of 1 s windows; hook off)`, idle.fps, BUDGET.orbitFps, 'fps', idle.fps >= BUDGET.orbitFps);
    const cpu = cpuFrameRow(idle.cpu);
    budgetRow(`${space}: script ms per frame while orbiting, 95th percentile (median ${cpu.median.toFixed(1)}, ${idle.cpu.length} frames; hook off)`, Number(cpu.p95.toFixed(1)), Number(CPU_FRAME_MS.toFixed(1)), 'ms', cpu.holds);
  });
  await group(`${space}: picks`, async () => {
    await openTab(page, space);
    const { times, picked } = await picks(page);
    const pick = median(times);
    budgetRow(`${space}: pick to settled scene, reduced motion (median of ${times.length}: ${picked.join(', ')})`, Math.round(pick), BUDGET.pickMs, 'ms', pick <= BUDGET.pickMs);
    checkRow(`${space}: every pick a different box`, `${times.length} picks of ${new Set(picked).size} boxes`, `${PICK_SAMPLES} distinct`, picksHold(times, picked, PICK_SAMPLES));
    const busy = await orbitFps(page);
    budgetRow(`${space}: orbit, a box selected (3d6:86; hook on)`, busy.fps, BUDGET.orbitFps, 'fps', busy.fps >= BUDGET.orbitFps);
    await escape(page);
  });
}

/** Case 4: the page fits the window at each size; the help toggle changes the scene's height; the shelf's chips stay inside the window. */
async function pageFits(page) {
  for (const [w, h] of FIT_SIZES) {
    await page.setViewportSize({ width: w, height: h }); await settle();
    const m = await page.evaluate(() => {
      const scrollers = [document.scrollingElement, document.querySelector('.main')].filter(Boolean);
      const over = scrollers.map((s) => Math.max(s.scrollHeight - s.clientHeight, s.scrollWidth - s.clientWidth));
      const stage = document.querySelector('.dm-stage')?.getBoundingClientRect(), panels = [...document.querySelectorAll('app-side-panel')].map((p) => p.getBoundingClientRect());
      return { over: Math.max(0, ...over), panelGap: stage ? Math.max(0, ...panels.map((p) => Math.abs(p.bottom - stage.bottom))) : -1 };
    });
    checkRow(`page fits at ${w}x${h}: scroll overflow (3d12:14-21)`, m.over, '0 px', m.over === 0);
    checkRow(`panels as tall as the scene at ${w}x${h} (3d12:25)`, m.panelGap, '<= 1 px', m.panelGap >= 0 && m.panelGap <= 1);
  }
  await page.setViewportSize(VIEW); await settle();
  const toggle = page.locator('app-scene-3d .shelf-toggle');
  if (await toggle.count()) {
    await toggle.click();
    const out = await page.evaluate(() => [...document.querySelectorAll('app-scene-3d .shelf-chip')].filter((c) => { const r = c.getBoundingClientRect(); return r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight; }).length);
    checkRow('shelf chips inside the window (3d12:31,76)', out, '0 outside', out === 0);
    await toggle.click();
  } else reportRow('shelf chips inside the window (3d12:31,76)', 'no shelf on this space');
  const sceneH = () => page.evaluate(() => document.querySelector('app-scene-3d .scene').getBoundingClientRect().height);
  const h0 = await sceneH();
  await page.locator('app-help-toggle button').first().click(); await settle();
  const h1 = await sceneH();
  await page.locator('app-help-toggle button').first().click(); await settle();
  checkRow('the help changes the scene height (3d12:79)', `${Math.round(h0)} -> ${Math.round(h1)} px`, 'a change', Math.abs(h1 - h0) >= 1);
}

/**
 * The help-mode fold (V11) at 1280 px wide and 900 and 700 px high: with the help open the canvas follows the folded scene (its CSS height and
 * its drawing buffer at the page's ratio) and every drawn box stands inside it.
 */
async function helpFold(page) {
  for (const height of FOLD_HEIGHTS) {
    await page.setViewportSize({ width: VIEW.width, height }); await settle();
    await page.locator('app-help-toggle button').first().click(); await settle(); await wait(OPEN_MS);
    const m = await page.evaluate(() => {
      const scene = document.querySelector('app-scene-3d .scene').getBoundingClientRect(), canvas = document.querySelector('app-scene-3d canvas.gl');
      return { sceneH: scene.height, canvasCssH: canvas.clientHeight, canvasPxH: canvas.height, ratio: canvas.width / Math.max(1, canvas.clientWidth), canvasW: canvas.clientWidth };
    });
    const h = await hookOf(page), shown = h.boxes.filter((b) => b.visible);
    const outside = shown.filter((b) => b.sx < 0 || b.sy < 0 || b.sx > m.canvasW || b.sy > m.canvasCssH).length;
    checkRow(`help open at ${VIEW.width}x${height}: the canvas follows the fold and the boxes refit (V11)`,
      `scene ${Math.round(m.sceneH)} px, canvas ${m.canvasCssH} px (${m.canvasPxH} device), ${outside} of ${shown.length} boxes outside`,
      'canvas = scene, 0 outside', foldRefitHolds({ ...m, boxes: shown.length, outside }));
    await page.locator('app-help-toggle button').first().click(); await settle();
  }
  await page.setViewportSize(VIEW); await settle();
}

/**
 * Q-1120's two rows where a reader zooms to: Home, then one `+` per step while the step decision says go on (no step count of its own), each step
 * waited out and the hook read again. Holds the name row (it fails when the walk ends at the scene's zoom bound) and the worst overlap of two boxes
 * on screen at the view the walk ended on, and reports the steps taken and the final zoom.
 */
async function zoomedRows(page, label) {
  await page.keyboard.press('Home'); await wait(HOME_MS + SETTLE_MARGIN_MS);
  let h = await hookOf(page), read = openingRowsOf(h.boxes, h.canvas), steps = 0, changed = true, decision = zoomStepDecision(read.minName, changed, h.cam.zoom), step = Number.NaN;
  while (decision === 'go on') {
    const before = h.cam.zoom;
    await page.keyboard.press('+'); await wait(FOCUS_MS + SETTLE_MARGIN_MS);
    h = await hookOf(page); read = openingRowsOf(h.boxes, h.canvas); steps++; changed = h.cam.zoom !== before;
    // the step the scene took, read off the first + that changed the zoom (the camera's own step, not a number the bench repeats)
    if (changed && Number.isNaN(step)) step = h.cam.zoom / before;
    decision = zoomStepDecision(read.minName, changed, h.cam.zoom);
  }
  reportRow(`${label}: zoom steps (+, ${Number.isFinite(step) ? `${step.toFixed(2)}x` : 'no zoom change'} each) from the opening view to a ${NAME_MIN_PX} px name (Q-1120)`, zoomWalkNote({ outcome: decision, steps, zoom: h.cam.zoom, minName: read.minName }));
  checkRow(`${label}: smallest name on screen after zooming in (Q-1120)`, Number.isFinite(read.minName) ? `${read.minName.toFixed(2)} px after ${steps} steps, ${decision}` : `no box, ${decision}`, `>= ${NAME_MIN_PX} px before the zoom bound`, zoomNameHolds({ outcome: decision, minName: read.minName }));
  checkRow(`${label}: worst overlap of two boxes on screen after zooming in (Q-1120)`, `${(read.worst * 100).toFixed(1)} % over ${read.onScreen} boxes`, `<= ${OPEN_COVER_MAX * 100} %`, zoomOverlapHolds({ ...read, outcome: decision }));
}

/**
 * Case 6 on the drawn frame: each line's drawn ends (its first and last piece as the GPU holds them) against the drawn front face of the box at
 * each end, in the opening, a turned and a selected view. The rest of the frame is read with it: answers the drawn frame.
 */
async function geometry(page, label) {
  const f = await drawnFrame(page), offs = [];
  let unmeasured = 0;
  for (const l of f.h.lines) {
    const pieces = f.piecesOf.get(l.key), ra = f.frontOf.get(l.a)?.r, rb = f.frontOf.get(l.b)?.r;
    if (l.hidden || l.a === l.b || !pieces?.length || !ra || !rb) { if (!l.hidden && l.a !== l.b) unmeasured++; continue; }
    const s = pieces[0], e = pieces[pieces.length - 1];
    const straight = Math.max(offOutline(s.ax, s.ay, ra), offOutline(e.bx, e.by, rb)), crossed = Math.max(offOutline(s.ax, s.ay, rb), offOutline(e.bx, e.by, ra));
    offs.push(Math.min(straight, crossed));
  }
  checkRow(`${label}: line ends on the drawn face, read from the GPU's buffers (check:249; ${offs.length} lines, ${unmeasured} not drawn on both faces)`,
    offs.length ? `${Math.max(...offs).toFixed(2)} px` : 'no line measured', `<= ${LINE_END_PX} px`, lineEndsHold(offs));
  return f;
}

/** How many points of each kind the hover rows judge in one state. */
const HOVER_POINTS = 12;

/**
 * The hit rows on the rendered pixels (V10; mockup rounds 4 and 5): points drawn from the id pass (box pixels a line passes behind, box edges,
 * line pixels on top, line pixels over a box, open space beside a line), the pointer moved to each, and what the scene's hook then says is
 * hovered judged against the item drawn on top at that pixel (`hoverJudge`). Crossings (a box over a line, a line over a box) are one row, the
 * rest the single-target row.
 */
async function hoverPoints(page, label) {
  const f = await drawnFrame(page);
  const pts = await page.evaluate(([seed, n]) => window.__dmGl.sample(seed, n), [label, HOVER_POINTS]);
  const tally = { cross: { right: 0, wrong: 0, points: 0, why: [], underControl: 0 }, single: { right: 0, wrong: 0, points: 0, why: [], underControl: 0 } };
  for (const p of pts) {
    const t = p.kind === 'boxOverLine' || p.kind === 'lineOverBox' ? tally.cross : tally.single;
    t.points++;
    const at = [f.h.canvas.left + p.x, f.h.canvas.top + p.y];
    // a point under a page control over the canvas is left out and counted: no hover reaches the scene there (pointReachesScene)
    if (!pointReachesScene(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.tagName, at))) { t.underControl++; continue; }
    await page.mouse.move(at[0], at[1]); await frames(page);
    // the pointer resting on a box lights its joined lines (drawn last, another draw than at rest): the hook names what is drawn now, so the id pass
    // and the names of its draws are taken again on this frame, never read from the rest frame's (D9-3)
    const g = await drawnFrame(page, { atRest: false });
    const raw = await page.evaluate(([x, y]) => window.__dmGl.at(x, y), [p.x, p.y]);
    const top = g.nameOf(raw.top), tie = g.nameOf(raw.tie);
    if (top?.startsWith('unnamed')) continue;
    const j = hoverJudge({ top, ties: tie ? [tie] : [], hovered: hoveredOf(g.h) });
    if (j.ok) t.right++; else { t.wrong++; if (t.why.length < 3) t.why.push(`${p.kind} at ${p.x.toFixed(1)},${p.y.toFixed(1)}: ${j.why}`); }
  }
  await page.mouse.move(1, 1);
  const wanted = `0 wrong, at least ${HOVER_JUDGED_MIN * 100} % of the points judged`;
  checkRow(`${label}: where a line and a box cross, the one drawn on top is hovered (pixels; check:186-189,353)`, hoverRowText(tally.cross), wanted, hitsHold(tally.cross));
  checkRow(`${label}: one hover target, the item drawn on top at the pointer (pixels; mockup round 5)`, hoverRowText(tally.single), wanted, hitsHold(tally.single));
  return f;
}

/** The ring round a lit line's pixel whose colour it is held against, device px: past the line's half width and its 2 px casing. */
const RING_PX = 4;

/**
 * The colour probe (V10; mockup round 5): the box with the most lines drawn on top is hovered, and each of its joined lines' pixels, as the
 * canvas shows them (the drawing buffer kept), is held against the median of the ring round it: at least 3:1 for every joined line.
 */
async function litColours(page, label) {
  const f = await drawnFrame(page);
  const joined = (id) => f.h.lines.filter((l) => !l.hidden && l.a !== l.b && (l.a === id || l.b === id) && (f.byName.get(`p:${l.key}`) ?? 0) > 4);
  const box = f.h.boxes.filter((b) => b.visible && b.atX !== null).sort((a, b) => joined(b.id).length - joined(a.id).length)[0];
  if (!box || !joined(box.id).length) { checkRow(`${label}: a hovered box's lines against their surroundings (pixels)`, 'no box with a line drawn', `>= ${LIT_CONTRAST}:1`, false); return; }
  const keysOf = (l) => (f.piecesOf.get(l.key) ?? []).map((s) => `${s.draw}:${s.i}`);
  const at = await Promise.all(joined(box.id).map((l) => page.evaluate(([k]) => window.__dmGl.pointsOf(k, 8), [keysOf(l)]).then((p) => ({ l, p }))));
  await page.mouse.move(f.h.canvas.left + box.atX, f.h.canvas.top + box.atY); await wait(400); await frames(page);
  // the points were chosen on the resting frame; the ring is read round them on the hovered one, where the joined lines are lit and widened, so
  // the id pass that tells line pixels from their surroundings is taken on that frame (D3-4)
  await recaptureHovered(page);
  const hovered = hoveredOf(await hookOf(page));
  const ratios = [], entries = [];
  for (const { l, p } of at) {
    const per = [];
    for (const q of p) {
      const c = await page.evaluate(([x, y, r]) => window.__dmGl.rgbRing(x, y, r), [q.x, q.y, RING_PX]);
      // the pixel the line fully covers, never a fringe of its anti-aliased width (D2-2)
      const full = fullCoverPixel(c.covered, c.ring);
      if (full) per.push({ line: l.key, full, ring: c.ring, ratio: contrastRatio(full, c.ring) });
    }
    if (per.length) { per.sort((a, b) => a.ratio - b.ratio); const mid = per[Math.floor(per.length / 2)]; ratios.push(mid.ratio); entries.push(mid); }
  }
  await page.mouse.move(1, 1);
  const worst = worstLit(entries);
  checkRow(`${label}: ${box.id} hovered (${hovered ?? 'nothing hovered'}): its ${ratios.length} joined lines against their surroundings, lowest median (pixels; mockup round 5)`,
    ratios.length ? `${Math.min(...ratios).toFixed(2)}:1${worst && !litContrastHolds(ratios) ? ` (${worstLitText(worst)})` : ''}` : 'no line read', `>= ${LIT_CONTRAST}:1`, hovered === `n:${box.id}` && litContrastHolds(ratios));
}

/** The id pass taken again in the frame the page shows now, the pointer where it is: for a row that reads the canvas after a hover lit and widened lines. */
async function recaptureHovered(page) {
  try { await page.evaluate(() => { window.__dmGl.capture(); }); } catch (e) { throw new Unmeasured(`the id pass could not be taken again with the pointer on the box: ${e.message}`); }
}

/** The per-channel median of colours ([r, g, b] each). */
const medianRgb = (colours) => [0, 1, 2].map((k) => { const v = colours.map((c) => c[k]).sort((a, b) => a - b); return v[Math.floor(v.length / 2)]; });

/** The focus ring's probe offsets, CSS px outside the front face (focusProbes: the pixels across the casing inside and outside the ring, the ring over its casing, the ground beyond). */
const FOCUS = focusProbes();
/** A side whose ground colours differ more than this per channel has another box or a line beyond the band: its ground is not read (its casing still is). */
const GROUND_SPREAD = 24;

/**
 * The canvas focus ring (lens B, L-I2): a list item takes focus (not a click: nothing is picked), the scene rings its box, and the ring is the accent
 * over a casing in the page's background (scene-frame.ts BOX_BANDS.focus, focusCase). On each side of the drawn front face the ring's pixel (the one
 * it fully covers) holds when it stands out from the colour beyond the casing by FOCUS_BAND_CONTRAST:1 (WCAG 1.4.11), or by technique C40 for a
 * two-colour indicator: ring against the casing's pixels inside and outside it at FOCUS_CASING_CONTRAST:1, the casing read on both sides of the ring.
 * The row says which reading held and the lowest ratio of each. Axe cannot read a canvas, so this is the only check of the ring a keyboard reader follows.
 */
async function focusBand(page, label) {
  const name = `${label}: the canvas focus band round a box whose list item is focused`, want = `>= ${FOCUS_BAND_CONTRAST}:1 against the ground or >= ${FOCUS_CASING_CONTRAST}:1 against the casing (C40), on every side read`;
  const item = page.locator('app-data-model-sr-list li button').first();
  if (!(await item.count())) { checkRow(name, 'no list item to focus', want, false); return; }
  await item.focus(); await settle(); await wait(400);
  const f = await drawnFrame(page), box = f.h.boxes.find((b) => b.focused), fr = box ? f.frontOf.get(box.id) : null;
  if (!box || !fr) { checkRow(name, box ? `${box.id} focused but not drawn` : 'no box focused', want, false); return; }
  const probes = outwardProbes(fr.quad, [...FOCUS.caseIn, ...FOCUS.ring, ...FOCUS.caseOut, ...FOCUS.ground]), sides = [];
  const [nIn, nRing, nOut] = [FOCUS.caseIn.length, FOCUS.ring.length, FOCUS.caseOut.length];
  for (const pts of Object.values(probes)) {
    const read = await page.evaluate((p) => window.__dmGl.rgbAt(p), pts);
    const caseIn = read.slice(0, nIn), ring = read.slice(nIn, nIn + nRing).filter((c) => c !== null), caseOut = read.slice(nIn + nRing, nIn + nRing + nOut), ground = read.slice(nIn + nRing + nOut);
    const groundRead = ground.every((c) => c !== null) && ![0, 1, 2].some((k) => Math.max(...ground.map((c) => c[k])) - Math.min(...ground.map((c) => c[k])) > GROUND_SPREAD);
    const side = focusSideRead({ ring, ground: groundRead ? medianRgb(ground) : null, caseIn, caseOut });
    if (side) sides.push(side);
  }
  checkRow(`${name} (${box.id}; ${sides.length} of 4 sides read)`, focusBandText(sides), want, focusBandHolds(sides));
}

/**
 * Name, row and muted text on the faces (lens B, L-I2): the page's text tokens drawn at a box's opacity over the canvas ground, against the face
 * read from the canvas (its median pixel inside the drawn front), for the nearest face (held at TEXT_CONTRAST:1, WCAG 1.4.3) and for the face at the
 * opacity floor (reported: a type box is drawn down to TYPE_MIN_OPACITY by design, where text and face both lie near the ground; whether such a
 * face must read at 4.5:1 is a design question this row measures and does not decide).
 */
async function faceText(page, label) {
  const f = await drawnFrame(page), boxes = f.h.boxes.filter((b) => b.type !== null && b.visible && f.frontOf.get(b.id));
  if (!boxes.length) { checkRow(`${label}: text on the faces`, 'no type box drawn', `>= ${TEXT_CONTRAST}:1`, false); return; }
  const css = await page.evaluate(() => { const s = getComputedStyle(document.documentElement); return ['--text-primary', '--text-secondary', '--text-muted'].map((n) => s.getPropertyValue(n)); });
  const [primary, secondary, muted] = css.map(parseCssColour);
  if (!primary || !secondary || !muted) throw new Unmeasured(`the page's text tokens were not read as colours: ${css.join(' | ')}`);
  const W = f.h.canvas.width, H = f.h.canvas.height;
  const ground = medianRgb((await page.evaluate((p) => window.__dmGl.rgbAt(p), [{ x: 2, y: 2 }, { x: W - 3, y: 2 }, { x: 2, y: H - 3 }, { x: W - 3, y: H - 3 }])).filter((c) => c !== null));
  const faceOf = async (id) => {
    const [x0, y0, x1, y1, x2, y2, x3, y3] = f.frontOf.get(id).quad, pts = [];
    for (const v of [0.15, 0.35, 0.55, 0.75, 0.9]) for (const u of [0.1, 0.3, 0.5, 0.7, 0.9]) pts.push({ x: (x0 + (x1 - x0) * u) * (1 - v) + (x2 + (x3 - x2) * u) * v, y: (y0 + (y1 - y0) * u) * (1 - v) + (y2 + (y3 - y2) * u) * v });
    const read = (await page.evaluate((p) => window.__dmGl.rgbAt(p), pts)).filter((c) => c !== null);
    return read.length ? medianRgb(read) : null;
  };
  const ratiosOf = async (b) => { const face = await faceOf(b.id); return face ? faceTextRatios({ ground, opacity: b.op, tokens: { primary, secondary, muted }, face }) : null; };
  const near = boxes.reduce((a, b) => (b.op > a.op ? b : a)), far = boxes.reduce((a, b) => (b.op < a.op ? b : a));
  const show = (r) => (r ? `name ${r.name.toFixed(2)}:1, row ${r.row.toFixed(2)}:1, muted ${r.muted.toFixed(2)}:1` : 'no face read');
  const nearR = await ratiosOf(near), farR = await ratiosOf(far);
  checkRow(`${label}: name, row and muted text on the nearest face (${near.id}, drawn at ${near.op.toFixed(2)}) against the face (pixels; WCAG 1.4.3)`, show(nearR), `>= ${TEXT_CONTRAST}:1 each`, faceTextHolds(nearR));
  reportRow(`${label}: name, row and muted text on the faintest face (${far.id}, drawn at ${far.op.toFixed(2)}, the depth fade's floor) against the face (pixels)`, show(farR));
}

/** Case 8 from the hook: farther lines dimmer; the scene on one canvas with no CSS 3D world left. */
async function depthAndCanvas(page) {
  const h = await hookOf(page);
  const ops = h.lines.filter((l) => !l.hidden && !l.route && l.a !== l.b).map((l) => ({ z: (l.z1 + l.z2) / 2, op: l.op }));
  let dimmer = 0;
  for (const a of ops) for (const b of ops) if (a.z < b.z - 50 && a.op > b.op + 0.01) dimmer++;
  checkRow('farther lines dimmer (check:117; the hook\'s rest opacities)', `${dimmer} of ${ops.length} lines`, '0 nearer lines dimmer than a farther one', ops.length > 0 && dimmer === 0);
  const c = await page.evaluate(() => ({ canvases: document.querySelectorAll('app-scene-3d canvas').length, world: document.querySelectorAll('app-scene-3d .world').length, cards: document.querySelectorAll('app-scene-3d .card').length }));
  checkRow('the scene draws on one canvas: no CSS 3D world or card (check:95, Q-1118)', `${c.canvases} canvas, ${c.world} world, ${c.cards} cards`, '1, 0, 0', oneCanvasHolds(c));
}

/** In the page: stamps the page's clock when the next `arg.type` event reaches `arg.on` (the document when null), for `countsAfterPress`. */
function armPressClock(arg) {
  window.__benchPressAt = null;
  (arg.on ? document.querySelector(arg.on) : document).addEventListener(arg.type, () => { window.__benchPressAt = performance.now(); }, { once: true, capture: true });
}

/**
 * The scene's counts item, read MID_MOTION_MS after the press `armPressClock` stamped, on the page's clock; `motionMs` is the move's own length.
 * The hook's boxes wait for the scene to stand still (D8), so a box in motion is counted from the counts item the scene writes each frame (D2-5),
 * and a click that waits for the hook to list the selection returns after the move has ended: the sample is timed from the press, not from that return.
 */
async function countsAfterPress(page, motionMs) {
  const r = await page.evaluate(async (at) => {
    const t0 = window.__benchPressAt;
    if (t0 === null || t0 === undefined) return null;
    const left = at - (performance.now() - t0);
    if (left > 0) {
      // waits-differently: the sample is taken at a fixed time after the press on the page's own clock, whatever the move has done by then; no condition marks that time
      await new Promise((done) => setTimeout(done, left));
    }
    const d = document.querySelector('app-scene-3d .scene-hook li[data-counts]')?.dataset;
    return { since: performance.now() - t0, counts: d ? { moving: d.moving, undrawn: d.undrawn, shown: d.shown } : null };
  }, MID_MOTION_MS);
  if (r === null) throw new Unmeasured('the press the counts are timed from reached no listener: no mid-motion sample was taken');
  return midMotionCounts(motionCountsOf(r.counts), r.since, motionMs);
}

/** Case 9: a pick's opacities; Case 10: the move there and back is animated (the hook's screen centres). */
async function focusAndMotion(page, pick) {
  // the pick is clicked without the wait for the hook (it lists the selection after the move): the sample is timed from the press itself
  const driver = pageDriver(page, armPressClock, { type: 'pointerdown', on: 'app-scene-3d .scene' });
  const onCanvas = async () => ((await page.evaluate(() => window.__benchPressOn ?? null)) === 'canvas' ? pick.id : 'something other than the canvas');
  await pickOnTop({ ...driver, pressedOn: onCanvas }, pick.id);
  const mid = await countsAfterPress(page, FOCUS_MS);
  await settle();
  const selected = (await hookOf(page)).boxes.filter((b) => b.sel).map((b) => b.id);
  if (!selected.includes(pick.id)) throw new Unmeasured(`the press on ${pick.id} selected ${selected.join(', ') || 'no box'}`);
  checkRow('a pick is animated: boxes still moving between home and the plane at 260 ms (check:464; the scene\'s counts)', mid ? mid.moving : 'no counts read', '> 0 boxes', boxesMovingHold(mid));
  const h = await hookOf(page), lines = h.lines.filter((l) => !l.hidden);
  const other = lines.filter((l) => !l.focused).map((l) => l.op), focused = lines.filter((l) => l.focused).map((l) => l.op);
  const outside = h.boxes.filter((b) => b.visible && !b.sel).map((b) => b.op);
  checkRow('a pick: other lines at most 0.15 (check:386)', Math.max(0, ...other).toFixed(3), '<= 0.15', Math.max(0, ...other) <= 0.15 + 1e-3);
  reportRow('a pick: the selection\'s lines, least opacity (check:385)', Math.min(1, ...focused).toFixed(3));
  reportRow('a pick: boxes outside the neighbourhood, least opacity (check:387, shipped share 0.35 of the depth fade)', Math.min(1, ...outside).toFixed(3));
  await page.evaluate(armPressClock, { type: 'keydown', on: null });
  await page.keyboard.press('Escape');
  const back = await countsAfterPress(page, FOCUS_MS);
  await settle();
  checkRow('Escape is animated: boxes still on their way home at 260 ms (check:475; the scene\'s counts)', back ? back.moving : 'no counts read', '> 0 boxes', boxesMovingHold(back));
}

/** Case 11: flying through the boxes; the wheel never scrolls the page. */
async function flyThrough(page) {
  const box = await page.locator('app-scene-3d .scene').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const scrolled = () => page.evaluate(() => Math.max(window.scrollY, document.querySelector('.main')?.scrollTop ?? 0));
  const s0 = await scrolled();
  for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, -WHEEL_NOTCH); await wait(30); }
  await wait(200);
  // the boxes behind the camera, counted by the scene each frame it moves (the hook's boxes wait for it to stand still, D8; D2-5)
  const h = await hookOf(page), counts = motionCountsOf(h.counts);
  checkRow('flying forward: boxes behind the camera not drawn, others still drawn (check:520-521; the scene\'s counts)', counts ? `${counts.undrawn} not drawn, ${counts.shown} drawn` : 'no counts read', 'both > 0', flyingThroughHold(counts));
  checkRow('flying forward: the camera well inside (check:522)', `${h.cam.fly.toFixed(0)} px flown`, '> 0', h.cam.fly > 0);
  await page.keyboard.down('Control');
  for (let i = 0; i < 3; i++) await page.mouse.wheel(0, -WHEEL_NOTCH);
  await page.keyboard.up('Control');
  await wait(100);
  const s1 = await scrolled();
  checkRow('a plain or Ctrl wheel does not scroll the page (check:524)', `${s1 - s0} px`, '0 px', s1 === s0);
  await page.keyboard.press('Home'); await settle();
}

/** Case 12: Shift and the left button pan, and one finger turns, as the left drag it stands for does. */
async function pointerInputs(page) {
  const box = await page.locator('app-scene-3d .scene').boundingBox();
  const x0 = box.x + 80, y0 = box.y + box.height - 80;
  const a0 = await camOf(page);
  await drag(page, x0, y0, 60, 0, { shift: true });
  const a1 = await camOf(page);
  checkRow('Shift and the left button pan (check:561)', `pan ${(a1.px - a0.px).toFixed(1)}, turn ${(a1.turn - a0.turn).toFixed(2)}`, 'pan ~60, turn 0', Math.abs(a1.px - a0.px - 60) < 1.5 && Math.abs(a1.turn - a0.turn) < 0.01);
  const t0 = await camOf(page);
  await page.evaluate(([x, y]) => new Promise((res) => {
    const s = document.querySelector('app-scene-3d .scene');
    let cx = x, n = 0;
    const ev = (type, buttons) => s.dispatchEvent(new PointerEvent(type, { pointerId: 11, bubbles: true, clientX: cx, clientY: y, button: 0, buttons, isPrimary: true, pointerType: 'touch' }));
    ev('pointerdown', 1);
    const step = () => { cx += 5; ev('pointermove', 1); if (++n < 12) requestAnimationFrame(step); else { ev('pointerup', 0); requestAnimationFrame(() => res()); } };
    requestAnimationFrame(step);
  }), [x0, y0]);
  await frames(page);
  const t1 = await camOf(page), dpx = t1.px - t0.px, dturn = t1.turn - t0.turn;
  // one finger is a left drag, and a left drag turns (camera.spec "a left drag turns"): the mockup's "one finger pans" was dropped with the design
  checkRow('one finger on a touch screen turns, as a left drag does (check:564, changed)', `pan ${dpx.toFixed(1)}, turn ${dturn.toFixed(2)}`, 'turn != 0, pan 0', Math.abs(dturn) >= 0.01 && Math.abs(dpx) < 0.5);
  await page.keyboard.press('Home'); await settle();
}

/** Case 14: a selection's routes are still drawn after a turn, each with its points. */
async function routesAfterTurn(page, pick) {
  await clickBox(page, pick.id); await settle();
  const box = await page.locator('app-scene-3d .scene').boundingBox();
  await drag(page, box.x + 60, box.y + box.height - 60, 140, 0);
  await wait(200);
  const h = await hookOf(page), routed = h.lines.filter((l) => l.route), broken = routed.filter((l) => l.broken).length;
  checkRow('a selection\'s routes still drawn after a 35 degree turn (3d6:81,87)', `${routed.length} routed, ${broken} without points`, '> 0 routed, 0 broken', routed.length > 0 && broken === 0);
  await escape(page);
}

/** Case 16 and 17: the kind boxes, from the hook; their dashes and notes are drawn on the canvas and not read here. */
async function kindBoxes(page) {
  const h = await hookOf(page), kinds = h.boxes.filter((b) => b.kind !== null && b.type === null && b.visible);
  if (!kinds.length) throw new Unmeasured('no kind box was drawn on the y-flows space: its facts did not link');
  const pens = kinds.filter((k) => k.pen !== null).length;
  checkRow('kind boxes without a pencil (3d8:121,132; dash and note are drawn on the canvas, not on the hook)', `${kinds.length} boxes, pencils ${pens}`, '0 pencils', pens === 0);
  const kind = kinds.find((k) => k.atX !== null);
  if (kind) {
    await page.mouse.click(h.canvas.left + kind.atX, h.canvas.top + kind.atY); await settle();
    const on = (await hookOf(page)).boxes.filter((b) => b.sel).length;
    checkRow('a kind click brings its types forward (3d8:181)', `${on} boxes in the selection`, '> 0', on > 0);
    await escape(page);
  } else reportRow('a kind click brings its types forward (3d8:181)', 'no kind box with a point where the pick answers it');
  const line = (await hookOf(page)).lines.find((l) => l.link !== null && !l.hidden && l.atX !== null);
  if (line) {
    await page.mouse.move(h.canvas.left + line.atX, h.canvas.top + line.atY); await wait(150); await frames(page);
    const ends = (await hookOf(page)).boxes.filter((b) => b.end).length;
    checkRow('a kind line hovered outlines both ends (3d8:176)', `${ends} ends`, '2', ends === 2);
    await page.mouse.move(2, 2);
  } else reportRow('a kind line hovered outlines both ends (3d8:176)', 'no kind line drawn');
}

/** Case 18: a pencil on every type box the admin token may edit; where it sits is drawn on the canvas, and the hook carries no rectangle for it. */
async function pencils(page) {
  const h = await hookOf(page), types = h.boxes.filter((b) => b.type !== null && b.visible), n = types.filter((b) => b.pen !== null).length;
  // no pencil means the token holds no schema right, and the bench runs on an admin token: that fails the row, never reports it
  checkRow('a pencil on the type boxes (check:400-406; its place is not on the hook)', n ? `${n} of ${types.length} boxes` : 'no pencil drawn', 'pencils drawn', pencilsHold({ n, bad: 0 }));
}

/** Case 19: the kind colours the painter reads (the theme's tokens) stand out from the scene background. */
async function colours(page) {
  const c = await page.evaluate(() => {
    const rgbOf = (css) => { const e = document.createElement('span'); e.style.color = css; document.body.append(e); const v = getComputedStyle(e).color; e.remove(); return (v.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number); };
    let bgEl = document.querySelector('app-scene-3d .scene'), bg = getComputedStyle(bgEl).backgroundColor;
    while (bgEl && /rgba\(0, 0, 0, 0\)|transparent/.test(bg)) { bgEl = bgEl.parentElement; bg = bgEl ? getComputedStyle(bgEl).backgroundColor : 'rgb(0, 0, 0)'; }
    const host = getComputedStyle(document.querySelector('app-scene-3d'));
    const kinds = ['--kind-facts', '--kind-chrono', '--kind-files'].map((t) => ({ kind: t, rgb: rgbOf(host.getPropertyValue(t).trim()) }));
    return { bg: rgbOf(bg), kinds, swatches: [...document.querySelectorAll('.dm-switches .vb-swatch')].length };
  });
  const lum = (k) => contrastRatio(k.rgb, c.bg), worst = Math.min(...c.kinds.map(lum));
  checkRow('kind colours against the scene background (3d9:43,45; the tokens the painter draws with)', `${worst.toFixed(2)}:1`, '>= 4.5:1', worst >= 4.5);
  checkRow('kind colours distinct from each other, switch dots shown (3d9:42,104)', `distinct ${new Set(c.kinds.map((k) => k.rgb.join())).size === c.kinds.length}, ${c.swatches} dots`, 'distinct, 4 dots', new Set(c.kinds.map((k) => k.rgb.join())).size === c.kinds.length && c.swatches === 4);
}

/** Case 20 to 23: the bar, the side panels and their chrome, the scrollbars. */
async function chrome(page) {
  const b = await page.evaluate(() => {
    const r = (s) => document.querySelector(s)?.getBoundingClientRect();
    const pills = [...document.querySelectorAll('.dm-tools .vb-pill')].map((p) => p.getBoundingClientRect());
    const all = [...document.querySelectorAll('.dm-bar button, .dm-bar input')].map((e) => e.getBoundingClientRect()).filter((x) => x.width);
    let overlaps = 0;
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) { const a = all[i], c = all[j]; if (Math.min(a.right, c.right) - Math.max(a.left, c.left) > 1 && Math.min(a.bottom, c.bottom) - Math.max(a.top, c.top) > 1) overlaps++; }
    const stage = r('.dm-stage'), left = r('.dm-left'), right = r('.dm-right');
    const rails = [...document.querySelectorAll('app-side-panel .side-chevron')].map((c) => c.getBoundingClientRect());
    const scrolls = [...document.querySelectorAll('app-data-model-tab *')].filter((e) => !e.closest('.scene-hook') && e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY));
    return {
      pillH: Math.max(0, ...pills.map((p) => p.height)), overlaps, stageShare: stage ? stage.width / innerWidth : 0,
      leftDocked: !!left && !!stage && left.right <= stage.left + 1, rightDocked: !right || (!!stage && right.left >= stage.right - 1),
      chevrons: rails.length, sameSize: rails.every((c) => Math.abs(c.width - rails[0].width) < 0.5 && Math.abs(c.height - rails[0].height) < 0.5),
      scrollers: scrolls.map((e) => e.className || e.tagName.toLowerCase()), thin: scrolls.every((e) => getComputedStyle(e).scrollbarWidth === 'thin'),
    };
  });
  checkRow('bar buttons at most 24 px high (3d10:38)', `${b.pillH.toFixed(1)} px`, '<= 24 px', b.pillH <= 24);
  checkRow('nothing in the bar overlaps at 1280 px (3d9:148)', b.overlaps, '0', b.overlaps === 0);
  checkRow('the scene at least half the width with the panels open (3d7:74)', `${Math.round(b.stageShare * 100)} %`, '>= 50 %', b.stageShare >= 0.5);
  checkRow('statistics docked left of the scene, details right (3d7:70,77)', `left ${b.leftDocked}, right ${b.rightDocked}`, 'both', b.leftDocked && b.rightDocked);
  checkRow('both chevrons the same size (3d11:110)', `${b.chevrons} chevrons, same ${b.sameSize}`, 'same size', b.chevrons > 0 && b.sameSize);
  checkRow('scrollbars thin wherever content scrolls (3d11:144-168)', `${b.scrollers.length} scrolling: ${b.scrollers.join(', ') || 'none'}`, 'thin', b.thin);
  await page.setViewportSize({ width: 700, height: 900 }); await settle();
  const narrow = await page.evaluate(() => {
    const all = [...document.querySelectorAll('.dm-bar button, .dm-bar input')].map((e) => e.getBoundingClientRect()).filter((x) => x.width);
    let o = 0;
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) { const a = all[i], c = all[j]; if (Math.min(a.right, c.right) - Math.max(a.left, c.left) > 1 && Math.min(a.bottom, c.bottom) - Math.max(a.top, c.top) > 1) o++; }
    return o;
  });
  checkRow('nothing in the bar overlaps at 700 px (3d9:164)', narrow, '0', narrow === 0);
  await page.setViewportSize({ width: 390, height: 844 }); await settle();
  const over = await page.evaluate(() => { const s = document.querySelector('.main') ?? document.scrollingElement; return s.scrollWidth - s.clientWidth; });
  checkRow('nothing overflows across at 390 px (3d9:170)', `${over} px`, '0 px', over <= 0);
  await page.setViewportSize(VIEW); await settle();
  // a folded details panel stays folded across a deselect and a new selection (3d11:133)
  const first = (await boxesOf(page)).find((x) => x.clickable && !x.hidden);
  await clickBox(page, first.id); await settle();
  await page.locator('.dm-right .side-chevron').click();
  await escape(page);
  const again = (await boxesOf(page)).find((x) => x.clickable && !x.hidden && x.id !== first.id);
  await clickBox(page, again.id); await settle();
  const folded = await page.locator('.dm-right .side-chevron').getAttribute('aria-expanded');
  checkRow('a folded details panel stays folded across a new selection (3d11:133)', `aria-expanded ${folded}`, 'false', folded === 'false');
  await page.locator('.dm-right .side-chevron').click();
  await escape(page);
}

async function main() {
  const unsafe = unsafeBase(base, process.env.BENCH_ALLOW_INSTANCE);
  if (unsafe) throw new Unmeasured(`BENCH_BASE ${unsafe} (BENCH_ALLOW_INSTANCE is the override)`);
  if (!tokenFile) throw new Unmeasured('BENCH_TOKEN_FILE names no file: put an admin token of the scratch instance in a file outside the checkout');
  token = readFileSync(tokenFile, 'utf8').trim();

  const yflowsTypes = JSON.parse(readFileSync(new URL('../client/src/app/core/diagram-layout/yflows-model.fixture.json', import.meta.url), 'utf8')).names.length;
  const yflowsRecords = yflowsTypes * PER_TYPE;
  // the cloud counts the entities, and the facts too where it draws them; a space of the right count but other types is seeded again
  await ensureSpace(SPACES.yflows, [yflowsRecords, yflowsRecords + FACTS], seedYflows, { types: yflowsTypes });
  await ensureSpace(SPACES.t120, [T120.records], () => seedSyntheticGraph((entities) => bulk(SPACES.t120, { entities }), { records: T120.records, types: syntheticTypeNames(T120.types), inFlight: 2 }), { types: T120.types });
  await ensureSpace(T2000.space, [T2000.records], () => seedSyntheticGraph((entities) => bulk(T2000.space, { entities }), { records: T2000.records, types: syntheticTypeNames(T2000.types), inFlight: 4 }), { types: T2000.types });

  const { context, page, errors } = await browser();
  try {
    // the scene's hook (ythrilSceneHook) and the GPU recorder, before the app loads on every page the bench opens
    await context.addInitScript(() => { if (sessionStorage.getItem('dmBenchHook') !== '0') window.ythrilSceneHook = true; });
    await context.addInitScript(installGlRecorder);
    // picks are timed under reduced motion, set before the tab opens (the scene reads it once): see MOTION_REFUSAL
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await budgets(page, SPACES.yflows, yflowsTypes);
    await budgets(page, SPACES.t120, T120.types);
    await group(`${T2000.space}: opening`, () => openingOfALargeSpace(page));

    // the mockup's checks include the animated pick and Escape: motion back on, and the tab opened again so the scene reads it
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    // the routing steps of a pick on the 120-type space, whose pick froze the page before Q-1113 to Q-1115, and on the y-flows one
    for (const space of [SPACES.t120, SPACES.yflows]) {
      await group(`${space}: opening view`, async () => {
        await openTab(page, space);
        await geometry(page, `${space}: opening view`);
        await hoverPoints(page, `${space}: opening view`);
        await zoomedRows(page, `${space}: zoomed in from the opening view`);
      });
      await group(`${space}: routing and a selected view`, async () => {
        await openTab(page, space);
        const first = (await boxesOf(page)).find((b) => b.clickable && !b.hidden);
        if (!first) throw new Unmeasured(`no box of ${space} can be clicked in the opening view`);
        await routeStepTimes(page, first, space);
        // the pixel rows judge the same selected view on a page with the hook on (they read the hook's names): picked again, untimed
        await openTab(page, space);
        await clickBox(page, first.id);
        await routingEnded(page, first, space);
        await settle();
        await geometry(page, `${space}: a selected view, routed`);
        await hoverPoints(page, `${space}: a selected view, routed`);
        await escape(page);
      });
    }
    await group('y-flows: the mockup\'s checks', () => mockupChecks(page));
    // the colour probe reads the canvas itself: the drawing buffer is kept on the page opened from here on
    await page.evaluate(() => sessionStorage.setItem('dmBenchPreserve', '1'));
    for (const space of [SPACES.t120, SPACES.yflows]) {
      await group(`${space}: colours`, async () => {
        await openTab(page, space);
        await litColours(page, `${space}: opening view`);
        await focusBand(page, `${space}: opening view`);
        await faceText(page, `${space}: opening view`);
      });
    }
    checkRow('no console errors across load, orbit, picks, Escape and each switch (check:621 and 32 more)', errors.length ? `${errors.length}: ${errors.slice(0, 3).join(' | ')}` : 0, '0', errors.length === 0);
  } finally { await context.close(); }

  printRows();
  if (unmeasured.length) throw new Unmeasured(`${unmeasured.length} group(s) could not be measured:\n  ${unmeasured.join('\n  ')}`);
  return rows.some((r) => r.verdict === 'MISSED' || r.verdict === 'FAILED') ? 1 : 0;
}

/** The mockup's checks on the y-flows space, from its opening view. */
async function mockupChecks(page) {
    await openTab(page, SPACES.yflows);
    await depthAndCanvas(page);
    const box = await page.locator('app-scene-3d .scene').boundingBox();
    await drag(page, box.x + 60, box.y + box.height - 60, 240, 160);
    await geometry(page, 'y-flows: a turned view');
    await hoverPoints(page, 'y-flows: a turned view');
    await page.keyboard.press('Home'); await settle();
    const pick = (await boxesOf(page)).find((b) => b.id === 'Phase' && b.clickable) ?? (await boxesOf(page)).find((b) => b.clickable && !b.hidden);
    if (!pick) throw new Unmeasured('no box of the y-flows space can be clicked in the opening view');
    await focusAndMotion(page, pick);
    await flyThrough(page);
    await pointerInputs(page);
    await routesAfterTurn(page, (await boxesOf(page)).find((b) => b.id === pick.id) ?? pick);
    await kindBoxes(page);
    await pencils(page);
    await colours(page);
    await chrome(page);
    for (const sw of await page.locator('.dm-switches [role="switch"]').all()) { await sw.click(); await wait(150); await sw.click(); await wait(150); }
    await pageFits(page);
    await helpFold(page);
}

/** The table of the rows measured so far (also when a later measurement could not be taken, so the rows before it are kept). */
let printed = false;
function printRows() {
  if (printed) return;
  printed = true;
  console.log('| measure | value | expected | verdict |');
  console.log('|---|---|---|---|');
  for (const r of rows) console.log(`| ${r.measure} | ${r.value}${r.unit ? ` ${r.unit}` : ''} | ${r.expected} | ${r.verdict} |`);
  if (process.env.BENCH_OUT) writeFileSync(process.env.BENCH_OUT, JSON.stringify({ base, at: new Date().toISOString(), rows }, null, 1));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().then((code) => process.exit(code), (e) => {
    if (rows.length) printRows();
    console.error(`bench: ${e instanceof Unmeasured ? 'could not measure' : 'failed'}: ${e.message}`);
    process.exit(2);
  });
}
