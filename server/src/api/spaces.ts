import { isDeepStrictEqual } from 'node:util';
import { Router } from 'express';
import { voteOnSchemaEditIfNetworked, unitStampsOfOwnTypeEdit, type WriteCaller } from '../spaces/meta-update.js';
import { unitStampPrice, type UnitStampPlan } from '../spaces/schema-convert-acts.js';
import { countUnitStamps, unitStampAnswer } from '../spaces/unit-stamp-count.js';
import { commitOwnMetaEdit, withType, withoutType, layerEdgeTypesOf } from '../spaces/effective-meta.js';
import { recordRenames, rdfIsOn } from '@ythril-network/schema/internal';
import { restartSchemaConvertInTurn, useSchemaConvertRuns } from '../sync/governance.js';
import { schemaConvertCallerOf } from '../spaces/schema-convert-terms.js';
import { followMetaChangesWithUnitStamps } from '../spaces/unit-stamp-start.js';
import {
  startSchemaConvertRun, restartSchemaConvertRun, typesToConvert, schemaConvertStatus, wakeSchemaConvertWatcher,
} from '../spaces/schema-convert-run.js';

// `Q-746`: the conversion run, handed to the module every schema save and passed round starts it through. Wired HERE, by a module the server always
// loads and no member of the large import cycle reaches: the run module reaches governance through the sync engine, so wiring it from inside that
// cycle (governance, the planner) would draw the run module into it (`SchemaConvertRuns`).
useSchemaConvertRuns({
  start: startSchemaConvertRun, restart: restartSchemaConvertRun, typesToConvert, status: schemaConvertStatus, wake: wakeSchemaConvertWatcher,
});
// Q-1002: a changed usual unit starts its stamp run from every door that changes the meta (`unit-stamp-start.ts`), wired here for the same reason.
followMetaChangesWithUnitStamps();
import { registerReembedRoute } from './spaces-reembed.js';
import { registerActivityResetRoute } from './spaces-activity.js';
import { registerFileStampReportRoute } from './spaces-file-stamp-report.js';
import { registerEntityTypeStatsRoute } from './entity-type-stats.js';
import {
  requireAuth, requireSpaceAuthScoped, requireSpaceAuthMfaScoped, requireAdminMfa, requireAdminMfaScoped,
  requireAdminOrSpaceAdminMfaScoped, denyReadOnly, requireCreateSpacesMfa, isInstanceAdmin,
} from '../auth/middleware.js';
import { globalRateLimit } from '../rate-limit/middleware.js';
import { editorScopeFor } from '../auth/editor-scope.js';
import { getConfig, saveConfig, getDocumentProcessingConfig, getMediaEmbeddingConfig, getStorageConfig } from '../config/loader.js';
import { proposeRound, ownSpaceRoundInProgress } from '../networks/propose-round.js';
import { actsLocallyOn } from '../networks/network-role.js';
import { networksHolding } from '../spaces/wipe-vote.js';
import { awaitDoorRounds, openedRound, repeatedRound } from '../spaces/door-acts.js';
import { deleteSpaceLocally, deletionAnswer } from '../spaces/space-deletion.js';
import { localToRemote } from '../sync/space-map.js';
import { spaceForWire } from '../spaces/space-for-wire.js';
import { renameSpaceAct } from '../spaces/rename.js';
import { reorderSpaces, unknownWriteFieldsToReport, spaceActPendingField } from '../spaces/spaces.js';
import { checkMetaPrecondition, preconditionErrorBody } from '../spaces/meta-precondition.js';
import { gatherCompletenessFacts, scoreCompleteness } from '../spaces/completeness.js';
import { usageIsComplete } from '../quota/quota.js';
import { measureListingUsage, spaceUsageFields } from '../spaces/space-usage.js';
import { countRecordsOfSpaces } from '../spaces/space-counts.js';
import { readSpacesOfRequest } from '../spaces/read-scope.js';
import { spaceMetaAnswer, META_RESOLVE_DEFAULT } from '../spaces/space-meta-answer.js';
import { isNetworkSyncing } from '../sync/engine.js';
import { spaceNetworkInfo } from '../spaces/network-status.js';
import { z } from 'zod';
import { log, peerText, NAME_QUOTED, refusalOfParse } from '../util/log.js';
import { notFoundSentence } from '../util/errors.js';
import { reconcileSpaceSearchIndexes } from '../spaces/search-index-presence.js';
import { searchReadinessSnapshot, isSearchDown } from '../spaces/search-readiness.js';
import type { SpaceMeta, KnowledgeType } from '../config/types.js';
import { KNOWLEDGE_TYPES } from '../config/types.js';
import { writeFile as writeSpaceFile } from '../files/files.js';
import {
  TypeSchemasZ,
  typeSchemasRefusal,
  typeSchemasRefusalBody,
  parseTypeSchema, withTypeSchemas, parseSpaceMeta,
  DeleteSpaceBody, RenameSpaceBody, ReorderSpacesBody, PutSchemaBody,
} from '../spaces/body-schemas.js';
import { reservedEdgeNames } from '../spaces/reserved-edge-names.js';
import { requireSettingsFields, singleTypeEditBody } from '../auth/require-settings-fields.js';
import { termClashRefusalOfOwnTypeEdit, carriesRefusalOfOwnTypeEdit } from '../spaces/meta-update.js';
import { writeSpaceMeta } from '../spaces/space-meta-write-act.js';
import { describeFieldRequirement } from '../auth/space-field-rights.js';
import { schemaRoomRefusal } from '../spaces/schema-room.js';
import { storedWithoutAsking } from '../quota/space-room.js';
import { beginSchemaValidate } from '../spaces/schema-validate-door.js';
import { refuseFaceWidthChange } from '../spaces/face-width-change.js';
import { planSpaceCreate, applySpaceCreate } from '../spaces/space-create.js';
import { HELD_RENAME_STATUS, heldRenameRefusal } from '../spaces/space-op-marker.js';
import type { TokenRights } from '../config/rights-shape.js';
import { sendCaughtFailure, sendStoreFailure, sendRetryAfter } from './send-failure.js';
import { answeredUnknownSpace, sendLostSpace } from './write-target-answer.js';

export const spacesRouter = Router();

/** The status of a schema body whose meta, merged over what the space already holds, does not parse: the parse answers before any declaration is judged. */
const MERGED_META_UNREADABLE = 400;

