/**
 * Store one file in a space: room for it, staged bytes, metadata, the bytes into the tree, the processing queue, the webhook — in that order, once.
 *
 * Three doors write a file: the REST upload, MCP `write_file`, and `ingest` (a conversation's transcripts). The
 * sequence was written out in the first two and was about to be written a third time. What a hand-written copy
 * drops is the part that looks like bookkeeping: the processing queue (a file stored and never embedded is
 * invisible to recall, and nothing says so) and the webhook (a subscriber never hears of it). They differed on one
 * point already — the REST door swallowed a metadata write failure and answered 2xx, which is the failure that
 * looks like the healthy answer — and here neither door does.
 *
 * **The new bytes reach the tree only after the row that names them committed** (bundle-380, Q-979). Every door stages them outside the
 * tree first (`stageFileBytes`, the chunked door's `stageAssembledChunks`) and hands the staged file to {@link recordStoredFile}, which
 * renames it into place after the row write, under the path lock, and only while the live row still names those bytes. Written into the
 * tree first, a row write that lost its race left the new bytes under the old row and the old bytes gone.
 *
 * No room for the file is thrown as `QuotaError` before a byte is staged, and every door answers it alike (`quota/quota-answer.ts`).
 */
import { sha256Hex } from '../util/sha256-hex.js';
import { stageFileBytes, commitStagedFile, type StagedFile } from './files.js';
import { upsertFileMeta, getFileMeta } from './file-meta.js';
import { bytesShadowed } from './tombstones.js';
import { peerFileKey, resolveSafePathChecked } from './sandbox.js';
import { toDocId } from '../util/paths.js';
import type { AuthorRef } from '../config/types.js';
import { recordAndDispatchFile, type DispatchResult } from './dispatch.js';
import { recordArrivedBytes } from './bytes-arrived.js';
import type { InputFormat } from './converters/pipeline.js';
import { withRoom } from '../quota/space-room.js';
import { fileGrowth } from './file-growth.js';
import { emitWebhookEvent } from '../webhooks/dispatcher.js';
import { withinWriteBound } from '../db/write-bound.js';

/**
 * Are the bytes a PEER is delivering to the upload door the content a held file tombstone erased (bundle-51, Q-229)? Asked
 * by the door for a peer's arrival ONLY — never for a person's upload, which is a new authored version and always succeeds —
 * and answered by it `200 { tombstoned: true }` with nothing stored: an error status would be read by an older sender as a
 * failure, and it would upload the whole file again every cycle.
 *
 * `content` is the body (hashed here) or a way to hash it later (a chunked upload's staged chunks) — either is read only when a
 * tombstone for the path carries a hash to compare it with. The path is the PEER's text, resolved before anything is looked up
 * by it ({@link peerFileKey}, Q-404): `x/../victim` is asked about as `victim`. A tombstone Q-348 counts too — a delete whose
 * bytes are gone and whose publish has not landed — and a path that cannot be looked at throws a retryable `503`
 * ({@link bytesShadowed}). `from` is the peer the token names: whose record stands at the path decides whether another member's deletion still speaks
 * against its content. What it prevents: a peer that still holds a deleted file's bytes bringing them back through the one
 * door the manifest pull and the metadata writer do not guard.
 *
 * @throws RangeError when the path leaves the space — which the door answers `400`, as the write itself would have.
 */
export async function peerBytesShadowed(
  spaceId: string, filePath: string, content: Buffer | { sha256Of: () => Promise<string> }, from: Pick<AuthorRef, 'instanceId'>,
): Promise<boolean> {
  const { key } = await peerFileKey(spaceId, filePath);
  return bytesShadowed(spaceId, key, () => (Buffer.isBuffer(content) ? sha256Hex(content) : content.sha256Of()), from.instanceId);
}

export interface StoreFileMeta {
  description?: string;
  tags?: string[];
  properties?: Record<string, string | number | boolean>;
  ttlDays?: number | null;
}

type Stored = { sha256: string; sizeBytes: number } & DispatchResult;
type StoreOpts = {
  meta?: StoreFileMeta; inputFormat?: InputFormat; contentType?: string; actor?: Record<string, unknown>;
  /**
   * The peer these bytes ARRIVED from, when a peer pushes a file to the upload door. Then the bytes are an arrival,
   * not an upload: recorded by `recordArrivedBytes` (`files/bytes-arrived.ts`: size and hash, the peer as author of a
   * record new here, no seq stamp, and the processing queue by this instance's rules) and `meta` and `actor` are ignored.
   * Stored as an upload, the receiver's copy took this instance's next seq and
   * this instance as the author of a new file, so it tied or outranked the publisher's next description or tag
   * edit, which then never landed (`Q-143` fixed the pull half of the same rule; this is the push half).
   */
  arrivedFrom?: AuthorRef;
};

/** What a step of the record sees: the space, the row's key and the hash of the staged bytes. */
export interface StoreFileStepContext { spaceId: string; path: string; sha256: string }

/**
 * Test seam (after `setMoveStepsForTest`, `files/stored-bytes.ts`): steps run inside the record, so a test can interleave a second writer or
 * a delete, or refuse the row write. `beforeRow` runs before a person's row write (not a peer's arrival), `afterRow` between the row write and
 * the commit, `beforeDispatch` after a commit that placed the bytes, at the instant before the processing dispatch. Production sets none.
 */
export interface StoreFileSteps {
  beforeRow?: (ctx: StoreFileStepContext) => Promise<void>;
  afterRow?: (ctx: StoreFileStepContext) => Promise<void>;
  beforeDispatch?: (ctx: StoreFileStepContext) => Promise<void>;
}
let steps: StoreFileSteps = {};
export function setStoreFileStepsForTest(next: StoreFileSteps | null): void { steps = next ?? {}; }

