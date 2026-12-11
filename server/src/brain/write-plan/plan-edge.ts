/**
 * An edge write, DECIDED — every rule `upsertEdge` applies, against a read set, with nothing written.
 *
 * An edge's identity is its triplet and the kinds of its two ends, so the "existing" record is found by that
 * identity rather than by an id; a write of a triplet already stored converges onto it. The endpoint rules need
 * what the payload does not carry — the TYPE of the entity at each end, and how many other edges share this
 * subject under a functional label — and the read set holds both, including what this batch has already planned.
 *
 * ## The refusal is its own function (`Q-170`)
 *
 * `edgeRefusal` is the refusal half of the decision: the triplet, the defaults, the resolved ends, the classifier and —
 * under `strictLinkage` — whether each end exists. It is asked twice for one edge on purpose: by a door BEFORE the
 * record an inline edge hangs off is written, so that a refusal leaves nothing behind, and by `planEdge` before it decides
 * anything, because the writer cannot enforce a weaker rule than the one the door asked. It records nothing and embeds
 * nothing, so asking it is free of consequence — the property the first ask depends on.
 *
 * The kinds a plan stores are the kinds its caller RESOLVED, always. A bulk edge whose end was a `$ref` to a fact
 * used to be existence-checked as a fact and stored as an entity endpoint (`Q-193`), because the door passed a
 * kind only when the caller had typed one; the door now always passes them, and this stores what it is given.
 */
import { authorRef } from '../../config/author.js';
import { edgeEmbedText } from '../embed-text.js';
import { derivedFieldsForWrite } from '../derived-text-on-write.js';
import { stampExpiryOnCreate, applyExpiryToUpdate } from '../ttl.js';
import { getSpaceMeta, applyPropertyDefaults, validationRefuses, type ResolvedEdgeEnds } from '../../spaces/schema-validation.js';
import { functionalSubjectKey, inverseFunctionalObjectKey, edgeCardinalityOf, type CardinalityRules } from '../functional-subject.js';
import { FUNCTIONAL_GUARD, SYMMETRIC_GUARD, INVERSE_FUNCTIONAL_GUARD, BOTH_ENDS_GUARD, type EdgeGuards, type GuardField } from '../../sync/local-only-fields.js';
import { WRITE_GUARDS } from '../guard-names-its-edge.js';
import { symmetricGuardOf, type PairEdge } from '../symmetric-pair.js';
import { isStrictLinkage } from '../../spaces/space-lookup.js';
import {
  classifyEdgeUpsertAgainst, danglingReferenceCheck, EdgeSchemaViolation, recordAfterPatch, type UpdateValidation,
} from '../write-validation.js';
import { mergePropertiesOrKeep, mergeTagsOrKeep } from '../merge-fields.js';
import { type RecordFlags } from '../record-flag.js';
import { edgeIdFor } from '../edge-id.js';
import { normalisedPeriod, refusePeriodOutOfOrder, isOpenEnded, type EdgePeriod } from '../edge-validity.js';
import { RequestRefusal } from '../../util/errors.js';
import { storedEdgeKind, foldEdgeKinds, edgeEndpointKind, missingRefsRefusal } from '../entity-refs.js';
import { resolveEdgeEndpointNames } from '../edge-endpoint-names.js';
import type { EdgeDoc, SpaceMeta } from '../../config/types.js';
import { readMetaForWrite, stampOp, stampSetOf, stampUnsetOf, type MetaForWrite } from '../../spaces/schema-stamp.js';
import { convertedOp, foldConvertedOp, ERA_OF_PAIR } from '../converted-values.js';
import { owedUnitSet, namedByPatch, meantRecord } from '../unit-stamp-on-touch.js';
import { eraResolverFor, UNFINISHED_RUN } from '../../spaces/unitless-unit.js';
import type { RefKind } from '../../config/types-knowledge.js';
import { yieldToEventLoop } from '../../util/yield-to-event-loop.js';
import { ReadSet, mergeWants, type ForkRows, type ReadWant, type Triplet } from './read-set.js';
import { identityLabelIn, identityWantIn } from './identity-checks.js';
import type { WritePlan } from './types.js';
import { trustFor, sourceAddressesOnInsert, sourceAddressesOnConverge, type PlanTrust } from './trust.js';
import { convergeResult, finishInsert, foldRemovals, vectorBeforeWrite, type FoldedRemovals } from './plan-steps.js';
import { labelReadingsFor } from '../../spaces/schema-closure-memo.js';
import { endTypesAsDeclared, type LabelReadings } from '@ythril-network/schema/internal';
import { declaredEdge, convergedEdge, convergedInBody, tripletOf, tripletsToRead, type Declared, type NormalisedFrom } from './edge-declared-form.js';

export interface EdgeInput {
  from: string;
  to: string;
  label: string;
  weight?: number;
  /** The period (Q-877) as the caller wrote it; normalised to the stored form, and refused out of order, by `edgeRefusal` (`normalisedPeriod`). */
  validFrom?: string;
  validUntil?: string;
  type?: string;
  description?: string;
  properties?: Record<string, string | number | boolean>;
  tags?: string[];
  ttlDays?: number | null;
  opts?: RecordFlags & {
    waitForEmbedding?: boolean;
    onValidation?: (check: UpdateValidation) => void;
    /** Q-767: told the label and ends the write was SENT with, when it was stored in its declared form (an inverse name, a symmetric reverse). */
    onNormalised?: (from: NormalisedFrom) => void;
    fromKind?: RefKind;
    toKind?: RefKind;
  };
  /**
   * The property keys the instance itself writes on an edge, exempt from the undeclared-key rule (`Q-93`). Set by the one writer that
   * owns them (the extractor, through `bulkWrite`'s trusted argument) and by nothing that reads a request.
   */
  instanceWrittenKeys?: readonly string[];
  /** Dot paths removed from the stored edge after the merge (`foldRemovals`); refused on an insert, and a system field or a malformed path is refused by name. */
  deleteFields?: readonly string[];
  /**
   * The id of the stored edge this write is a statement of (an RDF import's statement at an edge's own address). It only addresses, never makes an
   * identity (an insert takes its id from its triplet), and it is read only when the write's own triplet is that edge's: then the write is that row
   * ({@link edgeNamedBy}). A write that names no id finds its edge by its triplet and its spellings, as every write does.
   */
  edgeId?: string;
  /** The target tag array, written as it is in place of the union (`foldRemovals`): how a caller takes one tag away. */
  replaceTags?: readonly string[];
}

// Declared in `write-validation.ts`, beside the `SchemaViolationError` it extends; re-exported because this is where the
// refusal is raised and `edges.ts` and `bulk.ts` already import it from here.
export { EdgeSchemaViolation };

