/**
 * The in-flight ledger of this process's record writes keeps no entry past its use (Q-961, S13h fix 3; third review, finding 2;
 * `server/src/rdf/triple-index/in-flight.ts`, `server/src/spaces/lifecycle.ts`).
 *
 * ## The defect
 *
 * A write is kept in its space's ledger after it was released while a barrier command of ANY space is open, because a query that started
 * before the release may still count it as unacknowledged. The record of the open commands is global, but the cleaning at the end of a
 * command touched only its own space's ledger. A write of space A released while a command of space B was open stayed until A had another
 * release or barrier, which a quiet or deleted A never has: an id string per row for the life of the process. A deleted space's ledger was
 * never forgotten at all (`lifecycle.ts` forgets the other per-space state of a deleted space).
 *
 * ## The rule
 *
 *  1. When a barrier command ends, no ledger of any space keeps a write that was released before the oldest command still open.
 *  2. Deleting a space drops its ledger, whatever commands are open.
 *
 * ## The cases
 *
 *  - **(1)** A write of `keeper` is released while a command of `barrier-space` is open (kept: a query that started before may count it).
 *    The command ends: `keeper`'s ledger holds nothing.
 *  - **(2)** A write of `victim` is released while a command of `barrier-space` is open. The space is deleted: its ledger holds nothing,
 *    the command still open.
 *  - **(3)** (fourth review, finding 3) Two commands are open, a write is released, the older command ends: the write is kept for the one
 *    still open (a query that started before the release may count it as unacknowledged), and gone once that one ends.
 *  - **(4)** (fifth review, finding 3) A write is released between the opens of two commands: the older command opened before it, the younger
 *    after it. The write is kept for the older one only, so it is kept while the older is open (whatever else is released meanwhile), and
 *    dropped once the older ends, though the younger is still open: the younger started after the release and counts the write as
 *    acknowledged. Fails when the oldest open command is taken as the newest (`Math.min` of the open steps replaced by `Math.max`):
 *    the write is then dropped while the older command, which may still count it as unacknowledged, is open.
 *  - **(5)** (S13h fix 6, seventh review, finding 3) A write W2 of two positions has landed and is not acknowledged; this process's follower
 *    applied one of its positions (the other row was taken away by a later write, so no apply ever named its position). A later held write
 *    W3's row is the only row the barrier reads. The verdict must not pass: the index holds a part of W2, which the ledger knows although the
 *    barrier read no row of it. Fails when `passes` judges only the writes that own a row read.
 *  - **(6)** The same write with both positions applied at a counter at most W: the rows read are W3's alone and the verdict passes (the
 *    write is all in the index at W), and with a row of W2 read too. The control of (5): a write applied whole is never refused.
 *  - **(7)** (S13h fix 8, review 8, T2) W2's second position was applied at a counter above W: the index at W holds a part of it, no pass.
 *    Fails when an entry counts as held whatever its counter or build.
 *  - **(8)** (review 8, T3) One apply running over both positions of W2 passes (it commits all or none); two applies running one position each
 *    do not. Fails when a running entry is not taken for a possible hold, or when two applies are taken for one.
 *  - **(9)** (review 8, T3) An entry of another record at one position of W2, the other position applied: no pass. Fails when an entry
 *    holds a position whatever record it applied there.
 *  - **(10)** (S13h fix 8, checker class 3) A write that is acknowledged and that no apply has reached is kept after its release (the next
 *    answer must not pass over it while the index lacks it), the rows of a held write alone are not passed over it, and once the follower's
 *    `appliedPos` is past both, the ledger holds nothing. Its follower has applied an earlier position first: a space whose follower never
 *    applied keeps nothing (12).
 *  - **(11)** (review 9, F2) A write the follower applied (`appliedWriteOnce`) is kept while a command that started before its release is
 *    open and dropped when it ends. (1), (3), (4) and (2) release writes no apply reached (`writeOnce`), as the server does whenever the
 *    follower returns before applying (RDF off, no build yet, a stale index, a tied position, a nested floor, a follower that threw).
 *  - **(12)** (review 9, F1) 10 000 writes released in a space whose follower never applies leave at most one in its ledger, and one barrier
 *    command of another space costs little CPU. Fails when a released write is dropped only once it is settled: nothing ever settles it.
 *  - **(13)** (review 9, F3) Another process applied W2's second position at counter 6, which this ledger never heard of: a command that read
 *    W = 6, above every counter this process committed, is not passed; one that read W = 5 is. Fails when only this process's own entries decide.
 *
 * Needs a MongoDB (`npm run test:up`).
 *
 * Run: node --test testing/standalone/an-in-flight-ledger-keeps-no-write-past-its-space-or-another-spaces-barrier-db.test.js
 * (requires a prior `npm run build:server`)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';

const skip = await mongoSkipReason();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-ledger-leak-'));
process.env['CONFIG_PATH'] = path.join(tmpDir, 'config.json');
process.env['DATA_ROOT'] = path.join(tmpDir, 'data');

const SPACES = ['victim', 'keeper', 'barrier-space'];
const space = id => ({ id, label: id, folders: [], completeLinkage: true });

/** A promise and its resolver: the gate a barrier command waits at. */
function gate() {
  let open;
  const shut = new Promise((resolve) => { open = resolve; });
  return { shut, open };
}

