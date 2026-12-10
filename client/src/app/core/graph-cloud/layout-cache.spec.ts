/**
 * The cloud's layout cache (Q-1073): a laid-out cloud is kept per space or view and revision, and after writes only the new records are placed.
 *
 * Each case is a clause of A4's doneWhen: an open at the same revision draws the stored positions with no layout run; a few new records are placed
 * beside their neighbours with local ticks and every other record keeps its place; records gone are dropped; more than a fifth new starts a full
 * run, as does "Re-arrange"; a store that is full or refused falls back to a fresh layout instead of failing; and an answer with an empty revision
 * (a write still landing, so the server could not name the state) is never stored and never answered from the store.
 *
 * Layouts run through the worker's own message handler in this thread (`runLayoutRequest`), so every run counted here is a real layout. The stores
 * are small classes over the store interface: the client unit tests have no IndexedDB (jsdom), and the IndexedDB store itself is run here too,
 * where its refusal must fall back like any other.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseGraphCloud, type GraphCloud, type GraphCloudAnswer } from './cloud';
import { FakeIndexedDb } from './fake-indexeddb.fixture';
import { cloudOf, kindsCloudOf, SYNTHETIC_SPACE, type Graph, type KindsGraph } from './synthetic-cloud.fixture';
import { FULL_LAYOUT_TICKS, indexedDbLayoutStore, layoutCloud, layoutWithFallback, MAIN_THREAD_LAYOUT_LIMIT, MAX_STORED_SCOPES, STREAM_EVERY, WORKER_SILENCE_MS, type CloudLayout, type LayoutCloudOptions, type LayoutRunner, type LayoutStore, type StoredLayout } from './layout-cache';
import { runLayoutRequest, type LayoutRequest } from './layout.worker';

/** Coordinates per record. */
const DIM = 3;
/** The synthetic space: clusters of records joined in a ring with a chord, and one join from each cluster to the next. */
const CLUSTERS = 8;
const PER_CLUSTER = 20;
const RECORDS = CLUSTERS * PER_CLUSTER;
const CHORD = 5;
/** A few new records (under a fifth) and too many (over a fifth). */
const FEW_NEW = 4;
const MANY_NEW = Math.ceil(RECORDS / 4);
/** Records removed in the drop case. */
const GONE = 3;
const SPACE = SYNTHETIC_SPACE;

function syntheticGraph(): Graph {
  const ids = Array.from({ length: RECORDS }, (_, i) => `r-${i}`);
  const edges: Array<[string, string]> = [];
  for (let c = 0; c < CLUSTERS; c++) {
    const base = c * PER_CLUSTER;
    for (let k = 0; k < PER_CLUSTER; k++) {
      edges.push([ids[base + k], ids[base + ((k + 1) % PER_CLUSTER)]]);
      edges.push([ids[base + k], ids[base + ((k + CHORD) % PER_CLUSTER)]]);
    }
    edges.push([ids[base], ids[((c + 1) % CLUSTERS) * PER_CLUSTER]]);
  }
  return { ids, edges };
}

/** The graph without the records `drop`, and the edges at them. */
function without(g: Graph, drop: ReadonlySet<string>): Graph {
  return { ids: g.ids.filter((id) => !drop.has(id)), edges: g.edges.filter(([a, b]) => !drop.has(a) && !drop.has(b)) };
}

/** A runner that lays out in this thread through the worker's handler and keeps every request it ran. */
function counted(): { run: LayoutRunner; requests: LayoutRequest[]; streamed: number[] } {
  const requests: LayoutRequest[] = [], streamed: number[] = [];
  const run: LayoutRunner = (req, onPositions) => new Promise((resolve, reject) => {
    requests.push(req);
    runLayoutRequest(req, (m) => {
      if (m.kind === 'positions') { streamed.push(m.tick); onPositions?.(m.positions); }
      else if (m.kind === 'done') resolve(m.positions);
      else reject(new Error(m.message));
    });
  });
  return { run, requests, streamed };
}

/** `layoutCloud`, then the store's write: the layout is answered before the write, so a spec that reads the store waits for it. */
async function layoutKept(cloud: GraphCloud, options: LayoutCloudOptions): Promise<CloudLayout> {
  const laid = await layoutCloud(cloud, options);
  await laid.stored;
  return laid;
}

/** A store in memory: what IndexedDB holds, keyed the same way. */
class MemoryStore implements LayoutStore {
  readonly entries = new Map<string, StoredLayout>();
  puts = 0;
  generation = 0;
  async get(scope: string): Promise<StoredLayout | undefined> { return this.entries.get(scope); }
  async put(scope: string, layout: StoredLayout): Promise<void> { this.puts++; this.entries.set(scope, layout); }
  async delete(scope: string): Promise<void> { this.generation++; this.entries.delete(scope); }
  async clear(): Promise<void> { this.generation++; this.entries.clear(); }
}

/** A store that is full: it reads, and every write is refused as a browser refuses one over its quota. */
class FullStore extends MemoryStore {
  override async put(): Promise<void> { throw new DOMException('the quota is used up', 'QuotaExceededError'); }
}

/** A store that refuses everything, as IndexedDB does in a private window or when the user blocked site data. */
class RefusingStore implements LayoutStore {
  readonly generation = 0;
  async get(): Promise<StoredLayout | undefined> { throw new DOMException('the operation is not allowed', 'SecurityError'); }
  async put(): Promise<void> { throw new DOMException('the operation is not allowed', 'SecurityError'); }
  async delete(): Promise<void> { throw new DOMException('the operation is not allowed', 'SecurityError'); }
  async clear(): Promise<void> { throw new DOMException('the operation is not allowed', 'SecurityError'); }
}

