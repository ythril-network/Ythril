/**
 * The in-flight ledger passes no barrier verdict that lets an answer show a write in part, or lack an acknowledged write, under random
 * interleavings of writes, applies, forgetting, unknown marks and barrier reads (Q-961 S13h; `server/src/rdf/triple-index/in-flight.ts`).
 *
 * ## The defect class
 *
 * Eight reviews in a row each found one more interleaving in which the ledger passes rows of a write the index holds in part, and each fix added
 * a branch for the next review to break. A person reading the code finds one at a time; a checker that plays thousands of interleavings against
 * an exact model finds the class.
 *
 * ## The rule (ticket Q-961)
 *
 * Every write acknowledged when a barrier command started is in the index at the counter the command read; a write committed and not
 * acknowledged may be missing, and is held whole or not at all. `_ledger-model.mjs` holds the model, the oracle and the step kinds.
 *
 * ## The cases
 *
 *  - **(1)** (control) writes, applies and a barrier read in order, the index whole at W: the verdict passes. A ledger that refuses everything
 *    would pass every other case here for nothing.
 *  - **(2)** (review 8, finding 1) W2 updates X and inserts Y and is held; the follower applies Y; the space is marked unknown; W3 updates X and
 *    Y and is held; the barrier reads W3's rows alone and must not pass.
 *  - **(2b)** (review 7, finding 3) the case where the follower applied the only row of a write standing: refused, with a row of it read and
 *    with none. A control: it is green at the base the checker was written against.
 *  - **(2c)** (checker class 2, seed 496) W1 touches four records and commits; W3 takes one of them (its row moves above); the follower's batch
 *    applies the three rows left of W1, finds no row at the fourth position, and moves `appliedPos` past all four: W1 is in the index in part,
 *    though every position of it is at or below `appliedPos`.
 *  - **(2d)** (checker class 3, seed 25) W1 is acknowledged; W2, held, took every row of W1 before any follower run: the index holds nothing of
 *    W1, and the barrier reads W2's rows alone. An acknowledged write must not be missing from a passed answer.
 *  - **(2e)** (cost) one verdict over 20 000 positions of 2 000 held writes is decided in a few milliseconds: each position is looked up by key.
 *  - **(2f)** (review 9, F4) a verdict over 64 rows owned by 2 000 held writes costs about what one row does (CPU time): each row is tied to
 *    its write by position, not by a scan of every write.
 *  - **(2g)** (review 9, F3) a second process applied one row of a write of this process: the ledger, told of its own applies only, must not pass.
 *  - **(2h)** (review 9, F1) a space whose follower never applies keeps no released write.
 *  - **(2j)** (fix 10, control) a space nobody writes to after a restart: the verdict passes.
 *  - **(2k)** (fix 10) after a restart, before this process applied anything, a write in flight above `appliedPos` passes at the counter a quiet read stated.
 *  - **(2l)** (fix 10) after a restart, a write another process applied in part before this process applied anything is not passed.
 *  - **(2n)** (fix 11, review 10 F1) a commit that landed and was never noted, then a noted one: a quiet read starts the range again, and a write in flight passes.
 *  - **(2o)** (fix 11, review 10 F2) a commit noted between a read's state and its verdict: the star path is not off for good, with and without a quiet read after.
 *  - **(2p)** (fix 11, startup) a write stamped before the ledger followed, open at a quiet read: the read starts no range; the control, settled before it, does.
 *  - **(2q)** (fix 11) deletes: a tombstone applied, a delete acknowledged and unapplied beside a write that wrote the record again.
 *  - **(2r)** (fix 13, review 12 F1) the other process acknowledged a write of a record, no follower applied it, and a write of this process took the record: the
 *    row of the write alone is not passed. A control: the same with the other's write applied first, which passes.
 *  - **(2s)** (fix 13, review 12 F2) another process swapped in a build that lacks an acknowledged write this process applied, and this process's next write
 *    took its record while a follower batch moved `appliedPos` past it: the row of the write alone is not passed.
 *  - **(2t)** (fix 14, review 13 F1) the writer of a write that takes a record read where the row stood, the other process wrote and acknowledged the record
 *    meanwhile, and the write lands: what a writer says of a position it read earlier than it lands must not let the row pass alone.
 *  - **(2u)** (fix 14, review 13 F2) a write of the other process, stamped from its own clock, falls inside a block of a write this process keeps (no row of that
 *    write stands there); a write of this process then takes its record: a position of a kept write that is of another record is no position the ledger knows.
 *  - **(3)** a fixed list of seeds, each a random sequence of 20 to 60 steps: no verdict "passed" while a write is in part. A failure prints
 *    the seed and the sequence shrunk by dropping steps while it still fails. `FUZZ_SEED=<n>` replays one seed with the model's state after
 *    each step.
 *  - **(3b)** the same seeds: no verdict "passed" while a write acknowledged when the command started is missing from the index.
 *  - **(3c)** the same seeds: a space whose follower never applies (every fifth seed) keeps no released write once nothing is open.
 *  - **(3d)** (fix 11) the same seeds end in a tail: every write settled, the follower run to the end, a quiet read, then a write left in flight: its read
 *    passes. A ledger that is off for good after an event fails it.
 *  - **(4)** the seeds pass enough verdicts for (3) to mean something.
 *  - **(4b)** per mix after its event (a restart, a lost commit), verdicts that passed, with and without a row above appliedPos, each with a floor.
 *  - **(4b, steady)** (fix 12) the `steady` mix: a restart sequence with a write left in flight after every step that follows the restart, so no read ever
 *    finds the space quiet; its verdicts with a row above appliedPos that pass have a floor of their own.
 *  - **(4b, shares)** (fix 13, review 12 F3) every mix's floor is a share of its verdicts with a row above appliedPos that pass, set below what 40 000 seeds
 *    measured (`FUZZ_MIX_SEEDS=40000`); the `swap` mix (another process swapped a build in) and the `foreign` mix (a second process that writes records) join them.
 *  - **(4c)** the tail of (3d) played in every sequence that has a follower.
 *
 * Run: node --test testing/standalone/the-in-flight-ledger-passes-no-answer-that-shows-a-write-in-part-under-random-interleavings.test.js
 * (requires a prior `npm run build:server`)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { generate, play, shrink, describeStep, REASONS } from './_ledger-model.mjs';

/** How many sequences run: each a seed, 0 to SEEDS - 1 (a fixed list, so a run is the same everywhere). */
const SEEDS = Number(process.env['FUZZ_SEEDS'] ?? 4000);
/** The most failing seeds shrunk; the rest are counted. */
const SHRUNK_MAX = 40;
/** How many sequences (4b) plays per mix: the first `MIX_SEEDS` seeds, 40 000 by default (a few seconds: no hunt, no shrinking), the measurement the floors rest on. */
const MIX_SEEDS = Number(process.env['FUZZ_MIX_SEEDS'] ?? 40_000);
/**
 * The least SHARE of the verdicts with a row above appliedPos that pass after the event, per mix (4b). Review 12 F3: the floors were counts (restart 3, loss 10,
 * steady 4) set against 3 of 280, 14 and 7 of 63, one verdict from red, and a count says nothing when a mix is drawn more or less often. A share is
 * measured over many seeds and set below what was measured with a margin, so a rule that turns the star path off after an event (0) fails it and a
 * mix's ordinary spread does not. The measurements (40 000 seeds, the ledger of fix 13) and the margin of each floor are in the commit that set it.
 */
