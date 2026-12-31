/**
 * `POST /api/files/:spaceId` — write a file, in its own module.
 *
 * G-4: `api/files.ts` is a frozen god-file at 642 code lines, and this route is 196 of them — by far its
 * largest body, and the one with the most going on: raw bytes or JSON, chunked uploads with a Content-Range,
 * a quota check, a proxy-space write target, a TTL, a media dispatch and a webhook. Nothing else in the file
 * references it, which is what makes a route the easiest thing there to move.
 *
 * The precedent is `spaces-reembed.ts`, and the division is the same: this module is the HTTP shape —
 * validate, delegate, report — while the writing, chunk assembly, quota and dispatch stay one layer out in
 * `files/`.
 *
 * The four request helpers it shares with the routes that stayed went SIDEWAYS into `files-request.ts` rather
 * than travelling with it. Taking them would have left a copy behind, and one rule with two implementations
 * is the defect this repo produces most.
 */

import type { Router, Request, Response, NextFunction } from 'express';
import express from 'express';
import { globalRateLimit } from '../rate-limit/middleware.js';
import { requireSpaceAuth, denyReadOnly } from '../auth/middleware.js';
import { getConfig } from '../config/loader.js';
import { resolveSafePath, resolveSafePathChecked, assertNoSymlinkEscape, fileKeyOf } from '../files/sandbox.js';
import { isInstanceLocalFile } from '../sync/file-conflict.js';
import { existingEntryUnreadable, PATH_UNREADABLE_CODE } from '../files/unreadable-paths.js';
import { countFileArrival } from '../files/bytes-arrived.js';
import { decodeContent } from '../files/content-encoding.js';
import {
  parseContentRange, storeChunk, assembleChunks, stageAssembledChunks, hashStagedChunks, discardStagedChunks, UploadPartsDoNotFit,
} from '../files/chunks.js';
import { StoredFileUnreadable } from '../files/stored-bytes.js';
import { StreamVerificationError } from '../util/sha256-tap.js';
import { assertDestinationReachable, isPathBlocked } from '../files/destination.js';
import { QuotaError, invalidateUsageCache } from '../quota/quota.js';
import { notePushedFile } from '../sync/waits-for-room.js';
import type { CompleteUpload } from '../files/upload-room.js';
import type { Growth } from '../quota/room-ledger.js';
import { withHeldRoom, withRoom } from '../quota/space-room.js';
import { fileGrowth } from '../files/file-growth.js';
import { storeFile, recordStoredFile, peerBytesShadowed, type StoreFileMeta } from '../files/store-file.js';
import { isMediaFormat, type InputFormat } from '../files/converters/pipeline.js';
import { primitivePropertyError } from '../brain/property-values.js';
import { webhookToken, parseTtlDaysQuery, requireWritePath, enforceSizeLimit } from './files-request.js';
import { callerPeerAuthor } from './sync/_shared.js';
import { tagsError } from '../util/request-bounds.js';
import { sendCaughtFailure } from './send-failure.js';
import { RequestRefusal } from '../util/errors.js';
import { refusePeerWrite, refusePeerFileDoor } from './sync/_shared.js';
import { createHash } from 'node:crypto';
import { decidePeerCopy, heldConflictCopies, openCopyMayHold, recordFileConflict, recordSyncBase, showHeldCopy, type HeldCopy } from '../sync/file-agreement.js';
import { conflictCopyPath } from '../sync/file-conflict.js';
import { bytesPresent, writeStored } from '../files/stored-bytes.js';
import { storedAbsOf } from '../files/held-spelling.js';
import { storedHashOf } from '../files/manifest.js';
import { isTimeBoundEnded, withinFsBound } from '../util/time-bound.js';
import { admitSpaceWrite } from '../spaces/space-write-gate.js';

/**
 * The actor an upload is made by: the calling token for a person, and NOTHING for a peer. A peer's byte push is a synced write,
 * not a user act, and the one rule for what emits is "no actor, no emit" (`if (actor)`, as every record family keeps it): a door
 * that handed a peer's token over as the actor made `file.created` fire at the operator's integrators for a file a peer wrote.
 * Both upload shapes (single, chunked) take it from here, so neither can pass the token to an arrival.
 */
