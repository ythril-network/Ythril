/**
 * The name of one of a space's collections — the question, answered once.
 *
 * ## Why this exists when two maps already name collections
 *
 * `COLLECTION_SUFFIX` and `RECORD_COLLECTION` answer a NARROWER question: *"which collection does this
 * knowledge TYPE live in"*. That is the right question for a type-driven caller, and it is not the question
 * most callers have. A space owns TEN collections that are not a knowledge type — `_tombstones`, `_links`,
 * `_conflicts`, `_dupe_candidates`, `_contradiction_candidates`, `_embed_jobs`, `_file_tombstones`,
 * `_media_jobs`, `_link_violations` and `_file_hashes`. None was in any map, so all ten were spelled out at
 * the call.
 *
 * **The first sweep for this work found only six of them**, because it searched for the suffixes it already
 * knew — the shape this module exists against, arriving inside the work to remove it. A set you enumerate
 * is a set you measure wrong. The gate therefore reads EVERY `${...}_suffix` in the tree and requires each
 * suffix to be either a collection named here or an explicitly classified non-collection, so a sixteenth
 * fails on the day it is written rather than on the day somebody happens to grep for it.
 *
 * So the common question had no home, and 294 call sites answered it with a template string. This is that
 * home. The two type maps stay — they still answer the type question — and `recordCollection` below is the
 * bridge, so a type-keyed caller and a collection-keyed one arrive at the same string. A gate holds every
 * `RECORD_COLLECTION` value to appearing here, which is the check that keeps the two from drifting.
 *
 * ## The guard, which is the whole point and is what a template string drops
 *
 * A collection is `{spaceId}_{suffix}`, and three operations select a space's collections by a bare prefix
 * match on `<spaceId>_`:
 *
 *   `spaces/rename.ts`    MOVES every match
 *   `spaces/lifecycle.ts` DROPS every match
 *   `spaces/_shared.ts`   rewrites a field in every match
 *
 * All three are correct for exactly one reason: a space id is validated `^[a-z0-9-]+$`, so `_` cannot occur
 * inside an id and is an unambiguous separator. The sibling space `work-archive` owns `work-archive_facts`,
 * which does not carry the prefix `work_`.
 *
 * **Relax that charset for any good-sounding reason and deleting the space `work` silently drops
 * `work_archive`'s collections** — another space's data, no confirmation, recoverable only from a backup.
 *
 * A template string cannot check that, and nobody writing one remembers to. So the check lives here, and it
 * THROWS rather than returning a name it cannot vouch for: a helper that hands back a plausible value where
 * it should refuse has moved the bug rather than fixed it.
 *
 * `space-id-prefix-safety.test.js` is the tripwire on the VALIDATION sites, and stays. This is the same rule
 * asserted where the name is BUILT — because a validated id and a trusted id are not the same thing, and the
 * ids reaching these call sites come from a request body, a peer's space map, a config file and a migration.
 *
 * ## One question per module
 *
 * It answers *"what is this space's X collection called"* and nothing else. It does not open the collection
 * — `col()` in `mongo.ts` does that, and folding the two would make every caller of a name depend on a
 * database handle.
 */

/**
 * Every collection a space owns, keyed by what it holds.
 *
 * Keyed by the COLLECTION's own name, not by knowledge type, because that is the question callers have: a
 * tombstone sweep and a dupe scan are not types. `recordCollection` below is the type-keyed door onto the
 * same names, so the two vocabularies meet in one place instead of at every call.
 *
 * Every value of `RECORD_COLLECTION` must appear here, and the gate asserts that rather than this file
 * spreading the map in: spreading would key the record entries by TYPE and the rest by collection, so one
 * object would answer two different questions depending on which key you happened to use.
 */
export const SPACE_COLLECTIONS = {
  facts: 'facts',
  entities: 'entities',
  edges: 'edges',
  chrono: 'chrono',
  files: 'files',
  tombstones: 'tombstones',
  links: 'links',
  conflicts: 'conflicts',
  dupeCandidates: 'dupe_candidates',
  contradictionCandidates: 'contradiction_candidates',
  embedJobs: 'embed_jobs',
  reindexRun: 'reindex_run',
  fileTombstones: 'file_tombstones',
  mediaJobs: 'media_jobs',
  linkViolations: 'link_violations',
  fileHashes: 'file_hashes',
  // The schema versions the space's server keeps, named by fingerprint: each while a record here carries it, or while it is current, a layer, or
  // linked by a kept version. Private, never a brain family (`spaces/schema-snapshot-store.ts`).
  schemaSnapshots: 'schema_snapshots',
  // The schema conversion run (Q-746, `spaces/schema-convert-run.ts`): one document `_id: 'run'`, and the records it could not convert
  // (`brain/schema-convert-items.ts`). Both local, never synced and never hashed; a restore drops them and never loads them.
  schemaConvertRun: 'schema_convert_run',
  schemaConvertItems: 'schema_convert_items',
  // The space's triple index (bundle-273, Q-764, `rdf/triple-index/`): derived from the records, local, never synced, hashed or dumped;
  // a restore drops it and the follower starts it again.
  rdfTerms: 'rdf_terms',
  rdfQuads: 'rdf_quads',
  rdfRecords: 'rdf_records',
  rdfState: 'rdf_state',
  // Its write journal (S2, `rdf/triple-index/journal.ts`): one row per record write the follower does not see by position, cleared by the
  // follower after it read the record again. Local and derived like the rest of the index.
  rdfDirty: 'rdf_dirty',
} as const;

