/**
 * The experiment "a write the bound ended never lands afterwards", as a function a test file calls once with the client it
 * wants it run on (`Q-372`).
 *
 * ## Why it is a module, and why one file cannot run both clients
 *
 * The rule is held on two clients: the harness's own, and one whose `MONGO_URI` carries a `timeoutMS` below the bound
 * (pre-ship finding F1). The server's modules are singletons of a PROCESS — `config/loader.js` fixes its `CONFIG_PATH` at
 * first import, `db/mongo.js` holds one client — so a second door cannot be opened in the process that opened the first,
 * and the second client has to be a file of its own. Two files that each carry the lanes, the stall, the release and the
 * settle window are two copies of the part a copy gets subtly wrong; this is the one copy, and the files differ only in the
 * options they pass.
 *
 * The rule, the lanes and what a lane proves are described in `a-write-the-bound-ended-never-lands-db.test.js`.
 *
 * ## The options
 *
 * - `title`: the suite's name;
 * - `suite`: the harness database slug (unique per FILE: `a-db-harness-name-is-unique`);
 * - `query`: extra `MONGO_URI` options for the server's client (`'&timeoutMS=600'`), `''` for the harness's own;
 * - `reps`: how many times each lane is run;
 * - `minReps`: the fewest `reps` may be (default 5). A variant that runs the SAME lanes at a second lateness and is red or
 *   green at a handful of repetitions says so here, instead of lowering the floor for every file;
 * - `lateByMs`: how late the relay makes a bounded write reach the server (default `LATE_BY_MS`, 80). A variant that holds
 *   the rule at a lateness DERIVED from the product (`SERVER_FIRST_MARGIN_MS` + a margin, `Q-380`) passes it, and asserts
 *   its own floor over the product's figure — this module does not know which figure it was derived from;
 * - `laneIndexes`: run only these lanes of the full table (default all), by index. A narrow run has fewer lanes than
 *   workers, which is the shape that exposed `runAll` starting a lane's next repetition while the last one's settle window was
 *   still open (`Q-380`); the full table is still derived and floored whatever is run;
 * - `part`: run one part of a split experiment, `partOf(stem, index)` from `_landing-parts.mjs` (default none). The lanes are cut
 *   HERE from the table this module derives (`lanesOfPart`), so a part file cannot hand in a lane list that leaves a lane out;
 *   given together with `laneIndexes` it throws. That the parts of one experiment are its whole table, each lane once, is
 *   `the-parts-of-a-split-landing-experiment-run-every-lane-once.test.js`'s;
 * - `workers`: how many lanes are stalled at once (default `WORKERS`). A variant whose repetitions are spent sleeping (the relay's
 *   lateness on every bounded write, then the bound) and not on the event loop passes more;
 * - `boundMs`: the write bound and the hold deadline (default 1000). The client-timeout variant runs a longer bound so the
 *   client's clock, which every OTHER operation of the lane inherits too (reads, seeds, the door's own lookups), can sit
 *   well above how long those take under load and still below the bound;
 * - `clientTimeoutMs`: the `timeoutMS` the client is given in `query`, or `undefined`. When it is given the experiment also
 *   asserts that the URI names it, below the bound, that the driver set no clock from it (from driver 7.8.0 it is ignored,
 *   `Q-716`), and that no answer came before the server's deadline — the ORDER the bound promises: the server's deadline
 *   first, never a driver clock of the client's.
 */
import assert from 'node:assert/strict';
import { mongoSkipReason, TEST_MONGO_HOST, TEST_MONGO_PORT } from './_mongo-harness.mjs';
import { RECORD_PARTS, snapshotSpaceInOneRead, changedDocuments } from './_space-snapshot.mjs';
import { holdCounterLock, settleWithin, setWriteBoundForTest, eventually } from './_write-faults.mjs';
import { sawLiveWrite } from './_active-operations.mjs';
import { startDelayedWriteRelay } from './_delayed-write-relay.mjs';
import { openStalledWriteDoors, seedDoorSpace, stalledWriteDoors } from './_stalled-write-doors.mjs';
import { holderCases, loadHolderModules, seedHolderSpace, serverCallsOfLocks, LOCK_MAY_CALL } from './_seq-hold-cases.mjs';
import { elapse } from '../_shared/sleep.mjs';
import { assertLaneHeld } from './_landing-verdict.mjs';
import { lanesOfPart } from './_landing-parts.mjs';
import { DB_BOUNDS } from '../_shared/db-bounds.mjs';
import * as writeBound from '../../server/dist/db/write-bound.js';

