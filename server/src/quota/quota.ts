/**
 * Storage quota enforcement.
 *
 * Quota is configured in config.json under `storage`:
 *
 *   storage.total   — hard cap on files + brain combined
 *   storage.files   — hard cap on file storage alone
 *   storage.brain   — hard cap on MongoDB brain data alone
 *
 * Each area has a `softLimitGiB` (warning) and `hardLimitGiB` (reject).
 * If no `storage` key is present in config, quota enforcement is disabled.
 *
 * Usage measurement:
 *   files  — recursive stat-sum of /data/files/
 *   brain  — MongoDB dbStats (dataSize + indexSize)
 *
 * ## A MEASUREMENT THAT COULD NOT READ EVERYTHING SAYS SO
 *
 * Both halves used to contribute 0 on failure. An unreadable directory under `/data/files` returned early and
 * a refused `dbStats` returned 0, so the usage came back LOWER than reality with nothing logged — and a hard
 * limit compared against a number that is only a floor never fires. An operator who set a quota then sees a
 * quota that simply never triggers, which is indistinguishable from being under it.
 *
 * `metrics/registry.ts` had already reasoned this out one layer up, for the same quantity: the storage gauge
 * emits NO series rather than a zero, because *"an absent series says 'not measured yet' where a zero would
 * have claimed 'empty'"*. That rule was right and it stopped at the gauge; the measurement it reads from was
 * still claiming empty. One rule, two implementations, the weaker one winning silently.
 *
 * So `UsageGiB` carries `incomplete`, every measurement that skips part of its subject records WHY, and
 * `checkQuota` says it in the result. **It still fails OPEN** — a transient `EIO` on one subdirectory must not
 * refuse writes on an otherwise healthy instance — but it can no longer do so quietly.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { getDataRoot, getStorageConfig } from '../config/loader.js';
import { getDb } from '../db/mongo.js';
import { READ_SPILL_COLLECTIONS } from '../brain/read-spill-store.js';
import { log, peerList } from '../util/log.js';
import { isMissingPath } from '../files/stored-bytes.js';
import { mapLimit, FILE_SYSTEM_POOL } from '../util/map-limit.js';
import type { LimitName } from './room-ledger.js';

const GiB = 1024 ** 3;

// ── Types ──────────────────────────────────────────────────────────────────

export interface UsageGiB {
  files: number;  // GiB used by /data/files/
  brain: number;  // GiB used by MongoDB (dataSize + indexSize)
  total: number;  // files + brain
  /**
   * What this measurement could NOT read, per area, one entry per reason. Both empty on a complete measurement.
   *
   * Present so a caller can tell "0.4 GiB used" from "at least 0.4 GiB used" — the whole difference between a
   * quota that is satisfied and one that could not be evaluated. The corresponding number above is a FLOOR
   * whenever its list is non-empty.
   *
   * PER AREA rather than one flat list, because the two halves fail for unrelated reasons and an operator acts
   * on them differently: an unlistable directory is a filesystem or permission problem, a refused `dbStats` is a
   * database-user grant. A single list would have forced the metric to parse a prefix out of a message to say
   * which half was affected, and a metric that parses prose is a metric that will one day be wrong quietly.
   */
  incomplete: { files: string[]; brain: string[] };
}

/** Every area a storage measurement covers. Exported so the metric cannot drift from the measurement. */
export const USAGE_AREAS = ['files', 'brain'] as const;
export type UsageArea = (typeof USAGE_AREAS)[number];

/** True when nothing in this measurement fell short. */
export function usageIsComplete(usage: UsageGiB, area?: UsageArea): boolean {
  if (area) return usage.incomplete[area].length === 0;
  return USAGE_AREAS.every(a => usage.incomplete[a].length === 0);
}

/** What a directory walk read, and what it could not. */
export interface DirSize {
  bytes: number;
  /** Paths the walk could not read, so `bytes` is a floor rather than a total. */
  unreadable: string[];
}