/**
 * The stored edge a write names by its id (`EdgeInput.edgeId`) AND by its own triplet, as the read set holds it, or `null`: the write names no id, or its own
 * triplet (as sent, not turned to its declared form) is not that edge's. One relationship can be stored as two rows (06h: `Mia owns Fluffy` and, from before
 * the declaration, `Fluffy ownedBy Mia`); a statement at the second row's address says that row, and the declared form of its triplet is the other row's.
 * The read set must hold the triplet ({@link edgeWant} reads every spelling of the relationship), and is asked nothing for a write that names no id.
 */
export function edgeNamedBy(view: Pick<ReadSet, 'triplet'>, sent: Pick<EdgeInput, 'from' | 'to' | 'label' | 'opts' | 'edgeId'>): EdgeDoc | null {
  if (sent.edgeId === undefined) return null;
  const row = view.triplet(tripletOf(sent));
  return row !== null && row._id === sent.edgeId ? row : null;
}

/** `declared`, the declared form of `sent` (a planner entry's own `declaredEdge` call), unless `sent` is a statement of the stored row it names ({@link edgeNamedBy}): that row is judged as it is stored. */
function unlessNamed(view: Pick<ReadSet, 'triplet'>, sent: EdgeInput, declared: Declared<EdgeInput>): Declared<EdgeInput> {
  return edgeNamedBy(view, sent) !== null ? { input: sent } : declared;
}

export interface EdgePlanned {
  plan: WritePlan;
  /** Whether the triplet was stored before this write — what a batch counts as updated. */
  existed: boolean;
  /** Q-767: the label and ends as sent, when the edge planned is its declared form (an inverse name, a symmetric reverse). */
  normalisedFrom?: NormalisedFrom;
}

/**
 * The record an inline edge hangs off, as a refusal needs to know it BEFORE that record is written.
 *
 * - `id` is the record's own, or — for a create — a placeholder no collection holds (`minted`), which is what an edge's
 *   `from` is while the record does not exist yet.
 * - `type` is the type the record WILL have, `null` when it has none (`undefined` never): an entity's `endpoints` rule
 *   is judged by the type the write leaves, not by the stored one, and a subject that is not an entity has none.
 * - `minted`: nothing stored can be an edge from it, so its triplets and its functional count are answered without a read.
 *
 * Built by one function (`connectionSubject`, `brain/write-connections.ts`), because a door building it by hand is a door
 * that reads the stored type of a record its own patch is about to change.
 */
export interface EdgeSubject { id: string; type: string | null; minted: boolean }

/**
 * What `edgeRefusal` and `planEdge` will ask the read set: the entity ends' types, the existence of every other end
 * (`strictLinkage` only — a lax space refuses nothing for a dangling end), the triplet, a functional label's subject.
 *
 * With a `subject`, the subject's own end is neither read nor looked up: the caller already says what it is, and for a
 * `minted` one nothing stored can match its triplet or share its functional label.
 */
export function edgeWant(spaceId: string, sent: EdgeInput, subject?: EdgeSubject, trust?: PlanTrust): ReadWant {
  const planMeta = edgeTrust(spaceId, trust)?.planMeta;
  // Q-767: the want reads what the plan will judge, the DECLARED edge (an inverse name swapped), and for a symmetric label its reverse too.
  const readings = labelReadingsFor(readMetaForWrite(spaceId, planMeta));
  const input = declaredEdge(readings, sent).input;
  const { from, to, label } = input;
  // The want asks what the plan will ask: under a plan schema, whether the label is one-only is the plan schema's answer.
  const meta = readMetaForWrite(spaceId, planMeta).meta;
  const functional = planMeta ? functionalIn(meta, label) : isFunctionalLabel(spaceId, label);
  const rules = { ...cardinalityIn(undefined, readings, label), functional };
  const fromKind = input.opts?.fromKind;
  const toKind = input.opts?.toKind;
  const ends = [{ id: from, kind: edgeEndpointKind(fromKind) }, { id: to, kind: edgeEndpointKind(toKind) }]
    .filter(e => e.id !== subject?.id);
  const entityEnds = ends.filter(e => e.kind === 'entity').map(e => e.id);
  const exist: NonNullable<ReadWant['exist']> = {};
  if (isStrictLinkage(spaceId)) {
    for (const e of ends) if (e.kind !== 'entity') exist[e.kind] = [...(exist[e.kind] ?? []), e.id];
  }
  return {
    records: entityEnds.length > 0 ? { entity: entityEnds } : {},
    ...(Object.keys(exist).length > 0 ? { exist } : {}),
    // The declared triplet first (a batch keys its pending target by it), the reverse beside it in the same `$or`: no read is added.
    ...(subject?.minted ? {} : { triplets: tripletsToRead(readings, input) }),
    // A minted subject has no stored edges, unless the declared edge runs INTO it (an inverse name): its subject is then a stored record.
    ...cardinalityWant(readings, { from, to, label }, rules, subject?.minted ? subject.id : undefined),
    // Q-774: an identity label (RDF on) walks both ends for the identity check, which `resolvedEnds` asks; nothing for any other label.
    ...identityWantIn(meta, label, from, to),
  };
}

/**
 * The counts a label's rules read, as the read set loads them: the functional subject, the inverse-functional object (Q-773) and, for a
 * symmetric functional label, both ends in both directions (B-773-4). THE one place the want of a count is spelled, for the write doors
 * (`edgeWant`) and the arrival page alike, so a door never counts with less than the plan asks. An end that is `minted` (a record not stored
 * yet) has no stored edges at all, and is read for nothing.
 */
function cardinalityWant(
  readings: LabelReadings, e: { from: string; to: string; label: string }, rules: CardinalityRules, minted?: string,
): Pick<ReadWant, 'functional' | 'inverseFunctional'> {
  const counted = countedEnds(e, rules);
  const subjects = counted.subjects.filter(id => id !== minted);
  const objects = counted.objects.filter(id => id !== minted);
  return {
    ...(subjects.length > 0 ? { functional: subjects.map(id => functionalSubjectOf(readings, id, e.label)) } : {}),
    ...(objects.length > 0 ? { inverseFunctional: objects.map(id => inverseFunctionalObjectOf(readings, id, e.label)) } : {}),
  };
}

/**
 * The ends a label's counts are read at, THE one place "a symmetric functional label counts at both ends" (B-773-4) is written: the ends whose
 * subject count (`subjects`) and object count (`objects`) the edge joins. The subject's own end comes first in each list, the other end after
 * it only for a symmetric functional label. The want (`cardinalityWant`) and the arrival page's earlier edges (`resolveEdgeEndsOfPage`) both ask it.
 */
function countedEnds(e: { from: string; to: string }, rules: CardinalityRules): { subjects: string[]; objects: string[] } {
  const both = rules.functional && rules.symmetric;
  return {
    subjects: [...(rules.functional ? [e.from] : []), ...(both ? [e.to] : [])],
    objects: [...(rules.inverseFunctional || both ? [e.to] : []), ...(both ? [e.from] : [])],
  };
}

