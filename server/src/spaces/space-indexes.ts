/**
 * Every index a space's collections carry, declared ONCE, and the one way each is built (bundle-101, `Q-445`).
 *
 * ## What it prevents
 *
 * A space's indexes were built at fifteen sites in nine files, with four failure policies between them: `initSpace` built most of
 * them by hand, the background pass (`ensureQueryIndexes`) a different subset, the TTL sweep its own three, and the job, tombstone,
 * keyset and edge modules a part each. A restore that "builds every index" built whichever of those it remembered, which is how a
 * restored space came back without its TTL indexes (the sweep then read `_expireAt` by a collection scan until the next boot), and
 * how a unique index whose build failed was answered as `edgeIndexes: { failed: [] }` whatever happened. A new index added to one
 * site and not the others is the same defect arriving later.
 *
 * So {@link SPACE_INDEXES} is the list, and every builder reads it: `initSpace` (its boot-safe part at every boot, all of it for a
 * collection created now), the background pass (all of it, one unit per index), the restore (all of it, on the empty collections it
 * creates, then {@link assertUniqueIndexesStand}), the TTL sweep and a retention change ({@link ensureTtlIndexes}). No other module
 * calls `createIndex` on a space's collection except through a builder this one names (`buildKeysetIndex`, `ensureEdgeGuardIndex`),
 * and `every-per-space-index-build-reads-the-declaration` holds that.
 *
 * ## What an entry says
 *
 * - `part`, `keys`, `options`: the index, as `createIndex` takes it. An entry without `options.name` gets the store's own name.
 * - `policy`: what a failed build does where it can stop something - `throw` (the caller fails: the space does not initialise, the
 *   restore is tried again), `report` (said through the shared reporter with the space and the index named, and the caller goes on)
 *   or `best-effort` (a warning, and the caller goes on; what the space does without it is the entry's `withoutIt`). The background
 *   pass isolates every index whatever its policy: it has no caller to stop, so a failure there is always a named unit.
 * - `bootSafe`: built by `initSpace` at every boot on a collection that already exists. `false` for an index whose build reads the
 *   whole collection (the keyset compounds, the write guard, the TTL indexes): `initSpace` runs before the server listens, so such a
 *   build over a large collection is a boot that does not finish. Those are built for a collection created now (it is empty) and by
 *   the background pass. **An entry that does not say is NOT boot-safe**: the safe default for an index added later, and every index
 *   that existed before this declaration says so explicitly (`every-pre-existing-space-index-says-whether-it-is-boot-safe`).
 * - `builder`: an index whose build is more than `createIndex` - the keyset compounds (built, confirmed, and only then the bare
 *   `{ seq: 1 }` they replace dropped: `spaces/keyset-indexes.ts`), the write guard (a build over duplicate markers thins them
 *   and tries again: `spaces/edge-guard-index.ts`) and the edge identity (the partial unique index that replaces the full one: built beside
 *   it, confirmed, and only then the full one dropped, on a collection with no edge in it; one with edges is the owed job's:
 *   `spaces/edge-identity-index.ts`, `spaces/edge-identity-owed.ts`).
 * - `replaces`: the names of indexes a later declaration replaced on the same collection, dropped by the build once this one is listed (the
 *   schema stamp's compound replaces the single-key stamp index; the file tombstones' settle index replaces `{ pending, deletedAt }`).
 *
 * ## What it does not cover
 *
 * Instance-wide collections (the audit log, the read spills, the webhook queue, the activity buckets) are not a space's and are
 * built by their own modules; the vector search indexes are search indexes, reconciled by `spaces/search-index-presence.ts`.
 */
import type { Document } from 'mongodb';
import { SCHEMA_FINGERPRINT_FIELD } from '@ythril-network/schema/internal';
import { col } from '../db/mongo.js';
import { indexNamesOf, dropReplacedOnceListed } from '../db/index-names.js';
import { boundOperationMs, housekeepingOpMs } from '../db/write-bound.js';
import { StoreTimeout } from '../db/write-timeout.js';
import { storeIsNotAnswering } from '../db/store-condition.js';
import { withinTimeBound, isTimeBoundEnded } from '../util/time-bound.js';
import { spaceCollection, SPACE_COLLECTIONS, type SpacePart } from '../db/space-collection.js';
import { log, peerText } from '../util/log.js';
import { declareStep } from '../util/housekeeping-signals.js';
import { eachUnitOfSpace } from '../util/housekeeping-walk.js';
import { warnOnce } from '../util/warn-once.js';
import { reportSpaceFailure } from '../util/space-failure.js';
import { SEQ_KEYSET_INDEXES } from '../util/seq-keyset.js';
import { SEQ_CARRYING } from '../util/seq.js';
import { COLLECTION_SUFFIX } from '../config/types-knowledge.js';
import { buildKeysetIndex, type KeysetBuild } from './keyset-indexes.js';
import { EDGE_GUARD_INDEXES, ensureEdgeGuardIndex } from './edge-guard-index.js';
import type { GuardField } from '../brain/guard-names-its-edge.js';
import {
  EDGE_IDENTITY_INDEX, EDGE_FROM_INDEX, ensurePartialEdgeIdentity, buildPartialEdgeIdentity, confirmPartialEdgeIdentity, dropFullEdgeIdentity,
  edgeIdentityState, edgesHoldNoRow, someEdgeIdentityStands,
} from './edge-identity-index.js';
import type { Config } from '../config/types.js';
import { getConfig, isConfigLoaded } from '../config/loader.js';
import { renameTakesAway } from './space-op-marker.js';
import { VECTOR_INDEXED_COLLECTIONS } from './vector-index.js';
import { STAMP_INDEX, REPLACED_STAMP_INDEX, STAMP_PRESENT, STAMPED_COLLECTIONS, stampTypeFieldOf } from './schema-snapshot-carried.js';
import { LINK_INDEXES } from '../brain/link-adjacency.js';
import { FORK_INDEXES, FORKING_FAMILIES } from '../sync/upsert-plan.js';
import { TTL_COLLECTIONS } from '../brain/ttl.js';
import { MEDIA_JOB_INDEXES } from '../files/media/job-queue.js';
import { EMBED_JOB_INDEXES, EMBED_JOB_LIST_INDEX } from '../brain/embed-queue.js';
import { FILE_TOMBSTONE_INDEXES, FILE_TOMBSTONE_PART } from '../files/tombstones.js';
import { SORTABLE_FIELDS, listOrderIndexName } from '../brain/list-sort.js';
import { TYPE_FIELD } from '../brain/ttl.js';
import { convenienceFieldsFor } from '../brain/list-conveniences.js';

