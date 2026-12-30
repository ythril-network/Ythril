/**
 * Fact records — create (`saveFact`), update, delete, list, count, bulk-delete.
 *
 * The recall engine lives in recall.ts, the filter DSL in filter.ts, and the structured query
 * surface in query.ts (A17.4). `saveFact` reaches into recall.ts for the optional insert-time
 * duplicate check; nothing here is imported back by those modules.
 */
import { reconcileLinks, assertDesiredLinks } from './links.js';
import { takenBackLinkWarnings } from './gone-entity-references.js';
import { type ContradictionWarning } from './insert-contradictions.js';
import { col, asFilter, asUpdate } from '../db/mongo.js';
import { writeAtReadVersion } from './write-at-read-version.js';
import { brainWriteSeqTotal } from '../metrics/registry.js';
import { parseLimit, parseSkip } from '../util/pagination.js';
import { toMongoSort, LANDING_ORDER, type SortSpec } from './list-sort.js';
import { applyExpiryToUpdate } from './ttl.js';
import { readMetaForWrite, stampOpIfUnmoved, foldStampOp, carryStamp, foldConvertedAtLanding } from '../spaces/schema-stamp.js';
import { convertedOpOfUpdate, foldConvertedOp, CONVERTED_READ, ERA_OF_PAIR } from './converted-values.js';
import { owedUnitSet, namedByPatch, landedEraOf } from './unit-stamp-on-touch.js';
import { classifyFactUpsertAgainst, recordAfterPatch, SchemaViolationError, type UpdateValidation } from './write-validation.js';
import { reflectDeleteFields, DELETABLE_FIELDS } from './delete-fields.js';
import { mergePropertiesOrKeep } from './merge-fields.js';
import { enqueueEmbedJob, EMBED_PRIORITY } from './embed-queue.js';
import { emitWebhookEvent } from '../webhooks/dispatcher.js';
import type { WebhookActor } from '../webhooks/webhook-actor.js';
import type { FactDoc } from '../config/types.js';
import { removeRecords } from './record-removal.js';
import { refuseForkEdit } from './forks.js';
import type { SimilarMatch } from './recall.js';
import type { DupeCheckOpts } from './write-options.js';
import { listReadMaxMs } from './tag-filter.js';
import { writeFilterFor, writeOutcome } from './write-precondition.js';
import { NEVER_RETURNED_PROJECTION, withoutVector, eventEntryOf } from './read-projection.js';
import { spaceCollection } from '../db/space-collection.js';
import { planFact, factWant, type FactInput } from './write-plan/plan-fact.js';
import { planAndCommitOne, refuseOversizeRecord } from './write-plan/plan-and-commit.js';
import { admitSpaceWrite, assertSpaceTakesWrites } from '../spaces/space-write-gate.js';
import { updateGrowth } from '../quota/record-growth.js';
import { withRoom } from '../quota/space-room.js';

