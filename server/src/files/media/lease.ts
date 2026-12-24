/**
 * A worker's claim on a job, and what happens when it loses one.
 *
 * ## Why a token
 *
 * Stall recovery flips a `processing` job back to `pending` when nothing has reported progress for
 * `stalledJobTimeoutMs`. Recovery is what makes a crashed pod's work resumable, so it cannot be removed —
 * but until now it also had no way to tell the *previous* holder that its claim was gone. When a live job
 * was recovered (because the phase it was in reported no progress), the outcome was two runs on the same
 * file: the old one still embedding, the new one starting over, each writing the same chunk `_id`s, both
 * competing for the same CPU that the first one was already too slow on.
 *
 * The token is compared on every heartbeat. Recovery clears it, so the next heartbeat from the old holder
 * matches nothing, and that is the signal to stop — one extra field, no extra round trip, and it uses the
 * write the heartbeat was already making.
 *
 * ## Why the loser stops rather than finishes
 *
 * The recovered job is `pending` with `attempts` already incremented: the queue has decided a new run owns
 * this file. If the old run finished anyway it would write chunks the new run then overwrites, and could
 * report `complete` on a job the queue has re-queued — a completed job with a live claimant.
 *
 * ## Why the heartbeat is not enough, and what the fence adds
 *
 * The heartbeat tells a run it has lost its claim on the NEXT beat — throttled to one write per 2 s, and
 * checked between chunks. A run's results land in one burst at the end, so a claim taken away in the window
 * between the last beat and that burst was never noticed: the results landed anyway. For stall recovery that
 * is a duplicate; for a MOVE it is worse, because the move takes the claim precisely so the file's derived
 * records can follow it, and a run that commits afterwards writes them under the path the file just left —
 * chunk records under a directory that no longer exists, with nothing ever deleting them. That is what a CI
 * run of `files.test.js` caught ("Source metadata must be gone after directory move", 2 records left).
 *
 * `writeUnderClaim` makes the burst itself conditional on the claim, decided by the database in the same
 * transaction as the writes: whoever takes the claim away (recovery, a move, a re-upload) either lands
 * first and the run writes nothing, or lands after and finds the run's records already there to act on.
 *
 * ## What it covers
 *
 * EVERY write a run makes about its file — the rows it derives, its processing state, its excerpt and description, and the end of its own
 * job — not only the conversion's burst. A job's id is its file's path and a path is reused: a run that lost its claim to a delete and
 * a re-upload would otherwise write into the file that replaced its own. And whoever removes or re-keys a file's rows revokes the claims
 * FIRST ({@link revokingClaims}: a delete, a move, a directory delete, a space wipe), because the fence only orders a run against a
 * revocation that is made before the removal it protects.
 */
import type { ClientSession } from 'mongodb';
import { col, asFilter } from '../../db/mongo.js';
import { inBoundedTransaction } from '../../db/bounded-transaction.js';
import { inHeldTransaction, type HeldTransactionOptions } from '../../brain/held-transaction.js';
import { outsideWriteBound, SERVER_FIRST_MARGIN_MS, withinWriteBoundOf, writeTimeoutMs } from '../../db/write-bound.js';
import type { MediaJobDoc } from '../../config/types.js';
import { spaceCollection } from '../../db/space-collection.js';
import { isSpaceNotWritable } from '../../spaces/space-write-gate.js';

/** A fresh claim token. Random rather than time-based: two pods claiming in the same millisecond must differ. */
export function newClaimToken(): string {
  // `randomUUID` is available on Node 18+; this module is imported by the worker, never by the client.
  return crypto.randomUUID();
}

/**
 * Thrown when a job's claim was taken away while it was running.
 *
 * Not a failure of the work: the file is fine and another claimant is already on it. The worker treats it
 * as an abandonment — no `failJob` (which would burn an attempt and write a `lastError` describing nothing
 * wrong), no `completeJob` (which would mark a re-queued job done).
 */
export class JobLeaseLostError extends Error {
  readonly spaceId: string;
  readonly jobId: string;

  constructor(spaceId: string, jobId: string) {
    super(`Lease lost for ${spaceId}/${jobId} — the job was re-queued while it was still running`);
    this.name = 'JobLeaseLostError';
    this.spaceId = spaceId;
    this.jobId = jobId;
  }
}

/**
 * True when a run should STOP without failing its job: its claim was taken (moved, deleted, re-uploaded, stall
 * recovery), or its space stopped taking writes because it is being deleted or renamed away
 * (`spaces/space-write-gate.ts`). In both, nothing the run produced belongs anywhere, and failing the job would spend
 * an attempt and record a `lastError` for work that did nothing wrong.
 */
