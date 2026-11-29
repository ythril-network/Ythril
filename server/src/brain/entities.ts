import { brainWriteSeqTotal } from '../metrics/registry.js';
import { type ContradictionWarning } from './insert-contradictions.js';
import { col, asFilter, asUpdate } from '../db/mongo.js';
import { readRowsById } from '../db/read-by-id.js';
import { writeAtReadVersion } from './write-at-read-version.js';
import { removeRecords } from './record-removal.js';
import { refuseForkEdit } from './forks.js';
import { parseLimit, parseSkip } from '../util/pagination.js';
import { toMongoSort, LANDING_ORDER, type SortSpec } from './list-sort.js';
import { NEVER_RETURNED_PROJECTION, withoutVector, eventEntryOf } from './read-projection.js';
import { applyExpiryToUpdate } from './ttl.js';
import { readMetaForWrite, stampOpIfUnmoved, foldStampOp, carryStamp, foldConvertedAtLanding } from '../spaces/schema-stamp.js';
import { convertedOpOfUpdate, foldConvertedOp, CONVERTED_READ } from './converted-values.js';
import { classifyEntityUpsertAgainst, recordAfterPatch, resultingEntityType, SchemaViolationError, type UpdateValidation } from './write-validation.js';
import { writeFilterFor, writeOutcome } from './write-precondition.js';
import { applyDeleteFields, reflectDeleteFields, setUnlessDeleted, DELETABLE_FIELDS } from './delete-fields.js';
import { mergePropertiesOrKeep, mergeTagsOrKeep } from './merge-fields.js';
import { enqueueEmbedJob, EMBED_PRIORITY } from './embed-queue.js';
import { LINK_CLASSES, assertLinkRecords, linksPointingAt, docsFromCollection, type LinkClass }
  from './link-adjacency.js';
import type { RefKind } from '../config/types-knowledge.js';
import { type SimilarMatch } from './recall.js';
import type { DupeCheckOpts } from './write-options.js';
import { emitWebhookEvent } from '../webhooks/dispatcher.js';
import type { WebhookActor } from '../webhooks/webhook-actor.js';
import { log, peerText } from '../util/log.js';
import type { EntityDoc, EdgeDoc, FileMetaDoc } from '../config/types.js';
import { listReadMaxMs, textContains } from './tag-filter.js';
import { spaceCollection } from '../db/space-collection.js';
import { CHOSEN_VERSION_ROWS } from './chosen-versions.js';
import { edgeEndsAt, endsOfRecord } from './edge-ends-of-record.js';
import { inChunks } from '../util/chunks.js';
import type { ClientSession } from 'mongodb';
import { unstampEdgesOfRetypedEntity } from './retyped-entity-edges.js';
import { planEntity, entityWant, type EntityInput } from './write-plan/plan-entity.js';
import { planAndCommitOne, refuseOversizeRecord } from './write-plan/plan-and-commit.js';
import { admitSpaceWrite, assertSpaceTakesWrites } from '../spaces/space-write-gate.js';

/** An item that references a given entity, and — for an edge — which of its ends does. */
export interface BacklinkEntry {
  type: 'edge' | 'fact' | 'chrono' | 'file' | 'face';
  _id: string;
  /**
   * Which end of the EDGE names the entity, and absent on every other type.
   *
   * Absent rather than guessed: a fact, chrono entry or file HOLDS a reference in a list, so it has no
   * ends, and labelling one `to` would send a caller looking for an edge that does not exist. Set by
   * `entityDeleteBlockers`, which is what the refusal is built from.
   */
  end?: 'from' | 'to' | 'both';
}

/**
 * Strip a deleted person's label from every face record that pointed at them.
 *
 * Face descriptors are not stored in a face collection — they are filemeta records
 * (`{fileId}#face-chunk{N}`) carrying `faceEmbedding` and, once labelled, `faceEntityId`. So deleting
 * the entity used to leave the biometric descriptor on disk still tagged with the identifier that was
 * just erased, and `gallerySearch` kept matching new uploads against it — the dangling label
 * propagated forward instead of decaying.
 *
 * **Unlabel, never delete.** The face record belongs to the *file*, which the operator did not
 * delete; removing it would destroy someone's image metadata as a side effect of deleting a contact.
 * "Delete this person" means we stop claiming to know whose face it is, not that the photo loses its
 * face. An operator who wants the descriptors gone deletes the file — that path already cascades
 * correctly, because `deleteConversionArtifacts` matches on `parentFileId`.
 *
 * Shared by every delete path (single, bulk, TTL sweep) on purpose: this being fixed in one caller
 * only is the exact shape of the original bug.
 *
 * @returns how many face records were unlabelled.
 */
