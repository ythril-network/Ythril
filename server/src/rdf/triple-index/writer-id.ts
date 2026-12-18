/**
 * The id of THIS server process as a writer of a triple index (Q-961 S13h fix 12).
 *
 * ## The question it answers
 *
 * "Was the last apply of this space's index made by this process?" The follower's lease owner, the `by` the apply commit writes beside the
 * counter it raises (`store.ts`), and the writer the in-flight ledger (`in-flight.ts`) compares a barrier read's `by` with are all this one value,
 * so no site can spell a second process identity. A fresh value for every process start: a restarted process is another writer than the one
 * before it, which is how the ledger knows it has heard of none of the old process's writes.
 *
 * ## What it prevents
 *
 * A leaf on purpose (`store.ts` and `follow.ts` import each other's neighbours): a copy in each file would let the lease owner and the writer
 * the ledger trusts differ, and the ledger would then trust the apply of another process as its own.
 */
import { randomUUID } from 'node:crypto';

/** This process, as the writer of an index's applies and as its follower's lease owner. */
export const INDEX_WRITER: string = randomUUID();
