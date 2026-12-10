/**
 * The laid-out cloud, kept (Q-1073): positions are stored per space or view with the revision they were laid out at, so an open at the same
 * revision draws them with no layout run, and after writes only the new records are placed.
 *
 * `layoutCloud` answers the positions of a parsed cloud by one of three paths:
 * - `cached`: the store holds this space's (or view's) layout at this revision with exactly these records; nothing runs.
 * - `placed`: the store holds an older layout and at most {@link NEW_SHARE_FOR_FULL_RUN} of the records are new. Every known record keeps its
 *   position exactly (pinned); each new one starts beside its placed neighbours and settles in {@link LOCAL_TICKS} cool ticks; records gone are
 *   dropped. With no new record, nothing runs.
 * - `full`: no usable stored layout, more new records than that share, or "Re-arrange" asked: a full run of {@link FULL_LAYOUT_TICKS} ticks.
 *
 * What it prevents:
 * - A layout that fails or stalls because storage does. The store is optional to the answer: a store that refuses to read, or to write (a full
 *   quota, a private window, no IndexedDB at all) leaves a fresh or placed layout answered, and `stored` says what the store did and why when it
 *   did not; a store that never answers is not waited for beyond {@link STORE_WAIT_MS} (the read; the write is not waited for at all). This
 *   guard is in here, so no caller can drop it; a stored value of the wrong shape counts as none.
 * - A layout that never draws because its worker never started, could not be made, or died without a word. The default runner falls back to the
 *   main thread for a small cloud, in chunks that let the page paint and stop it, and names the cause for a large one ({@link layoutWithFallback}).
 * - Positions stored under a revision that does not name the cloud. An answer whose revision is empty (a write still landing below the top, so
 *   the server cannot name the state it answers) is laid out but never stored, and an empty stored revision is never a match.
 * - One space's layout drawn for another: the store's key is the cloud's `space`, the space or view the request named.
 * - A cut answer (the server's first records of a space larger than its ceiling, bundle-443) throwing away the layout of a visit that held more of
 *   the space: its own records are laid out from the stored layout, but it is written only where the store held no more records than it has.
 * - A browser that keeps what a person was once allowed to see. The store holds, per space or view, the revision, a salt, a digest of each record's
 *   member and id (never the id or the member name itself), and three coordinates per record: no name, no type, no edge. It keeps at most
 *   {@link MAX_STORED_SCOPES} scopes (the least recently used dropped) and has `delete(scope)` and `clear()`. Calling `clear()` on logout and
 *   `delete(scope)` when access to a space or view is lost belongs to the page that mounts the cache (the bundle's row B2), which aborts its running
 *   layouts first: until it does, a layout stays in the browser. A layout still running when either is called is not written afterwards
 *   ({@link LayoutStore.generation}), and a database of the first version, which kept the member and id themselves, is emptied on upgrade. A
 *   position that is not a finite number makes a stored layout unusable.
 */
import type { GraphCloud } from './cloud';
import { ENTITY_KIND } from './record-kinds';
import { startLayoutRequest, type LayoutMessage, type LayoutRequest } from './layout.worker';
import { FORCE_LAYOUT_DEFAULTS } from '../diagram-layout/force-layout-3d';
import { AXIS_Y as Y, AXIS_Z as Z, DIM } from '../diagram-layout/placement-3d';

