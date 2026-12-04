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
 * - A layout that fails because storage does. The store is optional to the answer: a store that refuses to read, or to write (a full quota, a
 *   private window, no IndexedDB at all), leaves a fresh or placed layout answered with `stored: false` and the store's reason. This guard is in
 *   here, so no caller can drop it; a stored value of the wrong shape counts as none.
 * - Positions stored under a revision that does not name the cloud. An answer whose revision is empty (a write still landing below the top,
 *   commit daa8ad3a3) is laid out but never stored, and an empty stored revision is never a match.
 * - One space's layout drawn for another: the store's key is the cloud's `space`, the space or view the request named.
 */
import type { GraphCloud } from './cloud';
import type { LayoutMessage, LayoutRequest } from './layout.worker';
import { FORCE_LAYOUT_DEFAULTS } from '../diagram-layout/force-layout-3d';

/** Coordinates per record. */
const DIM = 3;
const Y = 1;
const Z = 2;
/** A full run's ticks: the force layout's default, as the mockup ran it. */
export const FULL_LAYOUT_TICKS = FORCE_LAYOUT_DEFAULTS.ticks;
/** A local placement's ticks and starting heat: enough for a new record to settle beside its neighbours, too cool to fling it. */
export const LOCAL_TICKS = 40;
export const LOCAL_ALPHA = 0.3;
/** Above this share of new records, a placement would crowd them: lay the whole cloud out again (decomposition f48, Q2 2a). */
export const NEW_SHARE_FOR_FULL_RUN = 0.2;
/** The stream's period, in ticks. */
export const STREAM_EVERY = 10;
/** The only seed: the same cloud gives the same picture in every browser. */
export const LAYOUT_SEED = FORCE_LAYOUT_DEFAULTS.seed;
/** A new record starts this far from its neighbours' centre (one link's length), on a direction of its own. */
const PLACE_DISTANCE = FORCE_LAYOUT_DEFAULTS.linkDistance;
/** The golden angle, so the directions of the new records spread over the sphere (a Fibonacci sphere) with no randomness. */
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const HALF = 0.5;
const SPAN_OF_UNIT_RANGE = 2;
/** The IndexedDB database and object store the layouts live in. */
const LAYOUT_DB = 'ythril-graph-cloud-layouts';
const LAYOUT_DB_VERSION = 1;
const LAYOUT_OBJECT_STORE = 'layouts';

/** A layout as stored: the revision it was laid out at, its records' keys in order, and three coordinates per record. */
export interface StoredLayout {
  readonly revision: string;
  readonly keys: readonly string[];
  readonly positions: Float32Array;
}

/** Where layouts are kept, one per space or view. Either call may reject; the cache then lays out without it. */
export interface LayoutStore {
  get(scope: string): Promise<StoredLayout | undefined>;
  put(scope: string, layout: StoredLayout): Promise<void>;
}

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
  /** Whether the layout is now in the store at the cloud's revision. */
  readonly stored: boolean;
  /** Why the store could not be read or written, when it could not. */
  readonly storeError?: string;
}

export interface LayoutCloudOptions {
  /** Default: the browser's IndexedDB ({@link indexedDbLayoutStore}). */
  readonly store?: LayoutStore;
  /** Default: a Web Worker ({@link layoutInWorker}). */
  readonly run?: LayoutRunner;
  /** "Re-arrange": a full run whatever the store holds. */
  readonly rearrange?: boolean;
  readonly onPositions?: (positions: Float32Array) => void;
  readonly signal?: AbortSignal;
}

/** A record's key across revisions: its member and its id (two members of a view may hold one id). */
function recordKeys(cloud: GraphCloud): string[] {
  return cloud.ids.map((id, i) => `${cloud.members[cloud.member[i]]}\n${id}`);
}

function reason(e: unknown): string {
  return e instanceof Error ? `${e.name}: ${e.message}` : String(e);
}

/** The stored value when it is a layout of the right shape at a non-empty revision, else undefined. */
function usable(value: unknown): StoredLayout | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const v = value as Partial<StoredLayout>;
  if (typeof v.revision !== 'string' || v.revision === '' || !Array.isArray(v.keys) || !(v.positions instanceof Float32Array)) return undefined;
  if (v.positions.length !== v.keys.length * DIM || !v.keys.every((k) => typeof k === 'string')) return undefined;
  return v as StoredLayout;
}

/**
 * The start positions of a placement: every known record where it was; each new one beside the records already placed among its neighbours,
 * in passes until none is left that touches a placed one; the rest around the cloud's centre at its mean radius.
 */
