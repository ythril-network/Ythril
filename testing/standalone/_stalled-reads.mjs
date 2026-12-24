/**
 * Make a read STALL against the real store, in the one form the server's `maxTimeMS` can end: what a test of "a hung read is ended by its bound"
 * asks.
 *
 * ## Why a module of its own, beside `_write-faults.mjs`
 *
 * The stall is JavaScript the database runs, and a test database on a processor without AVX2 dies of it. The local runners therefore leave out
 * every test that reaches a module which sends JavaScript (`testing/_shared/server-side-js.mjs`), and they read that from the imports. So
 * nothing else may stand here: a helper moved in from the other faults would take every test that uses it out of the local runs.
 */
import assert from 'node:assert/strict';
import { withCollectionAsView } from './_write-faults.mjs';

/** The sleep one source document costs a stalled view, ms: also the granularity at which `maxTimeMS` can interrupt it. */
const STALL_STEP_MS = 200;
/** What a source document's `_id` starts with when `withStalledReads` seeded it, so only those are removed afterwards. */
const STALL_SEED_PREFIX = '__stall_seed_';

/**
 * The pipeline of a view whose read sleeps `stepMs` per source document and stays interruptible by the server's
 * `maxTimeMS`. A `$match` over `$expr` / `$function`: the one form that is (code 50 at ~600 ms for 20 x 200 ms, probe
 * p7d). NEVER `$addFields` + `$function`, which stalls identically and is not interruptible at all (p7b, p7c) - a bound
 * "proved" on it would be proved on a read nothing can end.
 *
 * `collapseTo` makes the view answer ONE document of that shape however many source documents there were: a `$group` that must
 * consume every source document (a `$sort` + `$limit` over the `_id` index would stop after the first), then a `$replaceWith`,
 * whose output the reader's filter cannot be pushed back past. It is for a reader that asks for one document by name (`{ _id: 'run' }`),
 * whose filter would otherwise exclude every seed before the stall.
 */
const stalledViewPipeline = (stepMs, collapseTo) => [
  { $match: { $expr: { $function: { body: `function(){sleep(${stepMs});return true}`, args: [], lang: 'js' } } } },
  ...(collapseTo ? [{ $group: { _id: null } }, { $replaceWith: collapseTo }] : []),
];

/** The server's code for a read its `maxTimeMS` ended (`MaxTimeMSExpired`). */
const MAX_TIME_EXPIRED = 50;
/** The server's code for an interrupted operation (`Interrupted`): what a kill answers, and a deadline that falls inside JavaScript. */
const INTERRUPTED = 11601;
/** What the server says when it stopped server-side JavaScript: the wording of a deadline inside a stall, and of a `killOp` on one. */
const JAVASCRIPT_INTERRUPTED = /JavaScript execution interrupted/;

/**
 * What one deadline-bound read of a stalled view shows: `'cut'`, `'busy'` or `'not-cut'`.
 *
 * `error` is what the read threw (undefined when it completed), `limit` the `maxTimeMS` it carried, `tookMs` how long the caller
 * waited for it, and `ms` the stall. All three figures are required and a missing one THROWS: without `limit` an interrupt cannot
 * be told from a kill, and without `ms` a read that ran the whole stall would count as cut.
 *
 * - `'cut'`: code 50 before the stall was over. The server's `maxTimeMS` ended the read; this is the only proof.
 * - `'busy'`: the read shows nothing either way and is asked again (`readCutByItsDeadline`). Two ends: code 11601 with
 *   "JavaScript execution interrupted" no sooner than the deadline, and code 50 only after the stall was over.
 * - `'not-cut'`: every other end. A read that completed, any other failure, an interrupt of another wording (a step-down, a
 *   killed session), and an interrupt sooner than the deadline, which only a kill from outside produces.
 *
 * ## What it prevents
 *
 * **Failing a run on the server's second answer.** The stall is server-side JavaScript, and a busy server whose deadline falls
 * inside it answers code 11601 where an idle one answers 50. Measured on mongod 8.3.4 with no kill sent by anyone: one read at a
 * time ended with code 50 every time; beside two dozen other readers more than a quarter ended with 11601, none sooner than its
 * `maxTimeMS`. A guard that demanded 50 of its one read failed a CI run of a change that touched no database code (`Q-921`).
 *
 * **Taking that second answer as proof.** Under the same load the server interrupts the JavaScript of the `$addFields` stall as
 * well, the form `maxTimeMS` cannot end, so an 11601 says the server was busy and not that the bound works: a guard that
 * accepted it passed that form in 4 of 26 loaded runs. A `killOp` answers the same code and words too.
 */
