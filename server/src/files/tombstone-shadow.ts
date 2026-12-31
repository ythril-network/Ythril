/**
 * Does a held file tombstone SHADOW an arriving file? — the pure half of the answer, with no store behind it.
 *
 * `files/tombstones.ts` is the lifecycle over the tombstone collection (opened by `files/tombstone-store.ts`, the one module that names it), and
 * `files/tombstone-arrivals.ts` reads the tombstones held for an arrival's paths and the live rows beside them. What those rows MEAN for an arrival — by version for metadata, by content for
 * bytes, a sidecar by its parent, which paths decide an arrival, what a door that cannot tell answers — is decided here, over
 * rows already read, so the rule can be read, tested and changed without the reads, and so the collection's module stays the
 * only one that names the collection.
 *
 * ## What it prevents
 *
 * The rule written twice. Every door a file's metadata or bytes arrive by (the metadata writer, the manifest pull, the byte
 * doors, the stray drain) asks the one predicate that lives here; a door that compared a seq or a hash of its own would be the
 * weaker copy that wins silently.
 *
 * @pure-rules  Its import closure reaches no code that does I/O (`the-shadow-rules-import-no-io`): a rule that asks the disk is not this one.
 */
import { heldTombstoneRefuses, isNewerCopy, isNewerVersionByTheIssuer } from '../sync/held-tombstone-rules.js';
import { isIssuedHere } from '../sync/issued-here.js';
import { StoreTimeout } from '../db/write-timeout.js';
import { isComparableIso } from '../util/comparable-iso.js';
import { parentOfSidecar } from './moved-paths.js';

/** The tombstones this instance holds for a path: what an arriving file is compared with. */
export interface HeldFileTombstone {
  _id: string; deletedAt?: string; rowSeq?: number; contentHash?: string; alsoErases?: readonly string[]; issuer?: string; storedVia?: string; issuedHere?: boolean;
}

/** The rows of a by-path read of tombstones, grouped by path, as the comparison reads them. */
export function heldByPath(rows: ReadonlyArray<HeldFileTombstone & { path: string }>): Map<string, HeldFileTombstone[]> {
  const out = new Map<string, HeldFileTombstone[]>();
  for (const t of rows) {
    if (!out.has(t.path)) out.set(t.path, []);
    out.get(t.path)!.push({ _id: t._id, ...(t.deletedAt !== undefined ? { deletedAt: t.deletedAt } : {}), ...(t.rowSeq !== undefined ? { rowSeq: t.rowSeq } : {}), ...(t.contentHash !== undefined ? { contentHash: t.contentHash } : {}),
      ...(t.issuer !== undefined ? { issuer: t.issuer } : {}), ...(t.storedVia !== undefined ? { storedVia: t.storedVia } : {}),
      ...(t.alsoErases !== undefined ? { alsoErases: t.alsoErases } : {}),
      // The local mark the file-link repair asks (`isIssuedHere`): dropped here, no tombstone would ever read as issued here and the repair would keep every link.
      ...(t.issuedHere !== undefined ? { issuedHere: t.issuedHere } : {}) });
  }
  return out;
}

/** A tombstone that erased REAL content here: it carries the hash of the row it removed. One stored for a path nobody held has none. */
export const erasedContent = (t: { contentHash?: string }): boolean => typeof t.contentHash === 'string' && t.contentHash !== '';

/**
 * Whether a tombstone erased exactly these bytes: it carries a content hash ({@link erasedContent}) and it is theirs, or they are an earlier version of the
 * file that a member may still hold (`alsoErases`).
 */
export const erasedBy = (t: { contentHash?: string; alsoErases?: readonly string[] }, sha256: string): boolean =>
  erasedContent(t) && (t.contentHash === sha256 || t.alsoErases?.includes(sha256) === true);

/**
 * An arriving version of a file's metadata: its seq, who wrote it and the peer the door PROVES delivered it. Without a
 * deliverer (a local or admin write, the stray drain) every held tombstone at or above the version shadows it.
 */
export interface MetaArrival { kind: 'meta'; seq: number; author?: string; deliveredBy?: string }