/** A full run's ticks: the force layout's default, as the mockup ran it. */
export const FULL_LAYOUT_TICKS = FORCE_LAYOUT_DEFAULTS.ticks;
/** A local placement's ticks and starting heat: enough for a new record to settle beside its neighbours, too cool to fling it. */
export const LOCAL_TICKS = 40;
export const LOCAL_ALPHA = 0.3;
/** Above this share of new records, a placement would crowd them: lay the whole cloud out again (decomposition f48, Q2 2a). */
export const NEW_SHARE_FOR_FULL_RUN = 0.2;
/** The stream's period, in ticks. */
export const STREAM_EVERY = 10;
/** The only seed: the same history gives the same picture in one browser engine (trig functions differ across engines, and a placed layout differs from a full run). */
export const LAYOUT_SEED = FORCE_LAYOUT_DEFAULTS.seed;
/** A new record starts this far from its neighbours' centre (one link's length), on a direction of its own. */
const PLACE_DISTANCE = FORCE_LAYOUT_DEFAULTS.linkDistance;
/** The golden angle, so the directions of the new records spread over the sphere (a Fibonacci sphere) with no randomness. */
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const HALF = 0.5;
const SPAN_OF_UNIT_RANGE = 2;
/** The IndexedDB database and object store the layouts live in. */
const LAYOUT_DB = 'ythril-graph-cloud-layouts';
const LAYOUT_DB_VERSION = 2;
/** The version from which entries are keyed by a digest; a database below it holds entries keyed by the member and the id themselves. */
const DIGEST_KEYS_VERSION = 2;
const LAYOUT_OBJECT_STORE = 'layouts';
/** The object store with the order the scopes were used in, under one key. */
const USED_OBJECT_STORE = 'used';
const USED_KEY = 'scopes';
/** The scopes the IndexedDB store keeps; beyond them the least recently used is dropped. */
export const MAX_STORED_SCOPES = 6;

/** A layout as stored: the revision it was laid out at, the salt of its digests, a digest of each record's key in order, and three coordinates per record. */
export interface StoredLayout {
  readonly revision: string;
  readonly salt: string;
  readonly digests: readonly string[];
  readonly positions: Float32Array;
}

/**
 * Where layouts are kept, one per space or view. Any call may reject; the cache then lays out without it.
 *
 * `delete` and `clear` are for whoever mounts the cache (the Graph tab's page, bundle row B2): `clear()` on logout and `delete(scope)` when access
 * to a space or view is lost, so a layout does not outlive the right to see its records on a shared machine. The page aborts the layouts it has
 * running (the `signal` of {@link LayoutCloudOptions}) before it calls either.
 *
 * `generation` is what makes that hold for a layout the page could not stop: a count that `clear()` and `delete(scope)` raise before they return.
 * `layoutCloud` notes it when it starts and drops its write when it has changed since, so a layout still running when the cache was cleared never
 * writes its record digests back afterwards (a custom runner that ignores the signal, or a layout that ends in the same task as the clear).
 */
export interface LayoutStore {
  readonly generation: number;
  get(scope: string): Promise<StoredLayout | undefined>;
  put(scope: string, layout: StoredLayout): Promise<void>;
  delete(scope: string): Promise<void>;
  clear(): Promise<void>;
}

/**
 * A store that keeps nothing: what a layout is laid out with when the real one cannot be opened (IndexedDB blocked or full), so the cloud is
 * drawn from a fresh layout and the next visit lays it out again, instead of `layoutCloud` falling back on a default store that fails the same way.
 */
export const NO_LAYOUT_STORE: LayoutStore = Object.freeze({
  generation: 0,
  get: async () => undefined,
  put: async () => undefined,
  delete: async () => undefined,
  clear: async () => undefined,
});

/** Runs a layout request and answers its final positions; `onPositions` sees the stream. */
export type LayoutRunner = (request: LayoutRequest, onPositions?: (positions: Float32Array) => void, signal?: AbortSignal) => Promise<Float32Array>;

export type LayoutPath = 'cached' | 'placed' | 'full';

export interface CloudLayout {
  /** Three per record of the cloud, in its record order. */
  readonly positions: Float32Array;
  readonly path: LayoutPath;
  /** New records placed beside their neighbours (path `placed`). */
  readonly placed: number;
  /** Stored records the cloud no longer holds. */
  readonly dropped: number;
  /**
   * What the store did, once it has: the layout is answered without waiting for the write. Never rejects; it settles at the latest when the wait
   * for the write ({@link STORE_WAIT_MS}) is over.
   */
  readonly stored: Promise<StoreOutcome>;
}

export interface StoreOutcome {
  /** Whether the layout is now in the store at the cloud's revision. */
  readonly stored: boolean;
  /** Why the store could not be read or written, when it could not. */
  readonly error?: string;
}

/** How long the cache waits for one answer of the store before it goes on without it. */
export const STORE_WAIT_MS = 3000;

