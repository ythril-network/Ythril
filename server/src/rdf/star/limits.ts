/**
 * The star snapshots this process holds, and the memory limits every load is held to (Q-961, slice S1; design pick f).
 *
 * ## The question it answers
 *
 * "May this space's snapshot be loaded now, and which snapshot gives way for it?" Every load goes through {@link SnapshotCache.load}, which
 * hands the loader its admission: the loader cannot read a row before the admission accepted its row count.
 *
 * ## The rules
 *
 * - **Estimate before loading.** The estimate is {@link SNAPSHOT_BASE_BYTES} plus the rows of `rdf_quads` times {@link BYTES_PER_ROW}. An
 *   estimate over the per-space limit (`sparql.memoryPerSpaceBytes`, default 768 MiB) is refused as `space-limit`, one over the total limit
 *   (`sparql.memoryTotalBytes`, default 1 GiB) as `total-limit`, before any row is read.
 * - **The dictionary too** (S4b). Before the dictionary is read, the estimate grows by its stored size and its arrays per term
 *   (`snapshot.ts`, `dictionary.ts`) and is held to both limits again; the snapshot's measured size counts the dictionary.
 * - **Least recently used gives way.** When the snapshots held and the estimate together pass the total limit, the snapshot read longest ago
 *   is dropped, then the next, until the estimate fits.
 * - **Measure after loading.** The snapshot's own measured size replaces the estimate; a snapshot whose measured size passes the per-space
 *   limit is refused as `space-limit-measured` and not kept, and the snapshots held are held to the total at their measured sizes.
 * - **The overlay counts, and a fold is admitted too** (S13d). A snapshot's write overlay is held here beside it, and its estimated bytes
 *   count with the snapshot's. A fold of the two (`fold.ts`) is admitted at its estimate before it builds anything, held to both limits
 *   as a load is, the snapshot and overlay it replaces counted out; one load or fold per space runs at a time.
 *
 * ## The byte cost of a row
 *
 * {@link BYTES_PER_ROW} is set above the measured cost of a row, so an estimate is not below what the load then holds. Measured on the
 * BSBM variants (Q-961 S1, 2026-11-26, node 22 in the scratch instance's container, heap and array buffers after a collected load):
 *
 * - 1 000 products, 1 030 648 rows: 24.7 MB by the snapshot's own count (24 bytes a row); 68.5 MB more heap on a first load (66 bytes a
 *   row, which also holds the driver's and the module's first-use cost), none more on the next loads.
 * - 4 641 products, 4 651 765 rows: 114.8 MB by its own count (24.7 bytes a row); 154 MB and 197 MB more heap on two loads (33 and 42
 *   bytes a row).
 *
 * 48 bytes a row is over every steady measurement, and admits the 4 641 variant (223 MB) under the default per-space limit, which 64
 * bytes a row (298 MB) refused although the snapshot holds 115 MB.
 */
import { getConfig } from '../../config/loader.js';
import { sparqlLimits } from '../../config/sparql-limits.js';
import { loadStarSnapshot, type SnapshotLoadOptions, type StarSnapshot } from './snapshot.js';
import { StarOverlay } from './overlay.js';
import { foldSnapshot, FoldAbandoned, type FoldRun } from './fold.js';

/** The estimated bytes one row of `rdf_quads` costs in a snapshot. */
export const BYTES_PER_ROW = 48;
/** The estimated bytes of a snapshot's own structures, whatever its rows. */
export const SNAPSHOT_BASE_BYTES = 256 * 1024;

/** The estimated bytes of a snapshot of `rows` rows. */
export function estimateSnapshotBytes(rows: number): number {
  return SNAPSHOT_BASE_BYTES + rows * BYTES_PER_ROW;
}

/** Why a load was refused. */
export type SnapshotRefusal = 'space-limit' | 'total-limit' | 'space-limit-measured';

/** A load refused by a memory limit, with the bytes it needed and the limit it passed. */
export class SnapshotRefused extends Error {
  constructor(readonly spaceId: string, readonly reason: SnapshotRefusal, readonly estimate: number, readonly limit: number) {
    super(`the star snapshot of space '${spaceId}' needs ${estimate} bytes${reason === 'space-limit-measured' ? ' (measured)' : ' (estimated)'}, `
      + `over the ${reason === 'total-limit' ? 'total' : 'per-space'} limit of ${limit} bytes`);
    this.name = 'SnapshotRefused';
  }
}

/** The two memory limits, in bytes. */
export interface SnapshotLimits { spaceBytes: number; totalBytes: number }