/** The object `(to, label)` an inverse-functional count loads, with the label's inverse name: the mirror of {@link functionalSubjectOf}. */
function inverseFunctionalObjectOf(readings: LabelReadings, to: string, label: string): NonNullable<ReadWant['inverseFunctional']>[number] {
  const inverse = readings.inverseNameOf(label);
  return { to, label, ...(inverse !== undefined ? { alsoUnder: inverse } : {}) };
}

/**
 * The cardinality rules a DECLARED label carries: `functional` (from `meta`, as {@link functionalIn} reads it), and from the readings whether it
 * is inverse-functional (Q-773, a contradicting declaration ignored) and symmetric (a functional one is then held at both ends).
 */
export function cardinalityIn(meta: SpaceMeta | undefined, readings: LabelReadings, label: string): CardinalityRules {
  const reading = readings.of(label);
  return {
    functional: functionalIn(meta, label),
    inverseFunctional: reading?.flipped === false && reading.inverseFunctional,
    symmetric: reading?.symmetric === true,
  };
}

/**
 * A functional subject as the read set loads it: `(from, label)`, plus the label's inverse name when it declares one, so a legacy row stored under
 * that name (`Fluffy keptBy Mia` for `Mia keeps Fluffy`) counts at its DECLARED subject. THE one place the want of a functional count is spelled:
 * the create doors, a patch, an arrival and a schema convert all load their subjects through it, so none counts without the legacy rows.
 */
function functionalSubjectOf(readings: LabelReadings, from: string, label: string): NonNullable<ReadWant['functional']>[number] {
  const inverse = readings.inverseNameOf(label);
  return { from, label, ...(inverse !== undefined ? { alsoUnder: inverse } : {}) };
}

/**
 * Whether the space declares this label functional — a subject carries at most one edge under it. One reading
 * for the want and the plan: if they disagreed, the plan would ask the read set for a count it never loaded.
 */
export function isFunctionalLabel(spaceId: string, label: string): boolean {
  return functionalIn(getSpaceMeta(spaceId), label);
}

/**
 * {@link isFunctionalLabel} asked of a meta the caller already holds: a write that validates with `write.meta` asks this, so the label's
 * rule and the schema it stamps are read once, from one meta (Q-736, Q1). The spaceId form stays for what decides what to LOAD.
 */
export function functionalIn(meta: SpaceMeta | undefined, label: string): boolean {
  return meta?.typeSchemas?.edge?.[label]?.functional === true;
}

/**
 * The write guard an edge at `(from, label)` is stored with in `spaceId` — `functionalSubjectKey(from, label)` when the label
 * is functional AND the space refuses (`validationRefuses`), else `undefined`: the edge carries no marker.
 *
 * ## What it prevents
 *
 * Two writers decided "does this edge carry a guard" — the planner's insert and a patch that relabels — each asking
 * `isFunctionalLabel` and `validationRefuses` and each building the key. A `warn` or `off` space lets a second edge through, and a
 * marker there turns that into a duplicate-key error nobody can explain; a writer that left the refusal out would do exactly
 * that. One function, so the condition and the key are never spelled apart.
 */
export function guardFor(spaceId: string, from: string, label: string): string | undefined {
  return guardIn(getSpaceMeta(spaceId), from, label);
}

/**
 * {@link guardFor} decided from a meta the caller already holds: THE one place the guard is decided. A stamping write asks it with the meta it
 * validated with (`write.meta`), so the guard and the schema stamp come from one read of the schema (Q-736, Q1).
 */
export function guardIn(meta: SpaceMeta | undefined, from: string, label: string): string | undefined {
  return functionalIn(meta, label) && validationRefuses(meta) ? functionalSubjectKey(from, label) : undefined;
}

/** The guards that hold "at most one at a time" (Q-879): on an open-ended edge only, so a write that opens or closes the period restamps them. */
export const CARDINALITY_GUARDS = [FUNCTIONAL_GUARD, INVERSE_FUNCTIONAL_GUARD, BOTH_ENDS_GUARD] as const;

/**
 * Every write guard an edge is stored with, decided in ONE place: the functional guard (`guardIn`: a functional label in a space that refuses)
 * the symmetric one (`symmetricGuardOf`: a symmetric label, in every mode), the inverse-functional one (Q-773) and the both-ends one (Q-1067: a
 * label both symmetric and functional, in a space that refuses). An insert stamps the result, a relabel restamps it in the same write, and a
 * writer that keeps one guard and forgets another is the defect `every-edge-writer-says-what-it-does-with-the-functional-guard` holds.
 * The period rides in (Q-879): the cardinality guards ({@link CARDINALITY_GUARDS}) only on an open-ended edge, the symmetric one keyed with the start.
 */
export function guardsIn(meta: SpaceMeta | undefined, readings: LabelReadings, e: PairEdge): EdgeGuards {
  // Q-879: the cardinality guards ("at most one at a time") sit only on an OPEN-ended edge (no `validUntil`): two open-ended edges at one end always
  // overlap, and a closed period is held by the planner's count of overlapping periods alone (`WRITE_GUARDS` keys nothing on a closed row).
  const open = isOpenEnded(e);
  const functional = open ? guardIn(meta, e.from, e.label) : undefined;
  const symmetric = symmetricGuardOf(readings, e);
  // Q-773: the object's key, by the functional guard's rule (an inverse-functional label in a space that refuses), in a field of its own.
  const rules = cardinalityIn(meta, readings, e.label);
  const inverse = open && rules.inverseFunctional && validationRefuses(meta) ? inverseFunctionalObjectKey(e.to, e.label) : undefined;
  // Q-1067: a label both symmetric and functional holds one edge per END, so the guard holds both ends' keys and a writer at either end meets it:
  // by the functional guard's rule (a space that refuses) plus `symmetric`. Its value is the table's row, never spelled a second time here.
  const bothEnds = open && rules.functional && rules.symmetric && validationRefuses(meta) ? WRITE_GUARDS[BOTH_ENDS_GUARD].keyOf({ from: e.from, to: e.to, label: e.label }) : undefined;
  return {
    ...(functional !== undefined ? { [FUNCTIONAL_GUARD]: functional } : {}),
    ...(symmetric !== undefined ? { [SYMMETRIC_GUARD]: symmetric } : {}),
    ...(inverse !== undefined ? { [INVERSE_FUNCTIONAL_GUARD]: inverse } : {}),
    ...(bothEnds !== undefined ? { [BOTH_ENDS_GUARD]: bothEnds } : {}),
  };
}

/**
 * The endpoint facts for an edge's ends, read from the store — for a write that is not planned here (a patch,
 * which may change the label and so the rules). Through a one-shot read set, so a patch and a create resolve
 * ends by the same rule rather than by two implementations of it.
 */
