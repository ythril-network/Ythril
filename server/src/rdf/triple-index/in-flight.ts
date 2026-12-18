/**
 * This process's ledger of its record writes still in flight and of the positions its follower applied above `appliedPos`: what lets the
 * query barrier (`read.ts`) pass the rows of writes that have not answered yet (Q-961 S13h1; design s13h section 1, option B, and section 7).
 *
 * ## The question it answers
 *
 * "May a query pass these rows above `appliedPos`, read with the write counter W in one command?" The strict barrier refuses any row above
 * `appliedPos`, and under steady writes some write is always in flight, so every query waited for the follower and then read its records
 * (S13g: 26.9 % star share and a 2.9 s read median at 5 writes a second). Only this process knows which of those rows belong to a write that
 * has not answered yet, or that its own follower applied at a counter at most W; nothing in the store says so.
 *
 * ## The rule (S13h fix 8: over every position of every write, not over the rows the command read)
 *
 * Eight fix rounds judged a write by the rows the command read and the entries still standing, and each left an interleaving that neither
 * shows: a position whose row a later write moved before the follower applied it, a position whose entry was forgotten, an acknowledged
 * write whose rows a held write took. A verdict is now decided by the state of EVERY position of EVERY write the ledger keeps (the command
 * has the rows above `appliedPos` too, and each must still be a row of a write not acknowledged, or applied at a counter at most W):
 *
 *  - **A position is held at W** when it is at or below `appliedPos` (every row of that range was applied, `follow.ts` R1) and the follower
 *    did not find its row missing when it applied that range; or when an entry of the write's own record stands at it, committed at a counter
 *    at most W of the build the command read. It is **running** when such an entry's apply has not ended (it may or may not be visible at W).
 *    It is **not held** when none of that stands, or the follower found no row at it (a later write moved the row, or the write never committed:
 *    {@link applyingPositions}'s `covers`), until `appliedPos` passes everything stamped when it found that. It is **unknown** when the ledger
 *    forgot it (above `appliedPos` and at or below what {@link stampedSoFarIsUnknown} marked), or an apply of it never ended (`lost`), or its
 *    entry is of another build: a forgotten position is never "not held".
 *  - **A write acknowledged when the command started** (released at or before it) needs every position held. A moved row (the follower applied
 *    the record in the same batch, at the row's own position) is entered at the old position too, so it is held.
 *  - **Any other write** passes when its positions are all held or none is: held and not held mixed is a write in part, which the records path
 *    never shows. Running positions pass only when no other position is held or not held and one apply runs them all (it commits all or none).
 *  - **No position that decides a write is unknown**, and a write a failed or skipped follower run left unjudged is kept (below) rather than
 *    forgotten, or the strict path decides until `appliedPos` passes what was stamped.
 *
 * ## What it does that a copy would drop
 *
 *  - **The ledger is read after the barrier command returns** ({@link judgedAbove} takes the command and reads after it): a write still held
 *    then was not acknowledged when the query started, because the clock releases a write before it answers (`util/position-clock.ts`, in
 *    the `finally` after the settled hook).
 *  - **An applied position counts only with its counter at most W**, the W read in the same command as the rows. An apply is marked before
 *    its transaction starts ({@link applyingPositions}), so a commit the command saw and whose counter this process has not recorded yet
 *    is never taken for "not applied": its positions are running.
 *  - **A counter is of its own build, and a row is tied by what it states.** An applied position keeps the build its counter belongs to and
 *    the record applied there; it passes only for the build the state row names in the same command, and for that record. A row is tied to a
 *    write of this process by its position AND the version AND the record id the write stamped there (`util/position-clock.ts` `atSeq`, `ids`:
 *    an arrival of another process may state the same version at the same position); a row the writer did not say them of ties to no write.
 *    A position that another record takes starts its counter again (the counter kept was the old record's). An applied position is kept by
 *    its part AND its position: a tombstone of another process that stands at the position this process applied the same record at is a row of
 *    another part, and is read, never passed.
 *  - **Every position the command saw is named.** A row that moved or went (its record updated or deleted) between the command and the
 *    naming of its rows is a row nobody judged: the rows do not pass.
 *  - **An apply that never ended is unknown for good.** The next apply that marks a position still running keeps it `lost` until
 *    `appliedPos` passes it: the apply that threw may have committed a part of a write that no later apply makes whole in the ledger.
 *  - **A write is kept until every position of it is settled**: at or below the highest `appliedPos` this ledger heard, with no row found
 *    missing that `appliedPos` has not passed since. An acknowledged write whose rows are applied above `appliedPos` (the cap is held below
 *    them) is therefore judged by every verdict until `appliedPos` reaches it, and a write acknowledged long ago is not. Settled counts only for the
 *    commands that started after it was seen settled: a command that read its state earlier judges the write by that state (an apply that
 *    ended after the command read W is not in the index it read).
 *  - **No follower registered, no pass**: a process that runs no follower ({@link followInFlightWrites} never called) answers unknown, and
 *    the strict rule holds.
 *  - **Bounded**: applied positions are forgotten once `appliedPos` passes them, or all at once past {@link APPLIED_KEPT_MAX}; the writes kept
 *    are at most {@link WRITES_KEPT_MAX}, past which the oldest are forgotten and every verdict is the strict path until `appliedPos` passes
 *    what was stamped. A forgotten position is unknown, never "not applied". A space in which no apply of this process moved `appliedPos`
 *    (its follower never applies: RDF off, no build yet, a stale index) keeps no released write at all ({@link dropReleased}). A write dropped
 *    before `appliedPos` settled it, in that space or at the cap, can no longer say that a later write took its record: a batch that reads any
 *    position at or below the highest of them blocks every verdict until `appliedPos` passes what is stamped then ({@link forgetUnsettled}).
 *  - **One process's applies are all it hears** (S13h fix 9, review 9 F3). `follow.ts` holds its lease for one run, not for ever, so a
 *    second process following the same database applies by turns, and a write of this process may stand in the index in part by its
 *    batch (one collection read before the write's row stood, the next after). This ledger is told of its own applies only. It therefore
 *    passes a verdict only at a counter between the one a quiet read started from and its own last commit of the build, with no counter
 *    between them raised by another writer ({@link ownCountersCover}); otherwise the strict path decides. Nothing enforces one process per
 *    database (the deployment runs one replica, `kubernetes/manifests/ythril-deployment.yaml`), so the ledger falls back whenever it cannot tell.
 *  - **A ledger starts from a quiet read, never from its own first commit** (S13h fix 10). After a restart the ledger has heard of no write the
 *    process before it left: some of them acknowledged, with rows the follower had not applied. Their positions are in no entry, so a record
 *    one of them changed that a write of this process then took shows as a row of that write alone, and the index that lacks the first write's
 *    version would pass (checker seeds 571 and 1477, restart mix). A read that finds nothing above `appliedPos` is the one state in which
 *    the index is whole whatever happened before it ({@link noteQuiet}), so it starts the range; before it every read with a row above takes
 *    the strict path, which waits for the follower and reads again, and that second read is the quiet one. A read with no row above passes at
 *    once, as it always did, so a space nobody writes to after a restart is answered from the index from its first read.
 *  - **A range lost is a range started again, never for good** (S13h fix 11, review 10 F1 and F2). `foreign` (a counter this ledger was never told
 *    of: another process applied, or an own commit landed and its notice never ran) and a read at a counter above the range's top are cleared by the
 *    next read that finds nothing above `appliedPos`, which starts the range again ({@link noteQuiet}); and the commits noted between a read's state
 *    and its verdict are replayed into the range it starts, so a commit that came while the read was open is no gap. The checker's liveness tail
 *    fails a ledger that has any way to be off for good (1 168 of 4 000 seeds did, on fix 10's rules).
 *  - **A write this ledger was never told of can end a quiet read's claim** (S13h fix 11, startup). The records stream tells its in-flight hook of
 *    the writes stamped after the hook was registered. The application registers it in `createApp`, after the boot's services (the sync
 *    scheduler, the sweeps, the embedding workers) started, so a write stamped before it, still open at a quiet read, may later put a row above
 *    `appliedPos` that a write the ledger does know takes over, leaving the index without a version no entry names (the seed 571 shape). The
 *    stream counts such writes ({@link unhookedWritesOpen}); a read that began while one was open starts no range.
 */
