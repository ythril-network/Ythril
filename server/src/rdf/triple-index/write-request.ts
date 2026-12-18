/**
 * The write request: the unit the triple index sees whole (Q-961 S15; the owner's rule on Q-961: a write
 * committed and not yet acknowledged may be missing from an index answer, and is then seen whole or not at all).
 *
 * ## The question it answers
 *
 * "Which writes belong to the request being answered?" A door (a REST route, an MCP tool, a sync arrival) answers one request, and the request may stamp
 * several times (`commitPlans`: one stamp per kind, then the link reconcile) and write with no stamp at all (`retyped-entity-edges.ts`). The round before
 * opened a marker per stamp, so the follower could end an apply between two stamps, or inside a write with none, and an answer showed the request in part.
 *
 * ## How
 *
 * {@link withWriteRequest} runs a function inside a request carried in async context (`util/write-request-scope.ts`); {@link writeRequestMiddleware} does so for
 * every REST request, ending when the handler answers. The request writes a marker (`open-writes.ts` {@link openMarker}) lazily, at the first write of
 * the request to a space, before that write's first commit, and ends every marker it wrote when it ends. Every write path joins it through one of two points
 * that cannot be left out: `withLandingStamp` (`sync/record-position-stream.ts`, the one place the rows of a stamped write are known) and the database door
 * (`journal.ts`, which every write to a record collection is asked at, stamped or not: {@link joinForWrite}). A request that nobody opened (a write path outside
 * the doors) is its own request: a stamp of two or more rows outside a transaction holds a marker of its own, as before, and a multi-commit command with no
 * stamp does the same; with `YTHRIL_WRITE_REQUEST_STRICT=1` (the -db specs and the checker runs) such a write is refused instead, naming where it came from, so a
 * door that forgot to open a request is found by the test that drives it and not by a review.
 *
 * ## What it prevents
 *
 * - **A request seen in part between its stamps or paths.** One marker spans the request, whatever it writes.
 * - **A request that ends while its handler goes on.** A request is its handler's, not its connection's: it ends when the handler answers (`res.end`), and a
 *   client that left (`close`) ends nothing the handler still writes. A GET is a request too, so a route that writes on a GET is held whole.
 * - **A write path that skips the marker.** The join is at the stamp and at the database door, not at each caller; strict mode refuses the write that
 *   reached neither with a request open.
 * - **A request whose marker could not be written going on unmarked.** The write is refused (`open-writes.ts`).
 * - **A request whose marker a follower swept going on unmarked.** The request's marker was removed while it ran (renewals late for longer than the abandonment
 *   bound): the follower may have applied past it, so it is not written again, and the request's next write in that space is refused with a retryable error
 *   (`open-writes.ts` {@link OpenMarkerLost}; {@link loseMarker}).
 * - **A marker ended under a write that may still land.** An error that says its write may still land (`mayStillLand`, a write the server could not be
 *   made to end) leaves the request's markers open (the request's own error, or the database door and the stamp, which see the write fail: {@link
 *   leaveRequestOpen}); they are abandoned once old.
 * - **Detached work taken for part of the request.** Work a request starts and does not wait for runs outside it (`util/write-request-scope.ts`, `startInBackground`),
 *   and writes in a request of its own.
 */
import type { NextFunction, Request, Response } from 'express';
import { currentWriteRequest, runInWriteRequest, type WriteRequestState } from '../../util/write-request-scope.js';
import { abandonMarker, endMarker, mayStillLand, openMarker, OpenMarkerLost, rdfOn, type OpenMarker } from './open-writes.js';

const newRequest = (): WriteRequestState => ({ live: true, leaveOpen: false, markers: new Map(), ready: new Set() });

/** Whether a write to a record collection outside a write request is refused (the -db specs and the checker runs set it; the server does not). */
function strictWriteRequests(): boolean {
  const on = process.env['YTHRIL_WRITE_REQUEST_STRICT'];
  return on === '1' || on === 'true';
}

/** Whether the caller runs inside a live write request. */
export function insideWriteRequest(): boolean {
  return currentWriteRequest()?.live === true;
}

