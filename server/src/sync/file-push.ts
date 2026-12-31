/**
 * Pushing one stored file to a peer's upload door: as one streamed body when the peer takes a body that size, and as a
 * sequence of ranges through the CHUNKED door when it does not (bundle-48, Q-296).
 *
 * ## What it prevents
 *
 * The push read the whole stored file (`readStored`) and sent it as ONE `POST` body. A receiver accepts one body up to its
 * `maxUploadBodyBytes` (50 MiB by default) and answers `413` to anything above it, so a file over the limit was refused by every
 * receiver on every cycle, for ever, and the sender — which cannot tell the refusal from a failure and remembered nothing —
 * read the file whole and sent it whole again each time. The chunked door exists for exactly this (`Content-Range`, up to
 * `maxChunkedUploadBytes`), and no peer ever reached it.
 *
 * ## The rule
 *
 * A file that the peer's single-body limit admits goes as one body, STREAMED from the stored-bytes door (never held whole). A
 * file above it goes as ranges, each under the limit, each carrying the whole file's sha256 in `x-expected-sha256` — the header the
 * chunked door binds to the assembly and refuses a different assembly by (`api/files-upload.ts`) — and each held in memory one at
 * a time, never the file. The peer's limit is LEARNED, not guessed: the first range is small enough for any receiver
 * ({@link PROBE_BYTES}), and the door answers every range with the limit it enforces (`maxBodyBytes`), which is remembered per peer
 * ({@link peerBodyLimits}). A receiver that does not say (an older one) is sent ranges of {@link UNANNOUNCED_RANGE_BYTES} and a `413`
 * on a range halves it and sends that range again — ranges are idempotent at the receiver, so a smaller second try is safe.
 *
 * ## What it does not do
 *
 * It does not talk to the network: the caller hands it `send`, the one place that holds the endpoint, the credentials and the
 * transfer budget (`file-sync.ts`). That keeps the budget of a whole-file call in one spelling and lets this be run without a peer.
 */
import { pipeline, Readable } from 'node:stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { openStoredRead } from '../files/stored-bytes.js';
import { LruMap } from '../util/lru-map.js';
import { sha256Tap } from '../util/sha256-tap.js';
import { PATH_UNREADABLE_CODE } from '../files/unreadable-paths.js';
import { NO_ROOM_STATUS } from '../quota/quota-answer.js';

/** One request to the peer's upload door: what `send` is given. */
export interface UploadRequest {
  /** Headers of this request beyond the credentials and the content type (`Content-Range`, `x-expected-sha256`, `Content-Length`). */
  headers: Record<string, string>;
  body: Buffer | WebReadableStream<Uint8Array>;
}

/** The peer's answer: its status and the JSON it sent (`{}` when it sent none). */
export interface UploadAnswer { status: number; json: Record<string, unknown> }

/** Sends one request to the peer's upload door for the file being pushed. Throws on a transport failure. */
export type SendUpload = (req: UploadRequest) => Promise<UploadAnswer>;

/** What became of one file's push. */
export type PushOutcome =
  /** The peer has the bytes (or ignored them as its own to derive, `{ ignored: 'instance-local' }`): record the base and stop. */
  | { kind: 'delivered' }
  /** The peer holds a tombstone that erased exactly these bytes and stored nothing (`200 { tombstoned: true }`). */
  | { kind: 'tombstoned' }
  /**
   * The peer kept its own copy (Q-410): its file changed there too, so ours landed beside it as a conflict copy (`200 { conflict }`), or we
   * sent the version both last held while its copy moved on (`200 { skipped: 'older' }`). Not a delivery: no agreed hash is recorded, or
   * the next pull would take the peer's version for a change of its own and overwrite ours here.
   */
  | { kind: 'kept' }
  /**
   * The peer refused THESE BYTES (`about: 'bytes'`: a hash that is not the one promised, a malformed range; the same bytes will be refused again), or
   * the PATH (`about: 'path'`: it cannot look at it, `409 path_unreadable`; refused again until the peer's disk is mended).
   */
  | { kind: 'refused'; about: 'bytes' | 'path'; status: number; error: string | undefined }
  /** The peer has no room for the file (a storage limit, `507`): nothing is wrong with it, and it is offered again next cycle (Q-982). */
  | { kind: 'no-room' }
  /** Not delivered, and not because of the bytes: a status about the moment (rate, auth, a server error). Tried again next cycle. */
  | { kind: 'failed'; status: number; error: string | undefined };

