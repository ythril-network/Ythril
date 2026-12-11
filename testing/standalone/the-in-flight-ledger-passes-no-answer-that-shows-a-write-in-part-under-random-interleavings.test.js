/**
 * The triple index's change-stream follower and its barrier pass no verdict that lets an answer show a commit in part or lack an acknowledged write, under
 * random interleavings of commits, stream batches, applies, barrier reads, restarts, two processes, a lease handoff, a swap by another process and a loss of
 * oplog history (Q-961 S15; the barrier design's option C; `server/src/rdf/triple-index/commit-feed.ts`, `commit-stream.ts`).
 *
 * The file keeps its name from the in-flight ledger it checked before S15 (fourteen review rounds, each a write path that reported what the index held
 * wrongly); the ledger is gone, and the same oracle now holds the follower that reads the store's own commit order.
 *
 * ## The rule (ticket Q-961)
 *
 * Every write acknowledged before a barrier read is in the index at the counter the verdict passes; a commit not yet acknowledged may be missing, and is in
 * it whole or not at all. `_ledger-model.mjs` holds the model, the oracle and the step kinds; the feed and its certified time are the real module's.
 *
 * ## The cases
 *
 *  - **(1)** (control) a write applied whole, read after its commit: the verdict passes, the index whole. A barrier that refuses everything would pass
 *    every other case here for nothing.
 *  - **(2)** a transaction of three records whose events come in two batches: the first batch's apply holds none of it, the verdict over it passes only
 *    with none, and the next apply holds all of it.
 *  - **(3)** each mix (one process, a restart, two processes with a lease handoff, a swap by another process, a loss of oplog history), {@link SEEDS} seeds
 *    each: no verdict passed shows a commit in part or lacks an acknowledged write, and every sequence ends in a tail whose verdicts pass (the star path is
 *    never off for good). A failure prints the seed; `FUZZ_SEED=<n> FUZZ_MIX=<mix>` replays one.
 *  - **(4)** the negative controls, each caught by the oracle within the same seeds: a batch cut inside a commit time (`cutInside`), forms read now and not
 *    at the batch's end time (`formsNow`), a read time taken before the last acknowledged write (`earlyReadTime`), a swapped-in build read as
 *    `ready` before the follower's first apply (`swapReady`; the swap mix found it in the first run of this checker), and a first apply after a swap that ends
 *    before the time the fill ended by (`earlyApply`; the swap mix found 3 of 4 000 seeds passing a commit the fill read in part, at the first run of the
 *    status fix: `TripleIndexState.readyAfterTs`).
 *  - **(5)** each mix passes a share of its verdicts at least its floor, set below what {@link SEEDS} = 40 000 measured, so a barrier that refuses more
 *    than it must fails.
 *  - **(6)** a split write (an unordered `bulkWrite` or an `insertMany`: several commits, outside a transaction) that has committed its first part and not
 *    ended: the follower, read at the time it stands, applies none of it (a marker is open: `open-writes.ts`), and the verdict over it passes only with none.
 *    Under `noMarkers` the first part is applied alone and the oracle says so.
 *
 * ## What the S15 fix round added (the review's F1 to F9)
 *
 * The model gained what the review found it lacked: the build check of the apply (F2, F8), the apply in chunks (F8), the journal part of a run, the run that
 * finds no change (F1), the tick the stream certifies (F5) and the split write with its marker (F9), each with its negative control: the code of the round
 * before, which the checker must catch (`noBuildCheck`, `chunkReady`, `journalNow`, `emptyKeepsA`, `eventCertifies`, `noMarkers`).
 *
 * ## What the S15 fix round 3 added (the second review's F1 to F6)
 *
 * The `request` mix: a write request of several stages under one marker (`stageMarkers`, F1), a request that skips the marker (`unmarkedWrite`, F2), the feed's
 * `forget` (`forgetDrops`, F3), a marker that cannot be written (`failOpenGoesOn`), a marker on a skewed clock (`wallClockExpiry`), the markers read live after
 * `S` (`markersFirst`), the follower's sweep of ended markers (`sweepEarly`, F5), and a fill that ended before its swap: `noBuildCheck` now drops the build check
 * alone and `noReadyAfterGuard` the `readyAfter` guard alone, each with a control of its own (F6's family). The checker is red on 0ae31e954 for `forget` (the
 * real feed is the model's: its default sequences hold a `forget` step).
 *
 * ## What the S15 fix round 4 added (the third review's R1, R2, R3)
 *
 * The `request` mix gained markers that age with a renewal by the request's heartbeat (`ageBound`), a request that outlives the bound (`pause`), a client that
 * disconnects before the request's last write (`disconnect`) and a write that may still land after its request failed (`failRequest`, `landLate`), each with a control
 * the checker must catch: `noHeartbeat` (a marker aged by its write time, R2), `endOnClose` (R1) and `endsOnFailure` (R3). `staleCommit` is now a step of every run
 * when the run applied a chunk first (it retakes its lease between chunks, `follow.ts`), the step the real store takes; see {@link REDUNDANT_IN_THE_MODEL} for
 * `noBuildCheck`.
 *
 * The 40 000-seed run of the round before found `two` seed 25351: a run cut between its chunks by a lease handoff, and the next holder's apply, ending below the
 * cut chunk's commit, marked the index `ready` over it. A chunk but the last now marks its run's end time (`readyAfterTs`); `chunkForgets` is the code before.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MIXES, STEPS, newWorld, play, sequenceOf } from './_ledger-model.mjs';

/** How many sequences each mix plays: seeds 0 to SEEDS - 1 (a fixed list, so a run is the same everywhere). */
const SEEDS = Number(process.env['FUZZ_SEEDS'] ?? 4000);
/** The negative controls: each must be caught. */
const CONTROLS = ['cutInside', 'formsNow', 'earlyReadTime', 'swapReady', 'earlyApply', 'noMarkers', 'noBuildCheck', 'noReadyAfterGuard', 'chunkReady', 'chunkForgets', 'journalNow', 'emptyKeepsA', 'eventCertifies',
  'stageMarkers', 'unmarkedWrite', 'failOpenGoesOn', 'forgetDrops', 'wallClockExpiry', 'markersFirst', 'sweepEarly', 'noHeartbeat', 'endOnClose', 'endsOnFailure'];