function positionOf(cloud: GraphCloud, p: Float32Array, id: string): [number, number, number] {
  const i = cloud.ids.indexOf(id);
  if (i < 0) throw new Error(`${id} is not in the cloud`);
  return [p[i * DIM], p[i * DIM + 1], p[i * DIM + 2]];
}

function distance(a: readonly number[], b: readonly number[]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/** The mean distance of the edges of `cloud` among the records not in `skip`. */
function meanEdge(cloud: GraphCloud, p: Float32Array, skip: ReadonlySet<string>): number {
  let sum = 0, count = 0;
  for (let e = 0; e < cloud.src.length; e++) {
    const a = cloud.ids[cloud.src[e]], b = cloud.ids[cloud.dst[e]];
    if (skip.has(a) || skip.has(b)) continue;
    sum += distance(positionOf(cloud, p, a), positionOf(cloud, p, b)); count++;
  }
  return sum / count;
}

describe('the layout cache', () => {
  const full = syntheticGraph();

  it('answers an open at the stored revision from the store, with no layout run', async () => {
    const store = new MemoryStore(), first = counted();
    const laid = await layoutCloud(cloudOf(full, 'rev-1'), { store, run: first.run });
    expect(laid.path).toBe('full');
    expect(first.requests.length).toBe(1);
    const again = counted();
    const cached = await layoutCloud(cloudOf(full, 'rev-1'), { store, run: again.run });
    expect(cached.path).toBe('cached');
    expect(again.requests.length).toBe(0);
    expect(Array.from(cached.positions)).toEqual(Array.from(laid.positions));
  });

  it('places a few new records beside their neighbours with local ticks, and every other record keeps its place', async () => {
    const fresh = new Set(full.ids.filter((_, i) => i % PER_CLUSTER === 3).slice(0, FEW_NEW));
    const before = cloudOf(without(full, fresh), 'rev-1'), after = cloudOf(full, 'rev-2');
    const store = new MemoryStore();
    const old = await layoutCloud(before, { store, run: counted().run });
    const local = counted();
    const placed = await layoutCloud(after, { store, run: local.run });
    expect(placed.path).toBe('placed');
    expect(placed.placed).toBe(FEW_NEW);
    expect(local.requests.length).toBe(1);
    const req = local.requests[0];
    expect(req.init?.length).toBe(RECORDS * DIM);
    expect(req.pinned && Array.from(req.pinned).filter((x) => x === 0).length).toBe(FEW_NEW);
    expect(req.ticks).toBeLessThan(FULL_LAYOUT_TICKS);
    expect(req.alpha).toBeLessThan(1);
    for (const id of before.ids) expect(positionOf(after, placed.positions, id), id).toEqual(positionOf(before, old.positions, id));
    const yardstick = meanEdge(before, old.positions, new Set());
    for (const id of fresh) {
      const i = after.ids.indexOf(id);
      const near = Array.from(after.neighbours.subarray(after.neighbourStart[i], after.neighbourStart[i + 1]))
        .map((j) => distance(positionOf(after, placed.positions, id), positionOf(after, placed.positions, after.ids[j])));
      expect(Math.min(...near), `${id} beside its neighbours`).toBeLessThan(2 * yardstick);
    }
    expect(store.entries.get(SPACE)?.revision).toBe('rev-2');
  });

  it('drops the records gone, with no layout run, and every other record keeps its place', async () => {
    const gone = new Set(full.ids.slice(0, GONE));
    const store = new MemoryStore();
    const before = cloudOf(full, 'rev-1'), after = cloudOf(without(full, gone), 'rev-2');
    const old = await layoutCloud(before, { store, run: counted().run });
    const next = counted();
    const kept = await layoutCloud(after, { store, run: next.run });
    expect(next.requests.length).toBe(0);
    expect(kept.dropped).toBe(GONE);
    expect(kept.positions.length).toBe((RECORDS - GONE) * DIM);
    for (const id of after.ids) expect(positionOf(after, kept.positions, id), id).toEqual(positionOf(before, old.positions, id));
  });

  it('starts a full run when more than a fifth of the records are new', async () => {
    const fresh = new Set(full.ids.slice(0, MANY_NEW));
    const store = new MemoryStore();
    await layoutCloud(cloudOf(without(full, fresh), 'rev-1'), { store, run: counted().run });
    const next = counted();
    const laid = await layoutCloud(cloudOf(full, 'rev-2'), { store, run: next.run });
    expect(laid.path).toBe('full');
    expect(next.requests.map((r) => r.init === undefined && r.pinned === undefined)).toEqual([true]);
    expect(next.streamed.length).toBeGreaterThan(0);
  });

  it('starts a full run on "Re-arrange" even at the stored revision', async () => {
    const store = new MemoryStore();
    await layoutKept(cloudOf(full, 'rev-1'), { store, run: counted().run });
    const next = counted();
    const laid = await layoutCloud(cloudOf(full, 'rev-1'), { store, run: next.run, rearrange: true });
    expect(laid.path).toBe('full');
    expect(next.requests.length).toBe(1);
  });

  it('never stores positions under an empty revision, and never answers one from the store', async () => {
    const store = new MemoryStore();
    const unsettled = await layoutCloud(cloudOf(full, ''), { store, run: counted().run });
    expect((await unsettled.stored).stored).toBe(false);
    expect(store.puts).toBe(0);
    store.entries.set(SPACE, { revision: '', salt: 's', digests: [], positions: new Float32Array(0) });
    const next = counted();
    const again = await layoutCloud(cloudOf(full, ''), { store, run: next.run });
    expect(again.path).toBe('full');
    expect(next.requests.length).toBe(1);
  });

  it('keeps one layout per space or view: another scope never draws this one', async () => {
    const store = new MemoryStore();
    await layoutCloud(cloudOf(full, 'rev-1', 'space-a'), { store, run: counted().run });
    const next = counted();
    const other = await layoutCloud(cloudOf(full, 'rev-1', 'view-b'), { store, run: next.run });
    expect(other.path).toBe('full');
    expect([...store.entries.keys()].sort()).toEqual(['space-a', 'view-b']);
  });

  it('falls back to a fresh layout when the store is full, and says it was not stored', async () => {
    const run = counted();
    const laid = await layoutCloud(cloudOf(full, 'rev-1'), { store: new FullStore(), run: run.run });
    expect(laid.path).toBe('full');
    expect(laid.positions.length).toBe(RECORDS * DIM);
    const outcome = await laid.stored;
    expect(outcome.stored).toBe(false);
    expect(outcome.error).toMatch(/QuotaExceededError/);
  });

  it('falls back to a fresh layout when the store refuses to read and to write', async () => {
    const laid = await layoutCloud(cloudOf(full, 'rev-1'), { store: new RefusingStore(), run: counted().run });
    expect(laid.path).toBe('full');
    expect(laid.positions.length).toBe(RECORDS * DIM);
    expect((await laid.stored).stored).toBe(false);
  });

  it('falls back to a fresh layout through the IndexedDB store where there is no IndexedDB', async () => {
    expect(typeof indexedDB).toBe('undefined');
    const laid = await layoutCloud(cloudOf(full, 'rev-1'), { store: indexedDbLayoutStore(), run: counted().run });
    expect(laid.path).toBe('full');
    expect(laid.positions.length).toBe(RECORDS * DIM);
    const outcome = await laid.stored;
    expect(outcome.stored).toBe(false);
    expect(outcome.error).toMatch(/IndexedDB/);
  });

  it('treats a stored layout of the wrong shape as none, and lays out fresh', async () => {
    const store = new MemoryStore();
    store.entries.set(SPACE, { revision: 'rev-1', salt: 's', digests: ['x'], positions: new Float32Array(DIM - 1) });
    const next = counted();
    const laid = await layoutCloud(cloudOf(full, 'rev-1'), { store, run: next.run });
    expect(laid.path).toBe('full');
    expect(next.requests.length).toBe(1);
  });
});

describe('a stored layout of positions that are not numbers', () => {
  const full = syntheticGraph();
  /** Where in a stored layout the planted position stands: record 7, its y. */
  const PLANTED = DIM * 7 + 1;

  it.each([['NaN', Number.NaN], ['Infinity', Number.POSITIVE_INFINITY], ['-Infinity', Number.NEGATIVE_INFINITY]])('treats %s among the positions as none, and lays out fresh', async (_name, bad) => {
    const store = new MemoryStore();
    await layoutKept(cloudOf(full, 'rev-1'), { store, run: counted().run });
    const entry = store.entries.get(SPACE) as StoredLayout;
    entry.positions[PLANTED] = bad;
    const next = counted();
    const laid = await layoutCloud(cloudOf(full, 'rev-1'), { store, run: next.run });
    expect(laid.path).toBe('full');
    expect(next.requests.length).toBe(1);
    expect(laid.positions.every(Number.isFinite)).toBe(true);
  });
});

describe('what the IndexedDB store keeps', () => {
  const full = syntheticGraph();
  const LAYOUTS = 'layouts';
  let counter = 0;
  const fresh = (): { fake: FakeIndexedDb; name: string; store: LayoutStore } => {
    const fake = new FakeIndexedDb(), name = `layouts-${counter++}`;
    vi.stubGlobal('indexedDB', fake);
    return { fake, name, store: indexedDbLayoutStore(name) };
  };
  afterEach(() => { vi.unstubAllGlobals(); });

  it('holds a digest of each record key and never the member or the id', async () => {
    const { fake, name, store } = fresh();
    await layoutKept(cloudOf(full, 'rev-1'), { store, run: counted().run });
    const kept = fake.valuesOf(name, LAYOUTS).get(SPACE) as StoredLayout;
    expect(kept.digests.length).toBe(RECORDS);
    const text = JSON.stringify({ ...kept, positions: undefined });
    expect(text).not.toContain('r-1');
    expect(text).not.toContain(SPACE);
    const next = counted();
    const again = await layoutCloud(cloudOf(full, 'rev-1'), { store, run: next.run });
    expect(again.path).toBe('cached');
    expect(next.requests.length).toBe(0);
  });

  it('matches a record by its digest across revisions, and tells two members that hold one id apart', async () => {
    const store = new MemoryStore();
    /** Ten members of one record each, every record with the id `same`: one new member is under a fifth of them. */
    const MEMBERS = Array.from({ length: CLUSTERS + 2 }, (_, i) => `m-${i}`);
    const answer = (members: string[], revision: string): GraphCloud => parseGraphCloud({
      space: 'view-v', revision, members, memberRecords: members.map(() => 1), ids: members.map(() => 'same'), names: members.map(() => 'same'),
      types: ['T'], type: members.map(() => 0), labels: ['joins'], edges: [], edgeLabel: [], edgesLeftOut: 0,
    } satisfies GraphCloudAnswer);
    const laid = await layoutCloud(answer(MEMBERS, 'rev-1'), { store, run: counted().run });
    const next = counted();
    const again = await layoutCloud(answer(MEMBERS, 'rev-1'), { store, run: next.run });
    expect(again.path).toBe('cached');
    expect(Array.from(again.positions)).toEqual(Array.from(laid.positions));
    const other = await layoutCloud(answer([...MEMBERS.slice(1), 'm-new'], 'rev-2'), { store, run: counted().run });
    expect(other.placed).toBe(1);
  });

  it('deletes one scope and clears them all', async () => {
    const { fake, name, store } = fresh();
    for (const scope of ['space-a', 'space-b']) await layoutKept(cloudOf(full, 'rev-1', scope), { store, run: counted().run });
    expect([...fake.valuesOf(name, LAYOUTS).keys()].sort()).toEqual(['space-a', 'space-b']);
    await store.delete('space-a');
    expect([...fake.valuesOf(name, LAYOUTS).keys()]).toEqual(['space-b']);
    expect(await store.get('space-a')).toBeUndefined();
    await store.clear();
    expect([...fake.valuesOf(name, LAYOUTS).keys()]).toEqual([]);
    expect(await store.get('space-b')).toBeUndefined();
  });

  it('keeps at most a few scopes and drops the least recently used first', async () => {
    const { fake, name, store } = fresh();
    const scopes = Array.from({ length: MAX_STORED_SCOPES }, (_, i) => `space-${i}`);
    for (const scope of scopes) await layoutKept(cloudOf(full, 'rev-1', scope), { store, run: counted().run });
    expect(fake.valuesOf(name, LAYOUTS).size).toBe(MAX_STORED_SCOPES);
    const touched = await layoutKept(cloudOf(full, 'rev-1', scopes[0]), { store, run: counted().run });
    expect(touched.path).toBe('cached');
    await layoutKept(cloudOf(full, 'rev-1', 'space-new'), { store, run: counted().run });
    const left = [...fake.valuesOf(name, LAYOUTS).keys()].sort();
    expect(left.length).toBe(MAX_STORED_SCOPES);
    expect(left).toContain('space-new');
    expect(left).toContain(scopes[0]);
    expect(left).not.toContain(scopes[1]);
  });
});

describe('the IndexedDB store when the browser ends its connection', () => {
  const full = syntheticGraph();
  afterEach(() => { vi.unstubAllGlobals(); });
  const stub = (): FakeIndexedDb => { const fake = new FakeIndexedDb(); vi.stubGlobal('indexedDB', fake); return fake; };

  it('opens again after the browser closed the connection', async () => {
    const fake = stub(), store = indexedDbLayoutStore('closing-1');
    await layoutKept(cloudOf(full, 'rev-1'), { store, run: counted().run });
    fake.connections[0].closeFromOutside();
    const next = counted();
    const again = await layoutCloud(cloudOf(full, 'rev-1'), { store, run: next.run });
    expect(again.path).toBe('cached');
    expect(next.requests.length).toBe(0);
    expect(fake.connections.length).toBe(2);
  });

  it('opens again when a transaction throws on a connection that was closed without a word', async () => {
    const fake = stub(), store = indexedDbLayoutStore('closing-2');
    await layoutKept(cloudOf(full, 'rev-1'), { store, run: counted().run });
    fake.connections[0].close();
    const again = await layoutCloud(cloudOf(full, 'rev-1'), { store, run: counted().run });
    expect(again.path).toBe('cached');
    expect(fake.connections.length).toBe(2);
  });

  it('closes its connection when another tab asks for an upgrade, and opens again on the next call', async () => {
    const fake = stub(), store = indexedDbLayoutStore('closing-3');
    await layoutKept(cloudOf(full, 'rev-1'), { store, run: counted().run });
    fake.connections[0].versionChange();
    expect(fake.connections[0].closed).toBe(true);
    const again = await layoutCloud(cloudOf(full, 'rev-1'), { store, run: counted().run });
    expect(again.path).toBe('cached');
    expect(fake.connections.length).toBe(2);
  });
});

/** The longest a spec lets a layout that must not wait on the store take: a wait on the store would run to the test's own end. */
const NO_WAIT_MS = 5000;
/** A short wait for a store, and one so long that only the signal can end it. */
const SHORT_WAIT_MS = 20;
const LONG_WAIT_MS = 600_000;

describe('a store that never answers', () => {
  const full = syntheticGraph();
  /** A call that never settles, as a database held by a stuck tab. */
  const never = (): Promise<never> => new Promise<never>(() => undefined);
  class SilentStore implements LayoutStore {
    readonly generation = 0;
    get(): Promise<StoredLayout | undefined> { return never(); }
    put(): Promise<void> { return never(); }
    delete(): Promise<void> { return never(); }
    clear(): Promise<void> { return never(); }
  }
  class SilentWrite extends MemoryStore {
    override put(): Promise<void> { return never(); }
  }
  class SlowWrite extends MemoryStore {
    override async put(scope: string, layout: StoredLayout): Promise<void> { await new Promise((r) => setTimeout(r, SHORT_WAIT_MS)); await super.put(scope, layout); }
  }

  it('lays out without it once the wait for the read is over, and says why it is not stored', async () => {
    const next = counted();
    const laid = await layoutCloud(cloudOf(full, 'rev-1'), { store: new SilentStore(), run: next.run, storeWaitMs: SHORT_WAIT_MS });
    expect(laid.path).toBe('full');
    expect(laid.positions.length).toBe(RECORDS * DIM);
    expect(next.requests.length).toBe(1);
    const outcome = await laid.stored;
    expect(outcome.stored).toBe(false);
    expect(outcome.error).toMatch(/did not answer/);
  }, NO_WAIT_MS);

  it('answers the positions without waiting on a write, and reports the write when it settles', async () => {
    const slow = new SlowWrite();
    const laid = await layoutCloud(cloudOf(full, 'rev-1'), { store: slow, run: counted().run, storeWaitMs: LONG_WAIT_MS });
    expect(slow.entries.size).toBe(0);
    expect((await laid.stored).stored).toBe(true);
    expect(slow.entries.get(SPACE)?.revision).toBe('rev-1');
  }, NO_WAIT_MS);

  it('answers the positions when a write never settles, and reports it not stored when the wait is over', async () => {
    const laid = await layoutCloud(cloudOf(full, 'rev-1'), { store: new SilentWrite(), run: counted().run, storeWaitMs: SHORT_WAIT_MS });
    expect(laid.positions.length).toBe(RECORDS * DIM);
    const outcome = await laid.stored;
    expect(outcome.stored).toBe(false);
    expect(outcome.error).toMatch(/did not answer/);
  }, NO_WAIT_MS);

  it('ends the wait for the read when the signal aborts, and starts no layout', async () => {
    const controller = new AbortController(), next = counted();
    setTimeout(() => controller.abort(new Error('left the page')), SHORT_WAIT_MS);
    await expect(layoutCloud(cloudOf(full, 'rev-1'), { store: new SilentStore(), run: next.run, signal: controller.signal, storeWaitMs: LONG_WAIT_MS }))
      .rejects.toThrow('left the page');
    expect(next.requests.length).toBe(0);
  }, NO_WAIT_MS);
});

describe('a layout worker that cannot start', () => {
  /** A worker whose script did not load: the page's `onerror` gets an event with no message. */
  class BrokenWorker {
    onmessage: ((event: unknown) => void) | null = null;
    onerror: ((event: { message: string; preventDefault(): void }) => void) | null = null;
    postMessage(): void { queueMicrotask(() => this.onerror?.({ message: '', preventDefault: handled })); }
    terminate(): void { /* nothing runs */ }
  }
  const handled = vi.fn();
  afterEach(() => { vi.unstubAllGlobals(); handled.mockClear(); });

  it('marks the worker\'s error as handled, so it does not also reach the page\'s global error handler', async () => {
    vi.stubGlobal('Worker', BrokenWorker);
    await layoutCloud(cloudOf(syntheticGraph(), 'rev-1'), { store: new MemoryStore() });
    expect(handled).toHaveBeenCalled();
  });

  it.each([
    ['a constructor that throws, as a browser that refuses a worker does', class { constructor() { throw new DOMException('workers are not allowed here', 'SecurityError'); } }],
    ['no Worker at all', undefined],
  ])('lays a small cloud out on the main thread when the worker cannot be made: %s', async (_name, worker) => {
    vi.stubGlobal('Worker', worker);
    const laid = await layoutCloud(cloudOf(syntheticGraph(), 'rev-1'), { store: new MemoryStore() });
    expect(laid.path).toBe('full');
    expect(laid.positions.length).toBe(RECORDS * DIM);
    expect(laid.positions.every(Number.isFinite)).toBe(true);
  });

  it('refuses a cloud over the main-thread limit when the worker cannot be made, and names why', async () => {
    vi.stubGlobal('Worker', undefined);
    const ids = Array.from({ length: MAIN_THREAD_LAYOUT_LIMIT + 1 }, (_, i) => `r-${i}`);
    await expect(layoutCloud(cloudOf({ ids, edges: [] }, 'rev-1'), { store: new MemoryStore() })).rejects.toThrow(/layout worker could not be created/);
  });

  it('gives the page the turn between chunks of the main-thread layout, and streams positions while it runs', async () => {
    vi.stubGlobal('Worker', BrokenWorker);
    let pageTurned = false;
    setTimeout(() => { pageTurned = true; }, 0);
    const turnedAt: boolean[] = [];
    await layoutCloud(cloudOf(syntheticGraph(), 'rev-1'), { store: new MemoryStore(), onPositions: () => turnedAt.push(pageTurned) });
    expect(turnedAt.length).toBeGreaterThan(1);
    expect(turnedAt[turnedAt.length - 1]).toBe(true);
  });

  it('ends the main-thread layout at a chunk boundary when the signal aborts, with its reason and no further positions', async () => {
    vi.stubGlobal('Worker', BrokenWorker);
    const controller = new AbortController();
    let streamed = 0;
    const onPositions = (): void => { if (++streamed === 2) controller.abort(new Error('left the page')); };
    await expect(layoutCloud(cloudOf(syntheticGraph(), 'rev-1'), { store: new MemoryStore(), onPositions, signal: controller.signal })).rejects.toThrow('left the page');
    expect(streamed).toBe(2);
    expect(streamed).toBeLessThan(FULL_LAYOUT_TICKS / STREAM_EVERY - 1);
  });

  it('lays a small cloud out on the main thread instead', async () => {
    vi.stubGlobal('Worker', BrokenWorker);
    const laid = await layoutCloud(cloudOf(syntheticGraph(), 'rev-1'), { store: new MemoryStore() });
    expect(laid.path).toBe('full');
    expect(laid.positions.length).toBe(RECORDS * DIM);
    expect(laid.positions.every(Number.isFinite)).toBe(true);
  });

  it('refuses a cloud over the main-thread limit with a message that names the worker failing to load', async () => {
    vi.stubGlobal('Worker', BrokenWorker);
    const ids = Array.from({ length: MAIN_THREAD_LAYOUT_LIMIT + 1 }, (_, i) => `r-${i}`);
    await expect(layoutCloud(cloudOf({ ids, edges: [] }, 'rev-1'), { store: new MemoryStore() })).rejects.toThrow(/layout worker failed to load/);
  });
});

describe('a worker that dies without a word', () => {
  /** A worker that takes its request and never answers, and never raises an error: killed by the browser, or hung. */
  class SilentWorker {
    static last: SilentWorker | undefined;
    terminated = false;
    onmessage: ((event: unknown) => void) | null = null;
    onerror: ((event: unknown) => void) | null = null;
    constructor() { SilentWorker.last = this; }
    postMessage(): void { /* it never answers */ }
    terminate(): void { this.terminated = true; }
  }
  /** A request small enough to lay out at once. */
  const TICKS = 30;
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); SilentWorker.last = undefined; });

  it('is ended once it has been silent for the silence limit, and the request runs on the main thread instead', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', SilentWorker);
    const cloud = cloudOf(syntheticGraph(), 'rev-1');
    const pending = layoutWithFallback({ count: cloud.ids.length, src: cloud.src, dst: cloud.dst, seed: 1, ticks: TICKS, every: STREAM_EVERY });
    await vi.advanceTimersByTimeAsync(WORKER_SILENCE_MS - 1);
    expect(SilentWorker.last?.terminated).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(SilentWorker.last?.terminated).toBe(true);
    // the main-thread layout that takes over yields between its slices on timers too
    await vi.advanceTimersByTimeAsync(WORKER_SILENCE_MS);
    const positions = await pending;
    expect(SilentWorker.last?.terminated).toBe(true);
    expect(positions.length).toBe(RECORDS * DIM);
    expect(positions.every(Number.isFinite)).toBe(true);
  });

  it('is refused with a message that names the silence when the cloud is over the main-thread limit', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', SilentWorker);
    const settled = layoutWithFallback({ count: MAIN_THREAD_LAYOUT_LIMIT + 1, src: new Int32Array(0), dst: new Int32Array(0), seed: 1, ticks: TICKS, every: STREAM_EVERY })
      .then(() => 'laid out', (e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(WORKER_SILENCE_MS);
    expect(await settled).toMatch(/gave no answer within/);
  });
});

