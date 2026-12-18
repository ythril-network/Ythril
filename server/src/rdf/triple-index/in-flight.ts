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
 *  - **Who wrote the index is named, not inferred** (S13h fix 12, replacing the counter ranges of fixes 9 to 11, which started only at a read that found
 *    nothing above `appliedPos`: a space with a write always in flight never makes one, and the star path was off for good after a restart, 0 of 104 draws
 *    at 20 writes a second). Every apply commit writes {@link INDEX_WRITER} beside the counter it raises (`store.ts`), and the barrier's state read returns
 *    it. `follow.ts` holds its lease for one run, not for ever, so a second process following the same database applies by turns, and a write of this
 *    process may stand in the index in part by its batch (review 9 F3). Nothing enforces one process per database (the deployment runs one replica,
 *    `kubernetes/manifests/ythril-deployment.yaml`), so the ledger falls back whenever it cannot tell:
 *      - a read whose state was last written by another process (an absent `by` included) passes no row, until `appliedPos` passes every position this
 *        ledger knew when it first saw that state ({@link noteForeign}): the other process may have applied a write of ours in part;
 *      - an own apply that finds another process the last writer says so the same way ({@link noteOwnCommit}), unless the ledger already saw that state;
 *      - a read whose writer is this process passes only at a counter its own applies are noted at or above, in the build they name: a counter above is
 *        a commit whose notice never ran, or has not yet. A commit that landed and was never noted costs nothing: the next noted commit is above it.
 *  - **What the process before it left is known by a position, not by a quiet read** (S13h fix 12; fix 10's reason: a restarted ledger has heard of no
 *    write the old process left, some acknowledged with rows the follower had not applied, so a record one of them changed that a write of this
 *    process then took shows as a row of that write alone, and the index that lacks the first write's version would pass: checker seeds 571 and 1477).
 *    The records stream hands the ledger, with each write it opens, the highest position its clock had handed out before (`clockBefore`): the end of
 *    everything this ledger never heard of, the old process's writes and those stamped before the hook was registered (`createApp` runs after the
 *    boot's services) alike. A write stamped while `appliedPos` was known to stand below it is blocked: no verdict passes until `appliedPos` passes
 *    that write ({@link SpaceLedger.blocked}), because it may have taken a record an unapplied old write changed. Under steady writes the follower
 *    passes `clockBefore` within one catch-up, so this guard is live where a quiet read is not.
 *  - **What a write replaced is known by where its row stood** (S13h fix 13, review 12 F1; the checker's seeds 1311, 5835, 7683, 10847 and 20627 at 40 000):
 *    `clockBefore` is this process's own clock, which knows no position another process stamped. In an overlap of two processes (a rolling restart) the old
 *    process acknowledges W0 on a record, no follower applies it, and a write of this process takes the record: its row stands alone above `appliedPos`, the
 *    index at W holds neither, and a verdict that passes the row lacks W0. Every row that names its record says where the row it replaced stood (`previous`,
 *    read with the version: `util/version-stamp.ts`): a position above what this ledger knows applied (`top`, `reached`) that is no position of a write it
 *    keeps, or one the writer did not say, blocks every verdict until `appliedPos` passes the write ({@link tookAnUnknownWrite}). A row that names no
 *    record is never passed. Writers that do not say are blocked, never passed, so a writer that forgets costs speed and never an answer.
 *  - **A position is known by the write that put its row there, and a word is said only by a writer that read it with its write** (S13h fix 14, review 13 F1, F2, F3):
 *    `previous` counts as the position of a write this ledger keeps only when that write names the record at that position ({@link keepsRowAt}): two processes' clocks hand
 *    out the same microseconds, so the other process's row may stand at a position inside a block this process keeps, and a match on the position alone passed a verdict
 *    over a row whose predecessor the index lacks. A writer that read `previous` outside the transaction or the compare-and-swap that replaces the row (a session-less
 *    delete, the additions of a session-less link reconcile) says nothing, as the other process may have replaced the row meanwhile; one that reads it with its own
 *    write says it: the update path (`writeAtReadVersion`, filtered by the version the stamp read), a commit's converge (the same filter) and an insert (`null`). A
 *    removal's transaction reads it inside itself, before the delete takes the row (`previousPositions`).
 *  - **An index another process swapped in is seen by its build** (S13h fix 13, review 12 F2; seed 0 and 2 302 more at 40 000): `onTripleIndexReplaced` runs only
 *    in the process that swaps, so `top`, the applied positions and the writes dropped as settled all described the old index, and a write of this process that
 *    was settled there is missing from the new one while its record may be taken by a later write. A read or an own commit that names another build at a
 *    higher counter (the counter carries on across a swap) forgets them as the process's own swap does ({@link seeBuild}); a lower counter is a command that
 *    read the old build and says nothing.
 */
import { onStamped, type StampedHook, type WriteInFlight } from '../../util/position-clock.js';
import { INDEX_WRITER } from './writer-id.js';

export { INDEX_WRITER };
import { recordPositions } from '../../sync/record-position-stream.js';
import { onTripleIndexReplaced } from './index-replaced.js';

/** The most applied positions the ledger keeps for one space; past it, it forgets them all and answers unknown at or below them. */
export const APPLIED_KEPT_MAX = 100_000;
/** The most writes the ledger keeps for one space; past it, the oldest released ones are forgotten and the strict path decides until `appliedPos` passes what was stamped. */
export const WRITES_KEPT_MAX = 50_000;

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
   * The highest counter of this process's own commits ({@link noteOwnCommit}), and the build it belongs to (`null` until one is noted: a restart and
   * a replaced index start again). A verdict whose state this process wrote passes only at a counter at or below it ({@link passes}).
   */
  noted: number | null; notedBuild: string | null;
  /** The last state another process wrote that this ledger saw ({@link noteForeign}); an apply of this process over that very state raises no new block. */
  foreignSeen: { by: string | undefined; counter: number; buildId: string } | null;
  /**
   * `clockBefore` of the first write this ledger heard of (S13h fix 12: the end of what it never heard of), or `null` before one; `reached` is the
   * highest `appliedPos` it saw (an apply of this process, a barrier read of a command that started after the last replace); a write stamped while
   * `reached` is below `bootHigh` blocks every verdict until `appliedPos` passes it.
   */
  bootHigh: number | null; reached: number;
  /** The ledger step of the last replaced index: a command that started before it says nothing of the new one. */
  replacedAt: number;
  /**
   * The build the last read or own commit this ledger saw belongs to, and the highest counter seen of it (S13h fix 13, review 12 F2); `null` before one, and
   * after this process replaced the index itself. A state that names another build with a higher counter is an index another process swapped in
   * ({@link seeBuild}).
   */
  build: { id: string; counter: number } | null;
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
      noted: null, notedBuild: null, foreignSeen: null, bootHigh: null, reached: 0, replacedAt: 0, build: null };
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
 * write of the state this process makes that raises the counter (`setBuiltStatus`, through {@link countedByThisProcess}). The highest counter
 * noted is the one a verdict of this process's own state may stand at ({@link passes}); a commit that landed and was never noted leaves a counter
 * below the next one noted, so it costs nothing. A counter of another build starts the record again. The one place that decides what is "own".
 *
 * `committed.before`, given by an apply (`ended`): who wrote the state the commit found, and at which counter. Another writer, an absent one
 * included, is another process applying between this one's runs: it may have applied a write of this ledger in part, so every position stamped so
 * far is blocked until `appliedPos` passes it ({@link noteForeign}), unless this ledger saw that very state at a read and blocked then.
 */
