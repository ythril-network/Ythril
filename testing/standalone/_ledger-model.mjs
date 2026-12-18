/**
 * An exact model of one space's records, its triple index and its record writes, and a driver that plays a random interleaving of them
 * against the in-flight ledger (`server/src/rdf/triple-index/in-flight.ts`) and checks every barrier verdict "passed" against the model
 * (Q-961 S13h; `the-in-flight-ledger-passes-no-answer-that-shows-a-write-in-part-under-random-interleavings.test.js`).
 *
 * ## The rule the oracle states (ticket Q-961)
 *
 * Every write acknowledged when the barrier command started is in the index at the counter W the command read. A write committed and not
 * acknowledged may be missing from it, and is held whole or not at all. The oracle reads the model's true index at W, never the ledger:
 *
 *  - a touch is one record a write changed (saved or deleted), at the version the write stamped for it;
 *  - the index holds a touch when its version of the record is exactly that one; it is superseded when the index holds a later version of
 *    the record (a later write changed it: nothing of this write shows there, so it counts neither way); it misses it otherwise;
 *  - an acknowledged write must have no touch missing; any other write must not have a touch held and another one missing (a part).
 *
 * ## What the model plays (each a step, see {@link generate})
 *
 *  - writes: `stamp` / `stampMore` (position blocks, the hook of the writer: `add(first, count, atSeq, ids)`; a writer that gives no version
 *    or id, `noIds: true`, says `add(first, count)`; one that gives the versions and no ids, `noIds: 'idless'`, `add(first, count, atSeq)` with
 *    an id undefined for every row), `commit` (the rows stand in the store: all at once, or one collection at a time with `part`, as the server
 *    writes them; a write is committed when its last collection is), `land`, `release` (acknowledged), `abort` (never commits).
 *    A record is touched by one uncommitted write at a time;
 *  - deletes (S13h fix 11): a touch of a write may be a delete (`dels`): the record's row goes and a tombstone of it stands at the touch's position
 *    in its own part (`tombstones`, one per record, replaced by a later delete), as `brain/tombstones.ts` writes it, in one transaction. The
 *    follower reads the tombstones too, and re-reads the record a tombstone names as `follow.ts` `currentForms` does: a record that stands again
 *    is applied at its own position, one that is gone at its tombstone's position now. The index then holds the delete at the tombstone's version;
 *  - the follower: `run` (reads the cap), `readPart` (one collection's rows above the run's `after`, read at its own moment), `mark` (the
 *    batch is assembled and its positions are marked, `applyingPositions`, with the range the batch covers, so a position of it at which the
 *    batch found no row because a later write moved it is said), `end` (the transaction: committed at a counter, wrote nothing, or
 *    never ended with its commit unknown); `extra` re-applies a standing record at its own position (a re-read). A run is of one process:
 *    `p: 2` is a second server process on the same database, whose follower applies into the same index by turns (one run holds the lease
 *    from its start to its end, `follow.ts`) and whose applies the ledger of process 1 is never told of (the sequences of `twoProc`);
 *  - a writer of another process (S13h fix 13, review 12 F1; the `twoProc` sequences): a `stamp` with `p: 2` is a write of the second process, which has a clock,
 *    a follower and writes of its own and tells this process's ledger nothing (`hooks.opened` is never called for it). Its positions come from the shared
 *    counter, so they may fall below or above those of this process, and the position this process's clock handed out last (`own.last`, what the hook's
 *    `clockBefore` is) knows none of them. A record this process writes takes the row of the other's write, and the writer says which position it took
 *    it from (`previous`: the row or tombstone that stood at the record, `null` when none stood, as `version-stamp.ts` reads it with the version);
 *  - a write that read `previous` earlier than it lands (S13h fix 14, review 13 F1 and F5; the `readPrev` and `late` steps of a `twoProc` sequence): the writers that read
 *    where a record's row stood and write it later with no compare-and-swap in between (the delete of a session-less `removeWithTombstones` chunk, the link additions of a
 *    session-less reconcile) can say a position the other process has replaced meanwhile. `readPrev` reads it, `stamp` with `late: true` lands the write after the steps between.
 *    What such a writer says is {@link LATE_WRITER_SAYS}; `play`'s `lateSays` overrides it;
 *  - a clock of the other process (S13h fix 14, review 13 F2 and F5): a write of process 2 takes its first position up to `back` below this process's next (a block is
 *    `count` consecutive microseconds, so a write stamped a few microseconds later falls inside it), above `appliedPos`: its position may coincide with a position of a
 *    write this process keeps, though the other's row is of another record. Rows of one part may then stand at one position; a follower batch takes them all (it pages
 *    by position and record);
 *  - a swap by another process (S13h fix 13, review 12 F2; the `swap` sequences, one seed in four of the plain ones): `snap` (a rebuild of another
 *    process reads every record: the versions the records hold now, and the cap it starts from) and `swap` (it installs that build: the index holds the
 *    snapshot's versions, `appliedPos` is the cap it started from, the counter rises, the build and the writer are another's) without a word to this
 *    process's ledger, which `onTripleIndexReplaced` reaches only in the process that swaps;
 *  - `unknown` (`stampedSoFarIsUnknown`), `bump` (the counter rises by a commit the ledger never heard of: another process's), `raise` (the
 *    counter rises by this process's own commit that applies no rows, `setBuiltStatus`, which tells the ledger), `flood` (more than
 *    `APPLIED_KEPT_MAX` positions applied at once: the ledger forgets them all);
 *  - `restart` (S13h fix 10): this server process ends and a new one starts over the same database, index and stored counter. The new ledger has
 *    heard of no apply, no write and no counter; the old process's writes are either committed whole (their rows stand, never acknowledged) or
 *    no write any more (the oracle skips one it left in part). The `restart` sequences (one seed in three, not `mute`) have one at a random point; the `quiet` ones (every
 *    other restart sequence) write nothing after it and end with barrier reads, the read-heavy use the star engine exists for. A restart sequence
 *    also has `catchUp` steps after it: what a refused read does, the follower running to the end before the read asks again. The checker counts
 *    the verdicts after a restart, and how many of them had a row above `appliedPos` (`play`'s `afterRestart`);
 *  - `standing` (S13h fix 12, the `steady` mix: a restart sequence, not quiet, of one process, three seeds in five of those; after the restart its only writes are
 *    these): after every step that follows the restart the
 *    follower catches up (it runs when a write settles) and, when no write of the new process stands landed and unreleased, one is stamped, committed and
 *    landed and left unreleased above where the follower stands, so a write is in flight at nearly
 *    every read and none finds the space quiet; the writes the sequence releases are replaced. The checker counts the verdicts with a row that pass (`afterRestart`);
 *  - `loss` (S13h fix 11, review 10 F1): a follower apply whose commit landed and was never noted (`applyInTransaction` throws a failed commit
 *    that may have landed, `bounded-transaction.ts`), then a noted apply: the counter has a gap this process caused. One non-restart seed in
 *    seven has one at a random point, followed by a quiet read; `play`'s `afterLoss` counts its verdicts as `afterRestart` does;
 *  - `pre` (S13h fix 11, startup): a write stamped while no ledger hook was registered, as the boot's services can stamp before `createApp`
 *    registers the follower (`index.ts` starts them, `app.ts` calls `followRecordWrites`). It is opened through the records stream itself
 *    (`withPositionHeld`) with the hook taken away, so the stream's own count of such writes (`position-clock.ts`) is what the ledger reads;
 *  - a space whose follower never applies (the `mute` sequences: RDF off, no build yet, a stale index): no run of process 1 happens, and
 *    once every write is released and no command is open, the ledger keeps none of the released ones (`REASONS.leak`);
 *  - a barrier read: `bStart` (the command reads W, the state's `appliedPos` and the positions standing above it) and `bEnd` (the rows are named, the
 *    ledger judges, the oracle checks a passed verdict).
 *
 * ## The liveness bound (S13h fix 11, review 10 T1)
 *
 * Every random sequence of the checker (`tail: true`) that has a follower ends with a tail: every write is settled (committed, landed, released), the follower runs to the end, a
 * read finds nothing above `appliedPos` (the quiet read), and then a write is stamped, committed and left in flight and a read is asked (`probe`).
 * A ledger with any way to be off for good (review 10: `foreign` never cleared, a commit noted between a read's state and its verdict) refuses
 * that read, and the checker fails with {@link REASONS}.live. A verdict with no row above `appliedPos` passes before the ledger is asked, so the
 * share of verdicts that pass cannot show this; the probe has a row above, and asks the ledger.
 *
 * Not expressed: a stale index (`onTripleIndexReplaced` in this process), a swap with an apply open, the journal, more than one barrier command open, more
 * than 64 rows above `appliedPos`. Not expressed because the server cannot do it: an apply of an older version of a record (an apply runs
 * under the lease, which `applyInTransaction` checks inside its transaction, `store.ts`, so applies never overlap and the index only rises),
 * and a second process whose follower moves `appliedPos` past a position another process still holds (its cap is its own holds, so it
 * loses the row for the strict path as well; the model gives every follower the cap of every uncommitted write, a write of the other process included).
 */

