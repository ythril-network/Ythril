/**
 * The async context a write request lives in, and the one way out of it (Q-961 S15 fix round 4, the third barrier review's R4; the request itself is
 * `rdf/triple-index/write-request.ts`).
 *
 * ## The question it answers
 *
 * "Is this code running inside the write request of a door, or was it started beside it?" The request is carried in an {@link AsyncLocalStorage}, so everything a
 * handler starts inherits it, including work it leaves running after its answer (a background job, a coalescing runner's pass). Such work is no part of the
 * request that started it: its writes would join that request's marker for as long as the request lives, and, once it ended, be written under no request.
 *
 * ## Why a module of its own
 *
 * The code that starts background work (`util/background-work.ts`, `sync/coalescing-runner.ts`) sits below the code that writes markers, and a module that imports
 * both would close an import cycle through the database door. This one imports nothing.
 *
 * ## What it prevents
 *
 * - **Detached work inside a request.** {@link detachedFromWriteRequest} runs a function with no request in context, so a job a request starts is never one of
 *   its writes; the job opens a request of its own where it writes (`withWriteRequest` with `own: true`).
 */
import { AsyncLocalStorage } from 'node:async_hooks';

/** What a write request keeps while it runs (`rdf/triple-index/write-request.ts` is its owner). */
export interface WriteRequestState {
  /** Whether the request still runs: a write that joins it after it ended (work a handler left running) is no part of it. */
  live: boolean;
  /** The request ended with a write that may still land after its answer: its markers stay open, and are abandoned once old. */
  leaveOpen: boolean;
  /** The marker of each space the request wrote to, as its write began (a promise, so concurrent writes of the request share one). */
  readonly markers: Map<string, Promise<{ readonly spaceId: string; readonly id: string } | null>>;
  /** The spaces whose marker is written: a write there starts in the same tick. */
  readonly ready: Set<string>;
}

const requests = new AsyncLocalStorage<WriteRequestState>();

/** The write request the caller runs in, or `undefined`. */
export const currentWriteRequest = (): WriteRequestState | undefined => requests.getStore();

/** Run `run` with `request` in context. */
export const runInWriteRequest = <T>(request: WriteRequestState, run: () => T): T => requests.run(request, run);

/** Run `run` outside any write request: work started beside a request, never part of it. */
export const detachedFromWriteRequest = <T>(run: () => T): T => requests.exit(run);
