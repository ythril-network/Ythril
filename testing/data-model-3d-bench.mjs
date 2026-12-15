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
 * ## Running it
 *
 * 1. Boot a scratch instance built from the checkout under test, never the owner's own (`/verify` describes one). The bench refuses a base that
 *    is not loopback, and port 3210, unless BENCH_ALLOW_INSTANCE names that exact base.
 * 2. `npm run build:client` first, so the server serves the bundle under test.
 * 3. Put an admin token in a file outside the checkout and name it in BENCH_TOKEN_FILE.
 * 4. `BENCH_BASE=http://127.0.0.1:3270 BENCH_TOKEN_FILE=<file> BENCH_PROFILE_ROOT=<a scratch folder> node testing/data-model-3d-bench.mjs`
 *    It seeds both spaces once (suppressed embeddings, the bulk door), reuses them when their record and type counts match, seeds one again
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

/** The marks the scene writes, spelled as data-model-marks.ts spells them: a pick settled (its boxes landed, its first step drawn), and each routing step drawn. */
const SETTLED_MARK = 'data-model:selection-settled';
const STEP_MARK = 'data-model:route-step';
/** The routing's progress: written in each frame in which the router went on, with a new state to draw or not. */
const PROGRESS_MARK = 'data-model:route-progress';
/** How long a pick's routing may run before the bench stops watching its steps (the 120-type pick took up to 29 s before Q-1113 to Q-1115), ms. */
const ROUTING_LIMIT_MS = 60_000;

const BUDGET = { orbitFps: 50, pickMs: 450, progressGapMs: 1000, frameMs: 200 };
const VIEW = { width: 1280, height: 900 };
const SPACES = { yflows: 'bench-dm-yflows', t120: 'bench-dm-120' };
/** The y-flows-shaped space: this many records of each type, and this many facts linked to its first types (so the Memories box is drawn). */
const PER_TYPE = 3, FACTS = 4;
/** The 120-type space. */
const T120 = { types: 120, records: 2400 };

const ORBIT_MS = 5_000;
const PICK_SAMPLES = 5;
/** How long a pick may take to write its mark before the bench gives up on it, ms. */
const PICK_LIMIT_MS = 5_000;
/** The scene's own move times (look-defaults.ts: OPEN_MS, FOCUS_MS) and a margin, so a read after a move reads where it ended, ms. */
const OPEN_MS = 1200, FOCUS_MS = 700, SETTLE_MARGIN_MS = 300;
/** The mockup's sizes for the page-fits case. */
const FIT_SIZES = [[1280, 900], [1600, 1000], [1100, 700]];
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

/** Open the Data model tab on `space`; resolves once the boxes are drawn and the opening move has ended. */
async function openTab(page, space) {
  await page.goto(`${base}/brain?space=${encodeURIComponent(space)}&tab=data-model`);
  try { await page.waitForSelector('app-scene-3d .world .card', { timeout: 30_000 }); } catch {
    const shown = await page.locator('.dm-state, app-error-state').allInnerTexts().catch(() => []);
    throw new Unmeasured(`the Data model tab of ${space} drew no box; it showed: ${shown.join(' | ') || 'nothing'}`);
  }
  await wait(OPEN_MS + SETTLE_MARGIN_MS);
}

const settle = () => wait(FOCUS_MS + SETTLE_MARGIN_MS);
const escape = async (page) => { await page.keyboard.press('Escape'); await settle(); };

/** The camera as the world writes it. */
const camOf = (page) => page.evaluate(() => {
  const d = document.querySelector('app-scene-3d .world').dataset;
  return { turn: +d.turn, tilt: +d.tilt, zoom: +d.zoom, px: +d.px, py: +d.py, fly: +d.fly };
});

/**
 * The drawn type boxes in list (DOM) order with where a click on each lands: its screen centre when the box is on top there, else the first point
 * of a grid over the inner part of its drawn rect where it is (on 120 types the lines cover most boxes' centres: one box of 120 had its centre
 * clear after a pick, Q-1115 perf round 4), and whether there is such a point (`clickable`); `top` names what lies over its centre. `only` names
 * one box to read. Runs in the page.
 */