export interface LayoutCloudOptions {
  /** Default: the browser's IndexedDB ({@link indexedDbLayoutStore}). */
  readonly store?: LayoutStore;
  /** Default: a Web Worker ({@link layoutInWorker}). */
  readonly run?: LayoutRunner;
  /** "Re-arrange": a full run whatever the store holds. */
  readonly rearrange?: boolean;
  readonly onPositions?: (positions: Float32Array) => void;
  /** Aborting it ends the wait for the store's read, and the run. */
  readonly signal?: AbortSignal;
  /** Default {@link STORE_WAIT_MS}. */
  readonly storeWaitMs?: number;
}

/** The two lanes of {@link digestOf}: each an FNV-1a style hash with its own start and its own odd multiplier, so a clash in one is not a clash in both. */
const DIGEST_START_A = 2166136261, DIGEST_START_B = 3266489909;
const DIGEST_PRIME_A = 16777619, DIGEST_PRIME_B = 2654435761;
const HEX = 16, HEX_PER_LANE = 8, SALT_WORDS = 2;

/** A digest of `text`: 64 bits as 16 hex digits. It is not secret-keeping, only unreadable: a stored digest names no member and no id. */
function digestOf(text: string): string {
  let a = DIGEST_START_A, b = DIGEST_START_B;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, DIGEST_PRIME_A);
    b = Math.imul(b ^ c, DIGEST_PRIME_B);
  }
  return (a >>> 0).toString(HEX).padStart(HEX_PER_LANE, '0') + (b >>> 0).toString(HEX).padStart(HEX_PER_LANE, '0');
}

/** A fresh salt for a scope's digests, so one record gives different digests in two scopes' stores. */
function newSalt(): string {
  const words = new Uint32Array(SALT_WORDS);
  globalThis.crypto.getRandomValues(words);
  return Array.from(words, (w) => w.toString(HEX)).join('');
}

/**
 * A record's key across revisions is its kind, its member and its id (two members of a view may hold one id, and a fact, a chrono entry or a
 * file may hold the id of an entity; bundle-443, A-F5); what is stored is that key's digest under `salt`, so the store holds no id and no
 * member name. An entity's key is spelled as it was before kinds, so a layout stored by an older client is still read.
 */
function recordDigests(cloud: GraphCloud, salt: string): string[] {
  const kind = cloud.kind;
  return cloud.ids.map((id, i) => digestOf(kind[i] === ENTITY_KIND ? `${salt}\n${cloud.members[cloud.member[i]]}\n${id}` : `${salt}\n#${kind[i]}\n${cloud.members[cloud.member[i]]}\n${id}`));
}

function reason(e: unknown): string {
  return e instanceof Error ? `${e.name}: ${e.message}` : String(e);
}

/** The stored value when it is a layout of the right shape at a non-empty revision, else undefined. */
function usable(value: unknown): StoredLayout | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const v = value as Partial<StoredLayout>;
  if (typeof v.revision !== 'string' || v.revision === '' || typeof v.salt !== 'string' || !Array.isArray(v.digests) || !(v.positions instanceof Float32Array)) return undefined;
  if (v.positions.length !== v.digests.length * DIM || !v.digests.every((k) => typeof k === 'string')) return undefined;
  if (!v.positions.every(Number.isFinite)) return undefined;
  return v as StoredLayout;
}

/**
 * The start positions of a placement: every known record where it was; each new one beside the records already placed among its neighbours, in a
 * walk out from the known records, a frontier (the unplaced records that touch a placed one) at a time, each frontier in index order, so the
 * result does not depend on anything but the cloud; the rest around the cloud's centre at its mean radius.
 *
 * What it prevents: a walk that places one link of a chain per pass and scans every record each pass, which for a chain of new records whose
 * indexes fall along it costs about its length times the cloud's size, on the main thread, after a write. Here each record joins one frontier, and
 * each neighbour entry is read a bounded number of times. `steps` counts the records and neighbour entries the walk read, so a spec can bound it
 * by the cloud and not by a clock.
 */