/** Store a new fact with semantic embedding */
export async function saveFact(
  spaceId: string,
  fact: string,
  /**
   * The entities this fact links to — a DESIRED LINK SET, never a stored field.
   *
   * It was `entityIds` and it was both: the array was written onto the record AND handed to
   * `reconcileLinks`, so the record and the link rows were two spellings of one fact. 5.0 removes the
   * array, so this is the input and the link records are the storage. The name says which it is, because a
   * parameter still called `entityIds` is one somebody stores again.
   */
  linkEntities: string[] = [],
  tags: string[] = [],
  description?: string,
  properties?: Record<string, string | number | boolean>,
  type?: string,
  /**
   * `onValidation` rides in here rather than becoming a thirteenth positional, because the docblock below
   * already says the twelfth was one too many. It hands the classification back so a door never re-derives it
   * for presentation — the second lookup per write that is how this rule came to be written six times.
   */
  opts?: DupeCheckOpts & { onValidation?: (check: UpdateValidation) => void },
  actor?: WebhookActor,
  ttlDays?: number | null,
  /**
   * A caller-supplied UUID v4, which makes this write **idempotent**.
   *
   * ## Why it exists
   *
   * An MCP agent or an integrator whose request times out will retry — and before this, a retried fact create
   * produced a **second fact**, silently. Entities already had this: a supplied `id` makes `upsertEntity` find
   * by `_id` and update. Edges get it free from their `(from, to, label)` natural key. Facts and chrono had
   * neither, and they are the two highest-volume write types.
   *
   * The owner chose this mechanism over an `Idempotency-Key` header specifically because it reuses a path already
   * shipped and tested on entities: no new storage, no TTL to expire, and an agent that generates one UUID before
   * its first attempt gets idempotency for free.
   *
   * ## What a retry actually does, stated precisely
   *
   * It is **not** a no-op. The record converges on the same content, but `updatedAt` and `seq` move, and tags and
   * properties **merge** rather than replace — matching `upsertEntity` exactly, because one mental model across
   * four record types is worth more than a marginally different rule per type. Converging on the same content is
   * what retry safety means here; claiming "no effect" would be false, and it would also be visible as a `clean`
   * write in `ythril_brain_write_seq_total`.
   *
   * The route validates the shape. An arbitrary string must never reach `_id`: it becomes the sync identity of a
   * record that replicates across networks.
   *
   * NOTE: this is the twelfth positional parameter, which is one too many. The next addition should convert the
   * tail to an options object rather than continue the pattern.
   */
  id?: string,
): Promise<FactDoc & { similar?: SimilarMatch[]; contradicts?: ContradictionWarning[] }> {
  /*
   * The DOOR, and nothing else. Every rule a fact write applies is in `write-plan/plan-fact.ts`, decided
   * against a read set; the write is the commit's (`write-plan/commit.ts`). A batch asks for the same plans
   * in bulk, so this and `bulkWrite` cannot come to mean different things (`Q-99` part 3).
   */
  // A link taken back because its entity was deleted while this was written is a warning on the answer (`link_target_removed`, Q-305).
  const takenBack = takenBackLinkWarnings(opts?.onValidation);
  const input: FactInput = { fact, linkEntities, tags, description, properties, type, opts: takenBack.onValidation ? { ...opts, onValidation: takenBack.onValidation } : opts, ttlDays, id };
  refuseOversizeRecord({ kind: 'fact', input });
  // Refused before the plan pays for an embedding; the commit asks again per stage, for a write admitted just before an act registers.
  assertSpaceTakesWrites(spaceId, 'facts');
  const done = await planAndCommitOne(spaceId, factWant(input), view => planFact(spaceId, input, view));
  takenBack.announce(done.linksTakenBack);
  const stored = { ...done.plan.result, seq: done.seq } as unknown as FactDoc;
  // `fact.updated`, not `created`, on a converge — a subscriber must be able to tell a retry from a new record.
  if (actor) {
    emitWebhookEvent({ event: done.plan.op === 'insert' ? 'fact.created' : 'fact.updated', spaceId,
      entry: eventEntryOf(stored), ...actor });
  }
  // Advisory only — the record is stored either way.
  return withoutVector({ ...stored, ...(done.similar ? { similar: done.similar } : {}),
    ...(done.contradicts ? { contradicts: done.contradicts } : {}) });
}

