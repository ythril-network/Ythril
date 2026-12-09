/**
 * Which dots and lines a filter state shows (bundle-441, Q-1083; design 5.4).
 *
 * ## What it answers
 *
 * - `cloudVisibility(cloud, filter)`: one byte per record and one per edge, 1 shown and 0 hidden, with the shown and total counts. A record
 *   shows when its kind is not hidden and, for an entity, its type is not hidden; a line (an edge or a link) shows when its label is not hidden and both its ends show.
 * - `typeEntries` and `labelEntries`: the menus' entries, each type or label with how many records or edges carry it, most first, then by
 *   name; a name nothing carries any more is left out.
 * - `onlyType(cloud, type, filter)`: the filter with every other type hidden and the labels as they were.
 *
 * ## What it prevents
 *
 * - A filter lost or misapplied when the type table changes: the filter is keyed by name, never by table index, so a type `editRecord` adds,
 *   or a reload that orders the table differently, is hidden when its name is.
 * - A type or label named like an Object member (`__proto__`, `constructor`) counted or matched wrongly, or writing to `Object.prototype`:
 *   names are peer-written, so counts go through a table index and a `Map`, and hidden names through a `Set`, never a plain object.
 * - An empty "only this" menu entry: a type retyped away from by every record is not offered.
 */
import type { GraphCloud } from './cloud';
import { RECORD_KINDS, type RecordKind } from '../record-kinds';

/** The names a filter hides. Keyed by name, so it holds across an edit or a reload. */
export interface CloudFilter {
  /** Entity types: a fact, a chrono entry or a file is never hidden by a type, whatever type name its answer carries. */
  readonly hiddenTypes: ReadonlySet<string>;
  readonly hiddenLabels: ReadonlySet<string>;
  /** Kinds of record (bundle-443): a hidden kind hides its records and every line at them. */
  readonly hiddenKinds: ReadonlySet<RecordKind>;
}

/** Nothing hidden. */
export const NO_FILTER: CloudFilter = Object.freeze({ hiddenTypes: new Set<string>(), hiddenLabels: new Set<string>(), hiddenKinds: new Set<RecordKind>() });

/** The entity's index in `RECORD_KINDS`: the one kind a type filter applies to. */
const ENTITY = 0;

/** What a filter shows of one cloud. */
export interface CloudVisibility {
  /** One per record: 1 shown, 0 hidden. */
  readonly dot: Uint8Array;
  /** One per edge: 1 when its label is shown and both its ends are. */
  readonly edge: Uint8Array;
  readonly shownRecords: number;
  readonly shownEdges: number;
  readonly totalRecords: number;
  readonly totalEdges: number;
}

/** A menu entry: a type or label name (`key`, also its `label`) and how many records or edges carry it. */
export interface MenuEntry {
  readonly key: string;
  readonly label: string;
  readonly count: number;
}

/** Per table index, 1 when that entry's name is in `hidden`. */
function hiddenIndexes(table: readonly string[], hidden: ReadonlySet<string>): Uint8Array {
  const out = new Uint8Array(table.length);
  if (hidden.size === 0) return out;
  for (let k = 0; k < table.length; k++) if (hidden.has(table[k])) out[k] = 1;
  return out;
}

/** The dots and lines `filter` shows of `cloud`, with the counts. */
export function cloudVisibility(cloud: GraphCloud, filter: CloudFilter): CloudVisibility {
  const n = cloud.ids.length, m = cloud.src.length;
  const typeHidden = hiddenIndexes(cloud.types, filter.hiddenTypes);
  const labelHidden = hiddenIndexes(cloud.labels, filter.hiddenLabels);
  const kindHidden = hiddenIndexes(RECORD_KINDS, filter.hiddenKinds as ReadonlySet<string>);
  const kind = cloud.kind;
  const dot = new Uint8Array(n), edge = new Uint8Array(m);
  let shownRecords = 0, shownEdges = 0;
  for (let i = 0; i < n; i++) {
    const k = kind[i];
    if (kindHidden[k] || (k === ENTITY && typeHidden[cloud.type[i]])) continue;
    dot[i] = 1;
    shownRecords++;
  }
  for (let e = 0; e < m; e++) {
    if (labelHidden[cloud.label[e]] || !dot[cloud.src[e]] || !dot[cloud.dst[e]]) continue;
    edge[e] = 1;
    shownEdges++;
  }
  return { dot, edge, shownRecords, shownEdges, totalRecords: n, totalEdges: m };
}

/** The entries of `table` with their counts per index merged by name, count 0 left out, most first, then by name. */
function entries(table: readonly string[], counts: Int32Array): MenuEntry[] {
  const byName = new Map<string, number>();
  for (let k = 0; k < table.length; k++) byName.set(table[k], (byName.get(table[k]) ?? 0) + counts[k]);
  const out: MenuEntry[] = [];
  for (const [key, count] of byName) if (count > 0) out.push({ key, label: key, count });
  return out.sort((a, b) => b.count - a.count || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/** Each type the entities carry, with how many carry it; the other kinds' records are not counted, so their empty type is not offered. */
export function typeEntries(cloud: GraphCloud): MenuEntry[] {
  const counts = new Int32Array(cloud.types.length);
  const kind = cloud.kind;
  for (let i = 0; i < cloud.type.length; i++) if (kind[i] === ENTITY) counts[cloud.type[i]]++;
  return entries(cloud.types, counts);
}

/** Each kind of record the cloud holds, in `RECORD_KINDS` order, with how many records it has; a kind with none is left out. */
export function kindEntries(cloud: GraphCloud): MenuEntry[] {
  const counts = new Int32Array(RECORD_KINDS.length);
  const kind = cloud.kind;
  for (let i = 0; i < kind.length; i++) counts[kind[i]]++;
  const out: MenuEntry[] = [];
  for (let k = 0; k < RECORD_KINDS.length; k++) if (counts[k] > 0) out.push({ key: RECORD_KINDS[k], label: RECORD_KINDS[k], count: counts[k] });
  return out;
}

/** Each label the edges carry, with how many carry it. */
export function labelEntries(cloud: GraphCloud): MenuEntry[] {
  const counts = new Int32Array(cloud.labels.length);
  for (let e = 0; e < cloud.label.length; e++) counts[cloud.label[e]]++;
  return entries(cloud.labels, counts);
}

/** `filter` with every type of `cloud` but `type` hidden, and its labels and kinds as they were. The filter given is not changed. */
export function onlyType(cloud: GraphCloud, type: string, filter: CloudFilter): CloudFilter {
  const hiddenTypes = new Set<string>();
  for (const t of cloud.types) if (t !== type) hiddenTypes.add(t);
  return { hiddenTypes, hiddenLabels: new Set(filter.hiddenLabels), hiddenKinds: new Set(filter.hiddenKinds) };
}