/** What a failed build of an index does where it can stop something. See the module header. */
export type SpaceIndexPolicy = 'throw' | 'report' | 'best-effort';

/** The options a space index is built with: the ones that decide WHICH index it is, and nothing else. */
export interface SpaceIndexOptions {
  readonly name?: string;
  readonly unique?: boolean;
  readonly sparse?: boolean;
  readonly partialFilterExpression?: Document;
}

/** One declared index of a space's collection. See the module header for each field. */
export interface SpaceIndex {
  readonly part: SpacePart;
  readonly keys: Readonly<Record<string, 1 | -1 | 'text'>>;
  readonly options: SpaceIndexOptions;
  readonly policy: SpaceIndexPolicy;
  readonly bootSafe?: boolean;
  /** The index is built by a builder of its own rather than by a plain `createIndex`. */
  readonly builder?: 'keyset' | 'guard' | 'edge-identity';
  /** For a `guard` index: the write guard it is over, so it is built (and fails) as a unit of its own, never with the other guard's. */
  readonly guard?: GuardField;
  /** For a `best-effort` index: what the space does while it is missing, in the warning's words. */
  readonly withoutIt?: string;
  /** The index keeps the TTL sweep's queries cheap: built again by the sweep until it stands ({@link ensureTtlIndexes}). */
  readonly sweep?: true;
  /**
   * The names of the indexes this one replaces on its collection: each is dropped by the build ({@link buildSpaceIndex}) only once this index is
   * confirmed listed there, so no read loses its index in between. THE retire path of a declared index (the keyset compounds' bare `{ seq: 1 }`
   * and the edge identity keep their own builders, which are more than a drop).
   */
  readonly replaces?: readonly string[];
}

/**
 * `{ from: 1 }` on the edges: the partial identity index serves only a read that names `forkOf: null`, and the full one it replaces served every
 * `from`-prefixed read through its prefix (`edgesOfRecord`, the entity delete guard, the Brain lists). The swap drops the full index only once this stands
 * (`dropFullEdgeIdentity`). Not boot-safe: the build reads every edge. `report`: a space without it scans, slowly and correctly, and keeps its full identity index.
 */
const EDGE_FROM_ENTRY: SpaceIndex = { part: 'edges', keys: EDGE_FROM_INDEX.keys, options: { ...EDGE_FROM_INDEX.options }, policy: 'report', bootSafe: false };

/**
 * The single-field indexes a list-order compound replaced (bundle-29, Q-104), by `<part>:<field>`: each is dropped by the build once its
 * compound is listed ({@link SpaceIndex.replaces}), and every read it served is served by the compound's prefix (`{ label: 1 }` was the
 * edges' type names, bundle-268; `{ type: 1 }` the type filter and `total`; the others a filter or a sort of their own field). History,
 * not a list to extend: a new list field gets its compound from {@link listOrderFieldsOf} and replaces nothing.
 */
const REPLACED_BY_LIST_ORDER: Readonly<Record<string, readonly string[]>> = {
  'entities:type': ['type_1'], 'facts:type': ['type_1'], 'edges:type': ['type_1'], 'chrono:type': ['type_1'],
  'edges:label': ['label_1'], 'facts:tags': ['tags_1'], 'files:tags': ['tags_1'],
  'chrono:startsAt': ['startsAt_1'], 'chrono:status': ['status_1'], 'files:updatedAt': ['updatedAt_-1'],
};

/**
 * The fields a list page of `part` orders by or narrows by equality: every field of `SORTABLE_FIELDS` (the `sort=` of both doors), the
 * collection's type field (`TYPE_FIELD`: `label` on the edges), and `type` and `tags` where the collection carries the list conveniences (the
 * `type` convenience, an exact tag `filter: { tags }`). Derived, never listed: a field added to the sort list gets its index here. The type
 * field comes from the four knowledge collections only, NOT ALL BRAIN COLLECTIONS: `files` has no type field of its own (it gets the `type`
 * convenience's index, which answers nothing at once), and `links` cannot get one (a link's kind IS its two endpoint kinds).
 */
function listOrderFieldsOf(part: keyof typeof SORTABLE_FIELDS): string[] {
  const fields = new Set<string>(SORTABLE_FIELDS[part]);
  const kind = (Object.keys(COLLECTION_SUFFIX) as (keyof typeof COLLECTION_SUFFIX)[]).find(k => COLLECTION_SUFFIX[k] === part);
  if (kind) fields.add(TYPE_FIELD[kind]);
  // The conveniences' exact ones: `type` (a file has none, so on the files it answers nothing at once instead of walking every row to
  // find that) and an exact tag.
  if (convenienceFieldsFor(part)) { fields.add('type'); fields.add('tags'); }
  return [...fields];
}