function boxesAt(only) {
  const GRID = 5, INNER = 0.7;
  const name = (t) => {
    const card = t?.closest?.('.card');
    if (card && !t.closest('.pen')) return card.dataset.node ?? 'a box';
    return t ? (t.classList?.[0] ?? t.tagName?.toLowerCase() ?? 'a node') : null;
  };
  const scene = document.querySelector('app-scene-3d .scene').getBoundingClientRect();
  const cards = [...document.querySelectorAll('app-scene-3d .world .card[data-type]')].filter((c) => only === null || c.dataset.node === only);
  return cards.map((c) => {
    const id = c.dataset.node, cx = scene.left + Number(c.dataset.sx), cy = scene.top + Number(c.dataset.sy), hidden = c.style.visibility === 'hidden';
    const centre = name(document.elementFromPoint(cx, cy));
    if (centre === id) return { id, x: cx, y: cy, hidden, clickable: true, top: id };
    const r = c.getBoundingClientRect();
    for (let i = 0; i < GRID; i++) for (let k = 0; k < GRID; k++) {
      const x = r.left + r.width * ((1 - INNER) / 2 + (INNER * (i + 0.5)) / GRID), y = r.top + r.height * ((1 - INNER) / 2 + (INNER * (k + 0.5)) / GRID);
      if (x >= scene.left && x <= scene.right && y >= scene.top && y <= scene.bottom && name(document.elementFromPoint(x, y)) === id) return { id, x, y, hidden, clickable: true, top: id };
    }
    return { id, x: cx, y: cy, hidden, clickable: false, top: centre };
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
 * pickOnTop's driver on a page. `prepare`, a function run in the page with `arg`, sets up before each arm what a caller watches (a timed pick's
 * press and marks). A box is named by its id, else what lies on top by its first class or its tag.
 */
const pageDriver = (page, prepare, arg) => ({
  settled: () => pageSettled(page),
  arm: async (id) => {
    if (prepare) await page.evaluate(prepare, arg);
    await page.evaluate(armPress);
    const [box] = await page.evaluate(boxesAt, id);
    return box && !box.hidden ? { x: box.x, y: box.y, top: box.top } : { x: 0, y: 0, top: null };
  },
  click: (x, y) => page.mouse.click(x, y),
  pressedOn: () => page.evaluate(() => window.__benchPressOn ?? null),
  undo: () => page.keyboard.press('Escape'),
});

/** In the page: a watch that names what the next press reaches, as boxesAt names what lies on top. */
function armPress() {
  window.__benchPressOn = undefined;
  document.addEventListener('pointerdown', (e) => {
    const card = e.target?.closest?.('.card');
    window.__benchPressOn = card && !e.target.closest('.pen') ? card.dataset.node ?? 'a box' : (e.target?.classList?.[0] ?? e.target?.tagName?.toLowerCase() ?? null);
  }, { once: true, capture: true });
}

/** Click box `id` when it is on top at the click (pickOnTop); `prepare` and `arg` as pageDriver's. */
const clickBox = (page, id, prepare, arg) => pickOnTop(pageDriver(page, prepare, arg), id);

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
 * A pick with motion on, watched until its routing ends (Q-1115): the time from the press to the settled mark (the boxes landed and the first
 * routing step drawn), the gaps between the route-step marks, and the longest animation frame from the press to the last step's mark. The
 * owner asked for progress seen each second or less: the longest gap between progress marks (BUDGET.progressGapMs) and the longest frame
 * (BUDGET.frameMs) are held checks (`routingRowsHold`); the first step's time and the gaps between route steps are reported.
 */
async function routeStepTimes(page, box, space) {
  await clickBox(page, box.id, ({ settled, step, progress }) => {
    performance.clearMarks(settled);
    performance.clearMarks(step);
    performance.clearMarks(progress);
    // each try's watch is its own: a watch of a try whose press went elsewhere starts no second frame count
    const tryNo = (window.__benchTry ?? 0) + 1;
    Object.assign(window, { __benchPress: null, __benchFrames: [], __benchStop: false, __benchTry: tryNo });
    document.querySelector('app-scene-3d .scene').addEventListener('pointerdown', () => {
      if (window.__benchTry !== tryNo) return;
      window.__benchPress = performance.now();
      let last = window.__benchPress;
      // each frame with the moment it ended (the page's own clock, the marks' clock), so the window can be cut at the last step's mark
      const tick = (t) => { window.__benchFrames.push({ end: t, ms: t - last }); last = t; if (!window.__benchStop) requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    }, { once: true, capture: true });
  }, { settled: SETTLED_MARK, step: STEP_MARK, progress: PROGRESS_MARK });
  try {
    // the routing has ended once its hairline is gone, after the first step has been drawn
    await page.waitForFunction((mark) => performance.getEntriesByName(mark, 'mark').length > 0 && !document.querySelector('app-scene-3d .route-hair'), SETTLED_MARK, { timeout: ROUTING_LIMIT_MS, polling: 100 });
  } catch {
    throw new Unmeasured(`a pick of ${box.id} on ${space} did not finish routing within ${ROUTING_LIMIT_MS} ms`);
  }
  const t = await page.evaluate(({ settled, step, progress }) => {
    window.__benchStop = true;
    const marks = (name) => performance.getEntriesByName(name, 'mark').map((e) => e.startTime);
    return { press: window.__benchPress, settled: performance.getEntriesByName(settled, 'mark')[0]?.startTime, steps: marks(step), progress: marks(progress), frames: window.__benchFrames };
  }, { settled: SETTLED_MARK, step: STEP_MARK, progress: PROGRESS_MARK });
  if (t.press === null || t.settled === undefined) throw new Unmeasured(`the pick of ${box.id} on ${space} reached no pointerdown or wrote no ${SETTLED_MARK} mark`);
  const gapsOf = (list) => list.slice(1).map((s, i) => s - list[i]);
  const stepGaps = gapsOf(t.steps), progressGaps = gapsOf(t.progress);
  const lastMark = Math.max(t.settled, ...t.steps, ...t.progress);
  // the window ends at the routing's last mark: the frames after it are the lines settling, not the routing, and the poll that saw the hairline go
  // came up to 100 ms later (review round 2, F8)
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
  let seen = 'no box read';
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
      continue;
    }
    picked.push(next.id);
    times.push(time);
    await settle();
  }
  if (times.length < PICK_SAMPLES) throw new Unmeasured(`only ${times.length} of ${PICK_SAMPLES} boxes could be picked (${seen})`);
  return { times, picked };
}

/** Median frames a second while a left drag turns the scene round. */
const orbitFps = (page, modifiers = {}) => sharedOrbitFps(page, { target: 'app-scene-3d .scene', ms: ORBIT_MS, shift: !!modifiers.shift });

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

/** Case 2, 3 and the pick budget on one space of `types` types, in a page that prefers reduced motion (see MOTION_REFUSAL). */
async function budgets(page, space, types) {
  await openTab(page, space);
  const drawn = (await boxesOf(page)).filter((b) => !b.hidden).length;
  checkRow(`${space}: type boxes drawn`, drawn, `${types}, one a type`, typeBoxesHold(drawn, types));
  const idle = await orbitFps(page);
  budgetRow(`${space}: orbit, nothing selected (median of 1 s windows)`, idle, BUDGET.orbitFps, 'fps', idle >= BUDGET.orbitFps);
  await page.keyboard.press('Home'); await settle();
  const { times, picked } = await picks(page);
  const pick = median(times);
  budgetRow(`${space}: pick to settled scene, reduced motion (median of ${times.length}: ${picked.join(', ')})`, Math.round(pick), BUDGET.pickMs, 'ms', pick <= BUDGET.pickMs);
  checkRow(`${space}: every pick a different box`, `${times.length} picks of ${new Set(picked).size} boxes`, `${PICK_SAMPLES} distinct`, picksHold(times, picked, PICK_SAMPLES));
  const busy = await orbitFps(page);
  budgetRow(`${space}: orbit, a box selected (3d6:86)`, busy, BUDGET.orbitFps, 'fps', busy >= BUDGET.orbitFps);
  await escape(page);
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

/** Case 5: text size, computed and as drawn. */
async function textSize(page) {
  const t = await page.evaluate(() => {
    const names = [...document.querySelectorAll('app-scene-3d .world .card .nm')].filter((n) => n.closest('.card').style.visibility !== 'hidden');
    return { css: Math.min(...names.map((n) => parseFloat(getComputedStyle(n).fontSize))), drawn: Math.min(...names.map((n) => n.getBoundingClientRect().height)) };
  });
  checkRow('name text: computed font size (check:136)', `${t.css} px`, '>= 11 px', t.css >= 11);
  checkRow('name text: height as drawn (check:136)', `${t.drawn.toFixed(1)} px`, '>= 7 px', t.drawn >= 7);
}

/** Case 6: the opening view's geometry, and the line ends on the drawn faces in the opening, a turned and a selected view. */
async function geometry(page, label) {
  return page.evaluate(() => {
    const cards = [...document.querySelectorAll('app-scene-3d .world .card')].filter((c) => c.style.visibility !== 'hidden');
    const rect = (c) => c.querySelector('.fc[data-face="front"]').getBoundingClientRect();
    const rects = new Map(cards.map((c) => [c.dataset.node, rect(c)]));
    let overlap = 0;
    const list = [...rects.values()];
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j], w = Math.min(a.right, b.right) - Math.max(a.left, b.left), h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (w > 0 && h > 0) overlap = Math.max(overlap, (w * h) / Math.min(a.width * a.height, b.width * b.height));
    }
    const scene = document.querySelector('app-scene-3d .scene').getBoundingClientRect();
    // how far a point is from a rectangle's outline: 0 on it
    const offOutline = (x, y, r) => { const dx = Math.max(r.left - x, 0, x - r.right), dy = Math.max(r.top - y, 0, y - r.bottom); const out = Math.hypot(dx, dy); return out > 0 ? out : Math.min(x - r.left, r.right - x, y - r.top, r.bottom - y); };
    let endOff = 0;
    for (const t of document.querySelectorAll('app-scene-3d .world .trace[data-pair]:not(.self)')) {
      if (t.dataset.hidden === '1') continue;
      for (const [k, id] of [['1', t.dataset.a], ['2', t.dataset.b]]) {
        const r = rects.get(id);
        if (r) endOff = Math.max(endOff, offOutline(scene.left + Number(t.dataset[`x${k}`]), scene.top + Number(t.dataset[`y${k}`]), r));
      }
    }
    // the world holds only what scene-3d.component.ts's template writes in it: its boxes (.card), lines (.trace) and counts (.lbl). The
    // mockup's board, grid and footprint were classes the shipped scene never writes, so counting them held over nothing: anything else in the
    // world is such a ground drawn under the boxes. NaN when no box is drawn, so the row cannot hold over an empty world.
    const world = document.querySelector('app-scene-3d .world');
    const kids = world ? [...world.children] : [];
    const board = kids.some((k) => k.classList.contains('card')) ? kids.filter((k) => !['card', 'trace', 'lbl'].some((c) => k.classList.contains(c))).length : Number.NaN;
    return { overlap, endOff, board };
  }).then((g) => {
    checkRow(`${label}: line ends on the drawn face (check:249)`, `${g.endOff.toFixed(2)} px`, '<= 2 px', g.endOff <= 2);
    return g;
  });
}

