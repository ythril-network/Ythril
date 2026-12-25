/**
 * Shared space helpers — the leaf module of the spaces package.
 *
 * Split out of spaces.ts (A17.7 step 2). What lives here is dictated by the call graph, not taste:
 * `repairStaleSpaceIds` (initSpace AND moveSpaceData) and `pendingOpConflictMessage` (removeSpace
 * AND renameSpace) are each needed by both halves, so they cannot live in either. This module
 * imports no sibling — keep it that way or the package gains a cycle.
 */
import type { Collection } from 'mongodb';
import { v4 as uuidv4 } from 'uuid';
import { getDb } from '../db/mongo.js';
import { log, peerText } from '../util/log.js';
import { classifyReadFailure } from '../brain/store-failure.js';
import type { PendingSpaceOp } from '../config/types.js';

// The per-type schema files (`schemas/<space>_<kind>_<type>.json`) this module once wrote after every meta write are retired (Q-735): each
// schema version is kept privately, `schema-snapshot-store.ts`, while a record here carries it, or while it is current, a layer, or linked by a
// kept version, and the files 6.5 left are removed by `files/retired-schema-file-sweep.ts`.

/**
 * Per-space collections `initSpace` creates and indexes.
 *
 * **Add new per-space collections here when you add them.** Omission is silent: the collection still works
 * (Mongo creates it lazily on first insert) but is never explicitly created and never indexed.
 * `contradiction_candidates` shipped that way — no indexes at all, while the Review list filtered and
 * sorted over it — and `file_tombstones` had the same hole before it (see `repairStaleSpaceIds` below).
 */
export const SPACE_COLLECTIONS = ['facts', 'entities', 'edges', 'chrono', 'links', 'tombstones', 'conflicts', 'files', 'dupe_candidates', 'contradiction_candidates'] as const;

// ── Embedding model mismatch tracking ──────────────────────────────────────
const _reindexNeeded = new Set<string>();

/** Returns true if the space has stored embeddings from a different model */
export function needsReindex(spaceId: string): boolean {
  return _reindexNeeded.has(spaceId);
}

/** Clear the reindex flag after a successful reindex */
export function clearReindexFlag(spaceId: string): void {
  _reindexNeeded.delete(spaceId);
}

/**
 * Flag/unflag a space as having embeddings from a different model than the config specifies.
 * Set by initSpace's embedding-model check (lifecycle.ts). Exported as a setter so `_reindexNeeded`
 * stays private to this module — sharing the mutable Set across modules invites writes from anywhere.
 */
export function setReindexNeeded(spaceId: string, needed: boolean): void {
  if (needed) _reindexNeeded.add(spaceId);
  else _reindexNeeded.delete(spaceId);
}

/** Create all required MongoDB collections and indexes for a space.
 *  With `waitForVectorReady: false` the (slow) $vectorSearch indexes are created but
 *  the READY poll is skipped, so the call returns in ~seconds — used by createSpace so
 *  the API can respond immediately (B1). Defaults to waiting (boot / reload paths). */
/**
 * Repair documents whose `spaceId` field disagrees with the collection they live in.
 *
 * Collections are already per-space (`{spaceId}_entities`), so the `spaceId` field inside
 * each document is redundant — but the read paths filter on it (`listEntities`,
 * `findEntityByName`, the edge-dedup lookup, the cascade deletes). If the field goes stale,
 * the data is still counted (counts read the collection) but becomes INVISIBLE to every
 * list and lookup — and worse, `findEntityByName` stops matching, so `saveFact` starts
 * creating duplicate entities instead of linking to the existing one.
 *
 * Two paths used to leave it stale:
 *   1. renaming a space — `moveSpaceData` renamed the collections but never rewrote the
 *      field, so every document kept the OLD space id;
 *   2. syncing with `spaceMap` aliasing — pulled documents were written into the local
 *      collection while keeping the REMOTE space id.
 *
 * Both are fixed at the source, but existing databases are already affected, so this runs
 * on every `initSpace` (boot). A document living in `{spaceId}_*` belongs to `spaceId` by
 * definition, which makes this safe and idempotent: it only touches documents that
 * disagree, and there is nothing it could wrongly "fix".
 */
export async function repairStaleSpaceIds(spaceId: string): Promise<number> {
  /**
   * What the log says of a failure the repair swallows. A failure on the STORE's side is said as that and nothing of the
   * driver's text (hosts, addresses, the store's own sentence): the repair carries on, so it is not the failure's last
   * word — a rename whose later step rethrows the same failure had it logged twice, once here and once by the door that
   * answers it, and the door's line is the one place the text belongs (bundle-53 G7). Anything else keeps its text.
   */
  const swallowed = (err: unknown): string => {
    const f = classifyReadFailure(err);
    if (f.status < 500) return peerText(err);
    return `a store failure${f.code !== undefined ? ` (code ${f.code}${f.codeName ? ` ${peerText(f.codeName)}` : ''})` : ''}; the repair is idempotent and runs again on the next boot or rename`;
  };
  const { repaired, failures } = await repairStaleSpaceIdsReporting(spaceId);
  // Never let a repair failure block startup — the space is still usable.
  for (const { what, err } of failures) log.warn(`Stale-spaceId repair: ${peerText(what)}: ${swallowed(err)}`);
  return repaired;
}