/**
 * What a measurement says of the paths it could not read: nothing, or one line with the COUNT and the first path. An unreadable tree can produce
 * thousands of entries, and neither a log line nor an API response is a place to put them. The count is the part an operator acts on; the first
 * path is what they act on it with.
 */
export function unreadPaths(paths: readonly string[]): string[] {
  return paths.length > 0 ? [`${paths.length} path(s) unreadable, first: ${paths[0]}`] : [];
}

/** The digits a size is first shown with, and the most that are added to make a used figure read above its limit. */
const SHOWN_DIGITS = 2;
const MOST_DIGITS = 9;

/**
 * A used size and the limit it passes, in figures that compare: MiB under 1 GiB of limit, GiB above, with digits added until the used figure reads
 * above the limit's (`toFixed(2)` of 0.004 GiB said "0.00 GiB used of 0 GiB allowed", and 1.004 against 1 said "1.00 used of 1 allowed").
 * `inUnit` shows a third size in the same unit, with the first digits.
 */
export function comparedSizes(usedGiB: number, limitGiB: number): { unit: 'MiB' | 'GiB'; used: string; limit: string; inUnit: (gib: number) => string } {
  const [unit, size] = limitGiB < 1 ? ['MiB', 1 / 1024] as const : ['GiB', 1] as const;
  const used = usedGiB / size;
  const limit = limitGiB / size;
  let digits = SHOWN_DIGITS;
  while (digits < MOST_DIGITS && Number(used.toFixed(digits)) <= Number(limit.toFixed(digits))) digits += 1;
  return { unit, used: used.toFixed(digits), limit: String(Number(limit.toFixed(digits))), inUnit: (gib) => (gib / size).toFixed(SHOWN_DIGITS) };
}

/** The space whose own limit refused, and how much of its figure is for vectors that are still to be computed. */
export interface SpaceAtLimit { id: string; pendingGiB: number }

/** What each of the instance's limits counts, as its refusal says it. */
const INSTANCE_LIMIT_OF: Readonly<Record<Exclude<LimitName, 'space'>, string>> = {
  total: 'for files and records together', files: 'for files', brain: 'for records',
};

function noRoomSentence(area: LimitName, usedGiB: number, limitGiB: number, space?: SpaceAtLimit): string {
  const { unit, used, limit, inUnit } = comparedSizes(usedGiB, limitGiB);
  const pending = inUnit(space?.pendingGiB ?? 0);
  const waiting = Number(pending) > 0 ? `, ${pending} ${unit} of it for vectors still to be computed` : '';
  const who = space ? `Space '${space.id}'` : 'This instance';
  return `${who} has no room for this: it would take ${used} ${unit} of its ${limit} ${unit}${area === 'space' ? '' : ` ${INSTANCE_LIMIT_OF[area]}`}${waiting}. `
    + 'Delete something, or ask an instance administrator to raise the limit.';
}

/** Thrown when a hard limit has no room for an operation: one of the instance's, or with `space` that space's own. */
export class QuotaError extends Error {
  readonly area: LimitName;
  readonly usedGiB: number;
  readonly limitGiB: number;
  readonly spaceId?: string;
  readonly pendingGiB?: number;

  constructor(area: LimitName, usedGiB: number, limitGiB: number, space?: SpaceAtLimit) {
    super(noRoomSentence(area, usedGiB, limitGiB, space));
    this.name = 'QuotaError';
    this.area = area;
    this.usedGiB = usedGiB;
    this.limitGiB = limitGiB;
    if (space) {
      this.spaceId = space.id;
      this.pendingGiB = space.pendingGiB;
    }
  }
}

export interface QuotaCheckResult {
  usage: UsageGiB;
  /** True if a soft limit is breached (warning only — write proceeds). */
  softBreached: boolean;
  /** Human-readable soft-limit warning message, if softBreached. */
  warning?: string;
  /**
   * True when the usage behind this verdict could not be measured completely — so "not breached" means "not
   * breached by what we could read".
   *
   * Separate from `softBreached` on purpose. A soft breach is a fact about the store; this is a fact about the
   * MEASUREMENT, and conflating them would let a caller report a healthy quota as a warning or, worse, an
   * unmeasurable one as healthy.
   */
  measurementIncomplete: boolean;
}

