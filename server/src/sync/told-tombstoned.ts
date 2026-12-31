/**
 * What a peer has ANSWERED to an offer of ours, remembered so the same offer is not made again to be answered the same way: that it holds a
 * tombstone for the bytes (bundle-51, Q-229), that it refused them (bundle-48, Q-296), and that it kept its own copy.
 * About bytes held here with no record, it remembers one more answer: that the peer has no record of the file either ({@link wasToldNoRecord}).
 *
 * ## One offer
 *
 * An offer is our bytes over the copy the peer lists for the path, or over none ({@link offerOf}). An answer counts for that offer only, and it is
 * forgotten as soon as the path is looked at with another one: other bytes of ours, another copy at the peer, or none. So a peer that lost the
 * file it kept is offered ours, and a file that goes back to bytes the peer once deleted is offered again after another version lay there.
 *
 * ## What it prevents
 *
 * A peer that holds a tombstone for a path answers an upload of the deleted bytes `200 { tombstoned: true }` and stores
 * nothing (`api/files-upload.ts`). The answer is a success — an older sender would read any 4xx as a failure and upload the
 * whole file again every cycle — but the SENDER's manifest comparison still finds the peer without the file, so without a
 * memory of the answer it uploads the same bytes every cycle too: the same cost, with a 200 on it. Told once, it skips the
 * path while the offer is the same, and uploads again the moment the file changes (a new version is not the
 * one the tombstone erased).
 *
 * A REFUSAL is the same shape with a worse bill. A chunked upload is judged at its last chunk (the assembled hash is not the
 * one promised, `x-expected-sha256`), so a file the receiver will refuse costs the whole file before it says so, and the
 * sender's next cycle finds the peer still without the file and sends the whole file again. Refused once, the same offer
 * is not made to the same peer again. A refusal of the PATH (`409 path_unreadable`: the peer cannot look
 * at what it holds there) is about the peer's disk, which its operator can mend: it is remembered for {@link PATH_REFUSAL_FORGET_MS} only, in a
 * memory of its own, so the bytes are offered again after that and never on every cycle.
 *
 * ## What ends "that file was deleted"
 *
 * The peer judges the content by its record (`files/tombstone-shadow.ts`), and by what it holds at that moment. So the answer is about more than our
 * bytes, and it ends when any of that can have changed, or a file would stay unsent for good:
 *  - **our record is sent to it again** (its position here is part of the offer, {@link withRecord}): it judges the record anew;
 *  - **a day to a day and a half has passed** ({@link TOLD_FORGET_MS}): its deletion can be gone, and it does not say so. Then the file is offered again;
 *  - another version of the file, another copy at the peer, or a restart, as for every answer.
 *
 * An answer from before the peer had the file's record is not kept at all. Only the caller knows that (`file-sync.ts`).
 *
 * ## One module, two memories
 *
 * The two are one question asked of two answers (`uploadAnswerMemory`: peer, space, path, offer), kept as two INSTANCES so that a
 * refusal is never read as a tombstone (only `toldTombstoned` has an answer that is too old to count and yet known) and
 * neither can evict the other's entries. A per-answer flag would be one memory answering two questions.
 *
 * ## Why in memory
 *
 * It is a saving, never a rule: a restart forgets it and costs one more upload per path, answered the same way, and nothing
 * is lost. A persisted copy would be one more local field on a replicated row (classified, restored, exported) for a
 * saving that is only ever one request. Bounded (`LruMap`, least recently used out), so a space of ten thousand deleted
 * files costs a fixed amount of memory.
 */
import { LruMap } from '../util/lru-map.js';
import { sha256Hex } from '../util/sha256-hex.js';

const MAX_REMEMBERED = 10_000;

/** One offer: our bytes (`sha256`) over the copy the peer lists for the path (`listed`, its hash), or over none. */
export const offerOf = (sha256: string, listed: string | undefined): string => `${sha256} over ${listed ?? 'none'}`;

/** Did a peer give this answer to an offer: `no`; `yes`; or it `was` given so long ago that it counts no more. */
export type Answered = 'no' | 'yes' | 'was';

/** What a peer answered to the offer of a path in a space: remembered, bounded, forgotten when another offer is asked about. */
export interface UploadAnswerMemory {
  /** Remember that `peerId` gave this answer to `offer` of `path`. */
  note(peerId: string, spaceId: string, path: string, offer: string): void;
  /** Did `peerId` give that answer to exactly this offer of `path`? One given to another offer is forgotten here. */
  ask(peerId: string, spaceId: string, path: string, offer: string): Answered;
  /** Forget what `peerId` answered about `path`. */
  forget(peerId: string, spaceId: string, path: string): void;
  /** Forget everything remembered. For tests. */
  clear(): void;
}

const keyOf = (peerId: string, spaceId: string, path: string): string => JSON.stringify([peerId, spaceId, path]);

/**
 * How long a peer's refusal of a PATH (`409 path_unreadable`: it cannot look at what it holds there) is remembered, ms. The answer is about the
 * peer's disk at that moment, not about the bytes: its operator may mend the permissions, so the same bytes are offered again after this, not
 * on every cycle and not never.
 */