import { onStamped, unhookedWritesOpen, type StampedHook, type WriteInFlight } from '../../util/position-clock.js';
import { recordPositions } from '../../sync/record-position-stream.js';
import { onTripleIndexReplaced } from './index-replaced.js';

/** The most applied positions the ledger keeps for one space; past it, it forgets them all and answers unknown at or below them. */
export const APPLIED_KEPT_MAX = 100_000;
/** The most writes the ledger keeps for one space; past it, the oldest released ones are forgotten and the strict path decides until `appliedPos` passes what was stamped. */
export const WRITES_KEPT_MAX = 50_000;
/** The own commits whose counters the ledger keeps for a range that starts at a quiet read ({@link noteQuiet}); a longer chain than this is a gap, which is safe. */
const RECENT_COMMITS_MAX = 64;

/**
 * One write of this process: its position blocks (with the version and the record id each row states at its position, `atSeq` and `ids`,
 * when the writer said so: a row it did not say them of is tied to no write), and the ledger step it landed and was released at (`null`:
 * not yet).
 */
interface Write {
  readonly ranges: Array<readonly [first: number, count: number, atSeq: readonly number[] | undefined, ids: ReadonlyArray<string | undefined> | undefined]>;
  landed: number | null; released: number | null;
  /** The ledger step at which every position of it was first seen settled (`settled`), or `null`: a command that started before it has a state that may predate it. */
  settledAt: number | null;
}
/**
 * A position this process's follower applied above `appliedPos`: the record it applied there, the first counter it committed at and the
 * build that counter belongs to, the apply running over it now, and whether an apply of it never ended (`lost`: part of a write may be in
 * the index, unknown for good until `appliedPos` passes it). Part `moved` is a position of a write whose row a later write took, entered where
 * the batch applied that record at the row's own position.
 */