// POST /api/spaces/:id/rebuild-indexes
//
// The repair operation for "semantic recall returns nothing". Until this existed there was NO way to
// recreate a space's vector search indexes: `POST .../reindex` only re-embeds documents, so an operator
// could reindex the entire space, watch every record be processed, and still get zero results. The only
// paths that ever built an index were creating a space and — by accident — editing its type schemas.
//
// Restoring a backup used to leave exactly that state (the restore drops collections, which destroys
// their indexes); that is now repaired automatically, but a manual lever still matters for any other
// way an index can go missing, and for verifying a recovery.
//
// Deliberately `force`: the caller is here because something is wrong, so the "definition already
// matches" shortcut is not to be trusted — a stale entry that mongot has not yet collected would make
// the repair silently do nothing.
spacesRouter.post('/:id/rebuild-indexes', globalRateLimit, requireSpaceAuthMfaScoped('id'), denyReadOnly, async (req, res) => {
  const spaceId = req.params['id'] as string;
  if (answeredUnknownSpace(req, res, spaceId)) return;
  try {
    // Not awaiting READY: a rebuild over a large space takes minutes and would time out the request.
    // Recall returns empty until the build completes — that gap is why this lives in the danger zone.
    // Only the collections holding a record get indexes rebuilt; an empty one needs none (Q-165).
    await reconcileSpaceSearchIndexes(spaceId, { waitForReady: false, force: true });
    res.json({ ok: true, spaceId, status: 'rebuilding' });
  } catch (err) {
    sendCaughtFailure(res, `POST /api/spaces/${spaceId}/rebuild-indexes`, err);
  }
});

registerReembedRoute(spacesRouter);
registerActivityResetRoute(spacesRouter);
registerFileStampReportRoute(spacesRouter);
registerEntityTypeStatsRoute(spacesRouter);

// PATCH /api/spaces/:id/rename
spacesRouter.patch('/:id/rename', globalRateLimit, requireAdminOrSpaceAdminMfaScoped('id'), async (req, res) => {
  const oldId = req.params['id'] as string;
  const parsed = RenameSpaceBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json(refusalOfParse(parsed.error));
    return;
  }
  // The rename IS the change, so the snapshot is just the two ids. Set before the attempt and only read
  // by the audit middleware on a <400 response, so a failed rename records nothing.
  req.auditSnapshots = { before: { id: oldId }, after: { id: parsed.data.newId } };

  // One mapping from a failed rename to its status, shared with the `space_rename` tool (Q-139).
  const r = await renameSpaceAct(oldId, parsed.data);
  if (r.status === 200) { res.json({ space: spaceForWire(r.space) }); return; }
  if (r.status === UNAVAILABLE) {
    sendRetryAfter(res, r.retryAfterSeconds);
    res.status(UNAVAILABLE).json({ error: r.error, code: r.code, retryable: true });
    return;
  }
  res.status(r.status).json(r.code ? { error: r.error, code: r.code } : { error: r.error });
});

// POST /api/spaces/reorder
spacesRouter.post('/reorder', globalRateLimit, requireAdminMfa, (req, res) => {
  const parsed = ReorderSpacesBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json(refusalOfParse(parsed.error));
    return;
  }
  // The route's own check, not a refinement of the body: a refinement answers with the code `custom`, and a caller reads this one.
  const { ids } = parsed.data;
  const repeated = ids.find((id, i) => ids.indexOf(id) !== i);
  if (repeated !== undefined) {
    res.status(400).json({ error: `ids names space '${peerText(repeated, { max: NAME_QUOTED })}' more than once; name each space once`, code: 'space_id_repeated' });
    return;
  }
  const reordered = reorderSpaces(ids);
  if (!reordered) {
    res.status(400).json({ error: 'One or more space IDs not found' });
    return;
  }
  res.json({ spaces: reordered.map(space => ({
    id: space.id, label: space.label, builtIn: space.builtIn, folders: space.folders,
    maxGiB: space.maxGiB, flex: space.flex,
  })) });
});