export async function unlabelFacesForEntities(spaceId: string, entityIds: string[]): Promise<number> {
  if (entityIds.length === 0) return 0;
  return unlabelFacesWhere(spaceId, { faceEntityId: { $in: entityIds } });
}

/** Clear every face label in a space — for the bulk wipe, where all entities are gone by definition. */
export async function unlabelAllFaces(spaceId: string, opts: { except?: string } = {}): Promise<number> {
  return unlabelFacesWhere(spaceId, { faceEntityId: { $exists: true } }, opts);
}

/** `except`: the wipe that is unlabelling its own space's faces passes its entry, so only ANOTHER act refuses it. */
async function unlabelFacesWhere(spaceId: string, match: Record<string, unknown>, opts: { except?: string } = {}): Promise<number> {
  assertSpaceTakesWrites(spaceId, 'files', opts);
  const res = await col<FileMetaDoc>(spaceCollection(spaceId, 'files')).updateMany(
    asFilter<FileMetaDoc>(match),
    asUpdate<FileMetaDoc>({ $unset: { faceEntityId: '', faceScore: '' } }),
  );
  const n = res.modifiedCount ?? 0;
  if (n > 0) log.info(`Unlabelled ${n} face record(s) in '${peerText(spaceId)}' after entity deletion`);
  return n;
}

export interface UpsertResult {
  entity: EntityDoc;
  warning?: string;
  /** Near-duplicate entities surfaced by an opt-in insert-time similarity check. */
  similar?: SimilarMatch[];
  /** Near-neighbours that structurally CONTRADICT this entity (same single-valued property, different
   *  value). Advisory — the entity is stored regardless. */
  contradicts?: ContradictionWarning[];
}

/** Derive the text to embed for an entity (name + type + tags + description + properties). */

/**
 * Create or update an entity.
 *
 * Identity semantics (Defect 2 fix):
 *  - If `id` is supplied → look up by `_id`; update the document if found, or insert
 *    a new document with that exact `_id` if not found (upsert by ID).
 *  - If `id` is not supplied → always insert a new document with a freshly generated
 *    UUID v4 as `_id`.  Name is a non-unique searchable label, not a primary key.
 *
 * Callers that need name-based lookup should use `findEntitiesByName`.
 */
export async function upsertEntity(
  spaceId: string,
  name: string,
  type: string,
  tags: string[] = [],
  properties: Record<string, string | number | boolean> = {},
  description?: string,
  id?: string,
  opts?: DupeCheckOpts,
  actor?: WebhookActor,
  ttlDays?: number | null,
  /**
   * Hands the classification back to the caller — the warnings a `warn` space reports in its 201, and the
   * `preExisting`/`introduced` split. It exists so a door never has to run `classifyEntityUpsert` a second
   * time purely for presentation: that would be a second lookup per write, and it is how the rule ended up
   * written in six places to begin with.
   */
  onValidation?: (check: UpdateValidation) => void,
): Promise<UpsertResult> {
  /*
   * The DOOR, and nothing else. Every rule an entity write applies is in `write-plan/plan-entity.ts`, decided
   * against a read set; the write is the commit's. A batch asks for the same plans in bulk (`Q-99` part 3).
   */
  const input: EntityInput = { name, type, tags, properties, description, id, opts, ttlDays, onValidation };
  refuseOversizeRecord({ kind: 'entity', input });
  // Refused before the plan pays for an embedding; the commit asks again per stage, for a write admitted just before an act registers.
  assertSpaceTakesWrites(spaceId, 'entities');
  const done = await planAndCommitOne(spaceId, entityWant(input), view => planEntity(spaceId, input, view));
  const entity = { ...done.plan.result, seq: done.seq } as unknown as EntityDoc;
  if (actor) {
    emitWebhookEvent({ event: done.plan.op === 'insert' ? 'entity.created' : 'entity.updated', spaceId,
      entry: eventEntryOf(entity), ...actor });
  }
  // Advisory only — the entity is stored either way.
  return { entity: withoutVector(entity), warning: done.warning, similar: done.similar, contradicts: done.contradicts };
}