/**
 * Arriving bytes: their hash, and the member the door PROVES brings them (`undefined` where none does). Without a hash only a deletion that names no
 * content is asked about ({@link deletedHereWithoutContent}): a door that has the bytes hashes them when some deletion has a hash to compare them with.
 */
export interface BytesArrival { kind: 'bytes'; sha256: string | undefined; deliveredBy: string | undefined }

/** One arrival to ask about: its id, its path, and what it is — metadata at a version, or bytes with a hash. */
export type FileArrival = { id: string; path: string } & (MetaArrival | BytesArrival);

/** What a decision over arrivals came to: the arrivals a deletion shadows, and the ones it could not tell about. */
export interface ArrivalVerdicts {
  /** Ids a held tombstone — published, or pending with its act's bytes already gone — shadows. */
  shadowed: Set<string>;
  /** Of the shadowed: the content that a held deletion names by its hash. Other shadowed content is refused for its path, and nothing says that it was deleted. */
  erased: Set<string>;
  /** Ids a pending tombstone WOULD shadow if its act had happened, whose path could not be looked at to tell. */
  undecided: Set<string>;
  /** The first failure to look, when there is an undecided arrival. */
  cause?: unknown;
}

/**
 * Does a held file tombstone SHADOW an arriving file — by VERSION for its metadata, by CONTENT for its bytes? Pure, over
 * the tombstones held for the arrival's path (Q-229).
 *
 * A tombstone is a statement about a version of a path, not about the path for ever:
 *  - **metadata** is shadowed when some held tombstone has `rowSeq >= seq`: the arrival is the version the deletion
 *    erased, or older. A higher seq is a newer version and passes. A tombstone with no `rowSeq` (written before versions
 *    travelled) shadows no metadata, which is how it behaved and the stated limit of the release. And only a tombstone
 *    that speaks against this version's author and deliverer shadows it — the record rule, `heldTombstoneRefuses`: one
 *    another instance issued does not refuse the version its proven author delivers, and one stored for an upstream
 *    does not refuse that upstream's later version. Without it a peer could store a deletion of a path nobody held, at
 *    a high version, and refuse every later file at that path.
 *  - **bytes** are shadowed when some held tombstone erased them ({@link erasedBy}: its own `contentHash`, or an earlier version it names) and the file at the
 *    path has not `passed` it, in one of two ways. The path was re-created since ({@link recreatedSince}: a live row with other bytes, or a newer version
 *    by the tombstone's issuer — identical bytes re-created by their issuer as a newer version arrive with their metadata
 *    first and pass; another author's higher seq never counts). Or the record that stands there was not refused, and who delivered or wrote it brings
 *    these bytes ({@link deletionSpeaksAgainstRecordHere}). A tombstone with no hash shadows no bytes here ({@link deletedHereWithoutContent} is asked beside it).
 *
 * What it prevents: without the version half a deleted file's path is poisoned for ever, every later upload of it
 * refused; without the content half a peer's still-live copy of the deleted bytes comes back on every cycle.
 */
export function shadowDecision(
  held: ReadonlyArray<{ rowSeq?: number; contentHash?: string; alsoErases?: readonly string[]; issuer?: string; storedVia?: string }>,
  arrival: MetaArrival | { kind: 'bytes'; sha256: string; passed: boolean },
): boolean {
  if (arrival.kind === 'meta') {
    return held.some(t => typeof t.rowSeq === 'number' && t.rowSeq >= arrival.seq
      && heldTombstoneRefuses(t, arrival.author, arrival.deliveredBy));
  }
  if (arrival.passed) return false;
  return held.some(t => erasedBy(t, arrival.sha256));
}

