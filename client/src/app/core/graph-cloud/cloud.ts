/**
 * The whole-space cloud as typed arrays: the compact answer of `GET /api/brain/spaces/:spaceId/graph-cloud` parsed once, its shape guarded
 * here, so every reader (search, filters, picking, depth walks, the layout and the renderer) reads the same arrays and none re-checks them.
 * What search needs is built here too, at load: every name folded and the degree order, so no keystroke pays for them.
 */
import { foldName } from './fold-name';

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
}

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
  const types = strings(a, 'types');
  const type = indexes(a, 'type', types.length, n);
  const labels = strings(a, 'labels');
  const edgeLabelRaw = list(a, 'edgeLabel');
  const flat = indexes(a, 'edges', n, edgeLabelRaw.length * ENDS);
  const edgeLabel = indexes(a, 'edgeLabel', labels.length);

  let selfLoops = 0;
  for (let e = 0; e < edgeLabel.length; e++) if (flat[e * ENDS] === flat[e * ENDS + 1]) selfLoops++;
  const m = edgeLabel.length - selfLoops;
  const src = new Int32Array(m), dst = new Int32Array(m), label = new Int32Array(m);
  const degree = new Int32Array(n);
  for (let e = 0, k = 0; e < edgeLabel.length; e++) {
    const from = flat[e * ENDS], to = flat[e * ENDS + 1];
    if (from === to) continue;
    src[k] = from; dst[k] = to; label[k] = edgeLabel[e];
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
    space: word(a, 'space'), revision: word(a, 'revision'), members, member, ids, names, folded: names.map(foldName), types, type, labels,
    src, dst, label, selfLoops, edgesLeftOut: count(a, 'edgesLeftOut'), degree, byDegree: degreeOrder(degree), neighbourStart, neighbours,
    neighbourEdge,
  };
}
