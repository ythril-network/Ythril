/**
 * Boot must not block on vector-index READY polling.
 *
 * ## The failure this prevents
 *
 * 2.0.0 added filter fields to the $vectorSearch indexes, so upgrading reshapes every existing one.
 * `initAllSpaces` awaited readiness while doing it, and that wait is **serial per index, per space**,
 * with a 60-second ceiling each:
 *
 *     13 spaces x ~5 indexes x 60s  ≈  65 minutes of blocking startup
 *
 * Reported from a real Kubernetes deployment where it exceeded a 60-minute `startupProbe` budget: the
 * container was killed mid-migration, and a completely healthy upgrade presented as a crash loop. The
 * cost was also being paid for nothing — every poll in that report timed out, warned, and continued, so
 * the guarantee was absent while the delay was certain.
 *
 * ## Why a source-level gate
 *
 * The regression is a single default reverting: `initSpace(spaceId)` instead of
 * `initSpace(spaceId, { waitForVectorReady: false })`. It needs a live MongoDB with Atlas Search to
 * observe behaviourally, so CI would catch it only in the Docker suite, and only as a slow run rather
 * than a failure — the exact signature that let it ship. Pinning the call shape catches it offline, in
 * the second it takes to run.
 *
 * Run: node --test testing/standalone/startup-index-wait.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { balancedFrom, bodyOf } from './_structural-window.mjs';

const LIFECYCLE = readFileSync('server/src/spaces/lifecycle.ts', 'utf8');
/** The background confirmation the init hands its spaces to: its own module since Q-1096 S5 (bundle-446). */
const CONFIRMATION = readFileSync('server/src/spaces/index-confirmation.ts', 'utf8');
const VECTOR = readFileSync('server/src/spaces/vector-index.ts', 'utf8');

/**
 * The body of one top-level function — up to its own closing brace at column 0.
 *
 * Not "up to the next export": the background helper below it is not exported, so a looser slice
 * swallowed it, and its `await finalizeSpaceIndexReady(...)` — which is correct, being inside the
 * background worker — failed the very assertion that exists to keep that await OFF the boot path.
 */
function topLevelBody(head) {
  const lines = LIFECYCLE.split('\n');
  const start = lines.findIndex(l => l.startsWith(head));
  assert.ok(start >= 0, `${head} should exist`);
  const end = lines.findIndex((l, i) => i > start && l.replace(/\r$/, '') === '}');
  assert.ok(end > start, `${head} should be closed at column 0`);
  return lines.slice(start, end + 1).join('\n');
}