/** Case 7: a line behind a box is hidden by it at their crossing, and one in front is on top; Case 8: farther lines dimmer. */
async function depth(page) {
  const d = await page.evaluate(() => {
    const scene = document.querySelector('app-scene-3d .scene').getBoundingClientRect();
    const cards = [...document.querySelectorAll('app-scene-3d .world .card')].filter((c) => c.style.visibility !== 'hidden')
      .map((c) => ({ c, id: c.dataset.node, z: Number(c.dataset.depth), r: c.querySelector('.fc[data-face="front"]').getBoundingClientRect() }));
    let right = 0, wrong = 0;
    const lines = [...document.querySelectorAll('app-scene-3d .world .trace[data-pair]:not(.self):not(.routed)')].filter((t) => t.dataset.hidden !== '1');
    for (const t of lines) {
      const [x1, y1, x2, y2, z1, z2] = ['x1', 'y1', 'x2', 'y2', 'z1', 'z2'].map((k) => Number(t.dataset[k]));
      for (const u of [0.3, 0.5, 0.7]) {
        const x = scene.left + x1 + (x2 - x1) * u, y = scene.top + y1 + (y2 - y1) * u, z = z1 + (z2 - z1) * u;
        const over = cards.filter((k) => k.id !== t.dataset.a && k.id !== t.dataset.b && x > k.r.left + 2 && x < k.r.right - 2 && y > k.r.top + 2 && y < k.r.bottom - 2);
        if (!over.length) continue;
        const near = over.reduce((a, b) => (b.z > a.z ? b : a)), top = document.elementFromPoint(x, y);
        // a larger depth is nearer the viewer (scene-geometry.ts: the perspective scale grows with it)
        const lineOnTop = z > near.z, sawLine = !!top?.closest('.trace') && top.closest('.trace') === t;
        if (Math.abs(z - near.z) < 4) continue;
        if (lineOnTop === sawLine) right++; else wrong++;
      }
    }
    const ops = lines.map((t) => ({ z: (Number(t.dataset.z1) + Number(t.dataset.z2)) / 2, op: parseFloat(getComputedStyle(t).opacity) }));
    let dimmer = 0;
    for (const a of ops) for (const b of ops) if (a.z < b.z - 50 && a.op > b.op + 0.01) dimmer++;
    const lbls = [...document.querySelectorAll('app-scene-3d .world .lbl')].filter((l) => l.style.display !== 'none').map((l) => parseFloat(getComputedStyle(l).opacity));
    const face = (f) => { const e = document.querySelector(`app-scene-3d .world .card .fc[data-face="${f}"]`); return e ? getComputedStyle(e).backgroundColor : null; };
    return { right, wrong, dimmer, lblShare: lbls.length ? lbls.filter((o) => o > 0.5).length / lbls.length : -1, faces: [face('front'), face('left'), face('right'), face('top')] };
  });
  checkRow('hit test where a line and a box cross: the nearer one on top (check:186-189,353)', `${d.right} right, ${d.wrong} wrong`, '0 wrong, some crossings', d.wrong === 0 && d.right > 0);
  checkRow('farther lines dimmer (check:117)', d.dimmer, '0 nearer lines dimmer than a farther one', d.dimmer === 0);
  reportRow('counts drawn at opacity > 0.5 (3d8:78)', d.lblShare < 0 ? 'no count' : `${Math.round(d.lblShare * 100)} %`);
  reportRow('face shading at the shipped light: front, left, right, top colours (check:264,282-286)', d.faces.join(' | '));
}

