/**
 * The whole-space cloud as typed arrays: the compact answer of `GET /api/brain/spaces/:spaceId/graph-cloud` parsed once, its shape guarded
 * here, so every reader (search, filters, picking, depth walks, the layout and the renderer) reads the same arrays and none re-checks them.
 * What search needs is built here too, at load: every name folded and the degree order, so no keystroke pays for them.
 */
import { foldName } from './fold-name';
import { ENTITY_KIND, RECORD_KINDS, type RecordKind } from './record-kinds';

/** The wire answer, field by field. The server's own is `server/src/brain/graph-cloud.ts` (`GraphCloud`); the doc of each field is there. */
export interface GraphCloudAnswer {
  space: string;
  revision: string;
  members: string[];
  memberRecords: number[];
  ids: string[];
  names: string[];
  types: string[];
  type: number[];
  labels: string[];
  edges: number[];
  edgeLabel: number[];
  edgesLeftOut: number;
  /** With `kinds=all` (bundle-443): the kinds table, in the server's `REF_KINDS` order. */
  kinds?: string[];
  /** One count per kind per member, member-major; member k's counts add up to `memberRecords[k]`. */
  memberKindRecords?: number[];
  /** Link records as lines: flat pairs of record indexes, and each link's index into `labels`. */
  links?: number[];
  linkLabel?: number[];
  /** Present only when the read left records or lines out. */
  cut?: CloudCut;
}

/** What a cut answer shows of the space: its records and its lines (edges and links), each `shown` of `total`. */
export interface CloudCut {
  readonly records: { readonly shown: number; readonly total: number; readonly byKind?: readonly KindShare[] };
  readonly edges: { readonly shown: number; readonly total: number };
}

/** What a cut shows of one kind: `kind` is set by the parse from the answer's kinds table, so a wire answer's shares carry none. */
export interface KindShare { readonly kind?: RecordKind; readonly shown: number; readonly total: number }

/**
 * The cloud a reader holds: records by index, edges by index, and every record's neighbours.
 *
 * An edge from a record to itself is not among the edges: a dot joined to itself draws no line, adds no neighbour and no degree; it is counted
 * in `selfLoops`. Every other edge is in `src`/`dst`/`label`, in the order the answer gave it.
 */
export interface GraphCloud {
  readonly space: string;
  readonly revision: string;
  readonly members: readonly string[];
  /** Record i's index into `members`. */
  readonly member: Int32Array;
  readonly ids: readonly string[];
  readonly names: readonly string[];
  /**
   * Record i's name as search compares it (`foldName`): folded once in the parse, so the first keystroke after a load folds nothing, and
   * refolded by `editRecord` for the one record it renames.
   */
  readonly folded: readonly string[];
  readonly types: readonly string[];
  /** Record i's index into `types`. */
  readonly type: Int32Array;
  /** Record i's kind, an index into `RECORD_KINDS` (record-kinds.ts); 0 (entity) for every record of an answer without kinds. */
  readonly kind: Uint8Array;
  /** Line e's kind: 0 an edge, 1 a link. The links follow the edges in `src`/`dst`/`label`. */
  readonly edgeKind: Uint8Array;
  /** What the read left out, or null when the answer is the whole space. */
  readonly cut: CloudCut | null;
  readonly labels: readonly string[];
  readonly src: Int32Array;
  readonly dst: Int32Array;
  /** Edge e's index into `labels`. */
  readonly label: Int32Array;
  /** How many edges of the answer ran from a record to itself. */
  readonly selfLoops: number;
  /** The edges the server left out because an end is not a record of the cloud. */
  readonly edgesLeftOut: number;
  /** Record i's degree: the ends of edges at it. */
  readonly degree: Int32Array;
  /**
   * Every record's index, most connected first, ties by index: built once in the parse, since no edit changes a degree, so the search and
   * the "most connected" lists walk it and stop at their cap instead of sorting on each keystroke.
   */
  readonly byDegree: Int32Array;
  /** The neighbours of record i are `neighbours[neighbourStart[i] .. neighbourStart[i + 1])`, one per edge end, so a pair joined twice is there twice. */
  readonly neighbourStart: Int32Array;
  readonly neighbours: Int32Array;
  /** `neighbourEdge[k]` is the edge (an index into `src`) that put `neighbours[k]` there. */
  readonly neighbourEdge: Int32Array;
}

