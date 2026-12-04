/**
 * The whole cloud of a space or a personal view in one read (/api/brain/spaces/:spaceId/graph-cloud, Q-1070).
 *
 * Thin: the read, its ceilings and its revision are `brain/graph-cloud.ts`'s. This file says only who may ask and how the revision travels.
 *
 * - **Who may ask** is decided as for every read of a space's knowledge: the global rate limit, then `requireSpaceAuth` with the route's
 *   `ROUTE_RIGHTS` row (`knowledge: read`), which also accepts the caller's own personal view and hands the handler the members it reads
 *   (`readSpacesOfRequest`), as the filter door reads that view. No route of its own making decides any of it.
 * - **The revision** is the `ETag`, and an `If-None-Match` that holds it answers `304` with no body before a record is read, so a client
 *   holding the cloud pays for the revision's reads (a top and a count per collection per member) and nothing else. While a write is landing
 *   below the newest position the revision could not tell the answer from a later one, so there is none: no revision `ETag`, `no-store`, never a 304 on a revision. (The application tags every JSON answer with a hash of its own bytes, which cannot go
 *   stale; that tag is not the revision and a refusal carries only that one.)
 *   Caching headers go on a success only; a refusal carries none.
 *
 * REST only for now: a row in `REST_ONLY_CAPABILITIES` (`mcp/parity.ts`) says why.
 */
import { Router, type Request, type Response } from 'express';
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

/** The headers of an answer that has its revision: the tag, and the cache told to ask again each time. */
function sendCachingHeaders(res: Response, tag: string): void {
  res.set('ETag', tag);
  res.set('Cache-Control', 'private, no-cache');
}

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
  // One clock for the whole request: the revision's counts and every read of the cloud take what is left of it.
  const startedAt = Date.now();
  try {
    const revision = await graphCloudRevision(members, startedAt);
    if (revision === null) {
      // A write is landing that no revision could tell from this answer: read, and let nothing cache it.
      const cloud = await readGraphCloud(spaceId, members, '', startedAt);
      res.set('Cache-Control', 'no-store');
      res.json(cloud);
      return;
    }
    const tag = entityTag(revision);
    if (holdsCurrentTag(req, tag)) { sendCachingHeaders(res, tag); res.status(NOT_MODIFIED).end(); return; }
    // The headers go on only once the read has answered: a refusal (over a ceiling) says nothing a client may keep.
    const cloud = await readGraphCloud(spaceId, members, revision, startedAt);
    sendCachingHeaders(res, tag);
    res.json(cloud);
  } catch (err) {
    sendReadFailure(res, 'graph cloud', err);
  }
});
