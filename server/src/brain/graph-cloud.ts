/**
 * The whole cloud of a space, or of a personal view, in one compact answer: every entity with its name and type, every edge between two
 * of them as a pair of record indexes with its label, and a revision a client keys its cache on (Q-1070, D-97).
 *
 * ## The question it answers
 *
 * "Everything the Graph tab draws, at once." The filter door answers the same records, a page at a time and each row a whole object: at
 * 100k records that is about 35 MB in eight pages and no revision to key a layout cache on. Here the records are read with the predicate
 * the filter door reads them with (`resolvePredicate` on an empty filter, `queryBrain` for the rows), so the cloud is that door's answer in
 * another spelling, never a second reading of the space with its own rules. Ids and names are two lists, a type is an index into a table of
 * types, an edge is two indexes into the records and an index into a table of labels.
 *
 * ## What it prevents
 *
 * - **An edge drawn to a record the cloud does not hold.** An edge with an end that is not one of the entities read (a fact, a chrono
 *   entry, a file, or an entity of a space the read does not reach) is left out, and COUNTED in `edgesLeftOut`, so a client can say how
 *   many it does not show rather than show fewer and say nothing.
 * - **A cache that keeps a cloud the space has moved past.** The revision is, per member, the highest landing position (`pos`) and the
 *   record count of the entities and the edges. `pos` is taken by THIS instance whenever a record lands here, a local write or a peer's
 *   copy, so any write or arrival raises it; `seq` would not, since a record a peer delivers keeps its author's version. A delete raises
 *   neither, and lowers a count, so the counts carry it. Each part is one indexed read: the top of the `(pos, _id)` index
 *   (`highestStored`), and a count over the `_id` index (hinted, so it walks index keys and fetches no document) — never a scan of a
 *   collection. The revision is taken BEFORE the records are read: a write that lands between the two leaves an answer newer than its
 *   revision, which the next request sees as stale and reads again, never the other way round.
 * - **An unbounded read.** The rows are capped at {@link GRAPH_CLOUD_MAX_RECORDS} entities and {@link GRAPH_CLOUD_MAX_EDGES} edges over
 *   all members; a cloud over either is refused by name rather than cut, because a cut cloud reads as a smaller space.
 */
import { col } from '../db/mongo.js';
import { spaceCollection } from '../db/space-collection.js';
import { highestStored } from '../util/index-top.js';
import { RequestRefusal } from '../util/errors.js';
import { queryBrain } from './query.js';
import { resolvePredicate } from './list-decorations.js';

/** The most entities one cloud holds, over all members of a view. */
export const GRAPH_CLOUD_MAX_RECORDS = 250_000;
/** The most edges one cloud reads, over all members of a view, the ones it leaves out included. */
export const GRAPH_CLOUD_MAX_EDGES = 1_000_000;
/** The deadline of each read, the most `queryBrain` grants one. */
const READ_MS = 10_000;
/** The order the rows are read in: by id, the one index every collection has, so the order is total and costs no sort. */
const BY_ID: Record<string, 1> = { _id: 1 };

/** The answer, field by field. The client's mirror is `client/src/app/core/graph-cloud/cloud.ts` (`GraphCloudAnswer`). */
export interface GraphCloud {
  /** The space or view the request named. */
  space: string;
  /** Opaque; the `ETag` the route sends. Equal revisions, equal clouds. */
  revision: string;
  /** The spaces read, in order: the space itself, or the members of the view this caller reads. */
  members: string[];
  /** How many records each member gave, in `members` order: the records of member k follow those of member k - 1. */
  memberRecords: number[];
  ids: string[];
  names: string[];
  /** The type table; `type[i]` is record i's index into it. A record with no type has the empty type. */
  types: string[];
  type: number[];
  /** The label table; `edgeLabel[e]` is edge e's index into it. */
  labels: string[];
  /** Flat pairs: edge e runs from record `edges[2e]` to record `edges[2e + 1]`. */
  edges: number[];
  edgeLabel: number[];
  /** The edges read whose end is not a record of this cloud (a fact, a chrono entry, a file, an entity outside the read). */
  edgesLeftOut: number;
}

/** The highest landing position held by one collection of a space, `0` when none holds one. */
async function topPosition(collection: string): Promise<number> {
  return await highestStored<number>([col(collection)], 'pos', { $type: 'number' }) ?? 0;
}

/** How many records one collection holds, counted over its `_id` index (no document is fetched). */
async function recordCount(collection: string): Promise<number> {
  return await col(collection).countDocuments({}, { hint: BY_ID, maxTimeMS: READ_MS });
}

