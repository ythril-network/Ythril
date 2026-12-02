/**
 * Contradiction review API (F-REVIEW slice 4) — the Review tab's Contradictions sub-view.
 *
 * The REST door of the contradiction queue. Every decision — parameters, refusals, the rungs asked, the claim and its undo — is the act's
 * (`review/contradiction-acts.ts`); a route keeps its middleware (rate limit, authentication or its second factor, `denyReadOnly`) and
 * translates the act's answer (`review-door.ts`), and a failure the act throws is answered by `sendCaughtFailure` as on every door.
 */
import { Router } from 'express';
import { requireAuth, denyReadOnly, requireAuthMfa } from '../auth/middleware.js';
import { globalRateLimit } from '../rate-limit/middleware.js';
import { sendCaughtFailure } from './send-failure.js';
import { reviewCallerOf, sendReviewAnswer } from './review-door.js';
import {
  listContradictionsAct, dismissContradictionAct, reopenContradictionAct, resolveContradictionAct, scanContradictionsAct,
} from '../review/contradiction-acts.js';

export const contradictionsRouter = Router();

const queryString = (raw: unknown): string | undefined => (typeof raw === 'string' ? raw : undefined);

// GET /api/contradictions?status=open&space=<id>
contradictionsRouter.get('/', globalRateLimit, requireAuth, async (req, res) => {
  try {
    sendReviewAnswer(res, await listContradictionsAct(reviewCallerOf(req), {
      status: req.query['status'], space: queryString(req.query['space']), limit: req.query['limit'], skip: req.query['skip'],
    }));
  } catch (err) {
    sendCaughtFailure(res, `GET /api/contradictions`, err);
  }
});

// POST /api/contradictions/:id/dismiss — reviewed, not a real disagreement.
contradictionsRouter.post('/:id/dismiss', globalRateLimit, requireAuth, denyReadOnly, async (req, res) => {
  try {
    sendReviewAnswer(res, await dismissContradictionAct(reviewCallerOf(req), { id: req.params['id'] as string }));
  } catch (err) {
    sendCaughtFailure(res, `POST /api/contradictions/:id/dismiss`, err);
  }
});

// POST /api/contradictions/:id/reopen — bring a dismissed pair back onto the review list.
contradictionsRouter.post('/:id/reopen', globalRateLimit, requireAuth, denyReadOnly, async (req, res) => {
  try {
    sendReviewAnswer(res, await reopenContradictionAct(reviewCallerOf(req), { id: req.params['id'] as string }));
  } catch (err) {
    sendCaughtFailure(res, `POST /api/contradictions/:id/reopen`, err);
  }
});

// POST /api/contradictions/:id/resolve  { resolution: 'edited' | 'linked' | 'superseded', winner?: 'a' | 'b' }
contradictionsRouter.post('/:id/resolve', globalRateLimit, requireAuth, denyReadOnly, async (req, res) => {
  try {
    const body = (req.body ?? {}) as { resolution?: unknown; winner?: unknown };
    sendReviewAnswer(res, await resolveContradictionAct(reviewCallerOf(req),
      { id: req.params['id'] as string, resolution: body.resolution as never, winner: body.winner as never }));
  } catch (err) {
    sendCaughtFailure(res, 'POST /api/contradictions/:id/resolve', err);
  }
});

// POST /api/contradictions/scan?space=<id> — run the sweep now instead of waiting for the schedule.
// MFA, like the duplicate scan: it is a model-spending operation over a whole space.
contradictionsRouter.post('/scan', globalRateLimit, requireAuthMfa, denyReadOnly, async (req, res) => {
  try {
    sendReviewAnswer(res, await scanContradictionsAct(reviewCallerOf(req), { space: queryString(req.query['space']) }));
  } catch (err) {
    sendCaughtFailure(res, `POST /api/contradictions/scan`, err);
  }
});
