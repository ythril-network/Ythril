#!/usr/bin/env node
/**
 * The Graph tab's browser bench: first picture, first open, orbit, click to panel and heap, against the owner's budgets (DEC-F48-2).
 *
 * ## Why this cannot run on CI
 *
 * Frame rate and first picture depend on the GPU, and CI has no browser. The client unit tests guard the pure modules' share of the same
 * budgets (client/src/app/core/graph-cloud/budgets.spec.ts, cloud.spec.ts, layout.worker.spec.ts); this measures what only a browser on real
 * hardware shows, and its table goes into the pull request that changes the cloud.
 *
 * ## The budgets (DEC-F48-2, the owner's answer of 2026-12-04; reference machine RTX 4080, Edge, the instance on localhost)
 *
 * - first picture with a cached layout: at most 500 ms at 20k records and 1,500 ms at 100k;
 * - first open of a never-seen 20k space: the cloud visible within 1 s, its layout settled within 60 s;
 * - orbit: a median of at least 60 frames a second at 100k;
 * - click to panel header: at most 50 ms at 100k;
 * - the compact read: at most 2 MB raw at 20k.
 * The y-flows space (1,946 records) and the heap are measured and reported with no budget.
 *
 * ## How it measures
 *
 * The tab writes two W3C User Timing marks (client/src/app/pages/graph/graph-cloud-marks.ts): `graph-cloud:first-picture` at its first draw and
 * `graph-cloud:layout-settled` when the final positions are shown, each once per load. A mark's `startTime` is milliseconds from the page's
 * navigation, so a load of `/brain?space=<id>&tab=graph` times the whole open. testing/standalone/the-graph-cloud-bench-reads-the-marks-the-tab-
 * writes.test.js holds the names below equal to the tab's.
 * Each timed row is the median of several samples (CACHED_SAMPLES, FIRST_OPEN_SAMPLES, CLICK_SAMPLES), and the row says how many.
 * - Cached first picture: the space is opened once and its layout left to settle (the tab stores it), then opened again in the same profile.
 * - First open: a fresh browser profile for each sample, so no layout of the 20k space is stored; the profile opens the Graph tab on the small
 *   space first, so the tab's code is cached as for anyone who has used it (the budget names a never-seen space, not a never-seen app).
 * - Orbit: the pointer drags across the canvas for 5 s while the page counts animation frames; the median of the 1 s windows.
 * - Click to panel: a click near the canvas centre of the whole 100k cloud, timed in the page from the pointer press to the record panel's
 *   header (`h2.rec-name`) in the document; an empty spot is retried on a spiral, and only a click that opens a panel is timed.
 * - Heap: `performance.memory.usedJSHeapSize` after the cached open.
 *
 * ## Running it
 *
 * 1. Boot a scratch instance built from the checkout under test, never the owner's own (`/verify` describes one). The bench refuses a base that
 *    is not loopback, and port 3210, unless BENCH_ALLOW_INSTANCE names that exact base. Give its store no CPU cap, as production has none: the
 *    test stack holds its Mongo to one CPU (`YTHRIL_TEST_MONGO_CPUS`, default 1.0), and on one CPU a cached open's 304 beside the page's
 *    /stats calls took 95-138 ms against 30 ms on four (bundle-452). Set `YTHRIL_TEST_MONGO_CPUS` when the store is a test-stack one.
 * 2. `npm run build:client` first, so the server serves the bundle under test.
 * 3. Put an admin token in a file outside the checkout and name it in BENCH_TOKEN_FILE.
 * 4. `BENCH_BASE=http://127.0.0.1:3270 BENCH_TOKEN_FILE=<file> BENCH_PROFILE_ROOT=<a scratch folder> node testing/graph-cloud-bench.mjs`
 *    It seeds `bench-yflows`, `bench-20k` and `bench-100k` once (suppressed embeddings, the bulk door), reuses them when their counts match,
 *    and refuses one whose count does not. BENCH_OUT=<file> also writes the table as JSON.
 *
 * Needs `playwright` available and Edge installed (`channel: 'msedge'` avoids a browser download), as testing/ux-drift-sweep.mjs does.
 *
 * Exit 0: every budget met. 1: a budget missed, named in the table. 2: a measurement could not be taken (a mark that never came, a refused
 * seed, an unsafe base), named on stderr; never a pass.
 */