/**
 * Find all entities in a space that match the given name (case-sensitive).
 * Returns an empty array when no match is found.
 * Name is a non-unique label, so multiple results are possible.
 *
 * Never a fork row (Q-624, `CHOSEN_VERSION_ROWS`): this resolves a name to THE entity (edge-by-names, dedupe-on-insert), and an unchosen version of it
 * carries the same name, which would make every name that has one ambiguous.
 */
export async function findEntitiesByName(spaceId: string, name: string): Promise<EntityDoc[]> {
  return col<EntityDoc>(spaceCollection(spaceId, 'entities'))
    .find(asFilter<EntityDoc>({ spaceId, name, ...CHOSEN_VERSION_ROWS }), { projection: NEVER_RETURNED_PROJECTION })
    .toArray() as Promise<EntityDoc[]>;
}

/**
 * Fetch several entities by id in one query.
 *
 * One `$in` beats a lookup per id, and the projection is the shared one, so a caller cannot leak a vector.
 *
 * **It no longer feeds any embedding, and the sentence that used to be here was wrong.** It read: *"the
 * embedded text wants names — an entity's name is what a semantic search actually matches on, so dropping it
 * from the embed text would quietly degrade recall for every linked record."* Measured on a 199-question
 * benchmark, the opposite is true: dropping the names IMPROVED strict evidence recall by 1.5 points (0.8369
 * with them, 0.8528 without). A fact linked to five entities carried five names it does not say.
 *
 * Left in place because a projection-safe batch fetch by id is worth having and re-implementing it badly is
 * the likelier failure — but do not reach for it to build embed text. See `factEmbedText`.
 */
export async function findEntitiesByIds(spaceId: string, ids: readonly string[]): Promise<EntityDoc[]> {
  return readRowsById<EntityDoc>(spaceCollection(spaceId, 'entities'), ids, 'all', { filter: { spaceId } });
}

/** Find an entity by exact ID */
export async function getEntityById(spaceId: string, id: string): Promise<EntityDoc | null> {
  return col<EntityDoc>(spaceCollection(spaceId, 'entities'))
    .findOne(asFilter<EntityDoc>({ _id: id, spaceId }),
      { projection: NEVER_RETURNED_PROJECTION }) as Promise<EntityDoc | null>;
}

/**
 * Update an existing entity by ID. Partial update — only supplied fields are changed. Re-embeds when any
 * content field changes.
 *
 * `ifMatchSeq` is the optimistic-concurrency precondition: the write only lands if the record's `seq` is
 * still that value. `undefined` means no precondition and the write proceeds exactly as it always has.
 * See `writeFilterFor` for why it is enforced in the filter rather than by comparing the read.
 */
