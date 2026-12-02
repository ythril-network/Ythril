/**
 * Server-side sort for the brain list endpoints.
 *
 * The brain lists are paginated (`limit`/`skip`), so sorting can never be a client-only header
 * click: reordering just the visible page would lie about the rest of the set. The sort therefore
 * has to be a Mongo `.sort()` applied before `.skip().limit()`, threaded from the route into the
 * list function — which is what this module parses and validates.
 *
 * The field set is whitelisted per collection. A Mongo sort key is not injectable the way a
 * `$where` is, but an unbounded field set invites index misses and surprises, and a silently
 * ignored sort is the same dishonesty as a no-op control — so an unknown field is a 400, never a
 * quiet fall-back to natural order.
 */

import { CONVERTED } from '../sync/local-only-fields.js';

/**
 * LANDING order: the default order of every Brain list, newest landing first (bundle-81, design rev 8 §6a, decision 20).
 *
 * ## The question it answers
 *
 * "What landed HERE most recently", not "which version is newest". A record a peer delivered an hour ago at an old version is the one an operator
 * wants to see first after a sync, and a list ordered by version buries it. `pos` is where a record landed in THIS instance's stream (a clock position,
 * which compares across spaces, where a counter's would not), and `_id` breaks the ties of the legacy band — every carried 5.6 seq, which a relayed
 * record shares with its author's — alone, so the order is TOTAL (what lets `skip` page without a row drifting between pages and being seen twice or
 * missed) and is fully served by the `(pos, _id)` index read backwards. A row with no position (a carry in progress) sorts last.
 *
 * It is ONE constant, read by every list: the four list functions (`listFacts`, `listChrono`, `listEntities`, `listEdges`), `queryBrain` through
 * `DEFAULT_QUERY_SORT`, the MCP `filter` merge and the cross-space comparator, so REST and MCP cannot be given another default. `pos` is order-only
 * (`ORDER_ONLY_FIELDS`, `brain/recall-shape.ts`): a read may order by it and no answer returns it.
 */
export const LANDING_ORDER: Readonly<Record<'pos' | '_id', -1>> = Object.freeze({ pos: -1, _id: -1 });

/** A validated sort request: a whitelisted field and a direction (1 asc, -1 desc). */
export interface SortSpec {
  field: string;
  dir: 1 | -1;
  /** For a sort by a marked quantity (`properties.<q>`, Q-997): the property; `field` is then its converted value, `_converted.<q>`. */
  quantity?: string;
}

/**
 * Sortable fields per collection. `createdAt` everywhere; the human-meaningful columns each tab
 * shows are added where they exist as stored, comparable fields. Derived values (e.g. chrono's
 * `overdue` status, which is computed from the due moment and never stored) are deliberately left
 * out — sorting by a stored `status` that disagrees with the displayed one would mislead.
 */
// Deliberately ABSENT and not an oversight: `properties` (a free-form JSON blob — there is no single
// value to order by) and every LINK field (`linkEntities` and its siblings are instructions to write link
// records, not stored values, and the 4.x array names they replaced are refused outright). Both were
// considered and rejected; leaving that unwritten is how they get "fixed" into the list later by someone
// reading it as a gap. The ONE kind of property that is sortable is a marked QUANTITY (Q-997, `parseSortParam`'s `quantities`): it has
// exactly one comparable number per record, its value in the usual unit (`_converted.<q>`), so "no single value to order by" does not hold
// for it. Every other property stays out.
export const SORTABLE_FIELDS = {
  entities: new Set<string>(['createdAt', 'name', 'type']),
  edges: new Set<string>(['createdAt', 'label', 'from', 'to', 'type', 'weight']),
  facts: new Set<string>(['createdAt', 'type']),
  chrono: new Set<string>(['createdAt', 'title', 'startsAt', 'endsAt', 'status', 'type']),
  files: new Set<string>(['createdAt', 'updatedAt', 'path']),
  /*
   * `links` was MISSING while `query`'s `collection` enum already listed it, so the lookup was
   * `undefined` and `allowed.has()` threw a 500 where the tool text promises a refusal naming the
   * allowed fields. Reported by the canary operator 2026-09-15, reproduced with `sort: "createdAt"`.
   *
   * A link has no name, no title and no type of its own — it IS a pair of endpoints — so what is
   * sortable is when it was written and which records it joins.
   */
  links: new Set<string>(['createdAt', 'updatedAt', 'from', 'to']),
} as const;