interface Applied { part: string; pos: number; counter: number | null; buildId: string | null; id: string; by: number | null; running: number | null; lost: boolean;
  /** The ledger step at which `appliedPos` passed it, or `null`: it is kept until no command that started before that step is open (such a command's state may predate the pass). */
  passedAt: number | null;
}
/** A position at which a batch found no row: what had been stamped then, and the step `appliedPos` passed that at (`null`: not yet; kept like an entry passed). */
interface Gone { at: number; passedAt: number | null }
/** A position the barrier saw above `appliedPos` in one part (a record collection or the tombstones): positions are the part's own, two parts may stand at one. */
export interface PositionAbove { readonly part: string; readonly pos: number }
/** A row the barrier read above `appliedPos`: its part, its position, its record's `_id`, and the version it states beside the position. */
export interface RowAbove extends PositionAbove { readonly id: string; readonly at: number | null }
/**
 * `applied` and `atPos` hold the same entries (`putApplied`, `dropApplied`: the one place that changes them): by part and position, and by position
 * alone. `gone`: a position of a write at which a follower batch found no row, with what had been stamped then (`highest`): not held until
 * `appliedPos` passes that. `top`: the highest `appliedPos` this ledger heard a commit move to. `blocked`: while `appliedPos` is below it, no
 * verdict passes (writes were forgotten that the ledger could not judge).
 */
interface SpaceLedger {
  writes: Set<Write>; applied: Map<string, Applied>; atPos: Map<number, Applied[]>; gone: Map<number, Gone>; passed: Applied[];
  /** The writes that stamped a position, by position: a row is tied to its write by one lookup, not by a scan of every write (`rowIsOwned`). */
  byPos: Map<number, Write[]>;
  forgotten: number; highest: number; top: number; blocked: number;
  /**
   * The highest position of a write this ledger dropped before `appliedPos` settled it ({@link forgetUnsettled}). Such a write can no longer be
   * judged, and a later write may have taken a record of it: the batch that finds no row at its position says so only for a write the ledger
   * keeps. So a batch that reads any position at or below `lossy` blocks every verdict until `appliedPos` passes what was stamped by then:
   * a write that took the record is stamped before the batch read, and applied once `appliedPos` is there, which supersedes the missing row.
   */
  lossy: number;
  /**
   * The counters this ledger can judge (S13h fix 9, review 9 F3; fix 10). `ownFirst` is the counter a barrier command read with no row above
   * `appliedPos` ({@link noteQuiet}: the index whole), and every commit of this process since is noted ({@link noteOwnCommit}). A write counter
   * is raised by exactly one per commit, so `ownFirst` to `ownTop` are all this process's when no gap was seen, and `foreign` says one was:
   * another process applied (or a counter moved that this ledger was never told of). `ownBuild`: the build those counters belong to. All
   * `null` / false until a quiet read: a restart, a replaced index and another build start again.
   */
  ownFirst: number | null; ownTop: number | null; ownBuild: string | null; foreign: boolean;
  /** The counters of this process's last own commits of build `recentBuild` ({@link noteOwnCommit}), range or none: what a range that starts now takes in ({@link noteQuiet}). */
  recent: number[]; recentBuild: string | null;
}

/**
 * The key of an applied position: its part AND its position, as the rows the barrier names are tied (`passes`). A record row and a
 * tombstone (whose `_id` is its record's) of two processes' clocks may stand at one position; keyed by position alone, the tombstone of a
 * record this process applied at that position was taken for the apply (fourth review, finding 2). The one place that spells it.
 */
const appliedKey = (part: string, pos: number): string => `${part}\u0000${pos}`;

let followed = false;
/** The ledger's step: raised at every landing and release, so a command's start is ordered against both. */
let step = 0;
let applies = 0;
const spaces = new Map<string, SpaceLedger>();
/** The steps of the barrier commands in flight: a write released after the oldest of them is kept until it ends. */
const open = new Map<number, number>();
let marks = 0;

function ledgerOf(spaceId: string): SpaceLedger {
  let l = spaces.get(spaceId);
  if (l === undefined) {
    l = { writes: new Set(), applied: new Map(), atPos: new Map(), gone: new Map(), passed: [], byPos: new Map(), forgotten: 0, highest: 0, top: 0, blocked: 0, lossy: 0,
      ownFirst: null, ownTop: null, ownBuild: null, foreign: false, recent: [], recentBuild: null };
    spaces.set(spaceId, l);
  }
  return l;
}

/** Forget write `w`: out of the set and out of the position index. The one place that removes a write, so the two never disagree. */
function removeWrite(l: SpaceLedger, w: Write): void {
  l.writes.delete(w);
  for (const [first, count] of w.ranges) {
    for (let p = first; p < first + count; p++) {
      const at = l.byPos.get(p);
      if (at === undefined) continue;
      const rest = at.filter(x => x !== w);
      if (rest.length === 0) l.byPos.delete(p); else l.byPos.set(p, rest);
    }
  }
}

/**
 * Record a commit of THIS process to the space's index at `committed.counter` of its build: the follower's apply (`ended`) and any other
 * write of the state this process makes that raises the counter (`setBuiltStatus`, through {@link countedByThisProcess}). Each commit raises the
 * counter by one, so a counter that is not the one after the last own commit says another writer raised it: another process applied, and this
 * ledger was never told which rows. A counter of another build starts the record again. The one place that decides what is "own".
 */
