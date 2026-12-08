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

/** One write of this process: its position blocks, and the ledger step it landed and was released at (`null`: not yet). */
interface Write { readonly ranges: Array<readonly [first: number, count: number]>; landed: number | null; released: number | null }
/** A position this process's follower applied above `appliedPos`: the first counter it committed at, and the apply running over it now. */
interface Applied { counter: number | null; by: number | null; running: number | null }
interface SpaceLedger { writes: Set<Write>; applied: Map<number, Applied>; forgotten: number; highest: number }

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
      add(first, count) { w.ranges.push([first, count]); l.highest = Math.max(l.highest, first + count - 1); },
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

/** One apply of the follower, marked before its transaction: {@link ApplyMark.ended} with its counter, or `null` when it wrote nothing. */
export interface ApplyMark { ended(counter: number | null, appliedPos: number): void }

/**
 * Mark `positions` as being applied to `spaceId`'s index now, before the transaction that applies them starts (`store.ts`). A mark never
 * ended (the transaction threw, so it may or may not have committed) leaves them running: unknown, until `appliedPos` passes them.
 */
export function applyingPositions(spaceId: string, positions: readonly number[]): ApplyMark {
  const l = ledgerOf(spaceId);
  const id = ++applies;
  const mine = positions.filter(p => p > l.forgotten);
  for (const p of mine) {
    const a = l.applied.get(p);
    if (a === undefined) l.applied.set(p, { counter: null, by: null, running: id }); else a.running = id;
  }
  return {
    ended(counter, appliedPos) {
      for (const p of mine) {
        const a = l.applied.get(p);
        if (a === undefined || a.running !== id) continue;
        a.running = null;
        if (counter !== null && a.counter === null) { a.counter = counter; a.by = id; }
        if (a.counter === null) l.applied.delete(p);
      }
      if (counter === null) return;
      // At or below `appliedPos` every row is applied (`follow.ts` R1): the ledger forgets those positions and answers unknown for them.
      if (appliedPos > l.forgotten) {
        l.forgotten = appliedPos;
        for (const p of l.applied.keys()) if (p <= appliedPos) l.applied.delete(p);
      }
      if (l.applied.size > APPLIED_KEPT_MAX) {
        for (const p of l.applied.keys()) if (p > l.forgotten) l.forgotten = p;
        l.applied.clear();
      }
    },
  };
}

/** What a barrier command read above `appliedPos`: every row's position (all of them: a part with more rows is never handed here), and W. */
export interface RowsAbove { appliedPos: number; writes: number; positions: readonly number[] }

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
    const l = spaces.get(spaceId);
    if (l !== undefined) dropReleased(l);
  }
}

const inRanges = (w: Write, p: number): boolean => w.ranges.some(([first, count]) => p >= first && p < first + count);

/** Whether every row of `rows` passes, judged with the ledger now, for a command started at ledger step `since`. */
function passes(spaceId: string, since: number, rows: RowsAbove): boolean {
  if (rows.positions.length === 0) return true;
  if (!followed) return false;
  const l = spaces.get(spaceId);
  if (l === undefined) return false;
  const W = rows.writes;
  const inIndexAtW = (p: number): boolean => { const a = l.applied.get(p); return a !== undefined && a.counter !== null && a.counter <= W; };
  // The writes not acknowledged when the command started: held now, or released after it started.
  const unacknowledged = [...l.writes].filter(w => w.released === null || w.released > since);
  const seen = new Map<Write, number[]>();
  for (const p of rows.positions) {
    const w = unacknowledged.find(x => inRanges(x, p));
    if (w !== undefined) { const ps = seen.get(w); if (ps) ps.push(p); else seen.set(w, [p]); continue; }
    if (!inIndexAtW(p)) return false;
  }
  for (const [w, ps] of seen) if (!wholeOrNone(l, w, ps, since, rows)) return false;
  return true;
}

/** Whether the index at W holds all of write `w` or none of it, given the rows of it the command read (`seen`). */
function wholeOrNone(l: SpaceLedger, w: Write, seen: readonly number[], since: number, rows: RowsAbove): boolean {
  const W = rows.writes;
  const landed = w.landed !== null && w.landed <= since;
  const inIndexAtW = (p: number): boolean => { const a = l.applied.get(p); return a !== undefined && a.counter !== null && a.counter <= W; };
  const first = Math.min(...w.ranges.map(([f]) => f));
  // Part of it may be at or below `appliedPos`, or forgotten: only all of it, each row read applied at W, is known whole.
  if (first <= rows.appliedPos || first <= l.forgotten) return landed && seen.every(inIndexAtW);
  // The applies that may have put a row of it into the index at W: committed at most W, or running.
  const touching: Array<{ p: number; by: number; known: boolean }> = [];
  for (const [p, a] of l.applied) {
    if (!inRanges(w, p)) continue;
    if (a.counter !== null && a.counter <= W) touching.push({ p, by: a.by!, known: true });
    if (a.running !== null) touching.push({ p, by: a.running, known: false });
  }
  if (touching.length === 0) return true;
  if (!landed || !seen.every(p => touching.some(t => t.p === p))) return false;
  if (touching.every(t => t.known)) return seen.every(inIndexAtW);
  return new Set(touching.map(t => t.by)).size === 1;
}