export async function updateEntityById(
  spaceId: string,
  id: string,
  updates: { name?: string; type?: string; description?: string; tags?: string[]; properties?: Record<string, string | number | boolean>; suppressEmbeddings?: boolean; superseded?: boolean },
  deleteFieldsPaths?: string[],
  actor?: WebhookActor,
  ttlDays?: number | null,
  ifMatchSeq?: number,
  /** See `upsertEntity`'s: the classification, so a door never re-derives it for presentation. */
  onValidation?: (check: UpdateValidation) => void,
): Promise<EntityDoc | null> {
  // Refused before anything is read; the store write below is admitted and counted again, at the instant it is made.
  assertSpaceTakesWrites(spaceId, 'entities');
  const collection = col<EntityDoc>(spaceCollection(spaceId, 'entities'));
  const existing = await collection.findOne(asFilter<EntityDoc>({ _id: id, spaceId }),
    { projection: NEVER_RETURNED_PROJECTION }) as EntityDoc | null;
  if (!existing) return null;
  // An unresolved version is read-only (Q-624 §8): refused before anything this update prepares, and again where the version is read.
  refuseForkEdit('entity', existing);

  // The version is stamped and the position taken AT the write (`writeAtReadVersion` below), not here (`Q-196`).
  const now = new Date().toISOString();
  const $set: Record<string, unknown> = { updatedAt: now };
  const $unset: Record<string, unknown> = {};

  const newName = updates.name ?? existing.name;
  const newType = resultingEntityType(existing, updates);
  const newDesc = updates.description !== undefined ? updates.description : existing.description;
  let newTags = mergeTagsOrKeep(existing.tags, updates.tags);
  // The meta and the schema stamp in ONE read (Q-736), taken BEFORE the merge (Q-994): the merge stores a language companion in canonical
  // case under the type the record is left with, and the check below judges with the same pair the write lands its stamp from.
  const write = readMetaForWrite(spaceId);
  let newProps = mergePropertiesOrKeep(existing.properties, updates.properties, write.meta?.typeSchemas?.entity?.[newType]) ?? {};

  // Apply deleteFields after merge
  if (deleteFieldsPaths && deleteFieldsPaths.length > 0) {
    const merged: Record<string, unknown> = {
      description: newDesc,
      tags: newTags,
      properties: newProps,
    };
    // Reflect deletions back: the one helper the other writers and the planners share.
    reflectDeleteFields(merged, deleteFieldsPaths, DELETABLE_FIELDS.entity, $set, $unset, write.meta?.typeSchemas?.entity?.[newType]);
    newTags = 'tags' in merged ? merged['tags'] as string[] : [];
    newProps = 'properties' in merged ? merged['properties'] as Record<string, string | number | boolean> : {};
  }

  if (updates.suppressEmbeddings !== undefined) $set['suppressEmbeddings'] = updates.suppressEmbeddings;
  if (updates.superseded !== undefined) $set['superseded'] = updates.superseded;
  if (updates.name !== undefined) $set['name'] = newName;
  if (updates.type !== undefined) $set['type'] = newType;
  // `setUnlessDeleted` rather than a guard on `$unset['x']`: that value is the empty string, so the old test was
  // always true and every whole-field `deleteFields` produced a rejected write. See its doc comment.
  setUnlessDeleted($set, $unset, 'description', newDesc, updates.description !== undefined || !!deleteFieldsPaths);
  setUnlessDeleted($set, $unset, 'tags', newTags, updates.tags !== undefined || !!deleteFieldsPaths);
  setUnlessDeleted($set, $unset, 'properties', newProps, updates.properties !== undefined || !!deleteFieldsPaths);

  /*
   * Validated HERE, once `$set`/`$unset` say what the write does, so the document checked is the document written
   * (`recordAfterPatch`: the stored record with this write applied, never merged a second time).
   *
   * The order matters and is the same one `updateFact` needs: a patch that REMOVES a required property has
   * only broken the record once the deletion is folded in, so validating before this point would check a
   * merged record the caller is not about to store. The new type rather than `existing.type` for the same
   * reason — re-typing re-validates against the NEW type's schema, which is what #1047 fixed at the route and
   * this brings inside.
   */
  const check = classifyEntityUpsertAgainst(write.meta, existing, recordAfterPatch(existing, $set, $unset));
  if (check.blocked) throw new SchemaViolationError(check);
  onValidation?.(check);

  // The re-embed is ENQUEUED after the write, not computed here. See `embedStoredRecord` for why computing
  // it inline was wrong rather than merely slow: the text would come from this function's stale read.

  applyExpiryToUpdate(spaceId, ttlDays, existing._expireAt != null, $set, $unset,
    { collection: 'entity', existing: existing as unknown as Record<string, unknown> }); // F10
  // The converted quantities (Q-992) of the record the check validated, from the same pair, in the same write; restated below when the write lands on a moved row.
  foldConvertedOp(convertedOpOfUpdate(write, 'entity', existing, $set, $unset), $set, $unset);
  // Lost-update detection, identical to `updateFact` and for the same reason: `returnDocument: "before"`
  // hands back the record as it was at WRITE time, so comparing its seq with the one read at the top of this
  // function is exactly the test for another writer landing in the window. Observation only — no write that
  // previously succeeded is now rejected.
  let seq = 0;
  // ONE admitted and counted unit, from its own check (`admitSpaceWrite`).
  const beforeWrite = await admitSpaceWrite(spaceId, 'entities', () => writeAtReadVersion<EntityDoc>(spaceId, 'entities', id, ifMatchSeq, async (at) => {
    seq = at.version;
    // The schema stamp rides `$set`/`$unset`, so the answer below carries it; only when the row it lands on is the one validated (DI-4).
    const stamp = stampOpIfUnmoved(at, existing.seq ?? null, write, check);
    foldStampOp(stamp, $set, $unset);
    // The converted value, likewise, of the row this attempt lands on: a row that moved holds other properties than the ones read above.
    if (!await foldConvertedAtLanding(spaceId, at, existing, write, 'entity',
      () => collection.findOne(asFilter<EntityDoc>(writeFilterFor(id, { readSeq: at.readSeq })), { projection: CONVERTED_READ }), $set, $unset)) return null;
    const updateOp: Record<string, unknown> = { $set: { ...$set, ...at.patch } };
    if (Object.keys($unset).length > 0) updateOp['$unset'] = $unset;
    return collection.findOneAndUpdate(
      asFilter<EntityDoc>(writeFilterFor(id, { readSeq: at.readSeq, ifMatchSeq })),
      asUpdate<EntityDoc>(updateOp),
      { returnDocument: 'before' },
    );
  }, 'entity.update')) as EntityDoc | null;
  brainWriteSeqTotal.labels({
    collection: 'entities',
    outcome: writeOutcome(!!beforeWrite, ifMatchSeq !== undefined, !!beforeWrite && beforeWrite.seq !== existing.seq),
  }).inc();
  // Nothing matched, so nothing was written. Everything below builds the response out of `existing`, which
  // would describe a write that did not happen — a fabricated 200 that predates the precondition and was
  // reachable whenever a record was deleted inside the read-then-write window.
  if (!beforeWrite) return null;
  // The edges that name this entity were judged against its old type (the endpoint rule): a re-type takes their stamp (bundle-265 DI1).
  if (newType !== beforeWrite.type) await unstampEdgesOfRetypedEntity(spaceId, id);

  const result = {
    ...existing,
    name: newName,
    type: newType,
    tags: newTags,
    properties: newProps,
    updatedAt: now,
    seq,
    ...(updates.description !== undefined ? { description: newDesc } : {}),
  } as EntityDoc;
  if ('_expireAt' in $set) result._expireAt = $set['_expireAt'] as Date;
  else if ('_expireAt' in $unset) delete (result as { _expireAt?: unknown })._expireAt;
  carryStamp(result, $set, $unset);

  // Apply deleteFields to the returned doc for consistency
  if (deleteFieldsPaths && deleteFieldsPaths.length > 0) {
    applyDeleteFields(result as unknown as Record<string, unknown>, deleteFieldsPaths);
  }

  // ONE enqueue, unconditionally, for every successful update.
  //
  // It used to be conditional on `excludeFromVectorSearch` being present, because every other path embedded
  // inline. Now that the vector always comes from the queue, the same call covers both jobs: recompute the
  // text from the record as STORED, and honour the exclusion flag in whichever direction it was moved —
  // `embedStoredRecord` unsets the vector when the flag is on and computes one when it is off, so this path
  // still never has to know which way the toggle went.
  await enqueueEmbedJob(spaceId, 'entity', result._id, { priority: EMBED_PRIORITY.write });
  if (actor) emitWebhookEvent({ event: 'entity.updated', spaceId, entry: eventEntryOf(result), ...actor });
  return result;
}