export function isAbandonment(err: unknown): boolean {
  return isLeaseLost(err) || isSpaceNotWritable(err);
}

/** True when `err` is a lost lease, including across module instances (name check, not `instanceof`). */
export function isLeaseLost(err: unknown): boolean {
  return err instanceof JobLeaseLostError
    || (err instanceof Error && err.name === 'JobLeaseLostError');
}

/** The run a write speaks for: the job it claimed and the token the claim carried. */
export interface JobClaim {
  jobId: string;
  /** Absent on a claim made by a build that predates tokens; the fence then checks the status alone. */
  claimToken?: string | null;
  /**
   * The SHA-256 of the bytes this run analyses: the job's own (`MediaJobDoc.sha256`, set by the write door), built once where the claim is.
   * The derived-row writers (`derived-fields.ts`) stamp it on every row the run makes, INSIDE, so no caller can drop it, and the run's start
   * clears the rows another run's bytes made (`clearRowsOfOtherBytes`). Absent on a job with no known hash (an extracted image's, a lazy
   * repair's): such a run stamps nothing and clears nothing.
   */
  sourceSha256?: string | undefined;
}

/**
 * Stop a run at a hop boundary once the lease flag says its claim is gone: throw `JobLeaseLostError`, so nothing after it spends a model
 * budget on work another run is redoing and the worker ends the run as ABANDONED. The check every hop makes before its model call;
 * `shouldStop` is the worker's flag, which a heartbeat that matched nothing sets (`MediaProgressOpts`).
 */
export function stopIfLeaseLost(spaceId: string, run: { claim: JobClaim; shouldStop?: () => boolean }): void {
  if (run.shouldStop?.()) throw new JobLeaseLostError(spaceId, run.claim.jobId);
}

/** The filter that matches a job only while `claim` still holds it — the heartbeat's rule, in one place. */
function heldBy(claim: JobClaim): Record<string, unknown> {
  return { _id: claim.jobId, status: 'processing', ...(claim.claimToken ? { claimToken: claim.claimToken } : {}) };
}

/** Whether a transaction whose commit failed landed after all, asked with what it returned. */
type Landed<T> = HeldTransactionOptions<T>['landed'];

/**
 * Run `writes` only if `claim` still holds its job, atomically with the check — or throw `JobLeaseLostError` and write
 * nothing.
 *
 * The check is a WRITE to the job document inside the transaction, and that is the part a hand-written copy drops. A
 * matching read inside a transaction orders against nothing: a revocation landing between the read and the commit
 * conflicts with no document the transaction wrote, so both succeed and the results land under a claim that was
 * already gone. Writing the job makes the database serialise the two — a revocation that lands first leaves this
 * filter matching nothing; one that lands second waits for the commit, and then finds the results in place.
 *
 * **A write that stamps a position holds the floor** (`opts.positionHolder`, the holder's registered name): the transaction then runs through
 * `inHeldTransaction` (`brain/held-transaction.ts`), the one way a transaction that stamps positions is run, so a position-paged reader of the
 * space does not pass a position whose row has not committed. Without it the transaction holds none: the fence is a counter on a job
 * row, which no position-paged reader waits for. (Of this module's callers only the derived description stamps one; the derived rows
 * themselves are local, carry no position, and are never paged.)
 *
 * **`opts.landed` is for a caller that does something after the commit** (`db/bounded-transaction.ts`): a commit that landed while its answer was lost is
 * otherwise a failed write to the run, which ends its job, and what should have followed is done by nobody. A write that holds the floor must give it.
 *
 * A write refused by a conflict is retried by `withTransaction` from the top, so `writes` must be safe to run twice:
 * delete what it is about to insert rather than rely on the insert being the first. The transaction is ended by a bound
 * (`db/bounded-transaction.ts`, at {@link leasedWriteBoundMs}) — a job row locked elsewhere is a `StoreTimeout`, not a two-minute
 * wait.
 */