const skip = await mongoSkipReason();

/** The least the bound may be set to (`config/env-num.ts`). */
let BOUND = { writeTimeoutMs: 1000, holdDeadlineMs: 1000 };
/** How late a bounded write reaches the server: the width of the window the defect lives in (see the docblock). */
const LATE_BY_MS = 80;
/**
 * How far past the CLIENT's clock an answer may come and still count as that clock's. The write that inherited the clock is
 * answered at about the clock (a bound that lets it through: ~1500 ms against a 3000 ms bound). Every other operation of a
 * lane inherits the same clock (the door's own lookups, the harness's reads) and, on a loaded machine, can be ended by it
 * too, later and at no fixed time; those are not the subject, so only an answer within this window of the clock is read as
 * the write's.
 */
const CLOCK_WINDOW_MS = 400;
/** How long, after a stall was released, a landing is waited for. */
const SETTLE_MS = DB_BOUNDS.landingSettle;
const POLL_MS = 250;
/** Lanes stalled at once by default: enough to keep the file's time down, few enough not to starve the driver's pool or the event loop. */
const WORKERS = 4;
/** How long past the bound a call may take to answer. */
let CAP_MS = BOUND.holdDeadlineMs + DB_BOUNDS.heldWriteSettles;
/**
 * What one stalled repetition is granted: the cap on its answer and its settle window. The file's own timeout counts it per
 * repetition, and a lane's lock is released with it as the drain's deadline.
 *
 * ## What it prevents
 *
 * The drain waits, after the lock went, until the server no longer runs the write it stalled, and throws when it does not stop in
 * time. It waited a fixed 5 s (`DEFAULT_DRAIN_MS`), which a stalled database outlasts: in CI run 42108181905 both fork lanes of the
 * client-timeout variant failed at once with "update … running 8 s, 106 write conflicts", while an unrelated write of the server
 * timed out on a socket read in the same seconds. Frozen for 6 s right after the release (Q-712's probe), the killed write stayed
 * alive 6.4 to 6.7 s, then answered its timeout and did not land. So the drain is given what the repetition is already given,
 * and it still throws past that: a write that never ends is still reported.
 */
const repetitionBudgetMs = () => CAP_MS + SETTLE_MS;

/** The server's `answered 5xx` log lines with the time they were said (`before` fills it, `after` stops it). */
const answered5xx = [];

/**
 * The server's `record position held … ended=timeout` lines with the time they were said: a hold the bound ended, by space and holder. The proof of a
 * stall for a lane whose write the 50 ms sample cannot see (`stallSaidBy` in `_seq-hold-cases.mjs`).
 */
const heldToTimeout = [];

/** Did the server say, while this call waited, that the lane's own hold was ended by the bound? */
const holdEndedByBound = (lane, startedAt, answeredAt) => !!lane.stallSaidBy && heldToTimeout.some(l => l.at >= startedAt - 50 && l.at <= answeredAt + 50
  && new RegExp(`\\bspace=${lane.space}\\b.*\\bholder=${lane.stallSaidBy.replace(/\./g, '\\.')} ended=timeout`).test(l.line));

/** Is a hold open on this space's horizon, of either kind (`util/horizon-holds.ts`)? Set by `before`, from the server's own registries. */
let holdOpenOn = () => false;

/**
 * {@link settleWithin}, its window counted from the moment the lane's write STALLED — a hold opened on the lane's space — not from the call.
 *
 * ## What it prevents
 *
 * The window is how long past the bound a stalled write may take to answer, and the bound starts at the write. A lane whose act does work of its own
 * before it reaches the stall (a file move: its plan, its pending tombstones, the holds on its jobs, the bytes; only then does the carry meet the lock)
 * spent that work inside the window while it was counted from the call. On a loaded CI runner (PR #1576, run 41374067183) the move's work before its
 * hold took over 1.7 s and the hold the bound ended took 1.8 s, so the lane read "no bound ended it" while the server had said it did
 * (`record position held 1.8s space=landlane26 … holder=file.move ended=timeout`). The work before the stall is still held to the window: a call that
 * opens no hold within it is counted from the call, as before.
 *
 * @returns {Promise<{ settled: boolean, fromStall: boolean, ok?: boolean, value?: unknown, error?: unknown, rest: Promise<unknown> }>}
 */