/**
 * The `{ field, pos, _id }` compound of every list order and equality filter (bundle-29, Q-104). A `sort=` page orders by the field and then
 * by landing order (`toMongoSort`), and an equality filter reads in landing order, so one compound serves both with no in-memory sort: before
 * it every `sort=` page sorted the whole collection, which spilled to disk at 40 000 records with their vectors, and a rare exact tag read
 * the landing order until a page matched. Named by `listOrderIndexName`, which a reader that hints one also reads. Not boot-safe: the build
 * reads the whole collection, so on an existing one it is the background pass's. `report`: until it stands the read sorts in memory, slowly
 * and correctly, and the single-field index it replaces stays.
 */
const LIST_ORDER_INDEXES: readonly SpaceIndex[] = (Object.keys(SORTABLE_FIELDS) as (keyof typeof SORTABLE_FIELDS)[]).flatMap(part =>
  listOrderFieldsOf(part).map((field): SpaceIndex => {
    const replaces = REPLACED_BY_LIST_ORDER[`${part}:${field}`];
    return {
      part, keys: { [field]: 1, pos: 1, _id: 1 }, options: { name: listOrderIndexName(field) }, policy: 'report', bootSafe: false,
      ...(replaces ? { replaces } : {}),
    };
  }));

/**
 * The type statistics' two ends (Q-1050, `spaces/entity-type-stats.ts` `typeEndQuery`): the newest and the last changed entity of one type,
 * each a sorted `find` with `limit(1)` that walks its index from the latest key, where grouping the type took 0.9 to 2.3 s on 200 000 entities
 * (bundle-429). Not boot-safe: the build reads every entity, so on an existing collection it is the background pass's. `report`: until it
 * stands the read sorts the type in memory, slowly and correctly, inside its `maxTimeMS`.
 */
const TYPE_END_INDEXES: readonly SpaceIndex[] = (['createdAt', 'updatedAt'] as const).map((field): SpaceIndex => ({
  part: 'entities', keys: { type: 1, [field]: -1 as const, _id: 1 }, options: { name: `type_stats_${field}` }, policy: 'report', bootSafe: false,
}));

/** An index every builder runs the same way: `throw` and built at every boot. */
const plain = (part: SpacePart, keys: SpaceIndex['keys'], options: SpaceIndexOptions = {}): SpaceIndex =>
  ({ part, keys, options, policy: 'throw', bootSafe: true });

/** The options of an entry declared elsewhere as `{ unique?, sparse? }`, without a key set to `undefined` (which the driver sends). */
const declaredOptions = (o: { unique?: boolean; sparse?: boolean }): SpaceIndexOptions =>
  ({ ...(o.unique ? { unique: true } : {}), ...(o.sparse ? { sparse: true } : {}) });

/** The name of the schema conversion run's `(type field, _id)` index on the four stamped collections: the run's page reads by it. */
export const SCHEMA_CONVERT_INDEX = 'schema_convert_keyset';

/**
 * The TTL sweep's indexes: plain (not `expireAfterSeconds`) indexes over the retention stamps, which only keep the sweep's queries
 * cheap - the sweep deletes through the normal delete path so the deletion tombstones and replicates. Sparse, so a space that sets
 * no retention carries empty ones. `report`: a space without them is swept by a collection scan, which is slow and still correct.
 */
const TTL_INDEXES: readonly SpaceIndex[] = [
  ...TTL_COLLECTIONS.map((part): SpaceIndex => ({
    part, keys: { _expireAt: 1 }, options: { name: 'ttl_expireAt', sparse: true }, policy: 'report', bootSafe: false, sweep: true,
  })),
  // Chrono only: the content-redaction pass has its own sweep query, and without an index it would scan the whole collection
  // every cycle on a space that never uses the feature.
  { part: 'chrono', keys: { _contentExpireAt: 1 }, options: { name: 'ttl_contentExpireAt', sparse: true }, policy: 'report', bootSafe: false, sweep: true },
  // Files only: the flagged-row repair (`stripFlaggedRowsOnce`) and the purge of deleted files' audit records (`flaggedPage`)
  // both ask `deletedAt: { $exists: true }` of every space every cycle. Sparse, so it holds the deleted files' records alone.
  { part: 'files', keys: { deletedAt: 1 }, options: { name: 'ttl_deletedAt', sparse: true }, policy: 'report', bootSafe: false, sweep: true },
  /*
   * The schema stamp (Q-736) on the four record collections, keyed (stamp, type field) since bundle-267: the owed-snapshot gap scan asks the distinct
   * stamps of every space each housekeeping cycle, the version list counts (stamp, type) pairs, and the filter's `older` reads by stamp first. Every one
   * is answered from the keys alone (`spaces/schema-snapshot-carried.ts`). PARTIAL on the stamp's presence, so every row written before 6.6.0
   * (unstamped) costs nothing; built by the sweep like the retention indexes, `report`: a space without it fails its schema-version reads closed
   * (`schema_index_building`) and is never blocked at boot. It replaces the single-key stamp index, whose prefix it serves.
   */
  ...STAMPED_COLLECTIONS.map((part): SpaceIndex => ({
    part, keys: { [SCHEMA_FINGERPRINT_FIELD]: 1, [stampTypeFieldOf(part)]: 1 },
    options: { name: STAMP_INDEX, partialFilterExpression: { [SCHEMA_FINGERPRINT_FIELD]: { ...STAMP_PRESENT } } },
    policy: 'report', bootSafe: false, sweep: true, replaces: [REPLACED_STAMP_INDEX],
  })),
  /*
   * The schema conversion run's page (Q-746, `spaces/schema-convert-run.ts`, `schemaConvertPageSpec`): one type at a time in `_id` order, every
   * copy whose stamp is not the run's fingerprint. `{ type: 1 }` has no `_id` suffix for the keyset, the stamp index is partial on a present stamp
   * (an unstamped copy is exactly what the run must read), and edges had no index led by `label`; so `(type field, _id)` on the four stamped
   * collections, NOT partial. Built by the sweep like the stamp index, `report`: a space without it is read by a slower plan, correct.
   */
  ...STAMPED_COLLECTIONS.map((part): SpaceIndex => ({
    part, keys: { [stampTypeFieldOf(part)]: 1, _id: 1 }, options: { name: SCHEMA_CONVERT_INDEX }, policy: 'report', bootSafe: false, sweep: true,
  })),
  /*
   * The source addresses (Q-967, `rdf/source-address.ts` `holdersOf`): the import, the SPARQL doors and `/ld/?sourceAddress=` ask which records
   * hold an address. Multikey, PARTIAL on the field's presence (only imported records carry it), NOT unique: two peers that each imported a file
   * sync two holders, and a unique index would fail that arrival's write (the readers and writers say so instead). `report`: a space without it
   * answers by a scan, slow and correct.
   */
  ...STAMPED_COLLECTIONS.map((part): SpaceIndex => ({
    part, keys: { sourceAddresses: 1 }, options: { name: 'source_addresses', partialFilterExpression: { sourceAddresses: { $exists: true } } },
    policy: 'report', bootSafe: false, sweep: true,
  })),
];