/** The controls whose fault is a barrier that never passes again, not an answer in part: the checker catches them by a tail whose verdict is refused. */
const CAUGHT_BY_THE_TAIL = new Set(['emptyKeepsA']);
/**
 * The sequences that found a control's fault on the code before its fix, beyond the default {@link SEEDS}: each is played with the seeds, so the control is
 * caught in a default run too. `two` 25351: the 40 000-seed run of the S15 fix round (a run cut between its chunks, then an apply that ends below it).
 */
const FOUND_BY = { chunkForgets: [['two', 25351]], noBuildCheck: [['request', 24955]] };
/** Whether `w` shows control `control`'s fault. */
const caughtIn = (control, w) => (CAUGHT_BY_THE_TAIL.has(control) ? !w.live : w.violations.length > 0);
/**
 * The least share of verdicts each mix passes, per mix: set below the shares 40 000 seeds measured (printed by case 5 as `share`), with a margin for the
 * fewer seeds of a default run.
 */
const FLOORS = { one: 0.2, restart: 0.15, two: 0.15, swap: 0.15, loss: 0.12, split: 0.12, request: 0.1 };

const run = (w, names, rnd = () => 0.5) => { for (const n of names) STEPS[n](w, rnd); return w; };

/** A generator that answers `values` in turn, then 0.5. */
const seq = (...values) => () => values.shift() ?? 0.5;
/** The generator values of a one-record `write` of record `i` (no delete). */
const writeOf = (i) => seq(0, (i + 0.1) / 5, 0.9);
/** Every event of the oplog delivered to process `p`. */
const deliverAll = (w, p) => { while (p.cursor < w.oplog.length) STEPS.deliver({ ...w, procs: [p] }, () => 0.99); };
/** One event of the oplog delivered to process `p` (the generator 0 gives a budget of one). */
const deliverOne = (w, p) => STEPS.deliver({ ...w, procs: [p] }, () => 0);

