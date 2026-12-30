import { reconcileLinks, assertDesiredLinks } from './links.js';
import { takenBackLinkWarnings } from './gone-entity-references.js';
import { brainWriteSeqTotal } from '../metrics/registry.js';
import { col, asFilter, asUpdate } from '../db/mongo.js';
import { writeAtReadVersion } from './write-at-read-version.js';
import { removeRecords } from './record-removal.js';
import { refuseForkEdit } from './forks.js';
import { NEVER_RETURNED_PROJECTION, withoutVector, eventEntryOf } from './read-projection.js';
import { SimilarMatch } from './recall.js';
import type { DupeCheckOpts } from './write-options.js';
import { type ContradictionWarning } from './insert-contradictions.js';
import { deriveChronoStatus } from './chrono-status.js';
import { duePassed } from './chrono-date-filter.js';
import { statedDates, turnWrittenDates } from './stated-dates.js';
import { datePassedPolicy, type TypesExemptFromTheClock } from './chrono-date-policy.js';
import { applyExpiryToUpdate } from './ttl.js';
import { getSpaceMeta } from '../spaces/schema-validation.js';
import { readMetaForWrite, stampOpIfUnmoved, foldStampOp, carryStamp, foldConvertedAtLanding } from '../spaces/schema-stamp.js';
import { convertedOpOfUpdate, foldConvertedOp, CONVERTED_READ, ERA_OF_PAIR } from './converted-values.js';
import { owedUnitSet, namedByPatch, landedEraOf } from './unit-stamp-on-touch.js';
import { classifyChronoUpsertAgainst, recordAfterPatch, SchemaViolationError, type UpdateValidation } from './write-validation.js';
import { mergePropertiesOrKeep } from './merge-fields.js';
import { reflectDeleteFields, DELETABLE_FIELDS } from './delete-fields.js';
import { enqueueEmbedJob, EMBED_PRIORITY } from './embed-queue.js';
import { emitWebhookEvent } from '../webhooks/dispatcher.js';
import type { WebhookActor } from '../webhooks/webhook-actor.js';
import type { ChronoEntry } from '../config/types.js';
import { writeFilterFor, writeOutcome } from './write-precondition.js';
import { spaceCollection } from '../db/space-collection.js';
import { planChrono, chronoWant, type ChronoInput, type ChronoFields } from './write-plan/plan-chrono.js';
import { planAndCommitOne, refuseOversizeRecord } from './write-plan/plan-and-commit.js';
import { admitSpaceWrite, assertSpaceTakesWrites } from '../spaces/space-write-gate.js';
import { updateGrowth } from '../quota/record-growth.js';
import { withRoom } from '../quota/space-room.js';

// Re-exported so existing importers (and the C5 tests) keep reaching it here; it lives in its own leaf
// module only to keep chrono.ts ↔ recall.ts from importing each other. See chrono-status.ts.
export { deriveChronoStatus } from './chrono-status.js';

// The recurrence rule lives in its own leaf module (`recurrence.ts`) so the shared record checks can ask it; re-exported for its importers.
export { RECURRENCE_FREQ, parseRecurrence } from './recurrence.js';

/**
 * Store a new chrono entry.
 *
 * `opts` is last rather than alongside `actor`/`ttlDays` (where `saveFact` and `upsertEntity` put it) purely
 * so the three existing positional call sites are untouched; it is the same `DupeCheckOpts` and behaves
 * identically.
 */