describe('a worker that keeps answering', () => {
  /** A worker that streams positions every `gap` ms, `streams` times, then answers done: a big cloud's long layout, alive throughout. */
  class SlowWorker {
    static last: SlowWorker | undefined;
    static gap = 0;
    static streams = 0;
    terminated = false;
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onerror: ((event: unknown) => void) | null = null;
    constructor() { SlowWorker.last = this; }
    postMessage(request: { count: number }): void {
      const positions = new Float32Array(request.count * DIM);
      for (let k = 1; k <= SlowWorker.streams; k++) {
        setTimeout(() => { if (!this.terminated) this.onmessage?.({ data: { kind: 'positions', tick: k, positions } }); }, k * SlowWorker.gap);
      }
      setTimeout(() => { if (!this.terminated) this.onmessage?.({ data: { kind: 'done', tick: SlowWorker.streams, positions } }); }, (SlowWorker.streams + 1) * SlowWorker.gap);
    }
    terminate(): void { this.terminated = true; }
  }
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); SlowWorker.last = undefined; });

  // bundle-442 bench: a 100 000-record first layout streamed for over five minutes and was ended at 300 ticks x 1 s while it still answered
  it('is never ended while it answers within the silence limit, however long the whole run takes', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', SlowWorker);
    SlowWorker.gap = WORKER_SILENCE_MS - 1;
    SlowWorker.streams = 40;
    const count = MAIN_THREAD_LAYOUT_LIMIT + 1;
    const settled = layoutWithFallback({ count, src: new Int32Array(0), dst: new Int32Array(0), seed: 1, ticks: FULL_LAYOUT_TICKS, every: STREAM_EVERY })
      .then((p) => p.length, (e: Error) => e.message);
    await vi.advanceTimersByTimeAsync((SlowWorker.streams + 1) * SlowWorker.gap);
    expect(await settled).toBe(count * DIM);
    expect(SlowWorker.last?.terminated).toBe(true);
  });
});