function uploadActor(req: Request, arrivedFrom: unknown): { actor?: Record<string, unknown> } {
  return arrivedFrom ? {} : { actor: webhookToken(req) as Record<string, unknown> };
}

/** The single-body limit when `maxUploadBodyBytes` is not configured (what the raw parser has always defaulted to: 50 MiB). */
const DEFAULT_UPLOAD_BODY_BYTES = 50 * 1024 * 1024;

/**
 * The size of one request body this door accepts: the raw parser's limit, and what every chunked answer tells the sender
 * (`maxBodyBytes`), so a peer pushing a file above it can size its ranges under the limit instead of finding it by a `413`
 * (`sync/file-push.ts`). One definition, so the number a caller is told is the number that is enforced.
 */
function uploadBodyLimit(): number {
  return getConfig().maxUploadBodyBytes ?? DEFAULT_UPLOAD_BODY_BYTES;
}

/** The header a chunked upload carries the sha256 of the WHOLE file in: 64 hex digits, or the request is malformed. */
const EXPECTED_HASH_HEADER = 'x-expected-sha256';

// The refusal a peer-bound token earns for sending file metadata on the upload. A peer's metadata arrives by metadata sync (GET /filemeta), authored
// and converged by seq; an upload that carries it is a bug on the sender's side or a way to write a record as this instance's own upload.
const PEER_UPLOAD_METADATA_REASON = 'A peer\'s file metadata arrives by metadata sync, never on the upload: send the bytes alone, without description, tags, properties or ttlDays.';

// Whether this request carries file metadata: a JSON body naming description, tags or properties, or a ttlDays in the query (any request shape).
// A raw body is bytes and carries none; a chunked body is always raw bytes, so only its query is looked at.
function carriesFileMetadata(req: Request): boolean {
  if (req.query?.['ttlDays'] !== undefined) return true;
  const body = req.body as Record<string, unknown> | Buffer | undefined;
  if (body === undefined || body === null || Buffer.isBuffer(body) || typeof body !== 'object') return false;
  return body['description'] !== undefined || body['tags'] !== undefined || body['properties'] !== undefined;
}

/**
 * The hash a chunked upload promises (`x-expected-sha256`), lowercase: `undefined` when the header is absent (any client that
 * does not promise one is assembled as before), `null` when it is present and is not a sha256 — a malformed promise is refused,
 * not read as no promise, or a typo would switch the check off.
 */
function expectedHashOf(req: Request): string | null | undefined {
  const raw = req.headers[EXPECTED_HASH_HEADER];
  if (raw === undefined) return undefined;
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === 'string' && /^[0-9a-fA-F]{64}$/.test(value.trim()) ? value.trim().toLowerCase() : null;
}

/** The status a decided peer push is answered with (a conflict copy, a skipped older version): not an error, so a sender stops resending. */
const PEER_COPY_DECIDED_STATUS = 200;
/** The answer to parts that do not fit together. Never `400`: it is about the parts, and a sending peer reads `400` as a refusal of the bytes. */
const PARTS_DO_NOT_FIT_STATUS = 409;

/** The longest an upload waits for the look at the copies kept already. It is short beside the ten minutes a sender waits for its whole answer. */
const KEPT_COPY_LOOK_BOUND_MS = 30_000;

/** What a look at a space's stored files answers; `undefined` when it took too long. */
async function withinTheLook<T>(what: string, look: () => Promise<T>): Promise<T | undefined> {
  try {
    return await withinFsBound(look, KEPT_COPY_LOOK_BOUND_MS, what);
  } catch (err) {
    if (isTimeBoundEnded(err)) return undefined;
    throw err;
  }
}

/** The copy in their open conflict that holds the peer's version of the file at `key` already; `undefined` when none does, or the look took too long. */
async function keptCopyOf(spaceId: string, key: string, sha256: string, peerId: string, size: number): Promise<HeldCopy | undefined> {
  const kept = await withinTheLook(`the look for a kept conflict copy in space ${spaceId}`,
    () => heldConflictCopies(spaceId, peerId, [{ key, sha256 }], copy => storedHashOf(spaceId, copy, size)));
  return kept?.(key, sha256);
}

