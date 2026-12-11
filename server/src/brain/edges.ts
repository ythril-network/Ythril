import { type RecordFlags } from './record-flag.js';
import { rekeyEdge, embedQueueWorkFor, type EdgeRekey } from './edge-rekey.js';
import { brainWriteSeqTotal } from '../metrics/registry.js';
import { col, asFilter, asUpdate } from '../db/mongo.js';
import { writeAtReadVersion } from './write-at-read-version.js';
import { inHeldTransaction } from './held-transaction.js';
import { removeRecords } from './record-removal.js';
import { NEVER_RETURNED_PROJECTION, withoutVector, eventEntryOf } from './read-projection.js';
import { refuseForkEdit, remintForks } from './forks.js';
import { classifyEdgeUpsertAgainst, recordAfterPatch, SchemaViolationError, type UpdateValidation } from './write-validation.js';
import { applyExpiryToUpdate } from './ttl.js';
import { readMetaForWrite, stampOp, stampOpIfUnmoved, stampSetOf, stampUnsetOf, foldStampOp, carryStamp, foldConvertedAtLanding } from '../spaces/schema-stamp.js';
import { convertedOpOfUpdate, foldConvertedOp, CONVERTED_READ, ERA_OF_PAIR } from './converted-values.js';
import { owedUnitSet, namedByPatch, landedEraOf } from './unit-stamp-on-touch.js';
import { applyDeleteFields, reflectDeleteFields, setUnlessDeleted, DELETABLE_FIELDS } from './delete-fields.js';
import { mergePropertiesOrKeep, mergeTagsOrKeep } from './merge-fields.js';
import { enqueueEmbedJob, retireEmbedJob, EMBED_PRIORITY } from './embed-queue.js';
import { foldEdgeKinds } from './entity-refs.js';
import { normalisedPeriod, refusePeriodOutOfOrder } from './edge-validity.js';
import { emitWebhookEvent, type WebhookActor } from '../webhooks/dispatcher.js';
import type { EdgeDoc } from '../config/types.js';
import type { RefKind } from '../config/types-knowledge.js';
import { writeFilterFor, writeOutcome } from './write-precondition.js';
import { spaceCollection } from '../db/space-collection.js';
import { planEdge, edgeWant, resolveEdgeEndsForWrite, type EdgeInput } from './write-plan/plan-edge.js';
import { writeRelabel, declareRelabel } from './write-plan/guarded-relabel.js';
import { declaredRelabel, foldDeclaredEnds, withDeclaredEnds, type NormalisedFrom } from './write-plan/edge-declared-form.js';
import { labelReadingsFor } from '../spaces/schema-closure-memo.js';
import { UNSET_GUARD, type EdgeGuards } from '../sync/local-only-fields.js';
import { planAndCommitOne, refuseOversizeRecord } from './write-plan/plan-and-commit.js';
import { refuseEdgeToGoneEntity } from './gone-entity-references.js';
import { atReadSeq } from '../db/at-read-seq.js';
import { admitSpaceWrite, assertSpaceTakesWrites } from '../spaces/space-write-gate.js';

/**
 * Upsert a directed edge (from → to with label).
 * One edge per (from, to, label) triplet.
 */
/**
 * The edge an upsert would land on, by its identity triplet.
 *
 * An edge has no user-supplied id: `(from, to, label)` IS the identity, and three separate places
 * re-derived that filter — the upsert itself, the bulk importer's inserted-vs-updated counter, and now
 * validation. One of them getting it wrong would silently validate against the wrong record.
 *
 * ## It is also projected, which fixes a leak on a path nobody would look at for one
 *
 * `upsertEdge` spreads this document into the edge it RETURNS, and the route sends that as its 201. So an
 * ordinary edge update — no `waitForEmbedding`, no flag of any kind — answered with the stored float array,
 * measured against the live stack 2026-08-19. It was the only vector leak reachable without asking for an
 * inline embed.
 *
 * Nothing needs the old vector: the upsert either recomputes it or leaves the stored field untouched, and the
 * other two callers (the bulk importer's counter and `write-validation`) read `properties`.
 */