export function deadlineVerdict(error, { limit, tookMs, ms } = {}) {
  assert.ok([limit, tookMs, ms].every((n) => Number.isFinite(n)), `deadlineVerdict: limit, tookMs and ms must be numbers, got ${limit}, ${tookMs}, ${ms}`);
  if (error?.code === MAX_TIME_EXPIRED) return tookMs < ms ? 'cut' : 'busy';
  if (error?.code === INTERRUPTED && tookMs >= limit && JAVASCRIPT_INTERRUPTED.test(String(error?.message))) return 'busy';
  return 'not-cut';
}

/** How many times a deadline-bound read is made before a server that never showed a cut is reported: the first and three more. */
const DEADLINE_READS = 4;

/**
 * Read `coll` with `maxTimeMS: limit` until one read is `'cut'` or `'not-cut'` (`deadlineVerdict`), at most `DEADLINE_READS`
 * times, and answer `{ cut, reads }`: whether the server's deadline ended a read before the `ms` stall was over, and every
 * read made, as a sentence each.
 *
 * ## What it prevents
 *
 * **Reporting a busy server as a broken stall, or as a working one** (`pitfall-slow-load-reported-as-failure`). A read that
 * came back `'busy'` is made again; only a code 50 before the stall was over is `cut: true`, a `'not-cut'` read ends it at once,
 * and reads that were all `'busy'` are `cut: false`: a stall `maxTimeMS` cannot end answers that way every time. The caller gets
 * every read to print, so a fixture that keeps needing a second read is seen.
 */
export async function readCutByItsDeadline(coll, filter, { limit, ms }) {
  const reads = [];
  for (let n = 1; n <= DEADLINE_READS; n += 1) {
    const started = Date.now();
    let ended;
    try { await coll.find(filter, { maxTimeMS: limit }).toArray(); } catch (err) { ended = err; }
    const tookMs = Date.now() - started;
    const verdict = deadlineVerdict(ended, { limit, tookMs, ms });
    reads.push(`read ${n} ${ended ? `ended after ${tookMs}ms with code ${ended.code} (${ended.name}: ${ended.message})` : `completed after ${tookMs}ms`}: ${verdict}`);
    if (verdict !== 'busy') return { cut: verdict === 'cut', reads };
  }
  return { cut: false, reads };
}

/**
 * Throw unless reading view `name` really stalls: (a) a raw read takes at least `ms`, and (b) a raw read with
 * `maxTimeMS` well under `ms` ends with the server's own code 50 - before the stall would have ended on its own; a read a
 * busy server answered without showing either is made again (`readCutByItsDeadline`). The two reads are made together, never
 * one after the other: they read the same view independently, so the guard costs the stall once.
 *
 * ## What it prevents
 *
 * **A stall that stalled nothing.** An empty source, a view that is not there, `javascriptEnabled` off on a different
 * store image, or a stall written in the one form `maxTimeMS` cannot interrupt: each leaves a bound test passing for
 * reasons that have nothing to do with the bound. Both halves are asserted, because (a) alone passes the
 * non-interruptible form and (b) alone passes a view that stalls too briefly to be the stall the test means.
 *
 * `maxTimeMS` is a third of `ms`, so with two or more interrupt points the server is past its limit while the stall
 * still has time to run. No `timeoutMS` rides on the read: the driver drops a `maxTimeMS` that arrives beside one.
 *
 * **`filter` is the filter the code under test reads the view with, and the guard reads with it.** A view's stall is a stage on the
 * SOURCE, and the server applies the reader's filter before it where it can (an `_id` or an indexed prefix is evaluated first, and the
 * view's own `$match` is coalesced behind it), so a document the filter excludes never reaches the stall. A guard that read with `{}`
 * proved the view stalls for a reader nobody has: the test then passed over a hung read that never hung. (A reader asking for
 * `{ _id: 'run' }` over seeds named `__stall_seed_n` stalls nothing.) Pass the reader's filter; a filter that matches nothing the
 * fixture stalls THROWS here, naming it.
 */