function noteOwnCommit(l: SpaceLedger, committed: { counter: number; buildId: string }): void {
  // Every commit noted is kept a little while, range or none (S13h fix 11, review 10 F2): a read's state may be older than commits noted before
  // its verdict, and the range it starts must take them in ({@link noteQuiet}), or the next commit looks like a gap.
  if (l.recentBuild !== committed.buildId) { l.recent.length = 0; l.recentBuild = committed.buildId; }
  l.recent.push(committed.counter);
  if (l.recent.length > RECENT_COMMITS_MAX) l.recent.shift();
  // No baseline yet (S13h fix 10): a commit of this process starts no range. The index it commits to may hold applies of the process that ended
  // before this one began, of writes this ledger never heard of (acknowledged ones included), and the batch of this commit read only part of
  // what stood. Only a read that saw nothing above `appliedPos` says the index whole ({@link noteQuiet}).
  if (l.ownTop === null) return;
  // Another build starts the record again, and needs its own baseline.
  if (l.ownBuild !== committed.buildId) { l.ownBuild = null; l.ownFirst = null; l.ownTop = null; l.foreign = false; return; }
  // A counter the baseline read already stood at (the read came between the commit and this notice): known.
  if (committed.counter <= l.ownTop) return;
  if (committed.counter !== l.ownTop + 1) l.foreign = true;
  l.ownTop = committed.counter;
}

/**
 * A barrier command read the state and found no row above `appliedPos` (S13h fix 10): every row of the space stands at or below it and was
 * applied whole (`follow.ts` R1), so the index at the counter `read` names is the records' own, whatever process wrote it and whatever this
 * ledger never heard of. That counter starts this process's own range: a restart, a replaced index or another build. From it each commit
 * this process notes is the next counter or a gap ({@link noteOwnCommit}), and a gap is another writer. Nothing else starts a range: a ledger
 * that never saw the space quiet cannot tell what the index holds from what its own applies put there.
 *
 * S13h fix 11 (review 10): the same read starts the range AGAIN when the range is lost, and the loss is never for good.
 *  - **`foreign`** (F1): a gap is no more than a counter this ledger was not told of: another process applied, or an own commit landed and was
 *    never noted (`applyInTransaction` calls `inBoundedTransaction` with no `landed` option, so a commit that failed and may have landed is thrown
 *    as it came and `mark.ended` never runs, `store.ts`). Verdicts with a row refuse until a read finds the space quiet; the read that does is
 *    whole whatever the gap was, so the range starts from it. Before, only a rebuild or a restart cleared `foreign`, and one transient error
 *    left the space on the strict path for the life of the process.
 *  - **A counter above the range's top** (F1): a quiet read at a counter nothing noted reached is the same case, whether or not a gap was seen.
 *  - **Commits noted before the verdict** (F2): the state may be older than commits noted before this verdict ({@link noteOwnCommit} keeps the last
 *    ones). Those above the read's counter, in order, are replayed into the new range: an unbroken chain is own, a break is a gap.
 */
function noteQuiet(l: SpaceLedger, read: { writes: number; buildId: string }): void {
  const running = l.ownTop !== null && l.ownBuild === read.buildId && !l.foreign;
  if (running && read.writes <= l.ownTop!) return;
  l.ownBuild = read.buildId; l.ownFirst = read.writes; l.ownTop = read.writes; l.foreign = false;
  if (l.recentBuild !== read.buildId) return;
  for (const counter of [...l.recent].sort((a, b) => a - b)) {
    if (counter <= l.ownTop) continue;
    if (counter !== l.ownTop + 1) l.foreign = true;
    l.ownTop = counter;
  }
}

/**
 * Tell the ledger of a commit this process made to `spaceId`'s index that applied no row of a write (a status write that raised the counter):
 * without it the counter looks raised by another process. Called where such a write commits.
 */
export function countedByThisProcess(spaceId: string, committed: { counter: number; buildId: string }): void {
  noteOwnCommit(ledgerOf(spaceId), committed);
}

/** Enter `a` by its part and position, and by its position. */
function putApplied(l: SpaceLedger, a: Applied): void {
  l.applied.set(appliedKey(a.part, a.pos), a);
  const at = l.atPos.get(a.pos);
  if (at === undefined) l.atPos.set(a.pos, [a]); else at.push(a);
}

/** Forget `a`. */
function dropApplied(l: SpaceLedger, a: Applied): void {
  l.applied.delete(appliedKey(a.part, a.pos));
  const at = l.atPos.get(a.pos);
  if (at === undefined) return;
  const rest = at.filter(x => x !== a);
  if (rest.length === 0) l.atPos.delete(a.pos); else l.atPos.set(a.pos, rest);
}

/** Forget every applied position at or below `upTo`. */
function dropAppliedUpTo(l: SpaceLedger, upTo: number): void {
  for (const a of [...l.applied.values()]) if (a.pos <= upTo) dropApplied(l, a);
}

/** How many writes `spaceId`'s ledger holds now (released ones nobody can still count included): what the leak specs and a diagnosis read. */
export const heldWrites = (spaceId: string): number => spaces.get(spaceId)?.writes.size ?? 0;

const oldestOpen = (): number | undefined => (open.size === 0 ? undefined : Math.min(...open.values()));

/** Whether every position of `w` is settled: at or below the highest `appliedPos` this ledger heard, and no row found missing that `appliedPos` has not passed. */
const settled = (l: SpaceLedger, w: Write): boolean => w.ranges.every(([first, count]) => {
  if (first + count - 1 > l.top) return false;
  for (let p = first; p < first + count; p++) if (l.gone.get(p)?.passedAt === null) return false;
  return true;
});

