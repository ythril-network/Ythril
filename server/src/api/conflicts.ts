/**
 * The conflict queue's REST door. Every decision — parameters, caps, refusals, the rungs asked — is the act's (`review/conflict-acts.ts`);
 * a route keeps its middleware (rate limit, authentication, `denyReadOnly`) and translates the act's answer (`review-door.ts`), and a
 * failure the act throws is answered by `sendCaughtFailure` as on every door.
 */
import { spacesWhereTokenMay } from '../auth/reachable-spaces.js';
import { Router } from 'express';
import { requireAuth, requireAdmin, denyReadOnly } from '../auth/middleware.js';
import { globalRateLimit } from '../rate-limit/middleware.js';
import { z } from 'zod';
import { recordFileConflict } from '../sync/file-agreement.js';
import { fileConflictIdFor } from '../sync/metadata-conflict.js';
import { MAX_PEER_PATH_LENGTH } from '../util/request-bounds.js';
import { MAX_REVIEW_ID_LENGTH } from '../review/review-answer.js';
import { sendCaughtFailure } from './send-failure.js';
import { reviewCallerOf, sendReviewAnswer, queryString } from './review-door.js';
import {
  listConflictsAct, getConflictAct, resolveConflictAct, bulkResolveConflictsAct,
  listLinkViolationsAct, deleteLinkViolationAct, clearLinkViolationsAct,
} from '../review/conflict-acts.js';

export const conflictsRouter = Router();

/** `POST /api/conflicts/seed`'s body: the copy's space, paths and peer. A sent `_id` or `detectedAt` is read past (the writer decides both). */
export const SeedConflictBody = z.object({
  spaceId: z.string().min(1).max(MAX_REVIEW_ID_LENGTH),
  originalPath: z.string().min(1).max(MAX_PEER_PATH_LENGTH),
  conflictPath: z.string().min(1).max(MAX_PEER_PATH_LENGTH),
  peerInstanceId: z.string().max(MAX_REVIEW_ID_LENGTH).optional(),
  peerInstanceLabel: z.string().max(MAX_REVIEW_ID_LENGTH).optional(),
});

/** A query string's whole number as a number, so the act's schema reads it; anything else stays as sent, for the schema to refuse. */
const asNumber = (raw: unknown): unknown => (typeof raw === 'string' && /^\s*\d+\s*$/.test(raw) ? Number(raw) : raw === '' ? undefined : raw);