/** A runner that lays the request out at once and answers only when the spec lets it: the layout is still running until then. */
function held(): { run: LayoutRunner; started: Promise<void>; release: () => void } {
  const inner = counted();
  let release!: () => void, began!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const started = new Promise<void>((resolve) => { began = resolve; });
  const run: LayoutRunner = async (request, onPositions, signal) => {
    began();
    const positions = await inner.run(request, onPositions, signal);
    await gate;
    return positions;
  };
  return { run, started, release };
}

describe('a layout still running when the cache is cleared or a scope deleted', () => {
  const full = syntheticGraph();
  afterEach(() => { vi.unstubAllGlobals(); });
  type Kept = { store: LayoutStore; layouts: () => ReadonlyMap<unknown, unknown> };
  const memory = (): Kept => { const store = new MemoryStore(); return { store, layouts: () => store.entries }; };
  const indexed = (): Kept => {
    const fake = new FakeIndexedDb(), name = 'running-1';
    vi.stubGlobal('indexedDB', fake);
    return { store: indexedDbLayoutStore(name), layouts: () => fake.valuesOf(name, 'layouts') };
  };

  const kinds: Array<[string, () => Kept]> = [['memory', memory], ['IndexedDB', indexed]];

  it.each(kinds)('writes nothing back when clear() lands first (%s store)', async (_name, make) => {
    const { store, layouts } = make(), slow = held();
    const pending = layoutCloud(cloudOf(full, 'rev-1'), { store, run: slow.run });
    await slow.started;
    await store.clear();
    slow.release();
    const laid = await pending;
    expect(laid.positions.length).toBe(RECORDS * DIM);
    expect((await laid.stored).stored).toBe(false);
    expect(layouts().size).toBe(0);
  });

  it.each(kinds)('writes nothing back when delete(scope) lands first (%s store)', async (_name, make) => {
    const { store, layouts } = make(), slow = held();
    const pending = layoutCloud(cloudOf(full, 'rev-1'), { store, run: slow.run });
    await slow.started;
    await store.delete(SPACE);
    slow.release();
    expect((await (await pending).stored).stored).toBe(false);
    expect(layouts().size).toBe(0);
  });

  it('writes nothing back when the page aborted the layout, even for a runner that goes on regardless', async () => {
    const store = new MemoryStore(), slow = held(), controller = new AbortController();
    const pending = layoutCloud(cloudOf(full, 'rev-1'), { store, run: slow.run, signal: controller.signal });
    await slow.started;
    controller.abort(new Error('left the page'));
    slow.release();
    expect((await (await pending).stored).stored).toBe(false);
    expect(store.puts).toBe(0);
  });

  it('still writes a layout that nothing cleared, aborted or deleted', async () => {
    const { store, layouts } = indexed(), slow = held();
    const pending = layoutCloud(cloudOf(full, 'rev-1'), { store, run: slow.run });
    await slow.started;
    slow.release();
    expect((await (await pending).stored).stored).toBe(true);
    expect(layouts().size).toBe(1);
  });
});