export async function resolveEdgeEndsForWrite(
  spaceId: string, input: Pick<EdgeInput, 'from' | 'to' | 'label' | 'opts'>,
  /** The id of the stored edge this write replaces (a patch): never evidence against the write itself. */
  replacing?: string,
  /** The period the write leaves the edge with (Q-879), the stored form: the counts take only the edges whose periods overlap it. */
  period: EdgePeriod = {},
): Promise<ResolvedEdgeEnds> {
  const [ends] = await resolveEdgeEndsOfPage(spaceId, [{
    from: input.from, to: input.to, label: input.label, fromKind: input.opts?.fromKind, toKind: input.opts?.toKind, ...period,
  }], 'refuse', replacing);
  return ends!;
}

/** An edge as a page of them carries it: the stored shape, which a peer or a backup may have filled with anything — every field may be absent or not a string. */
export interface EdgeOfPage { from?: unknown; to?: unknown; label?: unknown; fromKind?: unknown; toKind?: unknown; [field: string]: unknown }

/** Edges judged between two turns of the event loop, as the arrival recorder does (R6-1). */
const ENDS_YIELD_EVERY = 50;

/**
 * The ends of every edge of a page, by index — the page's version of `resolveEdgeEndsForWrite`, which is its one-edge case, so a write, a
 * patch and an arrival resolve the type of an end and the count of a functional subject by ONE rule (`resolvedEnds`).
 *
 * ## What it prevents
 *
 * The arrival recorder judged an edge with no ends, so `endpoints` and `functional` were never checked for what a peer sent or an admin
 * restored: the local write path resolved them, the arrival did not, and the statistic an operator reads under-reported (Q-443). The
 * resolution is here, beside the rule that reads it, and not a second copy beside the recorder.
 *
 * ## What it answers
 *
 * - **Only a label that declares a rule costs a read.** An edge whose label declares neither `endpoints` nor `functional` gets `{}` and
 *   no round trip; a page of such edges reads nothing. The rest share ONE read set: one by-id read of the entities the ends name (chunked by
 *   its reader) and one read of the edges at the functional subjects (chunked at 500). No triplet and no existence is asked.
 * - **The page's EARLIER edges at a subject count as held**, as a batch write counts them (`sameBody`), grouped by `functionalSubjectKey` so
 *   the work grows with the size of a subject and not of the page. The row therefore falls on the edge that gives its subject another one;
 *   a stored edge that arrives again is not another edge (an edge is not its own duplicate, by identity), and a fork of it is not either.
 * - **An end that resolves to nothing has no type** (`undefined`, not `null`): a dangling end, or an entity that arrives in a later page, is
 *   unchecked. It reads what THIS instance stores, never what the sender believed (D-9).
 * - **A row that cannot be an edge** (a `from`, `to` or `label` that is not a string — the subject count throws on one) gets `{}`: the
 *   writer refuses such a document, and a recorder must not be the thing that stops a page.
 * - **A fork neither counts nor is counted for `functional`** ("a fork is never another edge", P-6). A row carrying a string `forkOf` — the
 *   unchosen version of an edge, planned as a fork here or replicated as one — is given no count, and its triplet is never added to the page's
 *   earlier edges, so it records no `functional` for a subject it adds nothing to and gives no later edge of the page another one to meet. Its
 *   ENDS are resolved like any edge's: it is the same relationship as its parent, and `endpoints` judges what the sender chose.
 * - **An end that names an entity FORK row is unresolved** under `forkEnds: 'unresolved'` (the arrival recorder): an unchosen version is not
 *   what an end names, and the refusal a write meets (`ForkRowReadOnly`) would end the recording of the whole page, property violations
 *   included. The default `'refuse'` is the local write path's, which keeps that refusal: a patch onto a fork row stays refused.
 */
export async function resolveEdgeEndsOfPage(spaceId: string, edges: readonly EdgeOfPage[], forkEnds: ForkRows = 'refuse', replacing?: string): Promise<ResolvedEdgeEnds[]> {
  const meta = getSpaceMeta(spaceId);
  const governed = (label: string): boolean => {
    const schema = meta?.typeSchemas?.edge?.[label];
    return schema?.functional === true || schema?.inverseFunctional === true || schema?.endpoints !== undefined || identityLabelIn(meta, label);
  };
  const kindOf = (kind: unknown): RefKind | undefined => (typeof kind === 'string' ? kind as RefKind : undefined);
  const readings = labelReadingsFor(readMetaForWrite(spaceId));
  const judged: Array<{ at: number; fork: boolean; input: Pick<EdgeInput, 'from' | 'to' | 'label' | 'opts'>; rules: CardinalityRules; flipped: boolean; period: EdgePeriod }> = [];
  const NONE: CardinalityRules = { functional: false, inverseFunctional: false, symmetric: false };
  edges.forEach((e, at) => {
    const { from, to, label } = e;
    if (typeof from !== 'string' || typeof to !== 'string' || typeof label !== 'string') return;
    const fromKind = kindOf(e.fromKind);
    const toKind = kindOf(e.toKind);
    /*
     * Q-767: a row stored under an inverse name is judged as the declared edge: the stored label's rules, its ends AND end kinds swapped
     * (a fact at the declared `from` is never looked for among entities), its functional subject the declared one. The ends answered are
     * the row's own (`endTypesAsDeclared` turns them back), which `validateEdge` reads from the other side for such a row.
     */
    const declared = declaredEdge(readings, { from, to, label, opts: { ...(fromKind ? { fromKind } : {}), ...(toKind ? { toKind } : {}) } });
    if (!governed(declared.input.label)) return;
    const fork = typeof e.forkOf === 'string';
    // Q-879: the row's period as stored (a stored-form text, or open): the counts take only the edges whose periods overlap it.
    const period: EdgePeriod = {
      ...(typeof e.validFrom === 'string' ? { validFrom: e.validFrom } : {}), ...(typeof e.validUntil === 'string' ? { validUntil: e.validUntil } : {}),
    };
    judged.push({ at, fork, rules: fork ? NONE : cardinalityIn(meta, readings, declared.input.label), input: declared.input, flipped: declared.normalisedFrom !== undefined, period });
  });
  const out: ResolvedEdgeEnds[] = edges.map(() => ({}));
  if (judged.length === 0) return out;

  const view = new ReadSet(spaceId);
  if (replacing !== undefined) view.noteReplaced(replacing);
  const entityEnds = judged.flatMap(({ input }) => [
    ...(edgeEndpointKind(input.opts?.fromKind) === 'entity' ? [input.from] : []),
    ...(edgeEndpointKind(input.opts?.toKind) === 'entity' ? [input.to] : []),
  ]);
  const counted = judged.map(({ input, rules }) => cardinalityWant(readings, input, rules));
  // Q-774: the page's identity edges (a fork row is no class member, and is not judged) walk both ends in the same load.
  const identity = judged.filter(j => !j.fork).map(({ input }) => identityWantIn(meta, input.label, input.from, input.to));
  await view.load(mergeWants([{ records: { entity: entityEnds } }, ...counted, ...identity]));
  /** The page's earlier identity edges, which an identity edge is judged beside (as a batch's planned ones are). */
  const earlierIdentity: Triplet[] = [];

  // The page's earlier counted edges, under each end they count at (`S` its subject, `O` its object): an edge's same-body edges are those at its
  // own ends, so the work grows with the size of an end and not of the page.
  const earlier = new Map<string, Triplet[]>();
  const listAt = (key: string): Triplet[] => earlier.get(key) ?? [];
  let n = 0;
  for (const { at, fork, input, rules, flipped, period } of judged) {
    const S = `S${functionalSubjectKey(input.from, input.label)}`;
    const O = `O${inverseFunctionalObjectKey(input.to, input.label)}`;
    // The earlier edges at the subject's and the object's own ends, and, for a symmetric functional label, at the other end of each too.
    const counted = countedEnds(input, rules);
    const before = [...listAt(S), ...listAt(O),
      ...counted.objects.slice(1).flatMap(id => listAt(`O${inverseFunctionalObjectKey(id, input.label)}`)),
      ...counted.subjects.slice(1).flatMap(id => listAt(`S${functionalSubjectKey(id, input.label)}`))];
    // A fork row is judged with no meta for identity (it is no class member); every other identity edge beside the page's earlier ones.
    const ends = resolvedEnds(view, input, rules, fork ? undefined : meta, { sameBody: before, forkEnds, identityBody: earlierIdentity, period });
    if (!fork && identityLabelIn(meta, input.label)) earlierIdentity.push({ from: input.from, to: input.to, label: input.label });
    out[at] = endTypesAsDeclared(ends, flipped);
    if (rules.functional || rules.inverseFunctional) {
      const triplet: Triplet = { from: input.from, to: input.to, label: input.label, fromKind: input.opts?.fromKind, toKind: input.opts?.toKind, ...period };
      for (const key of [S, O]) { const list = earlier.get(key); if (list) list.push(triplet); else earlier.set(key, [triplet]); }
    }
    if (++n % ENDS_YIELD_EVERY === 0) await yieldToEventLoop();
  }
  return out;
}

