/**
 * Entity merge engine.
 *
 * Computes a MergePlan for two entities (survivor + absorbed), then either
 * returns the plan as a 409-style conflict (when unresolved keys remain)
 * or executes the merge atomically (when all conflicts are resolved).
 *
 * The merge logic is intentionally ID-agnostic — it works on any two entity
 * IDs in the same space.  Candidate discovery is the caller's responsibility.
 */

import type { ClientSession } from 'mongodb';
import { col, asFilter, asUpdate, asBulk } from '../db/mongo.js';
import { MAX_SOURCE_ADDRESSES } from '../util/request-bounds.js';
import { SOURCE_ADDRESSES_OVER_BOUND, MergeSourceAddressesOverBound, joinedSourceAddresses, mergeRefusalNameOf } from './merge-source-addresses.js';
export { MergeSourceAddressesOverBound, type MergeSourceAddressesFacts } from './merge-source-addresses.js';
import { versionsFor } from '../util/version-stamp.js';
import { withLandingStamp, localRow } from '../sync/record-position-stream.js';
import { writeInOneCommands } from '../db/one-command.js';
import { inHeldTransaction } from './held-transaction.js';
import { FN_PREFIX, validateResolution } from './merge-resolution-check.js';
import { embed } from './embedding.js';
import { storedVectorFields, type StoredVectorFields } from './stored-vector-fields.js';
import { entityEmbedText } from './embed-text.js';
import { getEntityById } from './entities.js';
import { log, peerList, peerText, NAME_QUOTED, REFUSAL_NAMES_MAX } from '../util/log.js';
import { notFoundSentence } from '../util/errors.js';
import { mergeTags, mergeProperties, languageKeyOf, languagesOf } from './merge-fields.js';
import { companionOf, ucumComparable } from '@ythril-network/schema';
import { quantityMarks, quantityInUsualUnit } from '../spaces/quantities-in-usual-unit.js';
import { edgeIdFor } from './edge-id.js';
import { relinkEdgesOfRecord, relinkLinksOfRecord, settleRekeyedEmbeds, edgesOfRecord, relationshipEdgesOfRecord, linksOfRecord, type RelinkedEdges } from './relink-references.js';
import { endsOfRecord, relinkedEnds } from './edge-ends-of-record.js';
import { spellingsOf, declaredRow } from './write-plan/edge-declared-form.js';
import { labelReadingsFor } from '../spaces/schema-closure-memo.js';
import { settleReferencesToRemovedEntity } from './gone-entity-references.js';
import { embeddingSuppressedFor } from './suppress-embeddings.js';
import { validateEdge, validateEntity, getSpaceMeta, applyValidation, type ResolvedEdgeEnds, type SchemaViolation } from '../spaces/schema-validation.js';
import { readMetaForWrite, stampOpIfUnmoved, foldStampOp, carryStamp, type MetaForWrite, type SchemaCheckOutcome } from '../spaces/schema-stamp.js';
import { convertedOpOfUpdate, foldConvertedOp, ERA_OF_PAIR } from './converted-values.js';
import { owedUnitSet, meantRecord } from './unit-stamp-on-touch.js';
import { eraResolverFor, UNFINISHED_RUN } from '../spaces/unitless-unit.js';
import { classifyMergedEntity, countSchemaRefusal, SchemaViolationError, type UpdateValidation } from './write-validation.js';
import { recordViewOf } from './record-view.js';
import { emitWebhookEvent } from '../webhooks/dispatcher.js';
import type { WebhookActor } from '../webhooks/webhook-actor.js';
import { eventEntryOf, withoutVector } from './read-projection.js';
import type { EntityDoc, EdgeDoc, FileMetaDoc, LinkDoc, PropertySchema, TypeSchema } from '../config/types.js';
import { writeTombstone, stampTombstones } from './tombstones.js';
import { spaceCollection } from '../db/space-collection.js';
import { derivedFieldsForWrite } from './derived-text-on-write.js';
import { enqueueEmbedJob, EMBED_PRIORITY } from './embed-queue.js';
import { edgeCardinalityOf, endCountsOf } from './functional-subject.js';
import { identityOfMerge } from './write-plan/identity-checks.js';
import { labelReadingsOfEdgeTypes } from '../spaces/schema-closure-memo.js';
import { atReadSeq } from '../db/at-read-seq.js';
import { isObjectInternalKey } from '../util/object-internal-keys.js';
import { admitSpaceWrite } from '../spaces/space-write-gate.js';
import { mergeGrowth } from '../quota/record-growth.js';
import { withRoom } from '../quota/space-room.js';
import { refuseForkEdit, assertForksFitTogether, remintForks } from './forks.js';
import { settleRemintedForks, forkIdsOf, allForkIds, type ForkIds } from './reminted-forks.js';

// ── Public types ───────────────────────────────────────────────────────────

/** A single property conflict between two entities. */
export interface PropertyConflict {
  key: string;
  type: string;
  survivorValue: unknown;
  absorbedValue: unknown;
  suggestedFn?: string;
  resolved: boolean;
  resolution?: string;
  customValue?: unknown;
}

/** A property that only exists on the absorbed entity — auto-added on merge. */
export interface AbsorbedOnlyProperty {
  key: string;
  value: unknown;
}

/** Warning about edges that will become duplicates after relinking. */
export interface DuplicateEdgeWarning {
  /** ID of the first (survivor-side) edge. */
  survivorEdgeId: string;
  /** ID of the duplicate (absorbed-side) edge after relinking. */
  absorbedEdgeId: string;
  from: string;
  to: string;
  label: string;
}

/**
 * An edge whose label's endpoint or cardinality rule the relink will break.
 *
 * ## Why this is a warning and not a refusal
 *
 * `DuplicateEdgeWarning` above set the precedent: merge reports what relinking will do and lets the operator
 * proceed. Refusing would leave somebody unable to merge two duplicate entities because a rule was declared
 * after the fact — and the merge is the repair for exactly that. It is the same reasoning `preExisting` exists
 * for on the write path: a schema declared later must never make the records it describes unmaintainable.
 *
 * ## Why a merge can do what no write can
 *
 * Since S-3 every path that CREATES an edge refuses a broken endpoint rule, because they all go through
 * `upsertEdge`. A merge creates nothing: it rewrites the `from` or `to` of every edge touching the absorbed
 * entity, on the collection, inside a transaction. So this was the one way left to move an edge onto an end
 * its label forbids — and a merge is how an operator fixes a record typed wrongly, which makes "the two
 * entities have different types" the normal case rather than a mistake.
 */
export interface EndpointRuleWarning {
  /** The edge that will be relinked. */
  edgeId: string;
  label: string;
  /**
   * Which end of this edge the merge moves — and the ONLY end reported.
   *
   * The other end is not changed by the merge. If it already breaks the rule that is stored data, and
   * `POST /validate-schema` is what reports those; repeating it here would make a preview look like it had
   * caused a violation it merely found, and the operator cannot fix it by merging anyway.
   *
   * `both` is a self-loop on the absorbed entity, where the relink moves the whole edge.
   */
  end: 'from' | 'to' | 'both';
  /** `fromType`, `toType`, `functional`, `inverseFunctional` or `identity` (Q-774) — the same field names the write path refuses with. */
  field: string;
  /** What the label admits, in the same words a refused write would give. */
  reason: string;
  /** The violation's code (`endpoint_type`, `functional` or `inverse_functional`) and its params, as a refused write's row carries them (Q-943). */
  code: SchemaViolation['code'];
  params: SchemaViolation['params'];
}

/** The full merge plan returned on 409 when unresolved conflicts exist. */
export interface MergePlan {
  survivorId: string;
  absorbedId: string;
  propertyConflicts: PropertyConflict[];
  absorbedOnlyProperties: AbsorbedOnlyProperty[];
  duplicateEdgeWarnings: DuplicateEdgeWarning[];
  /**
   * Edges the relink will move onto an end their label forbids. Reported, never blocking — see
   * `EndpointRuleWarning`, and `fullyResolved` deliberately does not consult this.
   */
  endpointRuleWarnings: EndpointRuleWarning[];
}

/** Resolution provided by the caller for a single property. */
export interface PropertyResolution {
  key: string;
  resolution: string;       // "survivor" | "absorbed" | "fn:<name>" | "custom"
  customValue?: unknown;
}

// ── Numeric merge functions ────────────────────────────────────────────────

const NUMERIC_FNS: Record<string, (a: number, b: number) => number> = {
  avg:   (a, b) => (a + b) / 2,
  min:   (a, b) => Math.min(a, b),
  max:   (a, b) => Math.max(a, b),
  sum:   (a, b) => a + b,
};