/** The `(pos, _id)` index of one collection the position stream covers: see the comment where {@link SPACE_INDEXES} spreads it. */
const positionIndexOf = (part: SpacePart): SpaceIndex => ({ part, keys: { pos: 1, _id: 1 }, options: {}, policy: 'report', bootSafe: false });

/**
 * THE declaration of every per-space index, in the order `initSpace` builds them.
 *
 * Each group says the question its indexes answer; the lists declared beside their queries (`SEQ_KEYSET_INDEXES`, `LINK_INDEXES`,
 * `FORK_INDEXES`, `EDGE_GUARD_INDEXES`, the job and file tombstone lists) are read here, never copied.
 */
export const SPACE_INDEXES: readonly SpaceIndex[] = Object.freeze([
  // The seq keyset compounds: the sync pages, the push and the scanners read records in `(seq, _id)` order. Not boot-safe: a
  // compound over a large existing collection is the background pass's, which drops the bare `{ seq: 1 }` once it is confirmed.
  ...SEQ_KEYSET_INDEXES.map((ix): SpaceIndex => ({ part: ix.part, keys: ix.keys, options: {}, policy: 'throw', bootSafe: false, builder: 'keyset' })),
  /*
   * The position compound `(pos, _id)` on every collection the position stream covers (`SEQ_CARRYING`: the record collections and the tombstones),
   * and NOT PARTIAL (bundle-81, design rev 8 §3 step 7). The sync pages read after a position, every Brain list defaults to `LANDING_ORDER` (`pos` then `_id`,
   * descending), the fresh-write scan sorts by `pos` with no `$match`, and the carry looks up `pos: null`. MongoDB uses a PARTIAL index only for a query that
   * names its predicate, and none of these does, so a partial one would be ignored: each read would scan and sort a whole collection, and the fresh-write scan
   * swallows the sort-memory failure and answers `[]`. A non-partial index serves every `pos` sort and range (a row without `pos` indexes as null: last in a
   * descending read, outside every `afterPos` range). Non-unique: the legacy band has ties by nature (relayed rows share seqs), and the keyset takes them.
   * Not boot-safe: a build over a large existing collection reads every row, so it is the background pass's. `report`: a space without it is read by a scan that
   * is slow and correct, said through the shared reporter and tried again; `every-position-read-is-index-served-db` holds every reader to it.
   */
  ...SEQ_CARRYING.map((part): SpaceIndex => positionIndexOf(part)),
  // Every list order and equality filter, `{ field, pos, _id }` (bundle-29): they replaced `{ type: 1 }` on the four record collections (an
  // index every list type filter and `total` read, bundle-17), the edges' `{ label: 1 }`, `{ tags: 1 }`, chrono's `{ startsAt: 1 }` and
  // `{ status: 1 }`, and the files' `{ updatedAt: -1 }`; each serves what the single-field index served through its prefix.
  ...LIST_ORDER_INDEXES,
  // The fork caps' indexes (`sync/upsert-plan.ts`), on the collection of EVERY family that forks. The facts one is as old as fact forks and is built at every
  // boot, as it was; the others are new on collections that may be large, so on an existing one they are the background pass's (built at init on a new one).
  ...FORKING_FAMILIES.flatMap(part => FORK_INDEXES.map((ix): SpaceIndex => ({ ...plain(part, ix.keys, declaredOptions(ix)), bootSafe: part === 'facts' }))),
  plain('entities', { name: 1, type: 1 }),
  ...TYPE_END_INDEXES,
  /*
   * The edges' identity: unique over `(from, to, label, fromKind, toKind)` OVER THE ROWS WHOSE `forkOf` IS NULL OR ABSENT (Q-624: a fork edge shares its subject's
   * five fields and sits outside the slot), the guarantee `edgeIdFor` derives an id from. NOT boot-safe and still `throw`: a new or empty collection is built here by
   * `initSpace` (the swap is free, and a failure is a space with no unique identity, which does not initialise); a collection with edges still on the full index is the
   * owed job's (`spaces/edge-identity-owed.ts`), which keeps the full index until the partial one is confirmed. The reader of the readiness is `edgeIdentityAdmitsForks`.
   *
   * `fromKind` and `toKind` joined the key in M-3: each collection assigns its own UUIDs, so a fact and an entity may hold the same
   * id, and `(X, Y, mentions)` with Y an entity and the same triplet with Y a fact are two relationships with two ids. Safe on an
   * existing collection: an entity endpoint stores nothing (`storedEdgeKind`), Mongo indexes a missing field as null, and every
   * edge written before M-1 keys as `(from, to, label, null, null)`, exactly what a new ordinary edge keys as. `initSpace` drops
   * the three-field index it replaced first (`dropSupersededEdgeIdentityIndex`), or that one would keep refusing the rows this allows.
   *
   * `validFrom` joined the key in Q-879 (two periods of one relationship are two edges, D-84), under the new name `edge_identity_period`: an edge
   * with no period indexes it as null, so every stored edge keys as it did. The periodless partial index (`edge_identity`) is swapped out by the
   * same owed job, which drops it once this one is confirmed (`dropFullEdgeIdentity`).
   */
  EDGE_FROM_ENTRY,
  { part: 'edges', keys: EDGE_IDENTITY_INDEX.keys, options: { ...EDGE_IDENTITY_INDEX.options }, policy: 'throw', bootSafe: false, builder: 'edge-identity' },
  /*
   * The write guard of a strict functional label (`Q-439`), declared with its options in `EDGE_GUARD_INDEXES` and built through
   * `ensureEdgeGuardIndex`, which thins duplicate markers. Not boot-safe: the build reads every edge. `report`: a space whose
   * markers cannot be indexed is a space without a race guard, said and counted, never a space that does not initialise; the
   * planner's count still refuses a second edge under the label. A RESTORED edge arrives without its marker by design (`Q-439`,
   * `sync/arrivals.ts`), so the guard covers a subject once its edge is rewritten; the write-time count refuses meanwhile.
   */
  ...EDGE_GUARD_INDEXES.map((ix): SpaceIndex => ({ part: 'edges', keys: ix.keys, options: ix.options, policy: 'report', bootSafe: false, builder: 'guard', guard: ix.field })),
  // `{ from: 1 }` above serves `from` and leaves `to` unindexed: "which entities does the graph touch" scanned
  // the inbound half. Completeness' unlinked-entity join asks it per entity; traversal per hop.
  plain('edges', { to: 1 }),
  /*
   * Link records (`M-2`). The unique index is the deduplication: a link is `(from, fromKind, to, toKind)` and nothing else, so two
   * peers that notice the same connection wrote the same fact, and the second write is a duplicate rather than a fork. Both
   * directions are indexed because both are asked: what does this record concern, and what concerns this entity (the backlink scan
   * that blocks a delete). A space whose links collection came from the 4.x conversion's first insert had none of them, which is
   * why the background pass builds them too.
   */
  ...LINK_INDEXES.map(ix => plain('links', ix.keys, declaredOptions(ix))),
  plain('conflicts', { detectedAt: -1 }),
  // The boot fold's read of one key's records (`sync/conflict-fold.ts`): by original path and peer.
  plain('conflicts', { originalPath: 1, peerInstanceId: 1 }),
  // The linkage check's adoption read: the violations of the documents of one accepted page, by `docId` (`sync/linkage-check.ts` `oldRecordsOf`, inside the check's write bound).
  plain('linkViolations', { docId: 1 }),
  // The list query: equality on `status`, sorted by score then recency.
  plain('dupeCandidates', { status: 1, score: -1, detectedAt: -1 }),
  // The Review list's query exactly (`.sort({ confidence: -1, detectedAt: -1 })` under a status filter), and the type filter of
  // the Review tab, which the per-type wipe deletes by.
  plain('contradictionCandidates', { status: 1, confidence: -1, detectedAt: -1 }),
  plain('contradictionCandidates', { type: 1 }),
  // Chunk records point at their file through `parentFileId`: the chunk-grouping reads and completeness' "was this file chunked".
  plain('files', { parentFileId: 1 }),
  // The face gallery reads the LABELLED faces' ids (Q-102, `gallerySearch`). Partial: the few labelled faces and nothing else.
  plain('files', { faceEntityId: 1 }, { partialFilterExpression: { faceEntityId: { $exists: true } } }),
  // The media and embed job queues, polled every second per space: declared beside the queries they serve.
  ...MEDIA_JOB_INDEXES.map(keys => plain('mediaJobs', keys)),
  ...EMBED_JOB_INDEXES.map(keys => plain('embedJobs', keys)),
  // The embed-job listing's order (bundle-29). `report`: without it the listing sorts in memory, slowly and correctly.
  { part: 'embedJobs', keys: EMBED_JOB_LIST_INDEX, options: {}, policy: 'report', bootSafe: false },
  // The file tombstones' settle, move-marker, per-path and paged questions (bundle-30 I16, bundle-51), declared in `files/tombstones.ts`.
  ...FILE_TOMBSTONE_INDEXES.map((ix): SpaceIndex => ({
    ...plain(FILE_TOMBSTONE_PART, ix.keys, ix.options), ...('replaces' in ix ? { replaces: ix.replaces } : {}),
  })),
  /*
   * The lexical half of hybrid search (`brain/lexical-search.ts`), on `matchedText` ONLY: the exact pre-embedding string, so the
   * lexical channel reads precisely the text the vector channel embedded. MongoDB allows ONE text index per collection, so this
   * field choice is load-bearing. Best effort: a collection may carry a differently-shaped text index from a later release, and
   * retrieval degrades to vector-only on its own while it is absent.
   */
  ...VECTOR_INDEXED_COLLECTIONS.map((part): SpaceIndex => ({
    part, keys: { matchedText: 'text' }, options: { name: 'lexical_text' }, policy: 'best-effort', bootSafe: true,
    withoutIt: 'hybrid search falls back to vector-only for it',
  })),
  ...TTL_INDEXES,
]);

