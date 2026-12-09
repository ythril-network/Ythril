/**
 * Whether a per-record or per-edge array belongs to the cloud it is read with (bundle-441, vet g3 S2).
 *
 * What it prevents: an array of the wrong length read as if it fitted. A visibility built for another cloud (a stale one after a reload, a
 * short one) would answer `undefined` past its end, which a reader takes for "hidden" in one place and for "shown" in another. Every reader
 * of a visibility (the search, the walk, the alphas, the lists) asks here first, so a wrong length throws a `RangeError` naming the reader
 * instead of drawing, matching or listing the wrong records.
 */
import type { GraphCloud } from './cloud';

/** Throws unless `bytes` holds one entry per record of `cloud`. `what` names the reader in the error. */
export function assertPerRecord(cloud: GraphCloud, bytes: ArrayLike<number>, what: string): void {
  if (bytes.length !== cloud.ids.length) throw new RangeError(`${what}: ${bytes.length} entries for a cloud of ${cloud.ids.length} records`);
}

/** Throws unless `bytes` holds one entry per edge of `cloud`. `what` names the reader in the error. */
export function assertPerEdge(cloud: GraphCloud, bytes: ArrayLike<number>, what: string): void {
  if (bytes.length !== cloud.src.length) throw new RangeError(`${what}: ${bytes.length} entries for a cloud of ${cloud.src.length} edges`);
}
