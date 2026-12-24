/**
 * An entity write, DECIDED — every rule `upsertEntity` applies, against a read set, with nothing written.
 *
 * Identity: a supplied `id` addresses an existing entity and converges onto it; it never becomes a new
 * entity's id (ID IS ID). Without one, a new entity is minted every time — a name is a non-unique label, which
 * is why the insert warns when the name and type are already taken.
 */
import { authorRef } from '../../config/author.js';
import { type ContradictionWarning } from '../insert-contradictions.js';
import { entityEmbedText } from '../embed-text.js';
import { derivedFieldsForWrite } from '../derived-text-on-write.js';
import { stampExpiryOnCreate, applyExpiryToUpdate } from '../ttl.js';
import { applyPropertyDefaults } from '../../spaces/schema-validation.js';
import { readMetaForWrite, stampOp, stampSetOf, stampUnsetOf } from '../../spaces/schema-stamp.js';
import { convertedOp, foldConvertedOp, ERA_OF_PAIR } from '../converted-values.js';
import { owedUnitsOfConverge, namedByPatch } from '../unit-stamp-on-touch.js';
import { classifyEntityUpsertAgainst, recordAfterPatch, SchemaViolationError, type UpdateValidation } from '../write-validation.js';
import { mergeTagsAndProperties } from '../merge-fields.js';
import { type SimilarMatch } from '../recall.js';
import type { DupeCheckOpts } from '../write-options.js';
import type { EntityDoc } from '../../config/types.js';
import type { ReadSet, ReadWant } from './read-set.js';
import type { WritePlan } from './types.js';
import { trustFor, mintedWant, mintedRecord, insertIdentity, sourceAddressesOnInsert, sourceAddressesOnConverge, type PlanTrust } from './trust.js';
import { convergeResult, finishInsert, foldRemovals, neighbourAdvisories, vectorBeforeWrite } from './plan-steps.js';

export interface EntityInput {
  name: string;
  type: string;
  tags?: string[];
  properties?: Record<string, string | number | boolean>;
  description?: string;
  id?: string;
  opts?: DupeCheckOpts;
  ttlDays?: number | null;
  /** Hands the classification back, so a door never runs the classifier a second time for presentation. */
  onValidation?: (check: UpdateValidation) => void;
  /**
   * The property keys the instance itself writes on an entity, exempt from the undeclared-key rule (`Q-93`). Set by the one writer that
   * owns them (the extractor, through `bulkWrite`'s trusted argument) and by nothing that reads a request.
   */
  instanceWrittenKeys?: readonly string[];
  /** Dot paths removed from the stored entity after the merge (`foldRemovals`); refused on an insert, and a system field or a malformed path is refused by name. */
  deleteFields?: readonly string[];
  /** The target tag array, written as it is in place of the union (`foldRemovals`): how a caller takes one tag away. */
  replaceTags?: readonly string[];
}

export interface EntityPlanned {
  plan: WritePlan;
  warning?: string;
  similar?: SimilarMatch[];
  contradicts?: ContradictionWarning[];
}

/** What `planEntity` will ask the read set. */
export function entityWant(input: EntityInput, trust?: PlanTrust): ReadWant {
  // A minted id (a trusted caller's, `trust.ts`) is a new record's identity: no name warning is asked for it.
  if (trust?.mintedId !== undefined) return { records: mintedWant('entity', trust) };
  return input.id
    ? { records: { entity: [input.id] } }
    : { nameTypes: [{ name: input.name, type: input.type }] };
}

/**
 * `trust`: what a trusted in-process caller hands the planner and no request can (`trust.ts`) — the id the instance minted for a new record,
 * and the schema it proposes, judged and stamped in place of the stored one.
 */