/**
 * The repair of `repairStaleSpaceIds`, with its failures handed back instead of swallowed: how many documents it rewrote, and each
 * step that failed (`what` names it, `err` is the error as thrown). Nothing is logged for a failure here; the caller says it.
 * It sets `spaceId` on the documents of the collections under `inCollectionsOf` (default: `spaceId` itself) to `spaceId`; a rename
 * that moves back asks for the other pair, while the collections still stand under the new name. `only` narrows it to the collections of
 * that name (an empty list: none): a rename moves back the documents of the collections IT moved and no others, so a collection that
 * stood under the new name before it, with documents of its own, is not rewritten either way.
 *
 * The caller that must not go on past a failure is the space rename: one that committed over a repair that failed left the
 * documents of a space under its new name carrying the old name, invisible to every list, with no error anywhere (Q-978). The boot
 * path (`repairStaleSpaceIds`) swallows, as it always did.
 */
export async function repairStaleSpaceIdsReporting(
  spaceId: string, inCollectionsOf: string = spaceId, only?: readonly string[],
  /**
   * `quiet`: the count is returned and not warned of. A rename gives the documents it moved the new id, and the move back of a refused one gives them
   * the old id again; nothing was left stale by anything else, so a "repaired a stale spaceId" line there would tell the operator of damage that is not there (Q-978).
   */
  opts: { quiet?: boolean } = {},
): Promise<{ repaired: number; failures: Array<{ what: string; err: unknown }> }> {
  const db = getDb();
  const failures: Array<{ what: string; err: unknown }> = [];
  const prefix = `${inCollectionsOf}_`;

  // Discover the space's collections rather than iterating a hardcoded list.
  //
  // The original repair walked SPACE_COLLECTIONS, which covers only the 8 collections
  // initSpace creates — and so it MISSED `{spaceId}_file_tombstones`, whose readers DO
  // filter on the spaceId field (api/sync.ts, sync/engine.ts). After a rename, every
  // pre-rename file deletion became invisible to sync, and peers that still held the file
  // pushed it straight back: deleted files resurrected. Scanning by prefix fixes that and
  // means any per-space collection added in future is covered automatically — the hardcoded
  // list was itself the bug.
  let collections: string[];
  try {
    // Prefix match with no boundary check — safe only because a space id cannot contain an underscore
    // (validated `^[a-z0-9-]+$`), so `_` separates unambiguously. See space-id-prefix-safety.test.js.
    collections = (await db.listCollections().toArray())
      .map(c => c.name)
      .filter(n => n.startsWith(prefix) && (only === undefined || only.includes(n)));
  } catch (err) {
    failures.push({ what: `could not list collections for '${peerText(inCollectionsOf)}'`, err });
    return { repaired: 0, failures };
  }

  let repaired = 0;
  for (const name of collections) {
    try {
      // `$exists: true` is load-bearing: only rewrite a spaceId that is present but WRONG.
      // Some per-space collections legitimately carry no spaceId field at all — notably
      // `{spaceId}_file_hashes` (the manifest hash cache, keyed by path, one document per
      // file). A bare `$ne` also matches missing fields, so without this guard the repair
      // would ADD a spaceId to every cached file hash on every boot: pointless writes,
      // potentially hundreds of thousands of them on a file-heavy space.
      const res = await db.collection(name).updateMany(
        { spaceId: { $exists: true, $ne: spaceId } },
        { $set: { spaceId } },
      );
      repaired += res.modifiedCount ?? 0;
    } catch (err) {
      failures.push({ what: `failed for ${peerText(name)}`, err });
    }
  }

  if (repaired > 0 && !opts.quiet) {
    log.warn(
      `Space '${peerText(spaceId)}': repaired ${repaired} document(s) carrying a stale spaceId ` +
      `(left behind by a space rename, a cross-space import, or an aliased sync). They were ` +
      `present but invisible to list/lookup queries; they are now visible again.`,
    );
  }
  return { repaired, failures };
}

/**
 * P10 migration helper: drop any regular index on a per-space collection whose leading key is
 * `spaceId`. These collections are already per-space, so a leading `spaceId` key has zero
 * selectivity; the de-prefixed indexes created in `initSpace` replace them. Idempotent — once the
 * legacy indexes are gone this finds nothing and returns immediately. Never drops `_id_`, and never
 * touches an index that does not lead with `spaceId` (so the new de-prefixed indexes are safe).
 */
