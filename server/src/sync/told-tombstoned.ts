/**
 * What a peer has ANSWERED about exact bytes, remembered so it is not asked again to answer the same way. About an upload of them: that it
 * holds a tombstone for them (bundle-51, Q-229), and that it refused them (bundle-48, Q-296). About bytes held here with no record: that it
 * has no record of the file either ({@link wasToldNoRecord}).
 *
 * ## What it prevents
 *
 * A peer that holds a tombstone for a path answers an upload of the deleted bytes `200 { tombstoned: true }` and stores
 * nothing (`api/files-upload.ts`). The answer is a success — an older sender would read any 4xx as a failure and upload the
 * whole file again every cycle — but the SENDER's manifest comparison still finds the peer without the file, so without a
 * memory of the answer it uploads the same bytes every cycle too: the same cost, with a 200 on it. Told once, it skips the
 * path while its own hash for it is unchanged, and uploads again the moment the file changes (a new version is not the
 * one the tombstone erased).
 *
 * A REFUSAL is the same shape with a worse bill. A chunked upload is judged at its last chunk (the assembled hash is not the
 * one promised, `x-expected-sha256`), so a file the receiver will refuse costs the whole file before it says so, and the
 * sender's next cycle finds the peer still without the file and sends the whole file again. Refused once, the same bytes of
 * the same path are not offered to the same peer again until they change.
 *
 * A peer that KEPT ITS OWN COPY is asked again only over another copy: what is remembered is our hash together with the one the
 * peer listed for the path at the offer, so a peer that no longer has the file is offered it again.
 *
 * ## One module, one memory for each answer
 *
 * Each is one question (`uploadAnswerMemory`: peer, space, path, hash), kept as an INSTANCE of its own so that a
 * refusal is never read as a tombstone (a tombstone's own `wasToldTombstoned` is what `decideFilePush` reads first) and
 * none can evict another's entries. A per-answer flag would be one memory answering several questions.
 *
 * ## Why in memory
 *
 * It is a saving, never a rule: a restart forgets it and costs one more upload per path, answered the same way, and nothing
 * is lost. A persisted copy would be one more local field on a
 * replicated row (classified, restored, exported) for a saving that is only ever one request. Bounded (`LruMap`, least recently
 * used out), so a space of ten thousand deleted files costs a fixed amount of memory.
 */
import { LruMap } from '../util/lru-map.js';

const MAX_REMEMBERED = 10_000;

/** What a peer answered about the content (`sha256`) of a path in a space: remembered, bounded, forgotten when the content changes. */
export interface UploadAnswerMemory {
  /** Remember that `peerId` gave this answer to an upload of `path` with `sha256`. */
  note(peerId: string, spaceId: string, path: string, sha256: string): void;
  /** Was this exact content of `path` given that answer by `peerId`? A changed hash is a new version: not remembered. */
  was(peerId: string, spaceId: string, path: string, sha256: string): boolean;
  /** Forget the answer about `path`, whatever its hash. */
  forget(peerId: string, spaceId: string, path: string): void;
  /** Forget everything remembered. For tests. */
  clear(): void;
}

const keyOf = (peerId: string, spaceId: string, path: string): string => JSON.stringify([peerId, spaceId, path]);

/** One bounded memory of a peer's answers to uploads. Each answer worth remembering has its own instance. */
export function uploadAnswerMemory(): UploadAnswerMemory {
  const answers = new LruMap<string, string>(MAX_REMEMBERED);
  return {
    note: (peerId, spaceId, path, sha256) => { answers.set(keyOf(peerId, spaceId, path), sha256); },
    was: (peerId, spaceId, path, sha256) => answers.get(keyOf(peerId, spaceId, path)) === sha256,
    forget: (peerId, spaceId, path) => { answers.delete(keyOf(peerId, spaceId, path)); },
    clear: () => { answers.clear(); },
  };
}

const told = uploadAnswerMemory();
const refused = uploadAnswerMemory();
const kept = uploadAnswerMemory();
const noRecord = uploadAnswerMemory();

/** Remember that `peerId` answered an upload of `path` with `sha256` as a deleted file's bytes. */
export function noteToldTombstoned(peerId: string, spaceId: string, path: string, sha256: string): void {
  told.note(peerId, spaceId, path, sha256);
}

/** Was this exact content of `path` told to be a deleted file's, by `peerId`? A changed hash is a new version: not told. */
export function wasToldTombstoned(peerId: string, spaceId: string, path: string, sha256: string): boolean {
  return told.was(peerId, spaceId, path, sha256);
}

/** Forget everything told. For tests. */
export function forgetToldTombstoned(): void { told.clear(); }

/** Remember that `peerId` REFUSED an upload of `path` with `sha256` (a 4xx that is about these bytes, not about the moment). */
export function noteRefusedUpload(peerId: string, spaceId: string, path: string, sha256: string): void {
  refused.note(peerId, spaceId, path, sha256);
}

/** Did `peerId` refuse exactly this content of `path`? A changed hash is a new version: not refused. */
export function wasRefusedUpload(peerId: string, spaceId: string, path: string, sha256: string): boolean {
  return refused.was(peerId, spaceId, path, sha256);
}

/** Forget every refusal. For tests. */
export function forgetRefusedUploads(): void { refused.clear(); }

/** One offer: our bytes over the copy the peer listed for the path, or over none. */
const offerOf = (sha256: string, listed: string | undefined): string => `${sha256} over ${listed ?? 'none'}`;

/** Remember that `peerId` kept its own copy when `sha256` was offered while it listed `listed` for `path`. */
export function noteKeptItsOwn(peerId: string, spaceId: string, path: string, sha256: string, listed: string | undefined): void {
  kept.note(peerId, spaceId, path, offerOf(sha256, listed));
}

/**
 * Did `peerId` keep its own copy at exactly this offer? Other bytes of ours, another copy of the peer or none is a new offer, and ends what was
 * remembered of the earlier one: a peer that goes back to the copy it listed then is offered ours again.
 */
export function hasKeptItsOwn(peerId: string, spaceId: string, path: string, sha256: string, listed: string | undefined): boolean {
  if (kept.was(peerId, spaceId, path, offerOf(sha256, listed))) return true;
  kept.forget(peerId, spaceId, path);
  return false;
}

/** Remember that `peerId` has no record for the file at `path` whose content `sha256` lies here without one (`sync/record-of-a-held-file.ts`). */
export function noteToldNoRecord(peerId: string, spaceId: string, path: string, sha256: string): void {
  noRecord.note(peerId, spaceId, path, sha256);
}

/** Did `peerId` say that it has no record of exactly this content of `path`? A changed hash is another file: asked again. */
export function wasToldNoRecord(peerId: string, spaceId: string, path: string, sha256: string): boolean {
  return noRecord.was(peerId, spaceId, path, sha256);
}