/** Update an existing fact's text, tags, links, description, or properties. Re-embeds when content fields change. */
export async function updateFact(
  spaceId: string,
  memoryId: string,
  updates: { fact?: string; tags?: string[]; linkEntities?: string[]; description?: string; properties?: Record<string, string | number | boolean>; type?: string; suppressEmbeddings?: boolean; superseded?: boolean },
  deleteFieldsPaths?: string[],
  actor?: WebhookActor,
  ttlDays?: number | null,
  ifMatchSeq?: number,
  /** See `saveFact`'s: the classification, so a door never re-derives it for presentation. */
  onValidation?: (check: UpdateValidation) => void,
  /** A version the edit must be stamped above besides the stored one: the fork Review resolves, whose version the parent's new one outranks. */
  aboveVersion?: number,
): Promise<FactDoc | null> {
  // Refused before anything is read; the store write below is admitted and counted again, at the instant it is made.
  assertSpaceTakesWrites(spaceId, 'facts');
  // A link taken back because its entity was deleted while this was written is a warning on the answer (`link_target_removed`, Q-305).
  const takenBack = takenBackLinkWarnings(onValidation);
  const existing = await col<FactDoc>(spaceCollection(spaceId, 'facts'))
    .findOne(asFilter<FactDoc>({ _id: memoryId, spaceId }),
      { projection: NEVER_RETURNED_PROJECTION }) as FactDoc | null;
  if (!existing) return null;
  // An unresolved version is read-only (Q-624 §8): refused before anything this update prepares, and again where the version is read.
  refuseForkEdit('fact', existing);

  // Refused BEFORE the update lands, or a bad link id leaves every other field already changed.
  if (updates.linkEntities !== undefined) {
    await assertDesiredLinks(spaceId, 'fact', { entity: updates.linkEntities });
  }

  // The version is stamped and the position taken AT the write (`writeAtReadVersion` below), not here (`Q-196`).
  const now = new Date().toISOString();
  const $set: Record<string, unknown> = { updatedAt: now };
  const $unset: Record<string, unknown> = {};

  // `properties` MERGES into the stored map. It used to replace it, which contradicted this tool's own
  // schema ("Key-value properties to merge"), the `deleteFields` contract ("applied AFTER the normal
  // merge"), the entity and edge update paths, and `saveFact`'s own converge branch above. An agent
  // patching one key silently destroyed every other property on the record, with no error anywhere.
  // Removing a key is `deleteFields`' job — an absence never means "delete".
  //
  // `tags` deliberately still REPLACE here, and that is not an oversight: `update_fact` documents them
  // as "New tags (replaces existing)" while `update_entity`/`update_edge` document a union. Both halves
  // are stated, so both are kept and pinned by a test rather than silently unified.
  // The meta and the schema stamp in ONE read (Q-736), BEFORE the merge (Q-994): the merge stores a language companion in canonical case
  // under the type the fact is left with, and the check below judges with the same pair the write lands its stamp from.
  const write = readMetaForWrite(spaceId);
  const factType = updates.type !== undefined ? updates.type : existing.type;
  const mergedUpdateProps = mergePropertiesOrKeep(existing.properties, updates.properties,
    typeof factType === 'string' ? write.meta?.typeSchemas?.fact?.[factType] : undefined);
  if (updates.fact !== undefined) $set['fact'] = updates.fact;
  if (updates.tags !== undefined) $set['tags'] = updates.tags;
  if (updates.description !== undefined) $set['description'] = updates.description;
  if (updates.properties !== undefined) $set['properties'] = mergedUpdateProps;
  if (updates.type !== undefined) $set['type'] = updates.type;
  // Toggling exclusion always ends in an embed job, and the job handles BOTH directions — it unsets the
  // vector when the flag is on and computes one when it is off. So this path never needs to know which
  // way the toggle went.
  if (updates.suppressEmbeddings !== undefined) $set['suppressEmbeddings'] = updates.suppressEmbeddings;
  if (updates.superseded !== undefined) $set['superseded'] = updates.superseded;

  // Apply deleteFields after merge
  if (deleteFieldsPaths && deleteFieldsPaths.length > 0) {
    // Build a merged view for deleteFields application
    const merged: Record<string, unknown> = {
      fact: updates.fact ?? existing.fact,
      tags: updates.tags ?? existing.tags,
      description: updates.description !== undefined ? updates.description : existing.description,
      properties: mergedUpdateProps ?? {},
    };
    // Reflect deletions into $set/$unset: the one helper the other writers and the planners share.
    reflectDeleteFields(merged, deleteFieldsPaths, DELETABLE_FIELDS.fact, $set, $unset,
      typeof factType === 'string' ? write.meta?.typeSchemas?.fact?.[factType] : undefined, updates.properties);
  }

  /*
   * Validated HERE, after `deleteFields` has been folded into `$set`/`$unset`, so the document checked is the
   * document written. A patch that REMOVES a required property has only broken the record once the deletion is
   * applied, so validating earlier would check something the caller is not about to store.
   *
   * The values come from `$set` where the patch touched a field and from `existing` where it did not — which
   * is what "validate the merged record" means, and what neither door was doing for a fact before there was
   * a classifier for one.
   */
  // Q-1002: the unit each unit-less quantity was stored in, when the record's stamp is older than the usual unit, written in this same update.
  const owed = await owedUnitSet(spaceId, write, 'fact', existing, $set['properties'] as Record<string, unknown> | undefined,
    namedByPatch(updates.properties, deleteFieldsPaths));
  if (owed.properties && !('properties' in $unset)) $set['properties'] = owed.properties;
  // Q-1002 Q5: against the record as it means, so a bound the owed unit exposes is pre-existing, never introduced.
  const check = classifyFactUpsertAgainst(write.meta, owed.meant as typeof existing, recordAfterPatch(existing, $set, $unset));
  if (check.blocked) throw new SchemaViolationError(check);
  takenBack.onValidation?.(check);

  // Re-embed whenever any content field changes
  // There is no longer a "did the content change?" branch here. It existed to decide whether to pay for an
  // inline embed; the re-embed is now ENQUEUED unconditionally after the write, and `embedStoredRecord`
  // reads the record as STORED. Deciding here would mean deciding from this function's stale read — the
  // exact reasoning that made the old inline embedding wrong.

  applyExpiryToUpdate(spaceId, ttlDays, existing._expireAt != null, $set, $unset,
    { collection: 'fact', existing: existing as unknown as Record<string, unknown> }); // F10
  // The converted quantities (Q-992) of the record the check validated, from the same pair, in the same write; restated below when the write lands on a moved row.
  foldConvertedOp(convertedOpOfUpdate(write, 'fact', existing, $set, $unset, ERA_OF_PAIR), $set, $unset);
  // findOneAndUpdate, not updateOne, so the PRE-image comes back in the same round trip.
  //
  // The update itself is unchanged — same filter, same operators, same result — but the returned document is
  // the record as it was at WRITE time. Comparing its seq with the one read at the top of this function is
  // exactly the lost-update test: if it moved, another writer landed in the window between our read and our
  // write, and whatever they changed in a field we also set has just been overwritten with no trace.
  //
  // Observation for a caller that sent no `If-Match`: it must not reject a write that would previously have
  // succeeded, so the counter records and the write lands. With an `If-Match` the same operation ALSO
  // enforces it, because `seq` goes in this filter — see `write-precondition.ts` for why the check has to
  // live here rather than in a comparison made before the embed call above.
  // ONE admitted and counted unit, from its own check (`admitSpaceWrite`), once the space has room for what the patch adds.
  const growth = () => updateGrowth(spaceId, 'fact', memoryId, existing, $set, $unset, { entity: updates.linkEntities });
  const before = await withRoom(spaceId, growth, () => admitSpaceWrite(spaceId, 'facts', () => writeAtReadVersion<FactDoc>(spaceId, 'facts', memoryId, ifMatchSeq, async (at) => {
    $set['seq'] = at.version;
    // The schema stamp rides `$set`/`$unset`, so the answer below carries it; only when the row it lands on is the one validated (DI-4).
    const stamp = stampOpIfUnmoved(at, existing.seq ?? null, write, check);
    foldStampOp(stamp, $set, $unset);
    // The converted value, likewise, of the row this attempt lands on: a row that moved holds other properties than the ones read above.
    if (!await foldConvertedAtLanding(spaceId, at, existing, write, 'fact',
      () => col<FactDoc>(spaceCollection(spaceId, 'facts')).findOne(asFilter<FactDoc>(writeFilterFor(memoryId, { readSeq: at.readSeq })), { projection: CONVERTED_READ }),
      $set, $unset, landedEraOf(spaceId, write, 'fact'))) return null;
    // The stamp's own fields ride in the write, not in `$set`: `result` below is built from `$set` and must not carry a position.
    const updateOp: Record<string, unknown> = { $set: { ...$set, ...at.patch } };
    if (Object.keys($unset).length > 0) updateOp['$unset'] = $unset;
    return col<FactDoc>(spaceCollection(spaceId, 'facts')).findOneAndUpdate(
      asFilter<FactDoc>(writeFilterFor(memoryId, { readSeq: at.readSeq, ifMatchSeq })),
      asUpdate<FactDoc>(updateOp),
      { returnDocument: 'before' },
    );
  }, 'fact.update', aboveVersion))) as FactDoc | null;
  brainWriteSeqTotal
    .labels({
      collection: 'facts',
      outcome: writeOutcome(!!before, ifMatchSeq !== undefined, !!before && before.seq !== existing.seq),
    })
    .inc();
  // Nothing matched, so nothing was written; the response below is built from `existing` and would describe
  // a write that did not happen.
  if (!before) return null;

  // The record as this write leaves it, less what no read answers. Never the request's paths a second time: `reflectDeleteFields` settled what they reach.
  const result = withoutVector(carryStamp(recordAfterPatch(existing, $set, $unset) as unknown as FactDoc, $set, $unset));

  // Toggling exclusion always ends in an embed job, and the job handles BOTH directions — it unsets
  // the vector when the flag is on and computes one when it is off. So this path never has to know
  // which way the toggle went, which is what keeps the rule in one place.
  // ONE enqueue, unconditionally, for every successful update: recompute the text from the record as
  // STORED, and honour excludeFromVectorSearch in whichever direction it moved. See the entity update and
  // `embedStoredRecord` for why this replaced an inline embed built from a stale read.
  await enqueueEmbedJob(spaceId, 'fact', result._id, { priority: EMBED_PRIORITY.write });
  // Only when the caller NAMED it. Omitting `linkEntities` on a patch means "leave the links alone", and
  // passing `{ entity: undefined }` would read as "remove them all" — the same absent-versus-empty
  // distinction `deleteFields` exists for, one level down.
  //
  // `deleteFields` no longer reaches the links: it names RECORD fields, and the links are not one any more.
  if (updates.linkEntities !== undefined) {
    takenBack.announce((await reconcileLinks(spaceId, result._id, 'fact', { entity: updates.linkEntities }, result.author)).takenBack);
  }
  if (actor) emitWebhookEvent({ event: 'fact.updated', spaceId, entry: eventEntryOf(result), ...actor });
  return result;
}

/** Delete a fact and record a tombstone */
export async function deleteFact(
  spaceId: string,
  memoryId: string,
  actor?: WebhookActor,
): Promise<boolean> {
  // The fork removal, the delete and its tombstone commit together (`removeRecords`, `Q-313`); the embed job, the links FROM the fact and the webhook follow the commit.
  return (await removeRecords(spaceId, 'fact', [memoryId], actor)).has(memoryId);
}

/** List facts (no embedding, paginated) */
export async function listFacts(
  spaceId: string,
  filter: Record<string, unknown> = {},
  limit = 20,
  skip = 0,
  sort?: SortSpec,
) {
  return col<FactDoc>(spaceCollection(spaceId, 'facts'))
    // The deadline is an option of the read, not a call on its cursor (Q-358).
    .find(asFilter<FactDoc>(filter), { maxTimeMS: listReadMaxMs(Boolean(filter['$expr'])) })
    .project({ embedding: 0 })
    .sort(sort ? toMongoSort(sort) : { ...LANDING_ORDER })
    .skip(parseSkip(skip))
    .limit(parseLimit(limit, 20, 1000))
    .toArray();
}