const BOOLEAN_FNS: Record<string, (a: boolean, b: boolean) => boolean> = {
  and: (a, b) => a && b,
  or:  (a, b) => a || b,
  xor: (a, b) => a !== b,
};

// ── Helpers ────────────────────────────────────────────────────────────────

/** Determine the type of a property: use schema declaration first, infer from value otherwise. */
function resolvePropertyType(
  key: string,
  value: unknown,
  schemas?: Record<string, PropertySchema>,
): string {
  const schema = schemas?.[key];
  if (schema?.type) return schema.type;
  const t = typeof value;
  if (t === 'number' || t === 'boolean' || t === 'string') return t;
  if (value !== null && typeof value === 'object') return 'object';
  return 'unknown';
}

/** Get the schema-declared mergeFn for a property, if any. */
function getSuggestedFn(key: string, schemas?: Record<string, PropertySchema>): string | undefined {
  return schemas?.[key]?.mergeFn;
}

// ── Plan computation ───────────────────────────────────────────────────────

/**
 * Compute a MergePlan for two entities in the same space.
 *
 * If `resolutions` are provided, they are applied to the plan — conflicts that
 * match a resolution entry are marked `resolved: true`.
 *
 * Returns the plan plus a `fullyResolved` boolean indicating whether all
 * conflicts have been addressed.
 */
export async function computeMergePlan(
  spaceId: string,
  survivorId: string,
  absorbedId: string,
  resolutions: PropertyResolution[] = [],
): Promise<MergePlanned | { error: string; status: number }> {
  const survivor = await getEntityById(spaceId, survivorId);
  if (!survivor) return { error: notFoundSentence('Survivor entity', survivorId), status: 404 };

  const absorbed = await getEntityById(spaceId, absorbedId);
  if (!absorbed) return { error: notFoundSentence('Absorbed entity', absorbedId), status: 404 };

  // The type schema the space RUNS: the meta the writes judge with (`readMetaForWrite`, `$ref` resolved from the library and each network's
  // layer laid over), never the stored meta, which marks no quantity or language on a type that is a library reference (review F1).
  const write = readMetaForWrite(spaceId);
  const survivorType = write.meta?.typeSchemas?.entity?.[survivor.type ?? ''];
  const entitySchemas = survivorType?.propertySchemas;

  // A resolution names a language by whichever spelling the caller wrote: one language is one conflict (`languageKeyOf`, the one test of it).
  const resolutionMap = new Map(resolutions.map(r => [languageKeyOf(survivorType, r.key)?.id ?? r.key, r]));

  // ── Property conflicts ────────────────────────────────────────────────
  const propertyConflicts: PropertyConflict[] = [];
  const absorbedOnlyProperties: AbsorbedOnlyProperty[] = [];

  // Q-1002 (A4): each side as it MEANS, its era's units written beside its unit-less quantities, so a pair compares by era and an absorbed value
  // carried over brings the unit it was written in, never a bare number the survivor's stamp would read in the usual unit now.
  const { survivorProps, absorbedProps } = await meantSidesOf(spaceId, write, survivor, absorbed);
  // A quantity is ONE conflict, compared in its usual unit, and its unit travels with its value (Q-994): `300 g` and `0.3 kg` agree.
  const quantities = quantityMarks(entitySchemas);
  // Each side's keys by language: `label@DE` and `label@de` are one language, so one conflict (or none) and never a key one side lacks, and a
  // language is valued by the spelling a read returns (`languagesOf`: the least key), whichever order a side lists its keys in. A side that holds two
  // spellings (a peer can deliver them) is one language here: the spelling not read is neither planned nor stored beside the one that is.
  const survivorLanguages = languagesOf(survivorType, survivorProps);
  const absorbedLanguages = languagesOf(survivorType, absorbedProps);
  // Which quantity a key is the unit of, by the one naming rule (`companionOf`): a declared `weight@unit` property is its own key.
  const unitOfKey = (key: string): string | undefined => {
    const c = companionOf(key, { propertySchemas: entitySchemas });
    return c.kind === 'unit' ? c.property : undefined;
  };
  for (const r of resolutions) {
    const base = unitOfKey(r.key);
    if (base !== undefined && quantities.has(base)) {
      return { error: `Invalid resolution for property '${peerText(r.key, { max: NAME_QUOTED })}': a unit is resolved with its quantity: resolve '${peerText(base, { max: NAME_QUOTED })}'`, status: INVALID_RESOLUTION };
    }
  }

  // Check all absorbed property keys
  for (const key of Object.keys(absorbedProps)) {
    const unitOf = unitOfKey(key);
    if (unitOf !== undefined && quantities.has(unitOf)) {
      // The unit of a quantity is never its own conflict: brought in only with an absorbed value the survivor lacks.
      if (!(unitOf in survivorProps) && unitOf in absorbedProps) absorbedOnlyProperties.push({ key, value: absorbedProps[key] });
      continue;
    }
    const usual = quantities.get(key);
    if (usual !== undefined && key in survivorProps) {
      const s = quantityInUsualUnit(survivorProps[key], survivorProps[`${key}@unit`], usual);
      const a = quantityInUsualUnit(absorbedProps[key], absorbedProps[`${key}@unit`], usual);
      const same = s !== undefined && a !== undefined ? s === a
        : survivorProps[key] === absorbedProps[key] && survivorProps[`${key}@unit`] === absorbedProps[`${key}@unit`];
      if (same) continue;
      const res = resolutionMap.get(key);
      if (res?.resolution.startsWith(FN_PREFIX) && (s === undefined || a === undefined)) {
        const side = s === undefined ? survivorProps : absorbedProps;
        const value = side[key];
        // A side with no number has no unit to blame: say that, never "undefined" quoted as a unit code.
        const c = typeof value === 'number' && Number.isFinite(value) ? ucumComparable(String(side[`${key}@unit`]), usual) : undefined;
        const why = c === undefined ? 'its value is not a number' : c === true ? `its unit does not convert to ${usual}` : c.sentence;
        return { error: `Invalid resolution for property '${peerText(key, { max: NAME_QUOTED })}': ${why}`, status: INVALID_RESOLUTION };
      }
      propertyConflicts.push({
        key, type: 'number', survivorValue: survivorProps[key], absorbedValue: absorbedProps[key],
        ...(getSuggestedFn(key, entitySchemas) ? { suggestedFn: getSuggestedFn(key, entitySchemas) } : {}),
        resolved: !!res, ...(res ? { resolution: res.resolution, ...(res.customValue !== undefined ? { customValue: res.customValue } : {}) } : {}),
      });
      continue;
    }
    // A language is one key whatever its spelling: the survivor's own spelling of it is the key both sides are compared under, in its canonical case.
    const language = languageKeyOf(survivorType, key);
    // The absorbed side's other spellings of a language are the same language as the one it is read by: planned once, through that key.
    if (language !== undefined && absorbedLanguages.get(language.id)?.key !== key) continue;
    const survivorKey = language === undefined ? (key in survivorProps ? key : undefined) : survivorLanguages.get(language.id)?.key;
    const conflictKey = survivorKey === undefined ? key : (languageKeyOf(survivorType, survivorKey)?.key ?? key);
    if (survivorKey !== undefined) {
      // Both have this key — conflict if values differ
      if (survivorProps[survivorKey] !== absorbedProps[key]) {
        const type = resolvePropertyType(conflictKey, survivorProps[survivorKey], entitySchemas);
        const suggestedFn = getSuggestedFn(conflictKey, entitySchemas);
        const res = resolutionMap.get(language?.id ?? conflictKey);
        const resolved = !!res;

        propertyConflicts.push({
          key: conflictKey,
          type,
          survivorValue: survivorProps[survivorKey],
          absorbedValue: absorbedProps[key],
          ...(suggestedFn ? { suggestedFn } : {}),
          resolved,
          ...(resolved ? { resolution: res!.resolution, ...(res!.customValue !== undefined ? { customValue: res!.customValue } : {}) } : {}),
        });
      }
      // Same value → no conflict, survivor value kept
    } else {
      // Only on absorbed — will be auto-added
      absorbedOnlyProperties.push({ key, value: absorbedProps[key] });
    }
  }

  /*
   * COUNTED FIRST, as the merge is (`executeMerge`, R6-10). A merge that relinks more than `MERGE_MAX_RELINKS` records is refused
   * whatever the plan says, so reading a hub's edges in full to report which of them would duplicate or break a rule bought a list
   * nobody can act on and the read the bound exists to prevent: the plan of a merge that cannot run reports neither, and the execution
   * says why it cannot run (`MergeTooLarge`). The count is `relinkTally`, the one the execution takes.
   */
  const refused = relinkTotal(await relinkTally(spaceId, absorbedId)) > MERGE_MAX_RELINKS;

  // ── Duplicate edge warnings ───────────────────────────────────────────
  const duplicateEdgeWarnings = refused ? [] : await detectDuplicateEdges(spaceId, survivorId, absorbedId);

  // ── Endpoint / cardinality rules the relink will break ────────────────
  const endpointRuleWarnings = refused ? [] : await detectEndpointRuleBreaks(spaceId, survivor, absorbedId);

  const plan: MergePlan = {
    survivorId,
    absorbedId,
    propertyConflicts,
    absorbedOnlyProperties,
    duplicateEdgeWarnings,
    endpointRuleWarnings,
  };

  /*
   * `endpointRuleWarnings` is deliberately NOT consulted here. Only an unresolved PROPERTY conflict makes a
   * plan unresolved, because only that has an answer the caller has to supply. A broken endpoint rule has no
   * resolution to offer — the operator either wants the merge or does not — so folding it in would turn a
   * report into a refusal and leave duplicates unmergeable in any space that declared a rule late.
   */
  const fullyResolved = propertyConflicts.every(c => c.resolved);

  return { plan, fullyResolved, survivor, absorbed, survivorType, survivorProps, absorbedProps };
}

