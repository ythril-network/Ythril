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
 * ## The rule (design section 1, with the amendment of section 7)
 *
 * The rows are grouped by the write that stamped them, so all rows of one write pass or fail together:
 *
 *  - **A write not acknowledged when the query started** (held when the ledger is read, or released after the command started): its rows
 *    pass when the index at W holds none of it or all of it. None: no apply of this process touched it at a counter at most W, or one still
 *    running, and every position of it is above `appliedPos` and above what the ledger forgot. All: it had landed before the command started
 *    and every row of it the command read is applied, at a counter at most W. One apply that covers every row read (running, or committed at
 *    any counter) also gives none or all. A part of it is never passed: the records path sees a write whole or not at all, and so must this.
 *  - **Any other row** passes only when this process applied it at a counter at most W: a write acknowledged before the query started is
 *    then in the index at W. A row of another process, a restore, a failed or skipped follower run, or an apply after W is not passed, and
 *    the query takes the strict path (lag, catch-up, records).
 *
 * ## What it does that a copy would drop
 *
 *  - **The ledger is read after the barrier command returns** ({@link judgedAbove} takes the command and reads after it): a write still held
 *    then was not acknowledged when the query started, because the clock releases a write before it answers (`util/position-clock.ts`, in
 *    the `finally` after the settled hook).
 *  - **An applied position counts only with its counter at most W**, the W read in the same command as the rows. An apply is marked before
 *    its transaction starts ({@link applyingPositions}), so a commit the command saw and whose counter this process has not recorded yet
 *    is never taken for "not applied".
 *  - **A counter is of its own build, and a row is tied by what it states.** An applied position keeps the build its counter belongs to and
 *    the record applied there; it passes only for the build the state row names in the same command, and for that record. Another process
 *    that swapped in a build, or a row of its own that falls on a position of this process, is read, never passed. A row is tied to a write
 *    of this process by its position AND the version AND the record id the write stamped there (`util/position-clock.ts` `atSeq`, `ids`:
 *    an arrival of another process may state the same version at the same position); a row the writer did not say them of ties to no write.
 *    A position that another record takes starts its counter again (the counter kept was the old record's). An applied position is kept by
 *    its part AND its position: a tombstone (its `_id` is its record's) of another process that stands at the position this process applied
 *    the same record at is a row of another part, and is read, never passed.
 *  - **Every position the command saw is named.** A row that moved or went (its record updated or deleted) between the command and the
 *    naming of its rows is a row nobody judged: the rows do not pass.
 *  - **An apply that never ended is unknown for good.** The next apply that marks a position still running keeps it `lost` until
 *    `appliedPos` passes it: the apply that threw may have committed a part of a write that no later apply makes whole in the ledger.
 *  - **No follower registered, no pass**: a process that runs no follower ({@link followInFlightWrites} never called) answers unknown, and
 *    the strict rule holds.
 *  - **Bounded**: applied positions are forgotten once `appliedPos` passes them, or all at once past {@link APPLIED_KEPT_MAX}; a forgotten
 *    position is unknown, never "not applied".
 *
 * A write of this process applied in part by another process's follower is not seen here (one follower per space, by lease; a second
 * process following the same space is the case this does not cover).
 */
import { onStamped, type StampedHook, type WriteInFlight } from '../../util/position-clock.js';
import { recordPositions } from '../../sync/record-position-stream.js';
import { onTripleIndexReplaced } from './index-replaced.js';

/** The most applied positions the ledger keeps for one space; past it, it forgets them all and answers unknown at or below them. */
export const APPLIED_KEPT_MAX = 100_000;

/**
 * One write of this process: its position blocks (with the version and the record id each row states at its position, `atSeq` and `ids`,
 * when the writer said so: a row it did not say them of is tied to no write), and the ledger step it landed and was released at (`null`:
 * not yet).
 */
interface Write {
  readonly ranges: Array<readonly [first: number, count: number, atSeq: readonly number[] | undefined, ids: ReadonlyArray<string | undefined> | undefined]>;
  landed: number | null; released: number | null;
}
/**
 * A position this process's follower applied above `appliedPos`: the record it applied there, the first counter it committed at and the
 * build that counter belongs to, the apply running over it now, and whether an apply of it never ended (`lost`: part of a write may be in
 * the index, unknown for good until `appliedPos` passes it).
 */
interface Applied { part: string; pos: number; counter: number | null; buildId: string | null; id: string; by: number | null; running: number | null; lost: boolean }
/** A position the barrier saw above `appliedPos` in one part (a record collection or the tombstones): positions are the part's own, two parts may stand at one. */
export interface PositionAbove { readonly part: string; readonly pos: number }
/** A row the barrier read above `appliedPos`: its part, its position, its record's `_id`, and the version it states beside the position. */
export interface RowAbove extends PositionAbove { readonly id: string; readonly at: number | null }
interface SpaceLedger { writes: Set<Write>; applied: Map<string, Applied>; forgotten: number; highest: number }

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
  if (l === undefined) { l = { writes: new Set(), applied: new Map(), forgotten: 0, highest: 0 }; spaces.set(spaceId, l); }
  return l;
}