/**
 * The first range of a chunked push, and the largest body sent to a peer whose limit is not known yet: small enough that no sane
 * `maxUploadBodyBytes` refuses it, large enough that most of a small file is one request.
 */
export const PROBE_BYTES = 64 * 1024;

/** The range size used against a peer that does not announce its limit (an older release): under the 50 MiB default, in memory one at a time. */
export const UNANNOUNCED_RANGE_BYTES = 8 * 1024 * 1024;

/** The ceiling of one range held in memory, whatever limit the peer announces. */
export const MAX_RANGE_BYTES = 16 * 1024 * 1024;

/** A range is never halved below this: a peer that refuses a body this small refuses every body. */
const MIN_RANGE_BYTES = 4 * 1024;

const MAX_PEERS = 1_000;

/**
 * The single-body limit each peer has announced (`maxBodyBytes` in the chunked door's answers), by the peer's instance id. In
 * memory and bounded: a restart forgets it and costs the first large file per peer one probe range.
 */
const peerBodyLimits = new LruMap<string, number>(MAX_PEERS);

/** Forget every learned limit. For tests. */
export function forgetPeerBodyLimits(): void { peerBodyLimits.clear(); }

const isLimit = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= MIN_RANGE_BYTES;

/**
 * Takes an exact number of bytes at a time from a stream, keeping what it read past it for the next take: the window a range is
 * built from. Holds one range and a stream chunk, never the file.
 */
class RangeReader {
  private spare: Buffer = Buffer.alloc(0);
  private readonly it: AsyncIterator<Buffer | string>;
  constructor(source: Readable) { this.it = source[Symbol.asyncIterator](); }

  /** Up to `n` bytes: fewer only at the end of the stream. */
  async take(n: number): Promise<Buffer> {
    const parts: Buffer[] = [];
    let have = 0;
    if (this.spare.length > 0) { parts.push(this.spare); have = this.spare.length; this.spare = Buffer.alloc(0); }
    while (have < n) {
      const next = await this.it.next();
      if (next.done) break;
      const chunk = Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value);
      parts.push(chunk);
      have += chunk.length;
    }
    const all = parts.length === 1 ? parts[0]! : Buffer.concat(parts, have);
    if (all.length <= n) return all;
    this.spare = all.subarray(n);
    return all.subarray(0, n);
  }

  /** Put back bytes that were taken and not sent (a range the peer found too large goes again, smaller). */
  giveBack(bytes: Buffer): void { this.spare = this.spare.length === 0 ? bytes : Buffer.concat([bytes, this.spare]); }
}

const errorOf = (answer: UploadAnswer): string | undefined => typeof answer.json['error'] === 'string' ? answer.json['error'] : undefined;

/** The peer put the file together and its hash is not the one that was promised. */
const WRONG_HASH = 422;

/**
 * Whether the peer says that the BYTES are what it refused, so asking again with the same bytes asks for the same refusal. Every release gives its reason
 * with these statuses: one without a reason is the answer of something in between, such as a proxy, and says nothing about the file.
 */
const aboutTheBytes = (answer: UploadAnswer): boolean => (answer.status === 400 || answer.status === WRONG_HASH) && errorOf(answer) !== undefined;

