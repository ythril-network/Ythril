/**
 * `GET /api/spaces/:id/entity-types/:type/stats`: how many entities a type holds, how many fill each field, and the newest and last changed
 * record (Q-1050). Only the HTTP shape lives here; the answer is `spaces/entity-type-stats.ts`, which MCP `entity_type_stats` sends too.
 *
 * Its own file, mounted from `api/spaces.ts` by one line, for the reason `spaces-reembed.ts` is: that file is held at its size.
 *
 * A knowledge read (its `ROUTE_RIGHTS` row): the body names records by id and name. The caller's rights go to the answer, which decides per
 * member whether the schema may be told (a door cannot forget that guard). A personal view is answered per member. A HEAD is answered after
 * the guard and the checks that decide its status, and builds no answer it would never send.
 */
import type { Router } from 'express';
import { z } from 'zod';
import { globalRateLimit } from '../rate-limit/middleware.js';
import { requireSpaceAuthScoped } from '../auth/middleware.js';
import type { TokenRights } from '../config/rights-shape.js';
import { readSpacesOfRequest } from '../spaces/read-scope.js';
import { entityTypeStatsAnswer, typeStatsRefusal, TYPE_NAME_MAX } from '../spaces/entity-type-stats.js';
import { refusalOfParse } from '../util/log.js';
import { answeredUnknownSpace } from './write-target-answer.js';
import { sendCaughtFailure, sendRetryAfter } from './send-failure.js';

/** The path's type: the stored type name, exactly; as long as the tool's `type` may be. Exported so the door-bounds gate reads it. */
export const TypeStatsParams = z.object({ type: z.string().min(1).max(TYPE_NAME_MAX) });

/** The status of a path whose type is empty or too long. */
const BAD_TYPE_STATUS = 400;

/** Attach `GET /:id/entity-types/:type/stats` to the spaces router. */
export function registerEntityTypeStatsRoute(spacesRouter: Router): void {
  spacesRouter.get('/:id/entity-types/:type/stats', globalRateLimit, requireSpaceAuthScoped('id'), async (req, res) => {
    const spaceId = req.params['id'] as string;
    if (answeredUnknownSpace(req, res, spaceId)) return;
    const parsed = TypeStatsParams.safeParse({ type: req.params['type'] });
    if (!parsed.success) { res.status(BAD_TYPE_STATUS).json(refusalOfParse(parsed.error)); return; }
    // The status is decided above; what follows only builds the body a HEAD never sends (RFC 9110 §9.3.2).
    if (req.method === 'HEAD') { res.type('json').end(); return; }
    const rights = (req.authToken as { rights?: TokenRights } | undefined)?.rights;
    try {
      res.json(await entityTypeStatsAnswer(spaceId, readSpacesOfRequest(req, spaceId), parsed.data.type, rights));
    } catch (err) {
      const busy = typeStatsRefusal(err);
      if (busy) { sendRetryAfter(res, busy.retryAfterSeconds); res.status(busy.status).json(busy.body); return; }
      sendCaughtFailure(res, `GET /api/spaces/${spaceId}/entity-types/:type/stats`, err);
    }
  });
}