/**
 * What a write needs to know about an edge's endpoints before a schema rule can be checked.
 *
 * `validateEdge` is pure and synchronous — two gates import it from `dist` and call it with plain objects — so
 * it cannot look anything up. The writer resolves and hands over what it FOUND, and an absent field is never a
 * violation: that is what lets the bulk importer, which legitimately cannot resolve a forward reference, use
 * the same validator without being told its payload is wrong.
 *
 * - **`null` is not `undefined`.** `null` means the entity is there and has no type, which an `endpoints` list
 *   matches with `UNTYPED`; `undefined` means it could not be resolved — a dangling reference, which
 *   `strictLinkage: false` makes a deliberate state. Collapsing them lets every untyped entity past every rule.
 * - **Types only for ENTITY ends.** `endpoints` is a vocabulary of entity types plus `UNTYPED`; a fact, chrono
 *   entry or file has no type in it, so resolving one would invent a value the schema cannot express.
 * - **The count excludes the edge being written.** An edge is not its own duplicate; without the exclusion a
 *   `functional` label can be written once and never touched again.
 */
/** What `resolvedEnds` judges beside the edge: the subject, the same-body edges the counts exclude, how a fork row reads, the earlier identity edges. */
/** `period`: the period the edge is LEFT with (Q-879), the stored form; the counts take only the edges whose periods overlap it. Absent: open both ends. */
interface ResolvedEndsOptions { subject?: EdgeSubject; sameBody?: readonly Triplet[]; forkEnds?: ForkRows; identityBody?: readonly Triplet[]; period?: EdgePeriod }

function resolvedEnds(
  view: ReadSet, input: Pick<EdgeInput, 'from' | 'to' | 'label' | 'opts'>, rules: CardinalityRules, meta: SpaceMeta | undefined,
  { subject, sameBody = [], forkEnds = 'refuse', identityBody = sameBody, period = {} }: ResolvedEndsOptions = {},
): ResolvedEdgeEnds {
  const out: ResolvedEdgeEnds = {};
  // The subject's type is the type its record will HAVE, so it is never read back from the store (which holds the old one).
  const typeOf = (id: string): string | null | undefined => {
    if (id === subject?.id) return subject.type;
    const doc = view.stored('entity', id, forkEnds);
    return doc === null ? undefined : (typeof doc['type'] === 'string' ? doc['type'] : null);
  };
  if (edgeEndpointKind(input.opts?.fromKind) === 'entity') {
    const t = typeOf(input.from);
    if (t !== undefined) out.fromType = t;
  }
  if (edgeEndpointKind(input.opts?.toKind) === 'entity') {
    const t = typeOf(input.to);
    if (t !== undefined) out.toType = t;
  }
  // The counts at the subject and the object (Q-773), and at both ends for a symmetric functional label (B-773-4): the one helper's.
  const edge = {
    from: input.from, to: input.to, label: input.label, fromKind: input.opts?.fromKind, toKind: input.opts?.toKind,
    ...(period.validFrom !== undefined ? { validFrom: period.validFrom } : {}), ...(period.validUntil !== undefined ? { validUntil: period.validUntil } : {}),
  };
  // Q-774: an identity edge (RDF on) against the identity edges and types held, the body's earlier identity edges included.
  // The subject is judged by the type its record will have (`typeOf`), as its `endpoints` rule is, never by the stored one or by none.
  const identity = view.identityOf(edge, meta, identityBody, id => (id === subject?.id ? subject.type : undefined));
  return Object.assign(out, edgeCardinalityOf(view.endCounts(sameBody), edge, rules), identity.length > 0 ? { identity } : {});
}

/** What an edge write that was NOT refused leaves its caller: the stored edge it lands on, the properties to store, and the classification. */
export interface EdgeAllowed {
  existing: EdgeDoc | null;
  /** The caller's properties with the space's defaults filled in — on an insert only, so an update cannot resurrect a deletion. */
  withDefaults: EdgeInput['properties'];
  check: UpdateValidation;
  /** The pair the classification judged with, handed back so the planner stamps from the very meta the check read (Q-736). */
  write: MetaForWrite;
  /** The removals the write asked, applied to the stored edge's merged fields: the record the check judged is the one the planner writes. */
  folded: FoldedRemovals;
  /** Q-767: the write in the form it was judged and is stored in (declared, converged onto a stored or same-body symmetric reverse). */
  input: EdgeInput;
  /** The label and ends as this refusal was handed them, when `input` differs from them. */
  normalisedFrom?: NormalisedFrom;
}

