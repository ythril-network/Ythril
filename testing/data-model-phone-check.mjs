#!/usr/bin/env node
/**
 * The Data model tab on a phone (Q-1060, vet A6): the phone view fits the width, every line ends on a box, and both side panels are reachable.
 *
 * ## Why this cannot run on CI
 *
 * It measures layout, which only a browser does, and CI has no browser (as testing/graph-cloud-bench.mjs says). The client specs guard the
 * pure geometry (column-plane.spec.ts) and the component's DOM (phone-view.component.spec.ts); this checks what jsdom cannot lay out. Its table
 * goes into the pull request that changes the phone view.
 *
 * ## What it asserts, at 390x844, 360x780 and 320x640
 *
 * - The shell's `.main` (the page's scroller, not documentElement: see testing/responsive-sweep.mjs) has a scrollWidth at most its clientWidth.
 * - The names are drawn at `TEXT_FLOOR_PX` or more (`textScale`), and each name's drawn length fits the clip of its card (`namesPastTheirCard`);
 *   the standalone gate below exercises both rows' rules.
 * - Every line's two ends lie on a face of a drawn box (within a pixel, in the drawing's own coordinates); a type with no joins has no line, and
 *   holds (`lineEndsHold`).
 * - Each panel's bar, once scrolled into view, is the topmost element at its centre, so a tap on it reaches it and not the bar of the other panel
 *   (`barTappable`; the first version only checked that the bar's box lay in the viewport, which two bars at one place both did).
 * - The selected box, focused by the keyboard, is drawn thicker than unfocused (`focusRingShows`): the focus ring shows on the box the Tab stop
 *   lands on first, which a later CSS rule of the selected box once overrode.
 * - It reports the time from a pick in the picker to the redrawn view (no budget: reported).
 * testing/standalone/the-data-model-phone-check-reads-the-view.test.js holds the `pv-` classes below to the ones the component writes.
 *
 * ## Running it
 *
 * 1. Boot a scratch instance built from the checkout under test, never the owner's own (`/verify` describes one). The check refuses a base that is
 *    not loopback, and port 3210, unless PHONE_ALLOW_INSTANCE names that exact base.
 * 2. `npm run build:client` first, so the server serves the bundle under test.
 * 3. Put an admin token in a file outside the checkout and name it in PHONE_TOKEN_FILE; name a space with types in PHONE_SPACE.
 * 4. `PHONE_BASE=http://127.0.0.1:3270 PHONE_TOKEN_FILE=<file> PHONE_SPACE=<id> node testing/data-model-phone-check.mjs`
 *
 * Needs `playwright` available and Edge installed (`channel: 'msedge'`), as testing/ux-drift-sweep.mjs does.
 *
 * Exit 0: every assertion held at every size. 1: one failed, named in the table. 2: a measurement could not be taken; never a pass.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Unmeasured } from './_shared/bench-browser.mjs';
import { waitFor } from './_shared/wait-for.mjs';
import { unsafeBase } from './_shared/scratch-base.mjs';

const SIZES = [[390, 844], [360, 780], [320, 640]];
/** The page's parts the check reads. The `pv-` ones are the phone view's own classes. */
const SEL = {
  main: '.main',
  view: 'app-data-model-phone-view',
  picker: 'select.pv-select',
  drawing: 'svg.pv-drawing',
  box: 'g.pv-box',
  boxRect: 'g.pv-box rect.pv-rect',
  clip: 'svg.pv-clip',
  name: 'text.pv-name',
  line: 'polyline.pv-line',
  /** The routing's hairline (Q-1115): there while the lines are still routed. */
  routeHair: '.route-hair',
  /** A line still shooting or morphing. */
  movingLine: 'polyline.pv-line[data-motion]',
  boxSelected: 'g.pv-box[aria-current="true"]',
  leftBar: '.dm-left .side-head',
  rightBar: '.dm-right .side-head',
};
/** A line end this close to a face is on it, in the drawing's units. */
const ON_FACE = 1;
/** The size the phone view draws a box's name at in its own units, px (phone-view.component.ts, `.pv-name`). */
export const NAME_PX = 12;
/** The least size a name may be drawn at on the page, px: the floor the design accepts at 320 px (vet C10, 9.4 px there). */
export const TEXT_FLOOR_PX = 9;
/** Half a pixel of rounding in a measured text length. */
const LENGTH_SLACK = 0.5;