export async function dropLegacyPrefixedIndexes(coll: Collection): Promise<void> {
  let indexes: Array<{ name?: string; key?: Record<string, unknown> }>;
  try {
    indexes = await coll.listIndexes().toArray();
  } catch {
    return; // collection may not exist yet — createIndex will build the new shape
  }
  for (const idx of indexes) {
    if (!idx.name || idx.name === '_id_') continue;
    if (Object.keys(idx.key ?? {})[0] === 'spaceId') {
      try {
        await coll.dropIndex(idx.name);
      } catch (err) {
        log.warn(`P10: could not drop legacy index ${peerText(idx.name)} on ${peerText(coll.collectionName)}: ${peerText(err)}`);
      }
    }
  }
}

/**
 * Drop the edges unique index that `(from, to, label)` alone used to be — superseded in M-3.
 *
 * ## Why a widened `createIndex` is not enough on its own
 *
 * `createIndex` with a new key spec creates an ADDITIONAL index. The old one keeps its name, keeps its unique
 * constraint, and keeps refusing exactly the rows the widened key exists to allow: an edge whose endpoints
 * differ from another's only in KIND has a free `_id` and is rejected on `(from, to, label)`. On a fresh space
 * nothing is wrong; on every space that already exists, the capability is unreachable — which is the shape of
 * defect that ships looking tested.
 *
 * ## Why a boot-time migration is allowed here
 *
 * The standing rule is that migrations over SYNCED DATA must be lazy and self-healing, because a rewrite of
 * replicated documents ships a whole space to every peer as changes. An index is not data: it is local state,
 * rebuilt from the documents, and never replicated. So it is exactly the case the rule exempts.
 *
 * ## Matched on the KEY, not the name
 *
 * Mongo names an index from its keys, so the old one is almost certainly `from_1_to_1_label_1` — but a name is
 * a derived string and an index created by hand may carry any name at all. Matching the key SHAPE finds it
 * either way, and cannot match the five-field replacement, whose shape is different.
 */
export async function dropSupersededEdgeIdentityIndex(coll: Collection): Promise<void> {
  let indexes: Array<{ name?: string; key?: Record<string, unknown>; unique?: boolean }>;
  try {
    indexes = await coll.listIndexes().toArray();
  } catch {
    return; // the collection may not exist yet — createIndex will build the new shape
  }
  for (const idx of indexes) {
    if (!idx.name || idx.name === '_id_') continue;
    const keys = Object.keys(idx.key ?? {});
    if (keys.length === 3 && keys[0] === 'from' && keys[1] === 'to' && keys[2] === 'label') {
      try {
        await coll.dropIndex(idx.name);
        log.info(`M-3: dropped superseded edge identity index ${peerText(idx.name)} on ${peerText(coll.collectionName)}`);
      } catch (err) {
        log.warn(`M-3: could not drop superseded index ${peerText(idx.name)} on ${peerText(coll.collectionName)}: ${peerText(err)}`);
      }
    }
  }
}

/** Maximum number of previous meta versions kept for history. */
export const META_VERSION_CAP = 20;

// Whether a rename or delete is running in THIS process — so the crash recovery of its `pendingSpaceOp` marker, which also runs
// on the config-reload path, stands aside — is the space-act runner's to answer (`spaceActRunning`, by the marker's own space).

/**
 * The prose limits of a space schema — a space's directive (`meta.purpose`), a type's `description` and a property's. Declared in
 * `@ythril-network/schema` (`schema/src/limits.ts`, with why each is the number it is) and re-exported, so a door here and an app's editor
 * read one number.
 */
export { SPACE_PURPOSE_MAX, SCHEMA_DESCRIPTION_MAX, PROPERTY_DESCRIPTION_MAX } from '@ythril-network/schema';

/** Generate a URL-safe space ID from a label */
export function slugify(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || uuidv4().slice(0, 8);
}

/** Human-readable rejection when a different space op is already mid-flight. */
export function pendingOpConflictMessage(pending: PendingSpaceOp, attempted: string): string {
  const target = pending.type === 'rename' ? `${pending.spaceId} → ${pending.newId}` : pending.spaceId;
  return `Cannot ${attempted}: a ${pending.type} of '${target}' is still pending ` +
    `(started ${pending.startedAt}). It resumes automatically on restart; retry once it clears.`;
}

/**
 * The refusal when a pending op was RESUMED by the op that met it, and still could not complete — with why.
 *
 * The plain message above promised a restart; since the next space operation resumes a pending one itself, a
 * refusal now means the resume was tried and failed, and the reason is what an operator needs to act.
 */
export function pendingOpStillFailingMessage(pending: PendingSpaceOp, attempted: string, reason: string): string {
  const target = pending.type === 'rename' ? `${pending.spaceId} → ${pending.newId}` : pending.spaceId;
  return `Cannot ${attempted}: a ${pending.type} of '${target}' (started ${pending.startedAt}) is still pending, and `
    + `resuming it just now did not complete: ${reason.replace(/\.+$/, '')}. It is tried again by the next space rename or delete, and `
    + 'on restart.';
}