/** List entities with optional filter */
export async function listEntities(
  spaceId: string,
  filter: Record<string, unknown> = {},
  limit = 50,
  skip = 0,
  sort?: SortSpec,
): Promise<EntityDoc[]> {
  const cursor = col<EntityDoc>(spaceCollection(spaceId, 'entities'))
    // A properties-value filter is a collection scan by nature ($expr cannot use an index), so it
    // carries its own deadline instead of running unbounded on a large space. The deadline is an option of the
    // read, not a call on its cursor: a scope's bound lowers only a `maxTimeMS` it can see in the options, and the
    // driver drops a chained one when it applies an injected `timeoutMS` (Q-358).
    .find(asFilter<EntityDoc>({ ...filter, spaceId }), {
      projection: NEVER_RETURNED_PROJECTION,
      maxTimeMS: listReadMaxMs(Boolean(filter['$expr'])),
    });
  // Default is landing order, like every Brain list (`LANDING_ORDER`, `brain/query.ts`): it was natural (insertion) order, which no caller relied on.
  cursor.sort(sort ? toMongoSort(sort) : { ...LANDING_ORDER });
  return cursor
    .skip(parseSkip(skip))
    .limit(parseLimit(limit, 20, 1000))
    .toArray() as Promise<EntityDoc[]>;
}

