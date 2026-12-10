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
 *
 * ## Every kind, on request (`kinds=all`, bundle-443, Q-1090, Q-1101)
 *
 * {@link readGraphCloudKinds} answers the facts, chrono entries and files beside the entities, and every link as a line of its own. It is a
 * separate read because an open tab of the old client reads every record as an entity and a cut cloud as whole: a request that did not opt
 * in is answered by {@link readGraphCloud}, exactly as before. What it adds prevents:
 *
 * - **A record shown as another kind.** Records travel member by member and, inside a member, kind by kind in `REF_KINDS` order, with four
 *   counts per member (`memberKindRecords`): no byte per record, and the member ranges of `memberRecords` stay what they were. Every end of
 *   an edge and of a link is looked up in the index of its OWN kind (`edgeEndpointKind`), so a fact whose id is an entity's is not drawn as it.
 * - **A file path reaching a caller who may not read files.** The files kind is read for a member only when the caller holds read on that
 *   member's files area (`mayReadArea`), decided here, inside the read, so no door can ask for the cloud without saying who reads it. Only
 *   live file rows (`LIVE_FILE_ROW`, as the file listing reads them) are files: a chunk or a deleted file's audit row is not. The same
 *   rule is the revision's: a caller who may not read a member's files has a fixed marker in place of the files collection's top and count
 *   (`graphCloudRevision`), so no count of files reaches him and two callers who are answered differently never share a revision.
 * - **A cut that counts lines the caller cannot draw.** The lines a stopped read did not reach are counted by a count that holds only the
 *   rows whose two ends are of a kind the caller reads (`drawableLines`), so `cut.edges.total` is the lines of this caller's cloud. A record
 *   deleted between the count and the read is counted as cut once: the next read corrects it.
 * - **A read held up by long texts.** A name is `recordDisplayName`'s, trimmed to {@link GRAPH_CLOUD_NAME_CHARS} code points in the
 *   store's projection, so a 50k-character fact costs the answer and the read no more than that.
 * - **A cloud refused, or a cut that says nothing.** Over the ceilings the read cuts instead of refusing and says what it cut (`cut`): the
 *   record quota is decided before a row is read, from a count per kind per member, entities first, then facts, chrono, files, each kind's
 *   quota spread over the members in order. Edges and links are kept only between shown records, edges before links, up to the line ceiling;
 *   the rest are counted in `cut.edges`. `edgesLeftOut` keeps its meaning: an end the cloud never draws (no such record, or a kind not read).
 * - **A read the deadline stops, answered as a refusal.** A space big enough for a slow store to run the deadline out while the rows are read
 *   (260,100 records on a one-CPU database) answers what was read, as a cut: the pages that came back are shown, the page the store stopped
 *   (`MaxTimeMSExpired`) or the clock cut off is not, the lines are not read, and the totals are the counts taken before the first row.
 *   The lines the stopped read did not reach are counted under a short grace of their own ({@link STOPPED_COUNT_MS}); a count that runs
 *   out too leaves them out of the total, and so does the count of a read the line ceiling stopped late in its deadline: both answer the cut,
 *   never a refusal, and a read the deadline stopped is a cut even when its figures show none; a cut the load decided either way is kept
 *   under no revision ({@link cutByLoad}). A deadline that passes during the counts leaves no total to say what was cut, so it is still
 *   refused (the store's `MaxTimeMSExpired`, `503`).
 * - **A forced read that takes the instance down.** `all=1` raises the ceilings to {@link GRAPH_CLOUD_ALL_MAX_RECORDS} and
 *   {@link GRAPH_CLOUD_ALL_MAX_EDGES} under a longer deadline, bounds the names together ({@link GRAPH_CLOUD_ALL_MAX_NAME_CHARS}), and runs
 *   in the `graph_cloud_all` slot family (`util/slots.ts`), which the route takes; a read stops at its next page once its client has gone.
 */
import { col } from '../db/mongo.js';
import { spaceCollection } from '../db/space-collection.js';
import { highestStored } from '../util/index-top.js';
import { RequestRefusal } from '../util/errors.js';
import { lowestOpenPosition } from '../util/position-clock.js';
import { recordPositions } from '../sync/record-position-stream.js';
import { remainingMs } from './query.js';
import { codePointCount } from '../util/code-points.js';
import { idKeysetPage, type IdPage } from '../db/id-keyset-page.js';
import { isMaxTimeExpired } from '../db/max-time.js';
import { edgeEndpointKind, collectionForStoredKind, type RefKind } from './entity-refs.js';
import { resolvePredicate } from './list-decorations.js';
import { asFilter } from '../db/mongo.js';
import { andPredicates } from '../db/and-predicates.js';
import type { SpacePart } from '../db/space-collection.js';
import { SEQ_CARRYING } from '../util/seq.js';
import { REF_KINDS } from '../config/types-knowledge.js';
import { LIVE_FILE_ROW } from '../files/live-file-row.js';
import { recordDisplayName } from './link-frontier.js';
import { displayNameField } from './record-view.js';
import { LINK_TARGETS, linkLabelOf, type LinkFromKind } from './link-labels.js';
import { mayReadArea } from '../auth/reachable-spaces.js';
import type { TokenRights } from '../config/rights-shape.js';
import { SLOT_FAMILIES } from '../util/slots.js';
import { log, peerText } from '../util/log.js';
import { storedStringOrder } from './walk-reads.js';

/** The most entities one cloud holds, over all members of a view; under `kinds=all`, the most records of every kind. */
export const GRAPH_CLOUD_MAX_RECORDS = 250_000;
/** The most edges one cloud reads, over all members of a view, the ones it leaves out included; under `kinds=all`, the most lines it shows. */
export const GRAPH_CLOUD_MAX_EDGES = 1_000_000;
/** The deadline of one request's reads together, the most `queryBrain` grants a call. */
const READ_MS = 10_000;
/** The code points a `kinds=all` record's name is trimmed to, in the store's projection: search sees these, the panel reads the record. */
export const GRAPH_CLOUD_NAME_CHARS = 160;
/** `all=1`: the most records, the most lines (edges and links), the deadline, and the names' code points together. */
export const GRAPH_CLOUD_ALL_MAX_RECORDS = 1_000_000;
export const GRAPH_CLOUD_ALL_MAX_EDGES = 2_000_000;
export const GRAPH_CLOUD_ALL_READ_MS = 60_000;
export const GRAPH_CLOUD_ALL_MAX_NAME_CHARS = 48_000_000;
/** What a `kinds=all` read stopped by its deadline is given, in addition, to count the lines it did not reach: the totals of its cut. */
const STOPPED_COUNT_MS = 5_000;
/** `all=1` reads at once on the instance: the slot family's budget, one per caller (`util/slots.ts`). */
export const GRAPH_CLOUD_ALL_CONCURRENT = SLOT_FAMILIES.graph_cloud_all.instance;
/**
 * The line rows a `kinds=all` read reads, at most, per line it may show: a line between cut records is read and counted, never kept, so
 * a cut that drops most lines still ends; the rows it does not reach are counted into `cut.edges.total` by a count, not read.
 */
const LINE_READS_PER_SHOWN = 2;
/** The collections whose writes move a `kinds=all` revision: every record collection (`SEQ_CARRYING` without the tombstones). */
const KINDS_REVISION_PARTS: readonly SpacePart[] = SEQ_CARRYING.filter((p) => p !== 'tombstones');
/** Today's revision: the entities and the edges, the parts the plain cloud draws. */
const PLAIN_REVISION_PARTS: readonly SpacePart[] = ['entities', 'edges'];
/** The order the rows are read in: by id, the one index every collection has, so the order is total and costs no sort. */
const BY_ID: Record<string, 1> = { _id: 1 };

/** The rows one page of a read holds: what is in memory at once beside the cloud's own tables. */
const PAGE_ROWS = 5_000;

/** The ceilings a read holds; a test lowers them (`setGraphCloudCeilingsForTest`) so a refusal needs no quarter of a million records. */
let ceilings = {
  records: GRAPH_CLOUD_MAX_RECORDS, edges: GRAPH_CLOUD_MAX_EDGES,
  allRecords: GRAPH_CLOUD_ALL_MAX_RECORDS, allEdges: GRAPH_CLOUD_ALL_MAX_EDGES, allNameChars: GRAPH_CLOUD_ALL_MAX_NAME_CHARS,
};
export function setGraphCloudCeilingsForTest(
  lowered: { records?: number; edges?: number; allRecords?: number; allEdges?: number; allNameChars?: number } | undefined,
): void {
  ceilings = {
    records: lowered?.records ?? GRAPH_CLOUD_MAX_RECORDS,
    edges: lowered?.edges ?? GRAPH_CLOUD_MAX_EDGES,
    allRecords: lowered?.allRecords ?? GRAPH_CLOUD_ALL_MAX_RECORDS,
    allEdges: lowered?.allEdges ?? GRAPH_CLOUD_ALL_MAX_EDGES,
    allNameChars: lowered?.allNameChars ?? GRAPH_CLOUD_ALL_MAX_NAME_CHARS,
  };
}

/** The deadlines a read holds: the plain one's and `all=1`'s; a test lowers them (`setGraphCloudDeadlinesForTest`) so a read the deadline stops needs no big space. */
let deadlines = { readMs: READ_MS, allReadMs: GRAPH_CLOUD_ALL_READ_MS };
export function setGraphCloudDeadlinesForTest(lowered: { readMs?: number; allReadMs?: number } | undefined): void {
  deadlines = { readMs: lowered?.readMs ?? READ_MS, allReadMs: lowered?.allReadMs ?? GRAPH_CLOUD_ALL_READ_MS };
}

/** What a cut shows of a total. */
export interface CloudShare { shown: number; total: number }

/** What a `kinds=all` read cut: absent from the answer when it cut nothing. */
export interface GraphCloudCut {
  /** The records shown of every record the caller reads, and the same per kind, in `kinds` order. */
  records: CloudShare & { byKind: CloudShare[] };
  /** The lines (edges, then links) shown of every line whose ends are records of a kind read. */
  edges: CloudShare;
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
  /** `kinds=all` only: the kinds, in the order `memberKindRecords` counts them (`REF_KINDS`). */
  kinds?: string[];
  /** `kinds=all` only: four counts per member, member-major; member k's records are its entities, facts, chrono entries, files. */
  memberKindRecords?: number[];
  /** `kinds=all` only: flat record pairs, link l from `links[2l]` to `links[2l + 1]`, its class label `labels[linkLabel[l]]`. */
  links?: number[];
  linkLabel?: number[];
  /** `kinds=all` only, and only when something was cut. */
  cut?: GraphCloudCut;
}

/** The highest landing position held by one collection of a space, `0` when none holds one. */
async function topPosition(collection: string): Promise<number> {
  return await highestStored<number>([col(collection)], 'pos', { $type: 'number' }) ?? 0;
}

/** How many records one collection holds, counted over its `_id` index: no document is fetched, every key is walked. */
async function recordCount(collection: string, startedAt: number, budgetMs: number): Promise<number> {
  return await col(collection).countDocuments({}, { hint: BY_ID, maxTimeMS: remainingMs(startedAt, budgetMs) });
}

/**
 * How a revision is taken: over every record collection (`kinds`) or today's two, and under which deadline. With `kinds`, `caller` is who
 * reads the cloud: the files collection is part of a member's revision only where the caller reads its files (none reads none), so two
 * callers who are answered differently never share a revision and a count of files never reaches one who may not read them. `signal` stops
 * the counts of a client that has gone.
 */
export interface RevisionOptions { kinds?: boolean; budgetMs?: number; caller?: TokenRights | null | undefined; signal?: AbortSignal | undefined }

/** The part of a revision a caller who may not read a member's files has in place of the files collection's top and count. */
const FILES_NOT_READ = '-';

/**
 * The revision of the cloud of `members`: per member, the top landing position and the count of each collection the cloud draws (its
 * entities and its edges; with `kinds`, every record collection the caller reads: entities, edges, facts, chrono, files where its files
 * are readable, links), or `null` when a position is held at or below the top of a member and the revision could stay equal while a record
 * changes (see the header). The counts take what is left of one deadline from `startedAt`, the call's start, which the read that follows shares.
 */
export async function graphCloudRevision(members: readonly string[], startedAt: number = Date.now(), options: RevisionOptions = {}): Promise<string | null> {
  const partsRead = options.kinds ? KINDS_REVISION_PARTS : PLAIN_REVISION_PARTS;
  const budgetMs = options.budgetMs ?? deadlines.readMs;
  const { signal } = options;
  const parts = await Promise.all(members.map(async (member) => {
    const each = await Promise.all(partsRead.map(async (part) => {
      if (part === 'files' && !mayReadArea(options.caller, member, 'files')) return { top: 0, text: FILES_NOT_READ };
      // a client that has gone costs the store no count
      signal?.throwIfAborted();
      const stored = spaceCollection(member, part);
      const [top, count] = await Promise.all([topPosition(stored), recordCount(stored, startedAt, budgetMs)]);
      return { top, text: `${top}.${count}` };
    }));
    // Without `kinds` the text is today's to the byte (`<member>:<entityTop>.<entityCount>.<edgeTop>.<edgeCount>`).
    return { member, top: Math.max(...each.map((e) => e.top)), text: `${member}:${each.map((e) => e.text).join('.')}` };
  }));
  signal?.throwIfAborted();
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
 * The rows of `part` of `member` that are records, as the filter door reads `part` for an empty filter; for files, live rows only, as the
 * file listing reads them (`LIVE_FILE_ROW`: a chunk row and a deleted file's audit row are not files, a live row under a legacy key is).
 */
function rowPredicate(part: SpacePart, member: string): Record<string, unknown> {
  const base = resolvePredicate(part, {}, {}, member);
  if ('error' in base) throw new Error(base.error);
  return andPredicates(base.predicate, part === 'files' ? LIVE_FILE_ROW : undefined) ?? {};
}

/**
 * The rows of the stored collection `stored` (`kind` of `member`), a page of {@link PAGE_ROWS} at a time through the one `_id` pager
 * (`idKeysetPage`: the sort, the cursor and the end on a short page), over the predicate the filter door reads `kind` with for an empty
 * filter, at most `limit` of them, every page under what is left of one deadline from `startedAt`. The caller takes a page at a time, so
 * no more than a page of documents is held beside the tables it builds, and its `for await` makes one async step per page: one per row
 * cost a 20k read about a third of its time (Q-1105; an-async-generator-hands-out-a-page-it-holds-whole.test.js holds it).
 *
 * Where the deadline passes the read throws the store's `MaxTimeMSExpired`, unless the caller gave `onDeadline`: then the rows of the pages
 * already read stay the caller's, the read ends at the page the clock or the store stopped (that page is lost whole: the store answers no
 * partial page past its deadline), and `onDeadline` is told once.
 */
async function* readRows(
  stored: string, kind: SpacePart, member: string, projection: Readonly<Record<string, 1 | object>>, limit: number, startedAt: number,
  how: { budgetMs?: number; signal?: AbortSignal | undefined; onDeadline?: () => void } = {},
): AsyncGenerator<readonly PagedRow[]> {
  const filter = rowPredicate(kind, member);
  const budgetMs = how.budgetMs ?? deadlines.readMs;
  let after: string | undefined;
  for (let left = limit; left > 0;) {
    // A read whose client has gone asks the store nothing more.
    how.signal?.throwIfAborted();
    if (how.onDeadline && Date.now() - startedAt >= budgetMs) { how.onDeadline(); return; }
    const size = Math.min(PAGE_ROWS, left);
    let page: IdPage<PagedRow>;
    try {
      page = await idKeysetPage<PagedRow>({ collection: stored, filter, projection, size, maxTimeMS: remainingMs(startedAt, budgetMs) }, after);
    } catch (err) {
      if (how.onDeadline && isMaxTimeExpired(err)) { how.onDeadline(); return; }
      throw err;
    }
    yield page.rows;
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
    const pages = readRows(spaceCollection(member, 'entities'), 'entities', member, { _id: 1, name: 1, type: 1 }, ceilings.records - ids.length + 1, startedAt);
    let given = 0;
    for await (const page of pages) for (const row of page) {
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
    const pages = readRows(spaceCollection(member, 'edges'), 'edges', member, { _id: 1, from: 1, to: 1, label: 1, fromKind: 1, toKind: 1 }, ceilings.edges - edgesRead + 1, startedAt);
    for await (const page of pages) for (const row of page) {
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

/** Who reads a `kinds=all` cloud and how: the caller's rights decide the files kind per member; `all` raises the ceilings. */
export interface KindsReadOptions {
  /** The caller's rights matrix (`req.authToken.rights`); none reads no files. Required: a read that does not say who reads it reads no files. */
  caller: TokenRights | null | undefined;
  /** `all=1`: the raised ceilings, the longer deadline and the name budget. */
  all: boolean;
  /** The call's start, the one clock every read of it takes its deadline from. */
  startedAt: number;
  /** Aborts when the client has gone: the read stops at its next page. */
  signal?: AbortSignal | undefined;
}

/** The projection of one kind's rows: the id, the name trimmed to {@link GRAPH_CLOUD_NAME_CHARS} code points by the store, an entity's type. */
function kindProjection(kind: RefKind): Record<string, 1 | object> {
  const field = displayNameField(kind);
  const trimmed = { $cond: [{ $eq: [{ $type: `$${field}` }, 'string'] }, { $substrCP: [`$${field}`, 0, GRAPH_CLOUD_NAME_CHARS] }, ''] };
  return { _id: 1, [field]: trimmed, ...(kind === 'entity' ? { type: 1 } : {}) };
}

/** A record's name from its projected row: an entity's `name`, any other kind's `recordDisplayName`. */
function nameOfRow(kind: RefKind, row: PagedRow): string {
  if (kind === 'entity') return text(row['name']);
  return text(recordDisplayName(kind, row as unknown as Parameters<typeof recordDisplayName>[1]));
}

/**
 * How many rows of the stored collection `stored` (`part` of `member`) are records, by the predicate {@link readRows} reads them with
 * (`rowPredicate`: live file rows only for files), under what is left of the deadline. It takes the stored name as `readRows` does.
 */
async function countRows(stored: string, part: SpacePart, member: string, startedAt: number, budgetMs: number, also?: Record<string, unknown>): Promise<number> {
  const filter = andPredicates(rowPredicate(part, member), also) ?? {};
  return await col(stored).countDocuments(asFilter(filter), { maxTimeMS: remainingMs(startedAt, budgetMs) });
}

/**
 * The rows of `part` (`edges` or `links`) whose two ends are of a kind this read draws (`readKinds`: the kinds the caller reads in that member),
 * and for a link a class that holds that pair (`LINK_TARGETS`): the rows the read would count as shown or cut, as the read decides each of
 * them by its ends' kinds. An edge's entity end is stored absent or as `entity`. Null when no row can qualify.
 */
function drawableLines(part: 'edges' | 'links', readKinds: readonly RefKind[]): Record<string, unknown> | null {
  if (part === 'edges') {
    const ends = { $in: [null, ...readKinds] };
    return { fromKind: ends, toKind: ends };
  }
  const classes = (Object.entries(LINK_TARGETS) as [LinkFromKind, readonly RefKind[]][])
    .filter(([from]) => readKinds.includes(from))
    .map(([from, targets]) => ({ fromKind: from, toKind: { $in: targets.filter((t) => readKinds.includes(t)) } }));
  return classes.length === 0 ? null : { $or: classes };
}

/** One kind of one member as read: its ids, names, types, the last id read, and how many records of it there are. */
interface Bucket { ids: string[]; names: string[]; types: string[]; total: number; last: string | undefined }

/** Where an end of a line lands: a shown record's index, a record the cut left out, or no record the cloud reads. */
type EndAt = number | 'cut' | 'out';

/**
 * The cloud of `members` with every record kind (`kinds=all`), under the name `space`, with the `revision` taken before the read
 * (`graphCloudRevision` with `kinds`). See the header's "Every kind" for what it prevents. Never refuses over a ceiling: it cuts, and says so.
 */
export async function readGraphCloudKinds(space: string, members: readonly string[], revision: string, options: KindsReadOptions): Promise<GraphCloud> {
  const { caller, all, startedAt, signal } = options;
  const read: KindsRead = {
    members, startedAt, signal,
    budgetMs: all ? deadlines.allReadMs : deadlines.readMs,
    deadlinePassed: false,
    // The files kind is read for a member only where the caller may read its files: the guard is here, so no door can drop it.
    reads: (member, kind) => kind !== 'file' || mayReadArea(caller, member, 'files'),
  };
  const maxRecords = all ? ceilings.allRecords : ceilings.records;
  const maxLines = all ? ceilings.allEdges : ceilings.edges;
  const maxNameChars = all ? ceilings.allNameChars : Number.POSITIVE_INFINITY;

  const buckets = await readRecordBuckets(read, await countKinds(read), maxRecords, maxNameChars);
  const laid = layOutRecords(members, buckets);
  const ends = endResolver(read, buckets, laid.indexOf);
  const lines = await readLines(read, ends, maxLines);
  const { unread: linesUnread, counted } = lines.stoppedEarly ? await countUnreadLines(read, lines.readDrawable) : { unread: 0, counted: true };
  const answer: GraphCloud = {
    space, revision, members: [...members], memberRecords: laid.memberRecords,
    ids: laid.ids, names: laid.names, types: laid.types, type: laid.type, labels: lines.labels, edges: lines.edges, edgeLabel: lines.edgeLabel,
    edgesLeftOut: lines.leftOut, kinds: [...REF_KINDS], memberKindRecords: laid.memberKindRecords, links: lines.links, linkLabel: lines.linkLabel,
  };
  const byKind = kindFigures(buckets);
  const records = { shown: laid.ids.length, total: byKind.reduce((n, b) => n + b.total, 0), byKind };
  const shownLines = lines.edgeLabel.length + lines.linkLabel.length;
  const linesFigures = { shown: shownLines, total: shownLines + lines.cut + linesUnread };
  // A read the deadline stopped, or whose unread lines could not be counted, is a cut even when no figure shows one: it never reads as the whole space.
  const cutSomething = records.shown < records.total || linesFigures.shown < linesFigures.total || read.deadlinePassed || !counted;
  if (cutSomething) answer.cut = { records, edges: linesFigures };
  // What the load decided (a deadline, or a count of the lines left that the store stopped) is kept by no cache (re-sweep C, F1).
  if (read.deadlinePassed || !counted) madeByLoad.add(answer);
  if (cutSomething || all) {
    // One line per cut or forced read, for the operator: counts and time, never a name.
    log.info(`graph cloud: ${peerText(space)} ${all ? 'all=1 ' : ''}records ${records.shown} of ${records.total}, lines ${linesFigures.shown} of ${linesFigures.total}, ${Date.now() - startedAt} ms`);
  }
  return answer;
}

/** What the helpers of one `kinds=all` read share: its members, its clock, its deadline, its signal, and who may read which kind of which member. */
interface KindsRead {
  readonly members: readonly string[];
  readonly startedAt: number;
  readonly budgetMs: number;
  readonly signal: AbortSignal | undefined;
  /** Set when the deadline stopped a read of rows: the records and lines read so far are the answer, and no row is read after. */
  deadlinePassed: boolean;
  /** Whether the kind is read for the member. */
  reads(member: string, kind: RefKind): boolean;
}

/**
 * The collection of a kind the read walks from `REF_KINDS`. It asks the guarded lookup, as every caller outside the validated write door
 * does, and throws where that lookup finds none: a kind in `REF_KINDS` with no collection is a defect in the kind table, never a record
 * to skip.
 */
function kindCollection(kind: RefKind): SpacePart {
  const part = collectionForStoredKind(kind);
  if (part === null) throw new Error(`graph cloud: the kind table names no collection for '${kind}'`);
  return part;
}

/**
 * The totals, before a row is read: the quota of each kind and member is decided from them, entities first. A member at a time, the
 * kinds of one together, so a client that has gone costs the counts of one member more and not every member's. `totals[k][m]` is the
 * count of kind `k` (in `REF_KINDS` order) of member `m`.
 */
async function countKinds(read: KindsRead): Promise<number[][]> {
  const totals: number[][] = REF_KINDS.map(() => []);
  for (const member of read.members) {
    read.signal?.throwIfAborted();
    const counts = await Promise.all(REF_KINDS.map(async (kind) => (
      read.reads(member, kind)
        ? await countRows(spaceCollection(member, kindCollection(kind)), kindCollection(kind), member, read.startedAt, read.budgetMs)
        : 0)));
    counts.forEach((n, k) => totals[k]!.push(n));
  }
  return totals;
}

/**
 * The records of every kind and member, as the cut quota allows: each kind's quota (what is left of `maxRecords`, entities first, then the
 * kinds in `REF_KINDS` order) is spread over the members in order, and the rows are read in id order up to it, until the names together pass
 * `maxNameChars`. `buckets[k][m]` is kind `k` of member `m`.
 */
async function readRecordBuckets(read: KindsRead, totals: readonly (readonly number[])[], maxRecords: number, maxNameChars: number): Promise<Bucket[][]> {
  const buckets: Bucket[][] = REF_KINDS.map((_, k) => read.members.map((_m, m) => ({ ids: [], names: [], types: [], total: totals[k]![m]!, last: undefined })));
  let left = maxRecords, nameChars = 0, namesFull = false;
  for (const [k, kind] of REF_KINDS.entries()) {
    for (const [m, member] of read.members.entries()) {
      const bucket = buckets[k]![m]!;
      const quota = Math.min(bucket.total, left);
      left -= quota;
      // A deadline that passed while the rows were read ends them: what was read is the answer, and the totals are the counts.
      if (quota === 0 || namesFull || read.deadlinePassed) continue;
      const pages = readRows(spaceCollection(member, kindCollection(kind)), kindCollection(kind), member, kindProjection(kind), quota, read.startedAt, {
        budgetMs: read.budgetMs, signal: read.signal, onDeadline: () => { read.deadlinePassed = true; },
      });
      // The label ends the read, not only the page: past the names' bound no further page is asked for.
      rows: for await (const page of pages) for (const row of page) {
        const name = nameOfRow(kind, row);
        const size = codePointCount(name);
        // Past the names' bound the records are cut as past the record ceiling: in the cut's own order, and none after.
        if (nameChars + size > maxNameChars) { namesFull = true; break rows; }
        nameChars += size;
        const id = String(row['_id']);
        bucket.ids.push(id);
        bucket.names.push(name);
        bucket.types.push(kind === 'entity' ? text(row['type']) : '');
        bucket.last = id;
      }
    }
  }
  return buckets;
}

/** The records as the wire lays them out (see {@link layOutRecords}). */
interface LaidOut {
  ids: string[]; names: string[]; types: string[]; type: number[]; memberRecords: number[]; memberKindRecords: number[];
  /** `indexOf[m][k]`: the index of each shown record of kind `k` of member `m`, by id. */
  indexOf: Map<string, number>[][];
}

/** Member by member, kind by kind: the wire's order. One index per kind per member, so an end is looked up in its own kind. */
function layOutRecords(members: readonly string[], buckets: readonly (readonly Bucket[])[]): LaidOut {
  const ids: string[] = [], names: string[] = [], type: number[] = [], memberRecords: number[] = [], memberKindRecords: number[] = [];
  const types = table();
  const indexOf: Map<string, number>[][] = members.map(() => REF_KINDS.map(() => new Map<string, number>()));
  for (let m = 0; m < members.length; m++) {
    let given = 0;
    for (let k = 0; k < REF_KINDS.length; k++) {
      const bucket = buckets[k]![m]!;
      const own = indexOf[m]![k]!;
      for (let i = 0; i < bucket.ids.length; i++) {
        own.set(bucket.ids[i]!, ids.length);
        ids.push(bucket.ids[i]!);
        names.push(bucket.names[i]!);
        type.push(types.indexOf(bucket.types[i]!));
      }
      memberKindRecords.push(bucket.ids.length);
      given += bucket.ids.length;
    }
    memberRecords.push(given);
  }
  return { ids, names, types: types.values, type, memberRecords, memberKindRecords, indexOf };
}

/** Where the ends of a line are looked up: the index of the kind of an end, and where the end lands. */
interface EndResolver {
  /** The index in `REF_KINDS` of the kind an end of member `m` names, or -1 when this read does not draw that kind. */
  kindIndex(m: number, kind: unknown): number;
  /**
   * An end of member `m` of the stored `kind` at `id`: the index of a shown record; 'cut' when the cut may have left that record out (its
   * kind and member hold more records than were read, and the id lies past the last one read, which is in id order); 'out' when the cloud
   * never draws it (a kind not read, or no record of that id: every id up to the last one read was read).
   */
  endAt(m: number, kind: unknown, id: unknown): EndAt;
}

function endResolver(read: KindsRead, buckets: readonly (readonly Bucket[])[], indexOf: readonly (readonly Map<string, number>[])[]): EndResolver {
  const kindIndex = (m: number, kind: unknown): number => {
    const stored = typeof kind === 'string' ? kind : undefined;
    const refKind = edgeEndpointKind(stored as RefKind | undefined);
    if (stored !== undefined && collectionForStoredKind(stored) === null) return -1;
    const k = REF_KINDS.indexOf(refKind);
    return k < 0 || !read.reads(read.members[m]!, refKind) ? -1 : k;
  };
  const endAt = (m: number, kind: unknown, id: unknown): EndAt => {
    const k = kindIndex(m, kind);
    if (k < 0) return 'out';
    const key = String(id);
    const shown = indexOf[m]![k]!.get(key);
    if (shown !== undefined) return shown;
    const bucket = buckets[k]![m]!;
    // The store's order, not UTF-16's: the rows were read in it (`storedStringOrder`).
    if (bucket.ids.length < bucket.total && (bucket.last === undefined || storedStringOrder(key, bucket.last) > 0)) return 'cut';
    return 'out';
  };
  return { kindIndex, endAt };
}

/** An edge's label, as stored. */
const edgeLabelOf = (row: PagedRow): string => text(row['label']);

/**
 * A link's class label, derived from its two kinds; null for a pair no class holds, which is no line the cloud can draw.
 */
function linkLabelOfRow(row: PagedRow): string | null {
  const fromKind = row['fromKind'], toKind = row['toKind'];
  const targets = typeof fromKind === 'string' && Object.hasOwn(LINK_TARGETS, fromKind) ? LINK_TARGETS[fromKind as LinkFromKind] : undefined;
  if (!targets || typeof toKind !== 'string' || !(targets as readonly string[]).includes(toKind)) return null;
  return linkLabelOf(fromKind as LinkFromKind, toKind as RefKind);
}

/** The lines of a read: the shown edges and links as pairs of record indexes with their labels, and what the read left out or cut. */
interface Lines {
  edges: number[]; edgeLabel: number[]; links: number[]; linkLabel: number[]; labels: string[];
  /** Lines with an end the cloud never draws. */
  leftOut: number;
  /** Lines read, with both ends of a kind this read draws, that the cut left out. */
  cut: number;
  /** Rows read whose two ends are of a kind this read draws: what the count of the unread rows is taken from. */
  readDrawable: number;
  /** The read stopped at the line ceiling or its read cap, so lines are left unread. */
  stoppedEarly: boolean;
}

/**
 * The edges, then the links, member by member: each row's ends are resolved ({@link EndResolver}), and a row is shown, left out (an end the
 * cloud never draws), or cut (an end the cut may have left out, or past `maxLines`: edges before links). Stops at `maxLines` shown or the
 * read cap of rows read.
 */
async function readLines(read: KindsRead, ends: EndResolver, maxLines: number): Promise<Lines> {
  const edges: number[] = [], edgeLabel: number[] = [], links: number[] = [], linkLabel: number[] = [];
  const labels = table();
  // A read the deadline stopped among the records reads no line: all of them are the unread ones the count takes.
  let leftOut = 0, cut = 0, linesRead = 0, readDrawable = 0, stoppedEarly = read.deadlinePassed;
  const readCap = maxLines * LINE_READS_PER_SHOWN;
  const shownLines = (): number => edgeLabel.length + linkLabel.length;
  for (const [part, out, outLabel] of [['edges', edges, edgeLabel], ['links', links, linkLabel]] as const) {
    for (const [m, member] of read.members.entries()) {
      if (stoppedEarly) break;
      const projection: Record<string, 1> = part === 'edges'
        ? { _id: 1, from: 1, to: 1, label: 1, fromKind: 1, toKind: 1 }
        : { _id: 1, from: 1, to: 1, fromKind: 1, toKind: 1 };
      const pages = readRows(spaceCollection(member, part), part, member, projection, readCap - linesRead, read.startedAt, {
        budgetMs: read.budgetMs, signal: read.signal, onDeadline: () => { read.deadlinePassed = true; },
      });
      // The label ends the read, not only the page: past the line ceiling no further page is asked for.
      rows: for await (const page of pages) for (const row of page) {
        linesRead++;
        const label = part === 'edges' ? edgeLabelOf(row) : linkLabelOfRow(row);
        if (label === null) { leftOut++; continue; }
        // a row whose two ends are of a kind this read draws is one the count of the unread rows counts too
        if (ends.kindIndex(m, row['fromKind']) >= 0 && ends.kindIndex(m, row['toKind']) >= 0) readDrawable++;
        const from = ends.endAt(m, row['fromKind'], row['from']);
        const to = ends.endAt(m, row['toKind'], row['to']);
        if (from === 'out' || to === 'out') leftOut++;
        else if (from === 'cut' || to === 'cut' || shownLines() >= maxLines) cut++;
        else { out.push(from, to); outLabel.push(labels.indexOf(label)); }
        if (shownLines() >= maxLines || linesRead >= readCap) { stoppedEarly = true; break rows; }
      }
      if (read.deadlinePassed) stoppedEarly = true;
    }
  }
  return { edges, edgeLabel, links, linkLabel, labels: labels.values, leftOut, cut, readDrawable, stoppedEarly };
}

/**
 * Lines the read did not reach are counted, never read: each is in the total, as a line the ceiling cut. Only the rows whose two ends
 * are of a kind this caller reads are counted (a link from a file the caller may not read is no line of this cloud), as the rows read are
 * (`readDrawable` of them were).
 *
 * A read that stopped early has little or none of its deadline left, so its count runs under what is left of it or {@link STOPPED_COUNT_MS}
 * from now, whichever is more. A count the store stops anyway leaves the lines it did not reach out of the total (`unread` 0, `counted`
 * false) and the answer is still the cut, never a refusal: the read has all it could read, and a count that cannot be taken is no reason to
 * hold it back. `counted` says the figure is not known, so the answer says it is a cut even when no figure shows one.
 */
async function countUnreadLines(read: KindsRead, readDrawable: number): Promise<{ unread: number; counted: boolean }> {
  // a client that has gone has the counts of every member and part not asked
  read.signal?.throwIfAborted();
  const left = read.deadlinePassed ? 0 : read.budgetMs - (Date.now() - read.startedAt);
  const [startedAt, budgetMs] = left >= STOPPED_COUNT_MS ? [read.startedAt, read.budgetMs] : [Date.now(), STOPPED_COUNT_MS];
  try {
    const held = await Promise.all(read.members.flatMap((member) => (['edges', 'links'] as const).map(async (part) => {
      const drawable = drawableLines(part, REF_KINDS.filter((kind) => read.reads(member, kind)));
      return drawable === null ? 0 : await countRows(spaceCollection(member, part), part, member, startedAt, budgetMs, drawable);
    })));
    return { unread: Math.max(0, held.reduce((a, b) => a + b, 0) - readDrawable), counted: true };
  } catch (err) {
    if (isMaxTimeExpired(err)) return { unread: 0, counted: false };
    throw err;
  }
}

/** The answers whose cut the load decided, which the route reads (`cutByLoad`) and the wire does not carry. */
const madeByLoad = new WeakSet<GraphCloud>();

/**
 * Whether the load decided the cut of `cloud` (the deadline stopped the read, or the store stopped the count of the lines it did not reach): what it
 * shows is what that moment's load let the store give, so the route keeps it under no revision (a revision would have the next read of the same
 * space answered `304` with this partial cloud until a write).
 */
export function cutByLoad(cloud: GraphCloud): boolean {
  return madeByLoad.has(cloud);
}

/** How many records of each kind are shown and how many there are, over the members. */
function kindFigures(buckets: readonly (readonly Bucket[])[]): { shown: number; total: number }[] {
  return REF_KINDS.map((_, k) => ({
    shown: buckets[k]!.reduce((n, b) => n + b.ids.length, 0),
    total: buckets[k]!.reduce((n, b) => n + b.total, 0),
  }));
}