function placeNew(cloud: GraphCloud, init: Float32Array, known: Uint8Array, newCount: number): void {
  const n = cloud.ids.length;
  const placed = known.slice();
  let k = 0;
  const direction = (): [number, number, number] => {
    const y = 1 - (SPAN_OF_UNIT_RANGE * (k + HALF)) / newCount, r = Math.sqrt(1 - y * y), phi = k * GOLDEN_ANGLE;
    k++;
    return [r * Math.cos(phi), y, r * Math.sin(phi)];
  };
  for (let progress = true; progress;) {
    progress = false;
    for (let i = 0; i < n; i++) {
      if (placed[i]) continue;
      let sx = 0, sy = 0, sz = 0, c = 0;
      for (let q = cloud.neighbourStart[i]; q < cloud.neighbourStart[i + 1]; q++) {
        const j = cloud.neighbours[q];
        if (!placed[j]) continue;
        sx += init[j * DIM]; sy += init[j * DIM + Y]; sz += init[j * DIM + Z]; c++;
      }
      if (c === 0) continue;
      const [dx, dy, dz] = direction();
      init[i * DIM] = sx / c + dx * PLACE_DISTANCE; init[i * DIM + Y] = sy / c + dy * PLACE_DISTANCE; init[i * DIM + Z] = sz / c + dz * PLACE_DISTANCE;
      placed[i] = 1;
      progress = true;
    }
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
}

let defaultStore: LayoutStore | undefined;

/** The positions of `cloud`: from the store, by placing its new records, or by a full run (see the module's docblock). */
export async function layoutCloud(cloud: GraphCloud, options: LayoutCloudOptions = {}): Promise<CloudLayout> {
  const store = options.store ?? (defaultStore ??= indexedDbLayoutStore());
  const run = options.run ?? layoutInWorker;
  const scope = cloud.space, revision = cloud.revision, n = cloud.ids.length;
  const keys = recordKeys(cloud);
  let storeError: string | undefined;

  let previous: StoredLayout | undefined;
  if (!options.rearrange) {
    try {
      previous = usable(await store.get(scope));
    } catch (e) {
      storeError = reason(e);
    }
  }

  const request = (over: Partial<LayoutRequest>): LayoutRequest => ({
    count: n, src: cloud.src, dst: cloud.dst, seed: LAYOUT_SEED, ticks: FULL_LAYOUT_TICKS, every: STREAM_EVERY, ...over,
  });

  let positions: Float32Array, path: LayoutPath, placed = 0, dropped = 0;
  const at = new Map<string, number>();
  previous?.keys.forEach((key, i) => at.set(key, i));
  const known = new Uint8Array(n);
  let newCount = n;
  if (previous) {
    newCount = 0;
    for (let i = 0; i < n; i++) if (at.has(keys[i])) known[i] = 1; else newCount++;
    dropped = previous.keys.length - (n - newCount);
  }

  if (!previous || newCount > NEW_SHARE_FOR_FULL_RUN * n) {
    path = 'full';
    positions = await run(request({}), options.onPositions, options.signal);
  } else {
    const init = new Float32Array(n * DIM);
    for (let i = 0; i < n; i++) {
      const j = at.get(keys[i]);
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

  let stored = path === 'cached';
  if (!stored && revision !== '') {
    try {
      await store.put(scope, { revision, keys, positions });
      stored = true;
    } catch (e) {
      storeError = reason(e);
    }
  }
  return { positions, path, placed, dropped, stored, storeError };
}

/** A {@link LayoutRunner} that runs each request in its own module Web Worker, ended when the run ends or `signal` aborts. */
export const layoutInWorker: LayoutRunner = (request, onPositions, signal) => new Promise<Float32Array>((resolve, reject) => {
  if (signal?.aborted) { reject(signal.reason); return; }
  const worker = new Worker(new URL('./layout.worker', import.meta.url), { type: 'module' });
  const end = (): void => { worker.terminate(); signal?.removeEventListener('abort', onAbort); };
  const onAbort = (): void => { end(); reject(signal?.reason); };
  signal?.addEventListener('abort', onAbort, { once: true });
  worker.onmessage = (event: MessageEvent<LayoutMessage>) => {
    const m = event.data;
    if (m.kind === 'positions') onPositions?.(m.positions);
    else if (m.kind === 'done') { end(); resolve(m.positions); }
    else { end(); reject(new Error(m.message)); }
  };
  worker.onerror = (event) => { end(); reject(new Error(`layout worker: ${event.message}`)); };
  worker.postMessage(request);
});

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
 * The browser's IndexedDB as a {@link LayoutStore}: one value per space or view. Where IndexedDB is missing or refuses to open, every call
 * rejects with the reason, and the cache lays out without it; a failed open is tried again on the next call.
 */
export function indexedDbLayoutStore(name = LAYOUT_DB): LayoutStore {
  let opened: Promise<IDBDatabase> | undefined;
  const open = (): Promise<IDBDatabase> => (opened ??= new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB is not available here')); return; }
    const req = indexedDB.open(name, LAYOUT_DB_VERSION);
    req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(LAYOUT_OBJECT_STORE)) req.result.createObjectStore(LAYOUT_OBJECT_STORE); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error(`IndexedDB refused to open ${name}`));
    req.onblocked = () => reject(new Error(`IndexedDB ${name} is held at an older version by another tab`));
  }).catch((e: unknown) => { opened = undefined; throw e; }));
  return {
    async get(scope) {
      const db = await open();
      const req = db.transaction(LAYOUT_OBJECT_STORE, 'readonly').objectStore(LAYOUT_OBJECT_STORE).get(scope);
      return (await requestDone(req, `reading the layout of ${scope}`)) as StoredLayout | undefined;
    },
    async put(scope, layout) {
      const db = await open();
      const tx = db.transaction(LAYOUT_OBJECT_STORE, 'readwrite');
      tx.objectStore(LAYOUT_OBJECT_STORE).put(layout, scope);
      await transactionDone(tx, `storing the layout of ${scope}`);
    },
  };
}