async function settleFromStall(call, space, ms) {
  const started = Date.now();
  let answered = false;
  let stalledAt = null;
  call.then(() => { answered = true; }, () => { answered = true; });
  await eventually(() => {
    if (stalledAt === null && holdOpenOn(space)) stalledAt = Date.now();
    return answered || stalledAt !== null;
  }, ms, 10);
  const res = await settleWithin(call, Math.max(0, (stalledAt ?? started) + ms - Date.now()));
  return { ...res, fromStall: stalledAt !== null };
}

/** Filled by `before`; the doors and the holder cases read them when they run. */
const env = {};
const ctx = {};

// ── The lanes ────────────────────────────────────────────────────────────────────────────────────────────────

/** One lane: a way to seed its own space, to stall it, and to call it. `expect503` — a door answers a status. */
const LANES = [];
const laneSpace = () => `landlane${LANES.length}`;

const DOOR_COUNT = stalledWriteDoors(env, 'x').length;
for (let i = 0; i < DOOR_COUNT; i++) {
  const space = laneSpace();
  const d = stalledWriteDoors(env, space)[i];
  LANES.push({ name: `door: ${d.name}`, space, collection: d.collection, expect503: true, seed: () => seedDoorSpace(env.fixture, space), lock: d.lock, call: d.call });
}
const HOLDERS = Object.entries(holderCases(ctx, 'x'));
for (const [holder, cases] of HOLDERS) {
  cases.forEach((c, k) => {
    const space = laneSpace();
    const mine = holderCases(ctx, space)[holder][k];
    const collection = mine.lock === 'counter' ? 'ythril_counters' : mine.collection;
    if (!collection) throw new Error(`holder case '${mine.label}' locks a document but names no collection in _seq-hold-cases.mjs`);
    LANES.push({
      name: `holder ${holder}: ${mine.label}`, space, collection, expect503: false, endedAs: mine.endedAs, baseOnly: mine.baseOnly, stallSaidBy: mine.stallSaidBy,
      seed: () => seedHolderSpace(env.fixture, space),
      lock: mine.lock === 'counter' ? () => holdCounterLock(env.fixture.mongo, space) : mine.lock,
      call: mine.run,
    });
  });
}

// ── One repetition of one lane ───────────────────────────────────────────────────────────────────────────────

/** The space's documents by identity, and its counter row — one read, so lanes at once do not exhaust the driver's pool. */
const readLane = (space) => snapshotSpaceInOneRead(env.fixture.mongo, space, RECORD_PARTS);

/**
 * Run one step of the FIXTURE — not the write under test — and, when it throws, say which step it was.
 *
 * A fixture step that dies is reported as "a repetition could not run", whose text is the driver's own (`Timed out during socket
 * read`) and names nothing of ours: the stack of a driver error holds no frame of this file. Which of the five steps it was is
 * what a reader needs first, because each runs through a different client.
 */
const step = (name, fn) => Promise.resolve().then(fn).catch((error) => {
  throw new Error(`during ${name}: ${error?.stack ?? error}`);
});

/**
 * Stall one lane, call it, and the moment it answers read its documents AND release the stall — in that order, in one
 * tick, so the read is on the wire before the abort and nothing is waited for between them.
 */
async function stallAndRelease(lane) {
  const lock = await step('the lock', () => lane.lock());
  let res;
  let atAnswer = null;
  let releaseError = null;
  let answered = false;
  let startedAt = 0;
  let answeredAt = 0;
  let watching = Promise.resolve(false);
  try {
    const started = Date.now();
    startedAt = started;
    watching = sawLiveWrite(env.fixture.mongo, lane.collection, () => answered);
    res = await settleFromStall(Promise.resolve().then(lane.call), lane.space, CAP_MS);
    answered = true;
    answeredAt = Date.now();
    res.elapsedMs = answeredAt - started;
    const reads = readLane(lane.space);
    const released = lock.release({ drainMs: repetitionBudgetMs() }).then(() => null, err => err);
    atAnswer = await step('the read at the answer', () => reads);
    releaseError = await released;
  } finally {
    answered = true;
    await lock.release({ drainMs: repetitionBudgetMs() }).catch(() => {});
  }
  if (!res.settled) await res.rest;
  const sawLive = await step('the watch for a live write', () => watching);
  return { res, atAnswer, releaseError, sawStall: sawLive || holdEndedByBound(lane, startedAt, answeredAt), startedAt, answeredAt };
}