// GET /api/spaces
spacesRouter.get('/', globalRateLimit, requireAuth, async (req, res) => {
  const cfg = getConfig();

  /**
   * Respect token space-scope: a scoped token sees only the spaces it reaches. The MATRIX decides.
   *
   * This asked `'spaces' in req.authToken`, which stopped being true for every PAT the moment the field was
   * deleted — so the guard silently became "unrestricted" and the listing showed every space on the instance
   * to a token scoped to one. That is the fourth instance of one shape this release, and the first I caused
   * rather than found: a legacy read that answers "no restriction" once the thing it reads is gone.
   *
   * `editorScopeFor` is the resolution every other scope decision uses — matrix first, the allowlist only
   * for a record carrying no matrix, and `undefined` for genuinely unrestricted.
   */
  const tokenSpaces = editorScopeFor(req.authToken);
  const visibleSpaces = tokenSpaces
    ? cfg.spaces.filter(s => tokenSpaces.includes(s.id))
    : cfg.spaces;

  /*
   * What each space holds, through the shared measurement — so MCP's `list_spaces` reports the same figures from
   * the same code rather than not reporting them at all, which is what it did while `help()` told callers to
   * look here for them.
   *
   * The old comment said "falls back to 0 on error", and that fallback was the defect: a space whose files
   * directory the process cannot list showed 0 GiB used, which is also what an empty space shows. The Brain
   * overview's usage bar then read 0% against a quota that was being approached. `incomplete` is what separates
   * a total from a floor.
   *
   * With storage limits set the instance figure comes from the same measurement (Q-1039): read apart, it was measured with no age after
   * the per-space walk, so every overview load walked every space's files twice. Resolved, not raw: `getStorageConfig()` applies the
   * env pins, and `lockedByInfra` is what lets the Settings page render a host-imposed limit read-only.
   */
  const resolvedStorage = getStorageConfig();
  const listingUsage = await measureListingUsage(visibleSpaces.map(sp => sp.id), { instance: !!resolvedStorage });
  const usageBySpaceId = listingUsage.bySpace;

  // Optional per-space entity/fact/edge/chrono counts (?counts=true)
  const includeCounts = req.query['counts'] === 'true';
  // A space whose count failed is listed with no `counts` and named in `countsIncomplete` beside the list (Q-332): never
  // answered as an empty space, and never failing the listing. MCP `list_spaces` answers the same through the same function.
  const counted = includeCounts
    ? await countRecordsOfSpaces(visibleSpaces.map(s => ({ id: s.id, memberIds: readSpacesOfRequest(req, s.id) })))
    : undefined;

  // Read once per request; applied per space below, inside the per-token visible-spaces map, so a scoped token is
  // told about its own spaces only. Derived, never stored and never replicated: it would be stale the moment
  // search returned.
  const search = searchReadinessSnapshot();
  const searchDown = isSearchDown(search);
  const spaces = visibleSpaces.map((space) => {
    const { id, label, builtIn, folders, maxGiB, flex, meta, dupeRules, dupeMergeSurvivor, dupeRulesOnInsert, recordTtlDays, documentExtraction, imageAnalysis, audioAnalysis, videoAnalysis, textAnalysis, indexStatus } = space;
    // Q-320: THIS instance's answer to an unknown write field, read back like the neighbouring settings — `'refuse'`, absent when warn.
    const unknownWriteFields = unknownWriteFieldsToReport(space);
    const actPending = spaceActPendingField(cfg, id, req.authToken as Parameters<typeof spaceActPendingField>[2]);
    return {
    id, label, builtIn, folders, maxGiB, flex, ...(actPending ? { actPending } : {}),
    // `usageIncomplete` is among them only when the figure is a FLOOR. An absent field means the measurement was whole, which is the
    // same convention the storage metric uses — a caller that ignores this field is not silently misled about
    // a healthy space, only about an unreadable one, and that is the case worth a field.
    ...spaceUsageFields(usageBySpaceId.get(id)),
    ...(indexStatus ? { indexStatus } : {}),
    // A space that is `building` because database search is not answering (Q-113): it is not failing and it is not
    // slow, it is waiting. Says so, and since when, so the badge can say why it is not moving.
    ...(searchDown && indexStatus === 'building'
      ? { indexWaiting: true, ...(search.since !== null ? { indexWaitingSince: new Date(search.since).toISOString() } : {}) }
      : {}),
    // Network membership + status for the Brain space-chip indicator (F8).
    ...(spaceNetworkInfo(cfg.networks, id, isNetworkSyncing, cfg.instanceId) ?? {}),
    ...(meta ? { meta: { ...meta, previousVersions: undefined } } : {}),
    ...(dupeRules ? { dupeRules } : {}),
    ...(dupeMergeSurvivor ? { dupeMergeSurvivor } : {}),
    ...(dupeRulesOnInsert ? { dupeRulesOnInsert } : {}),
    ...(recordTtlDays ? { recordTtlDays } : {}),
    ...(documentExtraction ? { documentExtraction } : {}),
    // Only present when the space overrides the instance — an absent field means 'follows the
    // instance', which the UI renders differently from an explicit choice.
    ...(imageAnalysis ? { imageAnalysis } : {}),
    ...(audioAnalysis ? { audioAnalysis } : {}),
    ...(videoAnalysis ? { videoAnalysis } : {}),
    ...(textAnalysis ? { textAnalysis } : {}),
    ...(unknownWriteFields ? { unknownWriteFields } : {}),
    ...(counted?.countsBySpaceId[id] ? { counts: counted.countsBySpaceId[id] } : {}),
    };
  });
  // Include storage usage summary when quota is configured, from the measurement the per-space figures were read from; omitted when
  // that measurement threw (non-fatal, as before).
  const usage = listingUsage.instance;
  const storage: {
    usageGiB?: { files: number; brain: number; total: number };
    limits?: ReturnType<typeof getStorageConfig>;
    usageIncomplete?: { files: string[]; brain: string[] };
  } | undefined = resolvedStorage && usage
    ? {
      usageGiB: usage,
      limits: resolvedStorage,
      // The instance-wide figure carries the same distinction as the per-space one: a refused `dbStats` or an
      // unlistable directory makes these totals a floor, and a hard limit compared against a floor can only
      // under-report. Absent when the measurement was whole.
      ...(usageIsComplete(usage) ? {} : { usageIncomplete: usage.incomplete }),
    }
    : undefined;
  // The instance document-extraction ceiling — the most any space may do. The client uses it to offer
  // only the extraction modes a space could actually reach, so the per-space dropdown can't propose a
  // level the runtime would silently cap. 'auto' means the instance imposes no policy limit.
  const docExtractionCeiling = getDocumentProcessingConfig().mode ?? 'auto';
  // The per-class media-analysis ceilings — the highest level any space may pick for each class.
  // Same contract as docExtractionCeiling: the client offers only levels within each ceiling so a
  // per-space picker can't propose a level the runtime would silently cap. 'auto' = no policy limit.
  // (Config keys images/audio/video/text; the image class is exposed singular to match the space field.)
  const mediaLevels = getMediaEmbeddingConfig().levels ?? {};
  const mediaCeilings = {
    image: mediaLevels.images ?? 'auto',
    audio: mediaLevels.audio ?? 'auto',
    video: mediaLevels.video ?? 'auto',
    text: mediaLevels.text ?? 'auto',
  };
  // The ids a pre-6.0 proxy reserved: told to an instance admin only (a create or join dialog checks a chosen id against them before it submits).
  const retiredSpaceIds = isInstanceAdmin(req.authToken ?? {}) ? [...(cfg.retiredSpaceIds ?? [])] : undefined;
  res.json({ spaces, ...(counted && counted.countsIncomplete.length > 0 ? { countsIncomplete: counted.countsIncomplete } : {}), docExtractionCeiling, mediaCeilings, ...(storage ? { storage } : {}), ...(retiredSpaceIds ? { retiredSpaceIds } : {}) });
});

// POST /api/spaces
// Every refusal — the parse, the two proxy checks, the schema-library `$ref` — and the strict-posture seeding are
// decided by `planSpaceCreate`, so an MCP `save_space` reaches the same rules instead of a weaker copy of them
// (B-2). What stays here is turning an outcome into a status.
//
// `space-create-contract.test.js` pins that chain, including that a refusal leaves NO SPACE BEHIND, and it was proven
// against this handler before the move.
// The createSpaces right, not instance admin (Q-134): the one predicate every creating door asks. MFA stays — it is a
// per-token policy, not an admin property.
spacesRouter.post('/', globalRateLimit, requireCreateSpacesMfa, async (req, res) => {
  const decision = await planSpaceCreate(req.body, req.authToken as WriteCaller | undefined);
  if (!decision.ok) {
    res.status(decision.refusal.status).json(decision.refusal.body);
    return;
  }

  const result = await applySpaceCreate(decision.plan, { tokenId: req.authToken?.id ?? null });
  if (result.outcome === 'conflict') {
    res.status(409).json({ error: result.error });
    return;
  }
  if (result.outcome === 'retry') {
    sendRetryAfter(res, result.retryAfterSeconds);
    res.status(UNAVAILABLE).json({ error: result.error, code: result.code, retryable: true });
    return;
  }
  if (result.outcome === 'failed') {
    res.status(500).json({ error: result.error });
    return;
  }
  res.status(201).json({ space: spaceForWire(result.space) });
});

