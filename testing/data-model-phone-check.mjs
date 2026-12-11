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
 * - The shell's `.main` (the page's scroller, not documentElement: see testing/responsive-sweep.mjs) has a scrollWidth at most its clientWidth,
 *   and the drawing's right edge is at most the viewport's width.
 * - Every line's two ends lie on a face of a drawn box (within a pixel, in the drawing's own coordinates).
 * - Both panel headings can be scrolled into the viewport.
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
import { chromium } from 'playwright';

const SIZES = [[390, 844], [360, 780], [320, 640]];
/** The page's parts the check reads. The `pv-` ones are the phone view's own classes. */
const SEL = {
  main: '.main',
  view: 'app-data-model-phone-view',
  picker: 'select.pv-select',
  drawing: 'svg.pv-drawing',
  box: 'g.pv-box',
  boxRect: 'g.pv-box rect.pv-rect',
  line: 'polyline.pv-line',
  leftHeading: '.dm-left h2',
  rightHeading: '.dm-right h2',
};
/** A line end this close to a face is on it, in the drawing's units. */
const ON_FACE = 1;
const LOAD_MS = 30_000;

class Unmeasured extends Error {}

const base = process.env.PHONE_BASE ?? '';
const tokenFile = process.env.PHONE_TOKEN_FILE ?? '';
const space = process.env.PHONE_SPACE ?? '';

function safeBase(url) {
  if (!url) throw new Unmeasured('PHONE_BASE is not set');
  const u = new URL(url);
  if (process.env.PHONE_ALLOW_INSTANCE === url) return url;
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) throw new Unmeasured(`${url} is not loopback; set PHONE_ALLOW_INSTANCE to that base to allow it`);
  if (u.port === '3210') throw new Unmeasured(`${url} is the owner's instance port; set PHONE_ALLOW_INSTANCE to that base to allow it`);
  return url;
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
    const pts = l.getAttribute('points').trim().split(/\s+/).map((p) => p.split(',').map(Number));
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
    const fit = await page.evaluate((sel) => {
      const main = document.querySelector(sel.main), svg = document.querySelector(sel.drawing);
      return { main: main ? [main.scrollWidth, main.clientWidth] : null, right: svg ? svg.getBoundingClientRect().right : null, vw: window.innerWidth };
    }, SEL);
    if (!fit.main || fit.right === null) throw new Unmeasured(`${w}x${h}: no ${SEL.main} or no ${SEL.drawing}`);
    row('.main does not scroll sideways', fit.main[0] <= fit.main[1], `scrollWidth ${fit.main[0]}, clientWidth ${fit.main[1]}`);
    row('the drawing ends inside the viewport', fit.right <= fit.vw + 0.5, `right ${fit.right.toFixed(1)}, viewport ${fit.vw}`);
    const ends = await page.evaluate(offFaceEnds, { sel: SEL, on: ON_FACE });
    row('every line end is on a box face', ends.lines > 0 && ends.off.length === 0, `${ends.lines} lines, ${ends.boxes} boxes, off: ${ends.off.join(' ') || 'none'}`);
    for (const [name, s] of [['statistics heading reachable', SEL.leftHeading], ['details heading reachable', SEL.rightHeading]]) {
      const heading = page.locator(s).first();
      const found = (await heading.count()) > 0;
      if (found) await heading.scrollIntoViewIfNeeded();
      const seen = found && (await heading.evaluate((e) => { const r = e.getBoundingClientRect(); return r.bottom > 0 && r.top < window.innerHeight && r.width > 0; }));
      row(name, seen, found ? '' : `no ${s}`);
    }
  } finally {
    await ctx.close();
  }
  return rows;
}

async function main() {
  safeBase(base);
  if (!tokenFile || !space) throw new Unmeasured('PHONE_TOKEN_FILE and PHONE_SPACE are needed');
  const token = readFileSync(tokenFile, 'utf8').trim();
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

main().then((code) => process.exit(code), (e) => {
  console.error(e instanceof Unmeasured ? `not measured: ${e.message}` : e);
  process.exit(2);
});