export function placeNew(cloud: GraphCloud, init: Float32Array, known: Uint8Array, newCount: number): { steps: number } {
  let steps = 0;
  const n = cloud.ids.length;
  const placed = known.slice(), queued = new Uint8Array(n);
  let k = 0;
  const direction = (): [number, number, number] => {
    const y = 1 - (SPAN_OF_UNIT_RANGE * (k + HALF)) / newCount, r = Math.sqrt(1 - y * y), phi = k * GOLDEN_ANGLE;
    k++;
    return [r * Math.cos(phi), y, r * Math.sin(phi)];
  };
  let behind: number[] = [];
  for (let i = 0; i < n; i++) { steps++; if (placed[i]) behind.push(i); }
  while (behind.length > 0) {
    const frontier: number[] = [];
    for (const u of behind) {
      for (let q = cloud.neighbourStart[u]; q < cloud.neighbourStart[u + 1]; q++) {
        steps++;
        const v = cloud.neighbours[q];
        if (!placed[v] && !queued[v]) { queued[v] = 1; frontier.push(v); }
      }
    }
    frontier.sort((a, b) => a - b);
    for (const i of frontier) {
      let sx = 0, sy = 0, sz = 0, c = 0;
      for (let q = cloud.neighbourStart[i]; q < cloud.neighbourStart[i + 1]; q++) {
        steps++;
        const j = cloud.neighbours[q];
        if (!placed[j]) continue;
        sx += init[j * DIM]; sy += init[j * DIM + Y]; sz += init[j * DIM + Z]; c++;
      }
      const [dx, dy, dz] = direction();
      init[i * DIM] = sx / c + dx * PLACE_DISTANCE; init[i * DIM + Y] = sy / c + dy * PLACE_DISTANCE; init[i * DIM + Z] = sz / c + dz * PLACE_DISTANCE;
      placed[i] = 1;
    }
    behind = frontier;
  }
  let cx = 0, cy = 0, cz = 0, c = 0;
  for (let i = 0; i < n; i++) if (known[i]) { cx += init[i * DIM]; cy += init[i * DIM + Y]; cz += init[i * DIM + Z]; c++; }
  if (c > 0) { cx /= c; cy /= c; cz /= c; }
  let radius = 0;
  for (let i = 0; i < n; i++) if (known[i]) radius += Math.hypot(init[i * DIM] - cx, init[i * DIM + Y] - cy, init[i * DIM + Z] - cz);
  radius = c > 0 ? radius / c : PLACE_DISTANCE;
  for (let i = 0; i < n; i++) {
    if (placed[i]) continue;
    const [dx, dy, dz] = direction();
    init[i * DIM] = cx + dx * radius; init[i * DIM + Y] = cy + dy * radius; init[i * DIM + Z] = cz + dz * radius;
  }
  return { steps };
}

let defaultStore: LayoutStore | undefined;