/** A computed merge plan, with what it was computed from: both entities as stored, the survivor's type, and both sides' properties as they mean. */
export interface MergePlanned {
  plan: MergePlan;
  fullyResolved: boolean;
  survivor: EntityDoc;
  absorbed: EntityDoc;
  survivorType: TypeSchema | undefined;
  /** The survivor's properties as they mean (Q-1002): what the resolutions are applied to. */
  survivorProps: Record<string, string | number | boolean>;
  /** The absorbed entity's properties as they mean. */
  absorbedProps: Record<string, string | number | boolean>;
}

/** Both sides' properties as they mean under `write` (`meantRecord` over each side's era), read in one batch. */
async function meantSidesOf(
  spaceId: string, write: MetaForWrite, survivor: EntityDoc, absorbed: EntityDoc,
): Promise<Pick<MergePlanned, 'survivorProps' | 'absorbedProps'>> {
  const eraOf = await eraResolverFor(spaceId, write, 'entity', [survivor, absorbed], UNFINISHED_RUN);
  return {
    survivorProps: meantRecord(survivor, eraOf(survivor)).properties ?? {},
    absorbedProps: meantRecord(absorbed, eraOf(absorbed)).properties ?? {},
  };
}

/**
 * What the PLAN reads of an edge: its identity and its properties (the endpoint rules read them). Never the
 * vector — a hub's edges carry one each, and a plan computed over them read tens of megabytes it never looked at.
 */
const PLAN_EDGE_PROJECTION = { _id: 1, from: 1, to: 1, label: 1, fromKind: 1, toKind: 1, validFrom: 1, validUntil: 1, properties: 1 } as const;

/**
 * Which relinked edges will break their label's endpoint or cardinality rule.
 *
 * Decided by `validateEdge`, the same pure function the write path refuses with, called with a
 * `ResolvedEdgeEnds` describing the END THAT MOVES and nothing else. That is what an absent field in that
 * object means — *the caller did not look* — so the other end reports nothing, which is exactly the behaviour
 * this needs and the reason not to re-implement the comparison here.
 *
 * The violations are filtered to the endpoint fields: `validateEdge` also checks the label allowlist and the
 * property schemas, and a merge changes neither. Reporting those would tell an operator their merge caused
 * something that was stored before they started.
 */
async function detectEndpointRuleBreaks(
  spaceId: string,
  survivor: EntityDoc,
  absorbedId: string,
): Promise<EndpointRuleWarning[]> {
  const meta = getSpaceMeta(spaceId);
  const edgeSchemas = meta?.typeSchemas?.edge;
  // Nothing declared, nothing to break — and this is the common case, so it costs one config read.
  if (!edgeSchemas || Object.keys(edgeSchemas).length === 0) return [];

  const edgeColl = col<EdgeDoc>(spaceCollection(spaceId, 'edges'));
  // Each row as the declared edge it is (Q-767: a row stored under an inverse name is turned round), as the planner and the dry run judge it: the
  // count, the end that moves and the rule all read the declared label, so a legacy `Fluffy ownedBy Bob` is `Bob owns Fluffy` here too.
  const readings = labelReadingsOfEdgeTypes(edgeSchemas);
  // The relationships of the absorbed record, never a fork edge of one: a fork is an unchosen version and breaks no endpoint rule of its own (Q-624).
  const moving = (await edgeColl
    .find(relationshipEdgesOfRecord(spaceId, absorbedId, 'entity'), { projection: PLAN_EDGE_PROJECTION })
    .toArray() as EdgeDoc[]).map(e => declaredRow(readings, e));
  if (moving.length === 0) return [];

  /*
   * How many edges each (subject, label) pair will hold AFTER the relink — the number `functional` is about,
   * and a merge is the only operation that can raise it without writing an edge. Two people each reporting to
   * somebody is legitimate; merging them leaves one person with two managers, and no write created that.
   *
   * Counted over the survivor's own edges plus the moving ones, with the relink applied to both ends.
   */
  const survivorEdges = (await edgeColl
    .find(relationshipEdgesOfRecord(spaceId, survivor._id, 'entity'), { projection: PLAN_EDGE_PROJECTION })
    .toArray() as EdgeDoc[]).map(e => declaredRow(readings, e));
  // The edge as it will be AFTER the relink, counted by identity (`SubjectEdges`, `functional-subject.ts`): two rows that
  // relink onto the same (from, to, label) are one edge afterwards, which is what `duplicateEdgeWarnings` is separately about.
  // The period too (Q-879): two periods are two edges, and only overlapping ones count against each other.
  const afterRelink = (e: EdgeDoc) => ({ ...relinkedEnds(e, absorbedId, survivor._id, 'entity'), label: e.label, fromKind: e.fromKind, toKind: e.toKind, validFrom: e.validFrom, validUntil: e.validUntil });
  // Q-773: at the object too (`inverseFunctional`), and both ends for a symmetric functional label (`edgeCardinalityOf`).
  const counts = endCountsOf([...survivorEdges, ...moving].map(afterRelink));
  // Q-774: a merge says the two records are one, so each identity edge it relinks is judged with that held (field `identity`).
  const identityOf = await identityOfMerge(spaceId, meta, survivor._id, absorbedId, moving, survivor.type ?? null);

  const out: EndpointRuleWarning[] = [];
  for (const e of moving) {
    const { from: isFrom, to: isTo } = endsOfRecord(e, absorbedId, 'entity');
    const end: 'from' | 'to' | 'both' = isFrom && isTo ? 'both' : isFrom ? 'from' : 'to';

    /*
     * Only the moving end is resolved. `validateEdge` reports on a field only when it was given one, so the
     * unmoved end cannot produce a row — which is the whole reason the resolved-ends object distinguishes
     * `undefined` (not looked) from `null` (looked, untyped).
     */
    // Each count is of the OTHER edges at the moved end, so the edge being examined is excluded: `functional` where the subject moves (either
    // end for a symmetric label), `inverseFunctional` where the object moves.
    const symmetric = readings.of(e.label)?.symmetric === true;
    const resolved: ResolvedEdgeEnds = {
      ...(isFrom ? { fromType: survivor.type ?? null } : {}),
      ...(isTo ? { toType: survivor.type ?? null } : {}),
      ...edgeCardinalityOf(counts, afterRelink(e), { functional: isFrom || symmetric, inverseFunctional: isTo, symmetric }), ...identityOf(e),
    };

    for (const v of validateEdge(meta ?? {}, recordViewOf('edge', e), resolved)) {
      if (!['fromType', 'toType', 'functional', 'inverseFunctional', 'identity'].includes(v.field)) continue;
      out.push({ edgeId: e._id, label: e.label, end, field: v.field, reason: v.reason, code: v.code, params: v.params });
    }
  }
  return out;
}