/** Wait the settle window out, reading the lane every `POLL_MS`; the documents that differ from the answer's, by identity. */
async function watchForLanding(lane, atAnswer) {
  const landed = new Set();
  const until = Date.now() + SETTLE_MS;
  do {
    await elapse(POLL_MS, 'sampler interval: the lane is read every POLL_MS for the whole settle window, collecting every landing');
    for (const d of changedDocuments(atAnswer, await step('the read of the settle window', () => readLane(lane.space)))) landed.add(d);
  } while (Date.now() < until);
  return [...landed].sort();
}

/** What a repetition reports, once its settle window is over. */
async function finishOnce(lane, rep, ran) {
  const value = ran.res?.settled && ran.res.ok ? ran.res.value : undefined;
  return {
    rep,
    fixtureError: ran.error ? String(ran.error?.stack ?? ran.error) : null,
    answered: !!ran.res?.settled,
    elapsedMs: ran.res?.elapsedMs,
    sawStall: !!ran.sawStall,
    status: value?.status ?? value?.code,
    // What the answer SAID, so a repetition the bound did not end is told apart from one it did (`notASample` reads it).
    said: [value?.body?.error ?? value?.text, value?.body?.codeName].filter(Boolean).join(' / ').slice(0, 240),
    // The server's own account of WHY it answered 5xx is in its log, never in the body: the lines said while this call waited.
    // Read only for a call answered with no write alive, which is the one a reader then has to explain.
    serverSaid: ran.res?.settled && !ran.sawStall
      ? answered5xx.filter(l => l.at >= ran.startedAt - 50 && l.at <= ran.answeredAt + 50 && new RegExp(`\\b${lane.space}\\b`).test(l.line)).map(l => l.line.slice(0, 300)) : [],
    thrown: ran.res?.settled && !ran.res.ok ? `${ran.res.error?.name}: ${String(ran.res.error?.message).slice(0, 200)}` : null,
    releaseError: ran.releaseError ? String(ran.releaseError.message ?? ran.releaseError) : null,
    fromStall: !!ran.res?.fromStall,
    landed: ran.atAnswer ? await watchForLanding(lane, ran.atAnswer) : [],
  };
}

/** How many times in all one repetition is run when the attempts before it proved nothing (see {@link notASample}). */
const MAX_ATTEMPTS = 4;

/**
 * Did this repetition prove nothing, because the thing it exists to hold up never happened?
 *
 * ## What it prevents
 *
 * The rule is "a write the bound ended never lands". A repetition says something about it only when a write was ALIVE behind
 * the lock while the call waited: the server was asked, every 50 ms, for the whole of the call. A call that was answered with
 * no write ever alive was ended by something that is not the bound ending a write — the door answered before it had a write to
 * stall (a store failure of the loaded machine, a connection the driver had to open again), so there is nothing the lock could
 * have held and nothing that could land. Counting it as a sample failed the lane on the machine's load rather than on the
 * rule; counting it as GREEN would be the opposite fault, a lane that passes having stalled nothing.
 *
 * So it is neither: it is run again, up to {@link MAX_ATTEMPTS} times, and when the attempts run out it is reported as it is
 * (the lane fails on "no write was ever alive", which is then a fact about the door and not about one unlucky moment).
 * An attempt discarded this way is still read for a landing: nothing it left may appear later.
 *
 * A repetition that did not answer, or whose fixture failed, is NOT this: those are the rule's own failures.
 */
const notASample = (r) => r.answered && !r.fixtureError && !r.sawStall;