// ── Usage measurement ──────────────────────────────────────────────────────

/**
 * Recursively sum file sizes under a directory, reporting what it could not read.
 *
 * An ABSENT root is not incompleteness — a space with no files directory yet uses no files, and reporting that
 * as unmeasurable would put every fresh instance permanently in the degraded state. Anything else that fails
 * IS: a directory the process cannot list, or a file it cannot stat, means the total below it is missing and
 * the sum is a floor.
 */
export async function measureDirSize(dirPath: string): Promise<DirSize> {
  const { bytes, unreadable } = await measureDirSizeByChild(dirPath);
  return { bytes, unreadable };
}

/** A walk's total, and the same split by the root's top-level folders (a files tree's spaces). */
export interface DirSizeByChild extends DirSize {
  /** Each top-level folder's subtotal, by its name. A file directly under the root counts in the total only. */
  byChild: Map<string, DirSize>;
}

/**
 * {@link measureDirSize}, with each top-level folder's subtotal: ONE walk answers the instance's file usage and every space's
 * (bundle-29, Q-106), where the spaces list used to walk each space's tree again on every request.
 *
 * Pooled: a level's folders are listed, and its files stat'ed, at most {@link FILE_SYSTEM_POOL} at a time (`mapLimit`), never one
 * after the other: at 20 000 files the serial walk took about 1 050 ms and the pooled one 210 to 390 ms (bundle-29 probe walk.mjs), and
 * the totals agree. The pool is inside, so no caller can walk serially or unbounded. Level by level, so what is held at once is one
 * level's entries, not the tree's.
 */
export async function measureDirSizeByChild(dirPath: string): Promise<DirSizeByChild> {
  let bytes = 0;
  const unreadable: string[] = [];
  const byChild = new Map<string, DirSize>();
  const subtotalOf = (child: string | null): DirSize | null => {
    if (child === null) return null;
    let s = byChild.get(child);
    if (!s) { s = { bytes: 0, unreadable: [] }; byChild.set(child, s); }
    return s;
  };
  const unread = (child: string | null, what: string): void => { unreadable.push(what); subtotalOf(child)?.unreadable.push(what); };

  /** A folder to list, and the top-level folder it is under (`null` for the root itself). */
  type Dir = { p: string; child: string | null };
  let level: Dir[] = [{ p: dirPath, child: null }];
  while (level.length > 0) {
    const listed = await mapLimit(level, FILE_SYSTEM_POOL, async (d) => {
      try {
        return { d, entries: await fs.readdir(d.p, { withFileTypes: true }) };
      } catch (err) {
        // ENOENT on the ROOT is "nothing stored here yet", which is a complete answer of zero. ENOENT deeper in
        // means something vanished mid-walk; any other code means we were refused.
        const code = (err as { code?: string }).code;
        if (!(d.p === dirPath && isMissingPath(err))) unread(d.child, `${d.p}: ${code ?? String(err)}`);
        return { d, entries: [] };
      }
    });
    const next: Dir[] = [];
    const files: Dir[] = [];
    for (const { d, entries } of listed) {
      for (const e of entries) {
        if (e.isSymbolicLink()) continue; // Skip symlinks to prevent quota inflation via external targets
        // A top-level folder starts its own subtotal; a file directly under the root belongs to none.
        const at: Dir = { p: path.join(d.p, e.name), child: d.child ?? (e.isDirectory() ? e.name : null) };
        if (e.isDirectory()) { subtotalOf(at.child); next.push(at); } else files.push(at);
      }
    }
    await mapLimit(files, FILE_SYSTEM_POOL, async (f) => {
      try {
        const size = (await fs.stat(f.p)).size;
        bytes += size;
        const sub = subtotalOf(f.child);
        if (sub) sub.bytes += size;
      } catch (err) {
        // A file listed and then not stattable is either a race with a delete or a permission problem, and
        // the walk cannot tell which. Either way its bytes are missing from the sum.
        unread(f.child, `${f.p}: ${(err as { code?: string }).code ?? String(err)}`);
      }
    });
    level = next;
  }
  return { bytes, unreadable, byChild };
}