// GET /api/conflicts — list unresolved conflicts for all accessible spaces (`?spaceId=` narrows to one, `?limit=` sizes the page)
conflictsRouter.get('/', globalRateLimit, requireAuth, async (req, res) => {
  try {
    sendReviewAnswer(res, await listConflictsAct(reviewCallerOf(req), {
      spaceId: queryString(req.query['spaceId']), limit: req.query['limit'],
    }));
  } catch (err) {
    sendCaughtFailure(res, `GET /api/conflicts`, err);
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// LINK VIOLATIONS — sync-ingested documents that violate strict linkage
// ═══════════════════════════════════════════════════════════════════════════

// GET /api/conflicts/link-violations — list link violations (`?skip=` pages on)
conflictsRouter.get('/link-violations', globalRateLimit, requireAuth, async (req, res) => {
  try {
    sendReviewAnswer(res, await listLinkViolationsAct(reviewCallerOf(req), { skip: asNumber(req.query['skip']) as number | undefined }));
  } catch (err) {
    sendCaughtFailure(res, `GET /api/conflicts/link-violations`, err);
  }
});

// DELETE /api/conflicts/link-violations/:id — dismiss a single link violation
conflictsRouter.delete('/link-violations/:id', globalRateLimit, requireAuth, denyReadOnly, async (req, res) => {
  try {
    sendReviewAnswer(res, await deleteLinkViolationAct(reviewCallerOf(req), { id: req.params['id'] as string }));
  } catch (err) {
    sendCaughtFailure(res, `DELETE /api/conflicts/link-violations/:id`, err);
  }
});

// DELETE /api/conflicts/link-violations — dismiss all link violations for accessible spaces
conflictsRouter.delete('/link-violations', globalRateLimit, requireAuth, denyReadOnly, async (req, res) => {
  try {
    sendReviewAnswer(res, await clearLinkViolationsAct(reviewCallerOf(req)));
  } catch (err) {
    sendCaughtFailure(res, `DELETE /api/conflicts/link-violations`, err);
  }
});

// GET /api/conflicts/:id — get a single conflict record
conflictsRouter.get('/:id', globalRateLimit, requireAuth, async (req, res) => {
  try {
    sendReviewAnswer(res, await getConflictAct(reviewCallerOf(req), { id: req.params['id'] as string }));
  } catch (err) {
    sendCaughtFailure(res, `GET /api/conflicts/:id`, err);
  }
});

// There is no DELETE /api/conflicts/:id. It closed the record and left the incoming copy in the space under its
// conflict name, where it replicated to every member — a keep-both without the rename (removed 2026-09-27). A
// conflict closes only through a resolution.

// POST /api/conflicts/bulk-resolve — resolve multiple conflicts at once
conflictsRouter.post('/bulk-resolve', globalRateLimit, requireAuth, denyReadOnly, async (req, res) => {
  try {
    const { ids, action, rename, targetSpaceId } = req.body ?? {};
    sendReviewAnswer(res, await bulkResolveConflictsAct(reviewCallerOf(req), { ids, action, rename, targetSpaceId }));
  } catch (err) {
    sendCaughtFailure(res, `POST /api/conflicts/bulk-resolve`, err);
  }
});

// POST /api/conflicts/seed — seed a conflict record (test support)
//
// This fabricates a conflict record that the UI presents as a genuine sync
// conflict with a named peer, and whose resolution actions move/overwrite files.
// It is a test fixture, not a product feature, so it is admin-gated: any
// space-scoped token could previously inject conflicts (with an attacker-chosen
// `peerInstanceLabel`) into any space it could read.
conflictsRouter.post('/seed', globalRateLimit, requireAdmin, denyReadOnly, async (req, res) => {
  try {
    const parsed = SeedConflictBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Missing required fields: spaceId, originalPath, conflictPath (strings)' });
      return;
    }
    const { spaceId, originalPath, conflictPath } = parsed.data;
    const spaces = spacesWhereTokenMay(req.authToken?.rights, 'dataQuality', 'write');
    if (!spaces.includes(spaceId)) {
      res.status(403).json({ error: 'Token does not have access to this space' });
      return;
    }
    // Through the writer every byte door uses (bundle-423): a seeded copy lands in the record of its (path, peer) as a real one does, under
    // the derived id the answer names. A sent `_id` or `detectedAt` is not kept: the writer decides both.
    const peer = { instanceId: parsed.data.peerInstanceId || 'unknown', label: parsed.data.peerInstanceLabel || 'Unknown' };
    await recordFileConflict(spaceId, originalPath, conflictPath, peer);
    res.status(201).json({ id: fileConflictIdFor(spaceId, originalPath, peer.instanceId) });
  } catch (err) {
    sendCaughtFailure(res, `POST /api/conflicts/seed`, err);
  }
});

// POST /api/conflicts/:id/resolve — resolve a single conflict with an action
conflictsRouter.post('/:id/resolve', globalRateLimit, requireAuth, denyReadOnly, async (req, res) => {
  try {
    const { action, rename, targetSpaceId } = req.body ?? {};
    sendReviewAnswer(res, await resolveConflictAct(reviewCallerOf(req), { id: req.params['id'] as string, action, rename, targetSpaceId }));
  } catch (err) {
    sendCaughtFailure(res, `POST /api/conflicts/:id/resolve`, err);
  }
});