function noteOwnCommit(l: SpaceLedger, committed: { counter: number; buildId: string; before?: { by: string | undefined; counter: number } }): void {
  if (l.notedBuild !== committed.buildId || l.noted === null) { l.notedBuild = committed.buildId; l.noted = committed.counter; } else l.noted = Math.max(l.noted, committed.counter);
  // No `before`: a commit that applied no row of a write (a status write) names no writer, and the state's writer stays what it was.
  if (committed.before !== undefined && committed.before.by !== INDEX_WRITER) noteForeign(l, committed.before.by, committed.before.counter, committed.buildId);
}

/**
 * The state of build `buildId` at `counter` was last written by `by`, another process than this one (a barrier read saw it, or an own apply found it):
 * that process may have applied a write of this ledger in part (its cap knows none of this process's holds), so every position stamped so far is
 * blocked until `appliedPos` passes it. Once per such state: the writes stamped after the first sight were stamped after that apply, and a read or an
 * apply that finds the state again blocks nothing new. The one place that decides it.
 */
function noteForeign(l: SpaceLedger, by: string | undefined, counter: number, buildId: string): void {
  const seen = l.foreignSeen;
  if (seen !== null && seen.by === by && seen.counter === counter && seen.buildId === buildId) return;
  l.foreignSeen = { by, counter, buildId };
  l.blocked = Math.max(l.blocked, l.highest);
}

/**
 * Tell the ledger of a commit this process made to `spaceId`'s index that applied no row of a write (a status write that raised the counter):
 * without it the counter looks raised by a commit this ledger was never told of. Called where such a write commits.
 */
