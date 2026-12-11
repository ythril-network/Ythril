/**
 * Edge CRUD routes (/api/brain/spaces/:spaceId/edges).
 *
 * Split out of the api/brain.ts monolith (A17.3); handlers are unchanged.
 */
import { Router } from 'express';
import { shapeError } from '../../brain/write-shape.js';
import { assertRefs, assertRefsResolve, edgeEndpointKind } from '../../brain/entity-refs.js';
import { REF_KINDS, isRefKind } from '../../config/types-knowledge.js';
import type { RefKind } from '../../config/types-knowledge.js';
import { requireSpaceAuth, denyReadOnly } from '../../auth/middleware.js';
import { applyJudgment } from './_judged-write.js';
import { answerUnknownWriteFields, atLeastOneFieldRefusal, carriesAnyAcceptedField } from '../../contract/write-accepts.js';
import { globalRateLimit } from '../../rate-limit/middleware.js';
import { deleteEdge, upsertEdge, getEdgeById, updateEdgeById } from '../../brain/edges.js';
import { edgeIdentityTakenAnswer } from '../../brain/edge-rekey.js';
import { relabelSentAs, type NormalisedFrom } from '../../brain/write-plan/edge-declared-form.js';
import { readMetaForWrite } from '../../spaces/schema-stamp.js';
import { labelReadingsFor } from '../../spaces/schema-closure-memo.js';
import { validateDeleteFields } from '../../brain/delete-fields.js';
import { isStrictLinkage } from '../../spaces/space-lookup.js';
import { findFirstAcrossMembers } from '../../spaces/across-members.js';
import { writeSpaceOf, answeredUnknownSpace } from '../write-target-answer.js';
import { webhookToken, ttlDaysFromBody, ttlDaysError, ifMatchFromRequest, preconditionFailedBody } from './_shared.js';
import { connectionRefusalAnswer, writeWarningFields, type UpdateValidation } from '../../brain/write-validation.js';
import { parseRecordSuppression } from '../../brain/suppress-embeddings.js';
import { parseRecordSuperseded } from '../../brain/record-flag.js';
import { sendReadFailure } from './_read-failure.js';

export const edgesRouter = Router();