/** Delete an entity and write tombstone */
export async function deleteEntity(
  spaceId: string,
  entityId: string,
  actor?: WebhookActor,
): Promise<boolean> {
  // The fork removal, the delete and its tombstone commit together (`removeRecords`, `Q-313`); the embed job, the face labels (`unlabelFacesForEntities`) and the webhook follow the commit.
  return (await removeRecords(spaceId, 'entity', [entityId], actor)).has(entityId);
}

/**
 * Bulk-delete every entity in a space, writing a tombstone per deleted doc.
 *
 * The cascade is the reason this passes `afterDelete` rather than being one line: every entity in the space is
 * gone, so every face label is dangling BY DEFINITION. Cleared wholesale rather than by handing `ids` to a
 * `$in`, which on a 100k-entity wipe would build a 100k-element query for a filter that means "all of them" —
 * the same round-trip trap the shared helper's seq-block reservation exists to avoid.
 *
 * It is also the one thing that makes this wipe different from the other three, and the thing an extraction
 * treating them as identical drops. `the-bulk-wipe-writes-a-tombstone-per-record-db.test.js` asserts it here
 * and asserts its ABSENCE on a fact wipe, so a shared hook wired to the wrong callers fails too.
 */
/**
 * Find every item in a space that references the given entity — in EITHER direction.
 *
 * It was called `findEntityBacklinks` and this line said *"hold inbound references"*, while the edge scan
 * below has always matched `$or: [{from}, {to}]`. So the name and the docblock agreed with the 409's wording
 * and all three disagreed with the query — a reader who came here to resolve the message's ambiguity was
 * told the same wrong thing a second time, which is what happened to the fleet integrator on 2026-08-30.
 *
 * Both ends is the RIGHT check: an edge left pointing FROM a deleted entity dangles exactly as much as one
 * pointing at it. The response field is still called `backlinks` because that is a published contract.
 *
 * This returns rows WITHOUT the `end` field. `entityDeleteBlockers` fills that in, so the coverage question
 * this function answers — is every kind of reference found — stays separate from how a refusal is worded.
 * Checks edges (from/to), facts (entityIds), chrono entries (entityIds), and labelled face
 * records (`faceEntityId`).
 * Returns a (possibly empty) list of backlink entries.
 *
 * Faces were the gap: this scanned `_edges` / `_facts` / `_chrono` and not `_files`, so under
 * `strictLinkage` — the strongest setting available — a person referenced *only* by their face
 * labels deleted cleanly, and the 409 that exists to say "something still points at this" stayed
 * silent about the one reference class holding biometric data.
 */
/**
 * Every record that references one of `targetIds`, with the class that references it and the target it names.
 *
 * ## Batched, and the measurement is why
 *
 * The first version took ONE class and was called in a loop — six link queries plus six document reads for
 * a single delete. On a corpus of 8 380 links that measured **11.4 ms against the array path's 3.0 ms**,
 * for the same answer: 3.8× slower on the scan that stands in front of every delete.
 *
 * The indexed lookup was never the cost. The ROUND TRIPS were. One query on `{to}` returns every class at
 * once and one read per COLLECTION applies the scope — which also stops a file being fetched three times,
 * once per class it holds.
 */