/** An answer of the wrong shape: `field` names the part that is wrong. Thrown instead of a cloud, never an empty one. */
export class GraphCloudShapeError extends Error {
  constructor(readonly field: string, detail: string) {
    super(`graph cloud: \`${field}\` ${detail}`);
    this.name = 'GraphCloudShapeError';
  }
}

/**
 * The one change a parsed cloud takes after it is parsed: record `i` was renamed and retyped by an edit saved elsewhere (the record panel's
 * editor), so every reader of the cloud (labels, the panel's header, the dot's colour) reads the saved name and type, not the loaded ones. A type
 * the cloud has not seen is added at the end of its table, which keeps every other record's index. The record's folded name is refolded with
 * it, so the next search finds the new name and not the old one.
 */
export function editRecord(cloud: GraphCloud, i: number, name: string, type: string): void {
  const types = cloud.types as string[];
  let t = types.indexOf(type);
  if (t < 0) { types.push(type); t = types.length - 1; }
  (cloud.names as string[])[i] = name;
  (cloud.folded as string[])[i] = foldName(name);
  cloud.type[i] = t;
}

/** The two ends of an edge in the flat `edges` list. */
const ENDS = 2;

/** The records ordered by degree, highest first, ties by index: a counting sort, one pass over the records and one over the degrees. */
function degreeOrder(degree: Int32Array): Int32Array {
  let top = 0;
  for (let i = 0; i < degree.length; i++) if (degree[i] > top) top = degree[i];
  // one bucket per degree 0..top, highest first; start[k] ends up where the records of degree top - k begin in the order
  const buckets = top + 1;
  const start = new Int32Array(buckets + 1);
  for (let i = 0; i < degree.length; i++) start[top - degree[i] + 1]++;
  for (let k = 1; k < start.length; k++) start[k] += start[k - 1];
  const order = new Int32Array(degree.length);
  for (let i = 0; i < degree.length; i++) order[start[top - degree[i]]++] = i;
  return order;
}

function list(answer: Record<string, unknown>, field: string, length?: number): unknown[] {
  const v = answer[field];
  if (!Array.isArray(v)) throw new GraphCloudShapeError(field, 'is missing or not a list');
  if (length !== undefined && v.length !== length) throw new GraphCloudShapeError(field, `holds ${v.length} entries where ${length} are due`);
  return v;
}

function strings(answer: Record<string, unknown>, field: string, length?: number): string[] {
  const v = list(answer, field, length);
  for (let i = 0; i < v.length; i++) {
    if (typeof v[i] !== 'string') throw new GraphCloudShapeError(field, `entry ${i} is not text`);
  }
  return v as string[];
}

/** A list of indexes, each a whole number in `[0, bound)`, as an Int32Array. */
function indexes(answer: Record<string, unknown>, field: string, bound: number, length?: number): Int32Array {
  const v = list(answer, field, length);
  const out = new Int32Array(v.length);
  for (let i = 0; i < v.length; i++) {
    const x = v[i];
    if (typeof x !== 'number' || !Number.isInteger(x) || x < 0 || x >= bound) {
      throw new GraphCloudShapeError(field, `entry ${i} (${String(x)}) is not an index below ${bound}`);
    }
    out[i] = x;
  }
  return out;
}

/**
 * The type table ordered by how many records hold each type, most first (ties keep the answer's order), with `type` re-pointed into it. The
 * palette colours a type by its index, so the ten commonest types are the coloured ones, as in mockup C; the server sends the types in the
 * order it met them, which coloured Red-Flag and left Phase grey (bundle-442). The empty type of a memory, chrono entry or file goes last: those
 * are drawn in their kind's colour, so it must not take a palette slot from an entity type.
 */
function typesByCount(types: string[], type: Int32Array): string[] {
  const held = new Int32Array(types.length);
  for (let i = 0; i < type.length; i++) held[type[i]]++;
  const order = types.map((_, t) => t).sort((x, y) => Number(types[x] === '') - Number(types[y] === '') || held[y] - held[x] || x - y);
  const at = new Int32Array(types.length);
  order.forEach((t, k) => { at[t] = k; });
  for (let i = 0; i < type.length; i++) type[i] = at[type[i]];
  return order.map((t) => types[t]);
}

function count(answer: Record<string, unknown>, field: string): number {
  const v = answer[field];
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new GraphCloudShapeError(field, 'is not a count');
  return v;
}

function word(answer: Record<string, unknown>, field: string): string {
  const v = answer[field];
  if (typeof v !== 'string') throw new GraphCloudShapeError(field, 'is missing or not text');
  return v;
}