/** The records of the space: the part (a record collection) each stands in. `initial`: stored and in the index before the first step. */
export const RECORDS = [
  { id: 'e0', part: 'entities', initial: true },
  { id: 'e1', part: 'entities', initial: true },
  { id: 'f0', part: 'facts', initial: true },
  { id: 'f1', part: 'facts', initial: false },
  { id: 'l0', part: 'links', initial: false },
];
/** The things a passed verdict can get wrong, and the ones a quiet or an idle space can; `play`'s `only` asks for one. */
export const REASONS = {
  part: 'write in part', missing: 'acknowledged write missing', leak: 'write kept in a space whose follower never applies',
  live: 'the star path stayed off after a quiet read',
};
/** The parts the follower reads by position: the record collections and the tombstones. */
const PARTS = ['entities', 'facts', 'links', 'tombstones'];
const BASE = 1_000_000;
const BATCHES_PER_RUN = 3;
/**
 * The rows of one batch of a `steady` sequence. The server's batch is 500 records (`follow.ts` `BATCH_RECORDS`) and one write stamps a few, so a run that
 * has the rows to apply applies them all; the other sequences' 2 to 4 rows make a follower that is always several writes behind the one a write is
 * stamped for every step, which is not the steady load the mix stands for (the follower of that load passes what was stamped within one catch-up).
 */
const STEADY_BATCH = 64;
const BUILD = 'build-a';
/**
 * What a writer that read `previous` earlier than it lands (a `late` stamp) says to the ledger: `'previous-as-read'` (round 13: the position it read, which the other
 * process may have replaced since; review 13 F1, wrong answers) or `'nothing'` (S13h fix 14: it cannot know, so it says no `previous` and the ledger blocks).
 */
export const LATE_WRITER_SAYS = 'nothing';
/** The write number of the tail's probe: above every number a sequence names. */
const PROBE_WRITE = 9_000;
/** The write number a `standing` step takes, plus its index in the sequence: above every number a sequence names, below the probe's. */
const STANDING_WRITE = 5_000;
/** The write number of the setting a `swap` sequence starts with (a write of this process the other process's build lacks): above every number a sequence names. */
const SCAFFOLD_WRITE = 4_000;
/** The record the probe writes: free once every write is settled. */
const PROBE_RECORD = 3;