/**
 * What the stored row at a deciding path says about a metadata arrival that a pending tombstone, whose path could not be looked at, WOULD
 * shadow (its `rowSeq` is at or above the arriving seq) — pure, over the row already read. `row` is the live row of the arrival's own
 * path, or, for a sidecar, of its parent's (the path whose tombstone decides it).
 *
 * ## What it rests on
 *
 * Every act that writes a pending tombstone removes the file's bytes first and its LIVE rows LAST: the live rows are what tell a retry the
 * delete is still owed (`markFileMetaDeletedByPrefix`; a move carries its rows after its bytes). So:
 *  - **no live row** (absent, or flagged `deletedAt`): the act got past its bytes, so the delete happened and the arrival is `shadowed`,
 *    exactly as a delete that was looked at;
 *  - **a live row at a version at or above the arriving one**: whatever the act did, the arrival cannot land (the writer's seq guard answers
 *    `newerLocal`, an equal-seq copy is skipped or forked as always), so it is `not-shadowed` and goes to the writer;
 *  - **a live row below the arriving version** cannot occur (the tombstone's `rowSeq` was read from this row and a version only rises), and
 *    stays `undecided`.
 *
 * ## What it prevents
 *
 * One path whose disk cannot be looked at (EACCES, EIO) answering the whole page of metadata it arrives in with a retryable 503, and a pull
 * stopping at that page for every later page of the peer while the fault lasts. Bytes are not decided here: the manifest pull leaves the one
 * entry for the next cycle and the byte door answers a 503 for that one path.
 */
export function metaDecidedByRow(arrivalSeq: number, row: StoredFileRow | undefined): 'shadowed' | 'not-shadowed' | 'undecided' {
  if (row === undefined || row.deletedAt !== undefined) return 'shadowed';
  return (row.seq ?? 0) >= arrivalSeq ? 'not-shadowed' : 'undecided';
}

/**
 * The failure of a door that cannot tell whether a delete already happened: a retryable `503`, in the one shape every door
 * answers a failure on the store's side with (`StoreTimeout` — `classifyReadFailure` answers it `503` with `Retry-After`, and the
 * sender does not remember it). Neither guess is safe: "it did not happen" stores bytes a delete erased, and "it did"
 * tells the sender the path is tombstoned for good (`200 { tombstoned: true }` is remembered until it restarts).
 */
export const cannotTellIfDeleted = (cause: unknown): StoreTimeout =>
  new StoreTimeout('Looking at a path to tell whether its file was deleted here', { cause });

/**
 * The paths whose tombstones decide arrivals at `paths`: each path, and for a SIDECAR (`_converted/<p>.md`, `_extracted/<p>/…`)
 * the file `<p>` it is a product of — its deletion is the parent's, and a sidecar has no tombstone of its own (Q-349,
 * {@link parentShadows}). The one place the parent's path is added, so every door that asks reads the same set.
 */
export function pathsDecidingArrivals(paths: readonly string[]): string[] {
  const asked = new Set(paths);
  for (const p of paths) {
    const parent = parentOfSidecar(p)?.parent;
    if (parent !== undefined) asked.add(parent);
  }
  return [...asked];
}

/**
 * What a verdict reads of the stored row at a path: its version, when it was created, the hash of its bytes, whether a soft delete flagged it, who
 * wrote and delivered it. The projection to read it with is {@link STORED_ROW_PROJECTION}.
 */
export interface StoredFileRow { seq?: number; createdAt?: string; sha256?: string; deletedAt?: string; author?: { instanceId?: string }; deliveredBy?: string }

/** The fields of a stored file row that {@link recreatedSince} and {@link deletionSpeaksAgainstRecordHere} read — one projection, so a read cannot ask for less than the verdict needs. */
export const STORED_ROW_PROJECTION = { seq: 1, createdAt: 1, sha256: 1, deletedAt: 1, author: 1, deliveredBy: 1 } as const;

/** Does a record with a version stand here? A row that arriving bytes made has none, and proves nothing about whose file it is. */
const recordStands = (row: StoredFileRow | undefined): row is StoredFileRow & { seq: number } =>
  row !== undefined && row.deletedAt === undefined && (row.seq ?? 0) > 0;

/** Was the row created after the deletion? Two times that cannot be compared are no proof, and equal ones neither. */
const createdAfter = (t: Pick<HeldFileTombstone, 'deletedAt'>, row: Pick<StoredFileRow, 'createdAt'>): boolean =>
  isComparableIso(row.createdAt) && isComparableIso(t.deletedAt) && row.createdAt > t.deletedAt;