/**
 * The indexes the carry and the repair of a space's positions READ through: the `(seq, _id)` keyset compounds that chunk them, and the `(pos, _id)`
 * compounds that find rows without a position and serve every position read (`sync/positions-owed.ts`: built before any row is touched, retried by the
 * owed job every tick while one is missing).
 */
export const POSITION_WORK_INDEXES: readonly SpaceIndex[] = SPACE_INDEXES.filter(ix => ix.builder === 'keyset' || 'pos' in ix.keys);

/**
 * The triple index's own indexes (bundle-273, Q-764, `rdf/triple-index/store.ts`): the dictionary's unique key and the two statement orders
 * beside the `{s,p,o}` `_id`. Not part of {@link SPACE_INDEXES}: a space with RDF off has no index collection, so `initSpace`, the
 * background pass and a restore build none of them. A rebuild builds them when it swaps an index in (`rdf/triple-index/rebuild.ts`), and a
 * restore drops the index whole.
 */
export const TRIPLE_INDEX_INDEXES: readonly SpaceIndex[] = Object.freeze<SpaceIndex[]>([
  { part: 'rdfTerms', keys: { k: 1 }, options: { name: 'k_unique', unique: true }, policy: 'throw' },
  { part: 'rdfQuads', keys: { p: 1, o: 1, s: 1 }, options: { name: 'p_o_s' }, policy: 'throw' },
  { part: 'rdfQuads', keys: { o: 1, s: 1, p: 1 }, options: { name: 'o_s_p' }, policy: 'throw' },
  // The write journal (`rdf/triple-index/journal.ts`): the follower asks for a `*` row and for the rows it may clear (done, or older than a
  // bound) on every run, and a rebuild marks rows as its own. Without these every run scans a collection that grows with the writes.
  { part: 'rdfDirty', keys: { key: 1 }, options: { name: 'key_1' }, policy: 'throw' },
  { part: 'rdfDirty', keys: { done: 1, at: 1 }, options: { name: 'done_1_at_1' }, policy: 'throw' },
  { part: 'rdfDirty', keys: { at: 1 }, options: { name: 'at_1' }, policy: 'throw' },
]);