export async function writeUnderClaim<T>(
  spaceId: string,
  claim: JobClaim,
  writes: (session: ClientSession) => Promise<T>,
  opts: { positionHolder?: undefined; landed?: Landed<T> } | { positionHolder: string; landed: Landed<T> } = {},
): Promise<T> {
  const fenced = async (session: ClientSession): Promise<T> => {
    const held = await col<MediaJobDoc>(spaceCollection(spaceId, 'mediaJobs')).updateOne(
      asFilter<MediaJobDoc>(heldBy(claim)), { $inc: { fencedWrites: 1 } }, { session },
    );
    if (held.matchedCount === 0) throw new JobLeaseLostError(spaceId, claim.jobId);
    return await writes(session);
  };
  const boundMs = leasedWriteBoundMs();
  return opts.positionHolder === undefined
    ? inBoundedTransaction(fenced, { boundMs, ...(opts.landed ? { landed: opts.landed } : {}) })
    : inHeldTransaction(spaceId, opts.positionHolder, fenced, { boundMs, landed: opts.landed });
}

/**
 * Throw `JobLeaseLostError` unless `claim` still holds its job — decided by the fence's WRITE to the job document ({@link writeUnderClaim}),
 * not by a read ({@link holdsClaim}). For a run's step that has no transaction of its own to carry the fence (a queue cancel, a retire, a
 * byte removal): asked right before it, so a run that lost its claim to a re-upload stops at the step instead of doing it over the new
 * run's work. It narrows the window to the step's own length and does not close it; what can join a transaction does (`writeUnderClaim`).
 */
export async function fenceOnClaim(spaceId: string, claim: JobClaim): Promise<void> {
  await writeUnderClaim(spaceId, claim, async () => undefined);
}

/**
 * How long a leased write may take, ms: the deadline across its transaction and the cap on its commit — a multiple of the write bound,
 * so the operator's setting moves it and a lock held elsewhere still ends it in a bound of the same kind.
 *
 * Not the write bound itself, because a conversion's write is its WHOLE set of derived rows in one transaction, so its size is the
 * file's and not a record's. The server's own transaction lifetime ends it, which is what a conversion's commit needs; the write bound's
 * own figure would refuse it and the job would be retried at the same size for ever. A hold that encloses the write still ends it sooner.
 */
const LEASED_WRITE_BOUND_FACTOR = 2;
const leasedWriteBoundMs = (): number => LEASED_WRITE_BOUND_FACTOR * writeTimeoutMs();

/**
 * Run a write that TAKES A CLAIM AWAY from a run, or waits for one that holds it — a delete's job cancel, a move's hold, a space wipe's
 * cancel, the heartbeat — bounded as the holder is.
 *
 * ## What it prevents
 *
 * A run's write is a transaction that writes its job document ({@link writeUnderClaim}), bounded at {@link leasedWriteBoundMs}. Every
 * write that revokes or waits on a claim writes that same document, so it waits for the transaction — inside a request's own bound, which
 * is the write bound: HALF the holder's. The waiter then gave up before the holder had to, and a delete, a move or a wipe failed with a
 * store timeout for a write that was merely slow. The figure lives here, in the one module that revokes a claim, so no caller can
 * leave it out and no caller adds a bound of its own.
 *
 * ## What it guarantees
 *
 * No fenced write holds a job document longer than `leasedWriteBoundMs()` (twice the write bound); a revocation or a heartbeat waits that
 * long PLUS `SERVER_FIRST_MARGIN_MS`, and is not ended sooner by an enclosing request's tighter scope. The margin is why the budget is not
 * the holder's own figure: a holder may end at its bound with its commit still racing the server's deadline (the commit, the lock
 * hand-off, a write-conflict retry and the acknowledgement come after the bound's last statement), and a revoker with the same budget,
 * started after the holder, met that end at the same instant and gave up on its own deadline while the holder's transaction was still
 * finishing (Q-873: a move's hold failed in CI's Full run 44163324512). The revoker outlives the holder's whole transaction. That includes a statement of the write that reaches
 * the server after the bound ended it: the transaction is sealed (`db/bounded-transaction.ts`), so it cannot open a transaction nobody
 * owns. The one exception is a seal that is never answered, which is logged as an ERROR; until a later seal or kill, a late statement
 * may then hold the job document. A store at its bound costs a media job that figure
 * per derived row it writes, and ends the run with `StoreTimeout`, which the worker retries with backoff.
 *
 * `outsideWriteBound` is required: `withinWriteBoundOf` cannot raise an enclosing scope's lower deadline (`db/write-bound.ts`), and a
 * request runs inside one. The write is therefore NOT under the request's hold: what bounds it is this figure.
 */
export function revokingClaims<T>(run: () => Promise<T>): Promise<T> {
  return outsideWriteBound(() => withinWriteBoundOf(leasedWriteBoundMs() + SERVER_FIRST_MARGIN_MS, run));
}