export type SpacePart = keyof typeof SPACE_COLLECTIONS;

/**
 * The collections that hold a space's own working lists: findings, job queues, run rows, a cache. Their writers do not ask the write gate
 * (`every-space-writer-asks-the-write-gate.test.js` names each with its reason and holds this list to it), so one of them can come into being under the old id
 * of a rename that failed part way, after its collection has moved. The repeat of that rename lays the two together (`spaces/lay-working-lists.ts`). The triple index
 * is not among them, although its follower can make it again the same way: two halves of it can not be laid together, so the repeat drops the one under the
 * old id and has the index rebuilt (`spaces/rename.ts`).
 */
export const WORKING_COLLECTIONS: ReadonlySet<string> = new Set([
  SPACE_COLLECTIONS.conflicts, SPACE_COLLECTIONS.dupeCandidates, SPACE_COLLECTIONS.contradictionCandidates, SPACE_COLLECTIONS.embedJobs,
  SPACE_COLLECTIONS.reindexRun, SPACE_COLLECTIONS.mediaJobs, SPACE_COLLECTIONS.linkViolations, SPACE_COLLECTIONS.fileHashes,
  SPACE_COLLECTIONS.schemaConvertRun, SPACE_COLLECTIONS.schemaConvertItems,
]);

/**
 * The space-id charset, written here as well as at the validation sites — deliberately, and it is not a
 * second copy of a rule so much as the second HALF of one.
 *
 * A validation site answers *"may this id be created"*. This answers *"may this id be turned into a
 * collection name"*, and the ids arriving here were not all created through a validation site: they come
 * from a peer's space map, from a config file edited by hand, and from migrations reading what is already
 * stored. `space-id-prefix-safety.test.js` reads both out of the source and holds them to each other.
 */
const SAFE_SPACE_ID = /^[a-z0-9-]+$/;

/**
 * `<spaceId>_<suffix>` — refusing rather than guessing.
 *
 * @throws if the space id could forge the `_` separator, or the part is not one this space owns. Both are
 *   programming errors at the call site, and both produce silent damage if allowed through: the first lets
 *   one space's delete reach another's data, the second builds a collection nothing else reads or writes,
 *   which presents as an empty result rather than as an error.
 */
/**
 * `<spaceId>_<suffix>` parsed back — the inverse of `spaceCollection`, for the observers that are handed a collection
 * NAME and ask whose it is: `null` for a name no space's collection has (an unsafe space id, an unknown suffix). Each
 * caller narrows the suffix to the set it watches. One parser, because two hand copies already differed on whether
 * the space id was checked (bundle-30 I6, C7).
 */
const KNOWN_SUFFIXES: ReadonlySet<string> = new Set(Object.values(SPACE_COLLECTIONS));
export function parseSpaceCollection(name: string): { spaceId: string; suffix: string } | null {
  const cut = name.indexOf('_');
  if (cut <= 0) return null;
  const spaceId = name.slice(0, cut);
  const suffix = name.slice(cut + 1);
  return SAFE_SPACE_ID.test(spaceId) && KNOWN_SUFFIXES.has(suffix) ? { spaceId, suffix } : null;
}

export function spaceCollection(spaceId: string, part: SpacePart): string {
  if (typeof spaceId !== 'string' || !SAFE_SPACE_ID.test(spaceId)) {
    throw new Error(
      `space id ${JSON.stringify(spaceId)} cannot be used to name a collection: it must match `
      + `${SAFE_SPACE_ID.source}. An underscore in particular would make this space's collections carry `
      + "another space's prefix, and a space delete selects by that prefix.",
    );
  }
  const suffix = SPACE_COLLECTIONS[part];
  if (suffix === undefined) {
    throw new Error(
      `'${String(part)}' is not one of a space's collections (${Object.keys(SPACE_COLLECTIONS).join(', ')}). `
      + 'Building the name anyway would address a collection nothing else reads, which answers empty rather '
      + 'than failing.',
    );
  }
  return `${spaceId}_${suffix}`;
}