/**
 * Was the file CREATED AGAIN after a deletion that names no version? The one answer for the member that is sent such a deletion and for the instance
 * that would send it (`publishedFileTombstonePage`).
 *
 * A deletion stored by a release before 6.0.0 names no version, so nothing in it says that the file at its path is a new one. Applied, it erased the
 * new file at every member that had not had it before, and a member that passes deletions on then refused the same bytes for as long as it held it.
 * A later deletion of a path whose record was missing or could not be read names none either.
 *
 * Yes only on proof, from the live row alone:
 *  - **its author is the instance that issued the deletion**, so both times come from the clock of one machine: a deletion is dated by that clock, not by
 *    its position, which can lie ahead of it. A clock that was set back in between misleads: a file created again can look older than its deletion, and
 *    the deletion counts; a deleted file can look newer than its deletion, and stays.
 *    A deletion that names no issuer is read as its deliverer's; if another instance issued it, whose clock is behind the author's by more than the
 *    age of the file, the file stays;
 *  - **it has a version** (`seq` above 0). A row made for bytes that ARRIVED has none, and its `createdAt` is the time of the arrival
 *    (`recordArrivedFile`): the old file, sent back by a member that never had the deletion, would look new;
 *  - **it was created after the deletion**. `createdAt` and not `updatedAt`, which an edit of the description moves.
 *
 * Anything missing or equal is no proof. A deletion that DOES name a version is never asked this: its version answers ({@link isNewerVersionByTheIssuer}).
 * With `softDeleteFileMeta` on, a file created again keeps the first `createdAt`, and an older file moved to the path keeps its own, so there is no
 * proof and the deletion counts.
 *
 * A deletion that a release before 6.5.16 stored is dated by its position, which can lie ahead of the clock. Until the clock has passed that date, a file
 * created again counts as the old one. The date stays as it was stored: where the clock is the one that is wrong, a lowered date would lie before the
 * creation of the file that the deletion erased, and a member would keep that file.
 */
export function createdAgainSince(t: Pick<HeldFileTombstone, 'issuer' | 'rowSeq' | 'deletedAt'>, row: StoredFileRow | undefined): boolean {
  return t.rowSeq === undefined && recordStands(row) && !!t.issuer && row.author?.instanceId === t.issuer && createdAfter(t, row);
}

/**
 * Has the path a tombstone erased been RE-CREATED since? THE one answer, for the file's own bytes and for its sidecars alike.
 *
 * A LIVE row at the path (a soft-deleted one is the deletion itself, never a re-creation) whose bytes hash differently from the
 * content the tombstone erased, or one at a newer version by the tombstone's ISSUER (`isNewerVersionByTheIssuer`, which compares
 * seq only through `isNewerCopy`). Never the version alone across authors: two instances' counters are not one clock, so another
 * author's high number says nothing about whether the deleted content came back, and a peer's low-seq re-creation would otherwise
 * be outranked by this instance's high one for ever.
 *
 * **A tombstone with no hash** ({@link erasedContent} is false: one that has just ARRIVED from a peer, which names an issuer and the
 * version it erased but never the bytes — a hash is what THIS instance records when it removes a row) has nothing to compare a row's
 * bytes with, so the byte half does not speak and the answer is the version half alone: a newer version by the issuer. Without that,
 * every row with a hash would count as "re-created" for a tombstone that has none, and nothing would ever be deleted.
 *
 * **A tombstone with no version** (from before 6.0.0) is answered by the times instead ({@link createdAgainSince}).
 *
 * What it prevents: the file's byte decision compared seq across authors while the sidecar rule did not, so the same path under the
 * same tombstone was "re-created" for one and "not" for the other (Q-407); and the peer apply (`applyPeerFileTombstones`) kept a file
 * whose seq was above the tombstone's `rowSeq` whoever wrote it — the third copy of that comparison (Q-409).
 */
export function recreatedSince(t: Pick<HeldFileTombstone, 'contentHash' | 'issuer' | 'rowSeq' | 'deletedAt'>, row: StoredFileRow | undefined): boolean {
  if (row === undefined || row.deletedAt !== undefined) return false;
  if (erasedContent(t) && typeof row.sha256 === 'string' && row.sha256 !== t.contentHash) return true;
  return isNewerVersionByTheIssuer(t, row) || createdAgainSince(t, row);
}