/**
 * Refuse an edge write that the space's rules do not allow — or return what the write would be allowed to store.
 *
 * ## What it prevents
 *
 * The refusal of an edge was decided in three places: the planner (schema), the doors (an end that names nothing) and,
 * for an edge a record write carries inline, nowhere before the record was stored. A record whose inline edge was
 * refused AFTER it was written is a caller told "refused" holding a row they did not ask for. This is the one
 * function that decides, and a door asks it before it writes anything.
 *
 * ## What it is
 *
 * Pure: it reads only what the read set holds and records NOTHING in it — no `noteWritten`, so a refused edge leaves no
 * phantom behind for the next item of a batch — and starts no embedding. The caller must have `load`ed what
 * `edgeWant` names, with the same `subject`.
 *
 * - **`strictLinkage` only** refuses an end that names nothing, in the collection its kind names. A lax space has
 *   chosen to accept dangling ends. The subject's own end is not asked about: it is the record being written.
 * - **`subject`** says what the edge hangs off when that record is not stored yet (or about to change): its type is the
 *   type the write leaves, and a minted one has no stored edges.
 * - **`sameBody`** is the edges of the same write that already passed. A refusal records nothing, so without it two
 *   edges under one `functional` label in one body would each meet a count that cannot see the other.
 *
 * A violation the stored edge already had does not refuse an unrelated write (`classifyEdgeUpsertAgainst`); only what
 * this write introduces does.
 *
 * `write` is the caller's one read of the meta and its stamp (`readMetaForWrite`): the schema, the functional rule and the stamp the
 * planner writes all come from it, never from a second read here (Q-736, Q1).
 */
export function edgeRefusal(
  spaceId: string, asWritten: EdgeInput, view: ReadSet, subject: EdgeSubject | undefined, sameBody: readonly EdgeInput[],
  write: MetaForWrite, meant: MeantEdges,
): EdgeAllowed {
  // Q-877: the period in its stored form, before anything reads the input, so every door's edge (single, inline, bulk) is judged and stored with it.
  const sent = normalisedPeriod(asWritten);
  // Q-767: the DECLARED edge is judged and stored (an inverse name swapped), converged onto a stored symmetric reverse (`storedEdgeOf`) or
  // onto one that passed earlier in this body (U9); the body's earlier edges are counted in their declared form too.
  const readings = labelReadingsFor(write);
  const declared = unlessNamed(view, sent, declaredEdge(readings, sent));
  const passed = sameBody.map(e => tripletOf(declaredEdge(readings, e).input));
  if (subject?.minted) view.mint(subject.id);
  const found = storedEdgeOf(view, declared.input, readings);
  const inBody = found.existing ? undefined : convergedInBody(readings, found.input, passed);
  const input = inBody?.input ?? found.input;
  const normalisedFrom = declared.normalisedFrom ?? found.normalisedFrom ?? inBody?.normalisedFrom;
  const { from, to, label, properties, opts } = input;
  if (isStrictLinkage(spaceId)) {
    for (const [id, kind, field] of [[from, edgeEndpointKind(opts?.fromKind), 'from'], [to, edgeEndpointKind(opts?.toKind), 'to']] as const) {
      if (id === subject?.id) continue;
      // The row (`reference_not_found`) says this refusal's own sentence: both are `missingReferencesText`.
      const dangling = missingRefsRefusal(spaceId, field, kind, view.missing(kind, [id]));
      if (dangling) throw new EdgeSchemaViolation(danglingReferenceCheck(spaceId, field, kind, id));
    }
  }
  // An edge this batch deletes and writes again is the same record (its identity is its triplet): converged onto the deleted one, and the
  // group drops the delete (`commitWriteGroup`), never two plans of one id.
  const existing = found.existing;
  // Q-1002 (Q5): the stored edge as it MEANS (its era's units written beside its unit-less quantities) is what the write is folded over and judged
  // against, so a bound its stamp exposes is pre-existing and never read in the usual unit now. The raw edge is handed back: the planner owes its units.
  const before = existing ? meant(existing) : null;

  /*
   * THE SCHEMA IS ENFORCED HERE, so that no caller can reach the collection around it — owner's ruling,
   * 2026-08-29: "upsertEdge should validate of course." Defaults fill in what the caller omitted before
   * validation and only on an INSERT.
   */
  const withDefaults = existing ? properties : applyPropertyDefaults(write.meta?.typeSchemas?.edge?.[label], properties);
  // The removals, after the merge: what the edge is LEFT with, and what the converge sets and unsets (`foldRemovals`).
  const folded = foldRemovals('edge', existing, existing ? {
    ...(input.tags !== undefined ? { tags: mergeTagsOrKeep(existing.tags, input.tags) } : {}),
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.weight !== undefined ? { weight: input.weight } : {}),
    ...(input.validFrom !== undefined ? { validFrom: input.validFrom } : {}),
    ...(input.validUntil !== undefined ? { validUntil: input.validUntil } : {}),
    ...(properties !== undefined ? { properties: mergePropertiesOrKeep(existing.properties, withDefaults, write.meta?.typeSchemas?.edge?.[label]) } : {}),
  } : {}, input, write.meta?.typeSchemas?.edge?.[label]);
  // Q-877: the period the edge is LEFT with (a stated bound over the stored other one, a removal applied) holds for some instant, or nothing is written.
  const leftPeriod = (existing ? folded.left : input) as { validFrom?: string; validUntil?: string };
  refusePeriodOutOfOrder(leftPeriod.validFrom, leftPeriod.validUntil, asWritten);
  // Q-879: the start of the period is part of the edge's identity, and a write that lands on a stored edge found it BY that start, so it cannot take
  // the start away: that is a move onto another identity, which `update_edge` makes (a re-key).
  if (existing && existing.validFrom !== undefined && leftPeriod.validFrom === undefined) {
    throw new RequestRefusal('`validFrom` cannot be removed by writing the edge again: the start of its period is part of its identity (two periods '
      + 'of one relationship are two edges). Remove or change it with `update_edge` (PATCH), which moves the edge onto the identity it leaves.');
  }
  // The counts at the subject and the object read the period the edge is LEFT with (Q-879): only edges whose periods overlap it count.
  const ends = resolvedEnds(view, input, cardinalityIn(write.meta, readings, label), write.meta, { subject, sameBody: passed, period: leftPeriod });
  // A removal is judged on the edge it leaves, as a PATCH is; every other write on the merge of what it states over what is stored. An edge with
  // an era (Q-1002) is judged as the planner writes it, its owed units included, against the edge as it means.
  const owedAfter = before !== null && before !== existing ? owedPropertiesOf(existing!, before, folded, namedByPatch(input.properties, input.deleteFields)) : null;
  const check = owedAfter !== null
    ? classifyEdgeUpsertAgainst(write.meta, before,
      recordAfterPatch(existing!, { ...(input.type !== undefined ? { type: input.type } : {}), ...folded.data, properties: owedAfter }, folded.unset), ends, input.instanceWrittenKeys)
    : folded.removing
    ? classifyEdgeUpsertAgainst(write.meta, existing,
      recordAfterPatch(existing!, { ...(input.type !== undefined ? { type: input.type } : {}), ...folded.data }, folded.unset), ends, input.instanceWrittenKeys)
    : classifyEdgeUpsertAgainst(write.meta, existing,
      { label, description: input.description, tags: existing === null && input.replaceTags ? [...input.replaceTags] : input.tags, properties: withDefaults }, ends, input.instanceWrittenKeys);
  if (check.blocked) throw new EdgeSchemaViolation(check);
  return { existing, withDefaults, check, write, folded, input, ...(normalisedFrom ? { normalisedFrom } : {}) };
}