const MIN_SHARE_WITH_ROWS_PASSED = { restart: 0.025, loss: 0.033, steady: 0.08, swap: 0.004, foreign: 0.005 };

describe('the in-flight ledger passes no answer that shows a write in part, under random interleavings', () => {
  const mods = {};
  before(async () => {
    mods.ledger = await import('../../server/dist/rdf/triple-index/in-flight.js');
    mods.keptMax = mods.ledger.APPLIED_KEPT_MAX;
    mods.stream = (await import('../../server/dist/sync/record-position-stream.js')).recordPositions;
    mods.clock = await import('../../server/dist/util/position-clock.js');
    mods.ledger.followInFlightWrites();
  });

  const text = (sequence) => sequence.steps.map((s, i) => `    ${String(i + 1).padStart(2)}. ${describeStep(s)}`).join('\n');

  it('(1) a write applied whole at a counter at most W passes', async () => {
    const steps = [
      { k: 'stamp', w: 1, recs: [0, 3], gap: 0 }, { k: 'commit', w: 1 }, { k: 'land', w: 1 }, { k: 'release', w: 1 },
      { k: 'readPart', part: 'entities' }, { k: 'mark' }, { k: 'end', how: 'commit' }, { k: 'bStart' }, { k: 'bEnd' },
    ];
    const played = await play(mods, { seed: 0, batch: 4, steps });
    assert.equal(played.failure, null);
    assert.equal(played.passed, 1, 'the barrier read was refused though the index holds everything stamped at W');
  });

  it('(2) a write applied in part, then every stamp so far marked unknown, is not passed when a later write holds the rows (review 8, finding 1)', async () => {
    // e0 = X, f1 = Y. R1 reads the entities (X as W1 left it, here the initial row), W2 updates X and inserts Y and commits, R1 reads the facts and applies
    // Y at W2's position; the space is marked unknown; W3 updates X and Y and commits; the barrier reads W3's rows.
    const steps = [
      { k: 'stamp', w: 1, recs: [0], gap: 0 }, { k: 'commit', w: 1 }, { k: 'land', w: 1 }, { k: 'release', w: 1 },
      { k: 'run' }, { k: 'readPart', part: 'entities' },
      { k: 'stamp', w: 2, recs: [0, 3], gap: 0 }, { k: 'commit', w: 2 },
      { k: 'readPart', part: 'facts' }, { k: 'mark' }, { k: 'end', how: 'commit' },
      { k: 'unknown', up: 'high' },
      { k: 'stamp', w: 3, recs: [0, 3], gap: 0 }, { k: 'commit', w: 3 },
      { k: 'bStart' }, { k: 'bEnd' },
    ];
    const played = await play(mods, { seed: 0, batch: 4, steps });
    assert.equal(played.failure, null, `${played.failure?.reason}: ${played.failure?.detail}`);
  });

  it('(2b) a write whose follower-applied row is the only one of it standing is not passed, with a row of it read and with none (review 7, finding 3)', async () => {
    // e0 = X, f1 = Y. W1 saves X (applied, acknowledged). R1 reads the entities. W2 updates X and inserts Y in one write; W3 updates X (and Y)
    // and stays held. R1 applies Y at W2's position. The barrier reads X@W3 and Y@W2 (W3 updates X only), or W3's rows alone (W3 updates both).
    const head = [
      { k: 'stamp', w: 1, recs: [0], gap: 0 }, { k: 'commit', w: 1 }, { k: 'land', w: 1 }, { k: 'release', w: 1 },
      { k: 'run' }, { k: 'readPart', part: 'entities' },
      { k: 'stamp', w: 2, recs: [0, 3], gap: 0 }, { k: 'commit', w: 2 },
    ];
    const tail = [{ k: 'readPart', part: 'facts' }, { k: 'mark' }, { k: 'end', how: 'commit' }, { k: 'bStart' }, { k: 'bEnd' }];
    for (const [name, third] of [['a row of W2 read', [0]], ['no row of W2 read', [0, 3]]]) {
      const played = await play(mods, { seed: 0, batch: 4, steps: [...head, { k: 'stamp', w: 3, recs: third, gap: 0 }, { k: 'commit', w: 3 }, ...tail] });
      assert.equal(played.failure, null, `${name}: ${played.failure?.reason}: ${played.failure?.detail}`);
    }
  });

  it('(2c) a write whose row a later write moved before the batch read it is not passed, though every position of it is at or below appliedPos (checker class 2, seed 496)', async () => {
    // e0 = 0, e1 = 1, f1 = 3, l0 = 4. W1 stamps l0, f1, e0, e1 and commits; W3 updates l0 (its row moves above W1's block) and commits; a batch of
    // three applies f1, e0, e1 and ends with `appliedPos` at W1's last position; the barrier then reads W3's row alone.
    const steps = [
      { k: 'stamp', w: 1, recs: [4, 3, 0, 1], gap: 0 }, { k: 'commit', w: 1 }, { k: 'stamp', w: 3, recs: [4], gap: 0 }, { k: 'commit', w: 3 },
      { k: 'mark' }, { k: 'end', how: 'commit' }, { k: 'bStart' }, { k: 'bEnd' },
    ];
    const played = await play(mods, { seed: 496, batch: 3, steps });
    assert.equal(played.failure, null, `${played.failure?.reason}: ${played.failure?.detail}`);
  });

  it('(2d) an acknowledged write whose rows a held write took before any apply is not passed over (checker class 3, seed 25)', async () => {
    const steps = [
      { k: 'stamp', w: 1, recs: [0, 1], gap: 0 }, { k: 'commit', w: 1 }, { k: 'stamp', w: 2, recs: [1, 0], gap: 0 }, { k: 'land', w: 1 }, { k: 'release', w: 1 },
      { k: 'commit', w: 2 }, { k: 'bStart' }, { k: 'bEnd' },
    ];
    const played = await play(mods, { seed: 25, batch: 3, steps });
    assert.equal(played.failure, null, `${played.failure?.reason}: ${played.failure?.detail}`);
  });

  it('(2e) a verdict over a long-held backlog looks each position up by key: 20 000 positions of held writes are judged in a few milliseconds', async () => {
    // The cost of deciding by every position of every write (S13h fix 8; review 8, cost suspicion): 2 000 held writes of ten positions each, the
    // follower applied a part of each batch's positions as entries, one verdict. Printed, with the bound the verdict must keep.
    const space = 'fuzz-cost';
    const writes = 2000;
    const per = 10;
    // A read that found nothing above appliedPos at counter 10, of a state another process wrote (a ledger passes only for a state it can account for:
    // `in-flight.ts` `ownApplyAccountsFor`); the writes below are stamped above where the follower stands, so none is blocked.
    await mods.ledger.judgedAbove(space, async () => null, () => ({ appliedPos: 4_999_999, writes: 10, buildId: 'build-a', by: 'process-before', positions: [], rows: [] }));
    for (let w = 0; w < writes; w++) {
      const hook = mods.stream.stamped.opened(space, 4_999_999);
      const first = 5_000_000 + w * per;
      // New records: no row stood before (`previous` null), as `version-stamp.ts` reads an insert.
      hook.add(first, per, Array.from({ length: per }, (_, i) => w * per + i + 1), Array.from({ length: per }, (_, i) => `r${w}-${i}`), Array.from({ length: per }, () => null));
    }
    const read = { appliedPos: 4_999_999, writes: 10, buildId: 'build-a', by: 'process-before', positions: [], rows: [] };
    // One row above `appliedPos` so the verdict reaches the writes.
    const row = { part: 'entities', pos: 5_000_000, id: 'r0-0', at: 1 };
    read.positions = [{ part: 'entities', pos: row.pos }];
    read.rows = [row];
    const started = performance.now();
    const { passed } = await mods.ledger.judgedAbove(space, async () => null, () => read);
    const ms = performance.now() - started;
    mods.ledger.forgetInFlightLedger(space);
    console.log(`verdict over ${writes * per} positions of ${writes} held writes: ${passed ? 'passed' : 'refused'} in ${ms.toFixed(2)} ms`);
    assert.equal(passed, true, 'held writes with nothing applied are none of the index: the verdict passes');
    assert.ok(ms < 250, `the verdict over ${writes * per} positions took ${ms.toFixed(1)} ms: it must look each position up by key`);
  });

  it('(2f) a verdict over 64 rows above appliedPos costs no more than over one row, with 2 000 writes held (review 9, F4)', async () => {
    // Each row is owned by a write of the ledger; deciding that by a scan of every held write for each row is rows times writes. The writes
    // of one position each keep the rest of the verdict small, so the scan is what is timed. CPU time of this process, not the wall clock.
    const space = 'fuzz-cost-rows';
    const writes = 2000;
    await mods.ledger.judgedAbove(space, async () => null, () => ({ appliedPos: 4_999_999, writes: 10, buildId: 'build-a', by: 'process-before', positions: [], rows: [] }));
    const rowOf = (w) => ({ part: 'entities', pos: 5_000_000 + w, id: `r${w}`, at: w + 1 });
    for (let w = 0; w < writes; w++) mods.stream.stamped.opened(space, 4_999_999).add(5_000_000 + w, 1, [w + 1], [`r${w}`], [null]);
    const verdict = async (rows) => (await mods.ledger.judgedAbove(space, async () => null, () => ({
      appliedPos: 4_999_999, writes: 10, buildId: 'build-a', by: 'process-before', positions: rows.map(r => ({ part: r.part, pos: r.pos })), rows,
    }))).passed;
    // The last writes: the scan for each of their rows runs through nearly every held write.
    const one = [rowOf(writes - 1)];
    const many = Array.from({ length: 64 }, (_, k) => rowOf(writes - 64 + k));
    // The least of five rounds of five verdicts: a garbage collection or a compile inside one round is not the verdict's cost.
    const cpu = async (rows) => {
      let least = Infinity;
      for (let round = 0; round < 5; round++) {
        let passed = true;
        const started = process.cpuUsage();
        for (let n = 0; n < 5; n++) passed = (await verdict(rows)) && passed;
        const used = process.cpuUsage(started);
        assert.equal(passed, true, 'the rows are of held writes nothing applied: the verdict passes');
        least = Math.min(least, (used.user + used.system) / 1000 / 5);
      }
      return least;
    };
    const oneMs = await cpu(one);
    const manyMs = await cpu(many);
    mods.ledger.forgetInFlightLedger(space);
    console.log(`verdict over ${writes} held writes, CPU time: ${oneMs.toFixed(3)} ms for 1 row, ${manyMs.toFixed(3)} ms for 64 rows`);
    assert.ok(manyMs < 4 * oneMs + 1, `64 rows took ${manyMs.toFixed(3)} ms of CPU against ${oneMs.toFixed(3)} ms for one: each row scans the held writes`);
  });

  it('(2g) a write another process applied in part is not passed by a ledger that heard only its own applies (review 9, F3)', async () => {
    // e0 (entities) and f1 (facts) are W1's. Process 2's run reads the entities before W1's row stands and the facts after it does, and applies
    // f1: the index holds a part of W1. Process 1's ledger holds no entry for either position of it, and W1 is not acknowledged.
    const steps = [
      { k: 'stamp', w: 0, recs: [1], gap: 0 }, { k: 'commit', w: 0 }, { k: 'land', w: 0 }, { k: 'release', w: 0 },
      { k: 'run', p: 1 }, { k: 'readPart', part: 'entities' }, { k: 'mark' }, { k: 'end', how: 'commit' },
      { k: 'stamp', w: 1, recs: [0, 3], gap: 0 },
      { k: 'run', p: 2 }, { k: 'readPart', part: 'entities' }, { k: 'commit', w: 1, part: 'facts' }, { k: 'readPart', part: 'facts' }, { k: 'mark' }, { k: 'end', how: 'commit' },
      { k: 'commit', w: 1 }, { k: 'land', w: 1 },
      { k: 'bStart' }, { k: 'bEnd' },
    ];
    const played = await play(mods, { seed: 0, batch: 4, twoProc: true, steps });
    assert.equal(played.failure, null, `${played.failure?.reason}: ${played.failure?.detail}`);
  });

  it('(2h) a space whose follower never applies keeps no released write (review 9, F1)', async () => {
    const steps = [
      { k: 'stamp', w: 1, recs: [0], gap: 0 }, { k: 'commit', w: 1 }, { k: 'land', w: 1 }, { k: 'release', w: 1 },
      { k: 'stamp', w: 2, recs: [3, 4], gap: 1 }, { k: 'commit', w: 2 }, { k: 'land', w: 2 }, { k: 'release', w: 2 },
      { k: 'bStart' }, { k: 'bEnd' },
    ];
    const played = await play(mods, { seed: 0, batch: 4, mute: true, steps });
    assert.equal(played.failure, null, `${played.failure?.reason}: ${played.failure?.detail}`);
  });

  it('(2i) a write acknowledged before any apply, whose record a later write took, is not passed over once a batch crossed it (seeds 6807 and 29985 of the first idle-space fix)', async () => {
    // The follower of this process had applied nothing when W1 was acknowledged. Dropping W1 at once (a space that "never applies") lost what
    // the batch that crossed its positions found: its record e0 or e1 was taken by W2, whose row is above appliedPos and is all the barrier reads.
    const single = [
      { k: 'stamp', w: 1, recs: [0, 1, 3], gap: 2, noIds: true }, { k: 'readPart', part: 'entities' }, { k: 'commit', w: 1 }, { k: 'land', w: 1 }, { k: 'release', w: 1 },
      { k: 'stamp', w: 2, recs: [0, 4], gap: 0 }, { k: 'readPart', part: 'links' }, { k: 'commit', w: 2 },
      { k: 'mark' }, { k: 'end', how: 'commit' }, { k: 'mark' }, { k: 'end', how: 'commit' }, { k: 'bStart' },
    ];
    const played = await play(mods, { seed: 29985, batch: 2, steps: single });
    assert.equal(played.failure, null, `${played.failure?.reason}: ${played.failure?.detail}`);
    const two = [
      { k: 'stamp', w: 1, recs: [2, 4, 3, 1, 0], gap: 1 }, { k: 'commit', w: 1 }, { k: 'readPart', part: 'links' }, { k: 'land', w: 1 }, { k: 'release', w: 1 },
      { k: 'stamp', w: 2, recs: [2, 1], gap: 2 }, { k: 'mark' }, { k: 'commit', w: 2 }, { k: 'end', how: 'commit' }, { k: 'mark', extra: 4 }, { k: 'end', how: 'commit' }, { k: 'bStart' },
    ];
    const again = await play(mods, { seed: 6807, batch: 2, steps: two });
    assert.equal(again.failure, null, `${again.failure?.reason}: ${again.failure?.detail}`);
  });

  it('(2j) a space nobody writes to after a restart answers from the index at once (S13h fix 10, control: no row stands above appliedPos)', async () => {
    // The new process's ledger has heard of no apply. A verdict with no row above `appliedPos` has nothing to judge, so it passes.
    const steps = [
      { k: 'stamp', w: 1, recs: [0], gap: 0 }, { k: 'commit', w: 1 }, { k: 'land', w: 1 }, { k: 'release', w: 1 },
      { k: 'run' }, { k: 'readPart', part: 'entities' }, { k: 'mark' }, { k: 'end', how: 'commit' },
      { k: 'restart' }, { k: 'bStart' }, { k: 'bEnd' },
    ];
    const played = await play(mods, { seed: 0, batch: 4, steps });
    assert.equal(played.failure, null, `${played.failure?.reason}: ${played.failure?.detail}`);
    assert.equal(played.afterRestart.barriers, 1);
    assert.equal(played.afterRestart.passed, 1, 'a read after a restart with no write above appliedPos was refused');
  });

  it('(2k) after a restart, before this process applied anything, a write in flight above appliedPos is passed by the baseline an earlier quiet read gave (S13h fix 10)', async () => {
    // The restart leaves the index whole at counter 11 with nothing above appliedPos: the quiet read states that. A write of the new process then
    // commits and is not acknowledged: its rows stand above appliedPos and the follower has not applied them. Nothing of it is in the index at 11,
    // which the answer may lack (a write committed and not acknowledged is seen whole or not at all), and the read must not wait for the follower.
    const steps = [
      { k: 'stamp', w: 1, recs: [0], gap: 0 }, { k: 'commit', w: 1 }, { k: 'land', w: 1 }, { k: 'release', w: 1 },
      { k: 'run' }, { k: 'readPart', part: 'entities' }, { k: 'mark' }, { k: 'end', how: 'commit' },
      { k: 'restart' }, { k: 'bStart' }, { k: 'bEnd' },
      { k: 'stamp', w: 2, recs: [3], gap: 0 }, { k: 'commit', w: 2 },
      { k: 'bStart' }, { k: 'bEnd' },
    ];
    const played = await play(mods, { seed: 0, batch: 4, steps });
    assert.equal(played.failure, null, `${played.failure?.reason}: ${played.failure?.detail}`);
    assert.equal(played.afterRestart.withRows, 1);
    assert.equal(played.afterRestart.withRowsPassed, 1, 'the write of the new process stands above appliedPos and the index at the counter the restart left holds none of it: the read passes');
  });

  it('(2l) after a restart, a write another process applied in part before this process applied anything is not passed, and not after this process applied (S13h fix 10)', async () => {
    // e0 (entities) and f1 (facts) are W1's. Process 2's run applies f1 alone (W1's entities row does not stand yet): the counter rises by a commit this
    // ledger is not told of. Process 1 applies f1 again as its first apply, and W1 is not acknowledged: the index holds f1 and misses e0.
    const steps = [
      { k: 'restart' }, { k: 'bStart' }, { k: 'bEnd' },
      { k: 'stamp', w: 1, recs: [0, 3], gap: 0 },
      { k: 'run', p: 2 }, { k: 'readPart', part: 'entities' }, { k: 'commit', w: 1, part: 'facts' }, { k: 'readPart', part: 'facts' }, { k: 'mark', p: 2 }, { k: 'end', how: 'commit' },
      { k: 'bStart' }, { k: 'bEnd' },
      { k: 'run', p: 1 }, { k: 'readPart', part: 'facts' }, { k: 'mark', p: 1 }, { k: 'end', how: 'commit' },
      { k: 'bStart' }, { k: 'bEnd' },
      { k: 'commit', w: 1 }, { k: 'land', w: 1 },
      { k: 'bStart' }, { k: 'bEnd' },
    ];
    const played = await play(mods, { seed: 0, batch: 4, twoProc: true, steps });
    assert.equal(played.failure, null, `${played.failure?.reason}: ${played.failure?.detail}`);
  });

  it('(2m) a new process passes nothing until a quiet read says the index whole: the writes the old process left, acknowledged or not, are not in its ledger (seeds 571 and 1477 of the restart mix)', async () => {
    // Seed 571: W2 was acknowledged and its rows were not all applied when the process ended. The new process's first apply (a batch of two rows)
    // is not a whole index, and W3 then takes W2's record e0 above appliedPos: the index lacks W2's e0, which the new ledger never heard of.
    const lost = [
      { k: 'stamp', w: 1, recs: [3, 2, 4], gap: 0 }, { k: 'stamp', w: 2, recs: [1, 0], gap: 1 }, { k: 'commit', w: 2 }, { k: 'land', w: 2 },
      { k: 'commit', w: 1, part: 'facts' }, { k: 'release', w: 2 }, { k: 'restart' }, { k: 'mark' }, { k: 'stamp', w: 3, recs: [3, 1, 0], gap: 0 },
      { k: 'end', how: 'commit' }, { k: 'commit', w: 3, part: 'entities' }, { k: 'bStart' },
    ];
    // The batch size is the sequence's own (2 to 4): every size is played.
    for (const batch of [2, 3, 4]) {
      const first = await play(mods, { seed: 571, batch, steps: lost });
      assert.equal(first.failure, null, `batch ${batch}: ${first.failure?.reason}: ${first.failure?.detail}`);
    }
    // Seed 1477: W3 was committed and never acknowledged; the first apply of the new process applied one of its rows and not the other.
    const part = [
      { k: 'stamp', w: 2, recs: [3, 0, 1], gap: 1 }, { k: 'commit', w: 2, part: 'entities' }, { k: 'stamp', w: 3, recs: [4, 2], gap: 1, noIds: true },
      { k: 'commit', w: 2, part: 'facts' }, { k: 'commit', w: 3 }, { k: 'restart' }, { k: 'stamp', w: 6, recs: [1, 4, 2], gap: 2 }, { k: 'mark' },
      { k: 'commit', w: 6 }, { k: 'end', how: 'commit' }, { k: 'bStart' },
    ];
    for (const batch of [2, 3, 4]) {
      const second = await play(mods, { seed: 1477, batch, steps: part });
      assert.equal(second.failure, null, `batch ${batch}: ${second.failure?.reason}: ${second.failure?.detail}`);
    }
  });

  it('(2n) a commit that landed and was never noted does not turn the star path off for good: a quiet read starts the range again (S13h fix 11, review 10 F1)', async () => {
    // `applyInTransaction` throws a failed commit that may have landed (`bounded-transaction.ts`, no `landed` option), so `mark.ended` never runs and
    // the counter moves by one this ledger was never told of. The next own commit is then a gap and the ledger takes it for another writer's.
    const steps = [
      { k: 'bStart' }, { k: 'bEnd' },
      { k: 'run' }, { k: 'mark' }, { k: 'end', how: 'lostCommit' },
      { k: 'run' }, { k: 'mark' }, { k: 'end', how: 'commit' },
      { k: 'bStart' }, { k: 'bEnd' },
      { k: 'stamp', w: 1, recs: [3], gap: 0 }, { k: 'commit', w: 1 }, { k: 'land', w: 1 },
      { k: 'bStart' }, { k: 'bEnd' },
    ];
    const played = await play(mods, { seed: 0, batch: 4, steps });
    assert.equal(played.failure, null, `${played.failure?.reason}: ${played.failure?.detail}`);
    assert.deepEqual(played.reads.at(-1), { rows: 1, passed: true }, 'the index at the counter the quiet read stated holds none of the write in flight, which the answer may lack: the read with a row above appliedPos passes');
  });

  it('(2o) a commit noted between a read\'s state and its verdict does not turn the star path off for good (S13h fix 11, review 10 F2)', async () => {
    // The barrier command reads the state at counter 10 with nothing above appliedPos. An own commit at 11 is noted before its verdict, when no range
    // started yet: dropped, so the verdict's baseline is 10 and the next own commit (12) is a gap.
    const early = [
      { k: 'bStart' },
      { k: 'run' }, { k: 'mark' }, { k: 'end', how: 'commit' },
      { k: 'bEnd' },
    ];
    const read = [
      { k: 'stamp', w: 2, recs: [4], gap: 0 }, { k: 'commit', w: 2 }, { k: 'land', w: 2 },
      { k: 'bStart' }, { k: 'bEnd' },
    ];
    // After a quiet read (the way the rule of fix 11 recovers).
    const quietAfter = await play(mods, { seed: 0, batch: 4, steps: [
      ...early, { k: 'run' }, { k: 'mark' }, { k: 'end', how: 'commit' }, { k: 'bStart' }, { k: 'bEnd' }, ...read,
    ] });
    assert.equal(quietAfter.failure, null, `${quietAfter.failure?.reason}: ${quietAfter.failure?.detail}`);
    assert.deepEqual(quietAfter.reads.at(-1), { rows: 1, passed: true }, 'a quiet read after the commit at 12 restarts the range: the write in flight passes');
    // With no quiet read between: the commit at 11 was this process's own and is part of the range, so 12 is no gap.
    const direct = await play(mods, { seed: 0, batch: 4, steps: [
      ...early,
      { k: 'stamp', w: 1, recs: [3], gap: 0 }, { k: 'commit', w: 1 }, { k: 'run' }, { k: 'mark' }, { k: 'end', how: 'commit' }, { k: 'land', w: 1 }, { k: 'release', w: 1 },
      ...read,
    ] });
    assert.equal(direct.failure, null, `${direct.failure?.reason}: ${direct.failure?.detail}`);
    assert.deepEqual(direct.reads.at(-1), { rows: 1, passed: true }, 'the commit at 11 was noted before the baseline and the next is 12: no gap, the write in flight passes');
  });

  it('(2p) a write stamped before the ledger followed is no write the ledger knows: a read that began while it was open starts no range (S13h fix 11, startup)', async () => {
    // `index.ts` starts the boot's services (the sync scheduler, the sweeps, the embedding workers) before `createApp` registers the follower
    // (`app.ts` `followRecordWrites`), so a write may be stamped and still open when the ledger starts hearing. W1 is one: acknowledged after a
    // read that found the space quiet, with its row for e0. W2 then takes e0 (its row moves above W1's), unacknowledged: the barrier reads W2's
    // row alone, and the index at W lacks W1's e0, which the ledger never heard of.
    const steps = [
      { k: 'stamp', w: 1, recs: [0], gap: 0, pre: true },
      { k: 'bStart' }, { k: 'bEnd' },
      { k: 'commit', w: 1 }, { k: 'land', w: 1 }, { k: 'release', w: 1 },
      { k: 'stamp', w: 2, recs: [0], gap: 0 }, { k: 'commit', w: 2 }, { k: 'land', w: 2 },
      { k: 'bStart' }, { k: 'bEnd' },
    ];
    const played = await play(mods, { seed: 0, batch: 4, steps });
    assert.equal(played.failure, null, `${played.failure?.reason}: ${played.failure?.detail}`);
    // The control: the same write released before the quiet read, its row applied: the range starts and the write in flight passes.
    const control = await play(mods, { seed: 0, batch: 4, steps: [
      { k: 'stamp', w: 1, recs: [0], gap: 0, pre: true }, { k: 'commit', w: 1 }, { k: 'land', w: 1 }, { k: 'release', w: 1 },
      { k: 'run' }, { k: 'mark' }, { k: 'end', how: 'commit' },
      { k: 'bStart' }, { k: 'bEnd' },
      { k: 'stamp', w: 2, recs: [1], gap: 0 }, { k: 'commit', w: 2 }, { k: 'land', w: 2 },
      { k: 'bStart' }, { k: 'bEnd' },
    ] });
    assert.equal(control.failure, null, `${control.failure?.reason}: ${control.failure?.detail}`);
    assert.deepEqual(control.reads.at(-1), { rows: 1, passed: true }, 'a write stamped before the hook and settled before the quiet read is no hazard: the star path answers');
  });

  it('(2q) a delete is a write of the model: its tombstone is read by the follower, and a record deleted and written again is applied where it stands (S13h fix 11)', async () => {
    // W1 deletes e0 and is acknowledged; the follower applies the tombstone (e0 is gone, the index holds the delete at W1's version); W2 saves e1 and stays in
    // flight: the control, a read with a row above appliedPos passes.
    const applied = await play(mods, { seed: 0, batch: 4, steps: [
      { k: 'stamp', w: 1, recs: [0], dels: [0], gap: 0 }, { k: 'commit', w: 1 }, { k: 'land', w: 1 }, { k: 'release', w: 1 },
      { k: 'run' }, { k: 'readPart', part: 'tombstones' }, { k: 'mark' }, { k: 'end', how: 'commit' },
      { k: 'bStart' }, { k: 'bEnd' },
      { k: 'stamp', w: 2, recs: [1], gap: 0 }, { k: 'commit', w: 2 }, { k: 'land', w: 2 },
      { k: 'bStart' }, { k: 'bEnd' },
    ] });
    assert.equal(applied.failure, null, `${applied.failure?.reason}: ${applied.failure?.detail}`);
    assert.deepEqual(applied.reads.at(-1), { rows: 1, passed: true }, 'the delete is in the index at W and W2 is none of it: the read passes');
    // W1 deletes e0 (acknowledged), the follower has not applied its tombstone; W2 writes e0 again and stays in flight: the row of W2 alone is read, the
    // index at W still holds e0 as it was, lacking the acknowledged delete: the verdict must not pass.
    const lacking = await play(mods, { seed: 0, batch: 4, steps: [
      { k: 'stamp', w: 1, recs: [0], dels: [0], gap: 0 }, { k: 'commit', w: 1 }, { k: 'land', w: 1 }, { k: 'release', w: 1 },
      { k: 'stamp', w: 2, recs: [0], gap: 0 }, { k: 'commit', w: 2 }, { k: 'land', w: 2 },
      { k: 'bStart' }, { k: 'bEnd' },
    ] });
    assert.equal(lacking.failure, null, `${lacking.failure?.reason}: ${lacking.failure?.detail}`);
    assert.equal(lacking.reads.at(-1).passed, false, 'the acknowledged delete of e0 is in no index: the row of the write that wrote e0 again must not pass alone');
  });

  it('(2r) a write of this process takes a record the other process wrote and acknowledged, which no follower applied: the row of the write alone is not passed (S13h fix 13, review 12 F1)', async () => {
    // Process 2 (the old process of a rolling restart) acknowledges W0 on e0 at a position above appliedPos; this process's ledger never heard of it. A quiet
    // read has said the follower stands at everything this process's clock handed out. W1 of this process then takes e0: its row moves above W0's position,
    // so the one row above appliedPos is W1's, and the index at W holds neither. W0 is acknowledged and may not be missing. W1 says where the row it took
    // stood (`previous`), which is above what this ledger knows applied and a position of none of its writes.
    const steps = [
      { k: 'run', p: 1 }, { k: 'mark', p: 1 }, { k: 'end', how: 'commit' },
      { k: 'bStart' }, { k: 'bEnd' },
      { k: 'stamp', w: 1, recs: [0], gap: 0, p: 2 }, { k: 'commit', w: 1 }, { k: 'land', w: 1 }, { k: 'release', w: 1 },
      { k: 'stamp', w: 2, recs: [0], gap: 0 }, { k: 'commit', w: 2 }, { k: 'land', w: 2 },
      { k: 'bStart' }, { k: 'bEnd' },
    ];
    const played = await play(mods, { seed: 0, batch: 4, twoProc: true, steps });
    assert.equal(played.failure, null, `${played.failure?.reason}: ${played.failure?.detail}`);
    // The control: a write that takes a record whose row this process applied (or none) is no hazard, and the row passes.
    const control = await play(mods, { seed: 0, batch: 4, twoProc: true, steps: [
      ...steps.slice(0, 5),
      { k: 'stamp', w: 1, recs: [3], gap: 0, p: 2 }, { k: 'commit', w: 1 }, { k: 'land', w: 1 }, { k: 'release', w: 1 },
      { k: 'run', p: 1 }, { k: 'readPart', part: 'facts' }, { k: 'mark', p: 1 }, { k: 'end', how: 'commit' },
      { k: 'stamp', w: 2, recs: [3], gap: 0 }, { k: 'commit', w: 2 }, { k: 'land', w: 2 },
      { k: 'bStart' }, { k: 'bEnd' },
    ] });
    assert.equal(control.failure, null, `${control.failure?.reason}: ${control.failure?.detail}`);
    assert.deepEqual(control.reads.at(-1), { rows: 1, passed: true }, 'W0 was applied by this process before W1 took the record: the row of W1 passes');
  });

  it('(2s) a write of this process takes a record whose acknowledged write a swap by another process left out of the index: the row of the write alone is not passed (S13h fix 13, review 12 F2)', async () => {
    // e0 is Wa's (W1). Another process's rebuild reads the records before Wa (`snap`), Wa is acknowledged and applied by this process, the other process
    // swaps its build in (it lacks Wa; `appliedPos` is where it started; this ledger is told nothing), and this process reads the new state. W2 then takes e0
    // and W3 writes f0 between Wa's position and W2's; the follower (batches of one row) applies f0 and moves `appliedPos` past Wa's position, leaving
    // W2's row of e0 above it. The ledger dropped Wa as settled when `appliedPos` passed it in the old index.
    const steps = [
      { k: 'snap' },
      { k: 'stamp', w: 1, recs: [0], gap: 0 }, { k: 'commit', w: 1 }, { k: 'land', w: 1 },
      { k: 'run' }, { k: 'readPart', part: 'entities' }, { k: 'mark' }, { k: 'end', how: 'commit' }, { k: 'release', w: 1 },
      { k: 'swap' },
      { k: 'bStart' }, { k: 'bEnd' },
      { k: 'stamp', w: 3, recs: [2], gap: 0 }, { k: 'stamp', w: 2, recs: [0], gap: 0 },
      { k: 'commit', w: 3 }, { k: 'commit', w: 2 }, { k: 'land', w: 3 }, { k: 'land', w: 2 }, { k: 'release', w: 3 },
      { k: 'run' }, { k: 'readPart', part: 'facts' }, { k: 'mark' }, { k: 'end', how: 'commit' },
      { k: 'bStart' }, { k: 'bEnd' },
    ];
    const played = await play(mods, { seed: 0, batch: 1, steps });
    assert.equal(played.failure, null, `${played.failure?.reason}: ${played.failure?.detail}`);
  });

  it('(2t) a write whose writer read where its record stood before the other process wrote and acknowledged it: the row of the write alone is not passed (S13h fix 14, review 13 F1)', async () => {
    // e0 stands at its initial position and is in the index. W2's writer reads where e0 stands (`readPrev`), then the other process writes e0 (W1) and
    // acknowledges it, no follower applies it, and W2 lands (no compare-and-swap between the read and the write: the delete of a session-less chunk, the link
    // additions of a session-less reconcile). The position W2 read is at or below everything this ledger knows applied, but the row it replaced is W1's.
    const steps = [
      { k: 'run', p: 1 }, { k: 'mark', p: 1 }, { k: 'end', how: 'commit' },
      { k: 'bStart' }, { k: 'bEnd' },
      { k: 'readPrev', w: 2, recs: [0] },
      { k: 'stamp', w: 1, recs: [0], gap: 0, p: 2 }, { k: 'commit', w: 1 }, { k: 'land', w: 1 }, { k: 'release', w: 1 },
      { k: 'stamp', w: 2, recs: [0], gap: 0, late: true }, { k: 'commit', w: 2 }, { k: 'land', w: 2 },
      { k: 'bStart' }, { k: 'bEnd' },
    ];
    const played = await play(mods, { seed: 0, batch: 4, twoProc: true, steps });
    assert.equal(played.failure, null, `${played.failure?.reason}: ${played.failure?.detail}`);
    // The negative control (fix 14): the same steps with a writer that says the position it read (the writers of round 13) are the wrong answer the oracle sees, so the case
    // above is not green for want of a model that can express the stale read.
    const stale = await play(mods, { seed: 0, batch: 4, twoProc: true, steps }, { lateSays: 'previous-as-read' });
    assert.equal(stale.failure?.reason, 'acknowledged write missing', `a writer that says a position the other process replaced since: ${JSON.stringify(stale.failure)}`);
  });

  it('(2u) a write of the other process stamped inside a block this process keeps, then a write of this process taking its record: the row of the write alone is not passed (S13h fix 14, review 13 F2)', async () => {
    // Wx (W1) of this process keeps two positions (e1, f0), uncommitted: it holds the cap. The other process stamps a position inside it (a block is count consecutive
    // microseconds, a write a few microseconds later falls in it: `back`), writes e0 there and acknowledges it. No row of Wx stands there. W3 of this process then takes
    // e0 (previous: that position, which is above everything applied and a position of a write this ledger keeps, though not of e0).
    const steps = [
      { k: 'run', p: 1 }, { k: 'mark', p: 1 }, { k: 'end', how: 'commit' },
      { k: 'bStart' }, { k: 'bEnd' },
      { k: 'stamp', w: 1, recs: [1, 2], gap: 0 },
      { k: 'stamp', w: 2, recs: [0], gap: 0, p: 2, back: 1 }, { k: 'commit', w: 2 }, { k: 'land', w: 2 }, { k: 'release', w: 2 },
      { k: 'stamp', w: 3, recs: [0], gap: 0 }, { k: 'commit', w: 3 }, { k: 'land', w: 3 },
      { k: 'bStart' }, { k: 'bEnd' },
    ];
    const played = await play(mods, { seed: 0, batch: 4, twoProc: true, steps });
    assert.equal(played.failure, null, `${played.failure?.reason}: ${played.failure?.detail}`);
  });

  /**
   * Play every seed looking for one failure kind (`only`, a {@link REASONS} value); fail with the seed and the shrunk steps of each distinct
   * failure. `FUZZ_SEED=<n>` plays that seed alone, with the model's state after each step.
   */
  async function hunt(only) {
    const replay = process.env['FUZZ_SEED'];
    if (replay !== undefined) {
      const sequence = generate(Number(replay));
      const played = await play(mods, sequence, { trace: true, only, tail: true });
      console.log(`seed ${replay}: ${sequence.steps.length} steps, batch ${sequence.batch}\n${played.trace.join('\n')}`);
      if (played.failure === null) return;
      const small = await shrink(mods, sequence, only);
      assert.fail(`seed ${replay}: ${played.failure.reason} at step ${played.failure.at + 1}: ${played.failure.detail}\n  shrunk to ${small.steps.length} steps:\n${text(small)}`);
    }
    const failing = [];
    for (let seed = 0; seed < SEEDS; seed++) {
      const sequence = generate(seed);
      const played = await play(mods, sequence, { only, tail: true });
      if (played.failure !== null) failing.push({ sequence, failure: played.failure });
    }
    if (failing.length === 0) return;
    const groups = new Map();
    for (const { sequence } of failing.slice(0, SHRUNK_MAX)) {
      const small = await shrink(mods, sequence, only);
      const again = (await play(mods, small, { only, tail: true })).failure;
      const key = small.steps.map(s => s.k).join(' ');
      const group = groups.get(key);
      if (group) group.count++; else groups.set(key, { count: 1, seed: sequence.seed, small, failure: again });
    }
    const report = [...groups.values()].map(g => `  seed ${g.seed} (${g.count} of the shrunk seeds): ${g.failure.detail}\n${text(g.small)}`).join('\n\n');
    assert.fail(`${failing.length} of ${SEEDS} seeds (first ${failing.slice(0, 5).map(f => f.sequence.seed).join(', ')}) gave a verdict passed with "${only}"; ${groups.size} distinct shrunk sequence(s) of the first ${Math.min(SHRUNK_MAX, failing.length)}:\n\n${report}\n\nreplay one: FUZZ_SEED=<seed> node --test <this file>`);
  }

  it('(3) no verdict passed shows a write in part', () => hunt(REASONS.part));

  it('(3b) no verdict passed lacks a write acknowledged when the command started', () => hunt(REASONS.missing));

  it('(3c) a space whose follower never applies keeps no released write', () => hunt(REASONS.leak));

  it('(3d) the star path is never off for good: after every write settled, the follower ran to the end and a read found nothing above appliedPos, a write left in flight passes (S13h fix 11)', () => hunt(REASONS.live));

  it('(4) the seeds pass enough verdicts to mean something', async () => {
    let barriers = 0;
    let passed = 0;
    for (let seed = 0; seed < 400; seed++) {
      const played = await play(mods, generate(seed), { tail: true });
      barriers += played.barriers;
      passed += played.passed;
    }
    console.log(`400 sequences: ${barriers} barrier reads, ${passed} passed (${(100 * passed / barriers).toFixed(1)} %)`);
    assert.ok(barriers > 500,`only ${barriers} barrier reads in 400 sequences`);
    assert.ok(passed / barriers > 0.15, `the ledger passed ${passed} of ${barriers} verdicts: a checker that sees almost no pass checks almost nothing`);
  });

  it('(4b) after a restart and after a lost commit enough verdicts pass, with a row above appliedPos too, in each mix (S13h fix 10; fix 11, review 10 T1)', async () => {
    // The checker's sanity measure per mix, over the first 3 000 seeds. A verdict with no row above appliedPos passes before the ledger is asked, so the
    // share of all verdicts is met without one pass of the ledger (review 10: the quiet mix passed 1 097 verdicts, none with a row): the verdicts WITH a row
    // are counted apart, and each mix that has a write after its event has a floor on them. A ledger that refuses every verdict with rows after the
    // event (a restart, a lost commit) fails it, and so does one that turned the star path off for good.
    const mix = () => ({ sequences: 0, barriers: 0, passed: 0, withRows: 0, withRowsPassed: 0 });
    // `swap` (fix 13): the verdicts after another process swapped a build in; `foreign` (fix 13): every verdict of a sequence with a second process that writes
    // records and no restart or lost commit (its verdicts have no event of their own: the other process writes throughout).
    const mixes = { quiet: mix(), restart: mix(), steady: mix(), loss: mix(), swap: mix(), foreign: mix() };
    const plain = { withRows: 0, withRowsPassed: 0 };
    for (let seed = 0; seed < MIX_SEEDS; seed++) {
      const sequence = generate(seed);
      if (sequence.mute === true) continue;
      const played = await play(mods, sequence);
      const foreign = sequence.twoProc === true && sequence.restart !== true && sequence.loss !== true;
      if (sequence.restart !== true && sequence.loss !== true && sequence.swap !== true && !foreign) { plain.withRows += played.withRows; plain.withRowsPassed += played.withRowsPassed; continue; }
      const name = sequence.loss === true ? 'loss' : sequence.quiet === true ? 'quiet' : sequence.steady === true ? 'steady' : sequence.restart === true ? 'restart' : sequence.swap === true ? 'swap' : 'foreign';
      const total = mixes[name];
      total.sequences++;
      const counted = name === 'loss' ? played.afterLoss : name === 'swap' ? played.afterSwap : name === 'foreign' ? played : played.afterRestart;
      for (const k of ['barriers', 'passed', 'withRows', 'withRowsPassed']) total[k] += counted[k];
    }
    const share = (n, d) => (d === 0 ? 0 : n / d);
    const pct = (n, d) => `${(100 * share(n, d)).toFixed(1)} %`;
    for (const [name, t] of Object.entries(mixes)) {
      console.log(`${name} mix: ${t.sequences} sequences, ${t.barriers} verdicts after the event, ${t.passed} passed (${pct(t.passed, t.barriers)}); `
        + `${t.withRows} had a row above appliedPos, ${t.withRowsPassed} passed (${pct(t.withRowsPassed, t.withRows)})`);
    }
    console.log(`without an event: ${plain.withRows} verdicts had a row above appliedPos, ${plain.withRowsPassed} passed (${pct(plain.withRowsPassed, plain.withRows)})`);
    for (const [name, t] of Object.entries(mixes)) {
      assert.ok(t.sequences > 100, `the ${name} mix has ${t.sequences} sequences: it is not drawn`);
      // The share of ALL verdicts after the event holds for the mixes of fix 10 to 12; the swap and the foreign mix (fix 13) are held by their floors on the verdicts
      // with a row alone (below): another process that swaps the index or writes records turns the star path off by design until the follower passes what it left.
      if (name === 'swap' || name === 'foreign') continue;
      assert.ok(share(t.passed, t.barriers) > 0.15, `${t.passed} of ${t.barriers} verdicts after the event passed in the ${name} mix: the ledger sends the reads after it to the records`);
    }
    // The quiet mix reads a space nobody writes to: after the follower caught up there is no row above appliedPos, and every such read passes.
    assert.ok(share(mixes.quiet.passed, mixes.quiet.barriers) > 0.5, 'a quiet space after a restart is answered from the index');
    // The mixes with a write after the event: some verdict with a row above appliedPos passed, which only a ledger that is on can do.
    // A share of the verdicts with a row (fix 13, review 12 F3), not a count: see MIN_SHARE_WITH_ROWS_PASSED.
    for (const name of Object.keys(MIN_SHARE_WITH_ROWS_PASSED)) {
      const t = mixes[name];
      assert.ok(t.withRows >= 100, `the ${name} mix has ${t.withRows} verdicts with a row above appliedPos: too few to hold a share to`);
      assert.ok(share(t.withRowsPassed, t.withRows) >= MIN_SHARE_WITH_ROWS_PASSED[name], `${t.withRowsPassed} of ${t.withRows} verdicts with a row above appliedPos passed after the event in the ${name} mix (${pct(t.withRowsPassed, t.withRows)}; at least ${(100 * MIN_SHARE_WITH_ROWS_PASSED[name]).toFixed(1)} % must): the star path is off after it`);
    }
  });

  it('(4c) every sequence that has a follower ends in the liveness probe, and the probe reads a row above appliedPos (S13h fix 11)', async () => {
    let followed = 0;
    let probed = 0;
    for (let seed = 0; seed < 600; seed++) {
      const sequence = generate(seed);
      if (sequence.mute === true) continue;
      followed++;
      const played = await play(mods, sequence, { tail: true });
      if (played.probe !== null && played.probe.rows > 0) probed++;
    }
    assert.equal(probed, followed, `${probed} of ${followed} sequences ended in a probe with a row above appliedPos: the tail did not play, so (3d) checks nothing`);
  });
});