/**
 * What a peer's version of the file at `key` becomes here, as {@link decidePeerCopy} reads it from the file's record. Where the record names a version
 * that a copy in an open conflict holds, the file itself says whether it is that version: a choice that stopped before its version was in place
 * (`files/chosen-version.ts`) left such a record over a file that is still ours. Asked wherever the peer's bytes would take the file's place. A look
 * that took too long keeps the version beside ours, which loses neither.
 */
async function decideCopyByTheFile(spaceId: string, key: string, sha256: string, peerId: string): ReturnType<typeof decidePeerCopy> {
  const decided = await decidePeerCopy(spaceId, key, sha256, peerId);
  const { action, sameBytes, ours } = decided;
  if (!ours || !(sameBytes || action === 'replace') || !await openCopyMayHold(spaceId, key, ours.sha256)) return decided;
  const holdsIt = await withinTheLook(`the look at a file in conflict in space ${spaceId}`,
    async () => !await bytesPresent(await storedAbsOf(spaceId, key)) || await storedHashOf(spaceId, key, ours.sizeBytes) === ours.sha256);
  return holdsIt ? decided : { action: 'conflict-copy', sameBytes: false };
}

/**
 * A peer's bytes for a path that holds a live file, decided as the pull decides them (`decidePeerCopy`, Q-410): answers the request and
 * returns true when the bytes are NOT to be stored over the path — the same bytes or an older version (`200 { skipped }`), or other bytes
 * over a version that is not the agreed one, which are written beside it as a conflict copy by `writeCopy` (`200 { conflict: { path } }`), or named
 * there without a write while a copy of this very version lies here already.
 * Returns false when the upload goes on as before: no live file, or ours is still the agreed version. `200`, never `409`: a sender reads
 * any error as a failed transfer and uploads the same bytes every cycle, the reason this door answers `200` for an instance-local path.
 */
async function answeredPeerCopy(
  res: Response, spaceId: string, filePath: string, sha256: string, from: { instanceId: string; instanceLabel: string },
  writeCopy: (copy: string, abs: string) => Promise<void>, bytes: { size: number; networkId: string | undefined },
): Promise<boolean> {
  const { key } = fileKeyOf(spaceId, filePath);
  const { action, sameBytes } = await decideCopyByTheFile(spaceId, key, sha256, from.instanceId);
  // The same bytes go on as an arrival always did: re-sending them is how a file whose processing failed or never ran is processed again.
  if (action === 'write' || action === 'replace' || sameBytes) return false;
  if (action === 'skip') {
    res.status(PEER_COPY_DECIDED_STATUS).json({ path: filePath, sha256, skipped: 'older' });
    return true;
  }
  const peer = { instanceId: from.instanceId, label: from.instanceLabel };
  // The network is the sender's word: the writer records it only where this instance's config says it carries the space with the sender (Q-84).
  const facts = { networkId: bytes.networkId, size: bytes.size, sha256 };
  const kept = await keptCopyOf(spaceId, key, sha256, from.instanceId, bytes.size);
  if (kept !== undefined) {
    await showHeldCopy(spaceId, key, kept, peer, facts);
    res.status(PEER_COPY_DECIDED_STATUS).json({ path: filePath, sha256, conflict: { path: kept.path } });
    return true;
  }
  const copy = conflictCopyPath(key, from.instanceLabel, new Date());
  await writeCopy(copy, await resolveSafePathChecked(spaceId, copy));
  // It had room, as a file that is stored over ours has: nothing of this size waits for it any more.
  notePushedFile(spaceId, from.instanceId, bytes.size, false);
  await recordFileConflict(spaceId, key, copy, peer, facts);
  res.status(PEER_COPY_DECIDED_STATUS).json({ path: filePath, sha256, conflict: { path: copy } });
  return true;
}