/**
 * Every repetition of every lane, `WORKERS` stalls at a time. A lane's repetitions are in order, and its settle window
 * is waited out in the BACKGROUND of the next lanes' stalls — only the next repetition of the same lane waits for it.
 *
 * A repetition that proved nothing ({@link notASample}) is queued again for the next round, after every settle window of
 * this one has closed, so its seed never lands under another attempt's open window. `discarded[i]` holds the attempts
 * of lane `i` that were not samples; `results[i]` holds exactly one entry per repetition.
 */
async function runAll(lanes, results, reps, discarded, workers) {
  let tasks = [];
  for (let rep = 0; rep < reps; rep++) lanes.forEach((lane, i) => tasks.push({ lane, i, rep, attempt: 1 }));
  const previous = lanes.map(() => Promise.resolve());
  while (tasks.length > 0) {
    const queue = tasks;
    tasks = [];
    await runRound(queue, previous, results, discarded, tasks, workers);
  }
}

/** One pass over `tasks`, `workers` stalls at a time: the repetitions that proved nothing are pushed onto `again` for the next. */
async function runRound(tasks, previous, results, discarded, again, workers) {
  const watching = [];
  let next = 0;
  async function worker() {
    for (let t = tasks[next++]; t; t = tasks[next++]) {
      // The lane's NEXT repetition waits for THIS one's settle window, and is told so the moment this one is TAKEN — not after
      // its stall has run: a worker that pulls the lane's next repetition while this one is still stalling must find this one's
      // `done`, or it seeds the lane (wipe, insert, counter) under an open settle window, and the experiment reports its own
      // seed as a landing (`Q-380`).
      const before = previous[t.i];
      let done = () => {};
      previous[t.i] = new Promise(resolve => { done = resolve; });
      await before;
      const ran = await step('the seed', () => t.lane.seed()).then(() => stallAndRelease(t.lane)).catch(error => ({ error }));
      const finished = finishOnce(t.lane, t.rep, ran)
        .catch(error => ({ rep: t.rep, fixtureError: String(error?.stack ?? error), landed: [], serverSaid: [] }))
        .then(r => {
          if (notASample(r) && t.attempt < MAX_ATTEMPTS) {
            discarded[t.i].push({ ...r, attempt: t.attempt });
            again.push({ ...t, attempt: t.attempt + 1 });
          } else {
            results[t.i].push({ ...r, attempts: t.attempt });
          }
        });
      finished.then(done);
      watching.push(finished);
    }
  }
  await Promise.all(Array.from({ length: workers }, worker));
  await Promise.all(watching);
}

// ── The experiment, then one case per lane ───────────────────────────────────────────────────────────────────

/**
 * The experiment for one client, as data the test file declares: its title and skip, the `before`/`after` that run it, and
 * one case per check. Call it ONCE per test file (see the docblock for why).
 *
 * ## Why it returns cases instead of calling `describe` and `it` itself
 *
 * Node records a test against the file that CALLED `it`, not the file it ran. While this module declared the suite, all of
 * its cases were recorded under `_write-landing-experiment.mjs`, and the two test files that run it reported no test of
 * their own — so the CI gate that proves every test file ran (`scripts/executed-tests.mjs`) named both as never run, and
 * their durations went to a helper. The test file declares: `describe(x.title, { skip: x.skip }, () => { before(x.before,
 * { timeout: x.timeout }); after(x.after); for (const c of x.cases) it(c.name, c.fn); })`. `a-test-is-declared-where-it-runs`
 * holds that no helper module declares a test.
 *
 * @param {{ title: string, suite: string, query: string, reps: number, minReps?: number, lateByMs?: number, laneIndexes?: number[], part?: { stem: string, index: number, count: number }, workers?: number, clientTimeoutMs?: number, boundMs?: number, holdMs?: number }} o
 *   `boundMs`: the write bound the experiment sets (default 1000, the least it may be); `holdMs`: the hold deadline (default
 *   the same). A variant that asserts WHEN an answer came gives the hold more than the bound: an operation late in a hold is
 *   bounded by what is left of the hold, which is less than the bound, and would read as an early answer
 * @returns {{ title: string, skip: string | false | undefined, lateByMs: number, laneCount: number, timeout: number, before: () => Promise<void>, after: () => Promise<void>, cases: Array<{ name: string, fn: () => void }> }}
 */