// PATCH /api/spaces/:id
//
// Every refusal, and every value that has to be normalised before it is stored, is decided by
// `planSpaceMetaUpdate` — so an MCP tool can reach the same rules instead of a weaker copy of them (B-2). What
// stays here is the WRITE and how it is reported: the local settings, the network vote's 202, the peer notify.
//
// `space-meta-update-contract.test.js` pins the chain the planner now owns, including its ORDER, and it was proven
// against this handler before the move.
/*
 * The settings door, and the ONE place its twenty-two fields are authorised.
 *
 * The guard chain is the rung guard rather than `requireAdminOrSpaceAdminMfaScoped`, because most of this body no
 * longer needs the whole space: a `files` writer may set a media level, a `dataQuality` writer may tune a
 * duplicate rule. So that guard answers reach, scope and the second factor, and `requireSettingsFields`
 * answers WHICH FIELDS — see `auth/space-field-rights.ts` for the table and for why it is a table.
 *
 * That means this route FAILS OPEN if a field has no row, which is why the table is asserted total against
 * the zod schemas and why the helper refuses an unknown field rather than allowing it. Two independent
 * answers to one question, deliberately: one fails the build, the other fails the request.
 *
 * The hand-written `maxGiB` check that used to stand here is gone. It said exactly what one row of the
 * table says, and one rule with two implementations is the defect this repository produces most.
 */
spacesRouter.patch('/:id', globalRateLimit, requireSpaceAuthMfaScoped('id'), denyReadOnly,
  requireSettingsFields('id'), async (req, res) => {
  const id = req.params['id'] as string;
  const cfg = getConfig();
  const space = cfg.spaces.find(s => s.id === id);

  // The face gallery's width is refused by STATE, not by surface — it is accepted on this body and declined
  // when the space holds descriptors or its index is already built at another width. Checked HERE rather than
  // in the planner because the planner is synchronous by design and this needs two database reads; the maxGiB
  // guard above sits in the same place for the same reason. See `spaces/face-width-change.ts` for the whole
  // account, including why it is a 409 and not a 400.
  if (space && req.body?.faceDescriptorDims !== undefined
      && typeof req.body.faceDescriptorDims === 'number') {
    const refusal = await refuseFaceWidthChange(id, req.body.faceDescriptorDims, space.faceDescriptorDims);
    if (refusal) {
      res.status(refusal.status).json({ error: refusal.reason });
      return;
    }
  }

  // The chain (field rungs, plan, price, apply) is the settings write act's, the one MCP's doors run too; this door words what it answers.
  const token = req.authToken as (WriteCaller & { rights?: TokenRights }) | undefined;
  const answer = await writeSpaceMeta({
    spaceId: id, body: req.body, ifMatch: req.get('If-Match'),
    caller: { record: token as WriteCaller, rights: token?.rights, instanceAdmin: !!(token && isInstanceAdmin(token)) },
    rateKey: schemaConvertCallerOf(req).rateKey,
  });
  if (answer.kind === 'fields-refused') {
    // Reached only if the middleware's table and the act's ever disagreed: the middleware answers the same fields first, in these words.
    res.status(answer.status).json({ error: `Not allowed to change ${answer.fields.map(describeFieldRequirement).join(', ')}. Each of this space's settings is governed by the area that field belongs to.` });
    return;
  }
  if (answer.kind === 'refused') {
    res.status(answer.status).json(answer.body);
    return;
  }
  if (answer.kind === 'lost') {
    // Only reachable if the space was deleted between the plan and the write.
    sendLostSpace(req, res, id);
    return;
  }
  // The audit middleware records this only on a <400 response, so a refused request logs no change. The snapshot pair was taken before
  // anything was applied, which is what makes the change list honest.
  req.auditSnapshots = answer.audit;
  const { outcome, notice } = answer;
  if (outcome.outcome === 'vote_pending') {
    res.status(202).json({ status: 'vote_pending', rounds: outcome.rounds, message: 'Meta change requires network vote', ...notice });
    return;
  }
  res.json({ space: spaceForWire(outcome.space), ...notice });
});

