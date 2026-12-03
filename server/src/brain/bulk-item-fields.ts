/**
 * How a bulk write reads one item's loosely typed fields: a tag list, a property bag and a per-item TTL, each read from whatever the body
 * holds. Moved out of `bulk.ts` (bundle-274, Q-767) along the seam between reading an item and planning it, so the batch planner keeps its
 * size while it learned to report normalised edges.
 *
 * ## What it prevents
 *
 * A field that is not the expected shape is read as absent (or, for `ttlDays`, as {@link TTL_INVALID}, which the batch reports as an item
 * error) rather than thrown: bulk's contract is per item, and a throw here would refuse the whole batch for one item's field.
 */

export function strArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((t): t is string => typeof t === 'string') : [];
}
export function optStrArray(v: unknown): string[] | undefined {
  return Array.isArray(v) ? v.filter((t): t is string => typeof t === 'string') : undefined;
}
export function optProps(v: unknown): Record<string, string | number | boolean> | undefined {
  return v != null && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, string | number | boolean>) : undefined;
}
/** Sentinel: a per-item `ttlDays` was present but not a valid integer 0..36500 or null. */
export const TTL_INVALID = Symbol('ttl-invalid');
/** Per-item TTL (F10): a non-negative integer ≤ 36500 sets an expiry, `null` clears it, absent →
 *  undefined (space default); anything else is TTL_INVALID so the item is reported and skipped. */
export function bulkTtlDays(v: unknown): number | null | undefined | typeof TTL_INVALID {
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 36500) return v;
  return TTL_INVALID;
}
export const TTL_INVALID_MSG = '`ttlDays` must be an integer number of days between 0 and 36500, or null to clear the expiry';