export function landingExperiment({ title, suite, query, reps, minReps = 5, lateByMs = LATE_BY_MS, laneIndexes: given, part, workers = WORKERS, clientTimeoutMs, boundMs = 1000, holdMs = boundMs }) {
  const REPS = reps;
  BOUND = { writeTimeoutMs: boundMs, holdDeadlineMs: holdMs };
  CAP_MS = holdMs + DB_BOUNDS.heldWriteSettles;
  if (!Number.isInteger(workers) || workers < 1) throw new Error(`landingExperiment: workers ${workers} is not a count of stalls`);
  if (part !== undefined && given !== undefined) throw new Error('landingExperiment: a part takes its lanes from partOf alone, never from laneIndexes as well');
  const laneIndexes = part === undefined ? given : lanesOfPart(LANES.length, part.index, part.count);
  if (laneIndexes !== undefined && !laneIndexes.every(i => Number.isInteger(i) && i >= 0 && i < LANES.length)) {
    throw new Error(`landingExperiment: laneIndexes [${laneIndexes}] names a lane outside the table of ${LANES.length}`);
  }
  /** The lanes this run walks: the whole table unless it was narrowed. Its spaces are the only ones opened. */
  const narrowed = laneIndexes === undefined ? LANES : laneIndexes.map(i => LANES[i]);
  /**
   * The two VARIANTS of this experiment (a client whose URI sets `timeoutMS`, a command that reaches the server late) leave out the lanes a case marks `baseOnly`
   * (`_seq-hold-cases.mjs`, with its reason): a multi-step act whose first statements answer on their own clocks before the stall, which a variant's one clock
   * (or one lateness per statement) cannot be told apart from. The base experiment reads them.
   */
  const isBase = (query ?? '') === '' && lateByMs === LATE_BY_MS;
  const lanes = narrowed.filter(l => isBase || !l.baseOnly);
  let doors;
  let relay;
  let seamError = null;
  let restoreBound = () => {};
  let stopListening = () => {};
  /** `results[laneIndex]` — one entry per repetition. */
  const results = lanes.map(() => []);
  /** `discarded[laneIndex]` — the attempts that proved nothing ({@link notASample}) and were run again. */
  const discarded = lanes.map(() => []);
  const cases = [];
  const it = (name, fn) => cases.push({ name, fn });

  {
    it('the write bound has a test seam (db/write-bound.ts setWriteBoundForTest)', () => {
      assert.equal(seamError, null, seamError?.message);
    });

    it('the lanes are derived and floored, so an empty table cannot pass', () => {
      assert.ok(DOOR_COUNT >= 4, `only ${DOOR_COUNT} door(s) in _stalled-write-doors.mjs — the table or its import is broken`);
      const holderCaseCount = HOLDERS.reduce((n, [, cases]) => n + cases.length, 0);
      assert.ok(holderCaseCount >= 15, `only ${holderCaseCount} holder case(s) in _seq-hold-cases.mjs — the table or its import is broken`);
      assert.equal(LANES.length, DOOR_COUNT + holderCaseCount);
      assert.equal(new Set(LANES.map(l => l.space)).size, LANES.length, 'two lanes share a space, so one lane would read the other\'s writes');
      assert.ok(REPS >= minReps && SETTLE_MS >= 3000 && BOUND.holdDeadlineMs >= 1000, 'the repetition, settle window and bound are what the rule is held at');
      assert.ok(lanes.length >= 1 && lanes.every(l => LANES.includes(l)), 'the narrowed run walks a lane the table does not have');
    });

    if (clientTimeoutMs !== undefined) {
      it('the server\'s client was opened with the URI option, below the bound, and the driver set no clock from it', () => {
        assert.ok(clientTimeoutMs < BOUND.writeTimeoutMs, `the URI timeoutMS (${clientTimeoutMs}) must be below the bound (${BOUND.writeTimeoutMs}) or it proves nothing`);
        // The variant is not the harness's own client in disguise: the URI the server's client was opened with names the option.
        assert.match(process.env['MONGO_URI'] ?? '', new RegExp(`[?&]timeoutMS=${clientTimeoutMs}(&|$)`), 'MONGO_URI does not carry the timeoutMS this variant is about');
        // From driver 7.8.0 the option is parsed and ignored (CVE-2026-119179, Q-716): an operator who still names it gets no clock on any call.
        assert.equal(env.door.mongo.getMongo().options.timeoutMS, undefined, 'the driver set a client clock from MONGO_URI\'s timeoutMS');
      });
    }

    it('the fixture steps run on a client of their own, which carries no client clock: only the write under test meets the server\'s', () => {
      const fixtureClient = env.fixture.mongo.getMongo();
      assert.notEqual(fixtureClient, env.door.mongo.getMongo(), 'the fixture steps run through the server\'s client, so its option ends a seed or a lock too');
      assert.ok(!fixtureClient.options.timeoutMS, `the fixture client carries timeoutMS=${fixtureClient.options.timeoutMS}: its own steps would die of it on a loaded host`);
      // And no lock calls a server module that WRITES: that write would run on the server's client, the one that carries the clock (Q-649). Derived from the table's
      // own lock functions; the modules a lock may name are listed with their reason (`LOCK_MAY_CALL`), so a new one is a decision and not a default.
      const { inspected, calls } = serverCallsOfLocks(holderCases(ctx, 'x'));
      assert.ok(inspected >= 10, `only ${inspected} lock function(s) read — the table or the reading of it is broken`);
      assert.ok(calls.length >= Object.keys(LOCK_MAY_CALL).length, `only ${calls.length} server call(s) found in the locks — the reading found none of what LOCK_MAY_CALL lists`);
      assert.deepEqual(calls.filter(c => !(c.call in LOCK_MAY_CALL)).map(c => `${c.holder}: '${c.label}' calls ctx.mods.${c.call}`), [],
        "a holder lane's lock calls a server module: its writes would run on the server's client, which carries the clock. Write the row through the fixture (`ctx.fixture`), or list the module in LOCK_MAY_CALL with the reason it writes nothing");
    });

    it('the relay held writes back, so the server\'s deadline really was later than the client\'s', () => {
      assert.ok(relay.delayedWrites() > 0,
        `the relay held back no bounded write in ${REPS * lanes.length} lane-repetitions — the lateness this file depends on was not produced`);
    });

    it('a stalled call\'s window is counted from its stall: the lanes\' holds were seen opening (util/horizon-holds.ts horizonHoldsForTest)', () => {
      const all = results.flat();
      assert.ok(all.some(r => r.fromStall), `none of ${all.length} repetitions saw its lane's hold open — the server's hold registries were not reached, so every window was counted from the call again`);
    });

    for (const [i, lane] of lanes.entries()) {
      it(`${lane.name}: nothing it would have written lands after the answer (${REPS} repetitions)`, (t) => {
        const rs = results[i];
        for (const r of discarded[i]) {
          t.diagnostic(`${lane.name}: attempt ${r.attempt} of #${r.rep} proved nothing and was run again — answered after ${r.elapsedMs} ms (${r.thrown ?? r.status}), no write alive on ${lane.collection}: ${r.said || r.thrown}; the server said: ${r.serverSaid.join(' | ') || 'nothing'}`);
        }
        const took = rs.filter(r => r.answered).map(r => r.elapsedMs).sort((a, b) => a - b);
        if (took.length > 0) t.diagnostic(`${lane.name}: answered ${took[0]}..${took[took.length - 1]} ms after the call; ${rs.filter(r => r.fromStall).length} of ${rs.length} windows counted from the stall`);
        assertLaneHeld(lane, rs, discarded[i], {
          reps: REPS, capMs: CAP_MS, maxAttempts: MAX_ATTEMPTS, clockWindowMs: CLOCK_WINDOW_MS, clientTimeoutMs, boundMs: BOUND.writeTimeoutMs, seamError,
        });
      });
    }
  }

  return {
    title,
    skip,
    lateByMs,
    laneCount: lanes.length,
    timeout: 120_000 + REPS * lanes.length * repetitionBudgetMs() / workers,
    async before() {
      relay = await startDelayedWriteRelay({ host: TEST_MONGO_HOST, port: TEST_MONGO_PORT });
      doors = await openStalledWriteDoors({ suite, spaces: lanes.map(l => l.space), mongoPort: relay.port, mongoQuery: query, fixtureClient: true });
      Object.assign(env, doors.env);
      Object.assign(ctx, { door: env.door, fixture: env.fixture, mods: await loadHolderModules() });
      try { restoreBound = await setWriteBoundForTest(BOUND); } catch (err) { seamError = err; return; }
      relay.setDelay(lateByMs);
      const { horizonHoldsForTest } = await import('../../server/dist/util/horizon-holds.js');
      holdOpenOn = (space) => horizonHoldsForTest().some(h => h.lowest(space) !== undefined);
      const { subscribeLogLines } = await import('../../server/dist/util/log.js');
      stopListening = subscribeLogLines((line) => {
        if (/answered 5\d\d/.test(line)) { answered5xx.push({ at: Date.now(), line }); if (answered5xx.length > 500) answered5xx.shift(); }
        if (/record position held .* ended=timeout/.test(line)) { heldToTimeout.push({ at: Date.now(), line }); if (heldToTimeout.length > 500) heldToTimeout.shift(); }
      });
      await runAll(lanes, results, REPS, discarded, workers);
    },
    async after() {
      stopListening();
      restoreBound();
      await doors?.close();
      await relay?.close();
    },
    cases,
  };
}