/**
 * Does the live row at `key` still name the staged bytes, and does the path still resolve where they were staged for? Asked under the path
 * lock, immediately before the rename (`commitStaged`'s `stillValid`): two writers of one path each commit only while the row is THEIRS, so the
 * disk ends with the bytes of the last row write whatever the interleaving, and a delete that landed since leaves nothing to rename over.
 *
 * A row read that fails answers `true`: this write's own row committed moments earlier, and a refusal here would leave that row over the old
 * bytes. A path that no longer resolves inside the space throws, and nothing is renamed.
 */
async function rowStillNames(spaceId: string, givenPath: string, key: string, staged: StagedFile): Promise<boolean> {
  if (await resolveSafePathChecked(spaceId, givenPath) !== staged.abs) return false;
  let row;
  try {
    row = await withinWriteBound(() => getFileMeta(spaceId, key));
  } catch {
    return true;
  }
  return row?.sha256 === staged.file.sha256;
}

/**
 * Record a staged file: its row, then its bytes into the tree, then the processing queue and the webhook. THE step every door that writes a
 * file goes through — `storeFile` below (REST whole upload, MCP `write_file`, the conversation ingest) and the chunked upload, a person's and a
 * peer's alike. A peer's arrival writes its row through `recordArrivedBytes`, the one function the manifest pull goes through as well.
 *
 * ## What it prevents
 *
 * The row is written FIRST and the staged bytes are renamed into place after it committed (`placeBytes`, handed to `recordAndDispatchFile`,
 * which runs it before the dispatch), under the path lock and only while the live row still names them ({@link rowStillNames}). So:
 *
 *  - a row write that loses its race (`RecordWriteRaceLost`) or is refused leaves the tree as the row describes, the old bytes or none, and
 *    the staged file is discarded: the refusal's "nothing was written" is true on every door, first write and overwrite alike;
 *  - two writers of one path end with the last row write's bytes; the one whose commit finds another row discards and dispatches nothing;
 *  - a crash between the row write and the rename leaves the staged file in the temp area, which the boot sweep removes (`sweepStoredTmp`).
 *
 * The staged file is the parameter, not a size and a hash, so a door cannot hand this step bytes it already wrote into the tree.
 */
export async function recordStoredFile(
  spaceId: string, filePath: string, staged: StagedFile, opts: StoreOpts = {},
): Promise<Stored> {
  const { sha256, size: sizeBytes } = staged.file;
  // The path as the door was given it: the re-check under the lock resolves it again as the stage did, and `filePath` is rebound below.
  const givenPath = filePath;
  const placeBytesAt = (key: string) => async (): Promise<boolean> => {
    const ctx = { spaceId, path: key, sha256 };
    await steps.afterRow?.(ctx);
    const placed = await commitStagedFile(spaceId, givenPath, staged, () => rowStillNames(spaceId, givenPath, key, staged));
    if (placed) await steps.beforeDispatch?.(ctx);
    return placed;
  };
  try {
    // A path is a spelling until it is keyed (Q-404): the row, the processing queue and the webhook all name the KEY — a peer's
    // through the resolver, a local caller's through the one canonical key — so a webhook never names a path the listing lacks.
    // Rebound on purpose below, so no later line can name the spelling.
    if (opts.arrivedFrom) {
      // A peer's bytes: the one function every arrival goes through (the row, the processing queue by this instance's rules, the
      // count). No webhook and nothing on the bus: a peer's write is not a user act, as a synced record is not (`if (actor)` below).
      const { key } = await peerFileKey(spaceId, filePath);
      const dispatched = await recordArrivedBytes(spaceId, key, {
        sizeBytes, sha256, door: 'push', from: opts.arrivedFrom, inputFormat: opts.inputFormat, contentType: opts.contentType,
        placeBytes: placeBytesAt(key),
      });
      return { sha256, sizeBytes, ...dispatched };
    }
    filePath = toDocId(filePath);
    const key = filePath;
    // The row is read BEFORE it is written and handed to the dispatcher, inside the one function both doors go through
    // (`recordAndDispatchFile`: its docblock says why that read is the part a hand-written sequence drops).
    const dispatched = await recordAndDispatchFile(spaceId, key, {
      bytes: sizeBytes, inputFormat: opts.inputFormat ?? 'auto', sha256,
      ...(opts.contentType ? { contentType: opts.contentType } : {}),
    }, async () => {
      await steps.beforeRow?.({ spaceId, path: key, sha256 });
      await upsertFileMeta(spaceId, key, sizeBytes, { ...(opts.meta ?? {}), sha256 });
    }, placeBytesAt(key));
    // A write NO ONE made — a call with no actor — emits nothing, on the bus or to a webhook: the rule every record family keeps
    // (`if (actor) emitWebhookEvent`). A person's upload and a tool call carry one. A write whose bytes a later write superseded still
    // fires it: its row did land, as one version of the file.
    if (opts.actor) emitWebhookEvent({ event: 'file.created', spaceId, entry: { path: key, sha256 }, ...opts.actor });
    return { sha256, sizeBytes, ...dispatched };
  } finally {
    // Committed, the staged file is gone and this is a no-op; on every other exit (a lost race, a refused row write, a superseded commit)
    // nothing in the tree is this write's, so the staged file is all there is to take back.
    await staged.file.discard();
  }
}

/** The whole sequence: room for the file, staged bytes, then `recordStoredFile`. */
export async function storeFile(spaceId: string, filePath: string, bytes: Buffer, opts: StoreOpts = {}): Promise<Stored> {
  return withRoom(spaceId, () => fileGrowth(spaceId, filePath, bytes.length, opts), async () => (
    recordStoredFile(spaceId, filePath, await stageFileBytes(spaceId, filePath, bytes), opts)));
}
