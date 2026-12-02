/**
 * The conflict queue's REST door. Every decision — parameters, caps, refusals, the rungs asked — is the act's (`review/conflict-acts.ts`);
 * a route keeps its middleware (rate limit, authentication, `denyReadOnly`) and translates the act's answer (`review-door.ts`), and a
 * failure the act throws is answered by `sendCaughtFailure` as on every door.
 */
import { spacesWhereTokenMay } from '../auth/reachable-spaces.js';
import { Router } from 'express';
import { requireAuth, requireAdmin, denyReadOnly } from '../auth/middleware.js';
import { globalRateLimit } from '../rate-limit/middleware.js';
import { col, asDoc } from '../db/mongo.js';
import type { ConflictDoc } from '../config/types.js';
import { spaceCollection } from '../db/space-collection.js';
import { sendCaughtFailure } from './send-failure.js';
import { reviewCallerOf, sendReviewAnswer } from './review-door.js';
import {
  listConflictsAct, getConflictAct, resolveConflictAct, bulkResolveConflictsAct,
  listLinkViolationsAct, deleteLinkViolationAct, clearLinkViolationsAct,
} from '../review/conflict-acts.js';

export const conflictsRouter = Router();

/** A query string's whole number as a number, so the act's schema reads it; anything else stays as sent, for the schema to refuse. */
const asNumber = (raw: unknown): unknown => (typeof raw === 'string' && /^\s*\d+\s*$/.test(raw) ? Number(raw) : raw === '' ? undefined : raw);

// GET /api/conflicts — list unresolved conflicts for all accessible spaces (`?spaceId=` narrows to one, `?limit=` sizes the page)
conflictsRouter.get('/', globalRateLimit, requireAuth, async (req, res) => {
  try {
    sendReviewAnswer(res, await listConflictsAct(reviewCallerOf(req), {
      spaceId: typeof req.query['spaceId'] === 'string' ? req.query['spaceId'] : undefined, limit: req.query['limit'],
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
    const { _id, spaceId, originalPath, conflictPath, peerInstanceId, peerInstanceLabel, detectedAt } = req.body ?? {};
    if (!_id || !spaceId || !originalPath || !conflictPath) {
      res.status(400).json({ error: 'Missing required fields: _id, spaceId, originalPath, conflictPath' });
      return;
    }
    const spaces = spacesWhereTokenMay(req.authToken?.rights, 'dataQuality', 'write');
    if (!spaces.includes(spaceId)) {
      res.status(403).json({ error: 'Token does not have access to this space' });
      return;
    }
    const doc: ConflictDoc = {
      _id,
      spaceId,
      originalPath,
      conflictPath,
      peerInstanceId: peerInstanceId || 'unknown',
      peerInstanceLabel: peerInstanceLabel || 'Unknown',
      detectedAt: detectedAt || new Date().toISOString(),
    };
    await col<ConflictDoc>(spaceCollection(spaceId, 'conflicts')).insertOne(asDoc<ConflictDoc>(doc));
    res.status(201).json({ id: _id });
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