describe('the in-flight ledger keeps no write past its space or another space\'s barrier', { skip }, () => {
  let ledger, stream, lifecycle;
  /**
   * What a settled write waits for before it answers (the follower's place in the application): a case that sets it holds the writes it
   * lands, committed and not acknowledged. `settled()` says a write reached its hook.
   */
  let settleGate = null;
  let settled = () => undefined;

  before(async () => {
    fs.writeFileSync(process.env['CONFIG_PATH'], JSON.stringify({
      instanceId: 'ledger-leak', instanceLabel: 'test', tokens: [], networks: [], spaces: SPACES.map(space),
    }, null, 2), { mode: 0o600 });
    (await import('../../server/dist/config/loader.js')).loadConfig();
    await openTestMongo('ledgerleak');
    ledger = await import('../../server/dist/rdf/triple-index/in-flight.js');
    stream = await import('../../server/dist/sync/record-position-stream.js');
    lifecycle = await import('../../server/dist/spaces/lifecycle.js');
    ledger.followInFlightWrites();
    (await import('../../server/dist/util/position-clock.js')).onSettled(stream.recordPositions, { after: async () => { settled(); await settleGate?.shut; } });
  });
  after(async () => {
    await closeTestMongo();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ }
  });
  beforeEach(async () => {
    for (const id of SPACES) await fsp.mkdir(path.join(process.env['DATA_ROOT'], 'files', id), { recursive: true });
  });

  /** A barrier command of `spaceId` that stays open until `open()`: the command of a query that started before the writes below were released. */
  function openCommand(spaceId) {
    const held = gate();
    const ended = ledger.judgedAbove(spaceId, async () => { await held.shut; return null; }, () => null);
    return { release: () => held.open(), ended };
  }

  /**
   * One write of `spaceId`, released when this answers: positions stamped and held, no row written, and no apply of its follower. The server
   * acknowledges such a write whenever the follower returns before applying (RDF off, an index with no build yet or a stale one, a position
   * tied with another, a nested floor, a follower that threw: `follow.ts` and `position-clock.ts`), so the cases that release writes no apply
   * reached use this one (review 9, F2).
   */
  const writeOnce = (spaceId, id) => stream.withLandingStamp(spaceId, [stream.localRow(1, id, null)], async () => undefined, 'q961.s13h.fix3');
  /**
   * One write of `spaceId` whose follower applied its position and moved `appliedPos` past it before the write answered (S13h fix 8): the
   * ledger keeps it while a command may count it unacknowledged, and drops it once nothing is left to judge.
   */
  const appliedWriteOnce = (spaceId, id) => stream.withLandingStamp(spaceId, [stream.localRow(1, id, null)], async (patches) => {
    ledger.applyingPositions(spaceId, [{ pos: patches[0].pos, id, part: 'entities' }]).ended({ counter: 5, buildId: 'build-a' }, patches[0].pos);
  }, 'q961.s13h.fix3');

  it('(1) a write of one space released while a command of another space is open is gone from its ledger once that command ends', async () => {
    const command = openCommand('barrier-space');
    try {
      await writeOnce('keeper', 'leak-1');
      assert.equal(ledger.heldWrites('keeper'), 1, 'a write released while a command is open is kept: a query that started before it may count it as unacknowledged');
    } finally { command.release(); }
    await command.ended;
    assert.equal(ledger.heldWrites('keeper'), 0, 'the command ended and no command started before the write is open, yet its ledger still holds the write: a quiet space keeps one id per row for the life of the process');
  });

  it('(3) a write released while two commands are open stays when the first ends, for the one still open, and goes when it ends', async () => {
    const first = openCommand('barrier-space');
    const second = openCommand('barrier-space');
    try {
      await writeOnce('keeper', 'leak-3');
      assert.equal(ledger.heldWrites('keeper'), 1, 'a write released while two commands are open is kept');
      first.release();
      await first.ended;
      assert.equal(ledger.heldWrites('keeper'), 1, 'the first command ended but the second started before the write was released: it may still count the write as unacknowledged, so the ledger keeps it');
    } finally { second.release(); }
    await second.ended;
    assert.equal(ledger.heldWrites('keeper'), 0, 'both commands ended: the write is gone');
  });

  it('(4) a write released between the opens of two commands is kept while the older is open, whatever else is released meanwhile, and dropped when the older ends', async () => {
    const older = openCommand('barrier-space');
    let younger;
    try {
      await writeOnce('keeper', 'leak-4a');
      assert.equal(ledger.heldWrites('keeper'), 1, 'a write released while the older command is open is kept');
      // The younger command opens after the release: its step is the release's, the older's is below it.
      younger = openCommand('barrier-space');
      // Another release, with both commands open: the ledger is cleaned and the first write, released after the older command started, must stay for it.
      await writeOnce('keeper', 'leak-4b');
      assert.equal(ledger.heldWrites('keeper'), 2, 'the first write was released after the older command started: it stays while that command is open, though the younger opened after the release (the oldest open step decides, not the newest)');
    } finally { older.release(); }
    await older.ended;
    assert.equal(ledger.heldWrites('keeper'), 1, 'the older command ended: the first write is dropped (the younger started after its release and counts it acknowledged), the second stays for the younger');
    younger.release();
    await younger.ended;
    assert.equal(ledger.heldWrites('keeper'), 0, 'both commands ended: both writes are gone');
  });

  /**
   * A barrier command of `spaceId` that read nothing above `appliedPos` at counter `counter`, of a state another process wrote, with the follower standing above
   * every position stamped so far: what the ledger of a restarted process hears first (S13h fix 12: `in-flight.ts` `noteForeign` and `reached`), so a write stamped
   * after it is not blocked by the positions of an earlier process, and the first own apply of a case commits counter `counter + 1`.
   */
  const quietAt = (spaceId, counter) => ledger.judgedAbove(spaceId, async () => null, () => ({ appliedPos: Number.MAX_SAFE_INTEGER, writes: counter, buildId: 'build-a', by: 'process-before', positions: [], rows: [] }));
  /** The state this process's follower wrote, as a barrier command reads it above `appliedPos` 0: the fields every such read states. */
  const OWN = (writes) => ({ appliedPos: 0, writes, buildId: 'build-a', by: ledger.INDEX_WRITER });

  /**
   * W2 (two positions, ids `<tag>-x` and `<tag>-y`) landed and held in its settled hook, and W3 (one position, `<tag>-x3`) written and held
   * before it lands. `apply(first)` marks the follower's applies of W2's positions (`first` is W2's first position). Answers the verdict of a
   * barrier command that read `read(first, third)` above `appliedPos` 0, at W = 5 of build `build-a`, and lets every write go.
   */
  async function judged(tag, apply, read) {
    // The space was read quiet at counter 4 (S13h fix 10: a range of counters starts at a read that found nothing above appliedPos, never at an
    // apply of this process), so the first own apply of a case commits counter 5. The server reaches it: store.ts `mark.ended` after a read stood at 4.
    await quietAt('keeper', 4);
    const hold = gate();
    const w3Hold = gate();
    settleGate = hold;
    const reached = new Promise((resolve) => { settled = resolve; });
    let first = 0;
    let third = 0;
    let started;
    const w3Started = new Promise((resolve) => { started = resolve; });
    const w2 = stream.withLandingStamp('keeper', [stream.localRow(1, `${tag}-x`, null), stream.localRow(1, `${tag}-y`, null)], async (patches) => { first = patches[0].pos; }, 'q961.s13h6');
    await reached;
    const w3 = stream.withLandingStamp('keeper', [stream.localRow(1, `${tag}-x3`, null)], async (patches) => { third = patches[0].pos; started(); await w3Hold.shut; }, 'q961.s13h6');
    try {
      await w3Started;
      apply(first);
      return await ledger.judgedAbove('keeper', async () => null, () => ({ ...OWN(5), ...read(first, third) }));
    } finally {
      w3Hold.open();
      hold.open();
      await w2;
      await w3;
      settleGate = null;
      settled = () => undefined;
      // Each case judges its own writes: a write released here and not passed by an apply is kept (see `writeOnce`), and would be judged by the next case.
      ledger.forgetInFlightLedger('keeper');
    }
  }
  /** This process's follower committed `pos` at `counter`; every own commit raises the counter by one, so cases that apply twice give two counters. */
  const applied = (pos, id, part, counter = 5) => ledger.applyingPositions('keeper', [{ pos, id, part }]).ended({ counter, buildId: 'build-a' }, 0);
  /** The barrier read W3's row alone, at W = `writes`. */
  const rowOfW3 = (tag, writes = 5) => (first, third) => ({ writes, positions: [{ part: 'entities', pos: third }], rows: [{ part: 'entities', pos: third, id: `${tag}-x3`, at: 1 }] });

  it('(5) a write of two positions that the follower applied one of, whose other row a later write took away, does not pass although the barrier reads no row of it', async () => {
    const { passed } = await judged('five', (first) => applied(first + 1, 'five-y', 'facts'), rowOfW3('five'));
    assert.equal(passed, false, 'W2 is in the index in part (its second position is applied, its first never was): the rows of the held W3 alone must not pass');
  });

  it('(6) a write whose two positions are applied at a counter at most W passes, with none of its rows read and with one read', async () => {
    const both = (tag) => (first) => { applied(first, `${tag}-x`, 'entities', 5); applied(first + 1, `${tag}-y`, 'facts', 6); };
    const none = await judged('six-a', both('six-a'), rowOfW3('six-a', 6));
    assert.equal(none.passed, true, 'W2 is whole in the index at W: the row of W3 passes');
    const one = await judged('six-b', both('six-b'), (first, third) => ({
      writes: 6,
      positions: [{ part: 'facts', pos: first + 1 }, { part: 'entities', pos: third }],
      rows: [{ part: 'facts', pos: first + 1, id: 'six-b-y', at: 1 }, { part: 'entities', pos: third, id: 'six-b-x3', at: 1 }],
    }));
    assert.equal(one.passed, true, 'W2 is whole in the index at W: its row read and the row of W3 pass');
  });

  it('(7) a write whose second position was applied at a counter above W does not pass: the index at W holds a part of it (review 8, T2)', async () => {
    const lateSecond = (first) => {
      ledger.applyingPositions('keeper', [{ pos: first, id: 'seven-x', part: 'entities' }]).ended({ counter: 5, buildId: 'build-a' }, 0);
      ledger.applyingPositions('keeper', [{ pos: first + 1, id: 'seven-y', part: 'facts' }]).ended({ counter: 6, buildId: 'build-a' }, 0);
    };
    const { passed } = await judged('seven', lateSecond, rowOfW3('seven'));
    assert.equal(passed, false, 'W2\'s first position is in the index at W = 5, its second only from counter 6: the answer would hold a part of it');
  });

  it('(8) a write whose two positions one running apply holds passes (it is whole or not at all), and not with a second apply running one of them (review 8, T3)', async () => {
    const one = await judged('eight-a', (first) => {
      applied(1, 'eight-a-filler', 'entities');
      ledger.applyingPositions('keeper', [{ pos: first, id: 'eight-a-x', part: 'entities' }, { pos: first + 1, id: 'eight-a-y', part: 'facts' }]);
    }, rowOfW3('eight-a'));
    assert.equal(one.passed, true, 'one apply that never ended holds both positions: all of it commits or none of it does');
    const two = await judged('eight-b', (first) => {
      applied(1, 'eight-b-filler', 'entities');
      ledger.applyingPositions('keeper', [{ pos: first, id: 'eight-b-x', part: 'entities' }]);
      ledger.applyingPositions('keeper', [{ pos: first + 1, id: 'eight-b-y', part: 'facts' }]);
    }, rowOfW3('eight-b'));
    assert.equal(two.passed, false, 'two applies are running, each one position: one may commit and not the other');
  });

  it('(9) an entry of another record at a position of the write is no hold of it (review 8, T3)', async () => {
    const { passed } = await judged('nine', (first) => {
      ledger.applyingPositions('keeper', [{ pos: first, id: 'nine-other', part: 'entities' }]).ended({ counter: 5, buildId: 'build-a' }, 0);
      ledger.applyingPositions('keeper', [{ pos: first + 1, id: 'nine-y', part: 'facts' }]).ended({ counter: 6, buildId: 'build-a' }, 0);
    }, rowOfW3('nine', 6));
    assert.equal(passed, false, 'W2\'s second position is in the index, its first holds another record: the write is in part');
  });

  it('(10) a released write no apply has reached is kept, and an answer that reads only the rows of a held write is not passed over it; once the follower passes it, it is dropped (checker class 3)', async () => {
    ledger.forgetInFlightLedger('keeper');
    await quietAt('keeper', 4);
    // The follower of this space applies (it passed an earlier position): a write it has not reached yet is one to judge, not one of a space it never follows.
    await appliedWriteOnce('keeper', 'ten-primer');
    let first = 0;
    await stream.withLandingStamp('keeper', [stream.localRow(1, 'ten-x', null)], async (patches) => { first = patches[0].pos; }, 'q961.s13h.fix8');
    assert.equal(ledger.heldWrites('keeper'), 1, 'the write is acknowledged and no apply has put its row into the index: the ledger must keep it to judge the next answer');
    const held = gate();
    const stamped = gate();
    const heldWrite = stream.withLandingStamp('keeper', [stream.localRow(1, 'ten-y', null)], async (patches) => { held.pos = patches[0].pos; stamped.open(); await held.shut; }, 'q961.s13h.fix8');
    await stamped.shut;
    const { passed } = await ledger.judgedAbove('keeper', async () => null, () => ({
      ...OWN(5), positions: [{ part: 'entities', pos: held.pos }], rows: [{ part: 'entities', pos: held.pos, id: 'ten-y', at: 1 }],
    }));
    assert.equal(passed, false, 'the index lacks the acknowledged write ten-x: the row of the held write alone must not pass');
    // The control (review 10): the same read once the index holds ten-x passes, so the refusal above is the missing write's, not a verdict that always refuses.
    ledger.applyingPositions('keeper', [{ pos: first, id: 'ten-x', part: 'entities' }]).ended({ counter: 6, buildId: 'build-a' }, 0);
    const control = await ledger.judgedAbove('keeper', async () => null, () => ({
      ...OWN(6), positions: [{ part: 'entities', pos: held.pos }], rows: [{ part: 'entities', pos: held.pos, id: 'ten-y', at: 1 }],
    }));
    assert.equal(control.passed, true, 'ten-x is in the index at W = 6: the row of the held write passes');
    held.open();
    await heldWrite;
    ledger.applyingPositions('keeper', [{ pos: first, id: 'ten-x', part: 'entities' }, { pos: held.pos, id: 'ten-y', part: 'entities' }]).ended({ counter: 7, buildId: 'build-a' }, held.pos);
    assert.equal(ledger.heldWrites('keeper'), 0, 'the follower passed both writes: nothing of them is left to judge');
    ledger.forgetInFlightLedger('keeper');
  });

  it('(11) a write whose follower applied it is kept while a command that started before its release is open, and dropped when that command ends', async () => {
    const command = openCommand('barrier-space');
    try {
      await appliedWriteOnce('keeper', 'applied-1');
      assert.equal(ledger.heldWrites('keeper'), 1, 'a write released while a command is open is kept for it');
    } finally { command.release(); }
    await command.ended;
    assert.equal(ledger.heldWrites('keeper'), 0, 'the follower passed the write and no command is open: nothing is left to judge');
  });

  it('(12) a space whose follower never applies keeps a bounded ledger: 10 000 released writes leave at most one, and a barrier command of another space stays cheap (review 9, F1)', async () => {
    ledger.forgetInFlightLedger('victim');
    for (let n = 0; n < 10_000; n++) await writeOnce('victim', `quiet-${n}`);
    const kept = ledger.heldWrites('victim');
    const started = process.cpuUsage();
    await ledger.judgedAbove('barrier-space', async () => null, () => null);
    const used = process.cpuUsage(started);
    const ms = (used.user + used.system) / 1000;
    console.log(`10 000 writes of a space that never applies: ${kept} kept; one barrier command of another space took ${ms.toFixed(3)} ms of CPU`);
    ledger.forgetInFlightLedger('victim');
    assert.ok(kept <= 1, `${kept} writes are kept for a space nothing ever settles: they stay for the life of the process, and every barrier command of every space scans them`);
    assert.ok(ms < 5, `one barrier command of another space took ${ms.toFixed(3)} ms of CPU with 10 000 writes kept`);
  });

  it('(13) an apply another process committed is not heard: a verdict at a counter above this process\'s own applies does not pass, and one at its own counter does (review 9, F3)', async () => {
    // This process applied a position at counter 5. Another process applied W2's second position at counter 6, which this ledger never hears
    // of: W2 is in the index in part. The barrier reads W3's row alone.
    ledger.forgetInFlightLedger('keeper');
    const own = (first) => ledger.applyingPositions('keeper', [{ pos: 1, id: 'thirteen-filler', part: 'entities' }]).ended({ counter: 5, buildId: 'build-a' }, 0);
    const rowOfW3 = (tag, writes) => (first, third) => ({ writes, positions: [{ part: 'entities', pos: third }], rows: [{ part: 'entities', pos: third, id: `${tag}-x3`, at: 1 }] });
    const foreign = await judged('thirteen-a', own, rowOfW3('thirteen-a', 6));
    assert.equal(foreign.passed, false, 'the counter the command read is above every counter this process committed: another process applied, and this ledger cannot tell what');
    const mine = await judged('thirteen-b', own, rowOfW3('thirteen-b', 5));
    assert.equal(mine.passed, true, 'the counter is this process\'s own: the control, W2 is none of the index at W');
  });

  it('(2) a deleted space leaves no entry in the ledger, though a command of another space is still open', async () => {
    const command = openCommand('barrier-space');
    try {
      await writeOnce('victim', 'leak-2');
      assert.equal(ledger.heldWrites('victim'), 1, 'the write released while the command is open is kept');
      assert.equal(await lifecycle.removeSpace('victim'), true, 'the delete did not complete');
      assert.equal(ledger.heldWrites('victim'), 0, 'the deleted space\'s ledger still holds its write: a space deleted never has another release to clean it');
    } finally { command.release(); }
    await command.ended;
  });
});