/**
 * The byte total alone, for callers that report a size and nothing else.
 *
 * Kept as its own function rather than making every caller destructure, and deliberately NOT the primary: a
 * caller that only wants a number should have to reach past the one that tells it whether the number is whole.
 */
export async function dirSizeBytes(dirPath: string): Promise<number> {
  return (await measureDirSize(dirPath)).bytes;
}

// ── Usage cache ──────────────────────────────────────────────────────────────
// measureUsage() recursively stat-sums the whole files tree AND runs a dbStats
// command — seconds of I/O on a large store. checkQuota() runs on EVERY upload
// chunk, so an uncached measure made a chunked upload O(total_files × chunks). This
// short-TTL cache collapses that: exact callers (first chunk, single writes, brain
// checks, metrics) re-measure and refresh it, so later chunks in the same burst read
// a fresh value instead of re-walking. See measureUsage(maxAgeMs).
//
// The same walk's per-space subtotals are kept beside it (bundle-29, Q-106), so the spaces list reads each space's usage from the
// measurement the quota and the metric read, instead of walking every space's tree again per request.
let usageCache: (UsageMeasurement & { at: number }) | null = null;

/** One measurement: the instance's usage, and the files walk's subtotal per space (`files/<space>`) with what was unreadable outside any. */
interface UsageMeasurement {
  usage: UsageGiB;
  filesBySpace: FilesBySpace;
}

/** The files walk split by space: each space folder's bytes and unreadable paths, and unreadable paths no space folder holds. */
export interface FilesBySpace {
  bySpace: ReadonlyMap<string, DirSize>;
  /** Paths outside any space folder (the files root itself) the walk could not read: every space's figure is a floor then. */
  unreadableOutside: readonly string[];
}

/**
 * How old a usage measurement the spaces list (`GET /api/spaces`, MCP `list_spaces`) may read: 30 s, the tolerance the storage metric
 * already reads it with. The listing is reloaded on every overview page load, and at 40 000 files a walk cost 560 to 1 380 ms
 * (`testing/bench/overview-cost.mjs`, bundle-29), every time before; within this age a reload costs nothing. Quota checks never read
 * it: they stay exact (`checkQuota`'s `maxAgeMs` is 0 unless a repeated check passes {@link REPEATED_CHECK_USAGE_WINDOW_MS}).
 */
export const LISTING_USAGE_MAX_AGE_MS = 30_000;
// Date.now() is fine here (not inside a workflow script); monotonic enough for a TTL.
const nowMs = (): number => Date.now();

/**
 * Which invalidation a walk started under. Bumped by {@link invalidateUsageCache}; a walk keeps the figure it read only when the number it
 * started under is still the current one ({@link storeIfCurrent}), so a walk that began before a delete cannot put its pre-delete figure
 * back, with a fresh `at`, after the invalidate dropped the cache.
 */
let usageGeneration = 0;

/** Drop the cached usage so the next measureUsage() re-reads from disk/DB. Call
 *  after an operation that frees space (delete, wipe) so freed capacity is honoured
 *  immediately instead of after the TTL. A walk already running is no longer allowed to store
 *  its figure (it read the tree before the act). Writes need no explicit call — the next
 *  exact check re-measures anyway. */
export function invalidateUsageCache(): void {
  usageCache = null;
  filesOnlyCache = null;
  usageGeneration++;
}

/** The last files-only walk of the spaces list ({@link measureFilesBySpace}), kept under the same invalidation as {@link usageCache}. */
let filesOnlyCache: { filesBySpace: FilesBySpace; at: number } | null = null;

/** Keep `m` as the cached measurement unless an invalidate ran since the walk that read it began (`startedUnder`, read before the walk). */
function storeIfCurrent(m: UsageMeasurement, startedUnder: number): void {
  if (startedUnder === usageGeneration) usageCache = { ...m, at: nowMs() };
}