/**
 * Stamp the ledger step on every write that is settled now and was not stamped: a command's state may be older than this ledger's `top`, and
 * it then judges a write by the index it read (an apply that ended after the command read W is not in it), so a write counts as settled only
 * for the commands that started after this step. Called where `top` or `gone` changes, and where a write is released.
 */
function markSettled(l: SpaceLedger): void {
  for (const w of l.writes) if (w.settledAt === null && settled(l, w)) w.settledAt = ++step;
}

/**
 * Forget the applied positions, and the positions found missing, that `appliedPos` passed before the oldest command still open started: no
 * command is left whose state predates the pass, so the position is held by `appliedPos` alone from now on.
 */
function sweepPassed(l: SpaceLedger, oldest: number | undefined): void {
  let done = 0;
  while (done < l.passed.length && (oldest === undefined || l.passed[done]!.passedAt! <= oldest)) {
    const a = l.passed[done++]!;
    if (l.applied.get(appliedKey(a.part, a.pos)) === a) dropApplied(l, a);
  }
  if (done > 0) l.passed.splice(0, done);
  for (const [pos, g] of l.gone) if (g.passedAt !== null && (oldest === undefined || g.passedAt <= oldest)) l.gone.delete(pos);
}

/**
 * Drop the released writes no command in flight can still count as unacknowledged, and that need no verdict: one that never landed (it
 * aborted: no row of it stands) or whose positions are all settled. A released write that is not settled is judged by every verdict, as an
 * acknowledged write whose rows an apply left above `appliedPos`, or one whose row was found missing. Past {@link WRITES_KEPT_MAX} the oldest
 * are dropped as well, and the strict path decides until `appliedPos` passes what was stamped.
 */
function dropReleased(l: SpaceLedger): void {
  const oldest = oldestOpen();
  sweepPassed(l, oldest);
  // No apply of this process moved `appliedPos` in the space since the last replace (`top` is 0): its follower never applies (RDF off, an index
  // with no build yet or a stale one: `follow.ts` returns before any apply), so nothing will ever settle a write, and keeping them is a leak
  // every barrier command of every space scans (S13h fix 9, review 9 F1). A released write is dropped and every verdict is the strict path
  // until `appliedPos` passes what was stamped, the safe path the cap below takes too. (A status write of this process that raised the counter,
  // `countedByThisProcess`, is no apply.)
  const idle = l.top === 0;
  for (const w of l.writes) {
    if (w.released === null || (oldest !== undefined && w.released > oldest)) continue;
    if (w.landed === null) { removeWrite(l, w); continue; }
    if (idle) { forgetUnsettled(l, w); continue; }
    // Settled for a command only when `appliedPos` passed it BEFORE that command started (`markSettled`).
    if (w.settledAt !== null && (oldest === undefined || w.settledAt <= oldest)) removeWrite(l, w);
  }
  if (l.writes.size <= WRITES_KEPT_MAX) return;
  for (const w of l.writes) {
    if (l.writes.size <= WRITES_KEPT_MAX) break;
    if (w.released !== null && (oldest === undefined || w.released <= oldest)) forgetUnsettled(l, w);
  }
}

/**
 * Drop released write `w` that `appliedPos` has not settled: nothing is left to judge it by, so every verdict is the strict path until
 * `appliedPos` passes what was stamped, and a later batch over its positions blocks again (`lossy`). The one place that forgets a write
 * unjudged (the idle space and the cap), so neither can drop the second part.
 */
function forgetUnsettled(l: SpaceLedger, w: Write): void {
  for (const [first, count] of w.ranges) l.lossy = Math.max(l.lossy, first + count - 1);
  l.blocked = Math.max(l.blocked, l.highest);
  removeWrite(l, w);
}

const HOOK: StampedHook = {
  opened(spaceId: string): WriteInFlight {
    const l = ledgerOf(spaceId);
    const w: Write = { ranges: [], landed: null, released: null, settledAt: null };
    l.writes.add(w);
    return {
      add(first, count, atSeq, ids) {
        w.ranges.push([first, count, atSeq, ids]);
        l.highest = Math.max(l.highest, first + count - 1);
        for (let p = first; p < first + count; p++) { const at = l.byPos.get(p); if (at === undefined) l.byPos.set(p, [w]); else at.push(w); }
      },
      landed() { if (w.landed === null) w.landed = ++step; },
      release() { if (w.released === null) { markSettled(l); w.released = ++step; dropReleased(l); } },
    };
  },
};

/**
 * Keep the ledger for the records stream: every write it stamps from now on is entered, and the barrier may pass rows by it. Called once by
 * the application's follower registration (`follow.ts` `followRecordWrites`); a process that never calls it passes nothing.
 */
export function followInFlightWrites(): void {
  onStamped(recordPositions, HOOK);
  followed = true;
}

// A replaced or stale index: what its applies held says nothing about the next one, so every position stamped so far is unknown.
onTripleIndexReplaced((spaceId) => {
  const l = spaces.get(spaceId);
  if (l === undefined) return;
  l.applied.clear();
  l.atPos.clear();
  l.gone.clear();
  l.passed.length = 0;
  l.top = 0;
  l.lossy = 0;
  l.ownFirst = null; l.ownTop = null; l.ownBuild = null; l.foreign = false; l.recent.length = 0; l.recentBuild = null;
  for (const w of l.writes) w.settledAt = null;
  l.forgotten = Math.max(l.forgotten, l.highest);
});