export async function assertViewStalls(db, name, { ms, filter = {} }) {
  assert.ok(Number.isFinite(ms) && ms > 0, `assertViewStalls: ms must be a positive number, got ${ms}`);
  const coll = db.collection(name);
  const asked = Object.keys(filter).length > 0 ? ` with the reader's filter ${JSON.stringify(filter)}` : '';
  const limit = Math.max(1, Math.floor(ms / 3));
  // The two reads are independent reads of the same view and each half asserts what it asserted, so they run together: the
  // guard costs the stall, not the stall and a third of it. The raw read's verdict is read first, as it was when they ran in turn.
  const [tookMs, { cut, reads }] = await Promise.all([
    (async () => {
      const started = Date.now();
      await coll.find(filter).toArray();
      return Date.now() - started;
    })(),
    readCutByItsDeadline(coll, filter, { limit, ms }),
  ]);
  if (tookMs < ms) {
    throw new Error(`assertViewStalls: a raw read of ${name}${asked} took ${tookMs}ms, less than the ${ms}ms stall asked for. `
      + 'The view stalls nothing (an empty source, a plain view, server-side JavaScript off, or a reader\'s filter that matches none of the documents '
      + 'the stall was seeded on: the server applies the filter before the stall, so an excluded document costs nothing), '
      + 'so every bound test over it passes whatever the bound does.');
  }
  if (!cut) {
    throw new Error(`assertViewStalls: no read of ${name} with maxTimeMS ${limit} was ended by the server's own code 50 before the ${ms}ms stall was over (${reads.join('; ')}). `
      + 'The stall cannot be interrupted by maxTimeMS ($addFields + $function is not; only $match over $expr / $function is), or something else ended the read, '
      + 'so a server-side bound cannot be shown on it.');
  }
  if (reads.length > 1) console.warn(`assertViewStalls: ${name} needed ${reads.length} reads with maxTimeMS ${limit} before the server showed its cut (${reads.join('; ')})`);
}

/**
 * Reads of view `name` STALL for at least `ms` while `fn` runs, and the server's `maxTimeMS` can end them: a hung read on
 * ONE space of a live store, the condition a housekeeping walk must survive (Q-358) - produced by the real server, so the
 * error the code under test sees is whatever the driver raises for it.
 *
 * @param {import('mongodb').Db} db
 * @param {string} name  the view
 * @param {string} viewOn  its source collection. Without `seed`, this function seeds `ceil(ms / 200)` (at least 2) documents of its
 *   own into it, `{ _id: '__stall_seed_<n>' }` and nothing else, and removes them afterwards. **A source document costs a read one
 *   sleep only when the reader's filter reaches it**: the server applies the filter before the view's stage wherever it can (an `_id`,
 *   an indexed prefix), so a document the filter excludes is never stalled on. It does NOT stall per source document whatever the
 *   reader asks for, and an earlier version of this comment said it did.
 * @param {{ ms: number, restore?: () => Promise<void>, readerFilter: object, seed?: object[], collapseTo?: object }} o
 *   `ms` is the least a read takes; `restore` as in `withCollectionAsView` (indexes recreated on the ordinary collection put back).
 *   **The reader's filter decides what stalls, so say what it is:**
 *   - `readerFilter` is REQUIRED: the filter the code under test reads the view with, copied from the server source it reads with and
 *     not from the seeds. The guard reads with it, so a filter that matches nothing this stalls THROWS instead of passing a bound test
 *     over a read that never hung. A call without it THROWS, naming the view, before anything is seeded or made: it used to default to
 *     `{}`, which checks the view for a reader that asks for everything, and a test whose reader filters (an `_id`, an indexed prefix, a
 *     `_expireAt` cut-off) then passed over a view whose stall its own read never met. A reader that really asks for everything says so:
 *     `readerFilter: {}`.
 *   - `seed` is the source documents to stall on (at least 2, each with a string `_id`, removed afterwards), for a reader whose filter
 *     the default seeds cannot match (`{ status: 'pending' }` needs documents that are pending); `ms` is split across them, so give
 *     seeds the filter ALL matches.
 *   - `collapseTo` is for a reader that asks for ONE document by name (`{ _id: 'run' }`): the view stalls over every source document and
 *     then answers exactly this document, which the filter cannot be pushed back past (`stalledViewPipeline`).
 * @param {() => Promise<any>} fn
 *
 * ## The guard a hand-written copy drops
 *
 * `assertViewStalls`, run before `fn`, with the reader's filter, and THROWING (so `fn` never runs over a stall that stalls nothing).
 * `ms` that is not a positive number throws first: 0 seeds nothing and would stall nothing. Then a `readerFilter` that is not an object
 * (absent included) throws, naming `name`: the guard above is only as good as the filter it reads with, so the filter is not optional.
 */
