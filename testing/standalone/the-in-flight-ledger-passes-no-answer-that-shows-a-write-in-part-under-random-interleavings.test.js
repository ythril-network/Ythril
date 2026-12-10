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
 * The 40 000-seed run of that round found `two` seed 25351: a run cut between its chunks by a lease handoff, and the next holder's apply, ending below the
 * cut chunk's commit, marked the index `ready` over it. A chunk but the last now marks its run's end time (`readyAfterTs`); `chunkForgets` is the code before.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MIXES, STEPS, newWorld, play, sequenceOf } from './_ledger-model.mjs';

/** How many sequences each mix plays: seeds 0 to SEEDS - 1 (a fixed list, so a run is the same everywhere). */
const SEEDS = Number(process.env['FUZZ_SEEDS'] ?? 4000);
/** The negative controls: each must be caught. */
const CONTROLS = ['cutInside', 'formsNow', 'earlyReadTime', 'swapReady', 'earlyApply', 'noMarkers', 'noBuildCheck', 'chunkReady', 'chunkForgets', 'journalNow', 'emptyKeepsA', 'eventCertifies'];
/** The controls whose fault is a barrier that never passes again, not an answer in part: the checker catches them by a tail whose verdict is refused. */
const CAUGHT_BY_THE_TAIL = new Set(['emptyKeepsA']);
/**
 * The sequences that found a control's fault on the code before its fix, beyond the default {@link SEEDS}: each is played with the seeds, so the control is
 * caught in a default run too. `two` 25351: the 40 000-seed run of the S15 fix round (a run cut between its chunks, then an apply that ends below it).
 */
const FOUND_BY = { chunkForgets: [['two', 25351]] };
/** Whether `w` shows control `control`'s fault. */
const caughtIn = (control, w) => (CAUGHT_BY_THE_TAIL.has(control) ? !w.live : w.violations.length > 0);
/**
 * The least share of verdicts each mix passes, per mix: set below the shares 40 000 seeds measured (printed by case 5 as `share`), with a margin for the
 * fewer seeds of a default run.
 */
const FLOORS = { one: 0.2, restart: 0.15, two: 0.15, swap: 0.15, loss: 0.12, split: 0.12 };

const run = (w, names, rnd = () => 0.5) => { for (const n of names) STEPS[n](w, rnd); return w; };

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
      console.log(`# S15 checker: control ${control} caught in ${caught} of ${SEEDS * Object.keys(MIXES).length} sequences (first ${first})`);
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