export async function createChrono(
  spaceId: string,
  /** The entry, its desired link sets and an optional idempotency id — see `ChronoFields`. */
  fields: ChronoFields,
  actor?: WebhookActor,
  ttlDays?: number | null,
  /** `onValidation` rides in `opts` rather than becoming another positional. See `upsertEdge`'s. */
  opts?: DupeCheckOpts & { onValidation?: (check: UpdateValidation) => void },
): Promise<ChronoEntry & { similar?: SimilarMatch[]; contradicts?: ContradictionWarning[] }> {
  /*
   * The DOOR, and nothing else. Every rule a chrono write applies is in `write-plan/plan-chrono.ts`, decided
   * against a read set; the write is the commit's. A batch asks for the same plans in bulk (`Q-99` part 3).
   * One rule is asked here and not there: a date the caller states has to be clear (`stated-dates.ts`).
   */
  // A link taken back because its entity was deleted while this was written is a warning on the answer (`link_target_removed`, Q-305).
  const takenBack = takenBackLinkWarnings(opts?.onValidation);
  const input: ChronoInput = { fields: statedDates(fields), ttlDays, opts: takenBack.onValidation ? { ...opts, onValidation: takenBack.onValidation } : opts };
  refuseOversizeRecord({ kind: 'chrono', input });
  // Refused before the plan pays for an embedding; the commit asks again per stage, for a write admitted just before an act registers.
  assertSpaceTakesWrites(spaceId, 'chrono');
  const done = await planAndCommitOne(spaceId, chronoWant(input), view => planChrono(spaceId, input, view));
  takenBack.announce(done.linksTakenBack);
  const entry = { ...done.plan.result, seq: done.seq } as unknown as ChronoEntry;
  // `chrono.updated`, not `created`, on a converge — a subscriber must be able to tell a retry from a new entry.
  if (actor) {
    emitWebhookEvent({ event: done.plan.op === 'insert' ? 'chrono.created' : 'chrono.updated', spaceId,
      entry: eventEntryOf(entry), ...actor });
  }
  // Advisory only — the entry is stored either way.
  return withoutVector({ ...entry, ...(done.similar ? { similar: done.similar } : {}),
    ...(done.contradicts ? { contradicts: done.contradicts } : {}) });
}