export async function withStalledReads(db, name, viewOn, opts = {}, fn) {
  return withStalledReadsMany(db, [{ name, viewOn, ...opts }], fn);
}

/** One stall's arguments, checked and completed: its seeds and the sleep per source document. Throws before anything is made. */
function plannedStall({ name, viewOn, ms, restore, readerFilter, seed: given, collapseTo } = {}) {
  assert.ok(Number.isFinite(ms) && ms > 0, `withStalledReads: ms must be a positive number, got ${ms} - a stall of nothing stalls nothing`);
  assert.ok(readerFilter && typeof readerFilter === 'object' && !Array.isArray(readerFilter),
    `withStalledReads(${name}): readerFilter is required - the filter the code under test reads this view with, copied from the server source `
    + '(`{}` when it really asks for everything). Without it the guard checks the view for a reader nobody has, and a bound test passes over a read that never hung');
  assert.ok(given === undefined || (Array.isArray(given) && given.length >= 2 && given.every((d) => typeof d?._id === 'string')),
    'withStalledReads: seed must be an array of at least 2 documents with a string _id (the server interrupts a read BETWEEN source documents, '
    + 'so one document is a stall maxTimeMS cannot end)');
  assert.ok(collapseTo === undefined || (collapseTo && typeof collapseTo === 'object' && !Array.isArray(collapseTo)),
    'withStalledReads: collapseTo must be the document the view answers');
  const docs = given ? given.length : Math.max(2, Math.ceil(ms / STALL_STEP_MS));
  const stepMs = Math.ceil(ms / docs);
  const seed = given ?? Array.from({ length: docs }, (_, i) => ({ _id: `${STALL_SEED_PREFIX}${i}` }));
  return { name, viewOn, ms, restore, readerFilter, collapseTo, seed, stepMs };
}

/**
 * Several views stall at once while `fn` runs (`withStalledReads` for one): each spec is `{ name, viewOn, ms, readerFilter, restore?,
 * seed?, collapseTo? }`, as that function's arguments. Every view is made and every guard (`assertViewStalls`) is run together,
 * then `fn` runs once, so a test that needs three hung spaces pays one stall, not three nested ones.
 *
 * ## The guard a hand-written nesting drops
 *
 * Every view is guarded, whatever its position in the list, and the guard THROWS before `fn` runs: the list cannot be made with a
 * view that stalls nothing. Each spec is checked as `withStalledReads` checks its own, before anything is seeded. Two specs on one
 * source collection throw too: both would seed the same documents, and removing one's seed would take the other's.
 *
 * @param {import('mongodb').Db} db
 * @param {Array<{ name: string, viewOn: string, ms: number, readerFilter: object, restore?: () => Promise<void>, seed?: object[], collapseTo?: object }>} specs
 * @param {() => Promise<any>} fn
 */
export async function withStalledReadsMany(db, specs, fn) {
  assert.ok(Array.isArray(specs) && specs.length >= 1, 'withStalledReadsMany: specs must list at least one view - a list of none stalls nothing');
  const planned = specs.map(plannedStall);
  assert.equal(new Set(planned.map((p) => p.viewOn)).size, planned.length,
    `withStalledReadsMany: two views over one source collection (${planned.map((p) => p.viewOn).join(', ')}) would seed and remove the same documents`);
  assert.equal(new Set(planned.map((p) => p.name)).size, planned.length, 'withStalledReadsMany: two specs name one view');
  const seeded = [];
  try {
    for (const p of planned) {
      await db.collection(p.viewOn).insertMany(p.seed);
      seeded.push(p);
    }
    const guarded = async () => {
      // Every guard ends before a refusal is raised, so no read of the list is still in flight when the views are put back.
      const guards = await Promise.allSettled(planned.map((p) => assertViewStalls(db, p.name, { ms: p.ms, filter: p.readerFilter })));
      const refused = guards.find((g) => g.status === 'rejected');
      if (refused) throw refused.reason;
      return fn();
    };
    const nested = planned.reduceRight(
      (inner, p) => () => withCollectionAsView(db, p.name, p.viewOn, inner, { restore: p.restore, pipeline: stalledViewPipeline(p.stepMs, p.collapseTo) }),
      guarded,
    );
    return await nested();
  } finally {
    for (const p of seeded) await db.collection(p.viewOn).deleteMany({ _id: { $in: p.seed.map((d) => d._id) } });
  }
}