/** Case 9: a pick's opacities; Case 10: the move there and back is animated. */
async function focusAndMotion(page, pick) {
  const at = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('app-scene-3d .world .card')].map((c) => [c.dataset.node, c.style.transform])));
  const home = await at();
  await clickBox(page, pick.id);
  await wait(260);
  const mid = await at();
  await settle();
  const end = await at();
  const moving = Object.keys(end).filter((id) => mid[id] !== end[id] && mid[id] !== home[id]).length;
  checkRow('a pick is animated: boxes still between home and the plane at 260 ms (check:464)', moving, '> 0 boxes', moving > 0);
  const o = await page.evaluate(() => {
    const op = (e) => parseFloat(getComputedStyle(e).opacity);
    const lines = [...document.querySelectorAll('app-scene-3d .world .trace[data-pair]:not(.self)')].filter((t) => t.dataset.hidden !== '1');
    const other = lines.filter((t) => !t.classList.contains('focused')).map((t) => (t.classList.contains('routed') ? Math.max(0, ...[...t.querySelectorAll('.seg')].map(op)) : op(t)));
    const focused = lines.filter((t) => t.classList.contains('focused')).map((t) => (t.classList.contains('routed') ? Math.min(1, ...[...t.querySelectorAll('.seg')].map(op)) : op(t)));
    const outside = [...document.querySelectorAll('app-scene-3d .world .card')].filter((c) => c.style.visibility !== 'hidden' && !c.classList.contains('sel'))
      .map((c) => op(c.querySelector('.fc[data-face="front"]')));
    return { other: Math.max(0, ...other), focused: Math.min(1, ...focused), outsideMin: Math.min(1, ...outside) };
  });
  checkRow('a pick: other lines at most 0.15 (check:386)', o.other.toFixed(3), '<= 0.15', o.other <= 0.15 + 1e-3);
  reportRow('a pick: the selection\'s lines, least opacity (check:385)', o.focused.toFixed(3));
  reportRow('a pick: boxes outside the neighbourhood, least opacity (check:387, shipped share 0.35 of the depth fade)', o.outsideMin.toFixed(3));
  await page.keyboard.press('Escape');
  await wait(260);
  const back = await at();
  await settle();
  const home2 = await at();
  const returning = Object.keys(home2).filter((id) => back[id] !== home2[id]).length;
  checkRow('Escape is animated: boxes still on their way home at 260 ms (check:475)', returning, '> 0 boxes', returning > 0);
}