export async function planEntity(spaceId: string, input: EntityInput, view: ReadSet, trust?: PlanTrust): Promise<EntityPlanned> {
  const { name, type, description, opts, ttlDays } = input;
  const trusted = trustFor(spaceId, trust, input.id);
  const existing = (input.id ? view.stored('entity', input.id) : mintedRecord(view, 'entity', trusted)) as unknown as EntityDoc | null;
  // A new entity has nothing to replace: the target IS its tags.
  const tags = existing === null && input.replaceTags ? [...input.replaceTags] : input.tags ?? [];

  /*
   * THE SCHEMA IS ENFORCED HERE, against the merged record. Declared defaults fill in what the caller omitted
   * BEFORE validation and only on an INSERT — on an update an absent property may be one just removed.
   */
  // The meta and the schema stamp in ONE read (Q-736): the stamp names the schema this check judged with, never a later one.
  const write = readMetaForWrite(spaceId, trusted?.planMeta);
  const properties = (existing ? input.properties : applyPropertyDefaults(write.meta?.typeSchemas?.entity?.[type], input.properties))
    ?? input.properties ?? {};
  // The type the record is left under: what the merge reads to store a language companion in canonical case (Q-994).
  const merged = mergeTagsAndProperties(existing, { tags, properties }, write.meta?.typeSchemas?.entity?.[type]);
  // The removals, after the merge: what the record is LEFT with, and what the converge sets and unsets (`foldRemovals`).
  const folded = foldRemovals('entity', existing, {
    tags: merged.tags, properties: merged.properties, ...(description !== undefined ? { description } : {}),
  }, input, write.meta?.typeSchemas?.entity?.[type], input.properties);
  // Q-1002: the unit each unit-less quantity was stored in, when the stored entity's stamp is older than the usual unit, folded into this converge;
  // the check classifies against the entity as it means (Q5), so a bound the stamp exposes is pre-existing.
  const meant = await owedUnitsOfConverge(spaceId, write, 'entity', existing, folded, namedByPatch(input.properties, input.deleteFields));
  // A converge is judged on the record it LEAVES, built from what it stores (`folded.data`, the owed units in it), as a PATCH is: a caller's value over the
  // record as it means would be judged beside the era's unit while the store holds it in the usual unit now (final review, N1). An insert merges nothing.
  const check = existing
    ? classifyEntityUpsertAgainst(write.meta, meant, recordAfterPatch(existing, { name, type, ...folded.data }, folded.unset), input.instanceWrittenKeys)
    : classifyEntityUpsertAgainst(write.meta, meant, { name, type, description, properties, tags }, input.instanceWrittenKeys);
  if (check.blocked) throw new SchemaViolationError(check);
  input.onValidation?.(check);

  const now = new Date().toISOString();
  // The text is exactly what the queued job will embed; what a write stores of it is `derivedFieldsForWrite`'s to say.
  const left = folded.left as { tags: string[]; description?: string; properties: Record<string, string | number | boolean> };
  const embedText = entityEmbedText(name, type, left.tags, left.description, left.properties);

  /*
   * The duplicate/contradiction checks compare THIS record's vector against its neighbours, so they imply the
   * wait. Suppression wins over all three — on the record the write LEAVES, the stored flag unless this write
   * states one (`Q-194`): asked with the payload alone, a rewrite that did not restate the flag got a vector.
   */
  const { suppressed, vector } = await vectorBeforeWrite({
    spaceId, kind: 'entity', existing, schemaKey: { type }, stated: opts?.suppressEmbeddings,
    wanted: opts?.waitForEmbedding === true || opts?.checkDuplicates === true || opts?.checkContradictions === true,
    planMeta: trusted?.planMeta !== undefined ? write.meta : undefined,
    text: () => embedText,
  });
  // The vector and the text it was made from go in together or not at all (rule I, `derivedFieldsForWrite`).
  const derived = await derivedFieldsForWrite({ text: () => embedText, vector, suppressed, onto: existing ? 'stored' : 'insert' });

  if (existing) {
    // Stamped when the converged record conforms, unstamped when it does not (a stamp means "conforms as stored").
    const stamp = stampOp(write, check);
    // `folded.data` is the merged tags and properties (and a stated description), with the removals applied; `folded.unset` the fields they took away.
    const $set: Record<string, unknown> = {
      name, type, ...folded.data, updatedAt: now, ...derived.set, ...stampSetOf(stamp), ...sourceAddressesOnConverge(trusted),
    };
    const $unset: Record<string, unknown> = { ...folded.unset, ...derived.unset, ...stampUnsetOf(stamp) };
    applyExpiryToUpdate(spaceId, ttlDays, existing._expireAt != null, $set, $unset,
      { collection: 'entity', existing: existing as unknown as Record<string, unknown> }); // F10
    // The converted quantities (Q-992) of the entity this converge leaves, from the pair the stamp came from.
    // Every owed unit is in `folded.data` (`owedUnitsOfConverge` above), so the value is read with no era.
    foldConvertedOp(convertedOp(write, 'entity', convergeResult(existing, $set, $unset), ERA_OF_PAIR), $set, $unset);
    const result = convergeResult(existing, $set, $unset);
    view.noteWritten('entity', result as unknown as { _id: string }, false);
    return {
      plan: {
        kind: 'entity', spaceId, id: existing._id, op: 'converge', set: $set, unset: $unset, convertedFrom: write,
        expectSeq: existing.seq ?? null, result,
        enqueue: !vector && !suppressed,
        minted: false, dupeRules: false,
      },
    };
  }

  // Warn when inserting without an explicit id and entities with this name and type already exist.
  let warning: string | undefined;
  if (!input.id && trusted?.mintedId === undefined) {
    const existingCount = view.entitiesNamed(name, type);
    if (existingCount > 0) {
      warning = `${existingCount} existing entit${existingCount === 1 ? 'y' : 'ies'} with name '${name}' and type '${type}' already exist in this space. A new entity was created because no id was supplied. To update an existing entity, provide its id.`;
    }
  }

  const advisories = await neighbourAdvisories(spaceId, 'entity', vector, opts, { properties });

  // ID IS ID (owner ruling, 2026-08-12): the identity is ours to mint, always (a trusted minted id is the instance's own).
  const doc: EntityDoc = {
    _id: insertIdentity(trusted), spaceId, name, type, tags, properties: merged.properties, author: authorRef(),
    createdAt: now, updatedAt: now, seq: 0, ...derived.set, ...sourceAddressesOnInsert(trusted),
  };
  if (description !== undefined) doc.description = description;
  // `typed` is what makes the SCHEMA tier reachable for retention.
  stampExpiryOnCreate(spaceId, doc, ttlDays, { collection: 'entity', type: doc.type });
  const insert = finishInsert({ view, kind: 'entity', doc, opts, write, check });
  return {
    plan: {
      kind: 'entity', spaceId, id: doc._id, op: 'insert', doc: insert, result: insert, convertedFrom: write,
      enqueue: !vector && !suppressed,
      minted: true,
      /*
       * Behind the embedding, not beside it: the rule evaluates the STORED record against its neighbours, and
       * a record with no vector yet has none to compare. Only when embedded INLINE — otherwise the embed worker
       * runs it once the vector exists, so this is what stops it running twice. Whether the space has
       * `dupeRulesOnInsert` on is the rule runner's own check, so it is not repeated here.
       */
      dupeRules: vector !== null,
    },
    ...(warning ? { warning } : {}),
    ...advisories,
  };
}