import { chromium } from 'playwright';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { BULK_BATCH, seedSyntheticGraph } from './_shared/synthetic-graph-seed.mjs';
import { unsafeBase } from './_shared/scratch-base.mjs';

/** The marks the tab writes, spelled as graph-cloud-marks.ts spells them. */
const MARKS = { firstPicture: 'graph-cloud:first-picture', layoutSettled: 'graph-cloud:layout-settled' };

/** DEC-F48-2's browser budgets. */
const BUDGET = {
  cachedPicture20kMs: 500,
  cachedPicture100kMs: 1500,
  firstOpenVisibleMs: 1000,
  firstOpenSettledMs: 60_000,
  orbitFps: 60,
  clickToPanelMs: 50,
  compactReadBytes: 2_000_000,
};

const SPACES = { yflows: 'bench-yflows', k20: 'bench-20k', k100: 'bench-100k' };
const RECORDS = { k20: 20_000, k100: 100_000 };

/** How long a layout may take to settle before the bench gives up: a never-seen 100k space is laid out once, which can take minutes. */
const SETTLE_LIMIT_MS = Number(process.env.BENCH_SETTLE_LIMIT_MS ?? 20 * 60_000);
const PICTURE_LIMIT_MS = 120_000;
const ORBIT_MS = 5_000;
const CLICK_TRIES = 40;
/**
 * Samples behind each timed row, whose median is the row's value: one sample flipped a verdict between two runs of the same build
 * (bundle-442: the cached 100k picture read 1414 ms, then 1635 ms; the first click of a page pays for compiling the click path).
 */
const CACHED_SAMPLES = 5, FIRST_OPEN_SAMPLES = 3, CLICK_SAMPLES = 5;