/** Who brings the content, and which instance this is: what {@link deletionSpeaksAgainstRecordHere} asks besides the deletion and the row. */
export interface ContentDelivery { from: string | undefined; self: string }

/** Was this deletion made on this instance? By its local mark, or by its issuer: a deletion from before 6.0.0 carries no mark, and nothing adds one. */
const madeHere = (t: Pick<HeldFileTombstone, 'issuedHere' | 'issuer'>, self: string): boolean => isIssuedHere(t) || t.issuer === self;

/**
 * Does the held deletion `t` refuse the CONTENT of the file whose record stands here, when the member `from` brings it? THE one answer, for a file's own
 * bytes, for its sidecars and for what this instance sends on: another member's deletion that lets the record in lets its content in too.
 *
 * Another member's deletion does not refuse the version of a file that its proven author delivers, so the record lands beside it. The content passes when
 *  - **a record with a version stands here** (`recordStands`);
 *  - **the deletion was not made here** (`madeHere`): what a person deleted on this instance does not come back from a member, also when its record does.
 *    One that names no version was of a file without a record, so no version tells the two apart: it is about no file that was made after it, as in
 *    {@link deletedHereWithoutContent};
 *  - **`from` delivered this record, or is its author.** An arriving record carries no hash of the content, so the record alone cannot say which content it
 *    stands for. Who delivered it can, and so can its author, when another member had passed the record on first;
 *  - **the deletion does not refuse the record from `from`** ({@link heldTombstoneRefuses}).
 * Anything missing is a refusal.
 *
 * What it prevents: a record that stands for ever without its content, while a member that has the file offers it in every cycle.
 */
export function deletionSpeaksAgainstRecordHere(
  t: Pick<HeldFileTombstone, 'issuer' | 'storedVia' | 'issuedHere' | 'rowSeq' | 'deletedAt'>, row: StoredFileRow | undefined, { from, self }: ContentDelivery,
): boolean {
  if (!recordStands(row)) return true;
  if (madeHere(t, self) && (typeof t.rowSeq === 'number' || !createdAfter(t, row))) return true;
  const author = row.author?.instanceId;
  return !from || (row.deliveredBy !== from && author !== from) || heldTombstoneRefuses(t, author, from);
}

/**
 * Has the file that stands here passed the held deletion `t`, so that no member may be sent it? Yes for a deletion that a member would take the new file
 * away for, although it is about another one. Asked of the record; whether the bytes are here is the caller's to look up (`withoutReplaced`).
 *  - **one that names no version, of a file that was CREATED AGAIN here since** ({@link createdAgainSince});
 *  - **one that lets the content of a member's file pass** ({@link deletionSpeaksAgainstRecordHere}, asked for the member that delivered the record);
 *  - **one whose version is below the record's, by another author than the deletion's issuer**: a file that was uploaded or moved here to the path lies
 *    above every deletion held for it. At a member the record replaces the one the deletion is about, and the old content goes when the new one comes. Until
 *    then the member can list the old content once more, and it is kept beside the new file as a conflict copy: who has heard of a deletion is not known
 *    here, and the same content can be a person's own new upload there. A newer version by the issuer is no such case: a member sees by itself that it is
 *    one ({@link isNewerVersionByTheIssuer}). An ARRIVING newer version ends the deletion instead (`supersedeFileTombstones`).
 */
export function passedByTheFileHere(
  t: Pick<HeldFileTombstone, 'issuer' | 'storedVia' | 'issuedHere' | 'rowSeq' | 'deletedAt'>, row: StoredFileRow | undefined, self: string,
): boolean {
  if (!recordStands(row)) return false;
  return createdAgainSince(t, row) || !deletionSpeaksAgainstRecordHere(t, row, { from: row.deliveredBy, self })
    || (typeof t.rowSeq === 'number' && isNewerCopy(row.seq, t.rowSeq) && !isNewerVersionByTheIssuer(t, row));
}

/**
 * Was this deletion made here for an entry that had a version and no content? The only one that is asked about bytes without a hash of its own.
 *
 * By the mark alone, never by the issuer: every deletion of this instance that names a version carries the mark. One without it that names this instance came
 * back from a member, which has no hash to send, so it says nothing about whether the file had content.
 */