/** Case 11: flying through the boxes; the wheel never scrolls the page. */
async function flyThrough(page) {
  const box = await page.locator('app-scene-3d .scene').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const scrolled = () => page.evaluate(() => Math.max(window.scrollY, document.querySelector('.main')?.scrollTop ?? 0));
  const s0 = await scrolled();
  for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, -WHEEL_NOTCH); await wait(30); }
  await wait(200);
  const f = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('app-scene-3d .world .card')];
    return { hidden: cards.filter((c) => c.style.visibility === 'hidden').length, drawn: cards.filter((c) => c.style.visibility !== 'hidden').length, fly: Number(document.querySelector('app-scene-3d .world').dataset.fly) };
  });
  checkRow('flying forward: boxes behind the camera not drawn, others still drawn (check:520-521)', `${f.hidden} hidden, ${f.drawn} drawn`, 'both > 0', f.hidden > 0 && f.drawn > 0);
  checkRow('flying forward: the camera well inside (check:522)', `${f.fly.toFixed(0)} px flown`, '> 0', f.fly > 0);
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
  const t = await page.evaluate(([x, y]) => new Promise((res) => {
    const s = document.querySelector('app-scene-3d .scene'), d = () => document.querySelector('app-scene-3d .world').dataset, b = { px: +d().px, turn: +d().turn };
    let cx = x, n = 0;
    const ev = (type, buttons) => s.dispatchEvent(new PointerEvent(type, { pointerId: 11, bubbles: true, clientX: cx, clientY: y, button: 0, buttons, isPrimary: true, pointerType: 'touch' }));
    ev('pointerdown', 1);
    const step = () => { cx += 5; ev('pointermove', 1); if (++n < 12) requestAnimationFrame(step); else { ev('pointerup', 0); requestAnimationFrame(() => res({ dpx: +d().px - b.px, dturn: +d().turn - b.turn })); } };
    requestAnimationFrame(step);
  }), [x0, y0]);
  // one finger is a left drag, and a left drag turns (camera.spec "a left drag turns"): the mockup's "one finger pans" was dropped with the design
  checkRow('one finger on a touch screen turns, as a left drag does (check:564, changed)', `pan ${t.dpx.toFixed(1)}, turn ${t.dturn.toFixed(2)}`, 'turn != 0, pan 0', Math.abs(t.dturn) >= 0.01 && Math.abs(t.dpx) < 0.5);
  await page.keyboard.press('Home'); await settle();
}