/**
 * The revision of the cloud of `members`: per member, the top landing position and the count of its entities and its edges. See the header
 * for why each part is there and why each is one indexed read.
 */
export async function graphCloudRevision(members: readonly string[]): Promise<string> {
  const parts = await Promise.all(members.map(async (member) => {
    const entities = spaceCollection(member, 'entities');
    const edges = spaceCollection(member, 'edges');
    const [entityTop, entityCount, edgeTop, edgeCount] = await Promise.all([
      topPosition(entities), recordCount(entities), topPosition(edges), recordCount(edges),
    ]);
    return `${member}:${entityTop}.${entityCount}.${edgeTop}.${edgeCount}`;
  }));
  return parts.join('~');
}

/** The rows of one collection of one member, read as the filter door reads them for an empty filter, at most `limit` of them. */
async function readAll(member: string, collection: 'entities' | 'edges', projection: Record<string, 1>, limit: number): Promise<Record<string, unknown>[]> {
  const base = resolvePredicate(collection, {}, {}, member);
  if ('error' in base) throw new Error(base.error);
  return queryBrain(member, collection, base.predicate, projection, limit, READ_MS, 0, BY_ID);
}

/** An index into a table that grows as values are met: the table, and the lookup that adds a value the first time. */
function table(): { values: string[]; indexOf: (value: string) => number } {
  const values: string[] = [];
  const at = new Map<string, number>();
  return {
    values,
    indexOf: (value) => {
      const known = at.get(value);
      if (known !== undefined) return known;
      at.set(value, values.length);
      values.push(value);
      return values.length - 1;
    },
  };
}

const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/**
 * The cloud of `members` under the name `space`, with the `revision` taken before the read (`graphCloudRevision`).
 *
 * An edge's ends are looked up in its own member first: two members of a view may hold one id, and an edge means the record of the space it
 * was written in. Throws `RequestRefusal` naming the ceiling when the members hold more than a cloud may.
 */
export async function readGraphCloud(space: string, members: readonly string[], revision: string): Promise<GraphCloud> {
  const ids: string[] = [], names: string[] = [], type: number[] = [], memberRecords: number[] = [];
  const types = table(), labels = table();
  const firstIndex = new Map<string, number>();
  const memberIndex: Map<string, number>[] = [];
  for (const member of members) {
    const rows = await readAll(member, 'entities', { _id: 1, name: 1, type: 1 }, GRAPH_CLOUD_MAX_RECORDS - ids.length + 1);
    if (ids.length + rows.length > GRAPH_CLOUD_MAX_RECORDS) {
      throw new RequestRefusal(`${space} holds more than ${GRAPH_CLOUD_MAX_RECORDS} entities; the graph cloud reads at most that many`);
    }
    const own = new Map<string, number>();
    for (const row of rows) {
      const id = String(row['_id']);
      own.set(id, ids.length);
      if (!firstIndex.has(id)) firstIndex.set(id, ids.length);
      ids.push(id);
      names.push(text(row['name']));
      type.push(types.indexOf(text(row['type'])));
    }
    memberIndex.push(own);
    memberRecords.push(rows.length);
  }
  const edges: number[] = [], edgeLabel: number[] = [];
  let edgesRead = 0, edgesLeftOut = 0;
  for (const [k, member] of members.entries()) {
    const rows = await readAll(member, 'edges', { _id: 1, from: 1, to: 1, label: 1 }, GRAPH_CLOUD_MAX_EDGES - edgesRead + 1);
    edgesRead += rows.length;
    if (edgesRead > GRAPH_CLOUD_MAX_EDGES) {
      throw new RequestRefusal(`${space} holds more than ${GRAPH_CLOUD_MAX_EDGES} edges; the graph cloud reads at most that many`);
    }
    const own = memberIndex[k] ?? new Map<string, number>();
    const indexOf = (id: unknown): number | undefined => own.get(String(id)) ?? firstIndex.get(String(id));
    for (const row of rows) {
      const from = indexOf(row['from']), to = indexOf(row['to']);
      if (from === undefined || to === undefined) { edgesLeftOut++; continue; }
      edges.push(from, to);
      edgeLabel.push(labels.indexOf(text(row['label'])));
    }
  }
  return {
    space, revision, members: [...members], memberRecords,
    ids, names, types: types.values, type, labels: labels.values, edges, edgeLabel, edgesLeftOut,
  };
}