/** The positions of `cloud`: from the store, by placing its new records, or by a full run (see the module's docblock). */
export async function layoutCloud(cloud: GraphCloud, options: LayoutCloudOptions = {}): Promise<CloudLayout> {
  const store = options.store ?? (defaultStore ??= indexedDbLayoutStore());
  const run = options.run ?? layoutWithFallback;
  const scope = cloud.space, revision = cloud.revision, n = cloud.ids.length;
  const waitMs = options.storeWaitMs ?? STORE_WAIT_MS;
  const generation = store.generation;
  let storeError: string | undefined;

  let previous: StoredLayout | undefined;
  if (!options.rearrange) {
    try {
      previous = usable(await within(waitMs, `reading the layout of ${scope}`, () => store.get(scope), options.signal));
    } catch (e) {
      if (options.signal?.aborted) throw options.signal.reason;
      storeError = reason(e);
    }
  }

  const request = (over: Partial<LayoutRequest>): LayoutRequest => ({
    count: n, src: cloud.src, dst: cloud.dst, seed: LAYOUT_SEED, ticks: FULL_LAYOUT_TICKS, every: STREAM_EVERY, ...over,
  });

  let positions: Float32Array, path: LayoutPath, placed = 0, dropped = 0;
  const salt = previous?.salt ?? newSalt();
  const digests = recordDigests(cloud, salt);
  const at = new Map<string, number>();
  previous?.digests.forEach((digest, i) => at.set(digest, i));
  const known = new Uint8Array(n);
  let newCount = n;
  if (previous) {
    newCount = 0;
    for (let i = 0; i < n; i++) if (at.has(digests[i])) known[i] = 1; else newCount++;
    dropped = previous.digests.length - (n - newCount);
  }

  if (!previous || newCount > NEW_SHARE_FOR_FULL_RUN * n) {
    path = 'full';
    positions = await run(request({}), options.onPositions, options.signal);
  } else {
    const init = new Float32Array(n * DIM);
    for (let i = 0; i < n; i++) {
      const j = at.get(digests[i]);
      if (j !== undefined) init.set(previous.positions.subarray(j * DIM, (j + 1) * DIM), i * DIM);
    }
    if (newCount === 0) {
      positions = init;
      path = previous.revision === revision && dropped === 0 ? 'cached' : 'placed';
    } else {
      placeNew(cloud, init, known, newCount);
      positions = await run(request({ ticks: LOCAL_TICKS, alpha: LOCAL_ALPHA, init, pinned: known }), options.onPositions, options.signal);
      path = 'placed';
      placed = newCount;
    }
  }

  // the write is not waited for: the positions are answered now, and `stored` says what the store did when it did it
  let stored: Promise<StoreOutcome>;
  if (path === 'cached' || revision === '') {
    stored = Promise.resolve({ stored: path === 'cached', error: storeError });
  } else if (cloud.cut && previous && previous.digests.length > n) {
    // a cut answer is part of a larger space: it never overwrites the layout of a visit that held more of it (design B-F3)
    stored = Promise.resolve({ stored: false, error: storeError });
  } else if (options.signal?.aborted || store.generation !== generation) {
    // the page left, or the cache was cleared or this scope deleted, while the layout ran: its digests are not written back
    stored = Promise.resolve({ stored: false, error: options.signal?.aborted ? 'the layout was aborted, so it is not stored' : 'the layout store was cleared while the layout ran, so it is not stored' });
  } else {
    stored = within(waitMs, `storing the layout of ${scope}`, () => store.put(scope, { revision, salt, digests, positions }))
      .then((): StoreOutcome => ({ stored: true, error: storeError }), (e: unknown): StoreOutcome => ({ stored: false, error: reason(e) }));
  }
  return { positions, path, placed, dropped, stored };
}

/**
 * `work`'s answer, or a rejection once `waitMs` has passed without one, or `signal`'s reason once it aborts: a store that never answers (a database
 * held by a stuck tab) must not hold the layout. The call runs inside the promise, so a store that throws at once is a rejection too.
 */
function within<T>(waitMs: number, what: string, work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    const end = (): void => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); };
    const onAbort = (): void => { end(); reject(signal?.reason); };
    const timer = setTimeout(() => { end(); reject(new Error(`the layout store did not answer ${what} within ${waitMs} ms`)); }, waitMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    new Promise<T>((r) => r(work())).then((v) => { end(); resolve(v); }, (e: unknown) => { end(); reject(e); });
  });
}

/** The worker could not start or died without a word of its own: its script did not load, or it threw before it could answer. */
export class LayoutWorkerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LayoutWorkerError';
  }
}

/** Up to this many records, a worker that cannot start is replaced by the same layout on the main thread (a few seconds at most); above it the layout is refused. */
export const MAIN_THREAD_LAYOUT_LIMIT = 3000;

/** The ticks the main-thread fallback runs before it yields to the page: a few tens of milliseconds at the limit, so the page paints and can stop it between chunks. */
export const MAIN_THREAD_CHUNK_TICKS = 10;

/** A turn of the page's event loop: what lets it paint and handle an abort. */
const nextTask = (): Promise<void> => new Promise<void>((resolve) => { setTimeout(resolve, 0); });