/** Case 14: a selection's routes stay right-angled after a turn and are still drawn. */
async function routesAfterTurn(page, pick) {
  await clickBox(page, pick.id); await settle();
  const box = await page.locator('app-scene-3d .scene').boundingBox();
  await drag(page, box.x + 60, box.y + box.height - 60, 140, 0);
  await wait(200);
  const r = await page.evaluate(() => {
    const routed = [...document.querySelectorAll('app-scene-3d .world .trace[data-route="1"]')];
    let slanted = 0;
    for (const t of routed) {
      const segs = [...t.querySelectorAll('.seg')];
      if (!segs.length) slanted++;
    }
    return { routed: routed.length, slanted };
  });
  checkRow('a selection\'s routes still drawn after a 35 degree turn (3d6:81,87)', `${r.routed} routed, ${r.slanted} without pieces`, '> 0 routed, 0 broken', r.routed > 0 && r.slanted === 0);
  await escape(page);
}

/** Case 16 and 17: the kind boxes. */
async function kindBoxes(page) {
  const k = await page.evaluate(() => {
    const kinds = [...document.querySelectorAll('app-scene-3d .world .card.kindbox')];
    const front = kinds.map((c) => getComputedStyle(c.querySelector('.fc[data-face="front"]')));
    return { n: kinds.length, dashed: front.every((s) => s.borderTopStyle === 'dashed'), pens: kinds.filter((c) => c.querySelector('.pen')).length, note: kinds.every((c) => !!c.querySelector('.note')?.textContent.trim()) };
  });
  if (!k.n) throw new Unmeasured('no kind box was drawn on the y-flows space: its facts did not link');
  checkRow('kind boxes dashed, no pencil, with their note (3d8:121,132)', `${k.n} boxes, dashed ${k.dashed}, pencils ${k.pens}, note ${k.note}`, 'dashed, 0 pencils, a note', k.dashed && k.pens === 0 && k.note);
  const kind = (await page.locator('app-scene-3d .world .card.kindbox').first().boundingBox());
  await page.mouse.click(kind.x + kind.width / 2, kind.y + kind.height / 2); await settle();
  const on = await page.evaluate(() => document.querySelectorAll('app-scene-3d .world .card.sel').length);
  checkRow('a kind click brings its types forward (3d8:181)', `${on} boxes in the selection`, '> 0', on > 0);
  await escape(page);
  const line = page.locator('app-scene-3d .world .trace[data-link]').first();
  if (await line.count()) {
    const lb = await line.boundingBox();
    await page.mouse.move(lb.x + lb.width / 2, lb.y + lb.height / 2); await wait(150);
    const ends = await page.evaluate(() => document.querySelectorAll('app-scene-3d .world .card.end').length);
    checkRow('a kind line hovered outlines both ends (3d8:176)', `${ends} ends`, '2', ends === 2);
    await page.mouse.move(2, 2);
  } else reportRow('a kind line hovered outlines both ends (3d8:176)', 'no kind line drawn');
}