/**
 * Mark every position stamped so far, and every one up to `upTo`, unknown for `spaceId`: the follower applied (or is about to apply) a change
 * the barrier cannot name by a position and a part (a change that names no part, a removal with no tombstone standing), so no write stamped so
 * far may pass as "none of it in the index" or "all of it". The one place that does it.
 */
export function stampedSoFarIsUnknown(spaceId: string, upTo = 0): void {
  const l = ledgerOf(spaceId);
  l.forgotten = Math.max(l.forgotten, l.highest, upTo);
  dropAppliedUpTo(l, l.forgotten);
}

/**
 * One apply of the follower, marked before its transaction: {@link ApplyMark.ended} with the counter it committed at and the build that
 * counter belongs to, or `null` when it wrote nothing.
 */
export interface ApplyMark { ended(committed: { counter: number; buildId: string } | null, appliedPos: number): void }

/**
 * The positions a batch covers: those above `after` and at most `upTo` (the `appliedPos` it moves to). Every row at those positions was read
 * by the batch, so a position of a write that no change names is one the batch found no row at: a later write moved the row, or the write
 * never committed.
 */
export interface BatchRange { readonly after: number; readonly upTo: number }

/**
 * Mark `changes` (each record applied, at its position in its part: the record collection or the tombstones it was read from) as being applied to `spaceId`'s index now, before the transaction that applies them
 * starts (`store.ts`). A mark never ended (the transaction threw, so it may or may not have committed) leaves them running; the next apply
 * to mark the same position finds that and keeps it unknown for good (`lost`), until `appliedPos` passes it: an apply that never ended may
 * hold a part of a write that the next one does not make whole, so no later apply may take its place.
 *
 * `covers` is the range of positions the batch read every row of (`BatchRange`). A position of a write of this ledger in it that no change
 * names (by position and record) is one the batch found no row at. When the batch applies that record at another position (the row moved),
 * the position is entered here as applied by this batch, so it is held once the batch commits; otherwise the record's row is not in this batch
 * and the position is `gone` until `appliedPos` passes what was stamped so far. A caller that gives none says nothing of missing rows.
 */
export function applyingPositions(spaceId: string, changes: ReadonlyArray<{ pos: number; id: string; part: string }>, covers?: BatchRange): ApplyMark {
  const l = ledgerOf(spaceId);
  const id = ++applies;
  // The types require a part. A change from JavaScript that names none is applied at a position the barrier cannot name: dropping it would let
  // the write it belongs to read as "none of it in the index" (fifth review, finding 2), so everything stamped so far, and its position, is unknown.
  let partless = -1;
  for (const c of changes) if (typeof c.part !== 'string') partless = Math.max(partless, c.pos);
  if (partless >= 0) stampedSoFarIsUnknown(spaceId, partless);
  // A batch over positions of a write forgotten unjudged may leave its record missing with nothing to say so (`lossy`): nothing passes until
  // `appliedPos` passes what is stamped now.
  if (covers !== undefined && covers.after < l.lossy) l.blocked = Math.max(l.blocked, l.highest);
  const named = changes.filter(c => typeof c.part === 'string');
  const mine = [...named, ...noRowChanges(l, named, covers)].filter(c => c.pos > Math.max(l.forgotten, l.top));
  for (const { pos, part, id: record } of mine) {
    const a = l.applied.get(appliedKey(part, pos));
    if (a === undefined) putApplied(l, { part, pos, counter: null, buildId: null, id: record, by: null, running: id, lost: false, passedAt: null });
    else if (a.running !== null) a.lost = true;
    else {
      a.running = id;
      // Another record at this position (another process's row): the counter and build kept are the old record's, and say nothing of this one.
      if (a.id !== record) { a.id = record; a.counter = null; a.buildId = null; a.by = null; }
    }
  }
  return {
    ended(committed, appliedPos) {
      for (const { pos, part } of mine) {
        const a = l.applied.get(appliedKey(part, pos));
        if (a === undefined || a.running !== id) continue;
        a.running = null;
        // The first counter of a build is the one the position is in the index from; another build starts it again (another record did at the mark).
        if (committed !== null && (a.counter === null || a.buildId !== committed.buildId)) {
          a.counter = committed.counter; a.buildId = committed.buildId; a.by = id;
        }
        if (a.counter === null && !a.lost) dropApplied(l, a);
      }
      const counter = committed?.counter ?? null;
      if (committed === null || counter === null) return;
      noteOwnCommit(l, committed);
      // At or below `appliedPos` every row is applied (`follow.ts` R1): the ledger forgets those entries, and a position at or below it is held.
      if (appliedPos > l.top) {
        l.top = appliedPos;
        // Not forgotten yet: a command that read its state before this one judges those positions by the index it read (`sweepPassed`).
        const passedAt = ++step;
        for (const a of l.applied.values()) if (a.pos <= appliedPos && a.passedAt === null) { a.passedAt = passedAt; l.passed.push(a); }
        for (const g of l.gone.values()) if (g.at <= appliedPos && g.passedAt === null) g.passedAt = passedAt;
        markSettled(l);
        dropReleased(l);
      }
      if (l.applied.size > APPLIED_KEPT_MAX) {
        for (const a of l.applied.values()) if (a.pos > l.forgotten) l.forgotten = a.pos;
        l.applied.clear();
        l.atPos.clear();
        l.passed.length = 0;
      }
    },
  };
}