// A namespace import: a build without `KILL_WAIT_MS` fails the late variant's floor case instead of every file at link time.
const { SERVER_FIRST_MARGIN_MS, KILL_WAIT_MS } = writeBound;
/** How far past the backstop's last look the late variant's server deadline falls: enough that it is plainly after the answer. */
const LATE_PAST_MS = 100;
/**
 * Lanes the late variant stalls at once. Its repetitions are spent sleeping (the relay's lateness on every bounded write, then the
 * bound), not on the event loop: twice the default puts no more load on the loop than the base file's stalls do.
 */
const LATE_WORKERS = 2 * WORKERS;

/**
 * The LATE variant (`Q-380`): the experiment with every bounded write reaching the server past the backstop's margin AND its kill
 * window, so only the kill ends the operation before the answer. One copy for each of its part files; what the figures are and why
 * is `a-write-the-bound-ended-never-lands-when-the-command-is-late-db.test.js`'s docblock. Its first case is the floor that the
 * lateness really is past both, derived from the built `write-bound.js`, never a literal.
 *
 * @param {{ title: string, suite: string, part: { stem: string, index: number, count: number } }} o
 */
export function lateCommandExperiment({ title, suite, part }) {
  const x = landingExperiment({
    title,
    suite,
    query: '',
    // As the diagnosis found enough to be red without the kill step: a lane is a window, not a race.
    reps: 3,
    minReps: 3,
    lateByMs: SERVER_FIRST_MARGIN_MS + (KILL_WAIT_MS ?? 0) + LATE_PAST_MS,
    // The relay holds EVERY bounded write of a lane back, so an operation that is not the first of its hold starts its clock a
    // lateness later each. At the 1000 ms hold the 80 ms file keeps, the hold's own deadline was spent by the first writes of the
    // pushed-fork lanes and the write the lane stalls was never SENT (a hold whose time is spent refuses the next operation): the
    // lane stalled nothing. A hold of 10 000 ms leaves every lane's stalled write its own full bound; the per-operation bound
    // stays the 1000 ms minimum.
    holdMs: 10_000,
    boundMs: 1000,
    workers: LATE_WORKERS,
    part,
  });
  const floor = {
    name: 'the lateness is past the backstop\'s margin AND its kill window, so only the kill ends the operation before the answer',
    fn: () => {
      assert.ok(Number.isInteger(SERVER_FIRST_MARGIN_MS) && SERVER_FIRST_MARGIN_MS > 0, `SERVER_FIRST_MARGIN_MS is ${SERVER_FIRST_MARGIN_MS}`);
      assert.ok(Number.isInteger(KILL_WAIT_MS) && KILL_WAIT_MS > 0, `KILL_WAIT_MS is ${KILL_WAIT_MS}`);
      assert.ok(x.lateByMs > SERVER_FIRST_MARGIN_MS + KILL_WAIT_MS,
        `the relay holds a write back ${x.lateByMs} ms, not past the ${SERVER_FIRST_MARGIN_MS} ms margin plus the ${KILL_WAIT_MS} ms kill window: `
        + 'a backstop that only waited would pass');
    },
  };
  return { ...x, cases: [floor, ...x.cases] };
}