/**
 * Parse the compact answer into a {@link GraphCloud}. Throws {@link GraphCloudShapeError} naming the field when the answer is not one: a table
 * missing, a list of the wrong length, an index out of its table's range. It never returns a cloud with fewer records than the answer held.
 */
export function parseGraphCloud(answer: unknown): GraphCloud {
  if (answer === null || typeof answer !== 'object' || Array.isArray(answer)) throw new GraphCloudShapeError('answer', 'is not an object');
  const a = answer as Record<string, unknown>;
  const ids = strings(a, 'ids');
  const n = ids.length;
  const names = strings(a, 'names', n);
  const members = strings(a, 'members');
  const memberRecords = list(a, 'memberRecords', members.length);
  const member = new Int32Array(n);
  let at = 0;
  for (let k = 0; k < memberRecords.length; k++) {
    const c = memberRecords[k];
    if (typeof c !== 'number' || !Number.isInteger(c) || c < 0 || at + c > n) {
      throw new GraphCloudShapeError('memberRecords', `entry ${k} (${String(c)}) does not fit the ${n} records`);
    }
    member.fill(k, at, at + c);
    at += c;
  }
  if (at !== n) throw new GraphCloudShapeError('memberRecords', `adds up to ${at}, not the ${n} records`);
  const answeredTypes = strings(a, 'types');
  const type = indexes(a, 'type', answeredTypes.length, n);
  const types = typesByCount(answeredTypes, type);
  const labels = strings(a, 'labels');
  const edgeLabelRaw = list(a, 'edgeLabel');
  const flat = indexes(a, 'edges', n, edgeLabelRaw.length * ENDS);
  const edgeLabel = indexes(a, 'edgeLabel', labels.length);
  const kind = recordKinds(a, members.length, memberRecords as number[], n);
  const linkFlat = a['links'] === undefined ? EMPTY : indexes(a, 'links', n);
  if (linkFlat.length % ENDS !== 0) throw new GraphCloudShapeError('links', `holds ${linkFlat.length} entries, not pairs`);
  const linkLabel = a['links'] === undefined && a['linkLabel'] === undefined ? EMPTY : indexes(a, 'linkLabel', labels.length, linkFlat.length / ENDS);

  let selfLoops = 0;
  for (let e = 0; e < edgeLabel.length; e++) if (flat[e * ENDS] === flat[e * ENDS + 1]) selfLoops++;
  let linkLoops = 0;
  for (let e = 0; e < linkLabel.length; e++) if (linkFlat[e * ENDS] === linkFlat[e * ENDS + 1]) linkLoops++;
  const m = edgeLabel.length - selfLoops + linkLabel.length - linkLoops;
  const src = new Int32Array(m), dst = new Int32Array(m), label = new Int32Array(m), edgeKind = new Uint8Array(m);
  const degree = new Int32Array(n);
  let k = 0;
  for (let e = 0; e < edgeLabel.length; e++) {
    const from = flat[e * ENDS], to = flat[e * ENDS + 1];
    if (from === to) continue;
    src[k] = from; dst[k] = to; label[k] = edgeLabel[e];
    degree[from]++; degree[to]++;
    k++;
  }
  for (let e = 0; e < linkLabel.length; e++) {
    const from = linkFlat[e * ENDS], to = linkFlat[e * ENDS + 1];
    if (from === to) continue;
    src[k] = from; dst[k] = to; label[k] = linkLabel[e]; edgeKind[k] = LINK_LINE;
    degree[from]++; degree[to]++;
    k++;
  }
  const neighbourStart = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) neighbourStart[i + 1] = neighbourStart[i] + degree[i];
  const fill = neighbourStart.slice(0, n);
  const neighbours = new Int32Array(m * ENDS), neighbourEdge = new Int32Array(m * ENDS);
  for (let e = 0; e < m; e++) {
    const from = src[e], to = dst[e];
    neighbours[fill[from]] = to; neighbourEdge[fill[from]++] = e;
    neighbours[fill[to]] = from; neighbourEdge[fill[to]++] = e;
  }
  return {
    space: word(a, 'space'), revision: word(a, 'revision'), members, member, ids, names, folded: names.map(foldName), types, type, kind, edgeKind,
    cut: cutOf(a), labels, src, dst, label, selfLoops: selfLoops + linkLoops, edgesLeftOut: count(a, 'edgesLeftOut'), degree,
    byDegree: degreeOrder(degree), neighbourStart, neighbours, neighbourEdge,
  };
}