export function countedByThisProcess(spaceId: string, committed: { counter: number; buildId: string }): void {
  const l = ledgerOf(spaceId);
  seeBuild(l, committed.buildId, committed.counter);
  noteOwnCommit(l, committed);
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

/**
 * Whether a write of `count` rows may have replaced the row of a write this ledger never heard of (S13h fix 13, review 12 F1: the old process of a rolling
 * restart acknowledged W0 on a record, no follower applied it, and a write of this process took the record: its row stands alone above `appliedPos`, the
 * index at W holds neither, and a verdict that passes the row alone lacks W0). Rows that name their record (`ids`) say where the row they replaced stood
 * (`previous`): a position at or below what this ledger knows applied, or one of its own writes, or none (an insert), is no hazard. A position above
 * both that is no position of a write the ledger keeps, or a row that does not say, may be: the verdicts stop until `appliedPos` passes the write. A row
 * that names no record is never passed by a verdict (`passes`: it is tied to no write), so it needs no word here. The one place that decides it.
 */
function tookAnUnknownWrite(l: SpaceLedger, count: number, ids: ReadonlyArray<string | undefined> | undefined, previous: ReadonlyArray<number | null | undefined> | undefined): boolean {
  if (ids === undefined) return false;
  const known = Math.max(l.top, l.reached);
  for (let i = 0; i < count; i++) {
    if (ids[i] === undefined) continue;
    const at = previous?.[i];
    if (at === undefined) return true;
    if (at !== null && at > known && !keepsRowAt(l, at, ids[i]!)) return true;
  }
  return false;
}

/**
 * Whether a write this ledger keeps stamped position `pos` for the record `id` (S13h fix 14, review 13 F2). A position is known by the write that put its row there, so it
 * counts only when that write names the record: the clocks of two processes hand out the same microseconds, and a position of the other process that falls inside a block
 * this process keeps is no position of ours. The one place that decides it.
 */
function keepsRowAt(l: SpaceLedger, pos: number, id: string): boolean {
  return (l.byPos.get(pos) ?? []).some(w => w.ranges.some(([first, count, , ids]) => pos >= first && pos < first + count && ids !== undefined && ids[pos - first] === id));
}

/**
 * Forget what the ledger holds of an index it saw: the follower's applies, the rows found missing, the counters (S13h fix 12; fix 13 shares it between the
 * index this process replaced and one another process swapped in). The new index holds none of what was applied to the old one: everything stamped so far is
 * what it never heard of, and the follower is not known to stand above it, so a write stamped from now on is blocked until `appliedPos` passes it.
 */
function forgetTheIndex(l: SpaceLedger): void {
  l.applied.clear();
  l.atPos.clear();
  l.gone.clear();
  l.passed.length = 0;
  l.top = 0;
  l.lossy = 0;
  l.noted = null; l.notedBuild = null; l.foreignSeen = null;
  l.bootHigh = Math.max(l.bootHigh ?? 0, l.highest); l.reached = 0; l.replacedAt = ++step;
  for (const w of l.writes) w.settledAt = null;
  l.forgotten = Math.max(l.forgotten, l.highest);
}

/**
 * A read or an own commit says that the index is build `buildId` at `counter`. A build other than the last this ledger saw, at a higher counter (the counter
 * carries on across a swap), is an index another process swapped in: `onTripleIndexReplaced` runs only in the process that swaps (review 12 F2), so the
 * ledger's `top`, its applied positions and the writes it dropped as settled all belong to the old index, and a write of this process that was settled there
 * may be missing from the new one. It forgets them as for its own swap. A lower counter is a command that read the old build before the swap: no news. The one
 * place that decides it.
 */
function seeBuild(l: SpaceLedger, buildId: string, counter: number): void {
  const seen = l.build;
  if (seen === null) { l.build = { id: buildId, counter }; return; }
  if (seen.id === buildId) { seen.counter = Math.max(seen.counter, counter); return; }
  if (counter <= seen.counter) return;
  forgetTheIndex(l);
  l.build = { id: buildId, counter };
}

const HOOK: StampedHook = {
  opened(spaceId: string, clockBefore: number): WriteInFlight {
    const l = ledgerOf(spaceId);
    const w: Write = { ranges: [], landed: null, released: null, settledAt: null };
    l.writes.add(w);
    // The first write this ledger hears of fixes the end of what it never heard of (S13h fix 12): see the module docblock.
    l.bootHigh ??= clockBefore;
    return {
      add(first, count, atSeq, ids, previous) {
        w.ranges.push([first, count, atSeq, ids]);
        l.highest = Math.max(l.highest, first + count - 1);
        // Stamped while the follower was not known to stand at or above everything this ledger never heard of: the write may have taken a record an
        // unapplied write of that part changed (the index would then lack the old version), so no verdict passes until `appliedPos` passes it.
        if (Math.max(l.top, l.reached) < l.bootHigh!) l.blocked = Math.max(l.blocked, first + count - 1);
        else if (tookAnUnknownWrite(l, count, ids, previous)) l.blocked = Math.max(l.blocked, first + count - 1);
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
  forgetTheIndex(l);
  // The build of the new index is told by the next read or commit, which then starts the record (no swap of another process in it).
  l.build = null;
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
export interface ApplyMark {
  /** `before`: who wrote the state the commit found and the counter it stood at (`TripleIndexState.by`); the apply of `store.ts` always gives it. */
  ended(committed: { counter: number; buildId: string; before?: { by: string | undefined; counter: number } } | null, appliedPos: number): void;
}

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
      // A commit to another build than this ledger saw is an index another process swapped in: forgotten before this apply's entries are written (they belong to it).
      if (committed !== null) seeBuild(l, committed.buildId, committed.counter);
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
export interface RowsAbove {
  appliedPos: number; writes: number; buildId: string;
  /** The process that last applied rows to the index or swapped it in (`TripleIndexState.by`), read in the same command; `undefined` when the state names none. */
  by: string | undefined;
  positions: readonly PositionAbove[]; rows: readonly RowAbove[];
}

/**
 * Run the barrier `command`, then judge the rows above `appliedPos` it read (`rowsOf`: `null` when the strict path must decide) against the
 * ledger as it stands AFTER the command returned (the module docblock). Answers the command's result and whether every row passes.
 */
export async function judgedAbove<R>(spaceId: string, command: () => Promise<R>, rowsOf: (read: R) => RowsAbove | null): Promise<{ read: R; passed: boolean }> {
  const mark = ++marks;
  open.set(mark, step);
  try {
    const read = await command();
    const rows = rowsOf(read);
    return { read, passed: rows !== null && passes(spaceId, open.get(mark)!, rows) };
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
 * Whether this process's own applies account for the state the command read (S13h fix 12; replaces the counter range of fixes 9 to 11): the state
 * was last written by another process, whose apply the ledger blocked at ({@link noteForeign}), or by this one at a counter at or below its last noted
 * commit of the build. A counter above is a commit whose notice has not run (its positions are running, but the state is not what the entries say)
 * or never will; the strict path decides until the next noted commit. The one place that says it.
 */
function ownApplyAccountsFor(l: SpaceLedger, rows: RowsAbove): boolean {
  if (rows.by !== INDEX_WRITER) return true;
  return l.noted !== null && l.notedBuild === rows.buildId && rows.writes <= l.noted;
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
 * What a barrier read tells the ledger whether or not a row stands above `appliedPos`: where the follower stands (a command that started before the
 * last replaced index says nothing of the new one), and, when another process last wrote the state, that process's apply ({@link noteForeign}).
 */
function observe(l: SpaceLedger, since: number, rows: RowsAbove): void {
  // A command that started before the last replaced index says nothing of the new one; one that started after it names the build the state is now.
  if (since >= l.replacedAt) { seeBuild(l, rows.buildId, rows.writes); l.reached = Math.max(l.reached, rows.appliedPos); }
  if (rows.by !== INDEX_WRITER) noteForeign(l, rows.by, rows.writes, rows.buildId);
}

/**
 * Whether every row of `rows` passes, judged with the ledger now, for a command started at ledger step `since`. Every position the command
 * saw above `appliedPos` must have a row named IN THE PART it saw it in: a row that moved or went before it was named (its record was
 * updated or deleted) is a row nobody judged, and the verdict is not passed, though another part's row stands at the same position
 * (positions of two processes' clocks may collide). Then every write the ledger keeps is judged by every position of it
 * ({@link writeMayPass}), read or not. The one place that decides it, so no caller can drop it.
 */
function passes(spaceId: string, since: number, rows: RowsAbove): boolean {
  // What every read says, with a row above or none: where `appliedPos` stands, and who wrote the state (S13h fix 12).
  if (followed) observe(ledgerOf(spaceId), since, rows);
  // Nothing above `appliedPos`: nothing to judge, and the read passes.
  if (rows.positions.length === 0) return true;
  const at = (p: PositionAbove): string => `${p.part}\u0000${p.pos}`;
  const named = new Set(rows.rows.map(at));
  if (!rows.positions.every(p => named.has(at(p)))) return false;
  if (!followed) return false;
  const l = spaces.get(spaceId);
  if (l === undefined) return false;
  const read: Read = { appliedPos: rows.appliedPos, writes: rows.writes, buildId: rows.buildId };
  if (read.appliedPos < l.blocked) return false;
  if (!ownApplyAccountsFor(l, rows)) return false;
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