/** The TTL sweep's part of {@link SPACE_INDEXES}. */
export const SWEEP_INDEXES: readonly SpaceIndex[] = SPACE_INDEXES.filter(ix => ix.sweep === true);

/** The step a failed build is said under where no walk is above it (`initSpace`, a retention change). */
export const SPACE_INDEX_STEP = declareStep('Space indexes');

/** The name the store gives the index: `options.name`, or `<field>_<dir>` joined by `_`. */
export const spaceIndexName = (ix: SpaceIndex): string => ix.options.name ?? Object.entries(ix.keys).map(([k, v]) => `${k}_${v}`).join('_');

/** The words that name one index in a line, a unit or an error: `index <name> on <collection suffix>`. */
export const spaceIndexUnit = (ix: SpaceIndex): string => `index ${spaceIndexName(ix)} on ${SPACE_COLLECTIONS[ix.part]}`;

/**
 * Build the declared index `ix` on `ix.part`'s collection of `spaceId`, or on `copy`, a collection that is swapped in for it later: the triple index's rebuild writes its dictionary into a collection of its own and builds the unique key there before
 * the first page (`rdf/triple-index/rebuild.ts`, review finding F3). Idempotent.
 */
export async function buildDeclaredIndexOn(spaceId: string, ix: SpaceIndex, copy?: string): Promise<void> {
  const collName = copy ?? spaceCollection(spaceId, ix.part);
  await col(collName).createIndex({ ...ix.keys }, { ...ix.options });
}

/** The config as it stands, for {@link renameTakesAway}: null before it is loaded, when no rename can be known. */
const configNow = (): Config | null => (isConfigLoaded() ? getConfig() : null);

/**
 * Build one declared index on one space. Idempotent: an index already there is a no-op. Throws what the build threw; the policy is
 * the caller's to apply. Answers what a keyset build did (for the background pass's line), nothing for the others. A space that a rename is taking away
 * gets no index: the build would create the collection that has moved ({@link renameTakesAway}).
 */
export async function buildSpaceIndex(
  spaceId: string, ix: SpaceIndex, hooks: { onKeysetBuild?: () => void } = {},
): Promise<KeysetBuild | undefined> {
  if (renameTakesAway(configNow(), spaceId)) return undefined;
  if (ix.builder === 'keyset') return buildKeysetIndex(spaceId, { part: ix.part, keys: ix.keys as Readonly<Record<string, 1>> }, { onBuild: hooks.onKeysetBuild });
  if (ix.builder === 'guard') { await ensureEdgeGuardIndex(spaceId, ix.guard); return undefined; }
  if (ix.builder === 'edge-identity') { await buildEdgeIdentityIndex(spaceId); return undefined; }
  const collName = spaceCollection(spaceId, ix.part);
  await buildDeclaredIndexOn(spaceId, ix);
  // The indexes `ix` replaces ({@link SpaceIndex.replaces}) go only once `ix` is confirmed listed (`dropReplacedOnceListed`).
  if (ix.replaces?.length) await dropReplacedOnceListed(collName, [spaceIndexName(ix)], ix.replaces);
  return undefined;
}

