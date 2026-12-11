/**
 * Per-space file usage, measured once and read by both doors.
 *
 * ## Why this is a module and not four lines in a route
 *
 * `GET /api/spaces` computed it inline. MCP's `list_spaces` did not compute it at all, while `help()` told
 * callers *"Call list_spaces for storage/quota details"* — so a caller who read the authoritative reference and
 * believed it got counts and nothing else. That is the pair of defects this repo produces most: one rule with
 * two implementations, and a schema description that had drifted from the tool it describes.
 *
 * ## The figure can be a FLOOR, and it has to say so
 *
 * The inline version read `dirSizeBytes` and its comment said *"falls back to 0 on error"*. A space whose files
 * directory the process cannot list then showed **0 GiB used** — which is also what an empty space shows — so
 * the Brain overview's usage bar read 0% against a quota that was in fact being approached, and nothing
 * anywhere said the number was incomplete.
 *
 * `measureDirSize` distinguishes the two: an ABSENT directory is a complete answer of zero (a space that has
 * never held a file uses no files), and anything else that fails is incompleteness with a reason. This carries
 * that through, per space, so both doors report a total or a floor and never one disguised as the other.
 */
import { measureFilesBySpace, measureUsageWithSpaces, LISTING_USAGE_MAX_AGE_MS, type FilesBySpace, type UsageGiB } from '../quota/quota.js';

const GiB = 1024 ** 3;

export interface SpaceUsage {
  /** GiB used by this space's files. A FLOOR when `incomplete` is non-empty. */
  usageGiB: number;
  /**
   * Why this figure is a floor, empty when it is a total.
   *
   * A list rather than a boolean because the reason is what an operator acts on — a path and an error code
   * distinguish "the disk is failing" from "the container runs as the wrong user".
   */
  incomplete: string[];
}

/**
 * Each requested space's file usage, one entry per id, read from the instance's usage measurement (`quota/quota.ts`): ONE pooled walk
 * of the files tree split by space folder, reused while younger than {@link LISTING_USAGE_MAX_AGE_MS} (bundle-29, Q-106). The list used
 * to walk every space's tree on each request, one `stat` after the other; this listing now reads the quota's measurement while it is
 * young enough, else walks the files tree alone (never asking the store for the brain figure it does not show) and keeps that walk for
 * the next listing. An act that frees space (`invalidateUsageCache`) makes the next listing walk again.
 *
 * A space without a folder uses no files: a complete zero. A path the walk could not read outside every space folder (the files root
 * itself) makes every space's figure a floor. A measurement that THROWS outright — as opposed to reading part of its subject — is
 * reported as a floor of zero with the error as its reason. Zero is the only honest number when nothing was read, and the reason is
 * what stops it being confused with an empty space.
 */
export async function measureSpaceUsage(spaceIds: readonly string[]): Promise<Map<string, SpaceUsage>> {
  let measured;
  try {
    measured = await measureFilesBySpace(LISTING_USAGE_MAX_AGE_MS);
  } catch (err) {
    return failedUsage(spaceIds, err);
  }
  return spaceUsageOf(measured, spaceIds);
}

/** What the spaces list shows of usage: each space's figure, and the instance's when storage limits are set. */
export interface ListingUsage {
  bySpace: Map<string, SpaceUsage>;
  /** The instance's usage from the same walk as `bySpace`; absent when not asked for, or when the measurement threw. */
  instance?: UsageGiB;
}

/**
 * The spaces list's usage, read from ONE measurement kept for {@link LISTING_USAGE_MAX_AGE_MS}: each space's figure, and with
 * `instance` (the route asks when storage limits are set) the instance's figure from the same walk, so the subtotals and the total of
 * one answer agree and a reload within the age walks nothing (Q-1039). Without `instance` it is {@link measureSpaceUsage}, which never
 * asks the store. A measurement that throws leaves every space a floor of zero with the reason, and no instance figure.
 */
export async function measureListingUsage(spaceIds: readonly string[], { instance }: { instance: boolean }): Promise<ListingUsage> {
  if (!instance) return { bySpace: await measureSpaceUsage(spaceIds) };
  let measured;
  try {
    measured = await measureUsageWithSpaces(LISTING_USAGE_MAX_AGE_MS);
  } catch (err) {
    return { bySpace: failedUsage(spaceIds, err) };
  }
  return { bySpace: spaceUsageOf(measured.filesBySpace, spaceIds), instance: measured.usage };
}

/** Every space a floor of zero, naming why: nothing was read, and zero must not read as an empty space. */
function failedUsage(spaceIds: readonly string[], err: unknown): Map<string, SpaceUsage> {
  const reason = `measurement failed: ${err instanceof Error ? err.message : String(err)}`;
  return new Map(spaceIds.map(id => [id, { usageGiB: 0, incomplete: [reason] }]));
}

/** Each space's figure from one walk split by space folder. */
function spaceUsageOf(measured: FilesBySpace, spaceIds: readonly string[]): Map<string, SpaceUsage> {
  const out = new Map<string, SpaceUsage>();
  for (const id of spaceIds) {
    const own = measured.bySpace.get(id) ?? { bytes: 0, unreadable: [] };
    const unreadable = [...measured.unreadableOutside, ...own.unreadable];
    out.set(id, {
      usageGiB: own.bytes / GiB,
      // Summarised with the COUNT kept: an unreadable tree can produce thousands of entries, and neither an
      // API response nor a log line is a place to put them. The count is what an operator acts on and the
      // first path is what they act on it with.
      incomplete: unreadable.length > 0 ? [`${unreadable.length} path(s) unreadable, first: ${unreadable[0]}`] : [],
    });
  }
  return out;
}