// PUT /api/spaces/:id/schema — full replacement of the space's typeSchemas.
// Unlike PATCH (which merges types), this completely overwrites `meta.typeSchemas`
// with the supplied value.  Before applying, the previous schema is written to a
// timestamped JSON backup file inside the space so it can be recovered or re-imported.
spacesRouter.put('/:id/schema', globalRateLimit, requireSpaceAuthMfaScoped('id'), denyReadOnly, async (req, res) => {
  const id = req.params['id'] as string;
  const cfg = getConfig();
  const space = cfg.spaces.find(s => s.id === id);
  if (!space) {
    sendLostSpace(req, res, id);
    return;
  }

  // Optimistic concurrency: honour If-Match against the current meta version, if the client sent one.
  // Checked BEFORE the schema backup is written — a rejected write must leave no trace on disk.
  const schemaPrecondition = checkMetaPrecondition(req.get('If-Match'), space.meta?.version ?? 0);
  if (!schemaPrecondition.ok) {
    res.status(schemaPrecondition.status).json(preconditionErrorBody(schemaPrecondition));
    return;
  }

  const parsed = PutSchemaBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json(refusalOfParse(parsed.error));
    return;
  }

  // The meta this leaves is read BEFORE the declarations are judged (fix round 3, H2), as the PATCH planner reads it: a body malformed only beside what the
  // space already holds (the rule count) is the parse's 400, which the docs promise first, never the declaration refusal's 422.
  const leaves = parseSpaceMeta({ ...space.meta, typeSchemas: parsed.data.typeSchemas }, { against: space.meta ?? {} });
  if (!leaves.ok) {
    res.status(MERGED_META_UNREADABLE).json({ error: leaves.message });
    return;
  }

  // Validate any $ref values against the instance schema library: an entry that does not exist, or one filed under ANOTHER kind
  // (`Q-215`), whose fields would never apply; and the edge-label declarations of the map it stores (Q-765). The package's one refusal.
  const refRefusal = typeSchemasRefusal(parsed.data.typeSchemas as z.infer<typeof TypeSchemasZ>,
    { reserved: reservedEdgeNames(), before: space.meta?.typeSchemas, rdf: { before: rdfIsOn(space.meta), after: rdfIsOn(space.meta) }, layerEdges: layerEdgeTypesOf(id) });
  if (refRefusal) {
    res.status(422).json(typeSchemasRefusalBody(refRefusal));
    return;
  }

  // Two terms of an RDF space on one address are refused here as the planner refuses them for PATCH (Q-748 rule 5), before a round opens.
  const clash = termClashRefusalOfOwnTypeEdit(space, parsed.data.typeSchemas as SpaceMeta['typeSchemas'], 'replace');
  if (clash) {
    res.status(clash.status).json(clash.body);
    return;
  }
  // Q-1002: a changed usual unit rewrites every record of its type: the caller pays that price here, and the answer counts the records it keeps.
  // `unitStamps` is set only when the edit adds one, so the key alone decides the price, as on PATCH.
  const notices = unitStampsOfOwnTypeEdit(space, parsed.data.typeSchemas as SpaceMeta['typeSchemas'], 'replace');
  const stamps: UnitStampPlan = { spaceId: id, ...(notices.length > 0 ? { unitStamps: notices } : {}) };

  // The file in which the schema that is replaced is kept: none for one without a type, none when the same schema is sent again, none where a network votes.
  const backup = (): string | undefined => {
    const stored = space.meta?.typeSchemas ?? {};
    if (Object.keys(stored).length === 0 || isDeepStrictEqual(stored, parsed.data.typeSchemas) || networksHolding(id).length > 0) return undefined;
    const content = JSON.stringify({ typeSchemas: stored }, null, 2);
    return content;
  };
  // Room for the schema and that file (Q-981, Q-982): one stored document and the storage limits, asked before the file is written, and before the price:
  // the allowance is spent last, after every refusal of the call (final review, N8).
  const room = await schemaRoomRefusal(id, space.meta, { ...space.meta, typeSchemas: parsed.data.typeSchemas as SpaceMeta['typeSchemas'] }, { backup: Buffer.byteLength(backup() ?? '') });
  if (room) {
    res.status(room.status).json(room.body);
    return;
  }
  const stampPriced = stamps.unitStamps === undefined ? null : await unitStampPrice(schemaConvertCallerOf(req), stamps);
  if (stampPriced) {
    res.status(stampPriced.status).json(stampPriced.body);
    return;
  }
  const unitStamps = await countUnitStamps(id, notices);

  // Q-52: a networked space's schema is the network's to decide, as on PATCH — this answers 202 with the round.
  const voted = await voteOnSchemaEditIfNetworked(id, parsed.data.typeSchemas, 'replace', req.authToken as WriteCaller);
  if (voted) { res.status(voted.status).json(voted.body); return; }
  const previousTypeSchemas = space.meta?.typeSchemas;
  const kept = backup();
  if (kept !== undefined) {
    try {
      const backupTimestamp = new Date().toISOString().replace(/[:.]/g, '-');
      await writeSpaceFile(id, `_schema-backup-${backupTimestamp}.json`, kept);
      storedWithoutAsking(id);   // where the new schema is smaller, nobody was asked for it
    } catch (err) {
      log.warn(`PUT /${id}/schema: could not write schema backup: ${err}`);
      // Non-fatal — proceed with replacement
    }
  }

  // Re-read AFTER the backup write. `space` was found before `await writeSpaceFile` above, and a
  // config reload during that write orphans it — the spread below would then carry the PRE-reload
  // meta, so any concurrent edit to this space's purpose / usageNotes / validationMode is silently
  // dropped on a schema save. Same class as the invite finalize path and #353; cheap to avoid.
  const freshSpace = getConfig().spaces.find(s => s.id === id);
  if (!freshSpace) {
    res.status(409).json({ error: `Space '${id}' was removed while the schema backup was being written` });
    return;
  }

  // Replace the entire typeSchemas (full-replace semantics), through the own definitions (F-39.2) so a space whose
  // meta is rebuilt from network layers keeps the edit.
  // Q-1009 (review of bundle-397, finding 3): a type or property the body names without `renamedFrom` keeps its earlier names, as on PATCH.
  const updated = commitOwnMetaEdit(id, base => recordRenames({
    base, incoming: { typeSchemas: parsed.data.typeSchemas }, merged: withTypeSchemas(base, parsed.data.typeSchemas), steps: [],
  }).meta);
  if (!updated) {
    sendLostSpace(req, res, id);
    return;
  }
  // `Q-746`: this door converts nothing, and an unfinished conversion run is restarted toward the schema it leaves (design 2.1, 5.2).
  await restartSchemaConvertInTurn([id]);
  // Full-replace: `previousTypeSchemas` was read before the write, so this is a true before/after. The
  // audit layer summarises it as type and property-key NAMES — a schema replacement that recorded
  // nothing was the whole gap here.
  req.auditSnapshots = {
    before: { typeSchemas: previousTypeSchemas ?? {} },
    after: { typeSchemas: updated.meta?.typeSchemas ?? {} },
  };
  res.json({ space: spaceForWire(updated), ...unitStampAnswer(unitStamps) });
});

// GET /api/spaces/:id/meta — read the meta block with derived stats
spacesRouter.get('/:id/meta', globalRateLimit, requireSpaceAuthScoped('id'), async (req, res) => {
  const id = req.params['id'] as string;
  const cfg = getConfig();
  const space = cfg.spaces.find(s => s.id === id);
  if (!space) {
    sendLostSpace(req, res, id);
    return;
  }

  // `resolve` (default `META_RESOLVE_DEFAULT`, the same on MCP): a library type carries its `$ref` AND its definition,
  // and a round trip keeps the reference (`Q-168`). `?resolve=0|false` (anything but `1`/`true`, as before) returns the
  // stored form alone. The one answer, for both doors, is `spaceMetaAnswer` (`Q-95`).
  const q = req.query['resolve'];
  const resolveRefs = q === undefined ? META_RESOLVE_DEFAULT : (q === '1' || q === 'true');
  res.json(await spaceMetaAnswer({ spaceId: id, space, memberIds: readSpacesOfRequest(req, id), resolveRefs, rights: (req.authToken as { rights?: TokenRights } | undefined)?.rights }));
});