/** A line's `edgeKind` when it is an edge record: read and opened as one. */
export const EDGE_LINE = 0;
/** A line's `edgeKind` when it is a link record: a record's reference, shown from the cloud and never read as an edge. */
export const LINK_LINE = 1;

/** The kind of record `i` of `cloud`: its word in `RECORD_KINDS`, an entity for a record the kind table does not reach. */
export function kindAt(cloud: Pick<GraphCloud, 'kind'>, i: number): RecordKind {
  return RECORD_KINDS[cloud.kind[i] ?? ENTITY_KIND] ?? 'entity';
}
const EMPTY = new Int32Array(0);

/**
 * Each record's kind, from the answer's kinds table and its per-member kind counts: records come member by member and, inside a member, kind
 * by kind in the table's order. Every record is an entity when the answer has no kinds. The counts are checked member by member, so counts that
 * add up over the whole answer but put a record in the wrong member are refused, not read as a shifted kind.
 */
function recordKinds(a: Record<string, unknown>, memberCount: number, memberRecords: readonly number[], n: number): Uint8Array {
  const kind = new Uint8Array(n);
  if (a['kinds'] === undefined && a['memberKindRecords'] === undefined) return kind;
  const table = strings(a, 'kinds');
  const index = table.map((name, k) => {
    const at = (RECORD_KINDS as readonly string[]).indexOf(name);
    if (at < 0) throw new GraphCloudShapeError('kinds', `entry ${k} (${name}) is not a kind of record`);
    return at;
  });
  const per = table.length;
  const counts = list(a, 'memberKindRecords', memberCount * per);
  let at = 0;
  for (let m = 0; m < memberCount; m++) {
    let sum = 0;
    for (let k = 0; k < per; k++) {
      const c = counts[m * per + k];
      if (typeof c !== 'number' || !Number.isInteger(c) || c < 0) throw new GraphCloudShapeError('memberKindRecords', `entry ${m * per + k} is not a count`);
      sum += c;
    }
    if (sum !== memberRecords[m]) throw new GraphCloudShapeError('memberKindRecords', `member ${m}'s counts add up to ${sum}, not its ${memberRecords[m]} records`);
    for (let k = 0; k < per; k++) {
      const c = counts[m * per + k] as number;
      kind.fill(index[k], at, at + c);
      at += c;
    }
  }
  return kind;
}

function cutOf(a: Record<string, unknown>): CloudCut | null {
  const v = a['cut'];
  if (v === undefined || v === null) return null;
  const part = (field: 'records' | 'edges'): { shown: number; total: number } => {
    const p = typeof v === 'object' ? (v as Record<string, unknown>)[field] : undefined;
    if (p === null || typeof p !== 'object') throw new GraphCloudShapeError('cut', `has no ${field}`);
    const r = p as Record<string, unknown>;
    return { ...r, shown: count(r, 'shown'), total: count(r, 'total') };
  };
  const records = part('records') as { shown: number; total: number; byKind?: unknown };
  const edges = part('edges');
  return { records: records.byKind === undefined ? { shown: records.shown, total: records.total } : { shown: records.shown, total: records.total, byKind: shares(a, records.byKind) }, edges };
}

/**
 * The cut's `byKind`: one share per kind of the answer's kinds table, in its order, each a count shown of a count total, none shown above its total.
 * Each carries its kind's name, so a reader says "Facts: 3 of 5" without the table.
 */
function shares(a: Record<string, unknown>, byKind: unknown): KindShare[] {
  const table = a['kinds'] === undefined ? undefined : strings(a, 'kinds');
  if (!table) throw new GraphCloudShapeError('cut', 'has a share per kind but the answer names no kinds');
  if (!Array.isArray(byKind) || byKind.length !== table.length) throw new GraphCloudShapeError('cut', `has ${Array.isArray(byKind) ? byKind.length : 'no list of'} shares where ${table.length} kinds are due`);
  return byKind.map((s: unknown, k) => {
    const row = (s !== null && typeof s === 'object' ? s : {}) as Record<string, unknown>;
    const shown = row['shown'], total = row['total'];
    const whole = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0;
    if (!whole(shown) || !whole(total)) throw new GraphCloudShapeError('cut', `share ${k} is not a count shown of a count total`);
    if (shown > total) throw new GraphCloudShapeError('cut', `share ${k} shows ${shown} of ${total}`);
    const kind = RECORD_KINDS.find((name) => name === table[k]);
    return kind ? { kind, shown, total } : { shown, total };
  });
}