/** The limits the config sets, read live. */
export function configuredSnapshotLimits(): SnapshotLimits {
  const l = sparqlLimits(getConfig());
  return { spaceBytes: l.memoryPerSpaceBytes, totalBytes: l.memoryTotalBytes };
}

/** The snapshots held, least recently read first, and the one door that loads them (the module docblock gives the rules). */
export class SnapshotCache {
  /** Insertion order is read order: a read moves its snapshot to the end. */
  private readonly held = new Map<string, StarSnapshot>();
  /** S13d: the write overlay held beside a snapshot (`overlay.ts`), by space; only one over the snapshot held. */
  private readonly overlays = new Map<string, StarOverlay>();
  /** The load or fold running, by space: at most one of either. */
  private readonly loading = new Map<string, Promise<StarSnapshot>>();
  /** Bytes admitted for loads and folds still running, by space. */
  private readonly reserved = new Map<string, number>();

  constructor(private readonly limits: () => SnapshotLimits = configuredSnapshotLimits) {}

  /** The snapshot of `spaceId` held now, counted as read; `undefined` when none is held. */
  get(spaceId: string): StarSnapshot | undefined {
    const snap = this.held.get(spaceId);
    if (snap) { this.held.delete(spaceId); this.held.set(spaceId, snap); }
    return snap;
  }

  /**
   * Drop the snapshot of `spaceId` and its overlay, if one is held. The overlay is closed (S13i fix): a read waiting for its event is
   * answered at once, never at its timer, and no event reaches it again.
   */
  drop(spaceId: string): void {
    this.held.delete(spaceId);
    this.overlays.get(spaceId)?.close('dropped');
    this.overlays.delete(spaceId);
  }

  /**
   * S13d: hold `overlay` beside the snapshot it was made over, which must be the one held for `spaceId`; it replaces the one held before,
   * which is closed (S13i fix, as {@link SnapshotCache.drop} closes one).
   */
  holdOverlay(spaceId: string, overlay: StarOverlay): void {
    if (this.held.get(spaceId) !== overlay.base) throw new Error(`the overlay of space '${spaceId}' is over a snapshot the cache does not hold`);
    const left = this.overlays.get(spaceId);
    this.overlays.set(spaceId, overlay);
    if (left !== undefined && left !== overlay) left.close('replaced');
  }

  /** S13d: the overlay held beside `spaceId`'s snapshot, or `undefined`. */
  overlayOf(spaceId: string): StarOverlay | undefined { return this.overlays.get(spaceId); }

  /** The load or fold of `spaceId` running now, or `undefined` (S2: the star path starts at most one, and a spec waits on it). */
  loadingOf(spaceId: string): Promise<StarSnapshot> | undefined { return this.loading.get(spaceId); }

  /** The spaces whose snapshots are held, least recently read first. */
  spaces(): IterableIterator<string> { return this.held.keys(); }

  /** The measured bytes of every snapshot held, and the estimated bytes of the overlay held beside each (S13d). */
  residentBytes(): number {
    let n = 0;
    for (const [space, snap] of this.held) n += snap.bytes + (this.overlays.get(space)?.bytes ?? 0);
    return n;
  }

  /** The bytes `spaceId`'s snapshot and overlay hold. */
  private bytesOf(spaceId: string): number { return (this.held.get(spaceId)?.bytes ?? 0) + (this.overlays.get(spaceId)?.bytes ?? 0); }