// GET /api/spaces/:id/completeness — how much of what this space declared it would hold, it holds.
//
// Separate from `/meta` rather than folded into its `stats`: `/meta` is read on every schema edit and
// must stay cheap, while this walks the collections. Read-only, so no audit entry — the
// audit-route-coverage gate is about mutating verbs.
spacesRouter.get('/:id/completeness', globalRateLimit, requireSpaceAuthScoped('id'), async (req, res) => {
  const id = req.params['id'] as string;
  const space = getConfig().spaces.find(s => s.id === id);
  if (!space) {
    sendLostSpace(req, res, id);
    return;
  }
  // A HEAD's status is decided above, and the walk below only builds the body it never sends: its headers end here (RFC 9110 §9.3.2
  // lets a HEAD leave out what only generating the content would decide, here Content-Length and ETag).
  if (req.method === 'HEAD') { res.type('json').end(); return; }
  const facts = await gatherCompletenessFacts(readSpacesOfRequest(req, id));
  res.json(scoreCompleteness(id, space.meta ?? {}, facts));
});

// ── Granular type schema CRUD ─────────────────────────────────────────────────

const VALID_KNOWLEDGE_TYPES = new Set<string>(KNOWLEDGE_TYPES);
/** The status of a write that is told to be sent again later (a rename or a convert that must wait). */
const UNAVAILABLE = 503;
/**
 * The refusal, built from the vocabulary rather than spelling it out.
 *
 * Three routes below wrote `Must be one of: entity, fact, edge, chrono` by hand, and the check beside each
 * of them reads `KNOWLEDGE_TYPES`. They agree today and they are two copies of one fact: the release that
 * renamed `memory` to `fact` had to find all three, and the next change to the vocabulary will have to find
 * them again — with nothing failing if it misses one, because a 400 nobody asserts on is just a 400.
 */
const knowledgeTypeRefusal = (got: string) =>
  `Invalid knowledgeType '${got}'. Must be one of: ${KNOWLEDGE_TYPES.join(', ')}`;

// GET /api/spaces/:id/meta/typeSchemas/:knowledgeType/:typeName
spacesRouter.get('/:id/meta/typeSchemas/:knowledgeType/:typeName', globalRateLimit, requireSpaceAuthScoped('id'), (req, res) => {
  const { id, knowledgeType, typeName } = req.params as { id: string; knowledgeType: string; typeName: string };

  if (!VALID_KNOWLEDGE_TYPES.has(knowledgeType)) {
    res.status(400).json({ error: knowledgeTypeRefusal(knowledgeType) });
    return;
  }

  const cfg = getConfig();
  const space = cfg.spaces.find(s => s.id === id);
  if (!space) {
    sendLostSpace(req, res, id);
    return;
  }

  const kt = knowledgeType as KnowledgeType;
  const typeMap = space.meta?.typeSchemas?.[kt] ?? {};
  if (!(typeName in typeMap)) {
    res.status(404).json({ error: `${notFoundSentence('Type', typeName)} in typeSchemas.${peerText(kt)}` });
    return;
  }

  res.json({ knowledgeType: kt, typeName, schema: typeMap[typeName] ?? {} });
});

