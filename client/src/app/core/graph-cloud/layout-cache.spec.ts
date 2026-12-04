/**
 * The cloud's layout cache (Q-1073): a laid-out cloud is kept per space or view and revision, and after writes only the new records are placed.
 *
 * Each case is a clause of A4's doneWhen: an open at the same revision draws the stored positions with no layout run; a few new records are placed
 * beside their neighbours with local ticks and every other record keeps its place; records gone are dropped; more than a fifth new starts a full
 * run, as does "Re-arrange"; a store that is full or refused falls back to a fresh layout instead of failing; and an answer with an empty revision
 * (a write still landing, commit daa8ad3a3) is never stored and never answered from the store.
 *
 * Layouts run through the worker's own message handler in this thread (`runLayoutRequest`), so every run counted here is a real layout. The stores
 * are small classes over the store interface: the client unit tests have no IndexedDB (jsdom), and the IndexedDB store itself is run here too,
 * where its refusal must fall back like any other.
 */
import { describe, expect, it } from 'vitest';
import { parseGraphCloud, type GraphCloud, type GraphCloudAnswer } from './cloud';
import { FULL_LAYOUT_TICKS, indexedDbLayoutStore, layoutCloud, type LayoutRunner, type LayoutStore, type StoredLayout } from './layout-cache';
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
const SPACE = 'probe-space';

interface Graph { ids: string[]; edges: Array<[string, string]> }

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

function cloudOf(g: Graph, revision: string, space = SPACE): GraphCloud {
  const at = new Map(g.ids.map((id, i) => [id, i]));
  const answer: GraphCloudAnswer = {
    space, revision, members: [space], memberRecords: [g.ids.length], ids: g.ids, names: g.ids, types: ['T'], type: g.ids.map(() => 0),
    labels: ['joins'], edges: g.edges.flatMap(([a, b]) => [at.get(a) ?? -1, at.get(b) ?? -1]), edgeLabel: g.edges.map(() => 0), edgesLeftOut: 0,
  };
  return parseGraphCloud(answer);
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

/** A store in memory: what IndexedDB holds, keyed the same way. */
class MemoryStore implements LayoutStore {
  readonly entries = new Map<string, StoredLayout>();
  puts = 0;
  async get(scope: string): Promise<StoredLayout | undefined> { return this.entries.get(scope); }
  async put(scope: string, layout: StoredLayout): Promise<void> { this.puts++; this.entries.set(scope, layout); }
}

/** A store that is full: it reads, and every write is refused as a browser refuses one over its quota. */
class FullStore extends MemoryStore {
  override async put(): Promise<void> { throw new DOMException('the quota is used up', 'QuotaExceededError'); }
}

/** A store that refuses everything, as IndexedDB does in a private window or when the user blocked site data. */
class RefusingStore implements LayoutStore {
  async get(): Promise<StoredLayout | undefined> { throw new DOMException('the operation is not allowed', 'SecurityError'); }
  async put(): Promise<void> { throw new DOMException('the operation is not allowed', 'SecurityError'); }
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
    await layoutCloud(cloudOf(full, 'rev-1'), { store, run: counted().run });
    const next = counted();
    const laid = await layoutCloud(cloudOf(full, 'rev-1'), { store, run: next.run, rearrange: true });
    expect(laid.path).toBe('full');
    expect(next.requests.length).toBe(1);
  });

  it('never stores positions under an empty revision, and never answers one from the store', async () => {
    const store = new MemoryStore();
    const unsettled = await layoutCloud(cloudOf(full, ''), { store, run: counted().run });
    expect(unsettled.stored).toBe(false);
    expect(store.puts).toBe(0);
    store.entries.set(SPACE, { revision: '', keys: [], positions: new Float32Array(0) });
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
    expect(laid.stored).toBe(false);
    expect(laid.storeError).toMatch(/QuotaExceededError/);
  });

  it('falls back to a fresh layout when the store refuses to read and to write', async () => {
    const laid = await layoutCloud(cloudOf(full, 'rev-1'), { store: new RefusingStore(), run: counted().run });
    expect(laid.path).toBe('full');
    expect(laid.positions.length).toBe(RECORDS * DIM);
    expect(laid.stored).toBe(false);
  });

  it('falls back to a fresh layout through the IndexedDB store where there is no IndexedDB', async () => {
    expect(typeof indexedDB).toBe('undefined');
    const laid = await layoutCloud(cloudOf(full, 'rev-1'), { store: indexedDbLayoutStore(), run: counted().run });
    expect(laid.path).toBe('full');
    expect(laid.positions.length).toBe(RECORDS * DIM);
    expect(laid.stored).toBe(false);
    expect(laid.storeError).toMatch(/IndexedDB/);
  });

  it('treats a stored layout of the wrong shape as none, and lays out fresh', async () => {
    const store = new MemoryStore();
    store.entries.set(SPACE, { revision: 'rev-1', keys: ['x'], positions: new Float32Array(DIM - 1) });
    const next = counted();
    const laid = await layoutCloud(cloudOf(full, 'rev-1'), { store, run: next.run });
    expect(laid.path).toBe('full');
    expect(next.requests.length).toBe(1);
  });
});
