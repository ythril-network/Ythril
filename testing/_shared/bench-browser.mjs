/**
 * What the browser benches share (testing/graph-cloud-bench.mjs, testing/data-model-3d-bench.mjs): the scratch instance's API and its bulk
 * door, a space made and seeded once and reused, a browser signed in on a profile of its own, the median, the orbit's frame rate, and the
 * error that means a measurement was not taken.
 *
 * ## What it prevents
 *
 * Two copies of the same helpers drifting apart, so one bench names the request that found no instance and the other throws a bare "fetch
 * failed", one removes a half-seeded space and the other leaves it to refuse every later run, or one counts the orbit's median one way and
 * the other another, while both tables read as the same measurement.
 *
 * Every failure to measure throws `Unmeasured` (a bench exits 2 on it, never a pass); `median` throws on no samples, so no row stands on none.
 *
 * The guards stand inside the helpers, where no caller can drop them:
 * - `benchApi` refuses a base that is not a loopback scratch instance (never the owner's port 3210) at every call, before any request leaves;
 * - `benchApi`'s calls end after a time limit, as an `Unmeasured` naming the request, so a stalled instance never hangs a bench;
 * - `browser` (through `openSession`) removes its profile directory, which holds the token's session and the seeded data, when the context closes,
 *   when the launch fails and when the sign-in fails.
 * testing/standalone/a-bench-profile-is-removed-and-its-guards-are-defined-once.test.js holds the one definition of each.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { unsafeBase } from './scratch-base.mjs';

/** A measurement that could not be taken: exit 2, never a pass. */
export class Unmeasured extends Error {}