/** The median of `values` (the mean of the two middle ones for an even count); a row is never built on no sample. */
function median(values) {
  if (values.length === 0) throw new Unmeasured('a median of no samples');
  const s = [...values].sort((a, b) => a - b), mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** A measurement that could not be taken: exit 2, never a pass. */
class Unmeasured extends Error {}

const base = (process.env.BENCH_BASE ?? 'http://127.0.0.1:3270').replace(/\/$/, '');
const tokenFile = process.env.BENCH_TOKEN_FILE;
const profileRoot = process.env.BENCH_PROFILE_ROOT ?? os.tmpdir();

let token = '';

async function api(method, route, body) {
  let r;
  try {
    r = await fetch(`${base}${route}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) {
    // a bare "fetch failed" names no request: say which call found no instance
    throw new Unmeasured(`${method} ${route}: no answer from ${base} (${e.cause?.message ?? e.message})`);
  }
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* a body that is not JSON is read as text */ }
  return { status: r.status, text, json };
}

/** One bulk call that must land whole. */
async function bulk(space, payload) {
  const r = await api('POST', `/api/brain/spaces/${encodeURIComponent(space)}/bulk`, payload);
  if (![200, 201, 207].includes(r.status) || (r.json?.errors?.length ?? 0) > 0) {
    throw new Unmeasured(`seeding ${space}: ${r.status} ${r.text.slice(0, 300)}`);
  }
  return r.json;
}

/** The space's cloud as the route answers it, and its raw size. */
async function cloudOf(space) {
  const r = await api('GET', `/api/brain/spaces/${encodeURIComponent(space)}/graph-cloud`);
  return { status: r.status, bytes: Buffer.byteLength(r.text, 'utf8'), body: r.json };
}

/** A space holding `count` records: reused when it holds them, made and seeded when absent, refused when it holds another count. */
async function ensureSpace(space, count, seed) {
  const have = await cloudOf(space);
  if (have.status === 200) {
    const n = have.body?.ids?.length ?? -1;
    if (n === count) return;
    throw new Unmeasured(`${space} exists with ${n} records, not ${count}: remove it or use another instance`);
  }
  const made = await api('POST', '/api/spaces', { id: space, label: space });
  if (made.status !== 201) throw new Unmeasured(`creating ${space}: ${made.status} ${made.text.slice(0, 300)}`);
  try {
    // The space embeds nothing. An edge written in its record's own `edges` takes no suppressEmbeddings of its own, so without this the first
    // run queued 192,000 edge embeddings, and the embedding worker loaded the instance through every measurement after the seed.
    const quiet = await api('PATCH', `/api/spaces/${encodeURIComponent(space)}`, { meta: { suppressEmbeddings: true } });
    if (quiet.status !== 200) throw new Unmeasured(`suppressing embeddings on ${space}: ${quiet.status} ${quiet.text.slice(0, 300)}`);
    console.error(`bench: seeding ${space} with ${count} records`);
    await seed();
    const n = (await cloudOf(space)).body?.ids?.length;
    if (n !== count) throw new Unmeasured(`${space} holds ${n} records after seeding, not ${count}`);
  } catch (err) {
    // A space this run made and could not fill is removed: left behind, it refuses every later run "exists with 0 records" (bundle-452,
    // when the fixture was not beside the bench). Only a space made here is removed, and only on the scratch base checked above.
    const gone = await api('DELETE', `/api/spaces/${encodeURIComponent(space)}`, { confirm: true });
    if (gone.status !== 204) console.error(`bench: could not remove the half-seeded ${space} (${gone.status}): remove it by hand`);
    throw err;
  }
}

/** The y-flows export the cloud specs use: every record, then every edge between them. */
async function seedYflows() {
  // beside the client specs that use it, found from this file and not from the working folder, so the bench runs from anywhere
  const fixture = JSON.parse(readFileSync(new URL('../client/src/app/core/graph-cloud/yflows-cloud.fixture.json', import.meta.url), 'utf8'));
  const ids = new Array(fixture.ids.length);
  for (let start = 0; start < fixture.ids.length; start += BULK_BATCH) {
    const entities = fixture.names.slice(start, start + BULK_BATCH).map((name, k) => ({
      $ref: `y${start + k}`, name, type: fixture.types[fixture.type[start + k]], suppressEmbeddings: true,
    }));
    const answer = await bulk(SPACES.yflows, { entities });
    for (const e of entities) ids[Number(e.$ref.slice(1))] = answer.refs[e.$ref].id;
  }
  const edges = [];
  for (let e = 0; e < fixture.edgeLabel.length; e++) {
    edges.push({ from: ids[fixture.edges[2 * e]], to: ids[fixture.edges[2 * e + 1]], label: fixture.labels[fixture.edgeLabel[e]], suppressEmbeddings: true });
  }
  for (let start = 0; start < edges.length; start += BULK_BATCH) await bulk(SPACES.yflows, { edges: edges.slice(start, start + BULK_BATCH) });
  return fixture.ids.length;
}

/** A browser profile of its own: the layout store is IndexedDB, so a fresh profile is a never-seen space. */
async function browser() {
  const dir = mkdtempSync(path.join(profileRoot, 'graph-cloud-bench-'));
  const context = await chromium.launchPersistentContext(dir, { channel: 'msedge', viewport: { width: 1280, height: 900 } });
  const page = context.pages()[0] ?? await context.newPage();
  await page.goto(`${base}/login`);
  await page.waitForSelector('#token', { timeout: 30_000 });
  await page.fill('#token', token);
  await page.click('button[type=submit]');
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30_000 });
  return { context, page };
}

/** The time of a mark on this load, waiting up to `limit` ms for it. */
async function markTime(page, name, limit) {
  try {
    const handle = await page.waitForFunction((n) => performance.getEntriesByName(n)[0]?.startTime ?? null, name, { timeout: limit, polling: 50 });
    return Number(await handle.jsonValue());
  } catch {
    // what the tab showed instead: its state line and a picture, so a timeout names its cause and is not read as a slow machine
    const shown = await page.locator('.cloud-state, .cloud-note, app-error-state').allInnerTexts().catch(() => []);
    const shot = path.join(profileRoot, `graph-cloud-bench-${name.replace(/\W+/g, '-')}-${Date.now()}.png`);
    await page.screenshot({ path: shot }).catch(() => {});
    throw new Unmeasured(`the mark ${name} never came within ${limit} ms; the tab showed: ${shown.join(' | ') || 'no state line'}; picture: ${shot}`);
  }
}

/** Open the Graph tab on `space` as a fresh navigation: its marks are timed from this navigation. */
async function open(page, space) {
  await page.goto(`${base}/brain?space=${encodeURIComponent(space)}&tab=graph`);
  const picture = await markTime(page, MARKS.firstPicture, PICTURE_LIMIT_MS);
  const settled = await markTime(page, MARKS.layoutSettled, SETTLE_LIMIT_MS);
  return { picture, settled };
}

async function heapBytes(page) {
  return page.evaluate(() => performance.memory?.usedJSHeapSize ?? null);
}

/** Median frames a second while the pointer drags the cloud round. */
async function orbitFps(page) {
  const box = await page.locator('canvas').first().boundingBox();
  if (!box) throw new Unmeasured('no canvas to orbit');
  await page.evaluate(() => {
    const w = window;
    w.__benchFrames = [];
    const tick = (t) => { w.__benchFrames.push(t); if (w.__benchFrames.length < 100_000) w.__benchRaf = requestAnimationFrame(tick); };
    w.__benchRaf = requestAnimationFrame(tick);
  });
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  const started = Date.now();
  for (let k = 0; Date.now() - started < ORBIT_MS; k++) {
    await page.mouse.move(cx + Math.sin(k / 10) * box.width * 0.3, cy + Math.cos(k / 13) * box.height * 0.1);
  }
  await page.mouse.up();
  const frames = await page.evaluate(() => { cancelAnimationFrame(window.__benchRaf); return window.__benchFrames; });
  const windows = [];
  for (let t0 = frames[0]; t0 + 1000 <= frames[frames.length - 1]; t0 += 1000) windows.push(frames.filter((t) => t >= t0 && t < t0 + 1000).length);
  if (windows.length === 0) throw new Unmeasured('the orbit counted no whole second of frames');
  windows.sort((a, b) => a - b);
  return windows[Math.floor(windows.length / 2)];
}

/** Milliseconds from a pointer press on a dot to the record panel's header in the document, timed in the page, for `samples` clicks that open one. */
async function clicksToPanel(page, samples) {
  const box = await page.locator('canvas').first().boundingBox();
  if (!box) throw new Unmeasured('no canvas to click');
  const out = [];
  for (let k = 0; k < CLICK_TRIES && out.length < samples; k++) {
    const r = 4 * k, a = k * 2.4;
    const x = box.x + box.width / 2 + r * Math.cos(a), y = box.y + box.height / 2 + r * Math.sin(a);
    // no panel open before the press, so the header the observer sees is the one this click opened
    if (await page.locator('h2.rec-name').count()) await page.keyboard.press('Escape');
    await page.evaluate(() => {
      const w = window;
      w.__benchPress = null; w.__benchPanel = null;
      document.querySelector('canvas').addEventListener('pointerdown', () => { w.__benchPress = performance.now(); }, { once: true, capture: true });
      const watch = new MutationObserver(() => {
        if (w.__benchPanel === null && document.querySelector('h2.rec-name')) { w.__benchPanel = performance.now(); watch.disconnect(); }
      });
      watch.observe(document.body, { childList: true, subtree: true });
      w.__benchObserver = watch;
    });
    await page.mouse.click(x, y);
    const got = await page.waitForFunction(() => window.__benchPanel, null, { timeout: 1_000, polling: 'raf' }).then(() => true).catch(() => false);
    const times = await page.evaluate(() => { window.__benchObserver?.disconnect(); return { press: window.__benchPress, panel: window.__benchPanel }; });
    if (got && times.press !== null && times.panel !== null) { out.push(times.panel - times.press); continue; }
    // an empty spot: Escape clears any pick it made, and the next try moves out on the spiral
    await page.keyboard.press('Escape');
  }
  if (out.length < samples) throw new Unmeasured(`only ${out.length} of ${samples} clicks near the centre opened a record panel in ${CLICK_TRIES} tries`);
  return out;
}

const rows = [];
const row = (measure, value, budget, unit, meets) => rows.push({ measure, value, budget, unit, verdict: budget === null ? 'reported' : meets ? 'met' : 'MISSED' });

async function main() {
  const unsafe = unsafeBase(base, process.env.BENCH_ALLOW_INSTANCE);
  if (unsafe) throw new Unmeasured(`BENCH_BASE ${unsafe} (BENCH_ALLOW_INSTANCE is the override)`);
  if (!tokenFile) throw new Unmeasured('BENCH_TOKEN_FILE names no file: put an admin token of the scratch instance in a file outside the checkout');
  token = readFileSync(tokenFile, 'utf8').trim();

  await ensureSpace(SPACES.yflows, 1946, seedYflows);
  for (const k of ['k20', 'k100']) {
    await ensureSpace(SPACES[k], RECORDS[k], () => seedSyntheticGraph((entities) => bulk(SPACES[k], { entities }), { records: RECORDS[k] }));
  }

  const read = await cloudOf(SPACES.k20);
  row('compact read, 20k', read.bytes, BUDGET.compactReadBytes, 'bytes', read.bytes <= BUDGET.compactReadBytes);

  // first open of a never-seen 20k space: each sample in a fresh profile, which stores no layout of it. The profile first opens the Graph tab
  // on the small space, so the tab's code is cached as it is for anyone who has used the tab: the budget names a never-seen space, not a
  // never-seen app, and a profile with nothing cached spent ~550 ms downloading and compiling the tab's chunks before the cloud request left
  // (bundle-453 trace: the request left at 758 ms, against ~200 ms with the code cached).
  {
    const pictures = [], settles = [];
    for (let s = 0; s < FIRST_OPEN_SAMPLES; s++) {
      const { context, page } = await browser();
      try {
        await open(page, SPACES.yflows);
        const t = await open(page, SPACES.k20);
        pictures.push(t.picture); settles.push(t.settled);
      } finally { await context.close(); }
    }
    const picture = median(pictures), settled = median(settles);
    row(`first open 20k: cloud visible (median of ${pictures.length})`, Math.round(picture), BUDGET.firstOpenVisibleMs, 'ms', picture <= BUDGET.firstOpenVisibleMs);
    row(`first open 20k: layout settled (median of ${settles.length})`, Math.round(settled), BUDGET.firstOpenSettledMs, 'ms', settled <= BUDGET.firstOpenSettledMs);
  }

  // cached first picture, heap, orbit and click, each space opened once to store its layout and then again for each sample
  const { context, page } = await browser();
  try {
    const cachedBudget = { yflows: null, k20: BUDGET.cachedPicture20kMs, k100: BUDGET.cachedPicture100kMs };
    for (const k of ['yflows', 'k20', 'k100']) {
      await open(page, SPACES[k]);
      const pictures = [];
      for (let s = 0; s < CACHED_SAMPLES; s++) pictures.push((await open(page, SPACES[k])).picture);
      const picture = median(pictures), budget = cachedBudget[k];
      row(`first picture, cached layout, ${SPACES[k]} (median of ${pictures.length})`, Math.round(picture), budget, 'ms', budget === null || picture <= budget);
      const heap = await heapBytes(page);
      row(`heap after open, ${SPACES[k]}`, heap === null ? 'n/a' : Math.round(heap / 1e6 * 10) / 10, null, 'MB', true);
    }
    const fps = await orbitFps(page);
    row('orbit median, 100k', fps, BUDGET.orbitFps, 'fps', fps >= BUDGET.orbitFps);
    const clicks = await clicksToPanel(page, CLICK_SAMPLES);
    const click = median(clicks);
    row(`click to panel header, 100k (median of ${clicks.length})`, Math.round(click * 10) / 10, BUDGET.clickToPanelMs, 'ms', click <= BUDGET.clickToPanelMs);
  } finally { await context.close(); }

  console.log('| measure | value | budget | verdict |');
  console.log('|---|---|---|---|');
  for (const r of rows) console.log(`| ${r.measure} | ${r.value} ${r.unit} | ${r.budget === null ? 'none' : `${r.budget} ${r.unit}`} | ${r.verdict} |`);
  if (process.env.BENCH_OUT) writeFileSync(process.env.BENCH_OUT, JSON.stringify({ base, at: new Date().toISOString(), rows }, null, 1));
  return rows.some((r) => r.verdict === 'MISSED') ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().then((code) => process.exit(code), (e) => {
    console.error(`bench: ${e instanceof Unmeasured ? 'could not measure' : 'failed'}: ${e.message}`);
    process.exit(2);
  });
}