/**
 * Whether an answer is a refusal about what was sent, and of what: its bytes ({@link aboutTheBytes}) or the path the peer cannot look at
 * ({@link PATH_UNREADABLE_CODE}: a statement about THE PATH, so the same bytes sent again are answered the same way for as long as the path stays
 * unreadable, which its operator can end: the caller remembers it for a while, not for good, `sync/told-tombstoned.ts`). A `409` with any other
 * code (a destination a file blocks, `path_blocked`) is about the moment and is tried again next cycle; `null` is no refusal.
 */
const refusalOf = (answer: UploadAnswer): 'bytes' | 'path' | null =>
  aboutTheBytes(answer) ? 'bytes' : answer.status === 409 && answer.json['code'] === PATH_UNREADABLE_CODE ? 'path' : null;

/**
 * Does the answer itself say that the peer dealt with the file? Every release names the stored file's hash, and one that derives the file itself says that
 * it ignored it. Only that is a delivery and sets the agreed hash; a success status alone is none, and neither is the hash of other bytes than the ones we
 * hold (`sha256`): the file changed while it was read, or on the way. Returns what is wrong with the answer, or null.
 */
function whyNotTaken(answer: UploadAnswer, sha256: string): string | null {
  if (answer.json['ignored'] !== undefined || answer.json['sha256'] === sha256) return null;
  return typeof answer.json['sha256'] === 'string' ? 'the peer stored other bytes than this file has' : 'the answer does not say that the file was stored';
}

/**
 * Is this an answer for the whole file, whichever range it came to? A peer that still holds the ranges of an earlier try has the file complete with the
 * first one of this try and answers for the file then. The answer to a range alone (`202 { received }`) carries none of these in any release.
 */
const answersForTheFile = (answer: UploadAnswer): boolean =>
  ['sha256', 'ignored', 'tombstoned', 'conflict', 'skipped'].some(field => answer.json[field] !== undefined);

/** The outcome of an answer to the request that completed an upload (or the only request of one) of the file with hash `sha256`. */
function settled(answer: UploadAnswer, sha256: string): PushOutcome {
  if (answer.status >= 200 && answer.status < 300) {
    if (answer.json['tombstoned'] === true) return { kind: 'tombstoned' };
    if (answer.json['conflict'] !== undefined || answer.json['skipped'] !== undefined) return { kind: 'kept' };
    const wrong = whyNotTaken(answer, sha256);
    return wrong === null ? { kind: 'delivered' } : { kind: 'failed', status: answer.status, error: wrong };
  }
  // By the status alone: whatever stands between the two and answers an upload with this one has no room for it either.
  if (answer.status === NO_ROOM_STATUS) return { kind: 'no-room' };
  const about = refusalOf(answer);
  return about !== null
    ? { kind: 'refused', about, status: answer.status, error: errorOf(answer) }
    : { kind: 'failed', status: answer.status, error: errorOf(answer) };
}

/**
 * Push the stored file at `abs` (`size` plaintext bytes, hash `sha256`) to `peerId`'s upload door through `send`. `onSent` is told the hash of what the peer
 * may store from now on, before its answer is known: of the bytes that left, which are not the listed ones where the file changed since.
 * `inRanges`: the peer may well refuse this file, so it goes in ranges whatever its size: the answer to the first one says so, and costs one range and
 * not the file. An empty file has no range and goes as one body.
 * Throws only what `send` throws (a transport failure) or `openStoredRead` does (a file that cannot be read): the outcome of a
 * peer's answer is a value.
 */
export async function pushStoredFile(args: {
  peerId: string; abs: string; size: number; sha256: string; send: SendUpload; onSent?: (sha256: string) => void; inRanges?: boolean;
}): Promise<PushOutcome> {
  const { peerId, abs, size, sha256, send, onSent = () => {}, inRanges = false } = args;
  const known = peerBodyLimits.get(peerId);
  // Before the first byte goes: the file can be changed and deleted here while the peer still takes this version. In ranges the peer takes no other assembly
  // than this hash, and any range can complete one, because it may hold ranges of an earlier try.
  onSent(sha256);
  if (size === 0 || (!inRanges && size <= (known ?? PROBE_BYTES))) {
    const whole = await sendWhole(abs, size, send, onSent);
    if (whole.status !== 413) return settled(whole, sha256);
    // The peer's limit is lower than what it last announced (or than the probe): forget it and go through the chunked door,
    // which answers with the limit in force now.
    peerBodyLimits.delete(peerId);
  }
  return sendRanges(peerId, abs, size, sha256, send);
}