  /**
   * S13d: fold the overlay held beside `spaceId`'s snapshot into a new snapshot (`fold.ts`), unless a load or fold of it runs (that one is
   * answered). Admitted against both limits before anything is built, the snapshot and overlay it replaces counted out and any other
   * space's snapshot giving way as for a load; swapped in by one assignment with a new overlay that takes the applies heard meanwhile.
   * `opts.betweenSteps`: for the specs.
   */
  fold(spaceId: string, opts: Pick<FoldRun, 'betweenSteps'> = {}): Promise<StarSnapshot> {
    const running = this.loading.get(spaceId);
    if (running) return running;
    const base = this.held.get(spaceId);
    const overlay = this.overlays.get(spaceId);
    if (base === undefined || overlay?.base !== base) return Promise.reject(new FoldAbandoned(spaceId, 'no snapshot is held with an overlay'));
    const p = foldSnapshot(overlay, {
      ...opts,
      admit: (bytes) => {
        const { spaceBytes, totalBytes } = this.limits();
        if (bytes > spaceBytes) throw new SnapshotRefused(spaceId, 'space-limit', bytes, spaceBytes);
        if (bytes > totalBytes) throw new SnapshotRefused(spaceId, 'total-limit', bytes, totalBytes);
        const others = (): number => this.residentBytes() - this.bytesOf(spaceId) + this.reservedBytes();
        this.evictUntil(totalBytes - bytes - this.reservedBytes() + this.bytesOf(spaceId), spaceId);
        if (others() + bytes > totalBytes) throw new SnapshotRefused(spaceId, 'total-limit', others() + bytes, totalBytes);
        this.reserved.set(spaceId, bytes);
      },
      swap: (snapshot) => {
        const { spaceBytes } = this.limits();
        if (snapshot.bytes > spaceBytes) throw new SnapshotRefused(spaceId, 'space-limit-measured', snapshot.bytes, spaceBytes);
        if (this.held.get(spaceId) !== base || this.overlays.get(spaceId) !== overlay) throw new FoldAbandoned(spaceId, 'its snapshot was dropped or replaced');
        // One assignment each: a read finds the old snapshot and overlay or the new ones, never one of each. The old overlay is closed after
        // them (S13i fix): a read waiting for its event wakes now and looks the space's overlay up again (`engine.ts`), the event goes to the new one.
        this.held.set(spaceId, snapshot);
        this.holdOverlay(spaceId, new StarOverlay(snapshot));
      },
    }).finally(() => { this.loading.delete(spaceId); this.reserved.delete(spaceId); });
    this.loading.set(spaceId, p);
    return p;
  }

  private reservedBytes(): number {
    let n = 0;
    for (const b of this.reserved.values()) n += b;
    return n;
  }

  /** Load (or load again) the snapshot of `spaceId` within the limits; one load per space runs at a time, a second caller shares it. */
  load(spaceId: string, opts: SnapshotLoadOptions = {}): Promise<StarSnapshot> {
    const running = this.loading.get(spaceId);
    if (running) return running;
    const p = this.loadNow(spaceId, opts).finally(() => { this.loading.delete(spaceId); this.reserved.delete(spaceId); });
    this.loading.set(spaceId, p);
    return p;
  }

  private async loadNow(spaceId: string, opts: SnapshotLoadOptions): Promise<StarSnapshot> {
    const snap = await loadStarSnapshot(spaceId, {
      rows: rows => this.admit(spaceId, estimateSnapshotBytes(rows)),
      dictionary: bytes => this.admitDictionary(spaceId, bytes),
    }, opts);
    const { spaceBytes, totalBytes } = this.limits();
    this.reserved.delete(spaceId);
    if (snap.bytes > spaceBytes) throw new SnapshotRefused(spaceId, 'space-limit-measured', snap.bytes, spaceBytes);
    this.drop(spaceId);
    this.evictUntil(totalBytes - snap.bytes);
    this.held.set(spaceId, snap);
    return snap;
  }

  /** The admission the loader asks before its first row: refuses over a limit, else makes room and reserves the estimate. */
  private admit(spaceId: string, estimate: number): void {
    const { spaceBytes, totalBytes } = this.limits();
    if (estimate > spaceBytes) throw new SnapshotRefused(spaceId, 'space-limit', estimate, spaceBytes);
    if (estimate > totalBytes) throw new SnapshotRefused(spaceId, 'total-limit', estimate, totalBytes);
    // The space's own older snapshot is replaced by this one.
    this.drop(spaceId);
    this.evictUntil(totalBytes - estimate - this.reservedBytes());
    this.reserved.set(spaceId, estimate);
  }

  /**
   * The admission the loader asks before the dictionary's first row (S4b): the rows' estimate plus the dictionary's is held to both
   * limits and becomes the reservation. It makes no room: the measured size after the load does.
   */
  private admitDictionary(spaceId: string, dictionaryBytes: number): void {
    const { spaceBytes, totalBytes } = this.limits();
    const estimate = (this.reserved.get(spaceId) ?? 0) + dictionaryBytes;
    if (estimate > spaceBytes) throw new SnapshotRefused(spaceId, 'space-limit', estimate, spaceBytes);
    if (estimate > totalBytes) throw new SnapshotRefused(spaceId, 'total-limit', estimate, totalBytes);
    this.reserved.set(spaceId, estimate);
  }

  /** Drop the least recently read snapshots (and their overlays), `keep`'s never, until what is held is at most `bytes`. */
  private evictUntil(bytes: number, keep?: string): void {
    for (const [space] of this.held) {
      if (this.residentBytes() <= bytes) return;
      if (space !== keep) this.drop(space);
    }
  }
}
