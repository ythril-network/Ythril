/**
 * The cloud's layout off the main thread (Q-1072): a Web Worker that runs the 3D force layout and streams positions while it settles.
 *
 * A request names the records and edges (the cloud's `src`/`dst`), the seed, the ticks and how often to stream; optional start positions and pinned
 * records make it a local placement (the cache's few new records). The worker answers `positions` with the starting positions before the first tick, then every `every` ticks, each a copy in its own buffer
 * that it hands over (transferable, so posting costs no copy on the receiving side), then one `done` with the final positions in the layout's own
 * buffer; a request the layout refuses answers one `failed` naming the reason, and no positions.
 *
 * `runLayoutRequest` is the handler, exported so it is called directly where there is no worker (the client unit tests); the listener below is
 * registered only inside a worker scope. The page starts it as `new Worker(new URL('./layout.worker', import.meta.url), { type: 'module' })`
 * (`layoutInWorker` in `layout-cache.ts`).
 */
import { createForceLayout3d } from '../diagram-layout/force-layout-3d';

export interface LayoutRequest {
  readonly count: number;
  readonly src: Int32Array;
  readonly dst: Int32Array;
  readonly seed: number;
  /** The ticks of the run. */
  readonly ticks: number;
  /** The starting heat; below 1 for a local placement. */
  readonly alpha?: number;
  /** Post positions every this many ticks: a whole number above zero. */
  readonly every: number;
  /** Start positions, three per record; the run moves them. */
  readonly init?: Float32Array;
  /** One per record: non-zero keeps the record where `init` put it. */
  readonly pinned?: Uint8Array;
}

export type LayoutMessage =
  | { readonly kind: 'positions'; readonly tick: number; readonly positions: Float32Array }
  | { readonly kind: 'done'; readonly tick: number; readonly positions: Float32Array }
  | { readonly kind: 'failed'; readonly message: string };

export type PostLayoutMessage = (message: LayoutMessage, transfer: Transferable[]) => void;

/** A request begun and not yet finished: `advance` runs it a few ticks at a time, so a caller on the page's own thread can yield and stop between steps. */
export interface LayoutRun {
  /** Run up to `ticks` more ticks, posting each stream message that falls due; true once the run has ended, with `done` or `failed` posted. */
  advance(ticks: number): boolean;
}

/** Begin `request`: its refusal is posted at once (the run is then already ended), nothing else runs until `advance`. */
export function startLayoutRequest(request: LayoutRequest, post: PostLayoutMessage): LayoutRun {
  let layout;
  try {
    if (!Number.isInteger(request.every) || request.every < 1) throw new RangeError(`layout worker: every ${request.every} is not a whole number of ticks above zero`);
    layout = createForceLayout3d(request.count, request.src, request.dst, {
      seed: request.seed, ticks: request.ticks, alpha: request.alpha, init: request.init, pinned: request.pinned,
    });
  } catch (e) {
    post({ kind: 'failed', message: e instanceof Error ? e.message : String(e) }, []);
    return { advance: () => true };
  }
  let ended = false, started = false;
  return {
    advance(ticks) {
      if (ended) return true;
      // the starting positions go first, before any tick: the tab draws them at once instead of waiting `every` ticks, which at 20k
      // records took 1.6 s (bundle-442 bench); the run then moves them as usual
      if (!started && !layout.done()) {
        const copy = layout.positions.slice();
        post({ kind: 'positions', tick: layout.ticks, positions: copy }, [copy.buffer]);
      }
      started = true;
      for (let k = 0; k < ticks && !layout.done(); k++) {
        layout.tick();
        if (layout.ticks % request.every === 0 && !layout.done()) {
          const copy = layout.positions.slice();
          post({ kind: 'positions', tick: layout.ticks, positions: copy }, [copy.buffer]);
        }
      }
      if (!layout.done()) return false;
      ended = true;
      post({ kind: 'done', tick: layout.ticks, positions: layout.positions }, [layout.positions.buffer]);
      return true;
    },
  };
}

/** Run `request` to its end at once and post its stream, then `done`; or one `failed` when the request is refused. */
export function runLayoutRequest(request: LayoutRequest, post: PostLayoutMessage): void {
  startLayoutRequest(request, post).advance(Number.POSITIVE_INFINITY);
}

/** The part of a dedicated worker's global scope the listener uses (the client compiles against the DOM library, not the worker one). */
interface LayoutWorkerScope {
  addEventListener(type: 'message', listener: (event: MessageEvent<LayoutRequest>) => void): void;
  postMessage(message: LayoutMessage, transfer: Transferable[]): void;
}

if ('WorkerGlobalScope' in globalThis) {
  const scope = globalThis as unknown as LayoutWorkerScope;
  scope.addEventListener('message', (event) => runLayoutRequest(event.data, (message, transfer) => scope.postMessage(message, transfer)));
}