/**
 * Read the cached usage WITHOUT measuring. Returns `null` if nothing has been measured yet.
 *
 * ## Why a read-only accessor exists
 *
 * `measureUsage()` walks the entire files tree. That is correct for a quota check, which must not admit a write
 * on a stale number, and **wrong for a Prometheus gauge**, which is sampled and already stale by the time it is
 * graphed. The canary proved the difference with numbers: on their platform instance the storage collector
 * averaged **22.150 s** against ~8.6 s for every MongoDB-backed collector, its distribution was bimodal (6 of 19
 * collections under 50 ms, 9 over 15 s — cold cache versus warm), and of 20 scrapes **10 failed** at exactly
 * `10.0012 s` while this collector exceeded 10 s exactly **10 times**. Same number. Their four small instances
 * completed every collector in 0.005–0.041 s, so it scales with stored volume, not with anything else.
 *
 * The argument against exactness here was already written in `metrics/registry.ts` for the brain totals — *"the
 * exactness that buys does not survive contact with what a gauge IS"* — and #606 acted on it by switching those
 * to `estimatedDocumentCount()`. It was simply never carried to the one collector where the cost was seconds
 * rather than milliseconds. The cache comment above even lists `metrics` among the callers that deliberately
 * re-measure; that line was the bug.
 *
 * So: the gauge reads this, reports what is known, and **never blocks a scrape on filesystem I/O**.
 */
export function peekUsage(): { usage: UsageGiB; ageMs: number } | null {
  if (!usageCache) return null;
  return { usage: usageCache.usage, ageMs: nowMs() - usageCache.at };
}

/** In-flight background refresh, so a slow walk cannot be started nine times over by nine scrapes. */
let backgroundRefresh: Promise<void> | null = null;
/** The {@link usageGeneration} the in-flight background refresh started under. */
let backgroundRefreshGeneration = 0;

/**
 * Completed background walks since process start.
 *
 * Exists because coalescing is only testable by **counting walks**. The first version of the test asserted
 * "a refresh is in flight" before and after nine calls — which is true whether or not the guard exists, since
 * nine unguarded calls each leave *a* promise in the slot. The mutation that removed the guard survived it.
 *
 * It is also worth exposing: on a large store this is "how often are we walking the disk", which is the number
 * an operator wants when the answer is "more than you think".
 */
let usageMeasurements = 0;

/** Completed background usage walks since process start. Surfaced as a metric; also the coalescing assertion. */
export function usageMeasurementCount(): number {
  return usageMeasurements;
}

/**
 * Refresh the usage cache off the caller's critical path. Returns immediately.
 *
 * Coalesced: while a walk is running, further calls do nothing. That matters precisely because the walk can take
 * 22 s — without the guard, a 15-second scrape interval would stack walks on a filesystem that is already the
 * bottleneck, and on the canary's degraded RAID1 mid-rebuild that would be actively harmful.
 *
 * Coalesced only with a walk that started after the last invalidate: a walk that began before one will not store its
 * figure ({@link storeIfCurrent}), so a refresh asked for after the invalidate starts its own instead of waiting on a
 * walk whose answer is thrown away (the gauge would have no value until the scrape after).
 *
 * Never throws. A failed measurement leaves the previous value in place, which is the same contract every
 * collector already has for an unreachable dependency.
 */
export function refreshUsageInBackground(): void {
  if (backgroundRefresh && backgroundRefreshGeneration === usageGeneration) return;
  const startedUnder = usageGeneration;
  backgroundRefreshGeneration = startedUnder;
  const mine: Promise<void> = measureUsageUncached()
    .then(m => { storeIfCurrent(m, startedUnder); })
    .catch(() => { /* keep the previous value; an error is not "unknown" */ })
    // A walk that was overtaken by a newer one leaves the newer one in the slot.
    .finally(() => { usageMeasurements++; if (backgroundRefresh === mine) backgroundRefresh = null; });
  backgroundRefresh = mine;
}

/** True while a background walk is in flight — for tests, so they need not guess at timing. */
export function usageRefreshInFlight(): boolean {
  return backgroundRefresh !== null;
}