/** Detect edges that would become duplicates (same from, to, label) after relinking. */
async function detectDuplicateEdges(
  spaceId: string,
  survivorId: string,
  absorbedId: string,
): Promise<DuplicateEdgeWarning[]> {
  const edgeColl = col<EdgeDoc>(spaceCollection(spaceId, 'edges'));

  // All relationships currently referencing the absorbed entity (a fork edge is not one: it is no duplicate of its subject, Q-624)
  const absorbedEdges = await edgeColl
    .find(relationshipEdgesOfRecord(spaceId, absorbedId, 'entity'), { projection: PLAN_EDGE_PROJECTION })
    .toArray() as EdgeDoc[];

  // All relationships currently referencing the survivor entity
  const survivorEdges = await edgeColl
    .find(relationshipEdgesOfRecord(spaceId, survivorId, 'entity'), { projection: PLAN_EDGE_PROJECTION })
    .toArray() as EdgeDoc[];

  const warnings: DuplicateEdgeWarning[] = [];
  const readings = labelReadingsFor(readMetaForWrite(spaceId));

  // Build a set of (from, to, label) triplets from survivor edges
  const survivorTriplets = new Map<string, string>(); // triplet key → edge ID
  for (const e of survivorEdges) {
    // Keyed on the derivation, for the reason spelled out at the relink: a joined string collides two
    // distinct relationships the moment a label contains the separator, and reports them as duplicates.
    // The start of the period too (Q-879): two periods of one relationship are two edges, never duplicates.
    survivorTriplets.set(edgeIdFor(e.from, e.to, e.label, e.fromKind, e.toKind, e.validFrom), e._id);
  }

  // For each absorbed edge, compute what its triplet would be after relinking
  for (const e of absorbedEdges) {
    const { from: newFrom, to: newTo } = relinkedEnds(e, absorbedId, survivorId, 'entity');
    // Relinking substitutes one ENTITY id for another, so the kinds are unchanged by it and travel with the
    // edge. Dropping them would report two edges that differ only in endpoint kind as duplicates of each other.
    // Under any spelling of the relationship (`spellingsOf`): the survivor may hold it as the symmetric reverse or under the inverse name.
    const survivorEdgeId = spellingsOf(readings, { from: newFrom, to: newTo, label: e.label, fromKind: e.fromKind, toKind: e.toKind, validFrom: e.validFrom })
      .map(s => survivorTriplets.get(edgeIdFor(s.from, s.to, s.label, s.fromKind, s.toKind, s.validFrom))).find(id => id !== undefined);
    if (survivorEdgeId) {
      warnings.push({
        survivorEdgeId,
        absorbedEdgeId: e._id,
        from: newFrom,
        to: newTo,
        label: e.label,
      });
    }
  }

  return warnings;
}

// ── Resolution application ─────────────────────────────────────────────────

/** The status a resolution the plan cannot apply is refused with, as every invalid resolution is (published: 400). */
const INVALID_RESOLUTION = 400;

/** True when `key` is safe to assign as a plain data property (`util/object-internal-keys.ts` holds the keys). */
function isSafeKey(key: string): boolean {
  return !isObjectInternalKey(key);
}

/**
 * Apply resolved property values and return the final merged properties.
 *
 * Prototype-polluting keys (`__proto__`, `constructor`, `prototype`) are
 * rejected before assignment. Object spread copies data properties (it does not
 * invoke the `__proto__` setter), so the danger is only the computed
 * `result[key] = value` writes below — which `isSafeKey` guards. Merge property
 * values are only scalars today, so the blast radius was small, but this keeps
 * the pattern out of a path that assigns user/peer-supplied keys.
 */
export function applyResolutions(
  survivorProps: Record<string, string | number | boolean>,
  _absorbedProps: Record<string, string | number | boolean>,
  conflicts: PropertyConflict[],
  absorbedOnly: AbsorbedOnlyProperty[],
  /** The survivor's type schema (Q-994): its marked quantities resolve with their unit and `fn:` in the usual unit, and a language by its canonical key. */
  type?: Pick<TypeSchema, 'propertySchemas'>,
): Record<string, string | number | boolean> {
  const result = { ...survivorProps };
  const schemas = type?.propertySchemas;
  const quantities = quantityMarks(schemas);
  const brought = new Set(absorbedOnly.map(p => p.key));

  // Apply absorbed-only properties
  for (const p of absorbedOnly) {
    if (!isSafeKey(p.key)) {
      log.warn(`merge: skipping prototype-polluting property key '${peerText(p.key)}'`);
      continue;
    }
    result[p.key] = p.value as string | number | boolean;
    // A quantity's value that comes from the absorbed side brings the absorbed side's unit, or none: a unit the survivor held with no value of
    // its own was measured on neither number (review F5).
    if (quantities.has(p.key) && !brought.has(`${p.key}@unit`)) delete result[`${p.key}@unit`];
  }

  // Every spelling the result holds of each language, read once for all conflicts (Q-1215).
  const held = new Map([...languagesOf(type, result)].map(([id, { spellings }]) => [id, spellings]));

  // Apply conflict resolutions
  for (const c of conflicts) {
    if (!isSafeKey(c.key)) {
      log.warn(`merge: skipping prototype-polluting property key '${peerText(c.key)}'`);
      continue;
    }
    const resolution = c.resolution!;
    const usual = quantities.get(c.key);
    const language = languageKeyOf(type, c.key);
    if (language !== undefined) {
      // A language is one key: the resolution replaces every spelling the survivor holds of it, so the result never names one language twice.
      if (resolution === 'survivor') continue;
      const value = resolution === 'absorbed' ? c.absorbedValue : resolution === 'custom' ? c.customValue : undefined;
      if (value === undefined) {
        log.warn(`merge: resolution '${peerText(resolution)}' not applicable to the language '${peerText(c.key)}' — keeping survivor value`);
        continue;
      }
      for (const k of held.get(language.id) ?? []) delete result[k];
      result[c.key] = value as string | number | boolean;
      held.set(language.id, [c.key]);
      continue;
    }
    if (usual !== undefined) {
      // A quantity and its unit are one value: a side's number never stands beside the other side's unit (Q-994).
      const unitKey = `${c.key}@unit`;
      if (resolution === 'absorbed') {
        result[c.key] = c.absorbedValue as number;
        if (_absorbedProps[unitKey] !== undefined) result[unitKey] = _absorbedProps[unitKey]!; else delete result[unitKey];
      } else if (resolution === 'custom' && c.customValue !== undefined) {
        result[c.key] = c.customValue as number;
        delete result[unitKey];
      } else if (resolution.startsWith(FN_PREFIX) && NUMERIC_FNS[resolution.slice(FN_PREFIX.length)]) {
        const s = quantityInUsualUnit(survivorProps[c.key], survivorProps[unitKey], usual);
        const a = quantityInUsualUnit(_absorbedProps[c.key], _absorbedProps[unitKey], usual);
        if (s !== undefined && a !== undefined) {
          result[c.key] = NUMERIC_FNS[resolution.slice(FN_PREFIX.length)]!(s, a);
          delete result[unitKey];
        }
      }
      continue;
    }
    if (resolution === 'survivor') {
      // Keep survivor value (already in result)
      continue;
    } else if (resolution === 'absorbed') {
      result[c.key] = c.absorbedValue as string | number | boolean;
    } else if (resolution === 'custom') {
      if (c.customValue !== undefined) {
        result[c.key] = c.customValue as string | number | boolean;
      }
    } else if (resolution.startsWith(FN_PREFIX)) {
      const fnName = resolution.slice(FN_PREFIX.length);
      if (c.type === 'number' && NUMERIC_FNS[fnName]) {
        result[c.key] = NUMERIC_FNS[fnName](c.survivorValue as number, c.absorbedValue as number);
      } else if (c.type === 'boolean' && BOOLEAN_FNS[fnName]) {
        result[c.key] = BOOLEAN_FNS[fnName](c.survivorValue as boolean, c.absorbedValue as boolean);
      } else {
        // Validation should prevent reaching this branch — log a warning so mismatches are diagnosable.
        log.warn(`merge: fn '${peerText(fnName)}' not applicable for type '${peerText(c.type)}' on property '${peerText(c.key)}' — keeping survivor value`);
      }
    }
  }

  return result;
}

// ── Merge execution ────────────────────────────────────────────────────────

/**
 * A merge refused because the survivor would violate its own space's schema.
 *
 * Typed rather than a bare `Error` so a caller can tell "this merge is not allowed" from "the merge broke".
 * `dupe-scanner.ts` runs `automerge` unattended and must be able to count refusals without parsing prose — a
 * refusal it cannot see is the do-nothing option wearing the strict option's name.
 *
 * **It is a `SchemaViolationError`** (`Q-315`): the refusal every other write door answers, with the same body and the same
 * `toStructured()` — it used to define a second one, `{ violations }` and nothing else, so a caller that reads `introduced` to say
 * which of its fields to fix had to special-case merge. Only what the merge INTRODUCED is blamed, and the check it is built from
 * says so (`classifyMergedEntity`). The status is not the family's: a refused merge is 400 on every merge door (published), and
 * `mergeRefusal` is what says so before the generic mapping is asked.
 */