/**
 * The write the caller is making failed with an outcome that may still land after the answer: the request it runs in leaves its markers open when it ends
 * (abandoned once old), so a commit after the answer is seen with its request and not in part. No request in context: nothing to leave open.
 */
export function leaveRequestOpen(): void {
  const request = currentWriteRequest();
  if (request?.live === true) request.leaveOpen = true;
}

/** End the request: every marker it wrote is ended, unless the request failed with a write that may still land (its own error, or one the write paths reported). */
async function endRequest(request: WriteRequestState, failure: { err: unknown } | null): Promise<void> {
  request.live = false;
  const leaveOpen = request.leaveOpen || (failure !== null && mayStillLand(failure.err));
  // Together: each end is bounded by the write bound, and a request that wrote to several spaces answered after the sum of their waits when they ended one by one.
  await Promise.all([...request.markers.values()].map(async (opened) => {
    const marker = await opened.catch(() => null);
    if (marker === null) return;
    if (leaveOpen) abandonMarker(marker); else await endMarker(marker);
  }));
  request.markers.clear();
  request.ready.clear();
}

/**
 * Run `run` as a write request: the one a door answers. Inside a live request it joins it (`own: false`, the default), so a door that calls another door
 * (an MCP tool called by a REST route) is one request; `own: true` starts a request of its own whatever stands around it, for a unit that is answered on its
 * own (a chunk of a long import, a bulk write of a background job).
 */
export async function withWriteRequest<T>(run: () => Promise<T>, opts: { own?: boolean } = {}): Promise<T> {
  if (insideWriteRequest() && opts.own !== true) return run();
  const request = newRequest();
  let failure: { err: unknown } | null = null;
  try {
    return await runInWriteRequest(request, run);
  } catch (err) {
    failure = { err };
    throw err;
  } finally {
    await endRequest(request, failure);
  }
}

/**
 * The Express door of every REST request (a GET too: a route that writes on a GET is a request like any other): the rest of the chain runs inside a request that
 * ends when the handler answers. A client that closes its connection does not end it: the handler goes on, and its next write is still part of the request
 * No marker is written until a write needs one.
 */
export function writeRequestMiddleware(_req: Request, res: Response, next: NextFunction): void {
  const request = newRequest();
  let ended = false;
  const end = (): void => {
    if (ended) return;
    ended = true;
    // A marker that cannot be ended is said by `endMarker`; nothing here may reject.
    void endRequest(request, null);
  };
  // The answer is the end of the handler: `res.end` is what every `send`, `json` and `redirect` reaches, whether or not the socket is still open (`finish` is
  // not emitted on a closed one).
  const answer = res.end;
  res.end = function (this: Response, ...args: unknown[]): Response {
    try { return (answer as (...a: unknown[]) => Response).apply(this, args); } finally { end(); }
  } as typeof res.end;
  res.once('finish', end);
  res.once('close', () => { if (res.writableEnded) end(); });
  runInWriteRequest(request, next);
}

/**
 * The request's marker in `spaceId` was removed by a follower while the request ran ({@link OpenMarkerLost}): the space is no longer ready, and the request's
 * marker there is a refusal, so each later write of the request in that space is refused (the stamp's join and the database door's alike) and none writes the
 * marker again. A request that ended already has nothing to refuse.
 */
function loseMarker(request: WriteRequestState, spaceId: string): void {
  if (!request.live) return;
  request.ready.delete(spaceId);
  const refusal = Promise.reject<never>(new OpenMarkerLost(spaceId));
  // Nobody may have joined the space again when the request ends: the refusal is read there, never left unhandled.
  refusal.catch(() => undefined);
  request.markers.set(spaceId, refusal);
}

/**
 * Join the request's marker for a write to `spaceId`, writing it when this is the request's first write there: resolves once it is written (so before the
 * write's first commit), rejects when it cannot be written (the write is refused). `null`: no live request, or the space has no index to hold whole.
 */