/**
 * The edge identity swap as the owed job and the build run it: `{ from: 1 }` first (declared above, built by the one builder), then the three steps
 * (`ensurePartialEdgeIdentity`). Idempotent; a swap that stopped anywhere is finished by running it again. `false`: a rename is taking the space away, and
 * nothing was built ({@link renameTakesAway}); asked again before the second step, since the first can run for as long as the collection is large.
 */
export async function swapEdgeIdentity(spaceId: string): Promise<boolean> {
  if (renameTakesAway(configNow(), spaceId)) return false;
  await buildSpaceIndex(spaceId, EDGE_FROM_ENTRY);
  if (renameTakesAway(configNow(), spaceId)) return false;
  await ensurePartialEdgeIdentity(spaceId);
  return true;
}

/**
 * What a BUILD of the edge identity does (the declaration's builder), by what the collection holds:
 *  - no edge at all: the swap, which is free (the full index, on an existing empty collection, is dropped only once `{ from: 1 }` stands: the owed job's otherwise);
 *  - edges, and a unique identity index of either kind standing: nothing - the full one is swapped by the owed job (the background pass never does it), and the
 *    partial one is done;
 *  - edges and neither standing: the partial index, which throws over duplicates (a restore's check must say so).
 */
async function buildEdgeIdentityIndex(spaceId: string): Promise<void> {
  if (await edgesHoldNoRow(spaceId)) {
    await buildPartialEdgeIdentity(spaceId);
    await confirmPartialEdgeIdentity(spaceId);
    // A full index on an EMPTY existing collection goes only once `{ from: 1 }` stands. `{ from: 1 }` is a `report` index, so a refused build of it must not stop the
    // space initialising (this one is `throw`): uniqueness holds with both standing, and the owed job drops the full index once `{ from: 1 }` is there.
    const s = await edgeIdentityState(spaceId);
    if (!s.full || s.from) await dropFullEdgeIdentity(spaceId);
    return;
  }
  if (!(await someEdgeIdentityStands(spaceId))) await buildPartialEdgeIdentity(spaceId);
}

/** A failed build of an index whose policy is `throw`, naming the index and the space; the store's error is its `cause`. */
export class SpaceIndexNotBuilt extends Error {
  constructor(spaceId: string, ix: SpaceIndex, cause: unknown) {
    super(`${spaceIndexUnit(ix)} of space '${peerText(spaceId)}' was not built: ${peerText(cause)}`, { cause });
    this.name = 'SpaceIndexNotBuilt';
  }
}

/** What one build came to. */
export interface SpaceIndexOutcome {
  readonly index: SpaceIndex;
  readonly status: 'built' | 'failed' | 'skipped';
}

/**
 * `initSpace`'s run of the declaration: every boot-safe index, and every other one on a collection `isNew` says was created now
 * (it is empty, so the build is free). In declaration order; each failure is handled by its index's policy - `throw` stops the run
 * with {@link SpaceIndexNotBuilt}, `report` is said through the shared reporter and the run goes on, `best-effort` is a warning and
 * the run goes on.
 */
export async function buildSpaceIndexesAtInit(spaceId: string, isNew: (part: SpacePart) => boolean): Promise<SpaceIndexOutcome[]> {
  const outcomes: SpaceIndexOutcome[] = [];
  for (const ix of SPACE_INDEXES) {
    if (ix.bootSafe !== true && !isNew(ix.part)) { outcomes.push({ index: ix, status: 'skipped' }); continue; }
    try {
      await buildSpaceIndex(spaceId, ix);
      outcomes.push({ index: ix, status: 'built' });
    } catch (err) {
      if (ix.policy === 'throw') throw new SpaceIndexNotBuilt(spaceId, ix, err);
      if (ix.policy === 'report') reportSpaceFailure(SPACE_INDEX_STEP, spaceId, err, { unit: spaceIndexUnit(ix), when: 'next index pass' });
      else bestEffortMissing(spaceId, ix, err);
      outcomes.push({ index: ix, status: 'failed' });
      continue;
    }
    if (ix.policy === 'best-effort') bestEffortStands(spaceId, ix);
  }
  return outcomes;
}

/** The best-effort indexes said missing, by space and index: said once while missing, and again after one stood and went. */
const bestEffortSaid = warnOnce<string>();
const bestEffortKey = (spaceId: string, ix: SpaceIndex): string => `${spaceId}\u0000${ix.part}\u0000${spaceIndexName(ix)}`;

/**
 * Say a `best-effort` index that was not built: a warning naming the space and the index and what the space does without it, once
 * while it stays missing. Never a space failure, wherever it is built (`initSpace` or the background pass): the space works without
 * it, so a counted failure at every boot would be an alarm about a decision. A store that stopped answering is not the index's
 * failure: it is RETHROWN (`storeIsNotAnswering`), so the caller - inside a walk, the walk's verdict - hears it.
 */
function bestEffortMissing(spaceId: string, ix: SpaceIndex, err: unknown): void {
  // The store not answering is not the index's failure: it goes to the caller (inside a walk, the walk's verdict), whatever comes
  // after this index in the declaration, and it does not use up the warning a real refusal of the index needs.
  if (storeIsNotAnswering(err)) throw err;
  bestEffortSaid(bestEffortKey(spaceId, ix), () => log.warn(`Space '${peerText(spaceId)}': ${peerText(spaceIndexUnit(ix))} not built`
    + `${ix.withoutIt ? ` - ${peerText(ix.withoutIt)}` : ''} (${peerText(err)})`));
}