/**
 * A {@link LayoutRunner} that runs a request on this thread: the worker's own run, so a run here is the run a worker would have made, in chunks of
 * {@link MAIN_THREAD_CHUNK_TICKS} ticks with a task of the page between them, streaming positions as it goes and ending, with `signal`'s reason,
 * at the first chunk boundary after it aborts.
 *
 * What it prevents: a page that freezes for the whole layout. All the ticks in one synchronous loop never let it paint, and an abort (a logout, a
 * lost space) could not reach a loop that never returned to the event loop.
 */
async function layoutOnMainThread(request: LayoutRequest, onPositions?: (positions: Float32Array) => void, signal?: AbortSignal): Promise<Float32Array> {
  const ended: { positions?: Float32Array; failure?: string } = {};
  const run = startLayoutRequest(request, (m) => {
    if (m.kind === 'positions') onPositions?.(m.positions);
    else if (m.kind === 'done') ended.positions = m.positions;
    else ended.failure = m.message;
  });
  for (;;) {
    if (signal?.aborted) throw signal.reason;
    if (run.advance(MAIN_THREAD_CHUNK_TICKS)) break;
    await nextTask();
  }
  if (ended.positions === undefined) throw new Error(ended.failure ?? 'the layout ended without positions');
  return ended.positions;
}

/**
 * The default {@link LayoutRunner}: the Web Worker ({@link layoutInWorker}); when the worker cannot start ({@link LayoutWorkerError}), the same
 * request on the main thread for a cloud of at most {@link MAIN_THREAD_LAYOUT_LIMIT} records, and above that a rejection that names the cause. A
 * request the worker refused is not run again here: it would be refused again.
 */
export const layoutWithFallback: LayoutRunner = async (request, onPositions, signal) => {
  try {
    return await layoutInWorker(request, onPositions, signal);
  } catch (e) {
    if (!(e instanceof LayoutWorkerError)) throw e;
    if (request.count > MAIN_THREAD_LAYOUT_LIMIT) {
      throw new LayoutWorkerError(`${e.message}; the cloud holds ${request.count} records, more than the ${MAIN_THREAD_LAYOUT_LIMIT} laid out on the main thread instead`);
    }
    return layoutOnMainThread(request, onPositions, signal);
  }
};

/**
 * How long a worker may stay silent before it counts as dead: a worker that is killed or hangs without an error event would leave the run unsettled
 * for good. The limit runs from the request and again from each message the worker sends (it sends the starting positions at once, then one every
 * `every` ticks), so a worker that keeps answering is never ended, however long the whole run takes: a fixed deadline for the whole run (300 ticks x
 * 1 s) ended a 100 000-record first layout that was still streaming (bundle-442 bench). Generous on purpose (ten ticks of a 100 000-record cloud took
 * about ten seconds there), so only a worker that has stopped answering is ended; its request then runs on the main thread, or is refused, as a
 * worker that cannot start is ({@link layoutWithFallback}).
 */
export const WORKER_SILENCE_MS = 60_000;

/** A {@link LayoutRunner} that runs each request in its own module Web Worker, ended when the run ends, when `signal` aborts or when it stops answering ({@link WORKER_SILENCE_MS}). */
export const layoutInWorker: LayoutRunner = (request, onPositions, signal) => new Promise<Float32Array>((resolve, reject) => {
  if (signal?.aborted) { reject(signal.reason); return; }
  let worker: Worker;
  try {
    worker = new Worker(new URL('./layout.worker', import.meta.url), { type: 'module' });
  } catch (e) {
    // no `Worker` at all, or a browser that refuses to make one (a SecurityError): the same fault as a script that did not load
    reject(new LayoutWorkerError(`layout worker could not be created: ${reason(e)}`));
    return;
  }
  const silent = (): void => { end(); reject(new LayoutWorkerError(`layout worker gave no answer within ${WORKER_SILENCE_MS} ms`)); };
  let deadline = setTimeout(silent, WORKER_SILENCE_MS);
  const end = (): void => { clearTimeout(deadline); worker.terminate(); signal?.removeEventListener('abort', onAbort); };
  const onAbort = (): void => { end(); reject(signal?.reason); };
  signal?.addEventListener('abort', onAbort, { once: true });
  worker.onmessage = (event: MessageEvent<LayoutMessage>) => {
    const m = event.data;
    // an answer shows the worker alive: the silence limit runs again from here
    clearTimeout(deadline);
    if (m.kind === 'positions') { deadline = setTimeout(silent, WORKER_SILENCE_MS); onPositions?.(m.positions); }
    else if (m.kind === 'done') { end(); resolve(m.positions); }
    else { end(); reject(new Error(m.message)); }
  };
  worker.onerror = (event) => {
    // handled here: the failure is answered by the fallback, so it is not also an uncaught error of the page
    event.preventDefault();
    end();
    reject(new LayoutWorkerError(event.message ? `layout worker failed: ${event.message}` : 'layout worker failed to load or start: the browser gave no reason (its script did not load)'));
  };
  worker.postMessage(request);
});

