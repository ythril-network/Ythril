/**
 * The one signal that a space's triple index was replaced as a whole (Q-961 S2): a stale mark, a rebuild's swap, or a batch that met another
 * form. Whatever holds a copy of the index in memory (`rdf/star/engine.ts`, the star snapshots) drops it here, at once, rather than waiting
 * for a query to find the write counter moved.
 *
 * ## Why a signal of its own
 *
 * The writers sit low in the import graph (`stale-mark.ts` is imported from inside the server's cycle), and the star engine sits above the
 * query path. A leaf module both reach keeps the direction: writers call {@link tripleIndexReplaced}, the engine registers with
 * {@link onTripleIndexReplaced}. A listener that throws is logged by nobody and never stops the write that signalled.
 *
 * ## What it does not promise
 *
 * Only this process hears it. A copy held by another process, or a change made around these writers (a raw state write), is caught by the
 * reader's own check: a copy is read only while the index's write counter equals the one it was loaded at.
 */

type Listener = (spaceId: string) => void;
const listeners = new Set<Listener>();

/** Call `fn` with the space id whenever an index is replaced in this process; answers the function that stops it. */
export function onTripleIndexReplaced(fn: Listener): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** Say that `spaceId`'s index was replaced as a whole (marked stale, swapped, or found of another form). */
export function tripleIndexReplaced(spaceId: string): void {
  for (const fn of listeners) {
    try { fn(spaceId); } catch { /* a listener's failure is its own; the write that signalled stands */ }
  }
}