/** Case 18: the pencil sits inside the header, right of the name, covering neither name nor count; none with no admin right is not checked here. */
async function pencils(page) {
  const p = await page.evaluate(() => {
    let bad = 0, n = 0;
    for (const c of document.querySelectorAll('app-scene-3d .world .card[data-type]')) {
      if (c.style.visibility === 'hidden') continue;
      const pen = c.querySelector('.pen'), head = c.querySelector('.head'), nm = c.querySelector('.nm'), cnt = c.querySelector('.cnt');
      if (!pen) continue;
      n++;
      const r = pen.getBoundingClientRect(), h = head.getBoundingClientRect(), a = nm.getBoundingClientRect(), b = cnt.getBoundingClientRect();
      const inside = r.left >= h.left - 1 && r.right <= h.right + 1 && r.top >= h.top - 1 && r.bottom <= h.bottom + 1;
      const covers = (x) => r.left < x.right - 1 && r.right > x.left + 1 && r.top < x.bottom - 1 && r.bottom > x.top + 1;
      if (!inside || covers(a) || covers(b) || r.left < a.left) bad++;
    }
    return { n, bad };
  });
  // no pencil means the token holds no schema right, and the bench runs on an admin token: that fails the row, never reports it
  checkRow('the pencil inside the header, covering neither name nor count (check:400-406)', p.n ? `${p.bad} of ${p.n} misplaced` : 'no pencil drawn', 'pencils drawn, 0 misplaced', pencilsHold(p));
}

