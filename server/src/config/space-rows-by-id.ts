/**
 * One row per space id: the first kept, a real space before a pre-6.0 proxy.
 *
 * ## The question it answers
 *
 * "Which rows does a space list hold once each id counts once, and which rows does that leave out?" Every writer and reader resolves a space
 * by `find()`, so of two rows under one id the FIRST is the one served and updated: it is the one kept, and the order of the list stays. A pre-6.0
 * proxy row is kept only when no real space has the id: the load turns a proxy into a view and retires its id, and the space would go with it.
 *
 * ## What it prevents
 *
 * A config.json listing one id twice (a hand edit, a second process on the same volume, a reorder that named an id twice) put the id twice
 * into every MCP tool's `space` enum. The schema was then invalid and every tool call on the instance failed (Q-1122).
 *
 * ## The guard a caller drops
 *
 * The rows left out are RETURNED, never discarded here: a dropped row can hold the only copy of a purpose or a schema, so whoever drops it
 * must keep it somewhere (`duplicate-space-rows.ts`). A row whose id is not a string is left where it is: it is no repeated id.
 */
import type { SpaceConfig } from './types.js';

export interface SpaceRowsById {
  /** The list with each id once, in its order. */
  rows: SpaceConfig[];
  /** The rows left out, in their order. */
  dropped: SpaceConfig[];
}

/** Is the row a pre-6.0 proxy? An EMPTY `proxyFor` is a real space (Q-80). The one reading of it, for the drop and for the conversion to views. */
export const isLegacyProxyRow = (s: { proxyFor?: string[] }): boolean => Array.isArray(s.proxyFor) && s.proxyFor.length > 0;

const idOf = (row: SpaceConfig | null): unknown => row?.id;

/** Pure: the input list and its rows are not changed. */
export function oneRowPerSpaceId(spaces: readonly SpaceConfig[]): SpaceRowsById {
  // By position, not by row: a list built in memory can hold one row object twice.
  const kept = new Map<string, number>();
  spaces.forEach((row, at) => {
    const id = idOf(row);
    if (typeof id !== 'string') return;
    const before = kept.get(id);
    if (before === undefined || (isLegacyProxyRow(spaces[before]!) && !isLegacyProxyRow(row))) kept.set(id, at);
  });
  const isKept = (row: SpaceConfig, at: number): boolean => { const id = idOf(row); return typeof id !== 'string' || kept.get(id) === at; };
  return { rows: spaces.filter(isKept), dropped: spaces.filter((row, at) => !isKept(row, at)) };
}

/**
 * {@link oneRowPerSpaceId} applied to a config object in place, for the holders of a whole config (the loader, the merge of another hand's
 * edit). Answers the rows it took out. `spaces` is replaced only when a row was taken out, and a config with no list of spaces is left alone.
 */
export function takeRepeatedSpaceRows(config: { spaces?: unknown }): SpaceConfig[] {
  if (!Array.isArray(config.spaces)) return [];
  const { rows, dropped } = oneRowPerSpaceId(config.spaces as SpaceConfig[]);
  if (dropped.length > 0) config.spaces = rows;
  return dropped;
}