/** A small seeded generator (mulberry32). */
export function rngOf(seed) {
  let a = (seed >>> 0) + 0x6d2b79f5;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The steps of one sequence of `seed`: 20 to 60 of them, every one data (a write is named by its number, a record by its index), so a sequence
 * with steps dropped still plays (a step whose subject is gone does nothing). The generator tracks only the stage of each write, the
 * records the uncommitted writes hold and whether an apply is marked or a barrier command is open, to pick steps that can happen.
 * One seed in four is a `twoProc` sequence (a second process follows too), one in five of the rest a `mute` one (no follower applies), one in
 * three of the rest of those a `restart` one, half of which are `quiet`, one in seven of the other non-mute ones a `loss` one. The event point has
 * a generator of its own, so a sequence is what it was up to the event.
 */
export function generate(seed) {
  const rng = rngOf(seed);
  const int = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
  const pick = (xs) => xs[int(0, xs.length - 1)];
  const sample = (xs, k) => { const left = [...xs]; const out = []; while (out.length < k) out.push(left.splice(int(0, left.length - 1), 1)[0]); return out; };
  const length = int(20, 60);
  const batch = int(2, 4);
  const twoProc = seed % 4 === 3;
  const mute = !twoProc && seed % 5 === 4;
  const restartSeed = !mute && seed % 3 === 1;
  const lossSeed = !mute && !restartSeed && seed % 7 === 2;
  const quiet = restartSeed && seed % 2 === 0;
  // A `steady` sequence (S13h fix 12): a restart one, not quiet, in which a write is left in flight after every step that follows the restart.
  const steady = restartSeed && !quiet && !twoProc && seed % 5 < 3;
  // A `swap` sequence (S13h fix 13): a plain one (no second process, no restart, no lost commit) in which another process swaps a build in, one in four.
  const swapSeed = !mute && !twoProc && !restartSeed && !lossSeed && rngOf(seed ^ 0x7f4a7c15)() < 0.25;
  const restartAt = restartSeed ? 4 + Math.floor(rngOf(seed ^ 0x5bd1e995)() * (length - 8)) : -1;
  const lossAt = lossSeed ? 4 + Math.floor(rngOf(seed ^ 0x2545f491)() * (length - 8)) : -1;
  let restarted = false;
  let lossed = false;
  let snapped = false;
  const steps = [];
  const stage = new Map();
  const heldRecords = new Set();
  const recordsOf = new Map();
  /** The process each write is of (S13h fix 13: in a `twoProc` sequence a write may be the other process's). */
  const procOf = new Map();
  /** The records each write deletes: its tombstones are a part of their own. */
  const delsOf = new Map();
  let nextWrite = 1;
  let marked = false;
  let barrier = false;
  const proc = () => (twoProc && rng() < 0.4 ? 2 : 1);
  /** How a writer says its rows: every version and id (nothing here), versions and no ids, or neither. */
  const idMode = () => { const r = rng(); return r < 0.08 ? { noIds: true } : r < 0.15 ? { noIds: 'idless' } : {}; };
  const deletes = (recs) => { const dels = recs.filter(() => rng() < 0.2); return dels.length > 0 ? { dels } : {}; };
  // A swap sequence starts with the setting of review 12 F2, so the random steps that follow can meet the hole: another process's rebuild reads the records, a
  // write of this process lands after it, is acknowledged and applied (so `appliedPos` passes it and the ledger drops it as settled), and the build is swapped in.
  if (swapSeed) {
    const r = int(0, RECORDS.length - 1);
    steps.push({ k: 'snap' }, { k: 'stamp', w: SCAFFOLD_WRITE, recs: [r], gap: int(0, 1) }, { k: 'commit', w: SCAFFOLD_WRITE }, { k: 'land', w: SCAFFOLD_WRITE },
      { k: 'run' }, { k: 'mark' }, { k: 'end', how: 'commit' }, { k: 'release', w: SCAFFOLD_WRITE }, { k: 'swap' }, { k: 'bStart' }, { k: 'bEnd' });
    // Half of them go on with a write of another record committed after one that takes the record of the first (its row moves above the other's), a batch that
    // applies the other, and a read: the follower passes the position of the first write without applying its record, which the new build lacks. The records,
    // the gaps and everything after are the seed's.
    if (seed % 2 === 0) {
      const o = (r + int(1, RECORDS.length - 1)) % RECORDS.length;
      const [ow, tw] = [SCAFFOLD_WRITE + 1, SCAFFOLD_WRITE + 2];
      steps.push({ k: 'stamp', w: ow, recs: [o], gap: int(0, 1) }, { k: 'stamp', w: tw, recs: [r], gap: int(0, 1) }, { k: 'commit', w: ow }, { k: 'commit', w: tw },
        { k: 'land', w: ow }, { k: 'land', w: tw }, { k: 'release', w: ow }, { k: 'run' }, { k: 'mark' }, { k: 'end', how: 'commit' }, { k: 'bStart' }, { k: 'bEnd' });
    }
  }
  while (steps.length < length) {
    if (steps.length === restartAt) {
      // The old process's writes are settled by `play` (committed whole or gone) and none is named again; its run, apply and barrier command are over.
      steps.push({ k: 'restart' });
      stage.clear(); heldRecords.clear(); recordsOf.clear(); delsOf.clear(); procOf.clear();
      marked = false; barrier = false; restarted = true;
      continue;
    }
    if (steps.length === lossAt) {
      // An apply whose commit was never noted, a noted one after it, and the quiet read that follows (`play` ends the apply and the command in flight).
      steps.push({ k: 'loss' }, { k: 'bStart' }, { k: 'bEnd' });
      marked = false; barrier = false; lossed = true;
      continue;
    }
    const options = [];
    // After a restart a quiet sequence writes nothing and a steady one writes only through `standing` (a write that is committed and landed as it is stamped).
    const free = (quiet || steady) && restarted ? [] : RECORDS.map((_r, i) => i).filter(i => !heldRecords.has(i));
    const writesAt = (...st) => [...stage].filter(([, s]) => st.includes(s)).map(([w]) => w);
    if (free.length > 0) options.push([11, () => {
      const w = nextWrite++;
      const recs = sample(free, int(1, Math.min(3, free.length)));
      stage.set(w, 'stamped'); recordsOf.set(w, recs); for (const r of recs) heldRecords.add(r);
      const dels = deletes(recs);
      delsOf.set(w, new Set(dels.dels ?? []));
      const who = twoProc && rng() < 0.3 ? 2 : 1;
      procOf.set(w, who);
      return { k: 'stamp', w, recs, ...dels, gap: int(0, 2), ...idMode(), ...(who === 2 ? { p: 2, back: int(0, 3) } : {}) };
    }]);
    // A write whose writer reads where its records stand first and lands later (fix 14): its records are not held between, so the other process may write them.
    if (twoProc && free.length > 0) options.push([4, () => {
      const w = nextWrite++;
      const recs = sample(free, int(1, Math.min(2, free.length)));
      stage.set(w, 'prevRead'); recordsOf.set(w, recs); procOf.set(w, 1);
      const dels = deletes(recs);
      delsOf.set(w, new Set(dels.dels ?? []));
      return { k: 'readPrev', w, recs, ...dels };
    }]);
    // A write of this process that takes a record the other process wrote and acknowledged (review 12 F1, review 13 F1 and F2): drawn on its own, since the records the other
    // process touched are few and a uniform pick of three of five records meets them rarely.
    const foreignTouched = [...new Set([...stage].filter(([w, st]) => procOf.get(w) === 2 && st === 'released').flatMap(([w]) => recordsOf.get(w)))].filter(r => !heldRecords.has(r));
    if (twoProc && foreignTouched.length > 0) options.push([6, () => {
      const w = nextWrite++;
      const recs = [pick(foreignTouched)];
      stage.set(w, 'stamped'); recordsOf.set(w, recs); heldRecords.add(recs[0]); delsOf.set(w, new Set()); procOf.set(w, 1);
      return { k: 'stamp', w, recs, gap: int(0, 2), ...idMode() };
    }]);
    const readReady =[...stage].filter(([w, st]) => st === 'prevRead' && recordsOf.get(w).every(r => !heldRecords.has(r))).map(([w]) => w);
    if (readReady.length > 0) options.push([7, () => {
      const w = pick(readReady);
      stage.set(w, 'stamped'); for (const r of recordsOf.get(w)) heldRecords.add(r);
      return { k: 'stamp', w, recs: recordsOf.get(w), ...(delsOf.get(w).size > 0 ? { dels: [...delsOf.get(w)] } : {}), gap: int(0, 2), late: true, ...idMode() };
    }]);
    if (free.length > 0 && writesAt('stamped').length > 0) options.push([3, () => {
      const w = pick(writesAt('stamped'));
      const recs = sample(free, int(1, Math.min(2, free.length)));
      for (const r of recs) heldRecords.add(r);
      recordsOf.get(w).push(...recs);
      const dels = deletes(recs);
      for (const r of dels.dels ?? []) delsOf.get(w).add(r);
      return { k: 'stampMore', w, recs, ...dels, gap: int(0, 2), ...idMode(), ...(procOf.get(w) === 2 ? { p: 2 } : {}) };
    }]);
    const done = (w) => { for (const r of recordsOf.get(w)) heldRecords.delete(r); };
    if (writesAt('stamped').length > 0) {
      options.push([8, () => { const w = pick(writesAt('stamped')); stage.set(w, 'committed'); done(w); return { k: 'commit', w }; }]);
      // The server writes a write's collections one after the other: the rows of one collection stand before the rows of the next (a delete's
      // tombstone is the tombstones' part, `play` takes it from the touch). The part is named by a record: its collection, or the tombstones.
      options.push([6, () => {
        const w = pick(writesAt('stamped'));
        return { k: 'commit', w, part: pick([...new Set(recordsOf.get(w).map(r => (delsOf.get(w).has(r) ? 'tombstones' : RECORDS[r].part)))]) };
      }]);
      options.push([1.5, () => { const w = pick(writesAt('stamped')); stage.set(w, 'aborted'); done(w); return { k: 'abort', w }; }]);
    }
    if (writesAt('committed').length > 0) options.push([9, () => { const w = pick(writesAt('committed')); stage.set(w, 'landed'); return { k: 'land', w }; }]);
    if (writesAt('landed', 'aborted').length > 0) options.push([8, () => { const w = pick(writesAt('landed', 'aborted')); stage.set(w, 'released'); return { k: 'release', w }; }]);
    // After a restart or a loss a refused read catches the follower up and asks again, as the server does (`read.ts`): a step of its own.
    if (restarted || lossed) options.push([7, () => ({ k: 'catchUp' })]);
    options.push([4, () => ({ k: 'run', p: proc() })]);
    options.push([9, () => ({ k: 'readPart', part: pick(PARTS), p: proc() })]);
    if (!marked) options.push([9, () => { marked = true; return { k: 'mark', p: proc(), ...(rng() < 0.25 ? { extra: int(0, RECORDS.length - 1) } : {}) }; }]);
    if (marked) options.push([12, () => { marked = false; return { k: 'end', how: pick(['commit', 'commit', 'commit', 'commit', 'nothing', 'lostCommit', 'lostRollback']) }; }]);
    if (swapSeed && !marked && !snapped) options.push([6, () => { snapped = true; return { k: 'snap' }; }]);
    if (swapSeed && !marked && snapped) options.push([6, () => { snapped = false; return { k: 'swap' }; }]);
    options.push([2.5, () => ({ k: 'unknown', up: rng() < 0.3 ? 'high' : 'none' })]);
    options.push([1.5, () => (twoProc ? { k: 'bump' } : { k: 'raise' })]);
    if (!barrier) options.push([6, () => { barrier = true; return { k: 'bStart' }; }]);
    if (barrier) options.push([9, () => { barrier = false; return { k: 'bEnd' }; }]);
    const total = options.reduce((s, [wt]) => s + wt, 0);
    let at = rng() * total;
    for (const [wt, make] of options) { at -= wt; if (at <= 0) { steps.push(make()); break; } }
    // Steady writes: a write committed and landed, not released, stands above where the follower has applied, after each step.
    // The follower runs when a write settles (`position-clock.ts` `afterSettled`), so it has caught up with what stood before the next write is stamped.
    if (steady && restarted && steps.length < length) steps.push({ k: 'catchUp' }, { k: 'standing' });
  }
  // A flood is slow (more than APPLIED_KEPT_MAX entries): one sequence in 200 has one.
  if (seed % 200 === 0 && !mute) steps.splice(int(0, steps.length), 0, { k: 'flood' });
  // A quiet sequence ends the way read-heavy use does: the follower catches up and two reads, with no write.
  if (quiet) steps.push({ k: 'catchUp' }, { k: 'bStart' }, { k: 'bEnd' }, { k: 'bStart' }, { k: 'bEnd' });
  // A swap sequence applies in batches of one or two rows: a follower that passes the position of a write whose row moved needs rows between it and the row it left unread.
  return { seed, batch: steady ? STEADY_BATCH : swapSeed ? 1 + (seed % 2) : batch, ...(twoProc ? { twoProc: true } : {}), ...(mute ? { mute: true } : {}), ...(restartSeed ? { restart: true } : {}),
    ...(quiet ? { quiet: true } : {}), ...(steady ? { steady: true } : {}), ...(lossSeed ? { loss: true } : {}), ...(swapSeed ? { swap: true } : {}), steps };
}

/** One step as a line a person reads. */
export function describeStep(s) {
  const recs = (xs, dels = []) => xs.map(i => `${dels.includes(i) ? 'delete ' : ''}${RECORDS[i].id}`).join(',');
  const who = s.p === 2 ? ' [process 2]' : '';
  const by = s.p === 2 ? ' BY PROCESS 2 (its ledger is never told)' : '';
  const ids = s.noIds === true ? ', gives no versions or ids' : s.noIds === 'idless' ? ', gives versions and no ids' : '';
  const when = s.pre === true ? ' BEFORE the ledger followed' : '';
  switch (s.k) {
    case 'stamp': return `stamp W${s.w}${when}${by}${s.late === true ? ' (its previous was read at readPrev)' : ''}${s.back ? ` (${s.back} below this process's next position)` : ''} touches [${recs(s.recs, s.dels)}] (gap ${s.gap}${ids})`;
    case 'readPrev': return `readPrev W${s.w}: the writer reads where [${recs(s.recs, s.dels)}] stand, and writes later`;
    case 'stampMore': return `stampMore W${s.w}${by} touches [${recs(s.recs, s.dels)}] (a second block, gap ${s.gap}${ids})`;
    case 'commit': return s.part === undefined ? `commit W${s.w}` : `commit W${s.w}: its ${s.part} rows only`;
    case 'land': case 'release': case 'abort': return `${s.k} W${s.w}`;
    case 'run': return `run${who}`;
    case 'readPart': return `readPart ${s.part}${who}`;
    case 'mark': return `mark the batch${who}${s.extra === undefined ? '' : ` + re-read of ${RECORDS[s.extra].id}`}`;
    case 'end': return `end the apply: ${s.how}`;
    case 'unknown': return `stampedSoFarIsUnknown(${s.up === 'high' ? 'highest stamped' : '0'})`;
    case 'bump': return 'bump: another process raised the counter';
    case 'raise': return 'raise: this process raised the counter, no rows';
    case 'catchUp': return 'catchUp: the follower of process 1 runs to the end, as a refused read waits for it';
    case 'catchUpAll': return 'catchUpAll: the follower of process 1 runs until nothing stands above appliedPos';
    case 'loss': return 'loss: an apply commits and is never noted, then a noted apply';
    case 'standing': return 'standing: when no write of the new process stands landed and unreleased, one is stamped, committed and landed and left so (steady writes)';
    case 'settle': return 'settle: every write is committed, landed and released';
    case 'probe': return 'probe: the read of a write left in flight, which must pass';
    case 'snap': return 'snap: another process\'s rebuild reads every record and the cap it starts from';
    case 'swap': return 'swap: another process installs that build (the index holds the snapshot\'s versions, appliedPos is its cap - 1, another build, another writer)';
    case 'restart': return 'restart: a new server process over the same database (a fresh ledger; the old process\'s writes are committed whole or gone)';
    default: return s.k;
  }
}

function deferred() {
  let open;
  const shut = new Promise((resolve) => { open = resolve; });
  return { shut, open };
}

let spaces = 0;

/** The counters of the verdicts after an event: how many, how many passed, how many had a row above `appliedPos`, how many of those passed. */
const tally = () => ({ barriers: 0, passed: 0, withRows: 0, withRowsPassed: 0 });
/** The hook of a write of the other process: this process's ledger is never told of it. */
const NOOP_HOOK = { add() {}, landed() {}, release() {} };

/**
 * Play `sequence` ({ seed, batch, steps, twoProc?, mute? }) against the ledger. `mods` is `{ ledger, stream, keptMax, clock }`: the built in-flight
 * module, the records position stream (whose `stamped` hook is the ledger's, once `followInFlightWrites()` was called) and the position clock
 * (`withPositionHeld`, for a write stamped before the hook). Answers `{ failure, barriers, passed, afterRestart, afterLoss, probe, reads, trace }`:
 * `failure` is `null` or `{ at, reason, detail }`; `reads` is each verdict in order (its rows above `appliedPos`, whether it passed); `trace` is one
 * line per step with the model's state, when `trace` is asked for. `tail: true` adds the liveness tail (the checker's random sequences); a case
 * that states its own reads plays its steps alone.
 */
export async function play(mods, sequence, { trace = false, only = null, tail: withTail = false, lateSays = LATE_WRITER_SAYS } = {}) {
  const { ledger, stream, keptMax } = mods;
  const space = `fuzz-${++spaces}`;
  const hooks = stream.stamped;
  const mute = sequence.mute === true;
  // `afterRestart` and `afterLoss`: the verdicts read after the event step, and the part of them that had a row above `appliedPos` (a verdict with
  // none passes at once, whatever the ledger knows, so only the second measures what the ledger lets through). `probe`: the tail's read.
  const out = { failure: null, barriers: 0, passed: 0, withRows: 0, withRowsPassed: 0, afterRestart: tally(), afterLoss: tally(), afterSwap: tally(), probe: null, reads: [], trace: [] };
  let event = null;
  let snapshot = null;
  let swaps = 0;
  const store = RECORDS.map((r, i) => (r.initial ? { pos: BASE - 10 + i, at: 0, w: 0 } : null));
  /** The tombstone of each record, one at most (a later delete replaces it). */
  const tomb = RECORDS.map(() => null);
  const index = RECORDS.map(r => (r.initial ? 0 : -1));
  const writes = new Map();
  // `by`: the process that last applied rows to the index (the state's `by`, `store.ts`): process 1 is the ledger's own (`INDEX_WRITER`), process 2 and the old
  // process of a restart are others. The index starts as another process's.
  const ME = ledger.INDEX_WRITER;
  const WRITER = { 1: ME, 2: 'process-2' };
  const S = { counter: 10, appliedPos: BASE - 1, nextPos: BASE, nextAt: 1, by: 'process-before', build: BUILD };
  /** The clock of this process (`position-clock.ts` `clock.last`): the highest position it handed out. A write of the other process does not move it. */
  const own = { last: BASE - 1 };
  let run = null;
  let apply = null;
  let barrier = null;
  /** The writes opened before the ledger's hook, until they are released: closed at the end whatever the sequence did. */
  const preWrites = new Set();

  /** The first `limit` rows, and every row at the position of the last: a page by position never leaves a row of one position to the next page (rows of two processes' clocks may share one). */
  const cut = (rows, limit) => {
    let n = Math.min(limit, rows.length);
    while (n > 0 && n < rows.length && rows[n].pos === rows[n - 1].pos) n++;
    return rows.slice(0, n);
  };
  /** The rows of `part` above `after`, in position order, at most `limit` (and the rows at the position of the last). */
  const inStore = (part, after, limit) => cut((part === 'tombstones'
    ? tomb.map((row, rec) => (row !== null && row.pos > after ? { rec, pos: row.pos, at: row.at, tomb: true } : null))
    : store.map((row, rec) => (row !== null && RECORDS[rec].part === part && row.pos > after ? { rec, pos: row.pos, at: row.at } : null)))
    .filter(r => r !== null).sort((a, b) => a.pos - b.pos || a.rec - b.rec), limit);
  /** Every position above `appliedPos` with a row in a part: what a barrier command reads. */
  const positionsAbove = () => [
    ...store.map((row, rec) => (row !== null && row.pos > S.appliedPos ? { part: RECORDS[rec].part, pos: row.pos } : null)),
    ...tomb.map((row) => (row !== null && row.pos > S.appliedPos ? { part: 'tombstones', pos: row.pos } : null)),
  ].filter(p => p !== null);
  /** The rows standing at `positions` now, each named with its record's id and the version it states. */
  const rowsAt = (positions) => positions.flatMap(p => [
    ...store.map((row, rec) => (row !== null && RECORDS[rec].part === p.part && row.pos === p.pos ? { part: p.part, pos: p.pos, id: RECORDS[rec].id, at: row.at } : null)),
    ...tomb.map((row, rec) => (row !== null && p.part === 'tombstones' && row.pos === p.pos ? { part: p.part, pos: p.pos, id: RECORDS[rec].id, at: row.at } : null)),
  ].filter(r => r !== null));
  const uncommitted = () => [...writes.values()].filter(w => !w.committed && !w.aborted);
  const heldRecords = () => new Set(uncommitted().flatMap(w => w.blocks.flatMap(b => b.items.map(i => i.rec))));
  /** A run of `proc` takes the cap below every uncommitted write and starts above where `appliedPos` stands, as the follower does. */
  const openRun = (proc) => ({ cap: Math.min(S.nextPos, ...uncommitted().flatMap(w => w.blocks.map(b => b.first))), after: S.appliedPos, batches: 1, read: new Map(), proc });
  /** Where the record's latest row or tombstone stands now (what the writer's read of the record says with its version), or `null` when nothing stands. */
  const previousOf = (rec) => {
    const at = [store[rec]?.pos, tomb[rec]?.pos].filter(p => p !== undefined);
    return at.length === 0 ? null : Math.max(...at);
  };
  /** What the writers of `readPrev` read, by write. */
  const prevs = new Map();
  const block = (w, recs, gap, noIds, dels, back = 0, late = null) => {
    // A write of process 2 takes its position from its own clock: up to `back` below this process's next, above `appliedPos` (a clock never hands out below the cap).
    // Wall time does not run backwards: a stamp is at or above the cap of a run that began, of an apply marked, and of a snapshot read (no row appears below what a follower or a rebuild covered).
    const floor = Math.max(S.appliedPos + 1, run !== null ? run.cap : 0, snapshot !== null ? snapshot.cap : 0);
    const first = w.foreign === true ? Math.max(floor, S.nextPos - back) : S.nextPos;
    const previous = late === null ? recs.map(previousOf) : lateSays === 'nothing' ? undefined : (late.previous ?? recs.map(previousOf));
    const items = recs.map((rec, i) => ({ rec, pos: first + i, at: S.nextAt++, visible: false, del: dels.includes(rec) }));
    S.nextPos = Math.max(S.nextPos, first + recs.length + gap);
    if (w.foreign !== true) own.last = S.nextPos - 1;
    w.blocks.push({ first, items });
    if (noIds === true) w.hook.add(first, items.length);
    else if (noIds === 'idless') w.hook.add(first, items.length, items.map(i => i.at), items.map(() => undefined));
    else if (previous === undefined) w.hook.add(first, items.length, items.map(i => i.at), items.map(i => RECORDS[i.rec].id));
    else w.hook.add(first, items.length, items.map(i => i.at), items.map(i => RECORDS[i.rec].id), previous);
  };
  /** The part a touch's row stands in: its record's collection, or the tombstones for a delete. */
  const partOf = (it) => (it.del ? 'tombstones' : RECORDS[it.rec].part);
  /** The rows of `w` of `part` (all of them when `part` is undefined) stand now; the write is committed when its last row stands. */
  const commitRows = (w, part) => {
    for (const b of w.blocks) {
      for (const it of b.items) {
        if (it.visible || (part !== undefined && partOf(it) !== part)) continue;
        it.visible = true;
        // A delete takes the record's row and leaves its tombstone, in one transaction (`brain/tombstones.ts`); a tombstone is one per record.
        if (it.del) { store[it.rec] = null; tomb[it.rec] = { pos: it.pos, at: it.at, w: w.id }; } else store[it.rec] = { pos: it.pos, at: it.at, w: w.id };
      }
    }
    w.committed = w.blocks.every(b => b.items.every(it => it.visible));
  };
  const commitCounter = (changes, target, by) => {
    S.counter++;
    S.by = by;
    for (const c of changes) index[c.rec] = Math.max(index[c.rec], c.at);
    S.appliedPos = Math.max(S.appliedPos, target);
  };
  /** The check: what a passed verdict says, against the model's index at the barrier's counter. */
  const check = (snap, passed) => {
    out.barriers++;
    out.reads.push({ rows: snap.positions.length, passed });
    if (snap.positions.length > 0) { out.withRows++; if (passed) out.withRowsPassed++; }
    if (snap.event !== null) {
      const a = snap.event === 'restart' ? out.afterRestart : snap.event === 'swap' ? out.afterSwap : out.afterLoss;
      a.barriers++; if (passed) a.passed++;
      if (snap.positions.length > 0) { a.withRows++; if (passed) a.withRowsPassed++; }
    }
    if (!passed) return;
    out.passed++;
    for (const w of writes.values()) {
      if (w.aborted) continue;
      const touches = w.blocks.flatMap(b => b.items);
      const held = touches.filter(t => snap.index[t.rec] === t.at);
      const missing = touches.filter(t => snap.index[t.rec] < t.at);
      const name = (ts) => ts.map(t => `${t.del ? 'delete ' : ''}${RECORDS[t.rec].id}@v${t.at}`).join(',');
      const where = `index at W=${snap.counter}: ${RECORDS.map((r, i) => `${r.id}@v${snap.index[i]}`).join(' ')}; appliedPos ${snap.appliedPos - BASE}`;
      if (snap.acked.has(w.id) && missing.length > 0) {
        if (only !== null && only !== REASONS.missing) continue;
        out.failure ??= { reason: REASONS.missing, detail: `W${w.id} was acknowledged when the command started; the index misses ${name(missing)}. ${where}` };
      } else if (!snap.acked.has(w.id) && !(w.foreign === true && w.perPart === true) && held.length > 0 && missing.length > 0) {
        // A write of the other process committed one collection after the other is no write this ledger can judge in part, and the records path shows it in part
        // as well while its collections commit: only an acknowledged one is owed whole (above). One it committed whole is judged as any other (fix 14).
        if (only !== null && only !== REASONS.part) continue;
        out.failure ??= { reason: REASONS.part, detail: `W${w.id} is held in the index for ${name(held)} and missing for ${name(missing)}. ${where}` };
      }
    }
  };

  /**
   * The batch the open `run` assembles: every collection (and the tombstones) read above its `after` (the ones not read yet now), the first `batch`
   * rows of them, and the marked apply. Each record once, as `follow.ts` `currentForms` gives it: the last row of the record in the batch, and a
   * tombstone's record read again now (it stands: its statements at its own position; it is gone: at its tombstone's position now).
   */
  const markBatch = (extra) => {
    for (const p of PARTS) if (!run.read.has(p)) run.read.set(p, inStore(p, run.after, sequence.batch));
    const read = cut([...run.read.values()].flat().sort((a, b) => a.pos - b.pos || a.rec - b.rec), sequence.batch);
    const full = read.length >= sequence.batch;
    const lastPos = read.length > 0 ? read[read.length - 1].pos : run.after;
    const latest = new Map();
    for (const r of read) latest.set(r.rec, r);
    const changes = [...latest.values()].map((r) => {
      const named = { rec: r.rec, id: RECORDS[r.rec].id };
      if (r.tomb !== true) return { ...named, pos: r.pos, at: r.at, part: RECORDS[r.rec].part };
      const now = store[r.rec];
      if (now !== null) return { ...named, pos: now.pos, at: now.at, part: RECORDS[r.rec].part };
      const standing = tomb[r.rec];
      // No tombstone stands any more: the removal has no position the barrier can name, so everything stamped so far is unknown.
      if (standing === null) { if (run.proc === 1) ledger.stampedSoFarIsUnknown(space, r.pos); return { ...named, pos: r.pos, at: r.at, part: 'tombstones' }; }
      return { ...named, pos: standing.pos, at: standing.at, part: 'tombstones' };
    });
    const again = extra === undefined ? null : store[extra];
    if (again !== null && again !== undefined && !changes.some(c => c.rec === extra)) {
      changes.push({ rec: extra, pos: again.pos, at: again.at, id: RECORDS[extra].id, part: RECORDS[extra].part });
    }
    const target = full ? Math.min(lastPos, run.cap - 1) : run.cap - 1;
    // The follower says the range its batch covers (`follow.ts` `followPositions`): a position of it that no change names (its row was taken
    // by a later write) is a position the batch found no row at. A batch of process 2 is never told to the ledger of process 1.
    const mark = run.proc === 1 ? ledger.applyingPositions(space, changes.map(({ pos, id, part }) => ({ pos, id, part })), { after: run.after, upTo: target }) : null;
    apply = { mark, changes, target, full, lastPos, by: WRITER[run.proc] };
  };
  /** The marked apply ends: it commits, wrote nothing, or never ended with its commit unknown (`how`). */
  const endBatch = (how) => {
    const a = apply;
    apply = null;
    if (how === 'commit') {
      // The commit finds the state as it stands and says who wrote it (`store.ts`: the state row read before the apply's update).
      const before = { by: S.by, counter: S.counter };
      commitCounter(a.changes, a.target, a.by);
      a.mark?.ended({ counter: S.counter, buildId: S.build, before }, a.target);
      if (a.full && run !== null && run.batches < BATCHES_PER_RUN) { run.after = a.lastPos; run.batches++; run.read = new Map(); } else run = null;
    } else if (how === 'nothing') {
      a.mark?.ended(null, a.target);
      run = null;
    } else {
      if (how === 'lostCommit') commitCounter(a.changes, a.target, a.by);
      run = null;
    }
  };

  /**
   * What a read does when the verdict is refused (`read.ts` `indexVerdict`): the follower of process 1 runs to the end, nothing else between its
   * steps. A run of this process that is open, or an apply marked, is not interrupted (the caller checks).
   */
  const catchUpNow = () => {
    run = openRun(1);
    for (let batches = 0; run !== null && batches < BATCHES_PER_RUN; batches++) {
      markBatch(undefined);
      endBatch('commit');
    }
    run = null;
  };
  /** A barrier command starts: it reads W, `appliedPos` and the positions above it now, and the rows it names when its gate opens. */
  const startRead = () => {
    const snap = {
      appliedPos: S.appliedPos, counter: S.counter, by: S.by, build: S.build, index: [...index], event,
      acked: new Set([...writes.values()].filter(w => w.released).map(w => w.id)),
      positions: positionsAbove(),
    };
    const gate = deferred();
    const verdict = ledger.judgedAbove(space, async () => {
      await gate.shut;
      return { appliedPos: snap.appliedPos, writes: snap.counter, buildId: snap.build, by: snap.by, positions: snap.positions, rows: rowsAt(snap.positions) };
    }, r => r);
    return { gate, verdict, snap };
  };
  /** The hook of a write stamped while the stream had none (the boot's services before `createApp`): opened through the stream's own clock. */
  const openUnhooked = async () => {
    const wasHook = stream.stamped;
    const holdsOf = () => stream.holds.bySpace.get(space)?.size ?? 0;
    const before = holdsOf();
    stream.clocks.set(space, Promise.resolve({ last: 0 }));
    const shut = deferred();
    stream.stamped = undefined;
    let write;
    try {
      write = mods.clock.withPositionHeld(stream, space, () => shut.shut, 'fuzz.preregistration');
      // The stamp is taken a few ticks in (the clock is awaited first): the hook stays away until the stream holds the write.
      for (let tick = 0; tick < 50 && holdsOf() === before; tick++) await Promise.resolve();
    } finally { stream.stamped = wasHook; }
    const hook = { add() {}, landed() {}, async release() { preWrites.delete(hook); shut.open(); await write; } };
    preWrites.add(hook);
    return hook;
  };
  /** Close a barrier command that is open: its rows are named and its verdict is checked. */
  const closeBarrier = async () => {
    if (barrier === null) return;
    const b = barrier;
    barrier = null;
    b.gate.open();
    check(b.snap, (await b.verdict).passed);
  };

  /** The tail of a sequence that has a follower: the liveness bound (the module docblock). */
  const tail = mute || !withTail ? [] : [
    { k: 'settle' }, { k: 'catchUpAll' }, { k: 'bStart' }, { k: 'bEnd' },
    { k: 'stamp', w: PROBE_WRITE, recs: [PROBE_RECORD], gap: 0 }, { k: 'commit', w: PROBE_WRITE }, { k: 'land', w: PROBE_WRITE }, { k: 'bStart' }, { k: 'probe' },
  ];
  const steps = [...sequence.steps, ...tail];
  for (let i = 0; i < steps.length && out.failure === null; i++) {
    const s = steps[i];
    try {
      switch (s.k) {
        case 'readPrev': {
          prevs.set(s.w, s.recs.map(previousOf));
          break;
        }
        case 'stamp': {
          if (writes.has(s.w) || s.recs.some(r => heldRecords().has(r))) break;
          // The clock's last position before the stamp (`position-clock.ts` `withPositionHeld`): the model's next position is one above it.
          const foreign = s.p === 2;
          const hook = foreign ? NOOP_HOOK : s.pre === true ? await openUnhooked() : hooks.opened(space, own.last);
          const w = { id: s.w, hook, blocks: [], committed: false, landed: false, released: false, aborted: false, foreign };
          writes.set(s.w, w);
          block(w, s.recs, s.gap, s.noIds ?? false, s.dels ?? [], s.back ?? 0, s.late === true ? { previous: prevs.get(s.w) } : null);
          break;
        }
        case 'stampMore': {
          const w = writes.get(s.w);
          if (w === undefined || w.dead || w.committed || w.aborted || s.recs.some(r => heldRecords().has(r))) break;
          block(w, s.recs, s.gap, s.noIds ?? false, s.dels ?? []);
          break;
        }
        case 'commit': {
          const w = writes.get(s.w);
          if (w === undefined || w.dead || w.committed || w.aborted) break;
          if (s.part !== undefined) w.perPart = true;
          commitRows(w, s.part);
          break;
        }
        case 'standing': {
          // Steady writes (S13h fix 12): when none stands, a write of the records' next free one (the order turns with the step, so a write does not take the
          // record of the one before it and move its row) commits and lands and is left in flight.
          if ([...writes.values()].some(w => !w.dead && !w.aborted && !w.released && w.landed)) break;
          const turn = [3, 4, 2, 1, 0].map((_r, k, all) => all[(k + i) % all.length]);
          const rec = turn.find(r => !heldRecords().has(r));
          if (rec === undefined) break;
          const id = STANDING_WRITE + i;
          const w = { id, hook: hooks.opened(space, own.last), blocks: [], committed: false, landed: false, released: false, aborted: false, foreign: false };
          writes.set(id, w);
          block(w, [rec], 0, false, []);
          commitRows(w, undefined);
          w.landed = true; w.hook.landed();
          break;
        }
        case 'abort': {
          const w = writes.get(s.w);
          if (w === undefined || w.dead || w.committed || w.aborted || w.blocks.some(b => b.items.some(it => it.visible))) break;
          w.aborted = true;
          break;
        }
        case 'land': {
          const w = writes.get(s.w);
          if (w === undefined || w.dead || !w.committed || w.landed) break;
          w.landed = true; w.hook.landed();
          break;
        }
        case 'release': {
          const w = writes.get(s.w);
          if (w === undefined || w.dead || w.released || !(w.landed || w.aborted)) break;
          w.released = true; await w.hook.release();
          break;
        }
        case 'run': {
          if (run !== null || apply !== null || mute) break;
          run = openRun(s.p ?? 1);
          break;
        }
        case 'readPart': {
          if (apply !== null || mute) break;
          run ??= openRun(s.p ?? 1);
          if (!run.read.has(s.part)) run.read.set(s.part, inStore(s.part, run.after, sequence.batch));
          break;
        }
        case 'mark': {
          if (apply !== null || mute) break;
          run ??= openRun(s.p ?? 1);
          markBatch(s.extra);
          break;
        }
        case 'end': {
          if (apply === null) break;
          endBatch(s.how);
          break;
        }
        case 'catchUp': {
          if (run !== null || apply !== null || mute) break;
          catchUpNow();
          break;
        }
        case 'catchUpAll': {
          if (mute) break;
          // The follower's run ends with a batch that is not full: it moves `appliedPos` to the cap (`follow.ts` `followPositions`), past a position
          // with no row (an aborted write's), which a full batch that stops at its last row does not.
          for (let batches = 0; batches < 200; batches++) {
            run = openRun(1);
            markBatch(undefined);
            const full = apply.full;
            endBatch('commit');
            run = null;
            if (!full) break;
          }
          break;
        }
        case 'loss': {
          if (mute) break;
          event ??= 'loss';
          await closeBarrier();
          if (apply !== null) endBatch('nothing');
          // An apply whose commit landed and was never noted (`mark.ended` never runs), then one that is noted: the counter has a gap.
          run = openRun(1);
          markBatch(undefined);
          endBatch('lostCommit');
          catchUpNow();
          break;
        }
        case 'settle': {
          await closeBarrier();
          if (apply !== null) endBatch('nothing');
          run = null;
          for (const w of writes.values()) {
            if (w.dead || w.released) continue;
            if (!w.aborted) {
              if (!w.committed) commitRows(w, undefined);
              if (!w.landed) { w.landed = true; w.hook.landed(); }
            }
            w.released = true;
            await w.hook.release();
          }
          break;
        }
        case 'restart': {
          if (mute) break;
          // The old process is gone: a write of it that never answered stands whole (it had written every collection) or is no write any more (the
          // oracle skips it: a write it left standing in part is in part in the records too, and no row of it ever appears later).
          for (const w of writes.values()) {
            if (w.released || w.aborted || w.dead || w.foreign) continue;
            if (!w.committed) w.aborted = true;
            w.dead = true;
          }
          // The new process's clock is seeded from what the store holds (`position-clock.ts` `clockOf`).
          own.last = S.nextPos - 1;
          // Its query is gone with it (the command it had open is read, its verdict not judged), and so are its run and its marked apply.
          if (barrier !== null) { barrier.gate.open(); await barrier.verdict; barrier = null; }
          run = null; apply = null;
          ledger.forgetInFlightLedger(space);
          // The new process is another writer than the one that applied last.
          S.by = 'process-before';
          event = 'restart';
          break;
        }
        case 'snap': {
          if (mute) break;
          // A rebuild of another process: every record as it stands now, and the cap it starts from (below every uncommitted write).
          const version = (rec) => (store[rec] !== null ? store[rec].at : tomb[rec] !== null ? tomb[rec].at : (RECORDS[rec].initial ? 0 : -1));
          snapshot = { index: RECORDS.map((_r, rec) => version(rec)), cap: Math.min(S.nextPos, ...uncommitted().flatMap(w => w.blocks.map(b => b.first))) };
          break;
        }
        case 'swap': {
          if (snapshot === null || apply !== null || mute) break;
          // The swap installs the build in one transaction: another build, the counter raised by one, another writer, `appliedPos` where the build started.
          run = null;
          S.build = `build-swap-${++swaps}`; S.counter++; S.by = WRITER[2];
          snapshot.index.forEach((v, rec) => { index[rec] = v; });
          S.appliedPos = snapshot.cap - 1;
          snapshot = null;
          event ??= 'swap';
          break;
        }
        case 'unknown': {
          ledger.stampedSoFarIsUnknown(space, s.up === 'high' ? S.nextPos - 1 : 0);
          break;
        }
        case 'bump': S.counter++; S.by = WRITER[2]; break;
        case 'raise': {
          S.counter++;
          // The ledger's own call for a commit of this process that raises the counter and applies no row (`setBuiltStatus`); a ledger built before it has none.
          ledger.countedByThisProcess?.(space, { counter: S.counter, buildId: S.build });
          break;
        }
        case 'flood': {
          if (mute) break;
          const ghosts = [];
          for (let g = 0; g <= keptMax; g++) ghosts.push({ pos: S.nextPos + g, id: `ghost-${g}`, part: 'ghost' });
          S.nextPos += keptMax + 2;
          const before = { by: S.by, counter: S.counter };
          S.counter++; S.by = ME;
          ledger.applyingPositions(space, ghosts).ended({ counter: S.counter, buildId: S.build, before }, S.appliedPos);
          break;
        }
        case 'bStart': {
          if (barrier !== null) break;
          barrier = startRead();
          break;
        }
        case 'bEnd': {
          if (barrier === null) break;
          const b = barrier;
          barrier = null;
          b.gate.open();
          const { passed } = await b.verdict;
          check(b.snap, passed);
          // The server's way after a refused read (`read.ts` `indexVerdict`): the follower catches up and the read asks again, at once. Only in a
          // restart sequence (the others are what they were before fix 10), and only when no run or apply of the model is open to interrupt.
          if (sequence.restart === true && event === 'restart' && !passed && b.snap.positions.length > 0 && out.failure === null && !mute && run === null && apply === null && barrier === null) {
            catchUpNow();
            const again = startRead();
            again.gate.open();
            check(again.snap, (await again.verdict).passed);
          }
          break;
        }
        case 'probe': {
          if (barrier === null) break;
          const b = barrier;
          barrier = null;
          b.gate.open();
          const { passed } = await b.verdict;
          check(b.snap, passed);
          out.probe = { passed, rows: b.snap.positions.length };
          if (!passed && out.failure === null && (only === null || only === REASONS.live)) {
            out.failure = { reason: REASONS.live, detail: `after every write was settled, the follower ran to the end and a read found nothing above appliedPos, a write left in flight (${b.snap.positions.length} row(s) above appliedPos, index at W=${b.snap.counter}) was refused: the star path is off for good` };
          }
          break;
        }
        default: throw new Error(`unknown step ${s.k}`);
      }
    } catch (err) {
      out.failure = { reason: 'the ledger threw', detail: String(err?.stack ?? err) };
    }
    if (out.failure !== null) out.failure.at = i;
    if (trace) out.trace.push(`${String(i).padStart(2)} ${describeStep(s)}   | counter ${S.counter} appliedPos ${S.appliedPos - BASE} index ${RECORDS.map((r, k) => `${r.id}@v${index[k]}`).join(' ')} store ${RECORDS.map((r, k) => `${r.id}@${store[k] === null ? (tomb[k] === null ? '-' : `T:p${tomb[k].pos - BASE}v${tomb[k].at}`) : `p${store[k].pos - BASE}v${store[k].at}`}`).join(' ')}`);
  }
  if (barrier !== null) {
    barrier.gate.open();
    const { passed } = await barrier.verdict;
    if (out.failure === null) { check(barrier.snap, passed); if (out.failure !== null) out.failure.at = steps.length; }
  }
  // A space whose follower never applies keeps no released write once no command is open: nothing will ever settle it.
  if (mute && out.failure === null && (only === null || only === REASONS.leak)) {
    const unreleased = [...writes.values()].filter(w => !w.released).length;
    const kept = ledger.heldWrites(space);
    if (kept > unreleased) out.failure = { at: steps.length, reason: REASONS.leak, detail: `${kept} writes are kept, ${unreleased} are not released: the follower of this space never applies, so no release is ever settled` };
  }
  for (const hook of [...preWrites]) await hook.release();
  stream.clocks.delete(space);
  ledger.forgetInFlightLedger(space);
  return out;
}

/** Drop steps one at a time, then the chunks that remain, for as long as the sequence still fails: the shortest sequence this finds. */
export async function shrink(mods, sequence, only = null) {
  let steps = sequence.steps;
  const fails = async (xs) => (await play(mods, { ...sequence, steps: xs }, { only, tail: true })).failure !== null;
  for (let again = true; again;) {
    again = false;
    for (let i = steps.length - 1; i >= 0; i--) {
      const less = [...steps.slice(0, i), ...steps.slice(i + 1)];
      if (await fails(less)) { steps = less; again = true; }
    }
  }
  return { ...sequence, steps };
}