export class MergeSchemaViolation extends SchemaViolationError {
  constructor(
    readonly survivorId: string,
    readonly absorbedId: string,
    readonly spaceId: string,
    check: UpdateValidation,
  ) {
    // A refused merge names what the MERGE introduced and nothing else: the survivor's own stored undeclared keys are carried as its own
    // (`classifyMergedEntity`), so they are neither blamed in `introduced` nor listed as `preExisting`, and `violations` is the list the
    // merge broke — a caller reading the refusal is told what to change about the MERGE, never about records it left alone.
    // In warn and off only the every-mode rows refuse (Q-993), so only they are named (`refusing`).
    const refusing = check.blocked ? check.refusing : check.introduced;
    super({ ...check, introduced: refusing, refusing, preExisting: [], refusingPreExisting: [], all: refusing, refusingAll: refusing, message: mergeRefusedMessage(survivorId, absorbedId, spaceId, refusing) });
    this.name = 'MergeSchemaViolation';
  }
}

/**
 * The sentence a refused merge says: the two ids, the space, and what the merge introduced. The ids and the names are what a caller or a
 * peer chose, so each is bounded where the sentence is built (R6-11) — a megabyte property key is a sentence, not a megabyte of one.
 */
function mergeRefusedMessage(survivorId: string, absorbedId: string, spaceId: string, introduced: readonly SchemaViolation[]): string {
  return `merge refused: the survivor '${peerText(survivorId)}' would violate the schema of space '${peerText(spaceId)}' after `
    + `absorbing '${peerText(absorbedId)}' — ${peerList(introduced.map(v => `${v.field}: ${v.reason}`), '; ', { count: REFUSAL_NAMES_MAX, each: NAME_QUOTED })}`;
}

/**
 * The most records ONE merge relinks: the absorbed entity's edges, the links that name it, and the face labels on
 * it (`Q-107` part 3a). A merge relinks all of them in one transaction under the record-position floor, so its size is
 * both a transaction the store has to hold and a time every position-paged reader of the space waits.
 *
 * SET FROM MEASUREMENT, never chosen: `testing/bench/merge-hub-in-one-transaction.mjs` merges hubs of growing size
 * with a full-size vector on every edge (a re-key carries it), on the test store the compose file defines. The bound
 * sits at no more than half the size that measured as the ceiling, and its merge at no more than half the hold
 * deadline. The numbers are in the commit that set it; the docs state the value through a gate that reads this.
 */
export const MERGE_MAX_RELINKS = 2_500;

/**
 * The `code` a refused merge answers with — the one list, so a description that names one and a gate that checks
 * a description against real names read the same words.
 */
export const MERGE_REFUSAL_CODES = ['merge_too_large', SOURCE_ADDRESSES_OVER_BOUND] as const;

/** What a merge relinks, by kind — the bound counts their sum (`relinkTally`). */
export interface RelinkTally { edges: number; links: number; faces: number }

const relinkTotal = (t: RelinkTally): number => t.edges + t.links + t.faces;

/** What a too-large refusal is built from: both entities, the absorbed one's tally, and the other direction's count. */
export interface MergeTooLargeFacts {
  survivor: Pick<EntityDoc, '_id' | 'name'>;
  absorbed: Pick<EntityDoc, '_id' | 'name'>;
  spaceId: string;
  tally: RelinkTally;
  bound: number;
  /** What merging the other way round — the survivor absorbed — would relink, counted the same way. */
  reverseRelinks: number;
}

/**
 * A merge refused because it would relink more than `MERGE_MAX_RELINKS` records — refused before anything is
 * written, the seq counter included. `merge_too_large` is the code every door answers with, beside the count and
 * the bound, so a caller can tell how far over it is.
 *
 * The message is what the Review page's toast shows, so every sentence in it refers to something its reader can see
 * or do (bundle-30 I7). It names both entities by NAME, because the page shows a pair by name and never by id (the
 * ids follow in brackets, for an API caller). It suggests only what a door offers: deleting edges or links the
 * absorbed entity no longer needs, and only when that can bring the merge under the bound (no door removes a face
 * label); and merging the other way round, only when that merge fits — counted, never assumed. It used to say "move
 * or delete some of its edges", and no door can move an edge: an edge's ends are not patchable.
 */
export class MergeTooLarge extends Error {
  readonly code = MERGE_REFUSAL_CODES[0];
  readonly survivorId: string;
  readonly absorbedId: string;
  readonly spaceId: string;
  readonly relinks: number;
  readonly bound: number;
  constructor(facts: MergeTooLargeFacts) {
    super(mergeTooLargeMessage(facts));
    this.name = 'MergeTooLarge';
    this.survivorId = facts.survivor._id;
    this.absorbedId = facts.absorbed._id;
    this.spaceId = facts.spaceId;
    this.relinks = relinkTotal(facts.tally);
    this.bound = facts.bound;
  }

  /** What a door carries beside the message: the code, the count and the bound. */
  toStructured(): Record<string, unknown> {
    return { code: this.code, relinks: this.relinks, bound: this.bound };
  }
}

/** An entity's name as the refusal quotes it (one reading, shared with the source-address refusal). */
const nameOf = mergeRefusalNameOf;

/** The too-large refusal's text — see `MergeTooLarge` for why each sentence is there. */
function mergeTooLargeMessage({ survivor, absorbed, spaceId, tally, bound, reverseRelinks }: MergeTooLargeFacts): string {
  const relinks = relinkTotal(tally);
  const over = relinks - bound;
  // A count stops at bound + 1 (`relinkTally`), so that number means "more than the bound": said so, never as a count.
  const capped = (n: number): boolean => n === bound + 1;
  const n = (k: number): string => (capped(k) ? `more than ${bound}` : String(k));
  const anyCapped = capped(tally.edges) || capped(tally.links) || capped(tally.faces);
  // The ids follow each name once, for an API caller. A pair with ONE name (a duplicate usually is) keeps them on
  // every mention, or "keep 'X' and absorb 'X'" would say nothing.
  const withId = (e: Pick<EntityDoc, '_id' | 'name'>): string => `${nameOf(e)} [${peerText(e._id)}]`;
  const sameName = absorbed.name === survivor.name;
  const gone = sameName ? withId(absorbed) : nameOf(absorbed);
  const kept = sameName ? withId(survivor) : nameOf(survivor);
  const out = [
    `merge_too_large: merging ${withId(absorbed)} into ${withId(survivor)} in space '${peerText(spaceId)}' would relink`
    + ` ${anyCapped ? `more than ${bound}` : relinks} records — the edges (${n(tally.edges)}), links (${n(tally.links)}) and`
    + ` face labels (${n(tally.faces)}) of ${gone} — and one merge relinks at most ${bound}.`,
    'Nothing was written.',
    capped(tally.faces) || tally.edges + tally.links < over
      ? `Deleting edges and links cannot bring this merge under the bound: the ${n(tally.faces)} face labels of ${gone} alone exceed it.`
      : anyCapped
        ? `Delete the edges or links of ${gone} that are no longer needed until at most ${bound} records are left to relink, then merge again.`
        : `Delete at least ${over} of the edges or links of ${gone} that are no longer needed, then merge again.`,
  ];
  if (reverseRelinks <= bound) {
    out.push(`Or merge the other way round — keep ${gone} and absorb ${kept}: that relinks ${reverseRelinks} records, within the bound.`);
  }
  return out.join(' ');
}

/**
 * What a door answers for a REFUSED merge, or `null` when `err` is not a merge refusal — ONE mapping for the REST
 * merge route, `POST /api/duplicates/:id/merge`, the `graph_merge` tool and automerge's warning, so one refusal
 * cannot answer `400` on one door and `500` on another (it did: the REST route let a schema refusal reach the
 * global handler as a 500 while the tool answered 400).
 *
 *  - `MergeTooLarge` -> 422 `merge_too_large`, with the count and the bound: well-formed, refused.
 *  - `MergeSourceAddressesOverBound` -> 422 `source-addresses-over-bound`, with the count and the cap: the two records hold more addresses than one may.
 *  - `MergeSchemaViolation` -> 400: the space's strict schema refuses the merged survivor, the caller's to fix.
 *
 * A store failure is not a merge refusal and is not answered here: every door already classifies one through
 * `brain/store-failure.ts` (503, retryable), and a second mapping of it is what `R1` refuses.
 */
export function mergeRefusal(err: unknown): MergeRefusal | null {
  if (err instanceof MergeTooLarge || err instanceof MergeSourceAddressesOverBound) return { status: 422, refusal: err, body: { error: err.message, ...err.toStructured() } };
  // The standard schema-refusal body, with the status a merge has always answered it with (never the family's 422/400 verb split).
  if (err instanceof MergeSchemaViolation) {
    countSchemaRefusal('merge', err);
    return { status: 400, refusal: err, body: err.toStructured() };
  }
  return null;
}

