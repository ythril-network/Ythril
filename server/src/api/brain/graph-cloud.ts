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
 * - **What it asks for** (bundle-443): `kinds=all` is answered by `readGraphCloudKinds` (every record kind, links, a cut over the ceilings,
 *   its revision over every record collection), any other request by `readGraphCloud`, unchanged. `all=1` with it takes a slot of the
 *   `graph_cloud_all` family first (one per caller, two on the instance; otherwise `503` with `Retry-After`), held until the read has ended:
 *   answered, failed, or stopped at its next abort check once its client has gone (a client that goes stops the read, and its slot is free only
 *   then, so a client that closes and resends never has more store work running than the budget allows).
 *
 * REST only for now: a row in `REST_ONLY_CAPABILITIES` (`mcp/parity.ts`) says why.
 */
import { Router, type Request, type Response } from 'express';
import { requireSpaceAuth } from '../../auth/middleware.js';
import { globalRateLimit } from '../../rate-limit/middleware.js';
import { answeredUnknownSpace } from '../write-target-answer.js';
import { readSpacesOfRequest } from '../../spaces/read-scope.js';
import { z } from 'zod';
import { graphCloudRevision, readGraphCloud, readGraphCloudKinds, cutByLoad, GRAPH_CLOUD_ALL_READ_MS, type GraphCloud } from '../../brain/graph-cloud.js';
import { sendReadFailure } from './_read-failure.js';
import { takeSlot, SLOT_FAMILIES } from '../../util/slots.js';
import { abortWhenClientGoes, slotCallerKey } from '../../http/read-caller.js';
import type { TokenRights } from '../../config/rights-shape.js';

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

/** RFC 9110 §15.6.4: the forced read's slots are taken; `Retry-After` says when to ask again. */
const SERVICE_UNAVAILABLE = 503;

/**
 * What the request asks for: `kinds=all` opts into every record kind (the answer an old tab cannot read, so only on request), and `all=1`
 * only with it raises the ceilings. Any other value of either is today's request, answered as it always was.
 */
export const CloudQuery = z.object({ kinds: z.unknown().optional(), all: z.unknown().optional() }).passthrough();

// GET /api/brain/spaces/:spaceId/graph-cloud — every entity, every edge between two of them, the edges left out, and the revision; with
// `kinds=all`, every record kind, the links, and what a cut left out.
graphCloudRouter.get('/spaces/:spaceId/graph-cloud', globalRateLimit, requireSpaceAuth, async (req, res) => {
  const spaceId = req.params['spaceId'] as string;
  const query = CloudQuery.parse(req.query);
  const kinds = query.kinds === 'all';
  const all = kinds && query.all === '1';
  if (answeredUnknownSpace(req, res, spaceId)) return;
  const members = readSpacesOfRequest(req, spaceId);
  // A read whose client has gone stops at its next page and answers nothing.
  const signal = kinds ? abortWhenClientGoes(res) : undefined;
  // The forced read runs in a slot: one per caller, two on the instance. The slot bounds the store's work, so it is released only in the
  // `finally`, once the read has ended (answered, failed, past its deadline, or stopped at its next abort check after its client went): a
  // client that closes and resends cannot start store work beyond the budget while the first read's calls still run.
  const slot = all ? takeSlot('graph_cloud_all', slotCallerKey(req)) : null;
  if (all && !slot) {
    const { retryAfterSeconds, instance, perCaller } = SLOT_FAMILIES.graph_cloud_all;
    res.setHeader('Retry-After', String(retryAfterSeconds));
    res.status(SERVICE_UNAVAILABLE).json({
      error: `A full graph cloud read is already running for this caller, or as many as the instance runs at once (${instance}, ${perCaller} per caller): try again when it ends`,
      retryable: true,
    });
    return;
  }
  try {
    // One clock for the whole request: the revision's counts and every read of the cloud take what is left of it.
    const startedAt = Date.now();
    const caller = (req.authToken as { rights?: TokenRights | null } | undefined)?.rights;
    const read = (revision: string): Promise<GraphCloud> => (kinds
      ? readGraphCloudKinds(spaceId, members, revision, { caller, all, startedAt, signal })
      : readGraphCloud(spaceId, members, revision, startedAt));
    // the files collection is in a kinds revision only for a caller who reads the member's files (one revision, one answer); a client that has gone is not counted for
    const revision = await graphCloudRevision(members, startedAt, { kinds, caller, signal, ...(all ? { budgetMs: GRAPH_CLOUD_ALL_READ_MS } : {}) });
    signal?.throwIfAborted();
    if (revision === null) {
      // A write is landing that no revision could tell from this answer: read, and let nothing cache it.
      const cloud = await read('');
      res.set('Cache-Control', 'no-store');
      res.json(cloud);
      return;
    }
    const tag = entityTag(revision);
    if (holdsCurrentTag(req, tag)) { sendCachingHeaders(res, tag); res.status(NOT_MODIFIED).end(); return; }
    // The headers go on only once the read has answered: a refusal (over a ceiling) says nothing a client may keep.
    const cloud = await read(revision);
    // A cut the load made (a deadline, or a line count the store stopped) depends on this moment: no tag, so the next read asks the store again
    // instead of revalidating to a 304.
    if (cutByLoad(cloud)) res.set('Cache-Control', 'no-store');
    else sendCachingHeaders(res, tag);
    res.json(cloud);
  } catch (err) {
    // The client has gone: there is no one to answer.
    if (signal?.aborted || res.writableEnded) return;
    sendReadFailure(res, 'graph cloud', err);
  } finally {
    slot?.release();
  }
});