/** When each stored scope was last used, as a count: `clock` is the last count given, `at` holds each scope's. */
interface UsedScopes { clock: number; at: Array<[string, number]> }

function parseUsed(value: unknown): UsedScopes {
  const v = value as Partial<UsedScopes> | undefined;
  return v && typeof v.clock === 'number' && Array.isArray(v.at) ? { clock: v.clock, at: v.at.map(([scope, tick]): [string, number] => [scope, tick]) } : { clock: 0, at: [] };
}

function forgetScope(used: UsedScopes, scope: string): void {
  used.at = used.at.filter(([s]) => s !== scope);
}

function markUsed(used: UsedScopes, scope: string): void {
  forgetScope(used, scope);
  used.at.push([scope, ++used.clock]);
}

/** The scopes beyond the `keep` most recently used, oldest first. */
function leastRecentlyUsed(used: UsedScopes, keep: number): string[] {
  return [...used.at].sort((a, b) => a[1] - b[1]).slice(0, Math.max(0, used.at.length - keep)).map(([scope]) => scope);
}

/** The result of an IndexedDB request, or its error. */
function requestDone<T>(req: IDBRequest<T>, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error(`IndexedDB: ${what} failed`));
  });
}

/** A transaction's commit, or why it failed or was aborted (a full quota aborts it with QuotaExceededError). */
function transactionDone(tx: IDBTransaction, what: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const fail = (): void => reject(tx.error ?? new Error(`IndexedDB: ${what} failed`));
    tx.oncomplete = () => resolve();
    tx.onerror = fail;
    tx.onabort = fail;
  });
}

/**
 * The browser's IndexedDB as a {@link LayoutStore}: one value per space or view, at most {@link MAX_STORED_SCOPES} of them, the least recently used
 * dropped first (a second small object store holds when each scope was last read or written, as a count and not a time, so the order is exact).
 * Where IndexedDB is missing or refuses to open, every call rejects with the reason, and the cache lays out without it; a failed open is tried
 * again on the next call.
 *
 * What it prevents:
 * - A connection that stays dead for the session. The browser may close a connection (`onclose`: the storage was cleared, the profile moved), and
 *   a page that closed its own makes `transaction()` throw: either forgets the open, and the next call opens again (a throw is tried once more
 *   at once). A newer version asked for by another tab (`onversionchange`) closes this connection, so that tab is not blocked by this one.
 * - A connection that leaks. Every connection that is forgotten is closed first, and so is one whose open was refused as blocked and went through
 *   later, so none stays open for the session to hold back another tab's upgrade.
 * - A scope with no layout counted against the bound: a read notes its use in its own transaction, and only for a layout it found.
 */