/**
 * The positions of the writes this ledger keeps, inside `covers`, that no change of `named` is at (a change of that record at that position):
 * the batch read every row of that range and found none there. Where the batch applied the record at another position they come back as
 * changes of part `moved` (applied with the batch); the others are marked `gone` (nothing of them is in the index until `appliedPos` passes what
 * was stamped). The one place that decides a missing row.
 */
function noRowChanges(l: SpaceLedger, named: ReadonlyArray<{ pos: number; id: string }>, covers: BatchRange | undefined): Array<{ pos: number; id: string; part: string }> {
  if (covers === undefined || covers.upTo <= covers.after) return [];
  const at = new Set(named.map(c => `${c.pos}\u0000${c.id}`));
  const positions = new Set(named.map(c => c.pos));
  const records = new Set(named.map(c => c.id));
  const moved: Array<{ pos: number; id: string; part: string }> = [];
  for (const w of l.writes) {
    for (const [first, count, , ids] of w.ranges) {
      for (let i = 0; i < count; i++) {
        const pos = first + i;
        if (pos <= covers.after || pos > covers.upTo) continue;
        const record = ids?.[i];
        if (record === undefined ? positions.has(pos) : at.has(`${pos}\u0000${record}`)) continue;
        if (record !== undefined && records.has(record)) moved.push({ pos, id: record, part: 'moved' });
        else l.gone.set(pos, { at: Math.max(l.gone.get(pos)?.at ?? 0, l.highest), passedAt: null });
      }
    }
  }
  return moved;
}

/**
 * What a barrier command read above `appliedPos`: every position it saw there (all of them: a part with more rows is never handed here), the
 * rows named at those positions afterwards (a row may have moved or gone between the command and the naming), W, and the build the state
 * row named in the same command (a counter is only a counter of its own build).
 */
export interface RowsAbove { appliedPos: number; writes: number; buildId: string; positions: readonly PositionAbove[]; rows: readonly RowAbove[] }

/**
 * Run the barrier `command`, then judge the rows above `appliedPos` it read (`rowsOf`: `null` when the strict path must decide) against the
 * ledger as it stands AFTER the command returned (the module docblock). Answers the command's result and whether every row passes.
 */
export async function judgedAbove<R>(spaceId: string, command: () => Promise<R>, rowsOf: (read: R) => RowsAbove | null): Promise<{ read: R; passed: boolean }> {
  const mark = ++marks;
  open.set(mark, step);
  // Asked before the command reads anything: a write stamped before this ledger followed can only end, never begin, so a count of none now is none for good.
  const unhooked = unhookedWritesOpen(recordPositions, spaceId) > 0;
  try {
    const read = await command();
    const rows = rowsOf(read);
    return { read, passed: rows !== null && passes(spaceId, open.get(mark)!, rows, unhooked) };
  } finally {
    open.delete(mark);
    // The commands in flight are every space's, so a write of ANOTHER space released while this command was open was kept for it: every
    // ledger is cleaned here, or a quiet space keeps its writes for the life of the process.
    for (const l of spaces.values()) dropReleased(l);
  }
}

/**
 * Forget the ledger of a deleted space: its writes and applied positions mean nothing to a space created later under the id, and a deleted
 * space has no release or barrier of its own to clean them. Called where the space's other per-space state is forgotten (`lifecycle.ts`).
 */
export function forgetInFlightLedger(spaceId: string): void {
  spaces.delete(spaceId);
}

/**
 * Whether `row` is a row of write `w`: its position is in a block of `w` AND it states the version AND the record id `w` stamped for that
 * position. A row of another process can fall on a position of this process's block, and carry the version an arrival states (the issuer's,
 * `sync/record-position-stream.ts`), but not the record: it is then no part of `w`, and the query must read it. A row the writer did not
 * say the version or the id of is tied to no write. The one place that decides it.
 */
const ownedBy = (w: Write, row: RowAbove): boolean =>
  w.ranges.some(([first, count, atSeq, ids]) => row.pos >= first && row.pos < first + count
    && atSeq !== undefined && atSeq[row.pos - first] === row.at && ids !== undefined && ids[row.pos - first] === row.id);

/** What the command read: W, the build, and where `appliedPos` stood, all from one command. */
interface Read { appliedPos: number; writes: number; buildId: string }

/**
 * Whether the index at W is one this ledger knows the history of (S13h fix 9, review 9 F3: a second process following the same space, which
 * `follow.ts` allows by turns, applies rows this ledger is never told of, so a write of this process may be in the index in part where no
 * entry says so). It is when W is a counter between the one a quiet read started from ({@link noteQuiet}) and this process's last commit of
 * the build, and no counter between them was raised by another writer ({@link noteOwnCommit}); a counter above the last own commit may be
 * another process's (or an own commit not recorded yet), one below the first is a history this ledger has no part in. Otherwise the strict
 * path decides. The one place that says it.
 *
 * `foreign` holds until a quiet read says the index whole ({@link noteQuiet}, S13h fix 11): positions at or below `appliedPos` are taken as applied
 * whole, and a batch of another process that found no row at one (a later write moved it) tells this ledger nothing, so no verdict with a row is
 * trusted until a read finds nothing above `appliedPos`, or the index is replaced.
 */