// PUT /api/spaces/:id/meta/typeSchemas/:knowledgeType/:typeName — upsert a single type definition
spacesRouter.put('/:id/meta/typeSchemas/:knowledgeType/:typeName', globalRateLimit, requireSpaceAuthMfaScoped('id'), denyReadOnly,
  requireSettingsFields('id', singleTypeEditBody), async (req, res) => {
  const { id, knowledgeType, typeName } = req.params as { id: string; knowledgeType: string; typeName: string };

  if (!VALID_KNOWLEDGE_TYPES.has(knowledgeType)) {
    res.status(400).json({ error: knowledgeTypeRefusal(knowledgeType) });
    return;
  }

  // Parsed WITH the collection it is filed under (`Q-215`): `TypeSchemaZ` alone cannot see it, so `endpoints` on an entity type
  // was stored by this door while every other door refused it.
  const parsed = parseTypeSchema(knowledgeType as KnowledgeType, typeName, req.body ?? {});
  if (!parsed.ok) {
    res.status(400).json(parsed.refusal);
    return;
  }

  const cfg = getConfig();
  const space = cfg.spaces.find(s => s.id === id);
  if (!space) {
    sendLostSpace(req, res, id);
    return;
  }

  // Same optimistic-concurrency contract as PATCH /:id — this writes meta too.
  const upsertPrecondition = checkMetaPrecondition(req.get('If-Match'), space.meta?.version ?? 0);
  if (!upsertPrecondition.ok) {
    res.status(upsertPrecondition.status).json(preconditionErrorBody(upsertPrecondition));
    return;
  }

  const kt = knowledgeType as KnowledgeType;
  const existingMeta: SpaceMeta = space.meta ?? {};

  // Room for the schema with this type in it (Q-981): one stored document and the storage quota.
  const withTheType = { ...existingMeta.typeSchemas, [kt]: { ...existingMeta.typeSchemas?.[kt], [typeName]: parsed.schema } };
  // The meta this leaves is read BEFORE the declarations are judged (fix round 3, H2): the parse's 400 answers first, as on PATCH and on the whole-map PUT.
  const leaves = parseSpaceMeta({ ...existingMeta, typeSchemas: withTheType }, { against: existingMeta });
  if (!leaves.ok) {
    res.status(MERGED_META_UNREADABLE).json({ error: leaves.message });
    return;
  }
  // Validate the $ref against the instance schema library before writing (a one-type map: the refusal reads the kind the type is filed
  // under, for the wrong-kind half), and the edge-label declarations on the merged map, or a cross-label one is judged against nothing (Q-765).
  const refRefusal = typeSchemasRefusal({ [knowledgeType]: { [typeName]: parsed.schema } },
    { reserved: reservedEdgeNames(), after: withTheType, before: existingMeta.typeSchemas, rdf: { before: rdfIsOn(existingMeta), after: rdfIsOn(existingMeta) } });
  if (refRefusal) {
    res.status(422).json(typeSchemasRefusalBody(refRefusal));
    return;
  }
  const room = await schemaRoomRefusal(id, existingMeta, { ...existingMeta, typeSchemas: withTheType as SpaceMeta['typeSchemas'] });
  if (room) {
    res.status(room.status).json(room.body);
    return;
  }

  // Two terms of an RDF space on one address are refused here as the planner refuses them for PATCH (Q-748 rule 5), before a round opens.
  const clash = termClashRefusalOfOwnTypeEdit(space, { [kt]: { [typeName]: parsed.schema } } as SpaceMeta['typeSchemas'], 'merge');
  if (clash) {
    res.status(clash.status).json(clash.body);
    return;
  }
  // Q-1002: as on the full replace, the price of the rewrite a changed usual unit starts, and the records it keeps.
  const notices = unitStampsOfOwnTypeEdit(space, { [kt]: { [typeName]: parsed.schema } } as SpaceMeta['typeSchemas'], 'merge');
  const stamps: UnitStampPlan = { spaceId: id, ...(notices.length > 0 ? { unitStamps: notices } : {}) };
  const stampPriced = stamps.unitStamps === undefined ? null : await unitStampPrice(schemaConvertCallerOf(req), stamps);
  if (stampPriced) {
    res.status(stampPriced.status).json(stampPriced.body);
    return;
  }
  const unitStamps = await countUnitStamps(id, notices);

  // Q-52: a networked space's schema is the network's to decide, as on PATCH — this answers 202 with the round.
  const voted = await voteOnSchemaEditIfNetworked(id, { [kt]: { [typeName]: parsed.schema } }, 'merge', req.authToken as WriteCaller);
  if (voted) { res.status(voted.status).json(voted.body); return; }
  // Merge the new type definition in, through the own definitions (F-39.2) so a layered space keeps the edit.
  // Q-1009 (review of bundle-397, finding 3): the Schema tab sends a type back without `renamedFrom`; it keeps its earlier names, as on PATCH.
  const updated = commitOwnMetaEdit(id, base => recordRenames({
    base, incoming: { typeSchemas: { [kt]: { [typeName]: parsed.schema } } }, merged: withType(base, kt, typeName, parsed.schema), steps: [],
  }).meta);
  if (!updated) {
    sendLostSpace(req, res, id);
    return;
  }
  await restartSchemaConvertInTurn([id]);   // `Q-746`: converts nothing; an unfinished run follows the schema it leaves

  // A single-type upsert is audited under the same `space.schema.update` operation as the full replace,
  // so it needs the same snapshot shape. Without it the granular route — the one the Schema tab actually
  // uses — was the silent half of an already-silent pair.
  req.auditSnapshots = {
    before: { typeSchemas: existingMeta.typeSchemas ?? {} },
    after: { typeSchemas: updated.meta?.typeSchemas ?? {} },
  };

  res.json({ knowledgeType: kt, typeName, schema: parsed.schema, ...unitStampAnswer(unitStamps) });
});

// DELETE /api/spaces/:id/meta/typeSchemas/:knowledgeType/:typeName — remove a single type definition
spacesRouter.delete('/:id/meta/typeSchemas/:knowledgeType/:typeName', globalRateLimit, requireSpaceAuthMfaScoped('id'), denyReadOnly, async (req, res) => {
  const { id, knowledgeType, typeName } = req.params as { id: string; knowledgeType: string; typeName: string };

  if (!VALID_KNOWLEDGE_TYPES.has(knowledgeType)) {
    res.status(400).json({ error: knowledgeTypeRefusal(knowledgeType) });
    return;
  }

  const cfg = getConfig();
  const space = cfg.spaces.find(s => s.id === id);
  if (!space) {
    sendLostSpace(req, res, id);
    return;
  }

  // Same optimistic-concurrency contract as PATCH /:id — removing a type is a meta write.
  const deletePrecondition = checkMetaPrecondition(req.get('If-Match'), space.meta?.version ?? 0);
  if (!deletePrecondition.ok) {
    res.status(deletePrecondition.status).json(preconditionErrorBody(deletePrecondition));
    return;
  }

  const kt = knowledgeType as KnowledgeType;
  const existingMeta: SpaceMeta = space.meta ?? {};
  const existingKtMap = existingMeta.typeSchemas?.[kt] ?? {};

  if (!(typeName in existingKtMap)) {
    res.status(404).json({ error: `${notFoundSentence('Type', typeName)} in typeSchemas.${peerText(kt)}` });
    return;
  }

  // A type that holds a marked property (`carries`, Q-991) is not deleted yet: its values stay stored, and a type put back with the same property
  // in another unit would read them in it. The same refusal as removing the mark, asked of the schema the space runs.
  const marked = carriesRefusalOfOwnTypeEdit(space, withoutType(existingMeta, kt, typeName).typeSchemas, 'replace');
  if (marked) {
    res.status(marked.status).json(marked.body);
    return;
  }

  // A removal removes a declaration, and with it the target of every relation that names the type: the schema it leaves is asked the save
  // refusal as every other save is (Q-770), before a round opens or the type goes.
  const leftBehind = withoutType(existingMeta, kt, typeName).typeSchemas;
  const removalRefusal = typeSchemasRefusal({}, { reserved: reservedEdgeNames(), after: leftBehind, before: existingMeta.typeSchemas, rdf: { before: rdfIsOn(existingMeta), after: rdfIsOn(existingMeta) } });
  if (removalRefusal) {
    res.status(422).json(typeSchemasRefusalBody(removalRefusal));
    return;
  }

  // Q-52: a networked space's schema is the network's to decide, as on PATCH — this answers 202 with the round.
  const voted = await voteOnSchemaEditIfNetworked(id, leftBehind, 'replace', req.authToken as WriteCaller);
  if (voted) { res.status(voted.status).json(voted.body); return; }
  // Through the own definitions (F-39.2). A type a network layer defines comes back at the next recompute: a
  // replicated schema is additive, so only the network can take its own type away.
  const updated = commitOwnMetaEdit(id, base => withoutType(base, kt, typeName));
  if (!updated) {
    sendLostSpace(req, res, id);
    return;
  }
  await restartSchemaConvertInTurn([id]);   // `Q-746`: converts nothing; an unfinished run follows the schema it leaves

  // Deleting a type is the change most worth having in the log: it silently widens what the space
  // accepts from then on, and the definition it removed is not recoverable from the entry alone.
  req.auditSnapshots = {
    before: { typeSchemas: existingMeta.typeSchemas ?? {} },
    after: { typeSchemas: updated.meta?.typeSchemas ?? {} },
  };

  res.status(204).end();
});