/**
 * Measure current storage usage.
 *
 * @param maxAgeMs  Reuse a cached measurement if it is younger than this many ms.
 *   Default 0 → always measure fresh (and refresh the cache). Pass a small window
 *   (e.g. 10_000) on hot, repeated checks like per-chunk quota enforcement where an
 *   exact re-walk per chunk is the bottleneck and a slightly stale value is safe.
 */
export async function measureUsage(maxAgeMs = 0): Promise<UsageGiB> {
  return (await measurement(maxAgeMs)).usage;
}

/**
 * The instance's usage AND the same walk's split by space, from one measurement: the cached one when younger than `maxAgeMs`, else a
 * fresh one, which refreshes the cache.
 *
 * Prevents: a listing that shows the instance figure and the per-space figures from two walks. The spaces list read its per-space
 * figures through the listing cache and then the instance figure with no age, so with storage limits set every overview load walked
 * every space's files a second time (Q-1039), and the subtotals in one answer could disagree with the total beside them.
 */
export async function measureUsageWithSpaces(maxAgeMs: number): Promise<{ usage: UsageGiB; filesBySpace: FilesBySpace }> {
  const { usage, filesBySpace } = await measurement(maxAgeMs);
  return { usage, filesBySpace };
}

/**
 * Each space's file usage: the newest cached split younger than `maxAgeMs` (the whole measurement's, or this function's own last
 * walk), else one walk of the files tree alone, kept for the next listing. A space with no folder has no entry: it uses no files.
 *
 * Prevents: a listing that asks the store for a figure it never shows. A stale cache used to be refreshed through the whole
 * measurement, `dbStats` included; that read's failure is kept as a floor of the brain figure, so the spaces list answered 200 over a
 * store that had just failed it (`a-store-failure-answers-alike-on-every-door-db`, wait-queue timeout, once the cache passed 30 s).
 */
export async function measureFilesBySpace(maxAgeMs: number): Promise<FilesBySpace> {
  const fresh = [usageCache, filesOnlyCache]
    .filter((c): c is { filesBySpace: FilesBySpace; at: number } => c !== null && maxAgeMs > 0 && nowMs() - c.at < maxAgeMs)
    .sort((a, b) => b.at - a.at)[0];
  if (fresh) return fresh.filesBySpace;
  const startedUnder = usageGeneration;
  const filesBySpace = filesBySpaceOf(await measureDirSizeByChild(path.join(getDataRoot(), 'files')));
  if (startedUnder === usageGeneration) filesOnlyCache = { filesBySpace, at: nowMs() };
  return filesBySpace;
}

/** The files walk split by space folder: an unreadable path inside a space folder is that space's, the rest are outside every space. */
function filesBySpaceOf(walk: DirSizeByChild): FilesBySpace {
  const inSpaces = new Set([...walk.byChild.values()].flatMap(s => s.unreadable));
  return { bySpace: walk.byChild, unreadableOutside: walk.unreadable.filter(u => !inSpaces.has(u)) };
}

/** The cached measurement when younger than `maxAgeMs` (never when 0), else a fresh one, which refreshes the cache. */
async function measurement(maxAgeMs: number): Promise<UsageMeasurement> {
  if (maxAgeMs > 0 && usageCache && nowMs() - usageCache.at < maxAgeMs) return usageCache;
  const startedUnder = usageGeneration;
  const m = await measureUsageUncached();
  storeIfCurrent(m, startedUnder);
  return m;
}

/**
 * What the read-spill store occupies (data + indexes), to leave out of the brain figure. A collection that does
 * not exist yet, or a refused `collStats`, counts as 0 — which leaves the brain figure as it always was.
 */
async function readSpillFootprint(db: ReturnType<typeof getDb>): Promise<number> {
  let total = 0;
  for (const name of READ_SPILL_COLLECTIONS) {
    try {
      const s = await db.command({ collStats: name }) as { size?: number; totalIndexSize?: number };
      total += (s.size ?? 0) + (s.totalIndexSize ?? 0);
    } catch { /* absent or refused: nothing to subtract */ }
  }
  return total;
}

