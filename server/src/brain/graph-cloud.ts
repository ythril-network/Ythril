/**
 * The whole cloud of a space, or of a personal view, in one compact answer: every entity with its name and type, every edge between two
 * of them as a pair of record indexes with its label, and a revision a client keys its cache on (Q-1070, D-97).
 *
 * ## The question it answers
 *
 * "Everything the Graph tab draws, at once." The filter door answers the same records, a page at a time and each row a whole object: at
 * 100k records that is about 35 MB in eight pages and no revision to key a layout cache on. Here the records are read with the predicate
 * the filter door reads them with (`resolvePredicate` on an empty filter, the same withheld fields, from a cursor), so the cloud is that door's answer in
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
 *   neither, and lowers a count, so the counts carry it. The top is one indexed read (the top of the `(pos, _id)` index, `highestStored`);
 *   the count is hinted to the `_id` index, so it fetches no document but walks every key of the collection, and is paid on every 304 too.
 *   The revision is taken BEFORE the records are read: a write that lands between the two leaves an answer newer than its revision,
 *   which the next request sees as stale and reads again, never the other way round.
 * - **A revision that stays equal while a record changed.** Two writes of a space can commit out of position order: W1 takes position P to
 *   rename an entity, W2 takes P + 1 and commits first, a read sees top P + 1 and the old name, and when W1 lands the top and the counts are
 *   what they were. So a revision is answered only when no position of the space is held at or below the top of a member
 *   (`lowestOpenPosition`, checked AFTER the tops are read: a write that opens its hold later takes a position above everything handed out
 *   so far). Otherwise {@link graphCloudRevision} answers `null`: the route sends no revision `ETag`, `Cache-Control: no-store`, and the body's
 *   `revision` is empty. A hold open above every top needs no such answer: its write lands above the top and raises it.
 * - **An unbounded read.** The rows are capped at {@link GRAPH_CLOUD_MAX_RECORDS} entities and {@link GRAPH_CLOUD_MAX_EDGES} edges over
 *   all members; a cloud over either is refused by name rather than cut, because a cut cloud reads as a smaller space. The rows are read
 *   in pages by id, a row at a time into the tables, and the whole request (counts and every member's reads) shares ONE deadline.
 * - **An edge drawn between records it does not join.** An edge is kept only when both its ends are entities (`fromKind`/`toKind` absent
 *   or `entity`: a fact whose id equals an entity id is not that entity) and each end is looked up in the edge's own member, as the id of
 *   an end means a record of the space the edge was written in; any other edge is counted in `edgesLeftOut`.
 */
import { col } from '../db/mongo.js';
import { spaceCollection } from '../db/space-collection.js';
import { highestStored } from '../util/index-top.js';
import { RequestRefusal } from '../util/errors.js';
import { lowestOpenPosition } from '../util/position-clock.js';
import { recordPositions } from '../sync/record-position-stream.js';
import { remainingMs } from './query.js';
import { idKeysetPage } from '../db/id-keyset-page.js';
import { edgeEndpointKind, type RefKind } from './entity-refs.js';
import { resolvePredicate } from './list-decorations.js';

/** The most entities one cloud holds, over all members of a view. */
export const GRAPH_CLOUD_MAX_RECORDS = 250_000;
/** The most edges one cloud reads, over all members of a view, the ones it leaves out included. */
export const GRAPH_CLOUD_MAX_EDGES = 1_000_000;
/** The deadline of one request's reads together, the most `queryBrain` grants a call. */
const READ_MS = 10_000;
/** The order the rows are read in: by id, the one index every collection has, so the order is total and costs no sort. */
const BY_ID: Record<string, 1> = { _id: 1 };

/** The rows one page of a read holds: what is in memory at once beside the cloud's own tables. */
const PAGE_ROWS = 5_000;

/** The ceilings a read holds; a test lowers them (`setGraphCloudCeilingsForTest`) so a refusal needs no quarter of a million records. */
let ceilings = { records: GRAPH_CLOUD_MAX_RECORDS, edges: GRAPH_CLOUD_MAX_EDGES };
export function setGraphCloudCeilingsForTest(lowered: { records?: number; edges?: number } | undefined): void {
  ceilings = { records: lowered?.records ?? GRAPH_CLOUD_MAX_RECORDS, edges: lowered?.edges ?? GRAPH_CLOUD_MAX_EDGES };
}