/**
 * What a peer's upload in parts brings when it does not take the place of ours: the whole file as a conflict copy, or nothing when that very version
 * lies here already, or is an older one than ours and only skipped. `undefined` when it is stored at the path. This is so at the call: it is
 * asked at the first part, at the next one after a limit was set, and once more when all are here, right before the same is decided for good
 * ({@link answeredPeerCopy}). Without a promised hash it counts as other bytes than ours, and as a version that is new here.
 */
async function growthBesideOurs(
  spaceId: string, filePath: string, sha256: string | undefined, from: { instanceId: string }, size: number,
): Promise<Growth | undefined> {
  const { key } = fileKeyOf(spaceId, filePath);
  const { action, sameBytes } = await decideCopyByTheFile(spaceId, key, sha256 ?? '', from.instanceId);
  if (sameBytes) return undefined;
  if (action === 'skip') return { files: 0 };
  if (action !== 'conflict-copy') return undefined;
  const isKept = sha256 !== undefined && await keptCopyOf(spaceId, key, sha256, from.instanceId, size) !== undefined;
  return { files: isKept ? 0 : size };
}

/** The network a pushing peer says its upload goes over (`?networkId=`), or undefined: a claim, which the conflict writer checks. */
const senderNetworkOf = (req: Request): string | undefined =>
  (typeof req.query?.['networkId'] === 'string' && req.query['networkId'] !== '' ? req.query['networkId'] : undefined);

/**
 * Attach the upload route to the file-store router.
 *
 * Registered by `api/files.ts` rather than exporting a router of its own, so the path prefix and the router's
 * middleware order stay in one place — a second router mounted at the same prefix is how two routes come to
 * disagree about which guards ran.
 */