/**
 * Whether `claim` still holds its job — for a decision that follows from something the run OBSERVED, not a write.
 *
 * A read is enough here, where it is not for `writeUnderClaim`, because of what triggers the question: a run asks it
 * after finding its file gone from disk. Whoever took the file away took the claim FIRST (a move holds the file's jobs
 * before it touches the disk), so by the time the absence is visible the revocation already is. A run that finds its
 * claim gone must leave the file's records alone — the path it would clean up is the one a move is carrying away.
 */
export async function holdsClaim(spaceId: string, claim: JobClaim): Promise<boolean> {
  const held = await col<MediaJobDoc>(spaceCollection(spaceId, 'mediaJobs')).countDocuments(
    asFilter<MediaJobDoc>(heldBy(claim)), { limit: 1 },
  );
  return held > 0;
}

/**
 * Throw `JobLeaseLostError` unless `claim` still holds its job: {@link holdsClaim}'s read, asked where a run must not go on without it
 * (before a paid provider call, before a write that cannot join a transaction, before reconciling a "deleted" source).
 *
 * It narrows a window only: a READ, not a fence. A revocation landing after the read still leaves the step that follows it unfenced; what
 * can join a transaction is `writeUnderClaim`'s, and a step that cannot is `fenceOnClaim`'s. Spelled as a bare `if (!(await holdsClaim(...)))
 * throw` at each site, the throw (and its job id) was the part a copy could get wrong.
 */
export async function assertHoldsClaim(spaceId: string, claim: JobClaim): Promise<void> {
  if (!(await holdsClaim(spaceId, claim))) throw new JobLeaseLostError(spaceId, claim.jobId);
}

/**
 * How long a heartbeat may be withheld while a phase makes many small steps.
 *
 * Chunk embedding lands a step every ~200 ms and each heartbeat is a database write, so an unthrottled
 * heartbeat would triple the writes the phase performs to say nothing new. 2 s is far below any usable
 * `stalledJobTimeoutMs` (the minimum the API accepts is 30 s) and far above the cost of a write.
 */
export const HEARTBEAT_MIN_INTERVAL_MS = 2_000;

/**
 * Should this step's heartbeat be written, given when the last one was?
 *
 * `isLast` forces a write so the final state of a phase is always recorded — a progress bar that stops at
 * 47/50 because the last three steps fell inside the throttle window reads as a hang.
 */
export function shouldHeartbeat(lastWriteAt: number, now: number, isLast = false): boolean {
  return isLast || now - lastWriteAt >= HEARTBEAT_MIN_INTERVAL_MS;
}

/**
 * One line describing a job that stall recovery is about to re-queue.
 *
 * Exists because the log said `reset 1 stalled job(s) to pending` at `info`, which names neither the file
 * nor how long it was quiet — so a fleet whose large documents were being recovered mid-flight had a
 * `WARN`-free log and no way to connect the restarts to a document. Everything an operator needs to decide
 * "too slow" vs "wedged" goes on the line: which file, how long silent, how big, which step it was in, and
 * which attempt this is.
 */
export function stalledJobWarning(job: {
  spaceId?: string;
  _id?: string;
  filePath?: string;
  progressAt?: string | null;
  claimedAt?: string | null;
  attempts?: number;
  maxAttempts?: number;
  progress?: { step?: string; done?: number; total?: number } | null;
}, nowMs: number, sizeBytes?: number): string {
  const since = job.progressAt ?? job.claimedAt ?? null;
  const quietMs = since ? Math.max(0, nowMs - Date.parse(since)) : NaN;
  const quiet = Number.isFinite(quietMs) ? `${Math.round(quietMs / 1000)}s` : 'unknown time';
  const where = job.progress?.step
    ? `${job.progress.step}${job.progress.done !== undefined ? ` ${job.progress.done}/${job.progress.total ?? '?'}` : ''}`
    : 'no step reported';
  const size = sizeBytes !== undefined && Number.isFinite(sizeBytes)
    ? `${(sizeBytes / 1024).toFixed(0)} KiB` : 'unknown size';
  return `Media worker: re-queued ${job.spaceId ?? '?'}/${job.filePath ?? job._id ?? '?'} after ${quiet}`
    + ` with no progress (${size}, last step: ${where}, attempt ${job.attempts ?? '?'}/${job.maxAttempts ?? '?'}).`
    + ` If the file is large and the instance is CPU-bound this is a slow job being killed, not a stuck one:`
    + ` raise stalledJobTimeoutMs or lower embedding.embedConcurrency.`;
}