/** A refused merge as a door answers it: the status, the refusal (its message and `toStructured()`), the REST body. */
export interface MergeRefusal {
  status: 400 | 422;
  refusal: MergeTooLarge | MergeSourceAddressesOverBound | MergeSchemaViolation;
  body: Record<string, unknown>;
}

/**
 * What a merge of `absorbedId` relinks, as filters: its edges (either end), the links that point at it, and the face
 * labels that name it. ONE definition for the plan, the bound (`relinkTally`) and the writer (`relinkAndAbsorb`):
 * each spelled them by hand, and a bound counted by a filter the writer does not use is a bound on something else
 * (bundle-30 I6, C12).
 *
 * Not `findEntityReferences` (`brain/entities.ts`): that asks what still points at a record, by the target's kind,
 * to refuse a delete — a different question with a different kind rule, and herding the two together would make the
 * merge's bound depend on the delete's needs.
 */
function relinkFilters(spaceId: string, absorbedId: string) {
  return {
    edges: edgesOfRecord(spaceId, absorbedId, 'entity'),
    links: linksOfRecord(spaceId, absorbedId, 'entity'),
    faces: asFilter<FileMetaDoc>({ spaceId, faceEntityId: absorbedId }),
  };
}

/**
 * What a merge of `absorbedId` relinks, by kind, counted as the bound is: the bound is their sum.
 *
 * Each count STOPS at `MERGE_MAX_RELINKS + 1` (bundle-30 I8): past that the merge is refused whatever the true number,
 * so counting a hub's hundred thousand edges in full bought nothing but the read. A count of exactly bound + 1 is
 * therefore "more than the bound", and the refusal says it that way (`mergeTooLargeMessage`).
 */
async function relinkTally(spaceId: string, absorbedId: string): Promise<RelinkTally> {
  const relinked = relinkFilters(spaceId, absorbedId);
  const limit = MERGE_MAX_RELINKS + 1;
  const [edges, links, faces] = await Promise.all([
    col<EdgeDoc>(spaceCollection(spaceId, 'edges')).countDocuments(relinked.edges, { limit }),
    col<LinkDoc>(spaceCollection(spaceId, 'links')).countDocuments(relinked.links, { limit }),
    col<FileMetaDoc>(spaceCollection(spaceId, 'files')).countDocuments(relinked.faces, { limit }),
  ]);
  // What names the absorbed record's unresolved versions follows them to the survivor (`remintForks`), so this merge relinks it and it counts toward the bound.
  // At most `MAX_FORKS_PER_RECORD` versions, each count stopped at what is left of the bound.
  const forkIds = (await col<{ _id: string }>(spaceCollection(spaceId, 'entities')).find(asFilter<{ _id: string }>({ forkOf: absorbedId }), { projection: { _id: 1 } }).toArray()).map(f => f._id);
  let forkEdges = 0, forkLinks = 0;
  for (const id of forkIds) {
    const f = relinkFilters(spaceId, id);
    forkEdges += await col<EdgeDoc>(spaceCollection(spaceId, 'edges')).countDocuments(f.edges, { limit: Math.max(1, limit - edges - forkEdges) });
    forkLinks += await col<LinkDoc>(spaceCollection(spaceId, 'links')).countDocuments(f.links, { limit: Math.max(1, limit - links - forkLinks) });
  }
  return { edges: edges + forkEdges, links: links + forkLinks, faces };
}

/** What the merge transaction wrote, for the steps that run once it has committed: the edges it relinked, and what is said here. */
interface MergeWrite extends RelinkedEdges {
  seq: number;
  /** The unresolved versions of the absorbed entity, by the ids they left and took. */
  entityForks: ForkIds;
}

/**
 * Execute the merge: relink edges, links and face labels, drop an absorbed edge whose relinked identity a survivor
 * edge holds, apply the resolved properties to the survivor, delete the absorbed entity — ONE transaction under the
 * position floor (`inHeldTransaction`), each class of record one bulk write stamped one version and one position per row.
 *
 * Before the hold, in this order and for these reasons: the bound (`MERGE_MAX_RELINKS`, counted, so a hub is refused before its
 * edges are read and before anything is evaluated); the schema check (pure — a refusal writes nothing, not
 * even a seq); and the
 * survivor's embedding (the model is not the driver, and every await inside the hold holds every reader of the
 * space — a first-time model load inside it used to outlive the hold's deadline and fail the merge 503).
 *
 * Precondition: all property conflicts must be resolved before calling this (`mergeEntities` is the door).
 */