async function referencesByClass(
  spaceId: string, targetIds: readonly string[], classes: readonly LinkClass[], session?: ClientSession,
): Promise<Array<{ cls: LinkClass; id: string; target: string }>> {
  if (classes.length === 0) return [];
  /*
   * THE ARRAY PATH WAS HERE and 5.0 removed it with the fields. What stood in its place was a silent
   * answer for a space that never converted, and this is the scan in front of every DELETE — an empty
   * result means "nothing points at this", so the space with the most to lose would have been the one
   * that stopped refusing.
   */
  assertLinkRecords(spaceId);

  const byPair = new Map<string, LinkClass>();
  for (const c of classes) byPair.set(`${c.kind}>${c.toKind}`, c);

  const idsPerCollection = new Map<LinkClass['collection'], Set<string>>();
  const claimed: Array<{ cls: LinkClass; id: string; target: string }> = [];
  for (const r of await linksPointingAt(spaceId, targetIds, undefined, session)) {
    const cls = byPair.get(`${r.fromKind}>${r.toKind}`);
    if (!cls) continue;
    let ids = idsPerCollection.get(cls.collection);
    if (!ids) { ids = new Set(); idsPerCollection.set(cls.collection, ids); }
    ids.add(r.from);
    claimed.push({ cls, id: r.from, target: r.to });
  }

  // The chunk exclusion, applied against the records: a link row has no `parentFileId`, so a file link and
  // a chunk link are indistinguishable in the links collection.
  const admitted = new Set<string>();
  for (const [collection, ids] of idsPerCollection) {
    // `_id` only: this scan reports ids, and the union projection would send every field of every class.
    for (const d of await docsFromCollection<{ _id: string }>(spaceId, collection, [...ids], { _id: 1 }, undefined, session)) {
      admitted.add(d._id);
    }
  }
  return claimed.filter(c => admitted.has(c.id));
}

/**
 * What still points at a record — the scan that refuses a delete under strict linkage.
 *
 * **`targetKind` since 4.0**, defaulting to `entity` because that is every existing caller and the published
 * `backlinks` contract. A fact, a chrono entry and a file can all be pointed AT now, and until they could
 * be seen here, deleting one that something named was never refused.
 *
 * One record's answer from {@link referencesToEach}, the one scan; `opts.session` reads inside a write group's transaction.
 */
export async function findEntityReferences(
  spaceId: string, targetId: string, targetKind: RefKind = 'entity', opts: { session?: ClientSession } = {},
): Promise<BacklinkEntry[]> {
  return (await referencesToEach(spaceId, [targetId], targetKind, opts)).get(targetId) ?? [];
}

/** Targets per edge `$or` read: two clauses each. */
const REFERENCE_SCAN_CHUNK = 250;

/**
 * What still points at each of `targetIds` (records of `targetKind`), per target — THE scan behind every delete refusal, batched with `$in`
 * so a write group deleting many records reads them in a handful of round trips, not a scan per record (`Q-963`, vet-2 S2). An edge naming
 * two of the targets is reported for each.
 *
 * `opts.session`: a write group's transaction. Every read carries it, so the scan sees what the group itself wrote and removed: an edge it
 * inserted to an entity it deletes blocks, a reference it deleted beside the entity does not.
 */