function ownCountersCover(l: SpaceLedger, read: Read): boolean {
  return !l.foreign && l.ownTop !== null && l.ownFirst !== null && l.ownBuild === read.buildId && read.writes >= l.ownFirst && read.writes <= l.ownTop;
}

/** How a position of a write stands in the index at W: `by` is the apply that runs it. */
type Hold = { kind: 'held' } | { kind: 'not' } | { kind: 'unknown' } | { kind: 'running'; by: number };
const HELD: Hold = { kind: 'held' };
const NOT: Hold = { kind: 'not' };
const UNKNOWN: Hold = { kind: 'unknown' };

/**
 * How position `pos` (of the record `id` when the writer said it) stands in the index the command read. The one place that says it, so no
 * caller can judge a position by the rows read or the entries still standing alone.
 */
function holdOf(l: SpaceLedger, pos: number, id: string | undefined, read: Read): Hold {
  // A batch read every row up to its end and found none here: nothing of this position is in the index, whatever `appliedPos` says, until
  // `appliedPos` passes what had been stamped (the record's row then stands applied or moved again).
  // An earlier apply may have put the record in at this very position (a row read then, moved since): an entry that holds it outranks the miss.
  const gone = l.gone.get(pos);
  const missing = gone !== undefined && read.appliedPos < gone.at;
  let running: Hold | null = null;
  let unknown = false;
  for (const a of l.atPos.get(pos) ?? []) {
    if (id !== undefined && a.id !== id) continue;
    if (a.lost) { unknown = true; continue; }
    if (a.counter !== null) {
      if (a.buildId !== read.buildId) { unknown = true; continue; }
      if (a.counter <= read.writes) return HELD;
    }
    if (a.running !== null) running = { kind: 'running', by: a.running };
  }
  if (pos > read.appliedPos && pos <= l.forgotten) return UNKNOWN;
  if (!missing && pos <= read.appliedPos) return HELD;
  if (unknown) return UNKNOWN;
  return running ?? NOT;
}

/**
 * Whether write `w` may be in the answer the command read: an acknowledged write (released at or before the command started) needs every
 * position held; any other has all its positions held or none, or all running under one apply. A position that is unknown refuses.
 */
function writeMayPass(l: SpaceLedger, w: Write, since: number, read: Read): boolean {
  if (w.released !== null && w.landed === null) return true;
  const acknowledged = w.released !== null && w.released <= since;
  let held = 0;
  let not = 0;
  const running = new Set<number>();
  for (const [first, count, , ids] of w.ranges) {
    for (let i = 0; i < count; i++) {
      const hold = holdOf(l, first + i, ids?.[i], read);
      if (hold.kind === 'unknown') return false;
      if (acknowledged && hold.kind !== 'held') return false;
      if (hold.kind === 'held') held++; else if (hold.kind === 'not') not++; else running.add(hold.by);
    }
  }
  if (running.size === 0) return held === 0 || not === 0;
  return held === 0 && not === 0 && running.size === 1;
}

/**
 * Whether every row of `rows` passes, judged with the ledger now, for a command started at ledger step `since`. Every position the command
 * saw above `appliedPos` must have a row named IN THE PART it saw it in: a row that moved or went before it was named (its record was
 * updated or deleted) is a row nobody judged, and the verdict is not passed, though another part's row stands at the same position
 * (positions of two processes' clocks may collide). Then every write the ledger keeps is judged by every position of it
 * ({@link writeMayPass}), read or not. The one place that decides it, so no caller can drop it.
 */
function passes(spaceId: string, since: number, rows: RowsAbove, unhooked: boolean): boolean {
  if (rows.positions.length === 0) {
    // Nothing above `appliedPos`: nothing to judge, and the index at this counter is whole (`noteQuiet`), unless a write is open that the ledger
    // was never told of (S13h fix 11, startup): one stamped before the follower registered (the boot's services run before `createApp`), whose rows
    // may stand later and be taken by a write this ledger does know, leaving the index without a version nobody here heard of. Such a read passes
    // (it has nothing to judge) and starts no range.
    if (followed && !unhooked) noteQuiet(ledgerOf(spaceId), rows);
    return true;
  }
  const at = (p: PositionAbove): string => `${p.part}\u0000${p.pos}`;
  const named = new Set(rows.rows.map(at));
  if (!rows.positions.every(p => named.has(at(p)))) return false;
  if (!followed) return false;
  const l = spaces.get(spaceId);
  if (l === undefined) return false;
  const read: Read = { appliedPos: rows.appliedPos, writes: rows.writes, buildId: rows.buildId };
  if (read.appliedPos < l.blocked) return false;
  if (!ownCountersCover(l, read)) return false;
  for (const r of rows.rows) {
    // A row of a write not acknowledged when the command started (held now, or released after it started).
    if ((l.byPos.get(r.pos) ?? []).some(w => (w.released === null || w.released > since) && ownedBy(w, r))) continue;
    // Any other row passes only when this process applied that record at that position, at a counter at most W, of the build the state names now.
    const a = l.applied.get(appliedKey(r.part, r.pos));
    if (!(a !== undefined && !a.lost && a.counter !== null && a.counter <= read.writes && a.buildId === read.buildId && a.id === r.id)) return false;
  }
  for (const w of l.writes) if (!writeMayPass(l, w, since, read)) return false;
  return true;
}