/**
 * The stored edge a DECLARED `input` lands on (its triplet and end kinds, or the one this batch deleted under it), as the read set holds it,
 * and the input in that edge's orientation: a symmetric write backwards converges onto the stored reverse (`convergedEdge`). The one lookup
 * `meantEdgesFor` and `edgeRefusal` both make, so the era read and the refusal always name the same row (R3 pick A).
 */
function storedEdgeOf(
  view: ReadSet, input: EdgeInput, readings: LabelReadings,
): { input: EdgeInput; existing: EdgeDoc | null; normalisedFrom?: NormalisedFrom } {
  return convergedEdge(view, input, readings);
}

/**
 * The stored edges an edge refusal judges, each as it MEANS (Q-1002): its era's units written beside its unit-less quantities. Made for a set of
 * inputs by {@link meantEdgesFor}; asked for an edge it was not made for, it throws, since that edge's era was never read.
 */
export type MeantEdges = (existing: EdgeDoc) => EdgeDoc;

/**
 * The {@link MeantEdges} of the stored edges `inputs` name in `view` (loaded with their `edgeWant`), under `write`: one era read for all of them.
 * Every caller of {@link edgeRefusal} asks it first, so the refusal (synchronous, shared by the bulk pre-checks) never judges a bare number.
 */
export async function meantEdgesFor(
  spaceId: string, write: MetaForWrite, view: ReadSet, inputs: readonly EdgeInput[], subject?: EdgeSubject,
): Promise<MeantEdges> {
  // A minted subject has no stored edges (the refusal mints it the same way): its triplets were never loaded and need no read.
  if (subject?.minted) view.mint(subject.id);
  // Q-767: each input in its declared form, converged as the refusal will converge it, so the row read here is the row it judges.
  const readings = labelReadingsFor(write);
  const stored = inputs.map(i => storedEdgeOf(view, unlessNamed(view, i, declaredEdge(readings, i)).input, readings).existing).filter((e): e is EdgeDoc => e !== null);
  const eraOf = stored.length === 0 ? undefined : await eraResolverFor(spaceId, write, 'edge', stored, UNFINISHED_RUN);
  const read = new Set(stored);
  return (existing) => {
    if (!read.has(existing) || eraOf === undefined) throw new Error(`meantEdgesFor: edge '${existing._id}' was not among the edges its era was read for`);
    return meantRecord(existing, eraOf(existing));
  };
}

/**
 * The properties an edge with an era is left with as the planner writes them: the folded properties (or the stored ones) with each owed unit
 * (a unit of `before`, the edge as it means, that the stored edge lacks) beside a value the caller did not name and that still has no unit.
 */
function owedPropertiesOf(existing: EdgeDoc, before: EdgeDoc, folded: FoldedRemovals, named: readonly string[]): Record<string, unknown> {
  const left: Record<string, unknown> = { ...((folded.data['properties'] as Record<string, unknown> | undefined) ?? existing.properties ?? {}) };
  const stored = (existing.properties ?? {}) as Record<string, unknown>;
  const meant = (before.properties ?? {}) as Record<string, unknown>;
  for (const p of Object.keys(stored)) {
    // The spelling `meantRecord` writes the era's unit under, read back: never a key cut here (the arrival-key lint keeps companionKey to the writers).
    const key = `${p}@unit`;
    if (Object.hasOwn(stored, key) || !Object.hasOwn(meant, key)) continue;
    if (named.includes(p) || named.includes(key) || Object.hasOwn(left, key) || typeof left[p] !== 'number' || !Number.isFinite(left[p])) continue;
    left[key] = meant[key];
  }
  return left;
}

/**
 * The trust an edge plan was handed (`trust.ts`), checked: an edge takes a plan schema and never a minted id, because its identity is its
 * triplet and end kinds (`edgeIdFor`), which no caller chooses.
 */
function edgeTrust(spaceId: string, trust: PlanTrust | undefined): PlanTrust | undefined {
  const trusted = trustFor(spaceId, trust, undefined);
  if (trusted?.mintedId !== undefined) throw new Error('an edge\'s identity is its triplet and end kinds: an edge plan takes no minted id');
  return trusted;
}