/**
 * The size a name is drawn at: the drawing's laid-out width over its viewBox width, times the name's own size. It fails below the floor, and
 * for a drawing with no width or no viewBox, which is not measured. (The row it replaces, "the drawing ends inside the viewport", could not
 * fail: the drawing is 100% wide and its viewBox scales to fit, so a plane three times too wide only drew smaller.)
 */
export function textScale({ drawnWidth, viewBoxWidth }) {
  const px = (drawnWidth / viewBoxWidth) * NAME_PX;
  return { px, ok: Number.isFinite(px) && drawnWidth > 0 && viewBoxWidth > 0 && px >= TEXT_FLOOR_PX };
}

/** The names whose drawn length passes the room their card's clip leaves, and any whose length was not measured. */
export function namesPastTheirCard(cards) {
  return cards.filter((c) => !(c.length <= c.room + LENGTH_SLACK)).map((c) => c.name);
}

/** In the page: each box's name as drawn, its measured length, and the width of the clip it stands in. */
function nameLengths({ sel }) {
  return [...document.querySelectorAll(sel.box)].map((g) => {
    const text = g.querySelector(sel.name), clip = g.querySelector(sel.clip);
    return { name: text?.textContent ?? '', length: text ? text.getComputedTextLength() : Number.NaN, room: clip ? +clip.getAttribute('width') : Number.NaN };
  });
}
const LOAD_MS = 30_000;
/** How often the page is asked whether the routing has ended, ms. */
const ROUTING_POLL_MS = 100;

const base = process.env.PHONE_BASE ?? '';
const tokenFile = process.env.PHONE_TOKEN_FILE ?? '';
const space = process.env.PHONE_SPACE ?? '';

/** The base the check may drive: loopback and not the owner's port, by the shared guard (`unsafeBase`), unless `allowed` names that exact base. */
export function checkedBase(url, allowed = process.env.PHONE_ALLOW_INSTANCE) {
  if (!url) throw new Unmeasured('PHONE_BASE is not set');
  const unsafe = unsafeBase(url, allowed);
  if (unsafe) throw new Unmeasured(`${unsafe} (PHONE_ALLOW_INSTANCE is the override)`);
  return url;
}

/**
 * Whether a line-end row holds: no end lies off a box face, and the drawing has a line wherever one is owed. A type with no joins draws one box
 * and no line, and holds (the first version needed a line, and failed every single-type space); two or more boxes with no line between them
 * do not, and neither does a drawing with no box at all.
 */
export function lineEndsHold({ lines, boxes, off }) {
  return boxes >= 1 && off.length === 0 && (lines > 0 || boxes < 2);
}

/**
 * Whether a panel's bar can be tapped, measured once it is scrolled into view: it has a box whose centre is on the screen, and the element at
 * that centre is the bar or inside it. Two bars drawn at one place (drive DR1: both panels 0 high at one y) each lay inside the viewport, and a
 * tap on one reached the other.
 */
export function barTappable({ box, viewportHeight, topmostInBar }) {
  if (!box || !(box.width > 0) || !(box.height > 0) || !(viewportHeight > 0)) return false;
  const centre = (box.top + box.bottom) / 2;
  return centre >= 0 && centre < viewportHeight && topmostInBar === true;
}

/** Whether the focus ring shows: the box is drawn thicker focused than unfocused, both measured. */
export function focusRingShows({ before, after }) {
  return Number.isFinite(before) && Number.isFinite(after) && after > before;
}

/** In the page: where a panel's bar is, and whether the element at its centre is inside it. */
function barProbe({ sel }) {
  const bar = document.querySelector(sel);
  if (!bar) return { box: null };
  const r = bar.getBoundingClientRect(), at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return { box: { top: r.top, bottom: r.bottom, width: r.width, height: r.height }, viewportHeight: window.innerHeight, topmostInBar: at ? bar.contains(at) : false };
}

