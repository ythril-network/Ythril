/**
 * What a peer has ANSWERED to an offer of ours, remembered so the same offer is not made again to be answered the same way: that it holds a
 * tombstone for the bytes (bundle-51, Q-229), that it refused them (bundle-48, Q-296), and that it kept its own copy.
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
 * sender's next cycle finds the peer still without the file and sends the whole file again. Refused once, the same bytes of
 * the same path are not offered to the same peer again until they change. A refusal of the PATH (`409 path_unreadable`: the peer cannot look
 * at what it holds there) is about the peer's disk, which its operator can mend: it is remembered for {@link PATH_REFUSAL_FORGET_MS} only, in a
 * memory of its own, so the bytes are offered again after that and never on every cycle.
 *
 * ## One module, two memories
 *
 * The two are one question asked of two answers (`uploadAnswerMemory`: peer, space, path, offer), kept as two INSTANCES so that a
 * refusal is never read as a tombstone (a tombstone's own `wasToldTombstoned` is what `decideFilePush` reads first) and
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

const MAX_REMEMBERED = 10_000;

/** One offer: our bytes (`sha256`) over the copy the peer lists for the path (`listed`, its hash), or over none. */
export const offerOf = (sha256: string, listed: string | undefined): string => `${sha256} over ${listed ?? 'none'}`;

/** What a peer answered to the offer of a path in a space: remembered, bounded, forgotten when another offer is asked about. */
export interface UploadAnswerMemory {
  /** Remember that `peerId` gave this answer to `offer` of `path`. */
  note(peerId: string, spaceId: string, path: string, offer: string): void;
  /** Did `peerId` give that answer to exactly this offer of `path`? One given to another offer is forgotten here. */
  was(peerId: string, spaceId: string, path: string, offer: string): boolean;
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

/** The clock the memories read; a test moves it. */
let clock: () => number = () => Date.now();
/** A test seam only: `null` puts the real clock back. */
export function setUploadAnswerClockForTest(next: (() => number) | null): void { clock = next ?? (() => Date.now()); }

/** One bounded memory of a peer's answers to uploads. Each answer worth remembering has its own instance; `forgetAfterMs` ages its answers out. */
export function uploadAnswerMemory(opts: { forgetAfterMs?: number } = {}): UploadAnswerMemory {
  const answers = new LruMap<string, { offer: string; at: number }>(MAX_REMEMBERED);
  return {
    note: (peerId, spaceId, path, offer) => { answers.set(keyOf(peerId, spaceId, path), { offer, at: clock() }); },
    was: (peerId, spaceId, path, offer) => {
      const key = keyOf(peerId, spaceId, path);
      const answer = answers.get(key);
      if (answer !== undefined && answer.offer !== offer) { answers.delete(key); return false; }
      return answer !== undefined && (opts.forgetAfterMs === undefined || clock() - answer.at < opts.forgetAfterMs);
    },
    clear: () => { answers.clear(); },
  };
}

const told = uploadAnswerMemory();
const refused = uploadAnswerMemory();
const refusedPath = uploadAnswerMemory({ forgetAfterMs: PATH_REFUSAL_FORGET_MS });

/** Remember that `peerId` answered `offer` of `path` as a deleted file's bytes. */
export function noteToldTombstoned(peerId: string, spaceId: string, path: string, offer: string): void {
  told.note(peerId, spaceId, path, offer);
}

/** Was exactly this offer of `path` told to be a deleted file's bytes, by `peerId`? */
export function wasToldTombstoned(peerId: string, spaceId: string, path: string, offer: string): boolean {
  return told.was(peerId, spaceId, path, offer);
}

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
  return refused.was(peerId, spaceId, path, offer) || refusedPath.was(peerId, spaceId, path, offer);
}

/** Forget every refusal. For tests. */
export function forgetRefusedUploads(): void { refused.clear(); refusedPath.clear(); }
