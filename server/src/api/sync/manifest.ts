/**
 * Peer file manifest and the merkle summary used to skip unchanged subtrees.
 *
 * Split out of the api/sync.ts monolith (A17.6); handlers are unchanged.
 */
import { Router } from 'express';
import { syncRateLimit } from '../../rate-limit/middleware.js';
import { requireAuth } from '../../auth/middleware.js';
import { buildFileManifest } from '../../files/manifest.js';
import { isInstanceLocalFile } from '../../sync/file-conflict.js';
import { waitsHere } from '../../sync/waits-for-room.js';
import { computeMerkleRoot } from '../../brain/merkle.js';
import { refusePeerSpace, refuseSyncRung } from './_shared.js';
import { sendCaughtFailure } from '../send-failure.js';

export const syncManifestRouter = Router();

// ═══════════════════════════════════════════════════════════════════════════
// FILE MANIFEST
// ═══════════════════════════════════════════════════════════════════════════

/**
 * GET /api/sync/manifest?spaceId=&networkId=&since=<isoTimestamp>
 * Returns list of { path, sha256, size, modifiedAt } for files changed since timestamp, with `unreadable` (the paths this instance could
 * not look at) and `unreadableTruncated`. Omit `since` for a full manifest.
 */
syncManifestRouter.get('/manifest', syncRateLimit, requireAuth, async (req, res) => {
  try {
    const { spaceId, networkId, since } = req.query as Record<string, string>;
    if (!spaceId) { res.status(400).json({ error: 'spaceId required' }); return; }
    if (refusePeerSpace(res, spaceId, networkId, req.authToken)) return;
    if (refuseSyncRung(res, spaceId, ['files'], req.authToken)) return;

    const sinceDate = since ? new Date(since) : undefined;
    // A conflict copy or a retired per-type schema file is this instance's own and is never offered (Q-66, sync/file-conflict.ts).
    // Exactly the four wire keys, chosen by name: `diskPath` (where THIS instance keeps the file, in the spelling its disk has) is local
    // only and never leaves it, and `path` is the file's NFC key, so a peer asks for the same name whatever our disk keeps (Q-581).
    const built = await buildFileManifest(spaceId, sinceDate);
    const manifest = built.entries
      .filter(e => !isInstanceLocalFile(e.path))
      .map(({ path, sha256, size, modifiedAt }) => ({ path, sha256, size, modifiedAt }));
    // `unreadable` (additive: an older peer ignores it) names what this instance could NOT look at, by key, so a peer does not take a path
    // missing from `manifest` for one that is absent here and push over it. Already filtered like the entries (the build leaves out what
    // is never offered), capped with `unreadableTruncated`, and never narrowed by `since`. A space root that cannot be listed is not an empty
    // manifest: the build throws and the catch below answers `500 file_system_fault`.
    // `spaceId` is the LOCAL id this request resolved to (the alias middleware translated the network's id), so a
    // peer addresses the plain file routes by it (Q-68, `sync/space-map.ts` peerFileSpaceId).
    res.json({ manifest, unreadable: built.unreadable, unreadableTruncated: built.unreadableTruncated, spaceId });
  } catch (err) {
    sendCaughtFailure(res, `sync GET manifest`, err);
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// MERKLE ROOT
// ═══════════════════════════════════════════════════════════════════════════

/**
 * GET /api/sync/merkle?spaceId=&networkId=
 *
 * Returns the SHA-256 Merkle root for the given space.  The root covers all
 * fact / entity / edge documents (identified by their _id + seq) and all
 * files in the space (identified by their relative path + sha256 hash).
 *
 * This endpoint is consumed by the sync engine when a network has
 * `merkle: true` — after data sync the engine compares roots across peers and
 * emits a MERKLE_DIVERGENCE warning if they disagree.
 *
 * Response: { spaceId, networkId, root, leafCount, computedAt }, with `heldForRoom: true` while something a member offered waits here for room (Q-982):
 * the roots then differ, and nothing is lost.
 */
syncManifestRouter.get('/merkle', syncRateLimit, requireAuth, async (req, res) => {
  try {
    const { spaceId, networkId } = req.query as Record<string, string>;
    if (!spaceId) { res.status(400).json({ error: 'spaceId required' }); return; }
    // The root covers records and files, so it says something about both: a token needs a read of each (Q-247).
    if (refusePeerSpace(res, spaceId, networkId, req.authToken)) return;
    if (refuseSyncRung(res, spaceId, ['knowledge', 'files'], req.authToken)) return;

    const result = await computeMerkleRoot(spaceId);
    res.json({ ...result, networkId: networkId ?? null, ...(waitsHere(spaceId) ? { heldForRoom: true } : {}) });
  } catch (err) {
    sendCaughtFailure(res, `sync GET merkle`, err);
  }
});