export function registerUploadRoute(router: Router): void {
  // Write a file. Accepts raw bytes (any non-JSON Content-Type) or
  // JSON { content: string, encoding?: 'utf8' | 'base64' }.
  router.post(
    '/:spaceId',
    globalRateLimit,
    requireSpaceAuth,
    denyReadOnly,
    enforceSizeLimit,
    // Raw-body capture for non-JSON content types
    (req: Request, res: Response, next: NextFunction): void => {
      if (req.is('application/json')) { next(); return; }
      express.raw({ type: '*/*', limit: uploadBodyLimit() })(req, res, next);
    },
    async (req, res) => {
      const request = requireWritePath(req, res);
      if (request === null) return;
      const { spaceId: targetSpace, path: filePath } = request;
      // A peer token writes only a space a network shared with it carries, and only where the network lets it push here (Q-244).
      if (refusePeerFileDoor(res, targetSpace, req.authToken, 'write', req.query['networkId'])) return;
      const cfg = getConfig();
      // A peer pushing a file it holds (sync/file-sync.ts) delivers an ARRIVAL, recorded as the peer's — see
      // `arrivedFrom` in files/store-file.ts. Both branches below pass it.
      const arrivedFrom = callerPeerAuthor(req.authToken as Record<string, unknown> | undefined);

      // A path that is instance-local (`isInstanceLocalFile`: a conversion's sidecar, a conflict copy, a retired per-type schema file, a legacy
      // read spill — no instance sends one) is not stored when a PEER offers it — each instance derives them by its own
      // configuration. Answered `200`, not an error: an older sender reads
      // an error as a failure and uploads the file again every cycle, and `200` is what lets it record a base and stop. Asked by the
      // KEY (`x/../_converted/y` is `_converted/y`), before the body is looked at or anything is staged; a person's upload is never asked.
      if (arrivedFrom) {
        let key: string;
        let keyAbs: string;
        try { ({ key, abs: keyAbs } = fileKeyOf(targetSpace, filePath)); } catch (err) {
          if (err instanceof RequestRefusal) { res.status(400).json({ error: err.message }); return; }
          throw err;
        }
        if (isInstanceLocalFile(key)) {
          countFileArrival('push', 'ignored_instance_local');
          res.status(200).json({ ignored: 'instance-local' });
          return;
        }
        // A path whose existing entry this instance cannot look at (a permission refused on the file or a directory above it, an I/O fault) cannot be
        // judged: it is not known whether the pushed bytes replace, conflict with or duplicate what is there. Answered `409 path_unreadable` BEFORE the
        // body is read (one `lstat`, no hash of existing bytes): the sender reads it as a refusal about the path and stops sending the same file
        // every cycle (`sync/file-push.ts`). The answer names no path and no errno. A person's upload is never asked.
        if (await existingEntryUnreadable(keyAbs)) {
          res.status(409).json({ error: 'The path cannot be looked at here, so the push was not taken', code: PATH_UNREADABLE_CODE });
          return;
        }
      }

      // ── Chunked upload (Content-Range) ───────────────────────────────────
      const range = parseContentRange(req.headers['content-range'] as string | undefined);
      // A peer's metadata is refused before anything is staged: for a chunked upload the query (ttlDays) is on every range, so the FIRST one is turned
      // away (and any later one, should a sender add it midway) and no range is staged or counted against the quota.
      if (arrivedFrom && carriesFileMetadata(req)) {
        res.status(400).json({ error: PEER_UPLOAD_METADATA_REASON });
        return;
      }
      if (range) {
        if (!Buffer.isBuffer(req.body)) {
          res.status(400).json({ error: 'Chunked upload requires raw bytes (not JSON)' });
          return;
        }
        const expectedLen = range.end - range.start + 1;
        if (req.body.length !== expectedLen) {
          res.status(400).json({ error: `Chunk size mismatch: Content-Range says ${expectedLen} bytes but body is ${req.body.length}` });
          return;
        }

        // Bound the declared assembled size — Content-Range totals were previously
        // unlimited, letting a client stage arbitrarily large uploads.
        const maxChunkedTotal = cfg.maxChunkedUploadBytes ?? 10 * 1024 ** 3;
        if (range.total > maxChunkedTotal) {
          res.status(413).json({ error: `Declared upload size ${range.total} exceeds the maximum of ${maxChunkedTotal} bytes` });
          return;
        }

        // The hash the sender promises for the WHOLE file, bound to the assembly below (a malformed promise is refused, never read
        // as none: a typo would otherwise switch the check off).
        const expectedSha256 = expectedHashOf(req);
        if (expectedSha256 === null) {
          res.status(400).json({ error: `${EXPECTED_HASH_HEADER} must be the 64-hex-digit sha256 of the whole file` });
          return;
        }

        const firstChunk = range.start === 0;
        // A peer's bytes that a tombstone erased are asked about at the FIRST range, by the path and the hash it promises, so a file
        // the receiver would only discard at its last range is turned away before any range is staged or room is held for it
        // (the last range's own check, below, stays: it hashes what was actually staged and is the authoritative one).
        try {
          if (arrivedFrom && firstChunk && expectedSha256 !== undefined
            && await peerBytesShadowed(targetSpace, filePath, { sha256Of: async () => expectedSha256 }, arrivedFrom)) {
            res.status(200).json({ tombstoned: true });
            return;
          }
        } catch (err) {
          if (err instanceof RequestRefusal) { res.status(400).json({ error: err.message }); return; }
          throw err;
        }
        const contentType = req.headers['content-type'];
        let room: CompleteUpload | undefined;
        // Whether the upload was promised no room because a deletion refuses it. That answer stays: a record that lands before the file is put together
        // can let the same bytes pass, and they would be stored in room that nobody asked for. They are stored when the sender offers them again.
        let refusedForRoom = false;
        const roomFor = async (): Promise<Growth> => {
          refusedForRoom = arrivedFrom !== undefined && expectedSha256 !== undefined
            && await peerBytesShadowed(targetSpace, filePath, { sha256Of: async () => expectedSha256 }, arrivedFrom);
          if (refusedForRoom) return { files: 0 };
          return (arrivedFrom && await growthBesideOurs(targetSpace, filePath, expectedSha256, arrivedFrom, range.total))
            ?? fileGrowth(targetSpace, filePath, range.total, contentType ? { contentType } : {});
        };
        try {
          // A destination a file blocks is refused at the FIRST range, before a byte is staged, and again before the assembly
          // (below): the blocker may appear between the two.
          if (firstChunk) await assertDestinationReachable(targetSpace, filePath);
          const stored = await storeChunk(targetSpace, filePath, req.body, range.start, range.total, {
            growth: roomFor,
            hasLeft: () => req.socket.destroyed,
          });

          if (!stored.complete) {
            // `maxBodyBytes`: the single-body limit this door enforces, so a peer pushing a file above it sizes its ranges under it.
            res.status(202).json({ path: filePath, received: stored.received, maxBodyBytes: uploadBodyLimit() });
            return;
          }
          room = stored.room;
          await withHeldRoom(targetSpace, room, async () => {
            // Assemble final file (symlink-checked before writing the target).
            const absTarget = resolveSafePath(targetSpace, filePath);
            await assertNoSymlinkEscape(targetSpace, absTarget);
            await assertDestinationReachable(targetSpace, filePath);
            // A peer's bytes that a tombstone erased are not kept (Q-229, Q-348), and are DECIDED BEFORE the target is written: the
            // staged chunks are hashed in one streaming pass (only when a tombstone for the path carries a hash to compare), and
            // on a shadow they are discarded and the answer is the one the single upload gives (`peerBytesShadowed`). Assembled
            // first and removed after, an upload over a LIVE file overwrote it and then deleted it. A person's upload is never asked.
            if (arrivedFrom && (refusedForRoom
              || await peerBytesShadowed(targetSpace, filePath, { sha256Of: () => hashStagedChunks(targetSpace, filePath, range.total) }, arrivedFrom))) {
              await discardStagedChunks(targetSpace, filePath, range.total, room);
              res.status(200).json({ tombstoned: true });
              return;
            }
            // Over a live file the peer's bytes are decided as the pull decides them (Q-410): a conflict copy is assembled beside the file, a
            // skip stores nothing, and the staged ranges do not stay either way.
            if (arrivedFrom) {
              const incoming = expectedSha256 ?? await hashStagedChunks(targetSpace, filePath, range.total);
              const answered = await answeredPeerCopy(res, targetSpace, filePath, incoming, arrivedFrom, async (copy, abs) => {
                await assertDestinationReachable(targetSpace, copy);
                await assembleChunks(targetSpace, filePath, range.total, abs, expectedSha256, room);
              }, { size: range.total, networkId: senderNetworkOf(req) });
              if (answered) { await discardStagedChunks(targetSpace, filePath, range.total, room); return; }
            }
            // With a promised hash the assembly is verified BEFORE anything is staged (`stageAssembledChunks`): bytes that are not the file
            // that was promised store nothing, and the staged chunks that made them are dropped (below), so the next try starts clean.
            // Read before the stage: nothing that can throw stands between the stage and `recordStoredFile`, which discards it on every exit.
            const ttlDays = parseTtlDaysQuery(req);
            const staged = await stageAssembledChunks(targetSpace, filePath, range.total, absTarget, expectedSha256, room);
            const sha256 = staged.file.sha256;
            // Metadata, the bytes into the tree, the processing queue and the webhook — the same sequence as every other door
            // (files/store-file.ts): the assembled bytes wait outside the tree until the row write committed, and a lost race or a refused
            // row write discards them, so the file stays as its row describes and this door has nothing to undo.
            const { resolvedFormat: resolvedFmt, embeddingStatus: chunkedEmbeddingStatus } = await recordStoredFile(
              targetSpace, filePath, staged, {
                meta: ttlDays !== undefined ? { ttlDays } : {},
                ...(contentType ? { contentType } : {}),
                ...uploadActor(req, arrivedFrom),
                ...(arrivedFrom ? { arrivedFrom } : {}),
              });
            // Both sides now hold these bytes: the agreed version, so the peer's next change replaces it instead of conflicting.
            if (arrivedFrom) await recordSyncBase(targetSpace, fileKeyOf(targetSpace, filePath).key, arrivedFrom.instanceId, sha256);
            if (arrivedFrom) notePushedFile(targetSpace, arrivedFrom.instanceId, range.total, false);
            const isDocFormat = resolvedFmt !== 'text' && !isMediaFormat(resolvedFmt);
            const chunkedStatusCode = (chunkedEmbeddingStatus === 'pending' && isDocFormat) ? 202 : 201;
            const chunkedResponse: Record<string, unknown> = { path: filePath, sha256 };
            if (chunkedEmbeddingStatus !== undefined) chunkedResponse['embeddingStatus'] = chunkedEmbeddingStatus;
            res.status(chunkedStatusCode).json(chunkedResponse);
          });
        } catch (err) {
          // The ranges of an upload that is refused here do not stay, or the next try would meet them: also one that cannot be read back, which every
          // later try would end at. That one (500) and a blocked path (409) are answered by `sendCaughtFailure`.
          if (isPathBlocked(err) || err instanceof UploadPartsDoNotFit || err instanceof StreamVerificationError || err instanceof StoredFileUnreadable) {
            await discardStagedChunks(targetSpace, filePath, range.total, room);
          }
          if (err instanceof UploadPartsDoNotFit) {
            res.status(PARTS_DO_NOT_FIT_STATUS).json({ error: `${err.message} Nothing was stored; send the file again from its first chunk.`, code: err.code });
            return;
          }
          if (err instanceof RequestRefusal) {
            res.status(400).json({ error: err.message });
            return;
          }
          if (err instanceof StreamVerificationError) {
            res.status(422).json({ error: `The assembled upload is not the file promised in ${EXPECTED_HASH_HEADER}; nothing was stored (${err.code})` });
            return;
          }
          // A peer admitted before an act registered on the space meets the hold's 423, never the closure's 409 (X2).
          if (refusePeerWrite(res, err, req.authToken)) return;
          if (arrivedFrom && err instanceof QuotaError) notePushedFile(targetSpace, arrivedFrom.instanceId, range.total, true);
          sendCaughtFailure(res, `Chunked upload error for space ${targetSpace}, path ${filePath}`, err, { error: 'Chunked upload failed' });
        } finally {
          if (room) {
            room.end();
            invalidateUsageCache(); // its ranges are a file now, or gone: the next list of the spaces must not show an upload
          }
        }
        return;
      }

      // ── Single-request upload ────────────────────────────────────────────
      try {
        let sha256: string;
        let decoded: Buffer | undefined;

        // A raw body is already bytes; a JSON body carries them as a string to decode.
        if (Buffer.isBuffer(req.body)) {
          decoded = req.body;
        } else if (req.body && typeof req.body === 'object' && typeof req.body.content === 'string') {
          // DECODED ONCE, up here, and the buffer is what gets written below.
          //
          // This measured the size with `Buffer.byteLength(content, encoding)` and decoded again after the
          // quota check, which is two readings of one string and only the second of them produced bytes. The
          // `write_file` tool then needed the same rule and there was nothing to call — so the decode, the
          // encoding vocabulary and the base64 validation moved into `files/content-encoding.ts` and both
          // doors read it from there.
          try {
            decoded = decodeContent(req.body.content as string, req.body.encoding);
          } catch (err) {
            // `decodeContent` refuses with our `RequestRefusal`; anything else it threw is a fault, answered by the catch below.
            if (!(err instanceof RequestRefusal)) throw err;
            res.status(400).json({ error: err.message });
            return;
          }
        } else {
          res
            .status(400)
            .json({
              error:
                'Send file content as a raw body (any Content-Type) or JSON { content: string, encoding?: "utf8"|"base64" }',
            });
          return;
        }

        // The CREATE door for a file's properties refuses a malformed bag rather than dropping it — an upload
        // is not a cheap request to repeat, so a caller has to be told rather than left to find the properties
        // gone on a later read. Checked before anything is written. (LINE comments: this file contains a
        // content-type string that every comment stripper in the suite reads as a block-comment start.)
        const propErr = primitivePropertyError(req.body?.properties);
        if (propErr) { res.status(400).json({ error: propErr }); return; }
        // Tags by the one rule every record's tags follow (Q-108), checked before anything is written.
        if (req.body?.tags !== undefined) {
          const tagErr = tagsError(req.body.tags);
          if (tagErr) { res.status(400).json({ error: tagErr }); return; }
        }
        const metaOpts: StoreFileMeta = {};
        if (typeof req.body?.description === 'string') metaOpts.description = req.body.description;
        if (Array.isArray(req.body?.tags)) metaOpts.tags = req.body.tags as string[];
        if (req.body?.properties != null) metaOpts.properties = req.body.properties as Record<string, string | number | boolean>;
        const ttlDaysQ = parseTtlDaysQuery(req);
        if (ttlDaysQ !== undefined) metaOpts.ttlDays = ttlDaysQ;
        // A peer's bytes that a held file tombstone erased are stored nowhere and answered `200 { tombstoned: true }`
        // (Q-229, `peerBytesShadowed`): checked before room is asked for and before any write. A person's upload is never asked.
        if (arrivedFrom && await peerBytesShadowed(targetSpace, filePath, decoded!, arrivedFrom)) {
          res.status(200).json({ tombstoned: true });
          return;
        }
        const inputFormat = typeof req.body?.inputFormat === 'string' ? req.body.inputFormat as InputFormat : 'auto';

        // A destination a regular file blocks is refused before anything else of it (`409`, the answer every door gives).
        await assertDestinationReachable(targetSpace, filePath);
        // Over a live file the peer's bytes are decided as the pull decides them (Q-410); a conflict copy's own path is asked too.
        if (arrivedFrom && await answeredPeerCopy(res, targetSpace, filePath, createHash('sha256').update(decoded!).digest('hex'), arrivedFrom,
          async (copy, abs) => {
            // The copy is new bytes in the space: it asks for room and is one counted write of the space, as `storeFile` is (review F3).
            await assertDestinationReachable(targetSpace, copy);
            await withRoom(targetSpace, { files: decoded!.length }, () => admitSpaceWrite(targetSpace, 'files', () => writeStored(abs, decoded!)));
          }, { size: decoded!.length, networkId: senderNetworkOf(req) })) return;
        // Room, bytes, metadata, the processing queue and the webhook — one sequence for every door
        // (files/store-file.ts). A metadata write that fails is no longer swallowed into a 2xx.
        const stored = await storeFile(targetSpace, filePath, decoded!, {
          meta: metaOpts, inputFormat,
          ...(req.headers['content-type'] ? { contentType: req.headers['content-type'] } : {}),
          ...uploadActor(req, arrivedFrom),
          ...(arrivedFrom ? { arrivedFrom } : {}),
        });
        sha256 = stored.sha256;
        // Both sides now hold these bytes: the agreed version, so the peer's next change replaces it instead of conflicting.
        if (arrivedFrom) await recordSyncBase(targetSpace, fileKeyOf(targetSpace, filePath).key, arrivedFrom.instanceId, sha256);
        if (arrivedFrom) notePushedFile(targetSpace, arrivedFrom.instanceId, decoded!.length, false);
        const embeddingStatusForResponse = stored.embeddingStatus;
        const resolvedFormat = stored.resolvedFormat;

        const response: { path: string; sha256: string; embeddingStatus?: string } = { path: filePath, sha256 };
        if (embeddingStatusForResponse !== undefined) response.embeddingStatus = embeddingStatusForResponse;
        // Return 202 Accepted for document uploads so the HTTP client gets an
        // immediate response before the background embedding worker completes.
        // Media files and unknown-format files keep 201 (no async work or already
        // established contract for media).
        const isDocFormat = resolvedFormat !== 'text' && !isMediaFormat(resolvedFormat);
        const statusCode = (embeddingStatusForResponse === 'pending' && isDocFormat) ? 202 : 201;
        res.status(statusCode).json(response);
      } catch (err) {
        if (err instanceof RequestRefusal) {
          res.status(400).json({ error: err.message });
          return;
        }
        if (refusePeerWrite(res, err, req.authToken)) return;
        // A member sends the bytes themselves as the body.
        if (arrivedFrom && err instanceof QuotaError) notePushedFile(targetSpace, arrivedFrom.instanceId, Buffer.isBuffer(req.body) ? req.body.length : 0, true);
        sendCaughtFailure(res, `writeFile error for space ${targetSpace}, path ${filePath}`, err, { error: 'Failed to write file' });
      }
    },
  );
}