describe('the IndexedDB store across versions, connections and tabs', () => {
  const full = syntheticGraph();
  afterEach(() => { vi.unstubAllGlobals(); });
  const stub = (): FakeIndexedDb => { const fake = new FakeIndexedDb(); vi.stubGlobal('indexedDB', fake); return fake; };
  /** What the first release stored: the layout's digests are the member and the id themselves. */
  const FIRST_RELEASE: StoredLayout = { revision: 'rev-1', salt: '', digests: ['space-a\nr-0', 'space-a\nr-1'], positions: new Float32Array(2 * DIM) };

  it('clears the entries of a first-version database when it upgrades, so none keeps a member or an id outside the bound', async () => {
    const fake = stub();
    fake.seed('upgrading-1', 1, { layouts: [['space-a', FIRST_RELEASE], ['space-b', FIRST_RELEASE]] });
    const store = indexedDbLayoutStore('upgrading-1');
    expect(await store.get('space-a')).toBeUndefined();
    expect(fake.valuesOf('upgrading-1', 'layouts').size).toBe(0);
    expect(fake.valuesOf('upgrading-1', 'used').size).toBe(0);
  });

  it('keeps the entries of a database that is already at the current version when it opens again', async () => {
    const fake = stub();
    await layoutKept(cloudOf(full, 'rev-1'), { store: indexedDbLayoutStore('upgrading-2'), run: counted().run });
    const again = await layoutCloud(cloudOf(full, 'rev-1'), { store: indexedDbLayoutStore('upgrading-2'), run: counted().run });
    expect(again.path).toBe('cached');
    expect(fake.connections.length).toBe(2);
  });

  it('closes the connection it lets go of when a transaction throws on it, so it does not stay open for the session', async () => {
    const fake = stub(), store = indexedDbLayoutStore('leaking-1');
    await layoutKept(cloudOf(full, 'rev-1'), { store, run: counted().run });
    fake.connections[0].failNextTransaction();
    const again = await layoutCloud(cloudOf(full, 'rev-1'), { store, run: counted().run });
    expect(again.path).toBe('cached');
    expect(fake.connections.length).toBe(2);
    expect(fake.openConnections).toBe(1);
  });

  it('closes an open that was refused as blocked and went through later', async () => {
    const fake = stub();
    fake.blockNextOpen();
    const store = indexedDbLayoutStore('leaking-2');
    await expect(store.get('space-a')).rejects.toThrow(/older version/);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(fake.connections.length).toBe(1);
    expect(fake.openConnections).toBe(0);
    expect(await store.get('space-a')).toBeUndefined();
    expect(fake.openConnections).toBe(1);
  });

  it('never counts a scope another tab removed between the read and the note of its use', async () => {
    const fake = stub(), name = 'phantom-1', store = indexedDbLayoutStore(name);
    await layoutKept(cloudOf(full, 'rev-1', 'space-a'), { store, run: counted().run });
    // another tab deletes space-a just after this page's read-only read of it, before its next transaction
    fake.afterRequest = (mode) => {
      if (mode !== 'readonly') return;
      (fake.valuesOf(name, 'layouts') as Map<unknown, unknown>).delete('space-a');
      (fake.valuesOf(name, 'used') as Map<unknown, unknown>).set('scopes', { clock: 1, at: [] });
    };
    await store.get('space-a');
    const used = fake.valuesOf(name, 'used').get('scopes') as { at: Array<[string, number]> };
    const layouts = fake.valuesOf(name, 'layouts');
    expect(used.at.every(([scope]) => layouts.has(scope)), `the scopes in use: ${used.at.map(([s]) => s).join(', ')}`).toBe(true);
  });

  it('notes no use for a scope that holds no layout', async () => {
    const fake = stub(), name = 'phantom-2', store = indexedDbLayoutStore(name);
    expect(await store.get('space-z')).toBeUndefined();
    const used = fake.valuesOf(name, 'used').get('scopes') as { at: Array<[string, number]> } | undefined;
    expect(used?.at.map(([scope]) => scope) ?? []).not.toContain('space-z');
  });
});