// Moved to `edge-lookup.ts` so `write-validation.ts` can have it without importing this file back — see the
// note there. Re-exported because it is part of this module's published surface and callers should not care.
export { findEdgeByTriplet } from './edge-lookup.js';

// Raised by the planner, where the check runs; re-exported for the callers that name it. A door that does not name it
// still answers it: it is a `SchemaViolationError`, which `connectionRefusalAnswer` and `callTool` map.
export { EdgeSchemaViolation } from './write-plan/plan-edge.js';

export async function upsertEdge(
  spaceId: string,
  from: string,
  to: string,
  label: string,
  weight?: number,
  type?: string,
  description?: string,
  properties?: Record<string, string | number | boolean>,
  tags?: string[],
  actor?: WebhookActor,
  ttlDays?: number | null,
  /**
   * Write options. An object rather than a twelfth positional — `saveFact` already carries a note saying
   * its twelfth was one too many, and this is the same signature growing the same way.
   */
  /**
   * `onValidation` hands the classification back to the caller — the warnings a `warn` space wants in its 201,
   * and the `preExisting`/`introduced` split. It exists so a door never has to run `classifyEdgeUpsert` a
   * second time for presentation: that would be two `findEdgeByTriplet` lookups per write, and it is how the
   * rule ended up written twice in the first place.
   */
  /**
   * `fromKind`/`toKind` ride in here rather than as a twelfth and thirteenth positional, for the reason the
   * note above already gives. They are data about the record rather than write options, which is not ideal —
   * but a signature this long is how a caller comes to pass `description` where `type` was meant, and that is
   * the worse failure. Omitting them means both endpoints are entities, which is what every existing caller
   * means.
   */
  // `RecordFlags` rather than the two booleans spelled out: they are declared once in `record-flag.ts`,
  // `applyRecordFlags` writes exactly that set, and a third flag would otherwise have to be added here and
  // in three sibling writers that all mean the same thing by it.
  opts?: RecordFlags & {
    waitForEmbedding?: boolean;
    onValidation?: (check: UpdateValidation) => void;
    onNormalised?: (from: NormalisedFrom) => void;
    fromKind?: RefKind;
    toKind?: RefKind;
    /** The period (Q-877), as the caller wrote it: data, carried here for the reason the kinds are. The planner normalises and judges it. */
    validFrom?: string;
    validUntil?: string;
  },
): Promise<EdgeDoc> {
  /*
   * The DOOR, and nothing else. Every rule an edge write applies is in `write-plan/plan-edge.ts`, decided
   * against a read set; the write is the commit's. A batch asks for the same plans in bulk (`Q-99` part 3). That
   * includes the refusals — the schema and, under `strictLinkage`, a far end that names nothing, of any kind — which
   * `edgeRefusal` decides for this door, the edge routes, an inline edge and a batch alike.
   */
  const { validFrom, validUntil, ...writeOpts } = opts ?? {};
  const input: EdgeInput = {
    from, to, label, weight, type, description, properties, tags, ttlDays, opts: writeOpts,
    ...(validFrom !== undefined ? { validFrom } : {}), ...(validUntil !== undefined ? { validUntil } : {}),
  };
  refuseOversizeRecord({ kind: 'edge', input }); assertSpaceTakesWrites(spaceId, 'edges');   // before the plan pays for an embedding; the commit asks again per stage
  const done = await planAndCommitOne(spaceId, edgeWant(spaceId, input), view => planEdge(spaceId, input, view));
  const edge = { ...done.plan.result, seq: done.seq } as unknown as EdgeDoc;
  if (done.normalisedFrom) opts?.onNormalised?.(done.normalisedFrom);   // Q-767: stored in its declared form; the door says what was sent
  // `edge.created` on both branches, as it has always been answered.
  if (actor) emitWebhookEvent({ event: 'edge.created', spaceId, entry: eventEntryOf(edge), ...actor });
  return withoutVector(edge);
}