/**
 * Measure current storage usage synchronously (uncached).
 *
 * Each half reports its own completeness. A half that could not be read fully contributes what it did read and
 * names what it did not, so the caller can tell a total from a floor — see the module header for why a zero was
 * the wrong answer to "I could not look".
 */
async function measureUsageUncached(): Promise<UsageMeasurement> {
  const dataRoot = getDataRoot();
  const filesDir = path.join(dataRoot, 'files');
  // In-progress chunked uploads stage under .chunks — count them toward the
  // files quota so partial uploads cannot fill the disk invisibly.
  const chunksDir = path.join(dataRoot, '.chunks');

  let filesBySpace: FilesBySpace = { bySpace: new Map(), unreadableOutside: [] };
  const [files, brain] = await Promise.all([
    Promise.all([measureDirSizeByChild(filesDir), measureDirSize(chunksDir)])
      .then(([a, b]) => {
        filesBySpace = filesBySpaceOf(a);
        return { bytes: a.bytes + b.bytes, unreadable: [...a.unreadable, ...b.unreadable] };
      }),
    (async (): Promise<DirSize> => {
      try {
        const db = getDb();
        const stats = await db.command({ dbStats: 1 }) as {
          dataSize?: number;
          indexSize?: number;
        };
        // Read spills (Q-92) are not brain data: a search's leftovers, capped by their own ceiling and gone in
        // a day. Counted here they could trip the brain hard limit on writes, with no way to see why.
        const spills = await readSpillFootprint(db);
        return { bytes: Math.max(0, (stats.dataSize ?? 0) + (stats.indexSize ?? 0) - spills), unreadable: [] };
      } catch (err) {
        // A refused or unreachable `dbStats` used to read as 0 GiB of brain data, which is what a genuinely
        // empty instance also reads as. A restricted database user without the command, or a transient driver
        // error, then disabled the brain half of the quota for the life of the process with nothing logged.
        return { bytes: 0, unreadable: [`dbStats: ${err instanceof Error ? err.message : String(err)}`] };
      }
    })(),
  ]);

  const incomplete = { files: unreadPaths(files.unreadable), brain: brain.unreadable };

  const reasons = [...incomplete.files.map(r => `files: ${r}`), ...incomplete.brain.map(r => `brain: ${r}`)];
  if (reasons.length > 0) {
    log.warn('Storage usage measurement is INCOMPLETE, so every figure below is a floor and a quota compared '
      + `against it can only under-report: ${peerList(reasons, '; ')}`);
  }

  const filesGiB = files.bytes / GiB;
  const brainGiB = brain.bytes / GiB;
  return { usage: { files: filesGiB, brain: brainGiB, total: filesGiB + brainGiB, incomplete }, filesBySpace };
}

// ── Quota check ────────────────────────────────────────────────────────────

/**
 * How young a usage measurement a HOT, repeated quota check may reuse (`checkQuota`'s `maxAgeMs`): the later chunks of one
 * chunked upload, and each file of one pull cycle.
 *
 * One constant, because two doors spelling `10_000` for the same decision drift: a window one door lengthens lets a burst of
 * writes on that door overshoot a limit the other still holds, and nothing says the two were meant to agree. The first check
 * of an upload (and a person's single write) stays exact; this is for a check that follows one that was.
 */
export const REPEATED_CHECK_USAGE_WINDOW_MS = 10_000;

/** One sentence for each of the instance's soft limits that `usage` has reached: the one on everything, and the one on `area`. */
function softLimitsReached(usage: UsageGiB, area: UsageArea): string[] {
  const storage = getStorageConfig();
  return ([['total', 'Storage', ' total'], ['files', 'File storage', ''], ['brain', 'Brain storage', '']] as const).flatMap(([limit, what, suffix]) => {
    const gib = storage?.[limit]?.softLimitGiB;
    if (gib == null || (limit !== 'total' && limit !== area) || usage[limit] < gib) return [];
    return [`${what} soft limit reached: ${usage[limit].toFixed(2)} GiB / ${gib} GiB${suffix}`];
  });
}