export async function updateChrono(
  spaceId: string,
  id: string,
  stated: Partial<Pick<ChronoEntry, 'title' | 'description' | 'type' | 'startsAt' | 'endsAt' | 'status' | 'confidence' | 'tags' | 'properties' | 'recurrence' | 'suppressEmbeddings' | 'superseded'>>
    & { linkEntities?: string[]; linkFacts?: string[] },
  deleteFieldsPaths?: string[],
  actor?: WebhookActor,
  ttlDays?: number | null,
  ifMatchSeq?: number,
  /** See `createChrono`'s: the classification, so a door never re-derives it for presentation. */
  onValidation?: (check: UpdateValidation) => void,
): Promise<ChronoEntry | null> {
  // Refused before anything is read; the write below is admitted and counted again, at the instant it is made.
  assertSpaceTakesWrites(spaceId, 'chrono');
  const updates = statedDates(stated);
  // A link taken back because its entity was deleted while this was written is a warning on the answer (`link_target_removed`, Q-305).
  const takenBack = takenBackLinkWarnings(onValidation);
  const existing = await col<ChronoEntry>(spaceCollection(spaceId, 'chrono'))
    .findOne(asFilter<ChronoEntry>({ _id: id, spaceId }),
      { projection: NEVER_RETURNED_PROJECTION }) as ChronoEntry | null;
  if (!existing) return null;
  // An unresolved version is read-only (Q-624 §8): refused before anything this update prepares, and again where the version is read.
  refuseForkEdit('chrono', existing);

  // Refused BEFORE the update lands, or a bad link id leaves every other field already changed.
  await assertDesiredLinks(spaceId, 'chrono', {
    ...(updates.linkEntities !== undefined ? { entity: updates.linkEntities } : {}),
    ...(updates.linkFacts !== undefined ? { fact: updates.linkFacts } : {}),
  });

  // The version is stamped and the position taken AT the write (`writeAtReadVersion` below), not here (`Q-196`).
  const now = new Date().toISOString();
  const $set: Record<string, unknown> = { updatedAt: now };
  const $unset: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(updates)) {
    if (v !== undefined) $set[k] = v;
  }
  // `properties` MERGES, like every other write path: `createChrono`'s converge branch above, the entity
  // and edge updates, and the retry-safety guarantee the integration guide states for all four record
  // types. The generic loop overhead has been REPLACING it — patch one key, lose the rest, no error.
  // Removing a key is `deleteFields`' job on the surfaces that offer it, never an absence here.
  // The meta and the schema stamp in ONE read (Q-736), BEFORE the merge (Q-994): the merge stores a language companion in canonical case
  // under the type the entry is left with, and the check below judges with the same pair the write lands its stamp from.
  const write = readMetaForWrite(spaceId);
  const chronoType = updates.type !== undefined ? updates.type : existing.type;
  const mergedUpdateProps = mergePropertiesOrKeep(existing.properties, updates.properties,
    typeof chronoType === 'string' ? write.meta?.typeSchemas?.chrono?.[chronoType] : undefined);
  if (updates.properties !== undefined) $set['properties'] = mergedUpdateProps;

  /**
   * `deleteFields`, applied AFTER the merge — the same shape and the same order as `updateFact`.
   *
   * Chrono was the one record type without it (X-4). Combined with merging `properties`, that meant a key
   * written once could never be removed: an absence never means "delete" here, deliberately, and there was
   * no path that unset. So the entry is not "chrono should have a parameter the others have" — it is that
   * chrono had no expression for removal at all.
   *
   * The merged view is built from `updates ?? existing` so a path can address a field this call is also
   * setting, and the result is reflected back into `$set`/`$unset`: a whole field that disappeared becomes
   * an `$unset`, and a field that merely lost a sub-key is re-`$set` to its pruned value.
   */
  if (deleteFieldsPaths && deleteFieldsPaths.length > 0) {
    const merged: Record<string, unknown> = {
      title: updates.title ?? existing.title,
      description: updates.description !== undefined ? updates.description : existing.description,
      tags: updates.tags ?? existing.tags,
      properties: mergedUpdateProps ?? {},
      recurrence: updates.recurrence !== undefined ? updates.recurrence : existing.recurrence,
      endsAt: updates.endsAt !== undefined ? updates.endsAt : existing.endsAt,
      confidence: updates.confidence !== undefined ? updates.confidence : existing.confidence,
      // The STORED value, not the resolved tier: `false` is a real stored value here and
      // `recordSuppression` deliberately reports it as "not stated", which would turn a delete into a
      // no-op. One spelling since `D-6`.
      suppressEmbeddings: updates.suppressEmbeddings !== undefined
        ? updates.suppressEmbeddings
        : existing.suppressEmbeddings,
      // Same shape, same reason: chrono REPLACES the document, so a field omitted here is a field the
      // update silently deletes. `false` is a real stored value — a caller un-retiring a record must not
      // have it read as "not stated" and fall back to the existing `true`.
      superseded: updates.superseded !== undefined
        ? updates.superseded
        : existing.superseded,
    };
    // EVERY optional field, not a convenient subset (`DELETABLE_FIELDS.chrono`, the one list the planner reads too). A field the
    // writer forgets is accepted at the edge and then does nothing, which is the silent no-op this feature exists to remove — chrono's
    // whole problem was that a property could not be removed and nothing said so. The REQUIRED fields (`title`, `startsAt`, `status`)
    // are refused by `validateDeleteFields` instead, so between the two lists every path a caller can send is either performed or reported.
    reflectDeleteFields(merged, deleteFieldsPaths, DELETABLE_FIELDS.chrono, $set, $unset,
      typeof chronoType === 'string' ? write.meta?.typeSchemas?.chrono?.[chronoType] : undefined, updates.properties);
    turnWrittenDates($set);
  }

  // There is no longer a "did an embedding-relevant field change?" branch here. It existed to decide whether
  // to pay for an inline embed; the re-embed is now ENQUEUED unconditionally after the write, and
  // `embedStoredRecord` reads the record as STORED. Deciding here would mean deciding from this function's
  // stale read — the exact reasoning that made the old inline embedding wrong.

  /*
   * Validated after `deleteFields` has been folded in, so the document checked is the document written — the
   * same ordering `updateEntityById` and `updateFact` need, and for the same reason: a patch that REMOVES a
   * required property has only broken the record once the deletion is applied.
   */
  // Q-1002: the unit each unit-less quantity was stored in, when the record's stamp is older than the usual unit, written in this same update.
  const owed = await owedUnitSet(spaceId, write, 'chrono', existing, $set['properties'] as Record<string, unknown> | undefined,
    namedByPatch(updates.properties, deleteFieldsPaths));
  if (owed.properties && !('properties' in $unset)) $set['properties'] = owed.properties;
  // Q-1002 Q5: against the record as it means, so a bound the owed unit exposes is pre-existing, never introduced.
  const check = classifyChronoUpsertAgainst(write.meta, owed.meant as typeof existing, recordAfterPatch(existing, $set, $unset));
  if (check.blocked) throw new SchemaViolationError(check);
  takenBack.onValidation?.(check);

  applyExpiryToUpdate(spaceId, ttlDays, existing._expireAt != null, $set, $unset,
    { collection: 'chrono', existing: existing as unknown as Record<string, unknown> }); // F10
  // The converted quantities (Q-992) of the record the check validated, from the same pair, in the same write; restated below when the write lands on a moved row.
  foldConvertedOp(convertedOpOfUpdate(write, 'chrono', existing, $set, $unset, ERA_OF_PAIR), $set, $unset);
  // Lost-update detection, identical to `updateFact` and for the same reason: `returnDocument: "before"`
  // hands back the record as it was at WRITE time, so comparing its seq with the one read at the top of this
  // function is exactly the test for another writer landing in the window. Observation only — no write that
  // previously succeeded is now rejected.
  // The store write is ONE admitted and counted unit, from its own check (`admitSpaceWrite`): an act registered while this update was being
  // prepared refuses it, and one registered after waits for it. It begins once the space has room for what the patch and its links add.
  const links = (updates.linkEntities?.length ?? 0) + (updates.linkFacts?.length ?? 0);
  const beforeWrite = await withRoom(spaceId, () => updateGrowth(spaceId, 'chrono', existing, $set, $unset, links), () => admitSpaceWrite(spaceId, 'chrono', () => writeAtReadVersion<ChronoEntry>(spaceId, 'chrono', id, ifMatchSeq, async (at) => {
    $set['seq'] = at.version;
    // The schema stamp rides `$set`/`$unset`, so the answer below carries it; only when the row it lands on is the one validated (DI-4).
    const stamp = stampOpIfUnmoved(at, existing.seq ?? null, write, check);
    foldStampOp(stamp, $set, $unset);
    // The converted value, likewise, of the row this attempt lands on: a row that moved holds other properties than the ones read above.
    if (!await foldConvertedAtLanding(spaceId, at, existing, write, 'chrono',
      () => col<ChronoEntry>(spaceCollection(spaceId, 'chrono')).findOne(asFilter<ChronoEntry>(writeFilterFor(id, { readSeq: at.readSeq })), { projection: CONVERTED_READ }),
      $set, $unset, landedEraOf(spaceId, write, 'chrono'))) return null;
    const updateOp: Record<string, unknown> = { $set: { ...$set, ...at.patch } };
    if (Object.keys($unset).length > 0) updateOp['$unset'] = $unset;
    return col<ChronoEntry>(spaceCollection(spaceId, 'chrono')).findOneAndUpdate(
      asFilter<ChronoEntry>(writeFilterFor(id, { readSeq: at.readSeq, ifMatchSeq })),
      asUpdate<ChronoEntry>(updateOp),
      { returnDocument: 'before' },
    );
  }, 'chrono.update'))) as ChronoEntry | null;
  brainWriteSeqTotal.labels({
    collection: 'chrono',
    outcome: writeOutcome(!!beforeWrite, ifMatchSeq !== undefined, !!beforeWrite && beforeWrite.seq !== existing.seq),
  }).inc();
  // Nothing matched, so nothing was written; the response below is built from `existing`.
  if (!beforeWrite) return null;
  // The record as this write leaves it: a removed field is neither in the answer nor in the webhook, because a client that fills its form
  // from the answer would write the old value back with its next save (Q-1155). Less what no read answers.
  const updatedChrono = withoutVector(carryStamp(recordAfterPatch(existing, $set, $unset) as unknown as ChronoEntry, $set, $unset));
  // Toggling exclusion always ends in an embed job, and the job handles BOTH directions — it unsets
  // the vector when the flag is on and computes one when it is off. So this path never has to know
  // which way the toggle went, which is what keeps the rule in one place.
  // ONE enqueue, unconditionally, for every successful update: recompute the text from the record as
  // STORED, and honour `suppressEmbeddings` in whichever direction it moved. See the entity update and
  // `embedStoredRecord` for why this replaced an inline embed built from a stale read.
  await enqueueEmbedJob(spaceId, 'chrono', updatedChrono._id, { priority: EMBED_PRIORITY.write });
  /*
   * The writer whose `$set` key is COMPUTED — `$set[k] = v` over `Object.entries(updates)` — so no grep for
   * the field name finds this path at all. Reconciled from the STORED document for that reason: reading the
   * updates object would mean re-deriving which class the loop happened to touch, and getting that wrong is
   * invisible.
   *
   * ONLY THE CLASSES THE CALLER NAMED, which is a change 5.0 forces and improves. It used to pass both,
   * read back from the stored document, whenever either was named — safe only because the arrays were the
   * storage. With the link records as the storage, passing a class the caller did not name would DELETE
   * that class's links: `reconcileLinks` replaces a named class wholesale, and an omitted one is untouched.
   */
  const desired: { entity?: string[]; fact?: string[] } = {};
  if (updates.linkEntities !== undefined) desired.entity = updates.linkEntities;
  if (updates.linkFacts !== undefined) desired.fact = updates.linkFacts;
  if (Object.keys(desired).length > 0) {
    takenBack.announce((await reconcileLinks(spaceId, updatedChrono._id, 'chrono', desired, updatedChrono.author)).takenBack);
  }
  if (actor) emitWebhookEvent({ event: 'chrono.updated', spaceId, entry: eventEntryOf(updatedChrono), ...actor });
  return withoutVector(updatedChrono);
}

