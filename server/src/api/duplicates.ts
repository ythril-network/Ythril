/**
 * Duplicate-candidate review API.
 *
 * The REST door of the duplicate queue. Every decision — parameters, refusals, the rungs asked, the merge — is the act's
 * (`review/duplicate-acts.ts`); a route keeps its middleware (rate limit, authentication or its second factor, `denyReadOnly`) and
 * translates the act's answer (`review-door.ts`).
 */

import { Router } from 'express';
import { requireAuth, denyReadOnly, requireAuthMfa } from '../auth/middleware.js';
import { globalRateLimit } from '../rate-limit/middleware.js';
import { sendCaughtFailure } from './send-failure.js';
import { reviewCallerOf, sendReviewAnswer } from './review-door.js';
import {
  listDuplicatesAct, dismissDuplicateAct, reopenDuplicateAct, mergeDuplicateAct, scanDuplicatesAct,
} from '../review/duplicate-acts.js';

export const duplicatesRouter = Router();

const queryString = (raw: unknown): string | undefined => (typeof raw === 'string' ? raw : undefined);

// GET /api/duplicates?status=open&space=<id> — list candidate pairs across accessible spaces.
duplicatesRouter.get('/', globalRateLimit, requireAuth, async (req, res) => {
  try {
    sendReviewAnswer(res, await listDuplicatesAct(reviewCallerOf(req), {
      status: req.query['status'], space: queryString(req.query['space']), limit: req.query['limit'], skip: req.query['skip'],
    }));
  } catch (err) {
    sendCaughtFailure(res, `GET /api/duplicates`, err);
  }
});

// POST /api/duplicates/:id/dismiss — mark a candidate pair reviewed/not-a-duplicate.
duplicatesRouter.post('/:id/dismiss', globalRateLimit, requireAuth, denyReadOnly, async (req, res) => {
  try {
    sendReviewAnswer(res, await dismissDuplicateAct(reviewCallerOf(req), { id: req.params['id'] as string }));
  } catch (err) {
    sendCaughtFailure(res, `POST /api/duplicates/:id/dismiss`, err);
  }
});

// POST /api/duplicates/:id/reopen — manually re-rate a dismissed pair back onto the open review list.
duplicatesRouter.post('/:id/reopen', globalRateLimit, requireAuth, denyReadOnly, async (req, res) => {
  try {
    sendReviewAnswer(res, await reopenDuplicateAct(reviewCallerOf(req), { id: req.params['id'] as string }));
  } catch (err) {
    sendCaughtFailure(res, `POST /api/duplicates/:id/reopen`, err);
  }
});

// POST /api/duplicates/:id/merge — merge an entity candidate pair (lossless).
// Everything the act does not answer goes to the global handler, which logs it: a store failure is a 503 there
// (`brain/store-failure.ts`) as on every door.
duplicatesRouter.post('/:id/merge', globalRateLimit, requireAuth, denyReadOnly, async (req, res) => {
  sendReviewAnswer(res, await mergeDuplicateAct(reviewCallerOf(req), { id: req.params['id'] as string }));
});

// POST /api/duplicates/scan?space=<id> — trigger an on-demand full re-scan.
// MFA + non-read-only: it is write-heavy (populates the candidates collection).
duplicatesRouter.post('/scan', globalRateLimit, requireAuthMfa, denyReadOnly, async (req, res) => {
  try {
    sendReviewAnswer(res, await scanDuplicatesAct(reviewCallerOf(req), { space: queryString(req.query['space']) }));
  } catch (err) {
    sendCaughtFailure(res, `POST /api/duplicates/scan`, err);
  }
});