/**
 * The histories only a hand-written order shows, for the controls whose fault needs a long, specific interleaving that a random sequence of 20 to 60 steps
 * meets in fewer than one of 40 000: each answers the world after it, and the same history under the code now must show no write in part (case 4 asserts both).
 */
const SCRIPTED = {
  // The markers are read before `S`: a write that began between the two is missed (the same history as case 6, with a read of the markers first).
  markersFirst: (variant) => {
    const w = newWorld({ variant });
    const p = w.procs[0];
    STEPS.snapshotMarkers(w, () => 0);
    STEPS.splitStart(w, seq(0, 0, 0.5, 0.9));
    STEPS.splitPart(w);
    STEPS.noise(w);
    deliverAll(w, p);
    STEPS.prepare(w);
    STEPS.commit(w);
    STEPS.read(w, () => 0);
    STEPS.noise(w);
    deliverAll(w, p);
    STEPS.verdict(w, () => 0);
    return w;
  },
  // An ended marker removed before the index passed its end: a process whose stream stands inside the write applies one part of it.
  sweepEarly: (variant) => {
    const w = newWorld({ processes: 2, variant });
    const p1 = w.procs[1];
    STEPS.splitStart(w, seq(0, 0, 0.5, 0.9));
    STEPS.splitPart(w);
    STEPS.read(w, () => 0.99);
    STEPS.splitPart(w);
    STEPS.splitEnd(w);
    STEPS.sweep(w);
    deliverOne(w, p1);
    deliverOne(w, p1);
    w.lease = 1;
    STEPS.prepare(w);
    STEPS.commit(w);
    STEPS.verdict(w, () => 0.99);
    return w;
  },
  // A request whose write may still land ends its marker with the request: the follower applies the part that committed, and the rest lands after (R3).
  endsOnFailure: (variant) => {
    const w = newWorld({ variant });
    const p = w.procs[0];
    STEPS.splitStart(w, seq(0, 0, 0.5, 0.9));
    STEPS.splitPart(w);
    STEPS.failRequest(w);
    STEPS.noise(w);
    deliverAll(w, p);
    STEPS.prepare(w);
    STEPS.commit(w);
    STEPS.read(w, () => 0);
    STEPS.noise(w);
    deliverAll(w, p);
    STEPS.verdict(w, () => 0);
    return w;
  },
  // A run that lost its lease lands its last chunk below the time another holder's cut run marked (`readyAfter`): the index is ready over that run's first chunk.
  noReadyAfterGuard: (variant) => {
    const w = newWorld({ processes: 2, variant });
    const [p0, p1] = w.procs;
    STEPS.write(w, writeOf(0));
    STEPS.read(w, () => 0.99);
    STEPS.noise(w);
    deliverAll(w, p0);
    deliverAll(w, p1);
    STEPS.prepare(w);
    STEPS.handoff(w);
    // The second holder's run has three records in two chunks, the first holding the record written twice at its later value and not the one written between.
    for (const i of [1, 2, 1]) STEPS.write(w, writeOf(i));
    STEPS.noise(w);
    deliverAll(w, p1);
    STEPS.prepare(w);
    STEPS.commit(w);
    STEPS.staleCommit(w);
    STEPS.verdict(w, () => 0.99);
    return w;
  },
};
/**
 * Controls the model cannot show, each with the reason, and what the case asserts instead: that the control is not caught. `noBuildCheck`: an apply prepared
 * under one build that lands on the next writes forms read at its own time over the fill's rows, and the next apply re-reads every key changed after the new
 * build's start (`index.A >= S` already refuses an apply that ends at or below it, and an older one repairs what it wrote): the check guards only the form of
 * the statements (R3: one form per index), which the model does not have. The control is kept so the day the model gains a form the check carries its weight,
 * the case says so (it is then caught, and the entry goes).
 *
 * The step the real store takes is in the model since the S15 fix round 4 (`staleCommit` after a chunk: a run that lost its lease takes it again between its chunks,
 * `follow.ts` `applyInChunks`), and the control is still caught in none of {@link SEEDS} sequences, which is the redundancy shown by a reachable step. In the store
 * (`store.ts` `applyInTransaction`) the lease is checked first (line 390), a form change marks the index stale in one statement (392-394), and the build is one more
 * term of the filter that also holds the stored applied time to the batch's range and a `catching-up` index to its `readyAfterTs` (402-405): a stale chunk that
 * passes the lease and the range lands only keys read at its own end time over rows whose every later change is in the range, which the next apply repairs.
 */