/** In the page: the computed stroke width of the selected box's rectangle, and whether the focus is on that box. */
function selectedStroke({ sel }) {
  const g = document.querySelector(sel.boxSelected), rect = g?.querySelector('rect.pv-rect');
  return { width: rect ? Number.parseFloat(getComputedStyle(rect).strokeWidth) : Number.NaN, focused: !!g && document.activeElement === g };
}

/**
 * Whether the lines are drawn as the router left them: no hairline (steps still come) and no line moving (a shot not yet landed, a morph not
 * yet arrived). A line is read only then (drive D4: a shot that had not left carried no points). Counts that were not read are not an end.
 */
export function routingEnded({ hairs, moving }) {
  return hairs === 0 && moving === 0;
}

/** Waits (the shared `waitFor`) until the page's `routingEnded`; a routing that never ends is a measurement not taken. */
async function waitRoutingEnded(page, label) {
  const counts = () => page.evaluate(({ hair, moving }) => ({ hairs: document.querySelectorAll(hair).length, moving: document.querySelectorAll(moving).length }), { hair: SEL.routeHair, moving: SEL.movingLine });
  try {
    await waitFor(async () => routingEnded(await counts()), LOAD_MS, ROUTING_POLL_MS, undefined, { what: `the routing to end at ${label}` });
  } catch (e) {
    throw new Unmeasured(`${label}: the routing did not end within ${LOAD_MS} ms (${e instanceof Error ? e.message : String(e)})`);
  }
}

/** In the page: every line end, as drawing coordinates, against every box rectangle; answers the ends that are on no face. */
function offFaceEnds({ sel, on }) {
  const rects = [...document.querySelectorAll(sel.boxRect)].map((r) => ({ x: +r.getAttribute('x'), y: +r.getAttribute('y'), w: +r.getAttribute('width'), h: +r.getAttribute('height') }));
  const onFace = ([px, py], b) => {
    const inX = px >= b.x - on && px <= b.x + b.w + on, inY = py >= b.y - on && py <= b.y + b.h + on;
    return (inY && (Math.abs(px - b.x) <= on || Math.abs(px - b.x - b.w) <= on)) || (inX && (Math.abs(py - b.y) <= on || Math.abs(py - b.y - b.h) <= on));
  };
  const out = [];
  let lines = 0;
  for (const l of document.querySelectorAll(sel.line)) {
    lines++;
    const raw = (l.getAttribute('points') ?? '').trim();
    // a line with no points is a line that was not read: a failed row, never a crash and never skipped
    if (!raw) { out.push('no points'); continue; }
    const pts = raw.split(/\s+/).map((p) => p.split(',').map(Number));
    for (const end of [pts[0], pts.at(-1)]) if (!rects.some((b) => onFace(end, b))) out.push(end.join(','));
  }
  return { lines, boxes: rects.length, off: out };
}