/**
 * Delete an edge by ID, with its tombstone, its embed job retired and `edge.deleted` emitted — through
 * `removeRecords` (`brain/record-removal.ts`), the one remover, so the delete and the tombstone commit together: two
 * separate writes left an edge gone here and alive on every peer when the tombstone failed.
 */
export async function deleteEdge(spaceId: string, edgeId: string, actor?: WebhookActor): Promise<boolean> {
  return (await removeRecords(spaceId, 'edge', [edgeId], actor)).has(edgeId);
}

/** Find an edge by exact ID */
export async function getEdgeById(spaceId: string, id: string): Promise<EdgeDoc | null> {
  return col<EdgeDoc>(spaceCollection(spaceId, 'edges'))
    .findOne(asFilter<EdgeDoc>({ _id: id, spaceId }),
      { projection: NEVER_RETURNED_PROJECTION }) as Promise<EdgeDoc | null>;
}

/**
 * What a patch of one edge may state: every door (`PATCH /edges/:id`, `update_edge`) builds one. `validFrom`/`validUntil` (Q-877) as the caller wrote
 * them: normalised and judged against the stored period here (`normalisedPeriod`, `refusePeriodOutOfOrder`).
 */
export interface EdgeUpdates {
  label?: string; description?: string; tags?: string[]; properties?: Record<string, string | number | boolean>; weight?: number; type?: string;
  suppressEmbeddings?: boolean; superseded?: boolean; fromKind?: RefKind; toKind?: RefKind; validFrom?: string; validUntil?: string;
}