/**
 * Forget what this module said about a space: its best-effort warnings. Called when the space is deleted (`commitSpaceDeletion`), so
 * a deleted space keeps no slot, and a space created again under its id is warned about afresh.
 */
export function forgetSpaceIndexWarnings(spaceId: string): void {
  for (const ix of SPACE_INDEXES) if (ix.policy === 'best-effort') bestEffortSaid.forget(bestEffortKey(spaceId, ix));
}

/** A best-effort index stood: the next time it is missing is news. */
function bestEffortStands(spaceId: string, ix: SpaceIndex): void {
  bestEffortSaid.forget(bestEffortKey(spaceId, ix));
}

/**
 * Build `indexes` on one space, each its own unit (`eachUnitOfSpace`): a failure is said with the index named and the rest are
 * built; a store that stopped answering ends the run. Inside a walk of this space it is the walk's unit loop and step. A
 * `best-effort` index that is not built is not a unit failure: it is said once as a warning ({@link bestEffortMissing}). For a space a rename is taking
 * away nothing is built and nothing failed ({@link renameTakesAway}).
 */
export async function buildSpaceIndexUnits(
  spaceId: string, indexes: readonly SpaceIndex[], hooks: { onBuilt?: (ix: SpaceIndex, keyset: KeysetBuild | undefined) => void; onKeysetBuild?: () => void } = {},
): Promise<{ failed: { unit: string; reason: string }[] }> {
  if (renameTakesAway(configNow(), spaceId)) return { failed: [] };
  return eachUnitOfSpace(spaceId, SPACE_INDEX_STEP, indexes, async (ix) => {
    let keyset: KeysetBuild | undefined;
    try {
      keyset = await buildSpaceIndex(spaceId, ix, { ...(hooks.onKeysetBuild ? { onKeysetBuild: hooks.onKeysetBuild } : {}) });
    } catch (err) {
      if (ix.policy !== 'best-effort') throw err;
      bestEffortMissing(spaceId, ix, err);
      return;
    }
    if (ix.policy === 'best-effort') bestEffortStands(spaceId, ix);
    hooks.onBuilt?.(ix, keyset);
  }, spaceIndexUnit);
}

/**
 * The TTL sweep's indexes on one space ({@link SWEEP_INDEXES}) that are not there now, each built as its own unit; answers which
 * did not build. Run by the sweep at every tick and by a retention change.
 *
 * It LOOKS before it builds - one `listIndexes` per collection the sweep indexes, and only a missing index is built - so it is cheap
 * enough to ask every tick of every space, and nothing remembers that a space "had" them. A remembered answer is what this
 * prevents: a restore drops and creates every collection of a space that stays configured, and when its sweep builds then fail
 * (policy `report`, so the restore completes) a space remembered as indexed was never looked at again until the next boot.
 */
export async function ensureTtlIndexes(spaceId: string): Promise<{ failed: { unit: string; reason: string }[] }> {
  const present = new Map<SpacePart, readonly string[]>();
  for (const part of new Set(SWEEP_INDEXES.map(ix => ix.part))) present.set(part, await indexNamesWithinBound(spaceCollection(spaceId, part)));
  // Missing, or standing beside an index it replaces that is still listed: the build is then a no-op and the drop finishes the retire.
  const missing = SWEEP_INDEXES.filter(ix => {
    const listed = present.get(ix.part) ?? [];
    return !listed.includes(spaceIndexName(ix)) || (ix.replaces ?? []).some(name => listed.includes(name));
  });
  if (missing.length === 0) return { failed: [] };
  return buildSpaceIndexUnits(spaceId, missing);
}

/**
 * The names of a collection's indexes, waited for at most one operation's figure: the enclosing bound's (`boundOperationMs`, a
 * walk's per-operation figure) or the housekeeping one. A wait that ends is a {@link StoreTimeout}, so a walk judges it like any
 * operation that ran past its bound (the space times out; the store is pinged before the walk is stopped).
 *
 * Why it is bounded when the index calls are not (`db/write-bound.ts`): a listing is metadata, whatever the size of the collection,
 * so one figure is right for it - and the sweep lists every space's indexes at every tick, so one space whose listing hangs held the
 * tick and, through the job's single flight, every later one: retention stopped for every space. The builds stay unbounded.
 */
async function indexNamesWithinBound(collName: string): Promise<string[]> {
  const ms = boundOperationMs() ?? housekeepingOpMs();
  const what = `listing the indexes of ${collName}`;
  try {
    return await withinTimeBound(indexNamesOf(collName), ms, what);
  } catch (err) {
    if (isTimeBoundEnded(err)) throw new StoreTimeout(what, { cause: err });
    throw err;
  }
}

/**
 * The restore's check that every declared UNIQUE index stands on the restored space, before its hold lifts: each is built again
 * (idempotent), and every one that does not stand is named in ONE plain error - not an input failure, so the act stays owed and
 * is tried again, and the space stays held. A unique index is what refuses duplicates; a space restored without one would take
 * them from the first write after the hold.
 */
export async function assertUniqueIndexesStand(spaceId: string): Promise<void> {
  const failed: string[] = [];
  for (const ix of SPACE_INDEXES) {
    if (ix.options.unique !== true) continue;
    try { await buildSpaceIndex(spaceId, ix); }
    catch (err) { failed.push(`${spaceIndexUnit(ix)} (${peerText(err)})`); }
  }
  if (failed.length > 0) {
    throw new Error(`the unique index(es) of space '${peerText(spaceId)}' did not stand after the restore, so its hold is kept and the restore is tried again: ${failed.join('; ')}`);
  }
}