/**
 * Return the entry with its derived status applied (a shallow copy only when the status changes).
 *
 * `F-26`: what a passed due moment MEANS is the type's decision now, so the policy is resolved per entry —
 * from the one resolver, never re-derived here. `getSpaceMeta` is the existing answer to "what is this
 * space's meta", refs resolved, so a `$ref`-ed library schema states this like any other field.
 */
function withDerivedStatus(entry: ChronoEntry, now: Date = new Date()): ChronoEntry {
  const status = deriveChronoStatus(entry, now, datePassedPolicy(getSpaceMeta(entry.spaceId), entry.type));
  return status === entry.status ? entry : { ...entry, status };
}

/** What {@link withDerivedStatus} reads of an entry beside its status: a row without one of them would be judged by what is left of it. */
export const DERIVED_STATUS_READS: readonly string[] = ['startsAt', 'endsAt', 'type', 'spaceId'];

export async function getChronoById(spaceId: string, id: string): Promise<ChronoEntry | null> {
  const entry = await col<ChronoEntry>(spaceCollection(spaceId, 'chrono'))
    .findOne(asFilter<ChronoEntry>({ _id: id, spaceId }),
      { projection: NEVER_RETURNED_PROJECTION }) as ChronoEntry | null;
  return entry ? withDerivedStatus(entry) : null;
}