export function joinWriteRequest(spaceId: string): Promise<void> | null {
  const request = currentWriteRequest();
  if (request === undefined || !request.live || !rdfOn(spaceId)) return null;
  let opened = request.markers.get(spaceId);
  if (opened === undefined) {
    const attempt = openMarker(spaceId, () => loseMarker(request, spaceId));
    opened = attempt;
    request.markers.set(spaceId, attempt);
    // A marker that failed is not kept: the next write of the request tries again (and is refused the same way if the store still fails).
    attempt.then(() => { request.ready.add(spaceId); }, () => { if (request.markers.get(spaceId) === attempt) request.markers.delete(spaceId); });
  }
  return opened.then(() => undefined);
}

/** The refusal of strict mode: a write to a record collection of a space with an index, made while no write request is open. */
function outsideRequest(spaceId: string, what: string): Error {
  const where = (new Error().stack ?? '').split('\n').slice(2).find(line => line.includes('/server/') && !line.includes('write-request') && !line.includes('record-write-observer') && !line.includes('journal.'));
  return new Error(`${what} on space '${spaceId}' was made outside a write request (YTHRIL_WRITE_REQUEST_STRICT): the door of this write must run it inside withWriteRequest. ${where?.trim() ?? ''}`.trim());
}

/** What the database door holds for a write that has a marker of its own: how to end it, and how to leave it open when the write may still land. */
export interface HeldMarker { end: () => Promise<void>; abandon: () => void }

/**
 * The database door's join (`journal.ts` `before`, asked for every write method on a record collection that changes what the index reads): the marker of the
 * request, or, with no request open, strict mode's refusal, or in the server a marker of the write's own for a command that commits one document at a time
 * (`updateMany`, `deleteMany`, `insertMany`, `bulkWrite`). Resolves to what ends it once the write settled (`null` when nothing is held).
 */
export function joinForWrite(spaceId: string, method: string): Promise<HeldMarker | null> | null {
  if (!rdfOn(spaceId)) return null;
  const request = currentWriteRequest();
  if (request?.live === true) {
    // The request's marker is written already: the write starts in this tick.
    if (request.ready.has(spaceId)) return null;
    return (joinWriteRequest(spaceId) ?? Promise.resolve()).then(() => null);
  }
  if (strictWriteRequests()) return Promise.reject(outsideRequest(spaceId, `a ${method}`));
  if (!MANY_COMMITS.has(method)) return null;
  return openMarker(spaceId).then((marker: OpenMarker | null) => (marker === null ? null : { end: () => endMarker(marker), abandon: () => { abandonMarker(marker); } }));
}

/** The fewest rows a stamp outside a request and outside a transaction writes as several commits, so as a request of its own. */
const SEVERAL_ROWS = 2;

/** The write methods that commit one document at a time: one command, several commits. */
const MANY_COMMITS: ReadonlySet<string> = new Set(['updateMany', 'deleteMany', 'insertMany', 'bulkWrite']);

/**
 * The stamp's join (`withLandingStamp`): the request's marker; with no request open, strict mode refuses, and in the server a stamp of two or more rows outside a
 * transaction is a request of its own (it holds a marker for its span, as the round before did). A single row, or a transaction, is one commit. A write that fails
 * with an outcome that may still land leaves its request's markers open ({@link leaveRequestOpen}).
 */
export async function inRequestOf<T>(spaceId: string, rowCount: number, insideTransaction: boolean, run: () => Promise<T>): Promise<T> {
  const failing = async (): Promise<T> => {
    try { return await run(); } catch (err) { if (mayStillLand(err)) leaveRequestOpen(); throw err; }
  };
  const joined = joinWriteRequest(spaceId);
  if (joined !== null) { await joined; return failing(); }
  if (strictWriteRequests() && rdfOn(spaceId)) throw outsideRequest(spaceId, `a stamped write of ${rowCount} row(s)`);
  return rowCount >= SEVERAL_ROWS && !insideTransaction ? withWriteRequest(async () => { await joinWriteRequest(spaceId); return failing(); }, { own: true }) : run();
}