export const deletesEntryWithoutContent = (t: Pick<HeldFileTombstone, 'issuedHere' | 'contentHash' | 'rowSeq'>): boolean =>
  isIssuedHere(t) && !erasedContent(t) && typeof t.rowSeq === 'number';

/**
 * Is content that arrives now that of an entry a person deleted here while its content was missing? Such a deletion names no content, so no comparison of
 * bytes finds it ({@link erasedBy}), and the content would come back: as a file without a record, or beside the record when that comes again.
 *
 * The deletion is about the file it was made for. That is what comes when no live record stands here, because the deletion took the record away, and when one
 * stands at or below the version the deletion names, without content, that was not made after it. A file that was made after the deletion has its content once
 * its record is here, also with a lower version (two members' counters are not one clock). An older file that a member moved to the path keeps the time it was
 * made, and has its content from a version above the deleted one on. A deletion that names no version refuses none: what it deleted had no record. Times that cannot be
 * compared count as the deleted file.
 */
export function deletedHereWithoutContent(
  t: Pick<HeldFileTombstone, 'issuedHere' | 'contentHash' | 'rowSeq' | 'deletedAt'>, row: StoredFileRow | undefined,
): boolean {
  if (!deletesEntryWithoutContent(t)) return false;
  if (row === undefined || row.deletedAt !== undefined) return true;
  return recordStands(row) && typeof row.sha256 !== 'string' && !isNewerCopy(row.seq, t.rowSeq) && !createdAfter(t, row);
}

/** A peer's deletion that was noted before its file was removed, and is not published yet, as {@link notedDeletionEnded} reads it. */
export type NotedDeletion = Pick<HeldFileTombstone, 'contentHash' | 'issuer' | 'rowSeq'> & { path: string; nothingToErase?: boolean };

/**
 * Did the removal a note announced END, seen from the row that stands at its path now? Yes when no live row stands there (the row is what a removal
 * takes last), and yes when the live one is another file than the one that was to go: it came after the removal. Such a file stays, as it would
 * have stayed had the deletion been published at the first try.
 *
 *  - **A version of the issuer at or below the one the deletion names** is what the deletion is about, whatever its bytes: it goes. A row at version
 *    0 names no version (bytes that arrived before their metadata), so its bytes decide.
 *  - **Other bytes than the note's** are another file ({@link recreatedSince}). A note that had nothing to erase has none to compare: every file came later.
 *  - **A note without a hash whose file had none either** cannot tell, and says no: the page is applied again.
 *
 * What it prevents: a page whose publish failed comes again, finds the file that someone else uploaded at the path meanwhile, and erases it.
 */
export function notedDeletionEnded(note: NotedDeletion, row: StoredFileRow | undefined): boolean {
  if (row === undefined || row.deletedAt !== undefined) return true;
  const aVersionOfTheIssuer = !!note.issuer && row.author?.instanceId === note.issuer && typeof note.rowSeq === 'number' && (row.seq ?? 0) > 0;
  if (aVersionOfTheIssuer) return isNewerVersionByTheIssuer(note, row);
  return note.nothingToErase === true || recreatedSince(note, row);
}

/**
 * Do the tombstones `here` held for a sidecar's parent shadow the sidecar? Pure, over the parent's stored row (`stored`, `undefined`
 * when there is none). A row a soft delete flagged is the deletion itself, not a re-creation, and speaks for nobody.
 *
 * It speaks against the parent when it **erased real content here** (the caller passes only those: {@link erasedContent}), it refuses the content of the
 * record that stands at the parent ({@link deletionSpeaksAgainstRecordHere}, the question the parent's own bytes are asked, by the PARENT row's author and
 * deliverer — never the sidecar row's, whose author is whoever delivered it, which would let every sidecar through) and the parent has not been
 * **re-created** ({@link recreatedSince}). `self` is this instance's id.
 */
export function parentShadows(here: readonly HeldFileTombstone[], stored: StoredFileRow | undefined, self: string): boolean {
  const live = stored !== undefined && stored.deletedAt === undefined ? stored : undefined;
  return here.some(t => !recreatedSince(t, live) && deletionSpeaksAgainstRecordHere(t, live, { from: live?.deliveredBy, self }));
}