export async function executeMerge(
  spaceId: string,
  survivor: EntityDoc,
  absorbed: EntityDoc,
  mergedProperties: Record<string, string | number | boolean>,
  actor?: WebhookActor,
): Promise<{ entity: EntityDoc; deletedDuplicateEdgeIds: string[] }> {
  // An unresolved version is merged with nothing, as either side (Q-624 §8, D4): it changes only by resolve, delete, arrival or re-mint. And the
  // absorbed entity's forks follow the survivor (§7), so the two together may not pass the fork cap: both refused here, before anything is written.
  refuseForkEdit('entity', survivor);
  refuseForkEdit('entity', absorbed);
  await assertForksFitTogether(spaceId, 'entity', survivor._id, absorbed._id);
  // The absorbed record is deleted: its source addresses (Q-967) go to the survivor, or a query, a link and a re-import by them find nothing. More than
  // a record keeps is refused, never trimmed (checked before anything is written).
  const sources = joinedSourceAddresses(survivor, absorbed);
  if (sources.length > MAX_SOURCE_ADDRESSES) throw new MergeSourceAddressesOverBound({ survivor, absorbed, spaceId, count: sources.length, bound: MAX_SOURCE_ADDRESSES });
  const now = new Date().toISOString();
  const mergedTags = mergeTags(survivor.tags, absorbed.tags);

  /*
   * COUNTED FIRST (R6-10): a merge above the bound is refused before anything is evaluated, so the size of the merge decides nothing a
   * schema check would have to be run for, and a refusal of the size is never preceded by a rule evaluation of a record it will not write.
   */
  const tally = await relinkTally(spaceId, absorbed._id);
  if (relinkTotal(tally) > MERGE_MAX_RELINKS) {
    // The other direction is counted only here, on the refusal path, so the refusal offers it only when it is true.
    const reverseRelinks = relinkTotal(await relinkTally(spaceId, survivor._id));
    throw new MergeTooLarge({ survivor, absorbed, spaceId, tally, bound: MERGE_MAX_RELINKS, reverseRelinks });
  }

  /*
   * THE MERGE PATH RUNS THE VALIDATORS THE WRITE PATH RUNS. It did not, and nothing noticed.
   *
   * `mergeProperties` applies each property's `mergeFn`, so the survivor's properties are a value NEITHER
   * input necessarily had — a `sum` can exceed a `maximum`, a `concat` can break a `pattern`, a pick can
   * land outside an `enum`. This file imported nothing from `spaces/schema-validation.ts`, so a background
   * `automerge` that nobody invoked could write a survivor into a `strict` space that the same space would
   * have refused through `save_entity`.
   *
   * **A `strict` space refuses** (owner's ruling, 2026-08-29: a space set to strict has said it wants refusals),
   * and **`warn` reports and proceeds** — the middle setting has to keep meaning what it says. Checked BEFORE the
   * transaction: the check is pure, so a refusal writes nothing at all, where inside the transaction it rolled the
   * relinks back but had already spent their seqs.
   */
  /*
   * Judged as the write it is: what the merge INTRODUCES, against the survivor as stored (`classifyMergedEntity`). A key the survivor
   * already stores is not blamed, whether its type declares it or not; a key the absorbed brings in that the survivor lacks is.
   */
  // The meta and the schema stamp in ONE read (Q-736): the survivor is judged with it and stamped from it.
  const write = readMetaForWrite(spaceId);
  // Q-1002 (Q5): the survivor before the merge is the survivor as it MEANS (its era's units applied), so a bound its stamp exposes is pre-existing.
  const meant = (await owedUnitSet(spaceId, write, 'entity', survivor, undefined, [])).meant as EntityDoc;
  const afterRows = validateEntity(write.meta ?? {}, recordViewOf('entity', { ...survivor, properties: mergedProperties }));
  const beforeRows = validateEntity(write.meta ?? {}, recordViewOf('entity', meant));
  const check = classifyMergedEntity(write.meta, meant, mergedProperties, beforeRows, afterRows);
  // What the refusal and the warning name: the violations THIS merge introduced, never the survivor's own stored ones.
  const violations = check.introduced;
  if (check.blocked) throw new MergeSchemaViolation(survivor._id, absorbed._id, spaceId, check);
  const verdict = applyValidation(write.meta, violations);
  if (verdict.warnings.length > 0) {
    log.warn(
      `merge: the survivor '${peerText(survivor._id)}' in space '${peerText(spaceId)}' violates its own schema after merging `
      + `'${peerText(absorbed._id)}' — the merged properties are a value neither input had. The space is in 'warn' `
      + `mode so the merge PROCEEDED; these would have been refused on a direct write: `
      + peerList(verdict.warnings.map(v => `${v.field}: ${v.reason}`), '; '),
    );
  }

  /*
   * The survivor's content changed, so its vector must be recomputed — UNLESS the type is suppressed.
   *
   * A fifth inline embed, found by the gate that covers the four creators rather than by looking for it. A merge
   * in a suppressed space handed the survivor a vector nothing would remove: the merge writes the document directly
   * and never enqueues, so the queue's check was never reached. Against the survivor's STORED record (`Q-194`):
   * asking with `{ type }` alone dropped the record tier.
   */
  const suppressed = embeddingSuppressedFor(spaceId, 'entity', survivor as unknown as Record<string, unknown>);
  // The vector and the text it was made from are written together (`derivedFieldsForWrite`): the merge stored a new vector beside the
  // survivor's PREVIOUS text. With the embedder down the survivor keeps its old pair and is queued after the commit; a suppressed
  // survivor gets its searchable text and loses the vector it held.
  const mergedText = entityEmbedText(survivor.name, survivor.type, mergedTags, survivor.description, mergedProperties);
  let vector: StoredVectorFields | null = null;
  /** The survivor was not embedded inline (the embedder was down), so it is queued once the transaction has committed. */
  let survivorOwesJob = false;
  if (!suppressed) {
    try {
      vector = storedVectorFields(await embed(mergedText));
    } catch { survivorOwesJob = true; }
  }
  const derived = await derivedFieldsForWrite({ text: () => mergedText, vector, suppressed, onto: 'stored' });
  const embeddingFields = derived.set;

  const entityColl = col<EntityDoc>(spaceCollection(spaceId, 'entities'));
  // The survivor's update; `relinkAndAbsorb` folds the schema stamp into it, so the answer below carries what was stored.
  const set: Record<string, unknown> = { properties: mergedProperties, tags: mergedTags, updatedAt: now, ...embeddingFields, ...(sources.length > 0 ? { sourceAddresses: sources } : {}) };
  const unset: Record<string, ''> = { ...derived.unset };
  // Two records become one, so it nearly always makes room; a value given for a property may be larger than both that it replaces.
  const written = await withRoom(spaceId, () => mergeGrowth(spaceId, 'entity', survivor, absorbed, set, unset), () => inHeldTransaction(spaceId, 'entity.merge',
    (session) => admitSpaceWrite(spaceId, undefined, () => relinkAndAbsorb(spaceId, survivor, absorbed, { now, session, set, unset, write, check })),
    // A commit whose answer was lost may have landed: the survivor at the seq this transaction gave it IS the commit.
    { landed: async (w) => (await entityColl.countDocuments(asFilter<EntityDoc>(atReadSeq(survivor._id, w.seq)), { limit: 1 })) === 1 }));

  Object.assign(survivor, { properties: mergedProperties, tags: mergedTags, updatedAt: now, seq: written.seq, ...embeddingFields, ...(sources.length > 0 ? { sourceAddresses: sources } : {}) });
  // What the write removed is gone from the answer and the webhook too, so neither names a vector the record no longer holds.
  for (const key of Object.keys(derived.unset)) delete (survivor as unknown as Record<string, unknown>)[key];
  carryStamp(survivor, set, unset);

  /*
   * An edge or link written to the absorbed entity while the merge ran touches no document the merge's transaction wrote, so it is no write conflict and
   * would survive naming an entity that is gone. The remover's half of the two-sided check (`brain/gone-entity-references.ts`, Q-305): what still names
   * the absorbed id moves to the survivor. Never fails the merge, which has committed; the writer's own check still catches the edge it wrote.
   */
  try {
    const late = await settleReferencesToRemovedEntity(spaceId, absorbed._id, { survivorId: survivor._id, maxRelinks: MERGE_MAX_RELINKS });
    written.deletedDuplicateEdgeIds.push(...late.collapsedEdgeIds);
  } catch (err) {
    log.warn(`merge: '${peerText(absorbed._id)}' was merged into '${peerText(survivor._id)}' in '${peerText(spaceId)}', but what was written to it meanwhile could not be moved: ${peerText(err)}`);
  }

  /*
   * Now that the transaction has committed. The queue takes no session, so touching it inside the transaction let
   * the worker claim a job for an uncommitted edge, read nothing, report `gone` — which counts as success and
   * DELETES the job — and leave a re-keyed edge permanently without a vector. Relinking changes an edge's embed text
   * either way, because it is built from the endpoint NAMES. Batched, and on the background lane: a hub's thousands
   * of re-embeds must not queue ahead of the writes people are waiting on. Never thrown: the merge is stored, and
   * reporting it failed would invite a retry of a merge whose absorbed entity no longer exists.
   */
  // The survivor's own job. The write lane never throws into the write it announces (it warns inside), so the stored merge is not reported failed.
  if (survivorOwesJob) await enqueueEmbedJob(spaceId, 'entity', survivor._id, { priority: EMBED_PRIORITY.write });
  await settleRemintedForks(spaceId, 'entity', written.entityForks);
  await settleRekeyedEmbeds(spaceId, written, (err) => {
    log.warn(`merge: '${peerText(absorbed._id)}' was merged into '${peerText(survivor._id)}' in '${peerText(spaceId)}', but the embed jobs of `
      + `${written.rekeyed.length} re-keyed and ${written.deletedDuplicateEdgeIds.length} removed edge(s) were not retired: ${peerText(err)}`);
  });

  // Centralised webhook emission: a merge is an update to the survivor, deletion of the absorbed entity, and
  // deletion of any duplicate edges collapsed in the process. All fire here so every door is consistent.
  if (actor) {
    emitWebhookEvent({ event: 'entity.merged', spaceId, entry: { survivor: eventEntryOf(survivor), absorbedId: absorbed._id }, ...actor });
    emitWebhookEvent({ event: 'entity.updated', spaceId, entry: eventEntryOf(survivor), ...actor });
    emitWebhookEvent({ event: 'entity.deleted', spaceId, entry: { _id: absorbed._id }, ...actor });
    for (const dupId of written.deletedDuplicateEdgeIds) {
      emitWebhookEvent({ event: 'edge.deleted', spaceId, entry: { _id: dupId }, ...actor });
    }
  }

  // The answer of every merge door is withheld here, once: `survivor` still holds the vector and the mark the merge just wrote (it is what the events
  // above were built from), and no door may answer them (`withoutVector`, `brain/read-projection.ts`). A door that spread or returned it as is leaked both.
  return { entity: withoutVector(survivor), deletedDuplicateEdgeIds: written.deletedDuplicateEdgeIds };
}

/**
 * The merge's writes, inside its transaction: every class of record one bulk write and one seq block.
 *
 * Nothing here is awaited that is not the driver — see `inHeldTransaction`.
 */