// S15 fix round 5: the 40 000-seed run caught `noBuildCheck` in `request` seed 24955 (1 of 280 000 sequences), so the model does reach it now and the entry goes, as the
// case said it would; the sequence is in FOUND_BY, so a default run catches the control too. The paragraph above says why the control was long caught in none.
const REDUNDANT_IN_THE_MODEL = new Set();

describe('the change-stream follower passes no answer that shows a commit in part, under random interleavings', () => {
  it('(1) a write applied whole and read after its commit passes, the index whole', () => {
    const w = run(newWorld(), ['write', 'ack', 'deliver', 'deliver', 'deliver', 'noise', 'deliver', 'prepare', 'commit', 'noise', 'deliver', 'read', 'noise', 'deliver', 'verdict']);
    assert.equal(w.verdicts.passed, 1, `the verdict passed: ${JSON.stringify(w.verdicts)}`);
    assert.deepEqual(w.violations, []);
  });

  it('(2) a transaction whose events come in two batches is applied none, then whole', () => {
    for (const variant of [{}, { cutInside: true }]) {
      const w = newWorld({ variant });
      // Three records in one commit (the generator picks them from 0.1, 0.5 and 0.9).
      const picks = [0.9, 0.1, 0.5, 0.9];
      STEPS.write(w, () => picks.shift() ?? 0.5);
      STEPS.ack(w, () => 0);
      STEPS.noise(w);
      const p = w.procs[0];
      // One event of the transaction: the stream stands inside its commit time.
      STEPS.deliver(w, (() => { const r = [0, 0, 0.1]; return () => r.shift() ?? 0.1; })());
      assert.equal(p.within, 1, 'the stream stands inside the transaction');
      STEPS.prepare(w);
      STEPS.commit(w);
      STEPS.read(w, () => 0);
      STEPS.noise(w);
      while (p.cursor < w.oplog.length) STEPS.deliver(w, () => 0.99);
      STEPS.verdict(w, () => 0);
      if (variant.cutInside) assert.ok(w.violations.length > 0, 'a batch cut inside the commit time shows the transaction in part, and the oracle says so');
      else assert.deepEqual(w.violations, [], 'no verdict shows the transaction in part');
    }
  });

  it('(6) a split write that has committed its first part and not ended is applied in none of its parts, and the verdict over it passes only with none', () => {
    for (const variant of [{}, { noMarkers: true }]) {
      const w = newWorld({ variant });
      // Two records written one commit each (the generator picks two parts, r0 and r2, and no delete).
      const picks = [0, 0, 0.5, 0.9];
      STEPS.splitStart(w, () => picks.shift() ?? 0.5);
      STEPS.splitPart(w);
      STEPS.noise(w);
      const p = w.procs[0];
      while (p.cursor < w.oplog.length) STEPS.deliver(w, () => 0.99);
      STEPS.prepare(w);
      STEPS.commit(w);
      STEPS.read(w, () => 0);
      STEPS.noise(w);
      while (p.cursor < w.oplog.length) STEPS.deliver(w, () => 0.99);
      STEPS.verdict(w, () => 0);
      if (variant.noMarkers) assert.ok(w.violations.length > 0, 'a split write applied in part, and the oracle says so');
      else assert.deepEqual(w.violations, [], 'no verdict shows the split write in part');
    }
  });

  const replay = process.env['FUZZ_SEED'];
  for (const mix of Object.keys(MIXES)) {
    it(`(3) ${mix}: no verdict passed shows a commit in part or lacks an acknowledged write, and the tail passes (${SEEDS} seeds)`, () => {
      const seeds = replay !== undefined && (process.env['FUZZ_MIX'] ?? mix) === mix ? [Number(replay)] : Array.from({ length: SEEDS }, (_, s) => s);
      const wrong = [];
      const dead = [];
      for (const seed of seeds) {
        const w = play(sequenceOf(seed, mix));
        if (w.violations.length > 0) wrong.push({ seed, first: w.violations[0] });
        if (!w.live) dead.push(seed);
      }
      const show = (v) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? Number(x) : x));
      assert.deepEqual(wrong.slice(0, 5).map(show), [], `${wrong.length} of ${seeds.length} seeds passed a wrong verdict; replay: FUZZ_MIX=${mix} FUZZ_SEED=<seed>`);
      assert.deepEqual(dead.slice(0, 10), [], `${dead.length} of ${seeds.length} seeds ended with the tail's verdict refused`);
    });
  }

  for (const control of CONTROLS) {
    it(`(4) the negative control ${control} is caught within the seeds`, () => {
      let caught = 0;
      let first = null;
      for (const mix of Object.keys(MIXES)) {
        for (let seed = 0; seed < SEEDS; seed++) {
          const w = play(sequenceOf(seed, mix), { [control]: true });
          if (caughtIn(control, w)) { caught++; first ??= `${mix} seed ${seed}`; }
        }
      }
      for (const [mix, seed] of FOUND_BY[control] ?? []) {
        if (seed < SEEDS) continue;
        if (caughtIn(control, play(sequenceOf(seed, mix), { [control]: true }))) { caught++; first ??= `${mix} seed ${seed} (found by)`; }
      }
      const scripted = SCRIPTED[control];
      if (scripted !== undefined) {
        assert.deepEqual(scripted({}).violations, [], `the hand-written history of ${control} shows a write in part under the code now`);
        if (caughtIn(control, scripted({ [control]: true }))) { caught++; first ??= 'the hand-written history'; }
      }
      console.log(`# S15 checker: control ${control} caught in ${caught} of ${SEEDS * Object.keys(MIXES).length} sequences (first ${first})`);
      if (REDUNDANT_IN_THE_MODEL.has(control)) { assert.equal(caught, 0, `${control} is caught: the model gained what makes it reachable, so drop it from REDUNDANT_IN_THE_MODEL`); return; }
      assert.ok(caught > 0, `the oracle caught ${control} in no sequence`);
    });
  }

  it('(5) each mix passes a share of its verdicts at least its floor', () => {
    const lines = [];
    for (const mix of Object.keys(MIXES)) {
      let passed = 0;
      let refused = 0;
      for (let seed = 0; seed < SEEDS; seed++) {
        const w = play(sequenceOf(seed, mix));
        passed += w.verdicts.passed;
        refused += w.verdicts.refused;
      }
      const share = passed / Math.max(1, passed + refused);
      lines.push({ mix, passed, refused, share: Number(share.toFixed(3)), floor: FLOORS[mix] });
    }
    console.log(`# S15 checker shares at ${SEEDS} seeds: ${JSON.stringify(lines)}`);
    for (const l of lines) assert.ok(l.share >= l.floor, `${l.mix}: ${l.passed} of ${l.passed + l.refused} verdicts passed (share ${l.share}, floor ${l.floor})`);
  });
});