/** Case 19: the kind colours stand out from the scene background. */
async function colours(page) {
  const c = await page.evaluate(() => {
    const rgb = (s) => (s.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
    const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
    const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    let bgEl = document.querySelector('app-scene-3d .scene'), bg = getComputedStyle(bgEl).backgroundColor;
    while (bgEl && /rgba\(0, 0, 0, 0\)|transparent/.test(bg)) { bgEl = bgEl.parentElement; bg = bgEl ? getComputedStyle(bgEl).backgroundColor : 'rgb(0, 0, 0)'; }
    const kinds = [...document.querySelectorAll('app-scene-3d .world .card.kindbox')].map((k) => ({ kind: k.dataset.kind, border: rgb(getComputedStyle(k.querySelector('.fc[data-face="front"]')).borderTopColor), text: rgb(getComputedStyle(k.querySelector('.nm')).color) }));
    const swatches = [...document.querySelectorAll('.dm-switches .vb-swatch')].map((s) => getComputedStyle(s).backgroundColor);
    return { kinds: kinds.map((k) => ({ kind: k.kind, line: ratio(k.border, rgb(bg)), text: ratio(k.text, rgb(bg)) })), distinct: new Set(kinds.map((k) => k.border.join())).size === kinds.length, swatches: swatches.length };
  });
  const worstLine = Math.min(...c.kinds.map((k) => k.line)), worstText = Math.min(...c.kinds.map((k) => k.text));
  checkRow('kind outlines against the scene background (3d9:43)', `${worstLine.toFixed(2)}:1`, '>= 3:1', worstLine >= 3);
  checkRow('kind names against the scene background (3d9:45)', `${worstText.toFixed(2)}:1`, '>= 4.5:1', worstText >= 4.5);
  checkRow('kind colours distinct from each other, switch dots shown (3d9:42,104)', `distinct ${c.distinct}, ${c.swatches} dots`, 'distinct, 4 dots', c.distinct && c.swatches === 4);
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
    const scrolls = [...document.querySelectorAll('app-data-model-tab *')].filter((e) => e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY));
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

  const { context, page, errors } = await browser();
  try {
    // picks are timed under reduced motion, set before the tab opens (the scene reads it once): see MOTION_REFUSAL
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await budgets(page, SPACES.yflows, yflowsTypes);
    await budgets(page, SPACES.t120, T120.types);

    // the mockup's checks include the animated pick and Escape: motion back on, and the tab opened again so the scene reads it
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    // the routing steps of a pick on the 120-type space, whose pick froze the page before Q-1113 to Q-1115, and on the y-flows one
    for (const space of [SPACES.t120, SPACES.yflows]) {
      await openTab(page, space);
      const first = (await boxesOf(page)).find((b) => b.clickable && !b.hidden);
      if (!first) throw new Unmeasured(`no box of ${space} can be clicked in the opening view`);
      await routeStepTimes(page, first, space);
      await escape(page);
    }
    await openTab(page, SPACES.yflows);
    const opening = await geometry(page, 'opening view');
    checkRow('opening view: worst overlap of two boxes on screen (check:62)', `${Math.round(opening.overlap * 100)} %`, '<= 25 %', opening.overlap <= 0.25);
    checkRow('no board, grid or footprint: the world holds only boxes, lines and counts (check:95)', opening.board, '0', opening.board === 0);
    await textSize(page);
    await depth(page);
    const box = await page.locator('app-scene-3d .scene').boundingBox();
    await drag(page, box.x + 60, box.y + box.height - 60, 240, 160);
    await geometry(page, 'a turned view');
    await page.keyboard.press('Home'); await settle();
    const pick = (await boxesOf(page)).find((b) => b.id === 'Phase' && b.clickable) ?? (await boxesOf(page)).find((b) => b.clickable && !b.hidden);
    if (!pick) throw new Unmeasured('no box of the y-flows space can be clicked in the opening view');
    await focusAndMotion(page, pick);
    await clickBox(page, pick.id); await settle();
    await geometry(page, 'a selected view');
    await escape(page);
    await flyThrough(page);
    await pointerInputs(page);
    await routesAfterTurn(page, (await boxesOf(page)).find((b) => b.id === pick.id) ?? pick);
    await kindBoxes(page);
    await pencils(page);
    await colours(page);
    await chrome(page);
    for (const sw of await page.locator('.dm-switches [role="switch"]').all()) { await sw.click(); await wait(150); await sw.click(); await wait(150); }
    await pageFits(page);
    checkRow('no console errors across load, orbit, picks, Escape and each switch (check:621 and 32 more)', errors.length ? `${errors.length}: ${errors.slice(0, 3).join(' | ')}` : 0, '0', errors.length === 0);
  } finally { await context.close(); }

  console.log('| measure | value | expected | verdict |');
  console.log('|---|---|---|---|');
  for (const r of rows) console.log(`| ${r.measure} | ${r.value}${r.unit ? ` ${r.unit}` : ''} | ${r.expected} | ${r.verdict} |`);
  if (process.env.BENCH_OUT) writeFileSync(process.env.BENCH_OUT, JSON.stringify({ base, at: new Date().toISOString(), rows }, null, 1));
  return rows.some((r) => r.verdict === 'MISSED' || r.verdict === 'FAILED') ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().then((code) => process.exit(code), (e) => {
    console.error(`bench: ${e instanceof Unmeasured ? 'could not measure' : 'failed'}: ${e.message}`);
    process.exit(2);
  });
}
