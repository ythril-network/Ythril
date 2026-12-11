/**
 * W3C User Timing marks a tab writes for a browser bench: a moment the page names (the Graph tab's first picture, the Data model scene's settled
 * pick), which the bench reads with `performance.getEntriesByName`.
 *
 * What it prevents: a mark written where the page has no User Timing API (jsdom, an old engine) throwing in a tab that works without it. A mark
 * is never worth a broken tab, so the guard lives here, and every tab that marks goes through it (graph-cloud-marks.ts, data-model-marks.ts).
 */

/** The page's `performance`, when it has one: read from the global object, so a page with none at all answers undefined instead of throwing. */
const perf = (): Partial<Performance> | undefined => (globalThis as { performance?: Partial<Performance> }).performance;

/** Write the mark `name`; skipped where the page has no User Timing API. */
export function markTiming(name: string): void {
  const p = perf();
  if (typeof p?.mark === 'function') p.mark(name);
}

/** Clear every mark of each name, so the next one written is the only one; skipped where the page has no User Timing API. */
export function clearTimings(names: Iterable<string>): void {
  const p = perf();
  if (typeof p?.clearMarks !== 'function') return;
  for (const name of names) p.clearMarks(name);
}