describe('startup does not block on index readiness', () => {
  // The boot's init is `initAllSpaces` AND the walk it hands every space to (`initOwedSpaces`, shared with the reload, bundle-53 G32):
  // what must not block is whatever the boot runs, so the question is asked of both.
  const entry = topLevelBody('export async function initAllSpaces');
  const walk = topLevelBody('async function initOwedSpaces');
  const body = `${entry}\n${walk}`;

  it('initAllSpaces runs every space through the shared init walk, not a loop of its own', () => {
    assert.match(entry, /await initOwedSpaces\(\)/, 'initAllSpaces no longer goes through initOwedSpaces: boot and reload have two init loops again');
    assert.doesNotMatch(entry, /initSpace\(/, 'initAllSpaces calls initSpace itself: a bare loop that one failing space stops');
  });

  it('the init walk defers the READY poll', () => {
    assert.match(body, /initSpace\(spaceId,\s*\{\s*waitForVectorReady:\s*false\s*\}\)/,
      'the init walk must call initSpace with waitForVectorReady:false — the default is true, and the ' +
      'default is a ~65 minute startup on a 13-space upgrade');
  });

  it('and never awaits readiness inline', () => {
    // The two functions that block. Either one on this path re-creates the stall.
    assert.doesNotMatch(body, /await\s+waitForSpaceIndexesReady/);
    assert.doesNotMatch(body, /await\s+finalizeSpaceIndexReady/);
    assert.doesNotMatch(body, /await\s+pollVectorIndexReady/);
  });

  it('hands readiness to a background pass', () => {
    assert.match(body, /confirmIndexesBehind\(/,
      'readiness must still be confirmed — deferred, not dropped');
    assert.match(CONFIRMATION, /export function confirmIndexesBehind[\s\S]*?confirmSpaceIndexesInBackground\(spaceIds\)/,
      'the hand-over no longer starts the background pass');
    assert.match(CONFIRMATION, /finalizeSpaceIndexReady\(spaceId, \{ timeoutMs: STARTUP_INDEX_READY_TIMEOUT_MS \}\)/);
  });

  it('marks spaces building so the deferred state is visible, not invented', () => {
    // Without this a space whose indexes are still building reports 'ready' and its empty recall results
    // look like data loss rather than a build in progress.
    assert.match(body, /indexStatus = 'building'/);
  });

  it('bounds how many spaces are confirmed at once', () => {
    // One finalize per space, each polling every collection once a second, is ~65 pollers hammering
    // listSearchIndexes — swapping a startup stall for a load spike on the database doing the building.
    assert.match(CONFIRMATION, /FINALIZE_CONCURRENCY\s*=\s*\d+/);
    const conc = Number(/FINALIZE_CONCURRENCY\s*=\s*(\d+)/.exec(CONFIRMATION)?.[1]);
    assert.ok(conc >= 1 && conc <= 8, `concurrency should be a small bound, got ${conc}`);
    // The pool is the housekeeping walk (`eachSpace`, `limit`), which runs its spaces through the shared bounded helper, which
    // sizes itself by the smaller of the limit and the list — so the "never more workers than spaces" guarantee is asserted
    // where it now lives, not re-derived here (bundle-53 G21: the confirmation moved from a bare `mapLimit` into the walk).
    const fn = bodyOf(CONFIRMATION, 'confirmSpaceIndexesInBackground', 'the background pass');
    assert.match(fn, /eachSpace\(INDEX_CONFIRMATION_STEP, spaceIds, [\s\S]*?\{ limit: FINALIZE_CONCURRENCY\b/,
      'the confirmation no longer runs through the bounded walk');
    assert.match(readFileSync('server/src/util/housekeeping-walk.ts', 'utf8'), /mapLimit\(spaces, limit,/,
      'the walk no longer runs its spaces through the bounded pool');
    assert.match(readFileSync('server/src/util/map-limit.ts', 'utf8'), /Math\.min\(limit, items\.length\)/,
      'never spawn more workers than there are spaces');
  });

  it('the background pass cannot take the process down', () => {
    // It is fire-and-forget; an unhandled rejection in a status-label task must not kill a healthy server.
    //
    // Bounded by the next top-level declaration rather than by `at + 1200`. The function has grown twice since
    // that number was chosen, and a window that falls short of its subject can only ever check less than it
    // means to — see `_structural-window.mjs` for the three gates that failed on exactly this in one session.
    //
    // The per-space guard is the walk's own (`eachSpace` catches each space's failure, reports it and goes on), so what is held
    // here is the two halves of that: the pass goes through the walk, and it never throws out of it.
    const fn = bodyOf(CONFIRMATION, 'confirmSpaceIndexesInBackground', 'the background pass');
    assert.match(fn, /await eachSpace\(/, 'each space must be individually guarded: the pass is not a walk any more');
    const code = fn.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    assert.doesNotMatch(code, /\bthrow\b/, 'the pass rethrows: a status-label task would take the process down');
    assert.match(readFileSync('server/src/util/housekeeping-walk.ts', 'utf8'), /catch \(err\) \{\s*thrown = \{ err \};/,
      'the walk no longer catches a space\'s failure');
  });
});

describe('a search service that is down defers the confirmation instead of failing it (Q-113)', () => {
  const fn = bodyOf(CONFIRMATION, 'confirmSpaceIndexesInBackground', 'the background pass');
  // The registration of the late confirmation: one waiter per walk, in a function of its own (R3).
  const late = bodyOf(CONFIRMATION, 'deferConfirmation', 'the late confirmation');

  it('the waiter ends only when the late confirmation has (F1): it awaits the walk it holds, so the work the waiter is held as covers the walk', () => {
    // A call-shape pin, said as one: the walk is a background job that ends on a store's own time, and a behaviour spec would need a search service
    // that is down at the boot pass and back after it. The shape that matters is the pair: held under the space AND awaited by the waiter.
    const registered = balancedFrom(late, late.indexOf('afterSearchUp(') + 'afterSearchUp'.length - 1, 'the afterSearchUp call');
    assert.match(registered, /await\s+confirmIndexesBehind\(confirm\)/, 'the waiter returns before the late confirmation ends: the walk runs outside the waiter\'s own hold');
    assert.match(CONFIRMATION, /function confirmIndexesBehind[\s\S]*?holdInBackground\('index-confirm', spaceId, confirmation\)[\s\S]*?return confirmation/,
      'the late confirmation is not held under its space, or not handed back to be awaited');
  });

  it('the boot pass registers for the service\'s return and re-runs the SAME confirmation, bounded the same way', () => {
    // "The same confirm" is the point: building and then polling is ONE function, so a space confirmed late
    // goes through the same `mapLimit(…, FINALIZE_CONCURRENCY, …)` as one confirmed at boot. A second copy that
    // confirmed late would need its own bound, and would be the unbounded poll the concurrency exists to prevent.
    assert.match(fn, /deferConfirmation\(deferred\)/, 'a deferred space is never revisited: the pass registers nothing for the service\'s return');
    assert.match(late, /afterSearchUp\(/, 'a deferred space is never revisited: nothing waits for the service to come back');
    const at = late.indexOf('afterSearchUp(');
    const registered = balancedFrom(late, at + 'afterSearchUp'.length - 1, 'the afterSearchUp call');
    assert.match(registered, /confirm(?:SpaceIndexesInBackground|IndexesBehind)\(/,   // `confirmIndexesBehind` holds that same function's run under the space
      'the late confirmation must be the same function as the boot one, so it runs under the same concurrency bound');
  });

  it('the summary counts deferred spaces on their own line of accounting', () => {
    assert.match(fn, /deferred/i, 'the summary has no deferred count — it would call a waiting space failed or confirmed');
    // Never filed under the failures: that array is what the warn line prints as "did not reach ready".
    assert.doesNotMatch(fn, /verdict === 'deferred'[^;]*failed\.push/, 'a deferred space was pushed onto the failed list');
  });

  it('a space deleted while it waited is skipped when the one waiter of its walk runs (R3)', () => {
    // One waiter per walk is not forgotten per space: it leaves a deleted space out of what it reconciles and confirms.
    assert.match(late, /deferred\.filter\(spaceId => getConfig\(\)\.spaces\.some\(s => s\.id === spaceId\)\)/,
      'the waiter confirms a space that no longer exists when the service returns');
  });

  it('the readiness timeout is measured from the confirmation, not from boot', () => {
    // The 10 minute ceiling belongs to a BUILD. Started at boot, a service that returned after eleven minutes would
    // find every waiting space already past its window and mark each failed for being late.
    assert.match(CONFIRMATION, /finalizeSpaceIndexReady\(spaceId, \{ timeoutMs: STARTUP_INDEX_READY_TIMEOUT_MS \}\)/);
    const from = late.indexOf('afterSearchUp(');
    assert.ok(from > -1, 'the late confirmation is gone — re-anchor this gate');
    assert.doesNotMatch(late.slice(from), /Date\.now\(\)\s*[-+]|deadline|bootedAt/, 'the late confirmation computes its window from an earlier moment');
  });
});

describe('the readiness timeout is a parameter, and generous off the boot path', () => {
  it('pollVectorIndexReady accepts a timeout instead of hard-coding 60 attempts', () => {
    assert.match(VECTOR, /opts:\s*\{\s*timeoutMs\?:\s*number\s*\}\s*=\s*\{\s*\}/);
    assert.match(VECTOR, /const attempts = Math\.max\(1, Math\.round\(\(opts\.timeoutMs \?\? 60_000\) \/ 1000\)\)/,
      'the default must stay 60s so existing callers are unchanged');
    assert.doesNotMatch(VECTOR, /attempt < 60;/, 'the hard-coded ceiling should be gone');
  });

  it('waitForSpaceIndexesReady and finalizeSpaceIndexReady thread it through', () => {
    // A timeout accepted at the top and dropped halfway down is the worst kind of knob: it looks
    // configurable and is not.
    /*
     * Asserted on `opts` being the LAST argument, not on the argument list's spelling.
     *
     * The previous version matched the whole call verbatim, and broke the day the poll gained a `ProbeTarget`
     * argument in front of `opts` — a change that threads the timeout exactly as before. A test that fails on
     * a new parameter is testing the signature, not the property; the property is "the timeout reaches the
     * call", and `balancedFrom` on the call's own bracket asks that directly whatever else is in there.
     */
    for (const [label, anchor] of [
      ['the text indexes', 'pollVectorIndexReady(spaceId, suffix,'],
      ['the face gallery', "pollVectorIndexReady(spaceId, 'files', faceIndexName,"],
    ]) {
      const at = VECTOR.indexOf(anchor);
      assert.ok(at > -1, `${label}: the poll call is gone — re-anchor this gate`);
      const args = balancedFrom(VECTOR, VECTOR.indexOf('(', at + 'pollVectorIndexReady'.length - 1), label);
      assert.match(args, /,\s*opts\s*\)$/,
        `${label}: the timeout must be the last argument, or it is accepted at the top and dropped here`);
    }
    assert.match(VECTOR, /const faceIndexName = `\$\{spaceId\}_files_faceEmbedding`/,
      'and it must still be the face gallery it polls');
    assert.match(VECTOR, /waitForSpaceIndexesReady\(spaceId, opts\)/);
    // Deliberately NOT "every call to the poll takes opts". The two calls inside `ensureVectorSearchIndex`
    // take the 60 s default on purpose: they run right after creating an index and are not on the boot path,
    // which is what the generous startup ceiling exists for. A check that swept every call site would have
    // demanded the timeout be threaded somewhere it was correct to leave it out.
  });

  it('startup waits far longer than 60s, because nothing is blocked on it', () => {
    // The old ceiling was short BECAUSE boot was blocked on it — and being short is exactly why it
    // always expired on a real migration and reported `failed` for indexes that were building fine.
    // Matches either idiom on purpose. The reading moved from a raw `Number(process.env[…])` to the validated
    // `envInt(…)` helper, so that a typo stops the boot instead of becoming NaN — and this assertion, which is
    // about the CEILING rather than how it is read, caught the refactor. Keeping both shapes means the next
    // refactor of the same kind does not have to touch a test whose subject has not changed.
    const m = /STARTUP_INDEX_READY_TIMEOUT_MS = (?:Number\(process\.env\['INDEX_READY_TIMEOUT_MS'\] \?\? ([^)]+)\)|envInt\('INDEX_READY_TIMEOUT_MS',\s*([^)]+)\))/
      .exec(CONFIRMATION);
    assert.ok(m, 'startup timeout should be defined and env-overridable');
    m[1] = m[1] ?? m[2];
    const ms = eval(m[1].replaceAll('_', ''));
    assert.ok(ms >= 5 * 60_000, `expected a multi-minute ceiling, got ${ms}ms`);
  });
});
