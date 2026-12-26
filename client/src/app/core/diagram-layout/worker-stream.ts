/**
 * One request in a module Web Worker that streams messages, ended cleanly (Q-1114, extracted from the cloud layout's host of Q-1072): the cloud's
 * force layout (`graph-cloud/layout-cache.ts`) and the focus plane's stepped router (`route-steps.ts`) both run through it.
 *
 * A worker answers with messages that carry a `kind`: `failed` (with `message`) ends the run with that error, `done` ends it with the value
 * `onDone` makes of it, and every other kind is a step of the stream, handed to `onStream`. Where a worker cannot start, {@link runSliced} is the
 * caller's same-thread fallback: the same work a slice at a time, a turn of the page between two slices.
 *
 * ## What it prevents
 *
 * Every guard of a worker's run, held once so no caller drops one:
 * - A worker left running: it is terminated on done, on failure, on abort and on silence, and nothing it posts after that reaches the caller
 *   (a step of an old request drawn on a new request's plane).
 * - A dead worker that leaves its run unsettled for good: a worker that is killed or hangs without an error event is ended after
 *   `silenceMs` of silence, a limit re-armed by each message, so a long run that keeps answering is never ended (bundle-442's 100 000-record layout).
 * - A worker's load failure reported twice: `onerror` marks the event handled, since the caller's fallback answers it.
 * - A page frozen by its fallback: {@link runSliced} yields a macrotask between slices and stops at the first boundary after an abort.
 * - A request that cannot be sent (it cannot be cloned): the run ends with that error and the worker is terminated at once.
 *
 * The worker is made by the caller's `create`, which must spell `new Worker(new URL('./x.worker', import.meta.url), { type: 'module' })` itself:
 * the bundler finds a worker's module only in that literal form.
 */

/**
 * How long a worker may stay silent before it counts as dead: a worker that is killed or hangs without an error event would leave the run unsettled
 * for good. The limit runs from the request and again from each message the worker sends, so a worker that keeps answering is never ended,
 * however long the whole run takes: a fixed deadline for the whole run (300 ticks x 1 s) ended a 100 000-record first layout that was still
 * streaming (bundle-442 bench). Generous on purpose (ten ticks of a 100 000-record cloud took about ten seconds there), so only a worker that has
 * stopped answering is ended; its caller then falls back as for a worker that cannot start.
 */
export const WORKER_SILENCE_MS = 60_000;
/**
 * A silence timer that comes this much too late, ms, tells of a page that stood still itself (the computer slept, the page was frozen), not of a
 * silent worker: the limit then runs once more, and what the worker posted meanwhile is heard.
 */
const TIMER_LATE_MS = 5000;

/** The worker could not start or died without a word of its own: its script did not load, it threw before it could answer, or it went silent. The caller's fallback runs on it. */
export class WorkerStartError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkerStartError';
  }
}

/** A message a streaming worker posts: `done` and `failed` end the run, every other kind is a step. */
export interface WorkerMessage { readonly kind: string }

export interface WorkerRun<M extends WorkerMessage, T> {
  /** Names the worker in every error: "layout worker", "route worker". */
  readonly label: string;
  /** Makes the worker; see the module's note on the literal form. A throw is a worker that cannot be made ({@link WorkerStartError}). */
  readonly create: () => Worker;
  readonly request: unknown;
  readonly transfer?: Transferable[];
  /** Each step of the stream, in order; never called after the run settled. */
  readonly onStream: (message: M) => void;
  /** The run's value, from its `done` message. */
  readonly onDone: (message: M) => T;
  readonly signal?: AbortSignal;
  /** {@link WORKER_SILENCE_MS} unless given. */
  readonly silenceMs?: number;
}

/** An error as the layout's texts have always named it: `SecurityError: workers are not allowed here`. */
const describe = (e: unknown): string => (e instanceof Error ? `${e.name}: ${e.message}` : String(e));

/** Runs `run.request` in the worker `run.create` makes, and settles with `onDone`'s value, the worker's failure, the abort's reason, or a {@link WorkerStartError}. */
export function runInWorker<M extends WorkerMessage, T>(run: WorkerRun<M, T>): Promise<T> {
  const { label, signal } = run, silenceMs = run.silenceMs ?? WORKER_SILENCE_MS;
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    let worker: Worker;
    try {
      worker = run.create();
    } catch (e) {
      // no `Worker` at all, or a browser that refuses to make one (a SecurityError): the same fault as a script that did not load
      reject(e instanceof WorkerStartError ? e : new WorkerStartError(`${label} could not be created: ${describe(e)}`));
      return;
    }
    let settled = false;
    let armedAt = 0, deadline: ReturnType<typeof setTimeout>;
    const arm = (): void => { armedAt = Date.now(); deadline = setTimeout(silent, silenceMs); };
    const silent = (): void => {
      if (Date.now() - armedAt > silenceMs + TIMER_LATE_MS) { arm(); return; }
      settle(() => reject(new WorkerStartError(`${label} gave no answer within ${silenceMs} ms`)));
    };
    arm();
    const onAbort = (): void => settle(() => reject(signal?.reason));
    /** Ends the run once: the worker is terminated and nothing it posts afterwards reaches the caller. */
    const settle = (answer: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
      signal?.removeEventListener('abort', onAbort);
      answer();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    worker.onmessage = (event: MessageEvent<M>) => {
      // a message posted after the run settled (a step already in flight, a worker that does not stop) reaches no one
      if (settled) return;
      const m = event.data;
      // an answer shows the worker alive: the silence limit runs again from here
      clearTimeout(deadline);
      try {
        if (m.kind === 'done') { const value = run.onDone(m); settle(() => resolve(value)); }
        else if (m.kind === 'failed') { const text = (m as unknown as { message?: string }).message; settle(() => reject(new Error(text))); }
        else { arm(); run.onStream(m); }
      } catch (e) {
        settle(() => reject(e));
      }
    };
    worker.onerror = (event) => {
      // handled here: the failure is answered by the caller's fallback, so it is not also an uncaught error of the page
      event.preventDefault();
      settle(() => reject(new WorkerStartError(event.message ? `${label} failed: ${event.message}` : `${label} failed to load or start: the browser gave no reason (its script did not load)`)));
    };
    try {
      worker.postMessage(run.request, run.transfer ?? []);
    } catch (e) {
      // a request that cannot be sent (a DataCloneError) ends the run here: the worker, the abort listener and the silence timer would stay otherwise
      settle(() => reject(e));
    }
  });
}

/**
 * A turn of the page's event loop: what lets it paint and handle an abort. A message-channel task, not a timer: a timer set from inside a chain of
 * timers is held back to 4 ms after a few turns, which would cost each slice of the fallback a pause; a message task is not.
 */
export const nextTask = (): Promise<void> => new Promise<void>((resolve) => {
  if (typeof MessageChannel === 'undefined') { setTimeout(resolve, 0); return; }
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => { port1.close(); resolve(); };
  port2.postMessage(null);
});

/**
 * The same-thread fallback's loop: `advance` runs one slice and answers true once the work has ended; a macrotask of the page runs between two
 * slices, and the loop ends with `signal`'s reason at the first boundary after it aborts.
 *
 * What it prevents: a page that freezes for the whole work. All of it in one synchronous loop never lets the page paint, and an abort (a newer
 * pick, a logout) could not reach a loop that never returned to the event loop.
 */
export async function runSliced(advance: () => boolean, signal?: AbortSignal): Promise<void> {
  for (;;) {
    if (signal?.aborted) throw signal.reason;
    if (advance()) return;
    await nextTask();
  }
}