/** The answer, field by field. The client's mirror is `client/src/app/core/graph-cloud/cloud.ts` (`GraphCloudAnswer`). */
export interface GraphCloud {
  /** The space or view the request named. */
  space: string;
  /**
   * Opaque; the `ETag` the route sends. Equal revisions, equal clouds. Empty when the space has a write landing that a revision could not
   * see (the route then sends no revision `ETag`): such an answer is not to be cached or keyed on.
   */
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

/** How many records one collection holds, counted over its `_id` index: no document is fetched, every key is walked. */
async function recordCount(collection: string, startedAt: number): Promise<number> {
  return await col(collection).countDocuments({}, { hint: BY_ID, maxTimeMS: remainingMs(startedAt, READ_MS) });
}

/**
 * The revision of the cloud of `members`: per member, the top landing position and the count of its entities and its edges, or `null` when
 * a position is held at or below the top of a member and the revision could stay equal while a record changes (see the header). The counts
 * take what is left of one deadline from `startedAt`, the call's start, which the read that follows shares.
 */
export async function graphCloudRevision(members: readonly string[], startedAt: number = Date.now()): Promise<string | null> {
  const parts = await Promise.all(members.map(async (member) => {
    const entities = spaceCollection(member, 'entities');
    const edges = spaceCollection(member, 'edges');
    const [entityTop, entityCount, edgeTop, edgeCount] = await Promise.all([
      topPosition(entities), recordCount(entities, startedAt), topPosition(edges), recordCount(edges, startedAt),
    ]);
    return { member, top: Math.max(entityTop, edgeTop), text: `${member}:${entityTop}.${entityCount}.${edgeTop}.${edgeCount}` };
  }));
  // After the tops are read, in one tick with the hold registry: a hold opened since takes a position above every top read.
  for (const { member, top } of parts) {
    const held = lowestOpenPosition(recordPositions, member);
    if (held !== undefined && held <= top) return null;
  }
  return parts.map((p) => p.text).join('~');
}

/** A row of a page: its id, and the fields the projection named. */
type PagedRow = { _id: string } & Record<string, unknown>;

/**
 * The rows of the stored collection `stored` (`kind` of `member`), a page of {@link PAGE_ROWS} at a time through the one `_id` pager
 * (`idKeysetPage`: the sort, the cursor and the end on a short page), over the predicate the filter door reads `kind` with for an empty
 * filter, at most `limit` of them, every page under what is left of one deadline from `startedAt`. The caller takes a row at a time, so
 * no more than a page of documents is held beside the tables it builds.
 */
async function* readRows(stored: string, kind: 'entities' | 'edges', member: string, projection: Record<string, 1>, limit: number, startedAt: number): AsyncGenerator<PagedRow> {
  const base = resolvePredicate(kind, {}, {}, member);
  if ('error' in base) throw new Error(base.error);
  let after: string | undefined;
  for (let left = limit; left > 0;) {
    const size = Math.min(PAGE_ROWS, left);
    const page = await idKeysetPage<PagedRow>({ collection: stored, filter: base.predicate, projection, size, maxTimeMS: remainingMs(startedAt, READ_MS) }, after);
    for (const row of page.rows) yield row;
    if (page.end) return;
    left -= page.rows.length;
    after = page.last;
  }
}

/** Whether an edge's end of this stored kind is an entity (an absent kind is one: `edgeEndpointKind`). */
const endsAtEntity = (kind: unknown): boolean => edgeEndpointKind(kind as RefKind | undefined) === 'entity';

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
 * An edge is kept when both ends are entities of its OWN member: two members of a view may hold one id, an id of another kind (a fact, a
 * chrono entry, a file) is no entity, and an edge means the records of the space it was written in. Every other edge is counted in
 * `edgesLeftOut`. Throws `RequestRefusal` naming the ceiling when the members hold more than a cloud may, before anything is sent.
 *
 * `revision` is the answer's (`''` when {@link graphCloudRevision} had none); `startedAt` is the call's start, the one clock every read of it
 * takes its deadline from.
 */
export async function readGraphCloud(space: string, members: readonly string[], revision: string, startedAt: number = Date.now()): Promise<GraphCloud> {
  const ids: string[] = [], names: string[] = [], type: number[] = [], memberRecords: number[] = [];
  const types = table(), labels = table();
  const memberIndex: Map<string, number>[] = [];
  for (const member of members) {
    const own = new Map<string, number>();
    const rows = readRows(spaceCollection(member, 'entities'), 'entities', member, { _id: 1, name: 1, type: 1 }, ceilings.records - ids.length + 1, startedAt);
    let given = 0;
    for await (const row of rows) {
      if (ids.length >= ceilings.records) {
        throw new RequestRefusal(`${space} holds more than ${ceilings.records} entities; the graph cloud reads at most that many`);
      }
      const id = String(row['_id']);
      own.set(id, ids.length);
      ids.push(id);
      names.push(text(row['name']));
      type.push(types.indexOf(text(row['type'])));
      given++;
    }
    memberIndex.push(own);
    memberRecords.push(given);
  }
  const edges: number[] = [], edgeLabel: number[] = [];
  let edgesRead = 0, edgesLeftOut = 0;
  for (const [k, member] of members.entries()) {
    const own = memberIndex[k] ?? new Map<string, number>();
    const rows = readRows(spaceCollection(member, 'edges'), 'edges', member, { _id: 1, from: 1, to: 1, label: 1, fromKind: 1, toKind: 1 }, ceilings.edges - edgesRead + 1, startedAt);
    for await (const row of rows) {
      if (++edgesRead > ceilings.edges) {
        throw new RequestRefusal(`${space} holds more than ${ceilings.edges} edges; the graph cloud reads at most that many`);
      }
      const from = endsAtEntity(row['fromKind']) ? own.get(String(row['from'])) : undefined;
      const to = endsAtEntity(row['toKind']) ? own.get(String(row['to'])) : undefined;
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