// POST /api/brain/spaces/:spaceId/edges — create/upsert an edge
// What a body may carry is `acceptedWriteKeys('edge.create')`: the paired tool's own schema, not a list kept beside this route.
edgesRouter.post('/spaces/:spaceId/edges', globalRateLimit, requireSpaceAuth, denyReadOnly, async (req, res) => {
  const spaceId = req.params['spaceId'] as string;
  if (answeredUnknownSpace(req, res, spaceId)) return;
  if (writeSpaceOf(req, res, spaceId) === null) return;
  // The unknown-field judge: after the target is resolved and before any other check (see `_judged-write.ts`).
  if (applyJudgment(res, answerUnknownWriteFields(req.body, 'edge.create', spaceId, 'rest'))) return;
  const { from, to, label, weight, type, description, properties, tags, fromKind, toKind, validFrom, validUntil } = req.body ?? {};
  if (!from || typeof from !== 'string') {
    res.status(400).json({ error: '`from` string required' });
    return;
  }
  // `from` is resolved below together with `to`, so both ends are reported at once rather than
  // making the caller fix one, retry, and discover the other.
  if (!to || typeof to !== 'string') {
    res.status(400).json({ error: '`to` string required' });
    return;
  }
  /*
   * The endpoint kinds are validated BEFORE strict linkage runs, and unconditionally — a kind that is not one
   * of the four is a malformed request in every space, strict or not, and letting it through would store a
   * value nothing can resolve.
   */
  for (const [field, value] of [['fromKind', fromKind], ['toKind', toKind]] as const) {
    if (value === undefined) continue;
    if (!isRefKind(value)) {
      res.status(400).json({ error: `\`${field}\` must be one of: ${REF_KINDS.join(', ')}` });
      return;
    }
  }
  if (isStrictLinkage(spaceId)) {
    try {
      // Each endpoint is held to the shape its own kind names. Passing `'entity'` here regardless — which is what
      // this did — would refuse every file-ended edge with "expects entity IDs (UUID v4)". That the ends EXIST is
      // `edgeRefusal`'s, asked inside `upsertEdge` with the schema, so this door, the MCP tool, the batch and an
      // inline edge refuse a dangling end by one function.
      assertRefs('from', edgeEndpointKind(fromKind as RefKind | undefined), [from as string]);
      assertRefs('to', edgeEndpointKind(toKind as RefKind | undefined), [to as string]);
    } catch (err) {
      sendReadFailure(res, 'brain POST /spaces/:spaceId/edges (reference check)', err);
      return;
    }
  }
  if (!label || typeof label !== 'string') {
    res.status(400).json({ error: '`label` string required' });
    return;
  }
  if (weight !== undefined && typeof weight !== 'number') {
    res.status(400).json({ error: '`weight` must be a number' });
    return;
  }
  if (type !== undefined && typeof type !== 'string') {
    res.status(400).json({ error: '`type` must be a string' });
    return;
  }
  if (description !== undefined && typeof description !== 'string') {
    res.status(400).json({ error: '`description` must be a string' });
    return;
  }
  if (tags !== undefined && (!Array.isArray(tags) || tags.some((t: unknown) => typeof t !== 'string'))) {
    res.status(400).json({ error: '`tags` must be an array of strings' });
    return;
  }
  const safeProps: Record<string, string | number | boolean> | undefined =
    properties != null && typeof properties === 'object' && !Array.isArray(properties)
      ? (properties as Record<string, string | number | boolean>)
      : undefined;
  const safeTags: string[] | undefined = Array.isArray(tags) ? tags : undefined;

  const ttlErr = ttlDaysError(req.body);
  if (ttlErr) { res.status(400).json({ error: ttlErr }); return; }
  // `W-14`..`W-22`: what a VALUE must look like, from the one table this door and its twin both read.
  // AFTER the checks above, so every refusal this door already made keeps its own wording; this catches
  // only what used to get through. Requiredness stays above — a create demands its fields, an update
  // must not.
  const shapeErr = shapeError('edge', req.body);
  if (shapeErr) { res.status(400).json({ error: shapeErr }); return; }

  // `waitForEmbedding` (default false): the vector is normally computed by the embedding queue
  // moments after this returns. Pass true when the caller will search for, scan, or compare what it
  // just wrote — none of those can see a record that has no vector yet.
  const waitForEmbedding = req.body?.waitForEmbedding;
  if (waitForEmbedding !== undefined && typeof waitForEmbedding !== 'boolean') {
    res.status(400).json({ error: '`waitForEmbedding` must be a boolean' });
    return;
  }
  /*
   * The schema check lives in `upsertEdge` now, not here — and so does a missing end under `strictLinkage`, one
   * refusal (`edgeRefusal`) with the schema's, so a dangling end answers the documented `schema_violation` body
   * (`connectionRefusalAnswer`, below) rather than this route's own `{ error }`.
   *
   * It sat at this route and at the MCP tool — one rule written twice, and reachable around both:
   * `api/contradictions.ts` and `brain/bulk.ts` called `upsertEdge` directly and were never checked. Owner's
   * ruling, 2026-08-29: the write function validates. `onValidation` hands the classification back so this
   * response keeps its exact shape without a second `findEdgeByTriplet`.
   */
  let check: UpdateValidation | undefined;
  let normalisedFrom: NormalisedFrom | undefined;
  let edge;
  try {
    const supCreate = parseRecordSuppression(req.body);
    if (!supCreate.ok) { res.status(400).json({ error: supCreate.error }); return; }
    const createSuppress = supCreate.value;
    const susCreate = parseRecordSuperseded(req.body);
    if (!susCreate.ok) { res.status(400).json({ error: susCreate.error }); return; }
    const createSuperseded = susCreate.value;
    edge = await upsertEdge(
      spaceId, from.trim(), to.trim(), label.trim(), weight, type?.trim(),
      typeof description === 'string' ? description : undefined, safeProps, safeTags,
      webhookToken(req), ttlDaysFromBody(req.body),
      {
        ...(waitForEmbedding === true ? { waitForEmbedding: true } : {}),
        // The record tier, which no create path stated until 2026-09-02 — see `dupeCheckOptsFromBody`, which
        // is where the other three routes get it. This one builds its options inline.
        ...(createSuppress !== undefined ? { suppressEmbeddings: createSuppress } : {}),
        ...(createSuperseded !== undefined ? { superseded: createSuperseded } : {}),
        ...(fromKind !== undefined ? { fromKind: fromKind as RefKind } : {}),
        ...(toKind !== undefined ? { toKind: toKind as RefKind } : {}),
        // Q-877: as sent (the shape table above refused a bound that is no instant); the planner stores the normalised form.
        ...(validFrom !== undefined ? { validFrom: validFrom as string } : {}),
        ...(validUntil !== undefined ? { validUntil: validUntil as string } : {}),
        onValidation: c => { check = c; },
        onNormalised: n => { normalisedFrom = n; },
      },
    );
  } catch (err) {
    const refused = connectionRefusalAnswer(err, 'create');
    if (refused) { res.status(refused.status).json(refused.body); return; }
    throw err;
  }
  const result: Record<string, unknown> = { ...edge };
  // Q-767: stored as the declared edge (an inverse name, a symmetric reverse): the label and ends this request sent.
  if (normalisedFrom) result['normalisedFrom'] = normalisedFrom;
  // The schema warnings a `warn` space produces; the unknown-field rows are put in front of them by the answer's decoration.
  Object.assign(result, writeWarningFields(check?.warnings ?? []));
  res.status(201).json(result);
});