/** `trust`: the plan schema a trusted in-process caller hands the planner, never a request (`trust.ts`). */
export async function planEdge(spaceId: string, sent: EdgeInput, view: ReadSet, trust?: PlanTrust): Promise<EdgePlanned> {
  // The meta and the schema stamp in ONE read (Q-736): the refusal judges with it, and the guard and the stamp below come from it.
  const trusted = edgeTrust(spaceId, trust);
  const write = readMetaForWrite(spaceId, trusted?.planMeta);
  // Q-767: the DECLARED edge is what is planned, its id the declared write's (ends and end kinds swapped for an inverse name).
  const declared = unlessNamed(view, sent, declaredEdge(labelReadingsFor(write), sent));
  // The refusal first: nothing below is decided, noted or embedded for an edge the space does not allow. It hands back the input as judged
  // (converged onto a stored symmetric reverse), which is the edge planned below.
  const allowed = edgeRefusal(spaceId, declared.input, view, undefined, [], write, await meantEdgesFor(spaceId, write, view, [declared.input]));
  const { existing, withDefaults, check, folded, input } = allowed;
  const normalisedFrom = declared.normalisedFrom ?? allowed.normalisedFrom;
  const { from, to, label, weight, validFrom, validUntil, type, description, tags, ttlDays, opts } = input;
  opts?.onValidation?.(check);

  const now = new Date().toISOString();
  // What the edge is LEFT with: the merge with the removals applied (`foldRemovals`); a new edge has nothing to replace, its tags are the target.
  const left = folded.left as { tags?: string[]; description?: string; properties?: Record<string, string | number | boolean> };
  const insertTags = input.replaceTags ? [...input.replaceTags] : tags;
  const effectiveDesc = existing ? left.description : description;
  const effectiveType = type ?? existing?.type;
  const effectiveTags = existing ? left.tags ?? [] : mergeTagsOrKeep(undefined, insertTags);
  // `withDefaults`, not `properties` — the defaults were validated above and must be the values STORED.
  const effectiveProps = existing ? left.properties : mergePropertiesOrKeep(undefined, withDefaults, write.meta?.typeSchemas?.edge?.[label]);

  // Suppression wins over `waitForEmbedding`, on the record the write LEAVES (`Q-194`). An edge keys its schema
  // on `label`, not `type`, which `schemaKeyFor` already encodes.
  // The text only where it is asked for: the inline path, or a record the write leaves suppressed (which no job will
  // write it for). Resolving the endpoint NAMES is a read; the queued job resolves them itself from the stored edge.
  let built: Promise<string> | undefined;
  const text = () => built ??= (async () => {
    const [fromName, toName] = await resolveEdgeEndpointNames(spaceId, from, to, opts?.fromKind, opts?.toKind);
    return edgeEmbedText(fromName, label, toName, effectiveTags, effectiveType, effectiveDesc, effectiveProps);
  })();
  const { suppressed, vector } = await vectorBeforeWrite({
    spaceId, kind: 'edge', existing, schemaKey: { label }, stated: opts?.suppressEmbeddings,
    wanted: opts?.waitForEmbedding === true,
    planMeta: trusted?.planMeta !== undefined ? write.meta : undefined,
    text,
  });
  // The vector and the text it was made from go in together or not at all (rule I, `derivedFieldsForWrite`). An edge's
  // insert asks for `stored` as well: with no vector its text is left to the job, which costs the two reads only once.
  const derived = await derivedFieldsForWrite({ text, vector, suppressed, onto: 'stored' });

  if (existing) {
    // Stamped when the converged edge conforms, unstamped when it does not (a stamp means "conforms as stored").
    const stamp = stampOp(write, check);
    // `folded.data` is every stated field (tags only when stated, properties merged), with the removals applied: a replacement or a pruned bag
    // is set, a field taken away whole is in `folded.unset`. A tag list nobody stated leaves the stored one unchanged.
    const $set: Record<string, unknown> = { updatedAt: now, ...folded.data, ...derived.set, ...stampSetOf(stamp), ...sourceAddressesOnConverge(trusted) };
    if (type !== undefined) $set['type'] = type;
    const $unset: Record<string, unknown> = { ...folded.unset, ...derived.unset, ...stampUnsetOf(stamp) };
    // Correcting a kind back to `entity` must UNSET it (`foldEdgeKinds`).
    foldEdgeKinds({ fromKind: opts?.fromKind, toKind: opts?.toKind }, $set, $unset);
    // Q-879: a converge that closes the period drops the cardinality guards (a closed period is held by the count alone), one that reopens it
    // stamps them; one that leaves the end as it was leaves the guards as they are (`guardsIn` decides, the one place).
    const leftEnd = (folded.left as EdgePeriod).validUntil;
    if ((existing.validUntil === undefined) !== (leftEnd === undefined)) {
      const restamped = guardsIn(write.meta, labelReadingsFor(write), {
        from: existing.from, to: existing.to, label: existing.label, fromKind: existing.fromKind, toKind: existing.toKind,
        validFrom: existing.validFrom, validUntil: leftEnd,
      });
      for (const field of CARDINALITY_GUARDS) {
        if (restamped[field] !== undefined) $set[field] = restamped[field]; else $unset[field] = '';
      }
    }
    applyExpiryToUpdate(spaceId, ttlDays, existing._expireAt != null, $set, $unset,
      { collection: 'edge', existing: existing as unknown as Record<string, unknown> }); // F10
    // The converted quantities (Q-992) of the edge this converge leaves, from the pair the stamp came from.
    // Q-1002: the unit each unit-less quantity was stored in, when the stored edge's stamp is older than the usual unit, in this same converge (the
    // refusal above judged the edge with these units, against the edge as it means: `meantEdgesFor`).
    const owed = await owedUnitSet(spaceId, write, 'edge', existing, $set['properties'] as Record<string, unknown> | undefined, namedByPatch(input.properties, input.deleteFields));
    if (owed.properties && !('properties' in $unset)) $set['properties'] = owed.properties;
    foldConvertedOp(convertedOp(write, 'edge', convergeResult(existing, $set, $unset), ERA_OF_PAIR), $set, $unset);
    const result = convergeResult(existing, $set, $unset);
    view.noteWritten('edge', result as unknown as { _id: string }, false);
    return {
      plan: {
        kind: 'edge', spaceId, id: existing._id, op: 'converge', set: $set, unset: $unset, convertedFrom: write,
        expectSeq: existing.seq ?? null, result,
        enqueue: !vector && !suppressed,
        minted: false, dupeRules: false,
      },
      existed: true, ...(normalisedFrom ? { normalisedFrom } : {}),
    };
  }

  const fromKind = storedEdgeKind(opts?.fromKind);
  const toKind = storedEdgeKind(opts?.toKind);
  /*
   * THE WRITE GUARD (`Q-439`). Two writers that both counted zero at the subject both insert; the unique partial index on
   * `_functionalGuard` refuses the second, which the commit answers as a stale item and re-plans against the winner. Stamped
   * on an INSERT only (a converge lands on the subject's one edge, which already holds the slot) and only where the space
   * REFUSES — a `warn` or `off` space lets a second edge through, and a marker would turn that into a duplicate-key error
   * nobody can explain. "Refuses" is `validationRefuses`, the predicate `applyValidation` asks, never a spelling of its own.
   */
  // The period rides in (Q-879): a closed one carries no cardinality guard, and the start is part of the pair's key and of the id.
  const guards = guardsIn(write.meta, labelReadingsFor(write), { from, to, label, fromKind, toKind, validFrom, validUntil });
  const doc: EdgeDoc = {
    _id: edgeIdFor(from, to, label, opts?.fromKind, opts?.toKind, validFrom),
    spaceId, from, to,
    // Normalised: an entity end is stored as ABSENT, the one representation the triplet lookup matches.
    ...(fromKind ? { fromKind } : {}),
    ...(toKind ? { toKind } : {}),
    label,
    tags: insertTags ?? [],
    ...(type !== undefined ? { type } : {}),
    ...(weight !== undefined ? { weight } : {}),
    ...(validFrom !== undefined ? { validFrom } : {}),
    ...(validUntil !== undefined ? { validUntil } : {}),
    ...(description !== undefined ? { description } : {}),
    // Through the merge rule (Q-994): the keys an insert stores are the canonical ones.
    ...(effectiveProps !== undefined ? { properties: effectiveProps } : {}),
    author: authorRef(),
    createdAt: now, updatedAt: now, seq: 0, ...sourceAddressesOnInsert(trusted),
    // Every write guard the label and the space ask for (`guardsIn`), each of the shape its row of the guard table keys it as.
    ...(guards as Partial<Pick<EdgeDoc, GuardField>>),
    ...derived.set,
  };
  // `doc.label`, NOT `doc.type` — an edge has both, and the schema is keyed by label.
  stampExpiryOnCreate(spaceId, doc, ttlDays, { collection: 'edge', type: doc.label });
  const insert = finishInsert({ view, kind: 'edge', doc, opts, write, check });
  return {
    plan: {
      kind: 'edge', spaceId, id: doc._id, op: 'insert', doc: insert, result: insert, convertedFrom: write,
      enqueue: !vector && !suppressed,
      minted: true, dupeRules: false,
    },
    existed: false, ...(normalisedFrom ? { normalisedFrom } : {}),
  };
}
