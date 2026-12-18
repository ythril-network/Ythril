/**
 * The write request: the unit the triple index sees whole (Q-961 S15 fix round 3, the second barrier review's F1 and F2; the owner's rule on Q-961: a write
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
 * {@link withWriteRequest} runs a function inside a request carried in async context ({@link AsyncLocalStorage}); {@link writeRequestMiddleware} does so for
 * every REST request that may write, ending with the response. The request writes a marker (`open-writes.ts` {@link openMarker}) lazily, at the first write of
 * the request to a space, before that write's first commit, and ends every marker it wrote when it ends. Every write path joins it through one of two points
 * that cannot be left out: `withLandingStamp` (`sync/record-position-stream.ts`, the one place the rows of a stamped write are known) and the database door
 * (`journal.ts`, which every write to a record collection is asked at, stamped or not: {@link joinForWrite}). A request that nobody opened (a write path outside
 * the doors) is its own request: a stamp of two or more rows outside a transaction holds a marker of its own, as before, and a multi-commit command with no
 * stamp does the same; with `YTHRIL_WRITE_REQUEST_STRICT=1` (the specs, the checker runs) such a write is refused instead, naming where it came from, so a
 * door that forgot to open a request is found by the test that drives it and not by a review.
 *
 * ## What it prevents
 *
 * - **A request seen in part between its stamps or paths.** One marker spans the request, whatever it writes.
 * - **A write path that skips the marker.** The join is at the stamp and at the database door, not at each caller; strict mode refuses the write that
 *   reached neither with a request open.
 * - **A request whose marker could not be written going on unmarked.** The write is refused (`open-writes.ts`).
 * - **A marker ended under a write that may still land.** An error that says its write may still land (`mayStillLand`, a write the server could not be
 *   made to end) leaves the request's markers open; they are abandoned once old.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { NextFunction, Request, Response } from 'express';
import { endMarker, mayStillLand, openMarker, rdfOn, type OpenMarker } from './open-writes.js';

interface WriteRequest {
  /** Whether the request still runs: a write that joins it after it ended (work a handler left running) is no part of it. */
  live: boolean;
  /** The marker of each space the request wrote to, as its write began (a promise, so concurrent writes of the request share one). */
  readonly markers: Map<string, Promise<OpenMarker | null>>;
  /** The spaces whose marker is written: a write there starts in the same tick. */
  readonly ready: Set<string>;
}

const requests = new AsyncLocalStorage<WriteRequest>();

/** Whether a write to a record collection outside a write request is refused (the specs and the checker runs set it; the server does not). */
export function strictWriteRequests(): boolean {
  return process.env['YTHRIL_WRITE_REQUEST_STRICT'] === '1';
}

/** Whether the caller runs inside a live write request. */
export function insideWriteRequest(): boolean {
  return requests.getStore()?.live === true;
}

const newRequest = (): WriteRequest => ({ live: true, markers: new Map(), ready: new Set() });

/** End the request: every marker it wrote is ended, unless the request failed with a write that may still land. */
async function endRequest(request: WriteRequest, failure: { err: unknown } | null): Promise<void> {
  request.live = false;
  const leaveOpen = failure !== null && mayStillLand(failure.err);
  for (const opened of request.markers.values()) {
    const marker = await opened.catch(() => null);
    if (marker !== null && !leaveOpen) await endMarker(marker);
  }
  request.markers.clear();
  request.ready.clear();
}

/**
 * Run `run` as a write request: the one a door answers. Inside a live request it joins it (`own: false`, the default), so a door that calls another door
 * (an MCP tool called by a REST route) is one request; `own: true` starts a request of its own whatever stands around it, for a unit that is answered on its
 * own (a chunk of a long import).
 */
export async function withWriteRequest<T>(run: () => Promise<T>, opts: { own?: boolean } = {}): Promise<T> {
  if (insideWriteRequest() && opts.own !== true) return run();
  const request = newRequest();
  let failure: { err: unknown } | null = null;
  try {
    return await requests.run(request, run);
  } catch (err) {
    failure = { err };
    throw err;
  } finally {
    await endRequest(request, failure);
  }
}

/**
 * The Express door of every REST request that may write (every method but the safe ones): the rest of the chain runs inside a request that ends with the
 * response, whether it finished or the connection closed. No marker is written until a write needs one.
 */
export function writeRequestMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') { next(); return; }
  const request = newRequest();
  let ended = false;
  const end = (): void => {
    if (ended) return;
    ended = true;
    // A marker that cannot be ended is said by `endMarker`; nothing here may reject.
    void endRequest(request, null);
  };
  res.once('finish', end);
  res.once('close', end);
  requests.run(request, next);
}

/**
 * Join the request's marker for a write to `spaceId`, writing it when this is the request's first write there: resolves once it is written (so before the
 * write's first commit), rejects when it cannot be written (the write is refused). `null`: no live request, or the space has no index to hold whole.
 */
export function joinWriteRequest(spaceId: string): Promise<void> | null {
  const request = requests.getStore();
  if (request === undefined || !request.live || !rdfOn(spaceId)) return null;
  let opened = request.markers.get(spaceId);
  if (opened === undefined) {
    const attempt = openMarker(spaceId);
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

/**
 * The database door's join (`journal.ts` `before`, asked for every write method on a record collection): the marker of the request, or, with no request open,
 * strict mode's refusal, or in the server a marker of the write's own for a command that commits one document at a time (`updateMany`, `deleteMany`,
 * `insertMany`, `bulkWrite`). Resolves to what `end` ends once the write settled (`null` when nothing is held).
 */
export function joinForWrite(spaceId: string, method: string): Promise<{ end: () => Promise<void> } | null> | null {
  if (!rdfOn(spaceId)) return null;
  const request = requests.getStore();
  if (request?.live === true) {
    // The request's marker is written already: the write starts in this tick.
    if (request.ready.has(spaceId)) return null;
    return (joinWriteRequest(spaceId) ?? Promise.resolve()).then(() => null);
  }
  if (strictWriteRequests()) return Promise.reject(outsideRequest(spaceId, `a ${method}`));
  if (!MANY_COMMITS.has(method)) return null;
  return openMarker(spaceId).then(marker => (marker === null ? null : { end: () => endMarker(marker) }));
}

/** The fewest rows a stamp outside a request and outside a transaction writes as several commits, so as a request of its own. */
const SEVERAL_ROWS = 2;

/** The write methods that commit one document at a time: one command, several commits. */
const MANY_COMMITS: ReadonlySet<string> = new Set(['updateMany', 'deleteMany', 'insertMany', 'bulkWrite']);

/**
 * The stamp's join (`withLandingStamp`): the request's marker; with no request open, strict mode refuses, and in the server a stamp of two or more rows outside a
 * transaction is a request of its own (it holds a marker for its span, as the round before did). A single row, or a transaction, is one commit.
 */
export async function inRequestOf<T>(spaceId: string, rowCount: number, insideTransaction: boolean, run: () => Promise<T>): Promise<T> {
  const joined = joinWriteRequest(spaceId);
  if (joined !== null) { await joined; return run(); }
  if (strictWriteRequests() && rdfOn(spaceId)) throw outsideRequest(spaceId, `a stamped write of ${rowCount} row(s)`);
  return rowCount >= SEVERAL_ROWS && !insideTransaction ? withWriteRequest(async () => { await joinWriteRequest(spaceId); return run(); }, { own: true }) : run();
}