/**
 * The predicate for ONE chrono status, with the clock in it where the status is derived.
 *
 * ## Why this is its own function
 *
 * `B-19`. It was inline in `buildChronoQuery`, so the chrono LIST route filtered `status` against the
 * DERIVED value while `filter` — which takes a raw predicate — matched the STORED one. Same question,
 * two answers: `status: "active"` returns a fortnight-old episode through one door and not the other,
 * and `status: "overdue"` finds derived ones through the route and only hand-typed ones through
 * `filter`. Nobody had hit it because the client has always used the route.
 *
 * ## What it encodes, and it is not one rule but three
 *
 *  - `overdue` matches BOTH the stored value and the derivable ones. `overdue` is legal on every write
 *    door, so a caller can store it, and matching only the derivable ones hid exactly the entries
 *    somebody had taken the trouble to mark.
 *  - `upcoming`/`active` EXCLUDE what is now derived-overdue, so an entry does not surface under a
 *    stored status the reader would not be shown.
 *  - `completed`/`cancelled` are terminal: nothing is derived, so the stored value is the answer.
 *
 * And all three are conditioned on `whenDuePasses`: a type whose passed date means NOTHING reads as
 * its stored status everywhere, so the clock must not be applied to it.
 *
 * PURE, so it is asserted without a database: what this gets wrong is never an exception, it is a clause
 * that silently stops matching. (`buildChronoQuery`, the list route's builder, outlived the route with no
 * caller and was deleted in bundle-275; `filter` reaches this through `resolvePredicate`.)
 *
 * Returns ONE clause, safe to AND with anything.
 */