// DELETE /api/brain/spaces/:spaceId/edges/:id
edgesRouter.delete('/spaces/:spaceId/edges/:id', globalRateLimit, requireSpaceAuth, denyReadOnly, async (req, res) => {
  const spaceId = req.params['spaceId'] as string;
  const id = req.params['id'] as string;
  // ONE space, resolved as every write resolves its target: the path judge refuses a view on a write door, so there are no members to walk.
  const target = writeSpaceOf(req, res, spaceId);
  if (target === null) return;
  const deleted = await deleteEdge(target, id, webhookToken(req));
  if (deleted) { res.status(204).end(); return; }
  res.status(404).json({ error: 'Edge not found' });
});

// PATCH /api/brain/spaces/:spaceId/edges/:id — partial update an edge by ID
// What a body may carry is `acceptedWriteKeys('edge.update')` (the id is the path's, so it is not among them).
edgesRouter.patch('/spaces/:spaceId/edges/:id', globalRateLimit, requireSpaceAuth, denyReadOnly, async (req, res) => {
  const spaceId = req.params['spaceId'] as string;
  const id = req.params['id'] as string;
  if (answeredUnknownSpace(req, res, spaceId)) return;
  if (writeSpaceOf(req, res, spaceId) === null) return;
  // `If-Match` is a transport precondition (MCP has no headers), so it is answered ahead of the judge; nothing that reads the BODY is.
  const ifMatch = ifMatchFromRequest(req);
  if (!ifMatch.ok) { res.status(400).json({ error: ifMatch.error }); return; }
  if (applyJudgment(res, answerUnknownWriteFields(req.body, 'edge.update', spaceId, 'rest'))) return;
  const { label, description, tags, properties, weight, type, deleteFields, fromKind, toKind, validFrom, validUntil } = req.body ?? {};
  // Validate deleteFields
  const dfResult = validateDeleteFields(deleteFields);
  if (!dfResult.ok) { res.status(400).json({ error: dfResult.error }); return; }
  const ttlErr = ttlDaysError(req.body);
  if (ttlErr) { res.status(400).json({ error: ttlErr }); return; }
  // `W-14`..`W-22`: what a VALUE must look like, from the one table this door and its twin both read.
  // AFTER the checks above, so every refusal this door already made keeps its own wording; this catches
  // only what used to get through. Requiredness stays above — a create demands its fields, an update
  // must not.
  const shapeErr = shapeError('edge', req.body);
  if (shapeErr) { res.status(400).json({ error: shapeErr }); return; }
  const dfPaths: string[] | undefined = Array.isArray(deleteFields) && deleteFields.length > 0 ? deleteFields : undefined;
  const updates: Parameters<typeof updateEdgeById>[2] = {};
  // Q-877: as sent (the shape table above refused a bound that is no instant); the writer normalises it and judges it against the stored period.
  if (validFrom !== undefined) updates.validFrom = validFrom as string;
  if (validUntil !== undefined) updates.validUntil = validUntil as string;
  if (label !== undefined) {
    if (typeof label !== 'string' || !label.trim()) { res.status(400).json({ error: '`label` must be a non-empty string' }); return; }
    updates.label = label.trim();
  }
  if (description !== undefined) {
    if (typeof description !== 'string') { res.status(400).json({ error: '`description` must be a string' }); return; }
    updates.description = description;
  }
  if (tags !== undefined) {
    if (!Array.isArray(tags) || tags.some((t: unknown) => typeof t !== 'string')) { res.status(400).json({ error: '`tags` must be an array of strings' }); return; }
    updates.tags = tags;
  }
  if (properties !== undefined) {
    if (typeof properties !== 'object' || properties === null || Array.isArray(properties)) { res.status(400).json({ error: '`properties` must be a plain object' }); return; }
    updates.properties = properties as Record<string, string | number | boolean>;
  }
  if (weight !== undefined) {
    if (typeof weight !== 'number') { res.status(400).json({ error: '`weight` must be a number' }); return; }
    updates.weight = weight;
  }
  if (type !== undefined) {
    if (typeof type !== 'string') { res.status(400).json({ error: '`type` must be a string' }); return; }
    updates.type = type.trim();
  }
  // Correcting the kind of an endpoint, with the same refusal text and the same allowed set as the create
  // door — a `400` on one door and a silent default on the other makes the behaviour depend on which client
  // the caller picked.
  for (const [field, value] of [['fromKind', fromKind], ['toKind', toKind]] as const) {
    if (value === undefined) continue;
    if (!isRefKind(value)) {
      res.status(400).json({ error: `\`${field}\` must be one of: ${REF_KINDS.join(', ')}` });
      return;
    }
    updates[field] = value as RefKind;
  }
  /*
   * `W-17`: A CHANGED KIND RE-RESOLVES THE ENDPOINT IT DESCRIBES.
   *
   * The create door resolves each end in the collection its kind names. This door checked the kind ENUM
   * and stored it unresolved — so `PATCH {"fromKind": "file"}` on an entity-to-entity edge answered 200,
   * and the edge then claimed its `from` was a file path while holding an entity UUID.
   *
   * **It is invisible to every graph read**, because name enrichment and `traverse` both look in the
   * collection the kind names and find nothing there. The block above says it matches the create door
   * *"with the same refusal text and the same allowed set"*, which was true of the enum and silently not
   * of the resolution.
   *
   * The ENDPOINT comes from the stored edge, because this door does not accept `from`/`to`: an edge whose
   * end changed is a different relationship, and the way to make one is a delete and an upsert.
   */
  if (isStrictLinkage(spaceId) && (updates.fromKind !== undefined || updates.toKind !== undefined)) {
    const stored = await findFirstAcrossMembers([spaceId], async mid => await getEdgeById(mid, id));
    if (stored) {
      try {
        if (updates.fromKind !== undefined) {
          await assertRefsResolve(spaceId, 'from', updates.fromKind, [stored.from]);
        }
        if (updates.toKind !== undefined) {
          await assertRefsResolve(spaceId, 'to', updates.toKind, [stored.to]);
        }
      } catch (err) {
        // A missing reference is the caller's 400; a store failure under the lookup is the store's (bundle-30 I12).
        sendReadFailure(res, 'brain PATCH /spaces/:spaceId/edges/:id (reference check)', err);
        return;
      }
    }
  }
  // A boolean, and the ONLY field a caller may send on its own — retiring a record from vector search is a
  // complete edit in itself. It was wired into the update functions and into no PATCH handler, so it
  // shipped unreachable over REST; a caller sending it alone was told they had sent no fields at all.
  const sup = parseRecordSuppression(req.body);
  if (!sup.ok) { res.status(400).json({ error: sup.error }); return; }
  if (sup.value !== undefined) updates.suppressEmbeddings = sup.value;
  const sus = parseRecordSuperseded(req.body);
  if (!sus.ok) { res.status(400).json({ error: sus.error }); return; }
  if (sus.value !== undefined) updates.superseded = sus.value;
  // PRESENCE of any field the write takes (`ttlDays: null` and `deleteFields` included), from the one accepted set; the sentence names it.
  if (!carriesAnyAcceptedField(req.body, 'edge.update')) { res.status(400).json({ error: atLeastOneFieldRefusal('edge.update') }); return; }
  const memberIds = [spaceId];
  for (const mid of memberIds) {
    // Validate the edge AS IT WILL BE, on every patch — not only when `deleteFields` is present. That
    // branch used to be the whole of update validation, so a patch that moved `label` outside the
    // allowlist wrote a value the same space rejects at create time. One read, shared with the audit
    // snapshot below.
    const existing = await getEdgeById(mid, id);
    if (!existing) continue;
    /*
     * The schema check moved into `updateEdgeById`, which validates the record it is about to store rather
     * than a rebuilt simulation of it. The 422 is preserved.
     */
    // Snapshot for the audit change list, from the read above — see the note in facts.ts.
    let updated;
    let updateCheck: UpdateValidation | undefined;
    try {
      updated = await updateEdgeById(mid, id, updates, dfPaths, webhookToken(req), ttlDaysFromBody(req.body), ifMatch.seq,
        c => { updateCheck = c; });
    } catch (err) {
      const refused = connectionRefusalAnswer(err, 'update');
      if (refused) { res.status(refused.status).json(refused.body); return; }
      /*
       * A label change moves the edge onto the id its new identity derives, and that id may already be
       * taken by another edge. It is a CALLER error — they named a relationship that exists — so it is a
       * 409, not the 500 an unhandled throw would produce. `04b-graph-api.md` promises this is "refused with
       * an explanatory error rather than surfaced as an index violation. The MCP door answers the same.
       */
      const taken = edgeIdentityTakenAnswer(err);
      if (taken) { res.status(taken.status).json(taken.body); return; }
      throw err;
    }
    if (updated) {
      req.auditSnapshots = { before: existing ?? {}, after: updated };
      // The `warnings` array an update response did not have — see the facts route, where the
      // reasoning is written out. A warn-mode space reported on a create and said nothing on an edit.
      const updateWarnings = updateCheck?.warnings ?? [];
      // Q-767: a relabel onto an inverse name is stored as the declared edge, its ends swapped; the answer says what was asked (as `update_edge`).
      const normalisedFrom = relabelSentAs(labelReadingsFor(readMetaForWrite(mid)), updates.label, updated);
      res.json({ ...updated, ...(normalisedFrom ? { normalisedFrom } : {}), ...(updateWarnings.length > 0 ? writeWarningFields(updateWarnings) : {}) });
      return;
    }
    // See the note in entities.ts: with a precondition in play, a write that matched nothing is a 412
    // and must not fall through to the next member space.
    if (ifMatch.seq !== undefined) {
      res.status(412).json(preconditionFailedBody('edge', (await getEdgeById(mid, id))?.seq));
      return;
    }
  }
  res.status(404).json({ error: 'Edge not found' });
});