async function relinkAndAbsorb(
  spaceId: string, survivor: EntityDoc, absorbed: EntityDoc,
  { now, session, set, unset, write, check }: {
    now: string; session: ClientSession; set: Record<string, unknown>; unset: Record<string, ''>;
    /** The pair `executeMerge` judged the survivor with, and its check: the survivor is stamped from them. */
    write: MetaForWrite; check: SchemaCheckOutcome;
  },
): Promise<MergeWrite> {
  // A merge rewrites entities, edges, links and their tombstones. Its one caller runs it inside `admitSpaceWrite`, which asks the gate and counts
  // the whole merge, so an act standing for the space refuses it and an act registered mid-merge waits for it.

  // The two versions this merge always takes — the survivor's update and the absorbed entity's tombstone — are taken FIRST, before anything is
  // written: a merge touching a record whose version is at the ceiling is refused whole (`record_version_at_ceiling`), and the refusal
  // aborts the transaction with nothing half merged. The rest are taken as the merge reaches them, inside the same transaction.
  const [survivorVersion] = await versionsFor(spaceId, [survivor._id], { parts: ['entities'], session });
  const absorbedTombstone = { _id: absorbed._id, type: 'entity' as const, deletedAt: now, originalSeq: absorbed.seq };
  const absorbedVersions = await stampTombstones(spaceId, [absorbedTombstone], { session });

  // ── 1. Relink edges ──────────────────────────────────────────────────
  // The one relink (`brain/relink-references.ts`, shared with Review's fork resolve): duplicates deleted with their tombstones, the rest re-keyed, or
  // written in place where a peer authored the edge. Its collision reads are bounded by `MERGE_MAX_RELINKS`, the bound the merge was refused at.
  const { rekeyed, deletedDuplicateEdgeIds, relinkedIds, forks } = await relinkEdgesOfRecord(spaceId, { absorbedId: absorbed._id, survivorId: survivor._id, kind: 'entity' }, { now, session });

  /*
   * ── 2. Relink FILE metadata: the face labels ──────────────────────────
   *
   * `faceEntityId` is a single-valued field on a face chunk (`{fileId}#face-chunkN`), and a merge missed it once
   * for a reason worth keeping: the gate that shipped with the `entityIds` fix derived the record kinds it checks
   * from the interfaces that DECLARE `entityIds`, so a differently-named, singular link was outside its scope by
   * construction — and the field it could not see is the biometric one. After a merge, face chunks still pointed
   * at the absorbed id, which this merge then deleted, and the surviving person's gallery silently emptied. The
   * file half was missing once before, too, and invisible from every direction: the ER model counts
   * `linkedFrom.files` as a first-class relationship, so the number was simply wrong, and a traversal from the file
   * came back empty, which reads as "nothing linked" rather than as a broken link.
   *
   * **Relinked, not unlabelled**, and that is the whole difference from the delete path. A delete means the person
   * is gone, so the labels are wrong. A merge means these two records were always the SAME person — so the absorbed
   * one's faces are the survivor's, and `faceScore` rides along because the person did not change. A file's
   * `entityIds` array went with the other five in 5.0; its links are re-keyed below.
   */
  const fileColl = col<FileMetaDoc>(spaceCollection(spaceId, 'files'));
  const affectedFiles = await fileColl
    .find(relinkFilters(spaceId, absorbed._id).faces, { session, projection: { _id: 1 } })
    .toArray() as Array<Pick<FileMetaDoc, '_id'>>;
  if (affectedFiles.length > 0) {
    const fileVersions = await versionsFor(spaceId, affectedFiles.map(f => f._id), { parts: ['files'], session });
    await withLandingStamp(spaceId, fileVersions.map(v => localRow(v.version)), (patches) => writeInOneCommands(affectedFiles.map((f, i) => ({
      updateOne: { filter: { _id: f._id }, update: { $set: { faceEntityId: survivor._id, updatedAt: now, ...patches[i]! } } },
    })), (slice, { ordered }) => fileColl.bulkWrite(asBulk<FileMetaDoc>(slice), { ordered, session }), { ordered: true }), 'entity.merge.file');
  }

  /*
   * ── 3. Relink LINK RECORDS ─────────────────────────────────────────────
   *
   * On a space that has been through the link conversion — every space, at the boot after it is created — a link is how a fact, a chrono entry or a
   * file names an entity. An entity is only ever a `to` — nothing hangs off an entity — so there is no `from` half here: the one relink
   * (`brain/relink-references.ts`) re-keys each link onto its new `to`, tombstones the old id and keeps a row the survivor already holds as it is.
   */
  await relinkLinksOfRecord(spaceId, { absorbedId: absorbed._id, survivorId: survivor._id, kind: 'entity' }, { now, session });

  // ── 3b. The absorbed entity's unresolved versions become the survivor's, re-minted under ids that derive (Q-624 §7), before its tombstone ──
  // What named a fork (an edge end, a link target) follows it to its new id inside the re-mint, and its edge half's embeds and webhooks are this merge's too.
  const reminted = await remintForks(spaceId, 'entity', [{ oldSubject: absorbed._id, newSubject: survivor._id }], { session, now });
  rekeyed.push(...reminted.rekeyed);
  deletedDuplicateEdgeIds.push(...reminted.deletedDuplicateEdgeIds);
  relinkedIds.push(...reminted.relinkedIds);

  // ── 4. Update the survivor, delete the absorbed entity + its tombstone ──
  const entityColl = col<EntityDoc>(spaceCollection(spaceId, 'entities'));
  // The schema stamp: only when the survivor this transaction read is the one `executeMerge` judged (DI-4), unstamped otherwise.
  const stamp = stampOpIfUnmoved(survivorVersion!, survivor.seq ?? null, write, check);
  foldStampOp(stamp, set, unset);
  // Q-1002: no unit is owed here, so every key the merge stores is named. The merged properties were built from both sides as they MEAN (`meantSidesOf`):
  // a quantity the resolutions left alone carries the unit of its side's era, and one a resolution set is in the usual unit now. Asked with no property
  // named, `owedUnitSet` wrote the survivor's old unit beside a value already in the new one (2 kg + 3 kg judged 5000 g and stored 5000 kg), so the record
  // judged at the schema check was not the record written (review of E1, F1). The ask stays so that every writer reaches the one question (the gate
  // `every-typed-record-writer-states-its-converted-value`), and answers nothing owed for as long as the merged properties state their own units.
  const merged = set['properties'] as Record<string, unknown>;
  const owed = await owedUnitSet(spaceId, write, 'entity', survivor, merged, Object.keys(merged));
  if (owed.properties && !('properties' in unset)) set['properties'] = owed.properties;
  // The converted quantities (Q-992) of the merged survivor, from the pair the merge was judged with, in the same write.
  foldConvertedOp(convertedOpOfUpdate(write, 'entity', survivor, set, unset, ERA_OF_PAIR), set, unset);
  const seq = await withLandingStamp(spaceId, [localRow(survivorVersion!.version)], async ([patch]) => {
    await entityColl.updateOne(asFilter<EntityDoc>({ _id: survivor._id }), asUpdate<EntityDoc>({ $set: { ...set, ...patch! }, ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}) }), { session });
    return patch!.seq;
  }, 'entity.merge.survivor');
  await entityColl.deleteOne(asFilter<EntityDoc>({ _id: absorbed._id, spaceId }), { session });
  await writeTombstone(spaceId, absorbedTombstone, absorbedVersions, session);

  return { seq, rekeyed, deletedDuplicateEdgeIds, relinkedIds, forks: allForkIds([forks, reminted.edgeForks]), entityForks: forkIdsOf(reminted) };
}

// ── The door ───────────────────────────────────────────────────────────────

/** What a merge door is answered: the plan's verdict, or the merge itself. Refusals are thrown (`mergeRefusal`). */
export type MergeOutcome =
  | { kind: 'not-found'; status: number; error: string }
  | { kind: 'invalid-resolution'; error: string }
  | { kind: 'unresolved'; plan: MergePlan }
  | { kind: 'merged'; plan: MergePlan; absorbed: EntityDoc; entity: EntityDoc; deletedDuplicateEdgeIds: string[] };

/**
 * Merge `absorbedId` into `survivorId` the way every door does: compute the plan, validate the resolutions given,
 * stop at an unresolved plan, apply the resolutions, execute.
 *
 * ONE function for the REST merge route, `POST /api/duplicates/:id/merge`, the `graph_merge` tool and automerge.
 * The sequence was written four times, and a check added to one copy is a check the other three do not make — the
 * shape this repository pays for most. A door decides only how to SAY the outcome; what happens is decided here.
 */
export async function mergeEntities(
  spaceId: string, survivorId: string, absorbedId: string, resolutions: PropertyResolution[], actor?: WebhookActor,
): Promise<MergeOutcome> {
  const result = await computeMergePlan(spaceId, survivorId, absorbedId, resolutions);
  if ('error' in result) return { kind: 'not-found', status: result.status, error: result.error };
  const { plan, fullyResolved, survivor, absorbed, survivorType, survivorProps, absorbedProps } = result;
  // Before the plan is answered: a fork named as either side is refused whatever its properties say (Q-624 §8); `executeMerge` asks again.
  refuseForkEdit('entity', survivor);
  refuseForkEdit('entity', absorbed);
  for (const c of plan.propertyConflicts) {
    if (!c.resolved) continue;
    const err = validateResolution(c.resolution!, c.type, c.customValue !== undefined);
    if (err) return { kind: 'invalid-resolution', error: `Invalid resolution for property '${c.key}': ${err}` };
  }
  if (!fullyResolved) return { kind: 'unresolved', plan };
  // Then through the one merge rule (Q-994): an absorbed peer spelling of a language is stored in canonical case. The type is the plan's own read.
  const mergedProperties = mergeProperties(null, applyResolutions(
    survivorProps, absorbedProps, plan.propertyConflicts, plan.absorbedOnlyProperties, survivorType,
  ), survivorType);
  const merged = await executeMerge(spaceId, survivor, absorbed, mergedProperties, actor);
  return { kind: 'merged', plan, absorbed, entity: merged.entity, deletedDuplicateEdgeIds: merged.deletedDuplicateEdgeIds };
}

// The check of a resolution string against a conflict's type lives in `merge-resolution-check.ts`; re-exported for the doors and the tests.
export { validateResolution };