/*
 * POST /api/spaces/:id/validate-schema — dry-run validation of existing data.
 *
 * `requireSpaceAuthMfaScoped` — the area rung on this space plus the second factor — because this route's
 * `ROUTE_RIGHTS` row says `schema` / `read` and until now it demanded far more: `requireAdminOrSpaceAdminMfaScoped` admits
 * only an instance administrator or a SPACE administrator — `admin` on all four areas — so the rung the
 * panel advertised was never enough.
 *
 * Reported by the canary operator 2026-09-08T1400Z, and it cost them an afternoon twice: they granted
 * SCHEMA exactly as the panel asked, got `Admin token required`, read that as INSTANCE admin, and concluded
 * the route was instance-only. Their own words: the mapping "is enforced for at least one row and not for
 * another" — `/meta`, same area and one call apart, honoured the rung and answered 200.
 *
 * A DRY RUN is the right thing to sit at `read`: it writes nothing, stores nothing and reports what would
 * be refused. The one thing a reader may not do is RUN rules it could not save: a check (either mode) with a proposed `meta` whose
 * rules differ from the stored ones is a 403 (`refusalOfUnsavableRules`, inside the door module), because a rule is
 * evaluated on the event loop; the refusal comes before the heavy-call rail is charged.
 *
 * **The second factor STAYS.** `space-admin-reaches-its-own-space-settings.test.js` pins MFA on the widened
 * routes as deliberate, the reported defect is the rung rather than the factor, and loosening more than was
 * broken on an auth path is not a bargain worth taking.
 */
spacesRouter.post('/:id/validate-schema', globalRateLimit, requireSpaceAuthMfaScoped('id'), async (req, res) => {
  const id = req.params['id'] as string;
  /*
   * F-46 (R6-12): the one sequence both doors run (`spaces/schema-validate-door.ts`) — `sample` mode, the stored-data walk paged by
   * `after` / `nextAfter` with a fixed projection, values only for a caller who may read the space's knowledge, the heavy-call rail
   * and the single flight. This door adds what it has always answered in stored mode: the meta it checked (the MCP tool never echoes
   * it), except against the stamp, where no one meta was checked. Imported at the top: a module loaded inside a handler fails at request time
   * (`a-request-handler-loads-no-module-at-request-time`).
   */
  const rights = (req.authToken as { rights?: TokenRights } | undefined)?.rights;
  const outcome = await beginSchemaValidate({
    spaceId: id,
    memberIds: readSpacesOfRequest(req, id),
    body: req.body ?? {},
    rights,
    callerKey: (req.authToken as { id?: string } | undefined)?.id ?? req.ip ?? 'unknown',
    transport: 'rest',
  });
  if (outcome.status !== 200) { res.status(outcome.status).json(outcome.body ?? { error: outcome.error }); return; }
  const { spaceId, ...answer } = outcome.answer;
  res.json(outcome.mode === 'stored' && answer.against === 'current' ? { spaceId, meta: outcome.meta, ...answer } : outcome.answer);
});

// DELETE /api/spaces/:id — requires { "confirm": true } on every space, networked or not (R4).
//
// Solo space (not in any network, or only in pub/sub networks this instance subscribes to, D-40): deleted here, 204.
// Networked space: a space_deletion round opens on every network that votes on it (`proposeRound`, which casts this
// instance's yes, settles it and tells the members). Where that yes decides — a club, a pub/sub this instance publishes,
// a network where it is the only member — the space leaves the network in this request; the local copy goes once no
// network carries it. 200 when that happened, 202 while a round is still open somewhere. A repeat while a round is open
// or its act is under way answers that round (`repeated: true`); a 404 after a delete means it is done.
spacesRouter.delete('/:id', globalRateLimit, requireAdminMfaScoped('id'), async (req, res) => {
  const id = req.params['id'] as string;
  const cfg = getConfig();

  const space = cfg.spaces.find(s => s.id === id);
  if (!space) {
    sendLostSpace(req, res, id);
    return;
  }

  if (space.builtIn) {
    res.status(400).json({ error: `Space '${id}' is a built-in space and cannot be deleted` });
    return;
  }
  const held = heldRenameRefusal(cfg, [id], `delete space '${id}'`);
  if (held) {
    res.status(HELD_RENAME_STATUS).json({ error: held.message });
    return;
  }

  const holding = networksHolding(id, cfg);
  const voting = holding.filter(n => !actsLocallyOn(n));
  const body = DeleteSpaceBody.safeParse(req.body);
  if (!body.success || !body.data.confirm) {
    res.status(400).json({
      error: voting.length === 0
        ? 'This space is not in any network. Send { "confirm": true } to delete it permanently.'
        : 'Send { "confirm": true } to delete this space. It is in a network: on a club or pub/sub network, or where this instance is the only member, the deletion acts at once.',
    });
    return;
  }
  const where = `DELETE /api/spaces/${id}`;
  try {
    const now = Date.now();
    const opened = voting.length === 0 ? [deleteSpaceLocally(id, holding)] : voting.map((net) => {
      const prior = ownSpaceRoundInProgress(net, { roundType: 'space_deletion', localSpaceId: id }, now, cfg);
      return prior ? repeatedRound(net, cfg, prior, now) : openedRound(proposeRound(net, cfg, {
        type: 'space_deletion', subjectInstanceId: cfg.instanceId, subjectLabel: cfg.instanceLabel, subjectUrl: '', spaceId: id,
        // The network's id for it (Q-133): a member that calls the space something else resolves this one.
        networkSpaceId: localToRemote(net, id),
      }, { now }));
    });
    if (voting.length > 0) saveConfig(cfg);
    const answer = deletionAnswer(await awaitDoorRounds(opened), id, voting.length === 0, where);
    if (answer.store) sendStoreFailure(res, answer.store, answer.body ?? undefined);
    else if (answer.body === null) res.status(204).end();
    else res.status(answer.status).json(answer.body);
  } catch (err) {
    sendCaughtFailure(res, where, err, { error: 'The deletion did not complete; see the log.' });
  }
});
