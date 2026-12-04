/**
 * The one signal that an apply of a space's triple index committed, with what it committed (Q-961 S13a, design s13 §3a): the write counter
 * value its transaction wrote, the final state of every quad row it touched, and the term rows it inserted. Whatever keeps a copy of the
 * index in memory (the star snapshot's write overlay, S13b) takes each change from here instead of loading the whole index again.
 *
 * ## Why a signal of its own
 *
 * As `index-replaced.ts`: the writer (`store.ts`) sits low in the import graph and the star engine above the query path. A leaf both reach
 * keeps the direction: the store calls {@link tripleIndexApplied}, a reader registers with {@link onTripleIndexApplied}.
 *
 * ## What it promises
 *
 * - **Only what committed, once.** The store announces after its bounded transaction returned (which retries its callback), with the value
 *   of the attempt that committed; an aborted transaction and a batch that applied nothing (another follower's lease, another form)
 *   announce nothing.
 * - **Only the live index.** A rebuild's writes to its own collections are never announced; its swap is a replacement
 *   (`index-replaced.ts`), and its status write announces its counter with no rows.
 * - **Absolute states.** A quad row is announced as it stands after the commit (`deleted` when its counts reached zero and it was removed),
 *   never as a difference, so taking an event twice, or over a row a load already read, changes nothing.
 * - **Every counter value of this process.** Each event carries the `writes` value its own transaction wrote. A value no event names (a stale
 *   mark, a swap, another process) is a gap the reader must not guess across.
 *
 * A listener that throws is logged and never fails the write that announced.
 */
import type { TermRow } from './terms.js';
import { log, peerText } from '../../util/log.js';

/** A quad row as the apply left it: its counts after the commit, or `deleted` (counts 0) when it reached zero and was removed. */
export interface AppliedQuad { s: number; p: number; o: number; nK: number; nF: number; deleted: boolean }

/** What one committed apply changed in `spaceId`'s live index. */
export interface TripleIndexApplied {
  spaceId: string;
  /** The write counter value the transaction wrote (`writes` on the state row after it). */
  writes: number;
  /** Every quad row whose counts the apply moved, as stored after the commit. */
  quads: readonly AppliedQuad[];
  /** The dictionary rows the apply inserted, as stored. */
  terms: readonly TermRow[];
}

type Listener = (event: TripleIndexApplied) => void;
const listeners = new Set<Listener>();

/** Call `fn` with every committed apply of this process; answers the function that stops it. */
export function onTripleIndexApplied(fn: Listener): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** Whether anything listens: the store reads the final rows only then, so the write path costs nothing extra while nothing does. */
export function tripleIndexApplyHeard(): boolean {
  return listeners.size > 0;
}

/** Announce a committed apply. Only `store.ts` calls it, after the transaction returned. */
export function tripleIndexApplied(event: TripleIndexApplied): void {
  for (const fn of listeners) {
    try { fn(event); } catch (err) {
      log.warn(`Triple index of space '${peerText(event.spaceId)}': a listener of the apply at write ${event.writes} failed; the write stands: ${peerText(String(err))}`);
    }
  }
}