export function chronoStatusPredicate(
  status: string,
  now: Date,
  datePassedExempt: TypesExemptFromTheClock = [],
): { clause: Record<string, unknown>; comparesAgainstTheClock: boolean } {
  // The due moment: endsAt, or startsAt when there is no end. Compared as text in the standard form, so one unclear date fails no query.
  const passed = duePassed(now);
  // The types named are the exempt ones, or the only ones that derive.
  const onlyTheNamedDerive = 'allBut' in datePassedExempt;
  const named = 'allBut' in datePassedExempt ? datePassedExempt.allBut : datePassedExempt;
  const derivesForSomeType = !onlyTheNamedDerive || named.length > 0;
  // Restricts the comparison to types that DO derive. Empty when none are named, so the shipped query
  // shape is unchanged on every space that has not set this.
  const derivingOnly: Record<string, unknown> = named.length > 0 ? { type: onlyTheNamedDerive ? { $in: named } : { $nin: named } } : {};

  if (status === 'overdue') {
    return {
      clause: {
        $or: [
          { status: 'overdue' },
          ...(derivesForSomeType
            ? [{ status: { $in: ['upcoming', 'active'] }, $or: passed, ...derivingOnly }]
            : []),
        ],
      },
      comparesAgainstTheClock: derivesForSomeType,
    };
  }

  if (status === 'upcoming' || status === 'active') {
    if (!derivesForSomeType) {
      // Nothing derives anywhere in this space, so there is no clock comparison to make at all.
      return { clause: { status }, comparesAgainstTheClock: false };
    }
    if (named.length === 0) {
      // `$nor`, so an entry whose due moment nobody can read keeps its stored status, as its row shows it.
      return { clause: { status, $nor: passed }, comparesAgainstTheClock: true };
    }
    return {
      clause: { status, $or: [{ type: onlyTheNamedDerive ? { $nin: named } : { $in: named } }, { $nor: passed }] },
      comparesAgainstTheClock: true,
    };
  }

  // completed / cancelled — no derivation.
  return { clause: { status }, comparesAgainstTheClock: false };
}

/**
 * Apply the derived status to a PAGE of chrono entries that some other reader fetched.
 *
 * The chrono list function did this to its own rows (it is gone, with the entity and edge ones: no route called them). `filter` reads the collection directly and returns
 * the STORED status, which is correct and is what a caller repairing data needs — but it meant the
 * meaning of `status` was chosen by WHICH DOOR you picked, and a door is not a parameter. Reported in
 * substance by the canary operator, 2026-09-15: *"'I checked the status' is not a claim anyone can
 * evaluate without the door being named"*, after a fortnight-old episode read `active` through one door
 * and `overdue` through the other.
 *
 * Exported so `filter`'s `deriveStatus` is the SAME derivation rather than a second one — this is the
 * rule that `whenDuePasses` makes per-type, and a copy of it would be a second answer to what a passed
 * due moment means.
 *
 * One `now` for the whole page, passed through, so two rows in one answer cannot straddle the instant.
 */
export function withDerivedStatusForPage<T extends object>(rows: readonly T[], now: Date = new Date()): T[] {
  return rows.map(r => withDerivedStatus(r as unknown as ChronoEntry, now) as unknown as T);
}

export async function deleteChrono(
  spaceId: string,
  chronoId: string,
  actor?: WebhookActor,
): Promise<boolean> {
  // The fork removal, the delete and its tombstone commit together (`removeRecords`, `Q-313`); the embed job, the links FROM the entry and the webhook follow the commit.
  return (await removeRecords(spaceId, 'chrono', [chronoId], actor)).has(chronoId);
}
