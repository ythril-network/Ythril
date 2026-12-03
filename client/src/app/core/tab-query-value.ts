import { readStored, removeStored, writeStored } from './guarded-storage';

/**
 * Read a start-up value from the URL's query once, and keep it for this tab (F-47; first written for `?embedded=`).
 *
 * **The URL alone is not enough.** A sign-in inside a frame leaves for the identity provider and comes back to the callback
 * URL, a new document whose query is `code` and `state`, so a value carried only by the URL is gone after the first sign-in
 * (the portal team's report for `?embedded=1`, 2026-09-26). So the value is written to `sessionStorage` when the URL carries
 * one and read from there when it does not: per tab and per origin, so a framed brain keeps it and a direct visit in another
 * tab never inherits it.
 *
 * `parse` decides what the raw query value means: `{ keep }` stores that string for the tab, `'clear'` forgets what the tab
 * held, and `null` (a value it does not know) changes nothing, so the tab's stored value stands. The caller turns the stored
 * string into its own value; the URL never reaches it unparsed.
 */
export type TabQueryParse = (raw: string) => { keep: string } | 'clear' | null;

export function readTabQueryValue(queryKey: string, storageKey: string, parse: TabQueryParse): string | null {
  let raw: string | null = null;
  try { raw = new URLSearchParams(window.location.search).get(queryKey); } catch { /* malformed URL */ }
  if (raw !== null) {
    const parsed = parse(raw);
    if (parsed === 'clear') { removeStored('session', storageKey); return null; }
    if (parsed !== null) { writeStored('session', storageKey, parsed.keep); return parsed.keep; }
  }
  return readStored('session', storageKey);
}