/**
 * What an answer to a write says of the instance's soft limits, or `undefined` below them. It refuses nothing: whether there is room is asked by
 * `withRoom` (`quota/space-room.ts`). Where no soft limit is set nothing is measured, and a burst of writes shares one measurement.
 */
export async function storageWarning(area: UsageArea): Promise<string | undefined> {
  const storage = getStorageConfig();
  if (storage?.total?.softLimitGiB == null && storage?.[area]?.softLimitGiB == null) return undefined;
  const reached = softLimitsReached(await measureUsage(REPEATED_CHECK_USAGE_WINDOW_MS), area);
  return reached.length > 0 ? reached.join('; ') : undefined;
}

/**
 * Check quota limits for a write operation.
 *
 * @param area  'files' for file writes; 'brain' for fact/entity/edge writes
 * @param incomingBytes  projected size of the write being checked — added to
 *        current usage before hard-limit comparison so an upload that would
 *        push usage past the limit is rejected up front, not after landing
 * @throws QuotaError if any hard limit is exceeded — caller should return HTTP 507
 * @returns QuotaCheckResult — caller should surface `warning` to the user if softBreached
 * @param opts.maxAgeMs  reuse a usage measurement younger than this (default 0 = exact).
 *   Only pass a window on a hot repeated check (later upload chunks) where the first
 *   chunk already validated the full declared total exactly.
 */
export async function checkQuota(
  area: 'files' | 'brain',
  incomingBytes = 0,
  opts: { maxAgeMs?: number } = {},
): Promise<QuotaCheckResult> {
  // getStorageConfig(), not cfg.storage: an env pin must actually bind here or it is decoration.
  const storage = getStorageConfig();

  // No storage config → quota disabled, always allow. The zeros here are not a measurement at all, and
  // `incomplete` stays empty because nothing was attempted: there is no limit for a floor to fall short of.
  if (!storage) {
    return {
      usage: { files: 0, brain: 0, total: 0, incomplete: { files: [], brain: [] } },
      softBreached: false,
      measurementIncomplete: false,
    };
  }

  const usage = await measureUsage(opts.maxAgeMs ?? 0);
  const incomingGiB = incomingBytes / GiB;

  // ── Hard limits (throw on exceed) ─────────────────────────────────────

  if (storage.total?.hardLimitGiB != null && usage.total + incomingGiB >= storage.total.hardLimitGiB) {
    throw new QuotaError('total', usage.total + incomingGiB, storage.total.hardLimitGiB);
  }

  if (area === 'files' && storage.files?.hardLimitGiB != null && usage.files + incomingGiB >= storage.files.hardLimitGiB) {
    throw new QuotaError('files', usage.files + incomingGiB, storage.files.hardLimitGiB);
  }

  if (area === 'brain' && storage.brain?.hardLimitGiB != null && usage.brain + incomingGiB >= storage.brain.hardLimitGiB) {
    throw new QuotaError('brain', usage.brain + incomingGiB, storage.brain.hardLimitGiB);
  }

  // ── Soft limits (warn, do not reject) ─────────────────────────────────

  const warnings = softLimitsReached(usage, area);
  const softBreached = warnings.length > 0;

  /*
   * A measurement that could not read everything still ALLOWS the write — and says so.
   *
   * Failing closed here would turn one unreadable subdirectory, or a transient driver error on `dbStats`, into
   * a refusal of every write on an instance that is otherwise healthy. That trades a reporting gap for an
   * outage. But it is now a loud allow rather than a silent one: the measurement logged what it could not read,
   * and this flag travels with the verdict so a caller reporting "within quota" can qualify it.
   */
  if (!usageIsComplete(usage)) {
    const reasons = [
      ...usage.incomplete.files.map(r => `files: ${r}`),
      ...usage.incomplete.brain.map(r => `brain: ${r}`),
    ];
    warnings.push(`storage usage could not be measured completely, so this figure is a floor: ${reasons.join('; ')}`);
  }

  return {
    usage,
    softBreached,
    warning: warnings.length > 0 ? warnings.join('; ') : undefined,
    measurementIncomplete: !usageIsComplete(usage),
  };
}