/** Update an existing edge by ID. Partial update — only supplied fields are changed. Re-embeds when any content field changes. */
export async function updateEdgeById(
  spaceId: string,
  id: string,
  updates: EdgeUpdates,
  deleteFieldsPaths?: string[],
  actor?: WebhookActor,
  ttlDays?: number | null,
  ifMatchSeq?: number,
  /** See `upsertEdge`'s: the classification, so a door never re-derives it for presentation. */
  onValidation?: (check: UpdateValidation) => void,
): Promise<EdgeDoc | null> {
  // Refused before anything is read; the writes below (the re-key, or the in-place update) are admitted and counted again, at the instant they are made.
  assertSpaceTakesWrites(spaceId, 'edges');
  // Q-877: the stated bounds in their stored form, a bound that is no instant (or a stated pair out of order) refused before anything is read.
  const period = normalisedPeriod({ validFrom: updates.validFrom, validUntil: updates.validUntil });
  const collection = col<EdgeDoc>(spaceCollection(spaceId, 'edges'));
  const existing = await collection.findOne(asFilter<EdgeDoc>({ _id: id, spaceId }),
    { projection: NEVER_RETURNED_PROJECTION }) as EdgeDoc | null;
  if (!existing) return null;
  // An unresolved version is read-only (Q-624 §8), the relabel above all: re-keyed onto its subject's derived id, a fork edge would take the identity slot.
  refuseForkEdit('edge', existing);

  // The version is stamped and the position taken AT the write (`writeAtReadVersion` below), not here: everything awaited between the
  // position and the write holds every position-paged reader of the space (`Q-196`).
  const now = new Date().toISOString();
  const $set: Record<string, unknown> = { updatedAt: now };
  const $unset: Record<string, unknown> = {};

  if (updates.suppressEmbeddings !== undefined) $set['suppressEmbeddings'] = updates.suppressEmbeddings;
  if (updates.superseded !== undefined) $set['superseded'] = updates.superseded;
  /*
   * Correcting an endpoint's KIND is a patch, and it has to be, because there is no other way to fix one.
   * An edge's identity is its `(from, to, label)` triplet, so an endpoint cannot be moved by a patch — and
   * delete-and-recreate does not work across a sync network either, since a tombstone only deletes its
   * ISSUER's own content, so a peer-authored edge would survive its own deletion and come back.
   *
   * The re-embed is enqueued after this write and reads the STORED document, so a corrected kind changes the
   * edge's embedding on the next pass without this function computing anything: the endpoint resolves in the
   * collection the new kind names.
   */
  foldEdgeKinds(updates, $set, $unset);
  // The meta and the schema stamp in ONE read (Q-736), BEFORE the merge (Q-994): the merge stores a language companion in canonical case
  // under the label the edge is left with; the check, the relabel's guard and the stamp the write lands all come from the same pair.
  const write = readMetaForWrite(spaceId);
  // Q-767: a patch stating an inverse name is the declared edge read from its other end, ends and kinds swapped in the same write.
  const relabel = declaredRelabel(labelReadingsFor(write), existing, updates);
  foldDeclaredEnds(relabel, $set, $unset);
  const newLabel = relabel.label;
  let newDesc = updates.description !== undefined ? updates.description : existing.description;
  let newTags = mergeTagsOrKeep(existing.tags, updates.tags);
  let newProps: Record<string, string | number | boolean> | undefined =
    mergePropertiesOrKeep(existing.properties, updates.properties, write.meta?.typeSchemas?.edge?.[newLabel]) ?? {};
  let newType = updates.type !== undefined ? updates.type : existing.type;
  let newWeight: number | undefined = updates.weight !== undefined ? updates.weight : existing.weight;
  let newValidFrom: string | undefined = period.validFrom ?? existing.validFrom;
  let newValidUntil: string | undefined = period.validUntil ?? existing.validUntil;

  // Apply deleteFields after merge
  if (deleteFieldsPaths && deleteFieldsPaths.length > 0) {
    // Every field `DELETABLE_FIELDS.edge` lists: one left out here would read as removed (`reflectDeleteFields` unsets a listed field the view lacks).
    const merged: Record<string, unknown> = {
      description: newDesc,
      tags: newTags,
      properties: newProps,
      weight: newWeight,
      validFrom: newValidFrom,
      validUntil: newValidUntil,
    };
    // Reflect deletions back: the one helper the other writers and the planners share.
    reflectDeleteFields(merged, deleteFieldsPaths, DELETABLE_FIELDS.edge, $set, $unset, write.meta?.typeSchemas?.edge?.[newLabel]);
    newDesc = 'description' in merged ? merged['description'] as string | undefined : undefined;
    newTags = 'tags' in merged ? merged['tags'] as string[] : [];
    newProps = 'properties' in merged ? merged['properties'] as Record<string, string | number | boolean> : undefined;
    newWeight = 'weight' in merged ? merged['weight'] as number : undefined;
    newValidFrom = 'validFrom' in merged ? merged['validFrom'] as string | undefined : undefined;
    newValidUntil = 'validUntil' in merged ? merged['validUntil'] as string | undefined : undefined;
  }
  // The period the edge is LEFT with holds for some instant: a stated bound against the stored other one, after the removals (Q-877).
  refusePeriodOutOfOrder(newValidFrom, newValidUntil);

  if (updates.label !== undefined) $set['label'] = newLabel;
  // `setUnlessDeleted` rather than a guard on `$unset['x']`: that value is the empty string, so the old test was
  // always true and every whole-field `deleteFields` produced a rejected write. See its doc comment.
  setUnlessDeleted($set, $unset, 'description', newDesc, updates.description !== undefined || !!deleteFieldsPaths);
  setUnlessDeleted($set, $unset, 'tags', newTags, updates.tags !== undefined || !!deleteFieldsPaths);
  setUnlessDeleted($set, $unset, 'properties', newProps, updates.properties !== undefined || !!deleteFieldsPaths);
  if (updates.type !== undefined) $set['type'] = newType;
  setUnlessDeleted($set, $unset, 'weight', newWeight, updates.weight !== undefined || !!deleteFieldsPaths);
  setUnlessDeleted($set, $unset, 'validFrom', newValidFrom, period.validFrom !== undefined || !!deleteFieldsPaths);
  setUnlessDeleted($set, $unset, 'validUntil', newValidUntil, period.validUntil !== undefined || !!deleteFieldsPaths);

  // The re-embed is ENQUEUED after the write — see `embedStoredRecord`. Computing it here would build the
  // text from this function's stale read, which is how a record's vector ends up describing a record that
  // no longer exists anywhere.

  /*
   * Validated after `deleteFields`, so the document checked is the document written.
   *
   * `upsertEdge` has enforced the schema internally since #1046 and this function did not — the half of the
   * owner's 2026-08-29 ruling that was missed even on the record kind that got the fix, because the row that
   * prompted it named the upsert. A patch may CHANGE THE LABEL, which selects a different type schema
   * entirely, so an edge could be moved onto a label whose rules its stored properties break.
   */
  // Q-1002: the unit each unit-less quantity was stored in, when the record's stamp is older than the usual unit, written in this same update.
  const owed = await owedUnitSet(spaceId, write, 'edge', existing, $set['properties'] as Record<string, unknown> | undefined,
    namedByPatch(updates.properties, deleteFieldsPaths));
  if (owed.properties && !('properties' in $unset)) { newProps = owed.properties as typeof newProps; $set['properties'] = newProps; }
  /** The last classification: a relabel asked again (below) stamps by what it answered then. */
  let check!: UpdateValidation;
  // A closure, because a relabel the store refuses with a duplicate key asks it AGAIN against what the winner wrote (`writeRelabel`).
  const classify = async (): Promise<void> => {
    const finalLabel = ('label' in $set ? $set['label'] : existing.label) as string;
    /*
     * The same resolution as the upsert path. A patch cannot move an endpoint — the triplet is the identity —
     * but it CAN change the label, and the rules belong to the label: patching `works_with` to `reports_to`
     * has to be checked against `reports_to`'s ends.
     */
    const resolvedEnds = await resolveEdgeEndsForWrite(spaceId, {
      from: relabel.from, to: relabel.to, label: finalLabel,
      opts: { ...(relabel.fromKind ? { fromKind: relabel.fromKind } : {}), ...(relabel.toKind ? { toKind: relabel.toKind } : {}) },
    }, existing._id);
    // Q-1002 Q5: against the edge as it means, so a bound the owed unit exposes is pre-existing, never introduced.
    check = classifyEdgeUpsertAgainst(write.meta, owed.meant as typeof existing,
      recordAfterPatch(existing, $set, $unset), resolvedEnds);
    if (check.blocked) throw new SchemaViolationError(check);
    onValidation?.(check);
  };
  await classify();

  /*
   * THE WRITE GUARD of a relabel (`Q-439`): the marker is a function of `(from, label)`, so a write that changes the label sets it
   * afresh or drops it IN THE SAME WRITE — on the re-key (`rekeyEdge`) and on the in-place update a peer-authored edge falls back to
   * alike. Stamped when the new label is functional and the space refuses (`guardIn`, the one place that asks, with the meta the check read).
   */
  const relabelled = newLabel !== existing.label || relabel.swapped;
  const kindChanged = updates.fromKind !== undefined || updates.toKind !== undefined;
  // The DECLARED edge's guards (Q-767; the functional and the symmetric one, restamped in the write) and its target, refused when the relationship
  // is already stored under another spelling (A1, R2): `declareRelabel`.
  // A kind correction restamps too (F1): the symmetric guard keys on the end kinds, and `relabel` carries the kinds the row is left with.
  const restamp = relabelled || kindChanged;
  const { target: relabelTarget, guards } = await declareRelabel(spaceId, write.meta, labelReadingsFor(write), existing._id, restamp,
    { from: relabel.from, to: relabel.to, label: newLabel, fromKind: relabel.fromKind, toKind: relabel.toKind });

  applyExpiryToUpdate(spaceId, ttlDays, existing._expireAt != null, $set, $unset,
    { collection: 'edge', existing: existing as unknown as Record<string, unknown> }); // F10
  // The converted quantities (Q-992) of the edge the check validated, under its final label, from the same pair: in `$set` for the in-place
  // write and in what the re-key carries (`alsoSet`, which `rekeyEdges` writes onto the moved row), or in `$unset` (its `alsoUnset`).
  foldConvertedOp(convertedOpOfUpdate(write, 'edge', existing, $set, $unset, ERA_OF_PAIR), $set, $unset);

  /*
   * A LABEL CHANGE IS AN IDENTITY CHANGE, so the edge moves onto the id its identity derives.
   *
   * `_id` is immutable, so this cannot be part of the `$set` below — it is a delete-and-insert, and
   * `rekeyEdge` owns the tombstone and the seq ordering that makes one safe on a synced collection. It
   * returns `null` when the derived id is the one already stored, which is every patch that does not touch
   * the label, and the ordinary update below runs unchanged.
   *
   * Validation has already run against the FINAL label above, so an edge cannot be re-keyed onto a label
   * whose type schema its stored properties break. `deleteFields` has been applied to `$unset`, which the
   * re-key must honour too, or a field the caller asked to remove would survive the move.
   */
  if (relabelled) {
    /*
     * `If-Match` is checked HERE rather than by the filter below, because there is no `findOneAndUpdate` on
     * this branch to carry `writeFilterFor`. Skipping it would make the precondition lapse on exactly one
     * kind of patch — an option that silently stops working on one code path is the defect this file's
     * neighbours keep fixing. That check is against this function's own read, so the version also rides the
     * re-key's delete (`atReadVersion`): a write that lands after the read keeps its row, the re-key moves
     * nothing, and the in-place write below, filtered by the same version, answers the edge as moved (`null`).
     */
    if (ifMatchSeq !== undefined && existing.seq !== ifMatchSeq) {
      brainWriteSeqTotal.labels({ collection: 'edges', outcome: writeOutcome(false, true, true) }).inc();
      return null;
    }
    const carried = { ...$set };   // no `seq`: `rekeyEdge` takes its own, after the tombstone's
    // The removals go too. Without them the re-inserted row keeps every field this patch deletes, while the
    // response says it does not — and for `ttlDays: null` that is an edge the sweep still expires.
    /*
     * IN A TRANSACTION, unlike the rest of this function.
     *
     * Every other patch is one `findOneAndUpdate` and is atomic for free. A re-key is a delete and an
     * insert, so a crash or a connection loss between them leaves the edge in NEITHER id — the caller's
     * relationship simply gone, with a 500 that does not say what happened to it. `merge.ts` already runs its
     * re-keys inside `withTransaction` for the same reason; this path had nothing.
     */
    // Under the horizon hold, bounded, and read back inside the hold when the commit's answer is lost
    // (`brain/held-transaction.ts`): the moved edge under its new id at the seq the re-key gave it IS the commit.
    // A duplicate key on the guard (or on the identity it moves onto) is answered by `writeRelabel`, never raised raw.
    const moved: EdgeRekey | null = await writeRelabel(spaceId, relabelTarget, guards, (stamped) => inHeldTransaction(spaceId, 'edge.relabel',
      async (session) => {
        // The schema stamp rides the re-key: the moved row is `existing` with this patch, exactly what the last classification judged.
        const relabelStamp = stampOp(write, check);
        const rekeyed = await rekeyEdge(spaceId, existing, { from: relabel.from, to: relabel.to, label: newLabel, ...(relabel.swapped ? { kinds: relabel } : {}) }, { ...carried, ...stampSetOf(relabelStamp) },
          [...Object.keys($unset), ...Object.keys(stampUnsetOf(relabelStamp))], session, stamped, { atReadVersion: ifMatchSeq !== undefined, convertedFrom: write });
        // The subject's forks follow it onto the new id by a re-mint, in this transaction; their own label is authored body and stays (Q-624 §7).
        if (rekeyed) await remintForks(spaceId, 'edge', [{ oldSubject: existing._id, newSubject: rekeyed.edge._id }], { session, now });
        return rekeyed;
      },
      { landed: async (r) => r === null || (await collection.countDocuments(
        asFilter<EdgeDoc>(atReadSeq(r.edge._id, r.edge.seq)), { limit: 1 })) === 1 }), classify);
    if (moved) {
      if (kindChanged) await refuseEdgeToGoneEntity(spaceId, moved.edge);   // Q-305: an end changed to an entity that is gone
      // The queue AFTER the write, and here rather than inside `rekeyEdge` — see `embedQueueWorkFor`. There
      // is no transaction on this path, so the write is already durable. The embed text is built from the
      // label and the endpoint names, so a re-key always changes it.
      const work = embedQueueWorkFor(moved);
      await retireEmbedJob(spaceId, 'edge', work.retire);
      await enqueueEmbedJob(spaceId, 'edge', work.enqueue, { priority: EMBED_PRIORITY.write });
      brainWriteSeqTotal.labels({
        collection: 'edges', outcome: writeOutcome(true, ifMatchSeq !== undefined, false),
      }).inc();
      // `rekeyEdge` has already applied the whole-field removals to the STORED document, so this copy needs
      // only the dotted `deleteFields` paths, which reach inside `properties` rather than removing a field.
      const out = { ...moved.edge };
      if (deleteFieldsPaths && deleteFieldsPaths.length > 0) {
        applyDeleteFields(out as unknown as Record<string, unknown>, deleteFieldsPaths);
      }
      if (actor) emitWebhookEvent({ event: 'edge.updated', spaceId, entry: eventEntryOf(out), ...actor });
      // `rekeyEdge` already strips, and this is still not redundant: a reader here cannot see that, and the
      // pairing of a stripped webhook with an unstripped return is exactly the shape that leaked on four
      // record kinds. The guarantee belongs where the document leaves the function.
      return withoutVector(out);
    }
  }

  // Lost-update detection, identical to `updateFact` and for the same reason: `returnDocument: "before"`
  // hands back the record as it was at WRITE time, so comparing its seq with the one read at the top of this
  // function is exactly the test for another writer landing in the window. Observation only — no write that
  // previously succeeded is now rejected.
  // A relabel that stayed in place (a peer-authored edge): the guards follow the label in the same write — set for the new subject,
  // or dropped when the label no longer carries one. Every guard of the table (`WRITE_GUARDS`) is dropped, then each the new edge carries is set. A kind correction
  // alone restamps (`restamp`): the pair key is a function of the kinds. Each attempt stamps the guards it is handed (`writeRelabel` may hand it
  // fewer: the ones no live rival holds, Q-1067 C1) and unsets every other guard in the same write.
  const guardOpsOf = (stamped: EdgeGuards): { set: Record<string, unknown>; unset: Record<string, ''> } => (restamp
    ? { set: { ...stamped }, unset: Object.fromEntries(Object.keys(UNSET_GUARD).filter(f => !(f in stamped)).map(f => [f, ''])) as Record<string, ''> }
    : { set: {}, unset: {} });
  let seq = 0;
  // Admitted and counted from its own check (`admitSpaceWrite`), each time it is attempted; a relabel that moved the edge was counted by `rekeyEdges`.
  const writeInPlace = (stamped: EdgeGuards = guards) => admitSpaceWrite(spaceId, 'edges', () => writeAtReadVersion<EdgeDoc>(spaceId, 'edges', id, ifMatchSeq, async (at) => {
    seq = at.version;
    // The schema stamp rides `$set`/`$unset`, so the answer below carries it; only when the row it lands on is the one validated (DI-4).
    const stamp = stampOpIfUnmoved(at, existing.seq ?? null, write, check);
    foldStampOp(stamp, $set, $unset);
    // The converted value, likewise, of the row this attempt lands on: a row that moved holds other properties than the ones read above. (A re-key
    // moves the row only while it still holds the version it was read at, so its value, folded above and carried in `alsoSet`, is of that row.)
    if (!await foldConvertedAtLanding(spaceId, at, existing, write, 'edge',
      () => collection.findOne(asFilter<EdgeDoc>(writeFilterFor(id, { readSeq: at.readSeq })), { projection: CONVERTED_READ }), $set, $unset,
      landedEraOf(spaceId, write, 'edge'))) return null;
    const guardOps = guardOpsOf(stamped);
    const updateOp: Record<string, unknown> = { $set: { ...$set, ...guardOps.set, ...at.patch } };
    const unset = { ...$unset, ...guardOps.unset };
    if (Object.keys(unset).length > 0) updateOp['$unset'] = unset;
    return collection.findOneAndUpdate(
      asFilter<EdgeDoc>(writeFilterFor(id, { readSeq: at.readSeq, ifMatchSeq })),
      asUpdate<EdgeDoc>(updateOp),
      { returnDocument: 'before' },
    );
  }, 'edge.update')) as Promise<EdgeDoc | null>;
  const beforeWrite = restamp ? await writeRelabel(spaceId, relabelTarget, guards, writeInPlace, classify) : await writeInPlace();
  brainWriteSeqTotal.labels({
    collection: 'edges',
    outcome: writeOutcome(!!beforeWrite, ifMatchSeq !== undefined, !!beforeWrite && beforeWrite.seq !== existing.seq),
  }).inc();
  // Nothing matched, so nothing was written; the response below is built from `existing`.
  if (!beforeWrite) return null;
  if (kindChanged) await refuseEdgeToGoneEntity(spaceId, recordAfterPatch(existing, $set, $unset) as unknown as EdgeDoc);   // Q-305

  // The answer carries the schema stamp as the write left it (`carryStamp`).
  const result = carryStamp({
    ...withDeclaredEnds(existing, relabel),
    label: newLabel,
    tags: newTags,
    updatedAt: now,
    seq,
    ...(updates.description !== undefined ? { description: newDesc } : {}),
    // Same `in` test as the write above. `applyDeleteFields` runs over this object a few lines down and would have
    // removed the key anyway, so this was right by accident rather than by decision — and an accident that agrees
    // with the write only while both stay wrong the same way.
    ...(!('properties' in $unset) && (updates.properties !== undefined || deleteFieldsPaths) ? { properties: newProps } : {}),
    ...(updates.type !== undefined ? { type: newType } : {}),
    ...(updates.weight !== undefined ? { weight: newWeight } : {}),
    ...(period.validFrom !== undefined ? { validFrom: newValidFrom } : {}),
    ...(period.validUntil !== undefined ? { validUntil: newValidUntil } : {}),
  } as EdgeDoc, $set, $unset);
  if ('_expireAt' in $set) result._expireAt = $set['_expireAt'] as Date;
  else if ('_expireAt' in $unset) delete (result as { _expireAt?: unknown })._expireAt;

  // Apply deleteFields to the returned doc for consistency
  if (deleteFieldsPaths && deleteFieldsPaths.length > 0) {
    applyDeleteFields(result as unknown as Record<string, unknown>, deleteFieldsPaths);
  }

  // Toggling exclusion always ends in an embed job, and the job handles BOTH directions — it unsets
  // the vector when the flag is on and computes one when it is off. So this path never has to know
  // which way the toggle went, which is what keeps the rule in one place.
  // ONE enqueue, unconditionally, for every successful update: recompute the text from the record as
  // STORED, and honour excludeFromVectorSearch in whichever direction it moved. See the entity update and
  // `embedStoredRecord` for why this replaced an inline embed built from a stale read.
  await enqueueEmbedJob(spaceId, 'edge', result._id, { priority: EMBED_PRIORITY.write });
  if (actor) emitWebhookEvent({ event: 'edge.updated', spaceId, entry: eventEntryOf(result), ...actor });
  return result;
}