/** How many writes `spaceId`'s ledger holds now (released ones nobody can still count included): what the leak specs and a diagnosis read. */
export const heldWrites = (spaceId: string): number => spaces.get(spaceId)?.writes.size ?? 0;

const oldestOpen = (): number | undefined => (open.size === 0 ? undefined : Math.min(...open.values()));

/** Drop the released writes no command in flight can still count as unacknowledged. */
function dropReleased(l: SpaceLedger): void {
  const oldest = oldestOpen();
  for (const w of l.writes) if (w.released !== null && (oldest === undefined || w.released <= oldest)) l.writes.delete(w);
}

const HOOK: StampedHook = {
  opened(spaceId: string): WriteInFlight {
    const l = ledgerOf(spaceId);
    const w: Write = { ranges: [], landed: null, released: null };
    l.writes.add(w);
    return {
      add(first, count, atSeq, ids) { w.ranges.push([first, count, atSeq, ids]); l.highest = Math.max(l.highest, first + count - 1); },
      landed() { if (w.landed === null) w.landed = ++step; },
      release() { if (w.released === null) { w.released = ++step; dropReleased(l); } },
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
  for (const [key, a] of l.applied) if (a.pos <= l.forgotten) l.applied.delete(key);
}

/**
 * One apply of the follower, marked before its transaction: {@link ApplyMark.ended} with the counter it committed at and the build that
 * counter belongs to, or `null` when it wrote nothing.
 */
export interface ApplyMark { ended(committed: { counter: number; buildId: string } | null, appliedPos: number): void }

/**
 * Mark `changes` (each record applied, at its position in its part: the record collection or the tombstones it was read from) as being applied to `spaceId`'s index now, before the transaction that applies them
 * starts (`store.ts`). A mark never ended (the transaction threw, so it may or may not have committed) leaves them running; the next apply
 * to mark the same position finds that and keeps it unknown for good (`lost`), until `appliedPos` passes it: an apply that never ended may
 * hold a part of a write that the next one does not make whole, so no later apply may take its place.
 */
export function applyingPositions(spaceId: string, changes: ReadonlyArray<{ pos: number; id: string; part: string }>): ApplyMark {
  const l = ledgerOf(spaceId);
  const id = ++applies;
  // The types require a part. A change from JavaScript that names none is applied at a position the barrier cannot name: dropping it would let
  // the write it belongs to read as "none of it in the index" (fifth review, finding 2), so everything stamped so far, and its position, is unknown.
  let partless = -1;
  for (const c of changes) if (typeof c.part !== 'string') partless = Math.max(partless, c.pos);
  if (partless >= 0) stampedSoFarIsUnknown(spaceId, partless);
  const mine = changes.filter(c => typeof c.part === 'string' && c.pos > l.forgotten);
  for (const { pos, part, id: record } of mine) {
    const a = l.applied.get(appliedKey(part, pos));
    if (a === undefined) l.applied.set(appliedKey(part, pos), { part, pos, counter: null, buildId: null, id: record, by: null, running: id, lost: false });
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
        if (a.counter === null && !a.lost) l.applied.delete(appliedKey(part, pos));
      }
      const counter = committed?.counter ?? null;
      if (counter === null) return;
      // At or below `appliedPos` every row is applied (`follow.ts` R1): the ledger forgets those positions and answers unknown for them.
      if (appliedPos > l.forgotten) {
        l.forgotten = appliedPos;
        for (const [key, a] of l.applied) if (a.pos <= appliedPos) l.applied.delete(key);
      }
      if (l.applied.size > APPLIED_KEPT_MAX) {
        for (const a of l.applied.values()) if (a.pos > l.forgotten) l.forgotten = a.pos;
        l.applied.clear();
      }
    },
  };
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

const inBlocks = (w: Write, p: number): boolean => w.ranges.some(([first, count]) => p >= first && p < first + count);

/**
 * Whether `row` is a row of write `w`: its position is in a block of `w` AND it states the version AND the record id `w` stamped for that
 * position. A row of another process can fall on a position of this process's block, and carry the version an arrival states (the issuer's,
 * `sync/record-position-stream.ts`), but not the record: it is then no part of `w`, and the query must read it. A row the writer did not
 * say the version or the id of is tied to no write. The one place that decides it.
 */
const ownedBy = (w: Write, row: RowAbove): boolean =>
  w.ranges.some(([first, count, atSeq, ids]) => row.pos >= first && row.pos < first + count
    && atSeq !== undefined && atSeq[row.pos - first] === row.at && ids !== undefined && ids[row.pos - first] === row.id);

/**
 * Whether every row of `rows` passes, judged with the ledger now, for a command started at ledger step `since`. Every position the command
 * saw above `appliedPos` must have a row named IN THE PART it saw it in: a row that moved or went before it was named (its record was
 * updated or deleted) is a row nobody judged, and the verdict is not passed, though another part's row stands at the same position
 * (positions of two processes' clocks may collide). The one place that decides it, so no caller can drop it.
 */
function passes(spaceId: string, since: number, rows: RowsAbove): boolean {
  if (rows.positions.length === 0) return true;
  const at = (p: PositionAbove): string => `${p.part}\u0000${p.pos}`;
  const named = new Set(rows.rows.map(at));
  if (!rows.positions.every(p => named.has(at(p)))) return false;
  if (!followed) return false;
  const l = spaces.get(spaceId);
  if (l === undefined) return false;
  // The row is in the index at W: this process applied that record at that position, at a counter at most W, of the build the state names now.
  const inIndexAtW = (r: RowAbove): boolean => {
    const a = l.applied.get(appliedKey(r.part, r.pos));
    return a !== undefined && !a.lost && a.counter !== null && a.counter <= rows.writes && a.buildId === rows.buildId && a.id === r.id;
  };
  // The writes not acknowledged when the command started: held now, or released after it started.
  const unacknowledged = [...l.writes].filter(w => w.released === null || w.released > since);
  const seen = new Map<Write, RowAbove[]>();
  for (const r of rows.rows) {
    const w = unacknowledged.find(x => ownedBy(x, r));
    if (w !== undefined) { const rs = seen.get(w); if (rs) rs.push(r); else seen.set(w, [r]); continue; }
    if (!inIndexAtW(r)) return false;
  }
  // A write is judged when the command read a row of it, and ALSO when the follower put a row of it into the index (an entry of this ledger
  // in its blocks) though the command read none: the row the follower applied may have moved (a later write updated the record) or be
  // the only one standing, and the write is then in the index in part with no row of it above `appliedPos` to say so (seventh review, finding 3).
  const entries = new Map<Write, Applied[]>();
  for (const a of l.applied.values()) {
    for (const w of unacknowledged) {
      if (!inBlocks(w, a.pos)) continue;
      const es = entries.get(w);
      if (es) es.push(a); else entries.set(w, [a]);
    }
  }
  for (const w of new Set([...seen.keys(), ...entries.keys()])) if (!wholeOrNone(l, w, seen.get(w) ?? [], entries.get(w) ?? [], since, rows, inIndexAtW)) return false;
  return true;
}

/**
 * Whether the index at W holds all of write `w` or none of it, given the rows of it the command read (`seen`, possibly none) and the
 * entries of this ledger that stand in its blocks (`entries`).
 */
function wholeOrNone(l: SpaceLedger, w: Write, seen: readonly RowAbove[], entries: readonly Applied[], since: number, rows: RowsAbove, inIndexAtW: (r: RowAbove) => boolean): boolean {
  const W = rows.writes;
  const landed = w.landed !== null && w.landed <= since;
  const first = Math.min(...w.ranges.map(([f]) => f));
  // Part of it may be at or below `appliedPos`, or forgotten: only all of it, each row read applied at W, is known whole. A write none of whose
  // rows was read has nothing here to judge.
  if (first <= rows.appliedPos || first <= l.forgotten) return seen.length === 0 || (landed && seen.every(inIndexAtW));
  // The applies that may have put a row of it into the index at W: committed at most W (of the build the state names), or running. An
  // apply of one of its positions that never ended (`lost`) may hold a part of it that nothing here can count: never passed.
  const touching: Array<{ part: string; p: number; by: number; known: boolean }> = [];
  for (const a of entries) {
    if (a.lost) return false;
    if (a.counter !== null && (a.buildId !== rows.buildId || a.counter <= W)) touching.push({ part: a.part, p: a.pos, by: a.by!, known: true });
    if (a.running !== null) touching.push({ part: a.part, p: a.pos, by: a.running, known: false });
  }
  if (touching.length === 0) return true;
  if (!landed || !seen.every(r => touching.some(t => t.part === r.part && t.p === r.pos))) return false;
  // Some of it is in the index: all of it must be, or the answer holds a part. Every position of its blocks needs an entry of its record that
  // is in the index at W (committed at most W, of this build) or running. A position no apply named (its row was taken away by a later write,
  // or a retry burnt it) has none: the write takes the strict path, which is slower and never wrong.
  if (!everyPositionIsHeld(w, entries, W, rows.buildId)) return false;
  if (touching.every(t => t.known)) return seen.every(inIndexAtW);
  return new Set(touching.map(t => t.by)).size === 1;
}

/**
 * Whether every position of `w`'s blocks has an entry in `entries` (the entries standing in its blocks) that holds the record the write
 * stamped there, committed at a counter at most `W` of build `buildId`, or running. The record is compared only where the writer said it.
 */
function everyPositionIsHeld(w: Write, entries: readonly Applied[], W: number, buildId: string): boolean {
  const at = new Map<number, Applied[]>();
  for (const a of entries) { const es = at.get(a.pos); if (es) es.push(a); else at.set(a.pos, [a]); }
  const held = (a: Applied): boolean => a.running !== null || (a.counter !== null && a.buildId === buildId && a.counter <= W);
  for (const [first, count, , ids] of w.ranges) {
    for (let i = 0; i < count; i++) {
      const id = ids?.[i];
      if (!(at.get(first + i) ?? []).some(a => (id === undefined || a.id === id) && held(a))) return false;
    }
  }
  return true;
}