async function checkSize(browser, token, [w, h]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h } });
  await ctx.addInitScript((t) => { try { localStorage.setItem('ythril_token', t); } catch { /* storage is a convenience */ } }, token);
  const page = await ctx.newPage();
  const rows = [];
  const row = (name, ok, detail) => rows.push({ size: `${w}x${h}`, name, ok, detail });
  try {
    await page.goto(`${base}/brain?space=${encodeURIComponent(space)}&tab=data-model`, { timeout: LOAD_MS });
    await page.waitForSelector(SEL.picker, { timeout: LOAD_MS }).catch(() => { throw new Unmeasured(`${w}x${h}: no ${SEL.picker}`); });
    const picker = page.locator(SEL.picker);
    const values = await picker.locator('option').evaluateAll((os) => os.map((o) => o.value).filter((v) => /^\d+$/.test(v)));
    if (!values.length) throw new Unmeasured(`${w}x${h}: the picker lists no type`);
    const t0 = Date.now();
    await picker.selectOption(values[0]);
    await page.waitForSelector(`${SEL.box}[aria-current="true"]`, { timeout: LOAD_MS });
    row('pick to redrawn view, ms', true, Date.now() - t0);
    // the lines are read once the routing has ended: while it runs, a shot that has not left has no points yet (drive D4)
    await waitRoutingEnded(page, `${w}x${h}`);
    const fit = await page.evaluate((sel) => {
      const main = document.querySelector(sel.main), svg = document.querySelector(sel.drawing);
      return {
        main: main ? [main.scrollWidth, main.clientWidth] : null,
        drawnWidth: svg ? svg.getBoundingClientRect().width : null,
        viewBoxWidth: svg ? Number((svg.getAttribute('viewBox') ?? '').split(/\s+/)[2]) : null,
      };
    }, SEL);
    if (!fit.main || fit.drawnWidth === null) throw new Unmeasured(`${w}x${h}: no ${SEL.main} or no ${SEL.drawing}`);
    row('.main does not scroll sideways', fit.main[0] <= fit.main[1], `scrollWidth ${fit.main[0]}, clientWidth ${fit.main[1]}`);
    const scale = textScale(fit);
    row(`names drawn at ${TEXT_FLOOR_PX} px or more`, scale.ok, `${scale.px.toFixed(1)} px (drawn ${fit.drawnWidth.toFixed(1)} px wide, viewBox ${fit.viewBoxWidth})`);
    const past = namesPastTheirCard(await page.evaluate(nameLengths, { sel: SEL }));
    row('every name fits its card', past.length === 0, past.length ? `past their card: ${past.join(', ')}` : '');
    const ends = await page.evaluate(offFaceEnds, { sel: SEL, on: ON_FACE });
    row('every line end is on a box face', lineEndsHold(ends), `${ends.lines} lines, ${ends.boxes} boxes, off: ${ends.off.join(' ') || 'none'}`);
    for (const [name, s] of [['statistics bar is the topmost element at its centre', SEL.leftBar], ['details bar is the topmost element at its centre', SEL.rightBar]]) {
      const bar = page.locator(s).first();
      const found = (await bar.count()) > 0;
      if (found) await bar.scrollIntoViewIfNeeded();
      const probe = await page.evaluate(barProbe, { sel: s });
      row(name, barTappable(probe), found ? `centre ${probe.box ? Math.round((probe.box.top + probe.box.bottom) / 2) : '-'} of ${probe.viewportHeight} px, topmost in the bar: ${probe.topmostInBar}` : `no ${s}`);
    }
    // from the picker, Tab goes to the drawing's one Tab stop, the selected box, by the keyboard, so :focus-visible applies
    await picker.focus();
    const unfocused = await page.evaluate(selectedStroke, { sel: SEL });
    await page.keyboard.press('Tab');
    const focused = await page.evaluate(selectedStroke, { sel: SEL });
    row('the selected box is drawn thicker focused than unfocused', focusRingShows({ before: unfocused.width, after: focused.focused ? focused.width : Number.NaN }),
      `${unfocused.width} px unfocused, ${focused.width} px ${focused.focused ? 'focused' : 'with the focus elsewhere'}`);
  } finally {
    await ctx.close();
  }
  return rows;
}

async function main() {
  checkedBase(base);
  if (!tokenFile || !space) throw new Unmeasured('PHONE_TOKEN_FILE and PHONE_SPACE are needed');
  const token = readFileSync(tokenFile, 'utf8').trim();
  // loaded here, not at the top: the standalone gate imports this file's pure rows with no browser installed
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? 'msedge' });
  const rows = [];
  try {
    for (const size of SIZES) rows.push(...(await checkSize(browser, token, size)));
  } finally {
    await browser.close();
  }
  console.log('| size | check | holds | detail |\n|---|---|---|---|');
  for (const r of rows) console.log(`| ${r.size} | ${r.name} | ${r.ok ? 'yes' : 'NO'} | ${r.detail} |`);
  return rows.every((r) => r.ok) ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().then((code) => process.exit(code), (e) => {
    console.error(e instanceof Unmeasured ? `not measured: ${e.message}` : e);
    process.exit(2);
  });
}