/** One streamed body, never held whole: the stored file's plaintext as the request body, its length as the `Content-Length`. */
async function sendWhole(abs: string, size: number, send: SendUpload, onSent: (sha256: string) => void): Promise<UploadAnswer> {
  const source = await openStoredRead(abs);
  // What leaves can be another version than the listed one, because the file may change between the two. Told when the last byte of the listed size is read,
  // not at the end of the stream: a peer that answers at once is done before that, and its answer closes the stream.
  const tap = sha256Tap({ size, onWhole: onSent });
  // A failure to read reaches the request through the tap, and the request is what fails: nothing is left to do with it here.
  const body = pipeline(source, tap, () => {});
  try {
    return await send({ headers: { 'Content-Length': String(size) }, body: Readable.toWeb(body) as WebReadableStream<Uint8Array> });
  } finally {
    source.destroy();
    tap.destroy();
  }
}

/** The ranges of a file, in order, each under what the peer takes, each carrying the whole file's hash. */
async function sendRanges(peerId: string, abs: string, size: number, sha256: string, send: SendUpload): Promise<PushOutcome> {
  const source = await openStoredRead(abs);
  try {
    const reader = new RangeReader(source);
    let start = 0;
    let window = Math.min(peerBodyLimits.get(peerId) ?? PROBE_BYTES, MAX_RANGE_BYTES);
    let first = true;
    while (start < size) {
      // The first range is always the probe's size, so the ranges of one file tile the same way whatever the peer's limit was
      // when this attempt began (the receiver keeps what an earlier attempt staged, by offset).
      const want = Math.min(first ? PROBE_BYTES : window, window, size - start);
      const bytes = await reader.take(want);
      if (bytes.length === 0) throw new Error(`the file ended at ${start} of ${size} bytes: it changed while it was being pushed`);
      const answer = await send({
        headers: {
          'Content-Range': `bytes ${start}-${start + bytes.length - 1}/${size}`,
          'Content-Length': String(bytes.length),
          'x-expected-sha256': sha256,
        },
        body: bytes,
      });
      if (answer.status === 413 && bytes.length > MIN_RANGE_BYTES) {
        // Too large for this peer's single-body limit: this same range goes again at half the size.
        reader.giveBack(bytes);
        window = Math.max(MIN_RANGE_BYTES, Math.floor(bytes.length / 2));
        first = false;
        continue;
      }
      first = false;
      // A wrong hash before the last range is about ranges that an earlier try left there: the peer drops them with this answer and never got to see this
      // file. Taken for a refusal of these bytes, the file would not be offered again.
      if (answer.status === WRONG_HASH && start + bytes.length < size) return { kind: 'failed', status: answer.status, error: errorOf(answer) };
      if (answer.status < 200 || answer.status >= 300 || answersForTheFile(answer)) return settled(answer, sha256);
      start += bytes.length;
      // The completing request answers with the stored file's hash; a bare `received` after the last range is a peer that did not complete it.
      if (start >= size) return settled(answer, sha256);
      const announced = answer.json['maxBodyBytes'];
      window = isLimit(announced) ? Math.min(announced, MAX_RANGE_BYTES) : Math.min(window === PROBE_BYTES ? UNANNOUNCED_RANGE_BYTES : window, MAX_RANGE_BYTES);
      if (isLimit(announced)) peerBodyLimits.set(peerId, announced);
    }
    throw new Error('an empty file was sent through the chunked door');
  } finally {
    source.destroy();
  }
}