export async function referencesToEach(
  spaceId: string, targetIds: readonly string[], targetKind: RefKind = 'entity', opts: { session?: ClientSession } = {},
): Promise<Map<string, BacklinkEntry[]>> {
  const { session } = opts;
  const ids = [...new Set(targetIds)];
  const backlinks = new Map<string, BacklinkEntry[]>(ids.map(id => [id, []]));
  if (ids.length === 0) return backlinks;

  // Edges referencing these records as from or to. Edge endpoints carry their own kind since 3.7, so an edge
  // whose `from` is a fact is found here too — and `fromKind`/`toKind` are absent on a pre-3.7 edge,
  // which means entity, which is why the kind is matched permissively for that case alone (`edge-ends-of-record.ts`).
  for (const chunk of inChunks(ids, REFERENCE_SCAN_CHUNK)) {
    const edges = await col<EdgeDoc>(spaceCollection(spaceId, 'edges'))
      // `as never`: the driver's filter type cannot follow an `$or` assembled from clauses.
      .find(asFilter<EdgeDoc>({ spaceId, $or: chunk.flatMap(targetId => edgeEndsAt(targetId, targetKind).$or) } as never),
        { projection: { _id: 1, from: 1, to: 1, fromKind: 1, toKind: 1 }, ...(session ? { session } : {}) })
      .toArray() as Array<Pick<EdgeDoc, '_id' | 'from' | 'to' | 'fromKind' | 'toKind'>>;
    for (const e of edges) {
      for (const targetId of new Set([e.from, e.to])) {
        const ends = endsOfRecord(e, targetId, targetKind);
        if (ends.from || ends.to) backlinks.get(targetId)?.push({ type: 'edge', _id: e._id });
      }
    }
  }

  /*
   * Every class whose TO kind is the kind of thing being deleted — six of them now, where this was three
   * hand-written blocks that each knew one collection and one field.
   *
   * **The three it could not see were the three nobody had written a reader for.** Deleting a fact that a
   * chrono entry named was never refused, even under strict linkage, because `chrono.memoryIds` had no
   * scan — and this is the scan that refuses. A class this cannot see is a delete it cannot block, which
   * makes coverage here a data-safety property rather than a completeness one.
   *
   * Derived from `LINK_CLASSES` rather than written out for the same reason: a seventh class added later
   * gets the block automatically, where a fourth hand-written block would have been forgotten exactly the
   * way the file one was.
   */
  for (const { cls, id, target } of await referencesByClass(spaceId, ids,
    LINK_CLASSES.filter(c => c.toKind === targetKind), session)) {
    backlinks.get(target)?.push({ type: cls.kind, _id: id });
  }

  /*
   * Files LINKED to this entity — a modelled reference, exactly like a fact's.
   *
   * This was missing while the `faceEntityId` scan below was present, which is the interesting part: the same
   * collection had already been patched once, for the other field, and its sibling was not added alongside. So
   * an entity referenced ONLY by a file's link deleted cleanly under `strictLinkage` and the file was
   * left pointing at a record that no longer exists — the very outcome the setting is bought for.
   *
   * It blocks, unlike the face scan. Both doors filter `b.type !== 'face'`, and that exemption is deliberate
   * and narrow: a face label is an annotation the system inferred, while `entityIds` is a link somebody wrote.
   */

  // Face records labelled with this entity. These live in `${spaceId}_files` as face-chunk filemeta
  // docs, which is why the class scans above miss them.
  //
  // ENTITIES ONLY, and the guard is not defensive tidiness: `faceEntityId` holds an entity id, so running
  // this for a fact target would compare a fact id against a column of entity ids. It would find
  // nothing, every time, which is exactly what a silently wrong scan looks like from the outside.
  if (targetKind === 'entity') {
    for (const chunk of inChunks(ids, REFERENCE_SCAN_CHUNK)) {
      const faces = await col<FileMetaDoc>(spaceCollection(spaceId, 'files'))
        // `as never`: the driver's filter type does not take `$in` on this optional field.
        .find(asFilter<FileMetaDoc>({ faceEntityId: { $in: chunk } } as never), { projection: { _id: 1, faceEntityId: 1 }, ...(session ? { session } : {}) })
        .toArray() as Array<{ _id: string; faceEntityId?: string }>;
      for (const f of faces) if (f.faceEntityId) backlinks.get(f.faceEntityId)?.push({ type: 'face', _id: f._id });
    }
  }

  return backlinks;
}

/** Cap on how many entity ids a name filter may expand to, bounding the `$in` it produces. */
export const NAME_FILTER_ID_CAP = 500;

/**
 * Entity ids whose NAME contains `needle` (case-insensitive substring), within one member space.
 *
 * The From/To and Entities columns display entity NAMES while the records store ids, so a column filter
 * has to translate before it can query. Doing it here — rather than post-filtering the page in the
 * client — means the filter applies to the whole collection, not just the rows that happened to load.
 *
 * Called per MEMBER (inside `collectAcrossMembers`): ids belong to the member that owns them, and
 * resolving against another member's entities would match nothing while looking like it worked.
 *
 * Returns at most `NAME_FILTER_ID_CAP` ids. An empty result is meaningful — it means "no entity by that
 * name", so the caller filters to nothing rather than falling back to unfiltered.
 */
export async function resolveEntityIdsByName(spaceId: string, needle: string): Promise<string[]> {
  const trimmed = needle.trim();
  if (!trimmed) return [];
  const docs = await col<EntityDoc>(spaceCollection(spaceId, 'entities'))
    .find(asFilter<EntityDoc>({ name: textContains(trimmed) }), { projection: { _id: 1 } })
    .limit(NAME_FILTER_ID_CAP)
    .toArray();
  return docs.map(d => String(d._id));
}