/** The median of `values` (the mean of the two middle ones for an even count); a row is never built on no sample. */
export function median(values) {
  if (values.length === 0) throw new Unmeasured('a median of no samples');
  const s = [...values].sort((a, b) => a - b), mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/**
 * What to do with a bench space found as `have` ({ records, types } read from its cloud, or null when absent), given the record counts it may
 * hold and, when `types` is given, the number of types it must hold: 'seed' it (absent), 'reuse' it, 'reseed' it (the records match but the
 * types do not: a space seeded by another rule), or 'refuse' it (its records do not match: it may be someone's).
 */
export function reuseOf(have, { counts, types }) {
  if (have === null) return 'seed';
  if (!counts.includes(have.records)) return 'refuse';
  return types === undefined || have.types === types ? 'reuse' : 'reseed';
}

/** How long a plain call may take, and a bulk one (a group of up to 500 records the server plans), ms. */
const API_TIMEOUT_MS = 60_000, BULK_TIMEOUT_MS = 600_000;

/**
 * The instance at `base`, with the token `tokenOf()` answers when a call is made (a bench reads its token file after the module loads).
 * `api` answers status, text and the parsed body; `bulk` is one bulk call that must land whole.
 *
 * Every call first asks `unsafeBase` about `base` and throws `Unmeasured` for one that is not a loopback scratch instance or is port 3210, the
 * owner's, unless `allowed` (the override, `BENCH_ALLOW_INSTANCE` by default) names that exact base: the check is asked at each call and not at
 * construction, so a module that builds its door at load with no base set can still be imported for its pure rows. Every call ends after
 * `timeoutMs` (`bulkTimeoutMs` for `bulk`) as an `Unmeasured`.
 */
export function benchApi(base, tokenOf, { allowed = process.env.BENCH_ALLOW_INSTANCE, timeoutMs = API_TIMEOUT_MS, bulkTimeoutMs = BULK_TIMEOUT_MS } = {}) {
  async function api(method, route, body, limitMs = timeoutMs) {
    const unsafe = unsafeBase(base, allowed);
    if (unsafe) throw new Unmeasured(`${method} ${route}: ${unsafe} (BENCH_ALLOW_INSTANCE is the override)`);
    try {
      const r = await fetch(`${base}${route}`, {
        method,
        headers: { authorization: `Bearer ${tokenOf()}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(limitMs),
      });
      const text = await r.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* a body that is not JSON is read as text */ }
      return { status: r.status, text, json };
    } catch (e) {
      // a bare "fetch failed" names no request: say which call found no instance, or no answer in time
      if (e?.name === 'TimeoutError' || e?.cause?.name === 'TimeoutError') throw new Unmeasured(`${method} ${route}: no answer from ${base} in ${limitMs} ms (timed out)`);
      throw new Unmeasured(`${method} ${route}: no answer from ${base} (${e.cause?.message ?? e.message})`);
    }
  }

  async function bulk(space, payload) {
    const r = await api('POST', `/api/brain/spaces/${encodeURIComponent(space)}/bulk`, payload, bulkTimeoutMs);
    if (![200, 201, 207].includes(r.status) || (r.json?.errors?.length ?? 0) > 0) throw new Unmeasured(`seeding ${space}: ${r.status} ${r.text.slice(0, 300)}`);
    return r.json;
  }

  /** The records the space's cloud holds and the entity types among them (a fact, chrono or file has the empty type), or null when the space is absent. */
  async function contentsOf(space) {
    const r = await api('GET', `/api/brain/spaces/${encodeURIComponent(space)}/graph-cloud`);
    if (r.status !== 200) return null;
    return { records: r.json?.ids?.length ?? -1, types: (r.json?.types ?? []).filter(Boolean).length };
  }

  /**
   * A space reused, seeded, seeded again or refused as `reuseOf` says for its record `counts` and, when given, its number of `types`; a space
   * this run made and could not fill is removed.
   */
  async function ensureSpace(space, counts, seed, { types } = {}) {
    const have = await contentsOf(space), verdict = reuseOf(have, { counts, types });
    if (verdict === 'reuse') return;
    if (verdict === 'refuse') throw new Unmeasured(`${space} exists with ${have.records} records, not ${counts.join(' or ')}: remove it or use another instance`);
    if (verdict === 'reseed') {
      console.error(`bench: ${space} holds ${have.types} types, not ${types}: seeding it again`);
      const gone = await api('DELETE', `/api/spaces/${encodeURIComponent(space)}`, { confirm: true });
      if (gone.status !== 204) throw new Unmeasured(`removing ${space} to seed it again: ${gone.status} ${gone.text.slice(0, 300)}`);
    }
    const made = await api('POST', '/api/spaces', { id: space, label: space });
    if (made.status !== 201) throw new Unmeasured(`creating ${space}: ${made.status} ${made.text.slice(0, 300)}`);
    try {
      // The space embeds nothing. An edge written in its record's own `edges` takes no suppressEmbeddings of its own, so without this the first
      // graph-cloud run queued 192,000 edge embeddings, and the embedding worker loaded the instance through every measurement after the seed.
      const quiet = await api('PATCH', `/api/spaces/${encodeURIComponent(space)}`, { meta: { suppressEmbeddings: true } });
      if (quiet.status !== 200) throw new Unmeasured(`suppressing embeddings on ${space}: ${quiet.status} ${quiet.text.slice(0, 300)}`);
      console.error(`bench: seeding ${space}`);
      await seed();
      const n = await contentsOf(space);
      if (reuseOf(n, { counts, types }) !== 'reuse') {
        throw new Unmeasured(`${space} holds ${n?.records} records of ${n?.types} types after seeding, not ${counts.join(' or ')}${types === undefined ? '' : ` of ${types}`}`);
      }
    } catch (err) {
      // A space this run made and could not fill is removed: left behind, it refuses every later run "exists with 0 records" (bundle-452).
      // Only a space made here is removed, and only on the scratch base the bench checked.
      const gone = await api('DELETE', `/api/spaces/${encodeURIComponent(space)}`, { confirm: true });
      if (gone.status !== 204) console.error(`bench: could not remove the half-seeded ${space} (${gone.status}): remove it by hand`);
      throw err;
    }
  }

  return { api, bulk, contentsOf, ensureSpace };
}

/**
 * A browser context on a profile directory made under `profileRoot` (`prefix` names it), signed in by `signIn(context)`, which answers what the
 * caller gets besides the context. The directory holds the signed-in token's session and the seeded data, so it never outlives the session:
 * `context.close()` closes the browser and then removes the directory (a close that throws removes it too), a failed `launch` removes it, and a
 * failed `signIn` closes the context, removes the directory and throws the sign-in's own error. The directory is removed with retries, as
 * Windows holds a closed profile's files a moment after the browser exits.
 */
export async function openSession({ launch, signIn, profileRoot, prefix }) {
  const dir = mkdtempSync(path.join(profileRoot, prefix));
  const remove = () => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  let context;
  try {
    context = await launch(dir);
  } catch (e) {
    remove();
    throw e;
  }
  const close = context.close.bind(context);
  context.close = async () => { try { await close(); } finally { remove(); } };
  try {
    return { context, ...(await signIn(context)) };
  } catch (e) {
    await context.close().catch(() => { /* the sign-in's error is the one to report */ });
    throw e;
  }
}

/**
 * Edge on a profile of its own under `profileRoot` (the stores are IndexedDB, so a fresh profile has seen no space), signed in with `token`.
 * Answers the context, its page and the console and page errors it collects. Closing the context removes the profile (`openSession`).
 */
export async function browser({ base, token, profileRoot, prefix, viewport, hasTouch = false }) {
  // loaded here: a module that imports only the pure helpers needs no browser installed
  const { chromium } = await import('playwright');
  return openSession({
    profileRoot, prefix,
    launch: (dir) => chromium.launchPersistentContext(dir, { channel: 'msedge', viewport, hasTouch }),
    async signIn(context) {
      const page = context.pages()[0] ?? await context.newPage();
      const errors = [];
      page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(`${base}/login`);
      await page.waitForSelector('#token', { timeout: 30_000 });
      await page.fill('#token', token);
      await page.click('button[type=submit]');
      await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30_000 });
      return { page, errors };
    },
  });
}

/** The median frames a second over the whole 1 s windows while a left drag (with Shift when asked) moves round the element `target` names for `ms`. */
export async function orbitFps(page, { target, ms, shift = false }) {
  const box = await page.locator(target).first().boundingBox();
  if (!box) throw new Unmeasured(`no ${target} to orbit`);
  await page.evaluate(() => {
    window.__benchFrames = [];
    const tick = (t) => { window.__benchFrames.push(t); if (window.__benchFrames.length < 100_000) window.__benchRaf = requestAnimationFrame(tick); };
    window.__benchRaf = requestAnimationFrame(tick);
  });
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  if (shift) await page.keyboard.down('Shift');
  await page.mouse.down();
  const started = Date.now();
  for (let k = 0; Date.now() - started < ms; k++) await page.mouse.move(cx + Math.sin(k / 10) * box.width * 0.3, cy + Math.cos(k / 13) * box.height * 0.1);
  await page.mouse.up();
  if (shift) await page.keyboard.up('Shift');
  const frames = await page.evaluate(() => { cancelAnimationFrame(window.__benchRaf); return window.__benchFrames; });
  const windows = [];
  for (let t0 = frames[0]; t0 + 1000 <= frames[frames.length - 1]; t0 += 1000) windows.push(frames.filter((t) => t >= t0 && t < t0 + 1000).length);
  if (windows.length === 0) throw new Unmeasured('the orbit counted no whole second of frames');
  return median(windows);
}