export function indexedDbLayoutStore(name = LAYOUT_DB): LayoutStore {
  let opened: Promise<IDBDatabase> | undefined;
  let current: IDBDatabase | undefined;
  let generation = 0;
  /** Lets a connection go: it is closed, and the next call opens again. One dropped without `close()` stays open for the session and holds back another tab's upgrade. */
  const forget = (db: IDBDatabase): void => {
    db.close();
    if (current === db) { current = undefined; opened = undefined; }
  };
  const open = (): Promise<IDBDatabase> => (opened ??= new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB is not available here')); return; }
    const req = indexedDB.open(name, LAYOUT_DB_VERSION);
    let refused = false;
    req.onupgradeneeded = (event) => {
      for (const store of [LAYOUT_OBJECT_STORE, USED_OBJECT_STORE]) if (!req.result.objectStoreNames.contains(store)) req.result.createObjectStore(store);
      // a database of the first version keyed its entries by the record's member and id: they stay outside the bound and hold what the digests keep out
      if (event.oldVersion < DIGEST_KEYS_VERSION) req.transaction?.objectStore(LAYOUT_OBJECT_STORE).clear();
    };
    req.onsuccess = () => {
      const db = req.result;
      // an open that was refused (blocked by an older tab) and then went through: nobody waits for this connection, so it is not kept
      if (refused) { db.close(); return; }
      current = db;
      db.onclose = () => forget(db);
      db.onversionchange = () => forget(db);
      resolve(db);
    };
    req.onerror = () => reject(req.error ?? new Error(`IndexedDB refused to open ${name}`));
    req.onblocked = () => { refused = true; reject(new Error(`IndexedDB ${name} is held at an older version by another tab`)); };
  }).catch((e: unknown) => { opened = undefined; throw e; }));

  /** A transaction over `stores`; on a connection that is closed it opens again, once, before it gives up. */
  const begin = async (stores: string[], mode: IDBTransactionMode): Promise<IDBTransaction> => {
    for (let attempt = 0; ; attempt++) {
      const db = await open();
      try {
        return db.transaction(stores, mode);
      } catch (e) {
        forget(db);
        if (attempt >= 1) throw e;
      }
    }
  };
  const readUsed = async (tx: IDBTransaction): Promise<UsedScopes> => parseUsed(await requestDone(tx.objectStore(USED_OBJECT_STORE).get(USED_KEY), 'reading the scopes in use'));
  const writeUsed = (tx: IDBTransaction, used: UsedScopes): void => { tx.objectStore(USED_OBJECT_STORE).put(used, USED_KEY); };

  return {
    get generation() { return generation; },
    async get(scope) {
      // one transaction for the read and the note of its use, and a note only for a layout that was read: a scope another tab removed between two
      // transactions would come back as an entry with no layout, and count against the bound
      const tx = await begin([LAYOUT_OBJECT_STORE, USED_OBJECT_STORE], 'readwrite');
      const value = (await requestDone(tx.objectStore(LAYOUT_OBJECT_STORE).get(scope), `reading the layout of ${scope}`)) as StoredLayout | undefined;
      if (value === undefined) return undefined;
      try {
        const used = await readUsed(tx);
        markUsed(used, scope);
        writeUsed(tx, used);
        await transactionDone(tx, `noting the use of the layout of ${scope}`);
      } catch {
        // the order of use is the bound's, not the answer's: a layout that was read is answered whether or not its use was noted
      }
      return value;
    },
    async put(scope, layout) {
      const tx = await begin([LAYOUT_OBJECT_STORE, USED_OBJECT_STORE], 'readwrite');
      const layouts = tx.objectStore(LAYOUT_OBJECT_STORE);
      layouts.put(layout, scope);
      const used = await readUsed(tx);
      markUsed(used, scope);
      for (const gone of leastRecentlyUsed(used, MAX_STORED_SCOPES)) { layouts.delete(gone); forgetScope(used, gone); }
      writeUsed(tx, used);
      await transactionDone(tx, `storing the layout of ${scope}`);
    },
    async delete(scope) {
      generation++;
      const tx = await begin([LAYOUT_OBJECT_STORE, USED_OBJECT_STORE], 'readwrite');
      tx.objectStore(LAYOUT_OBJECT_STORE).delete(scope);
      const used = await readUsed(tx);
      forgetScope(used, scope);
      writeUsed(tx, used);
      await transactionDone(tx, `deleting the layout of ${scope}`);
    },
    async clear() {
      generation++;
      const tx = await begin([LAYOUT_OBJECT_STORE, USED_OBJECT_STORE], 'readwrite');
      tx.objectStore(LAYOUT_OBJECT_STORE).clear();
      tx.objectStore(USED_OBJECT_STORE).clear();
      await transactionDone(tx, 'clearing the layouts');
    },
  };
}
