/**
 * What is written of a deletion a PEER delivered: noted before its file goes, published after. Pure: the shapes and the steps, over nothing read.
 *
 * `files/tombstones.ts` runs them (`noteRelayedFileTombstones`, `storeRelayedFileTombstones`), inside its admission and its position hold, and says there
 * when and why. Apart from it as the publish rules are (`files/tombstone-publish-rules.ts`), so the lifecycle stays under the size ceiling.
 */

/** A tombstone a peer delivered that this instance KEEPS, to pass it on. */
export interface RelayedFileTombstone {
  _id: string; path: string; deletedAt: string;
  /** Who deleted the file: the tombstone's own issuer, or its deliverer for an older peer's. Absent only for a trusted relay's issuer-less one. */
  issuer?: string; rowSeq?: number;
  /** The hash of the file row it erased here, when it erased one. */
  contentHash?: string;
  /** The upstream whose say-so it stood on, when it stood on the upstream ground. */
  storedVia?: string;
  /** The `settleAt` of its note as a settle read it: that note is published only while it is still the same one, and never written again. */
  settleAt?: string;
  /** This instance held no file for it to erase. Only its note says so. */
  nothingToErase?: true;
}

/** A peer's deletion that is noted and not yet published. */
export const RELAYED_NOTE = { pending: true, origin: 'relayed' } as const;

/** One update of one tombstone. */
export interface RowStep { filter: Record<string, unknown>; update: Record<string, unknown>; upsert?: true }

/** What a removal here adds to a peer's tombstone. */
const erasedHere = (d: RelayedFileTombstone) => ({
  ...(d.contentHash !== undefined ? { contentHash: d.contentHash } : {}),
  ...(d.storedVia !== undefined ? { storedVia: d.storedVia } : {}),
});

/** The row of a tombstone a peer delivered, but for what says whether it is noted or published. */
const relayedRow = (spaceId: string, d: RelayedFileTombstone) => ({
  _id: d._id, spaceId, path: d.path, deletedAt: d.deletedAt, origin: 'relayed' as const,
  ...(d.issuer !== undefined ? { issuer: d.issuer } : {}),
  ...(d.rowSeq !== undefined ? { rowSeq: d.rowSeq } : {}),
  ...erasedHere(d),
});

/** Note `d`, or renew its note. A published row is never touched. */
export const noteSteps = (spaceId: string, d: RelayedFileTombstone, settleAt: string): RowStep[] => [
  { filter: { _id: d._id }, update: { $setOnInsert: { ...relayedRow(spaceId, d), pending: true, settleAt, ...(d.nothingToErase ? { nothingToErase: true } : {}) } }, upsert: true },
  { filter: { _id: d._id, ...RELAYED_NOTE }, update: { $set: { settleAt, ...erasedHere(d) }, ...(d.nothingToErase ? {} : { $unset: { nothingToErase: '' } }) } },
];

/** Publish `d` at `receivedAt`: its note as it was noted, or the whole row when there is none. */
export const publishSteps = (spaceId: string, d: RelayedFileTombstone, receivedAt: string): RowStep[] => [
  {
    filter: { _id: d._id, ...RELAYED_NOTE, ...(d.settleAt !== undefined ? { settleAt: d.settleAt } : {}) },
    update: { $set: { positionAt: receivedAt }, $unset: { pending: '', settleAt: '', nothingToErase: '' } },
  },
  // Not for a note a settle read: one that is gone since was taken back by its page, because the deletion was not applied here.
  ...(d.settleAt !== undefined ? [] : [{ filter: { _id: d._id }, update: { $setOnInsert: { ...relayedRow(spaceId, d), positionAt: receivedAt } }, upsert: true as const }]),
];