/** Result of parsing `?sort=&dir=`: a spec, an explicit no-sort, or a client error to 400 on. */
export type SortParse = { sort: SortSpec } | { sort: undefined } | { error: string };

/** Parse a `dir` query value. Empty/absent defaults to descending (newest-first). */
function parseDir(raw: unknown): 1 | -1 | null {
  if (raw === undefined || raw === '') return -1;
  if (typeof raw !== 'string') return null;
  const s = raw.toLowerCase();
  if (s === 'asc' || s === '1') return 1;
  if (s === 'desc' || s === '-1') return -1;
  return null;
}

/**
 * Parse `?sort=field&dir=asc|desc` against a collection's whitelist.
 *
 * No `sort` at all → `{ sort: undefined }`, and the list function keeps its existing default order
 * (a characterization guarantee: no existing caller shifts). A `sort` outside the whitelist, or a
 * malformed `dir`, → `{ error }` for the route to answer with 400.
 */
export function parseSortParam(
  rawField: unknown,
  rawDir: unknown,
  /**
   * The collection's sortable set, or `undefined` for a collection that declares none.
   *
   * **`undefined` is accepted on purpose, and this is the forgettable part being put inside.** Both doors
   * index `SORTABLE_FIELDS[collection]` and hand the result straight here. When `links` was missing from
   * that map the value was `undefined`, `allowed.has()` threw, and a caller got a 500 where this function's
   * own contract promises a refusal naming the allowed fields — two call sites, one rule, and neither of
   * them the place to notice. A collection added to a `collection` enum and not to the map now REFUSES a
   * sort instead of crashing on one.
   */
  allowed: ReadonlySet<string> | undefined,
  /**
   * The quantities the call can order by (`quantitySortables`, `brain/quantity-filter.ts`): `properties.<q>` orders by `_converted.<q>`. Each maps
   * to `null`, or to the sentence it is refused with when its marking types disagree on the usual unit (the order would mix kg and g).
   */
  quantities?: ReadonlyMap<string, string | null>,
): SortParse {
  if (rawField === undefined || rawField === '') return { sort: undefined };
  if (!allowed) {
    return { error: 'Sorting is not supported on this collection' };
  }
  if (typeof rawField !== 'string') {
    return { error: '`sort` must be a single field name' };
  }
  const quantity = rawField.startsWith('properties.') && quantities?.has(rawField.slice('properties.'.length))
    ? rawField.slice('properties.'.length) : undefined;
  if (quantity !== undefined && quantities?.get(quantity)) return { error: quantities.get(quantity)! };
  if (!allowed.has(rawField) && quantity === undefined) {
    const sortable = [...allowed, ...[...(quantities ?? [])].filter(([, refusal]) => !refusal).map(([q]) => `properties.${q}`)];
    return { error: `Cannot sort by '${rawField}'. Sortable fields: ${sortable.join(', ')}` };
  }
  const dir = parseDir(rawDir);
  if (dir === null) {
    return { error: "`dir` must be 'asc' or 'desc'" };
  }
  return { sort: quantity !== undefined ? { field: `${CONVERTED}.${quantity}`, dir, quantity } : { field: rawField, dir } };
}

/**
 * Build the Mongo sort document for a validated spec: the field, then LANDING order (`pos`, then `_id`), all in the requested direction
 * (bundle-29, Q-104, the owner's answer U1).
 *
 * Records tied on the field come back in landing order, the default order of every list, and the order stays TOTAL (`_id` last), so `skip`
 * pages without a row drifting between pages. It is also what lets ONE index per field, `{ field, pos, _id }` ({@link listOrderIndexName},
 * declared in `spaces/space-indexes.ts`), serve both "sort by this field" and "this field = X, in landing order" with no in-memory sort: a
 * tie broken by `_id` alone needed a second index, and the sort over a whole collection of records with their vectors spilled to disk.
 */
export function toMongoSort(sort: SortSpec): Record<string, 1 | -1> {
  return { [sort.field]: sort.dir, pos: sort.dir, _id: sort.dir };
}

/**
 * The name the store gives the `{ field: 1, pos: 1, _id: 1 }` index of a list order or an equality filter: the one spelling the
 * declaration builds and a reader that hints it names, so the two cannot drift.
 */
export const listOrderIndexName = (field: string): string => `${field}_1_pos_1__id_1`;