/** The stall of a read that HANGS for a test of the housekeeping bound: long enough for {@link hungReadLookMs}'s headroom (rule there). */
export const HUNG_READ_STALL_MS = 8000;

/** How much longer than the product's worst path to end a hung read a test's look must be allowed to run. */
const HUNG_READ_HEADROOM_MS = 3000;

/** How much longer than the look the stall must be, so a pass that waited the stall out is outside the look. */
const HUNG_READ_STALL_OVER_LOOK_MS = 500;

/**
 * How long a test looks at a pass over a hung read before it calls the read un-ended: the product's worst path to end the read plus
 * {@link HUNG_READ_HEADROOM_MS}, THROWING when `stallMs` does not exceed that by {@link HUNG_READ_STALL_OVER_LOOK_MS}.
 *
 * ## What it prevents
 *
 * A case that sets the housekeeping bound to `boundMs`, stalls a read for `stallMs` and asks "did the pass end at the bound, not at the
 * stall" must look for long enough that a loaded host does not turn a right answer red, and for no longer than that, or a bound applied
 * five times over still passes. The product ends a hung read in `boundMs`, and when the server's own deadline does not answer, the
 * client backstop ends it `SERVER_FIRST_MARGIN_MS` later and the kill takes at most `KILL_WAIT_MS` (`server/src/db/write-bound.ts`,
 * both read from the build here, never copied). So the worst path is `boundMs + SERVER_FIRST_MARGIN_MS + KILL_WAIT_MS`, and the look is
 * that plus the room the rest of the pass needs on a loaded host: with a look of the stall less half a second and a 1000 ms bound the
 * room was 600 ms at a 3000 ms stall, and four database files running at once used it up (a pass seen still waiting at 2501 ms; the
 * TTL sweep file went to 8000 for it, bundle-211); the look as the stall less half a second at 8000 ms fixed that and loosened the look
 * to 7500 ms, where a bound five times too long passed. The stall is what has to be long, a real wait the guard sits through once per
 * case; the look is the worst path and the headroom, and the stall must stay longer than the look, so a pass that waited the stall out
 * is never inside it. A caller cannot pick a stall too short for its bound: this throws, naming the figures.
 *
 * @param {{ boundMs: number, stallMs: number }} o `boundMs` is what the test sets (`housekeepingOpMs`), `stallMs` what the view stalls for
 * @returns {Promise<number>} the look, ms
 */
export async function hungReadLookMs({ boundMs, stallMs }) {
  assert.ok(Number.isFinite(boundMs) && boundMs > 0 && Number.isFinite(stallMs) && stallMs > 0,
    `hungReadLookMs: boundMs and stallMs must be positive numbers, got ${boundMs} and ${stallMs}`);
  const bound = await import('../../server/dist/db/write-bound.js');
  const worstPathMs = boundMs + bound.SERVER_FIRST_MARGIN_MS + bound.KILL_WAIT_MS;
  const lookMs = worstPathMs + HUNG_READ_HEADROOM_MS;
  assert.ok(stallMs - lookMs >= HUNG_READ_STALL_OVER_LOOK_MS,
    `hungReadLookMs: the look is ${lookMs} ms (the product ends a hung read within ${worstPathMs} ms: the ${boundMs} ms bound + ${bound.SERVER_FIRST_MARGIN_MS} ms + ${bound.KILL_WAIT_MS} ms, `
    + `plus ${HUNG_READ_HEADROOM_MS} ms of headroom) and the ${stallMs} ms stall does not exceed it by ${HUNG_READ_STALL_OVER_LOOK_MS} ms: a pass that waited the stall out would be inside the look. `
    + 'Stall the read longer (HUNG_READ_STALL_MS)');
  return lookMs;
}