/**
 * bundle-443 (design A-F5 and B-F3): a record's key across revisions is its kind, its member and its id, since a fact, a chrono entry and a file
 * may carry the id of an entity; and a cut answer (the server's records of a larger space, as many as its ceiling allows) never overwrites a stored
 * layout of the same space that holds more records, so a visit that was cut does not throw away the layout of a visit that was not.
 */
describe('the layout cache over records of every kind (bundle-443)', () => {
  /** One id in all four kinds, beside nine other entities and a fact; the entities are in a ring, each non-entity linked to one. */
  const CLASH: KindsGraph = {
    records: [
      ...Array.from({ length: 9 }, (_, i) => ({ id: `e${i}`, kind: 'entity' as const })), { id: 'x', kind: 'entity' },
      { id: 'x', kind: 'fact' }, { id: 'f1', kind: 'fact' },
      { id: 'x', kind: 'chrono' },
      { id: 'x', kind: 'file' },
    ],
    edges: Array.from({ length: 10 }, (_, i) => [i, (i + 1) % 10] as [number, number]),
    links: [[10, 0], [11, 3], [12, 5], [13, 7]],
  };
  const RING = 60, CUT_TO = 40;
  /** `n` entities in a chain, closed into a ring when `n` is the whole space's {@link RING}. */
  const ring = (n: number, cut?: KindsGraph['cut']): KindsGraph => {
    const edges = Array.from({ length: n - 1 }, (_, i): [number, number] => [i, i + 1]);
    if (n === RING) edges.push([n - 1, 0]);
    return { records: Array.from({ length: n }, (_, i) => ({ id: `r${i}`, kind: 'entity' as const })), edges, cut, revision: 'rev-1' };
  };

  it('keys a fact, a chrono entry and a file of the id of an entity apart from it: four digests, four positions', async () => {
    const cloud = kindsCloudOf(CLASH);
    const n = cloud.ids.length;
    const store = new MemoryStore();
    const laid = await layoutKept(cloud, { store, run: counted().run });
    const stored = [...store.entries.values()];
    expect(stored, 'one layout stored').toHaveLength(1);
    expect(stored[0].digests).toHaveLength(n);
    expect(new Set(stored[0].digests).size, 'one digest per record, the four of `x` among them').toBe(n);
    const again = counted();
    const cached = await layoutCloud(kindsCloudOf(CLASH), { store, run: again.run });
    expect(cached.path).toBe('cached');
    expect(again.requests).toHaveLength(0);
    const xs = cloud.ids.map((id, i) => (id === 'x' ? i : -1)).filter((i) => i >= 0);
    expect(xs, 'the id clash is there').toHaveLength(4);
    for (const i of xs) {
      expect(Array.from(cached.positions.subarray(i * DIM, i * DIM + DIM)), `${cloud.kind[i]} \`x\` keeps its own position`)
        .toEqual(Array.from(laid.positions.subarray(i * DIM, i * DIM + DIM)));
    }
  });

  it('a cut answer lays out and answers its own records, and does not overwrite the stored layout of the same space that holds more', async () => {
    const store = new MemoryStore();
    const whole = kindsCloudOf(ring(RING));
    await layoutKept(whole, { store, run: counted().run });
    const before = new Map(store.entries);
    expect(before.size).toBeGreaterThan(0);
    const cutAnswer = kindsCloudOf(ring(CUT_TO, { records: { shown: CUT_TO, total: RING }, edges: { shown: CUT_TO - 1, total: RING } }));
    expect(cutAnswer.cut, 'the cloud is a cut one').not.toBeNull();
    const cutLaid = await layoutKept(cutAnswer, { store, run: counted().run });
    expect(cutLaid.positions, 'its own records are laid out').toHaveLength(CUT_TO * DIM);
    for (const [scope, entry] of before) expect(store.entries.get(scope), `the layout stored for ${scope} is as it was`).toBe(entry);
    const next = counted();
    const reopened = await layoutCloud(kindsCloudOf(ring(RING)), { store, run: next.run });
    expect(reopened.path, 'the whole space opens from the store again').toBe('cached');
    expect(next.requests).toHaveLength(0);
  });

  it('keeps a cut answer\'s layout when the store holds none, so the same cut opens from the store', async () => {
    const store = new MemoryStore();
    const cutOf = (): GraphCloud => kindsCloudOf(ring(CUT_TO, { records: { shown: CUT_TO, total: RING }, edges: { shown: CUT_TO - 1, total: RING } }));
    await layoutKept(cutOf(), { store, run: counted().run });
    const again = counted();
    expect((await layoutCloud(cutOf(), { store, run: again.run })).path).toBe('cached');
    expect(again.requests).toHaveLength(0);
  });
});
