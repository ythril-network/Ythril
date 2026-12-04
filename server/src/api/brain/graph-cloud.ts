/**
 * The whole cloud of a space or a personal view in one read (/api/brain/spaces/:spaceId/graph-cloud, Q-1070).
 *
 * Thin: the read, its ceilings and its revision are `brain/graph-cloud.ts`'s. This file says only who may ask and how the revision travels.
 *
 * - **Who may ask** is decided as for every read of a space's knowledge: the global rate limit, then `requireSpaceAuth` with the route's
 *   `ROUTE_RIGHTS` row (`knowledge: read`), which also accepts the caller's own personal view and hands the handler the members it reads
 *   (`readSpacesOfRequest`), as the filter door reads that view. No route of its own making decides any of it.
 * - **The revision** is the `ETag`, and an `If-None-Match` that holds it answers `304` with no body before a record is read, so a client
 *   holding the cloud pays for the revision's indexed reads and nothing else.
 *
 * REST only for now: a row in `REST_ONLY_CAPABILITIES` (`mcp/parity.ts`) says why.
 */
import { Router, type Request } from 'express';
import { requireSpaceAuth } from '../../auth/middleware.js';
import { globalRateLimit } from '../../rate-limit/middleware.js';
import { answeredUnknownSpace } from '../write-target-answer.js';
import { readSpacesOfRequest } from '../../spaces/read-scope.js';
import { graphCloudRevision, readGraphCloud } from '../../brain/graph-cloud.js';
import { sendReadFailure } from './_read-failure.js';

export const graphCloudRouter = Router();

/** The answer to a request whose `If-None-Match` holds the current revision: the client's copy is current, and no body is sent. */
const NOT_MODIFIED = 304;

/** The revision as an entity tag: quoted, strong. */
const entityTag = (revision: string): string => `"${revision}"`;

/** Whether the request's `If-None-Match` names `tag` (or `*`); a weak tag compares by its value, as RFC 9110 has `If-None-Match` do. */
function holdsCurrentTag(req: Request, tag: string): boolean {
  const header = req.get('If-None-Match');
  if (!header) return false;
  return header.split(',').map(t => t.trim().replace(/^W\//, '')).some(t => t === '*' || t === tag);
}

// GET /api/brain/spaces/:spaceId/graph-cloud — every entity, every edge between two of them, the edges left out, and the revision.
graphCloudRouter.get('/spaces/:spaceId/graph-cloud', globalRateLimit, requireSpaceAuth, async (req, res) => {
  const spaceId = req.params['spaceId'] as string;
  if (answeredUnknownSpace(req, res, spaceId)) return;
  const members = readSpacesOfRequest(req, spaceId);
  try {
    const revision = await graphCloudRevision(members);
    const tag = entityTag(revision);
    res.set('ETag', tag);
    res.set('Cache-Control', 'private, no-cache');
    if (holdsCurrentTag(req, tag)) { res.status(NOT_MODIFIED).end(); return; }
    res.json(await readGraphCloud(spaceId, members, revision));
  } catch (err) {
    sendReadFailure(res, 'graph cloud', err);
  }
});