export const PATH_REFUSAL_FORGET_MS = 3_600_000;

/** How long "that file was deleted" counts, ms: a day at least. */
export const TOLD_FORGET_MS = 24 * 3_600_000;
/** And up to this much longer, by the file, ms: a peer that answered for many files in one cycle is not asked about all of them in one cycle again. */
export const TOLD_FORGET_SPREAD_MS = 12 * 3_600_000;

/** The time for one file: always the same for it, and even over many. */
const toldCountsFor = (key: string): number =>
  TOLD_FORGET_MS + Number(BigInt(`0x${sha256Hex(key)}`) % BigInt(TOLD_FORGET_SPREAD_MS));

/** The clock the memories read; a test moves it. */
let clock: () => number = () => Date.now();
/** A test seam only: `null` puts the real clock back. */
export function setUploadAnswerClockForTest(next: (() => number) | null): void { clock = next ?? (() => Date.now()); }

/** One bounded memory of a peer's answers to uploads. Each answer worth remembering has its own instance; `countsFor` is how long one for a key counts, ms. */
export function uploadAnswerMemory(countsFor: (key: string) => number = () => Infinity): UploadAnswerMemory {
  const answers = new LruMap<string, { offer: string; at: number }>(MAX_REMEMBERED);
  return {
    note: (peerId, spaceId, path, offer) => { answers.set(keyOf(peerId, spaceId, path), { offer, at: clock() }); },
    ask: (peerId, spaceId, path, offer) => {
      const key = keyOf(peerId, spaceId, path);
      const answer = answers.get(key);
      if (answer === undefined) return 'no';
      if (answer.offer !== offer) { answers.delete(key); return 'no'; }
      return clock() - answer.at < countsFor(key) ? 'yes' : 'was';
    },
    forget: (peerId, spaceId, path) => { answers.delete(keyOf(peerId, spaceId, path)); },
    clear: () => { answers.clear(); },
  };
}

const told = uploadAnswerMemory(toldCountsFor);
const refused = uploadAnswerMemory();
const refusedPath = uploadAnswerMemory(() => PATH_REFUSAL_FORGET_MS);
const noRecord = uploadAnswerMemory();

/** The offer of a file whose record lies at position `pos` here. A record that is written again gets another one, and is sent again. */
const withRecord = (offer: string, pos: number): string => `${offer} at ${pos}`;

/** Remember that `peerId` answered `offer` of `path` as a deleted file's bytes, when the file's record lay at `pos` here. */
export function noteToldTombstoned(peerId: string, spaceId: string, path: string, offer: string, pos: number): void {
  told.note(peerId, spaceId, path, withRecord(offer, pos));
}

/** Was exactly this offer of `path`, with its record at `pos`, told to be a deleted file's bytes, by `peerId`? `was`: it is time to ask again. */
export function toldTombstoned(peerId: string, spaceId: string, path: string, offer: string, pos: number): Answered {
  return told.ask(peerId, spaceId, path, withRecord(offer, pos));
}

/** Forget what `peerId` told about `path`, for a file that is asked about again. */
export function dropToldTombstoned(peerId: string, spaceId: string, path: string): void { told.forget(peerId, spaceId, path); }

/** Forget everything told. For tests. */
export function forgetToldTombstoned(): void { told.clear(); }

/**
 * Remember that `peerId` did not take `offer` of `path`: about these bytes (`'bytes'`, a 4xx that is not about the moment, or its own copy that it
 * kept), remembered while the offer is the same; or about the path (`'path'`, `409 path_unreadable`), for {@link PATH_REFUSAL_FORGET_MS} only.
 */
export function noteRefusedUpload(peerId: string, spaceId: string, path: string, offer: string, about: 'bytes' | 'path' = 'bytes'): void {
  (about === 'path' ? refusedPath : refused).note(peerId, spaceId, path, offer);
}

/** Did `peerId` not take exactly this offer of `path`, and is the answer still remembered? */
export function wasRefusedUpload(peerId: string, spaceId: string, path: string, offer: string): boolean {
  return refused.ask(peerId, spaceId, path, offer) === 'yes' || refusedPath.ask(peerId, spaceId, path, offer) === 'yes';
}

/** Forget every refusal. For tests. */
export function forgetRefusedUploads(): void { refused.clear(); refusedPath.clear(); }

/** Remember that `peerId` has no record for the file at `path` whose content `sha256` lies here without one (`sync/record-of-a-held-file.ts`). */
export function noteToldNoRecord(peerId: string, spaceId: string, path: string, sha256: string): void {
  noRecord.note(peerId, spaceId, path, sha256);
}

/** Did `peerId` say that it has no record of exactly this content of `path`? A changed hash is another file: asked again. */
export function wasToldNoRecord(peerId: string, spaceId: string, path: string, sha256: string): boolean {
  return noRecord.ask(peerId, spaceId, path, sha256) === 'yes';
}
