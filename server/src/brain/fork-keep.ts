/**
 * THE keep-writer of Review's resolve (Q-624, design rev 4 §9 step 2): make a fork's PARENT say exactly what the kept side says.
 *
 * ## Why it is its own module, and what it prevents
 *
 * It writes the parent, an ordinary record, never a fork row: so it writes through the one loop of a local edit (`writeAtReadVersion`, which also
 * refuses a fork row), and it is not one of the fork module's own writers of fork rows. Its one caller is `resolveFork` (`brain/forks.ts`), which
 * `a-forking-family-is-read-from-the-planner` holds: a keep that overwrites a record's whole body, `superseded`, `suppressEmbeddings` and `type`
 * included, reachable from more than the resolve would be a fourth way to write what the doors' `SYSTEM_FIELDS` refusal keeps from callers.
 *
 * The kept body is judged by the record type's schema BEFORE anything is written (design §9, "Schema"): an arrival records a schema violation
 * rather than refusing, so a stored version can hold what no door here would store, and a keep that wrote it over the parent would be the one write
 * the space's `strict` mode does not see. The judgement is the update path's own (the record the keep leaves against the record as stored, so a
 * violation the parent already had is not the keep's), and a refusal is a {@link SchemaViolationError} that the resolve answers as a 422. It sits
 * inside the writer so no caller can leave it out.
 *
 * What a hand-written copy would drop, inside: the `$unset` of a field the kept side lacks (a merge of fields leaves the parent's), the redaction
 * blank (what the comparison blanked is not written), and an edge's identity (never written here, so the parent edge's write guard still names it).
 */
import { col, asFilter } from '../db/mongo.js';
import { spaceCollection } from '../db/space-collection.js';
import { readSeqOf } from '../db/at-read-seq.js';
import { admitSpaceWrite } from '../spaces/space-write-gate.js';
import { NEVER_RETURNED_PROJECTION } from './read-projection.js';
import { writeFilterFor } from './write-precondition.js';
import { writeAtReadVersion } from './write-at-read-version.js';
import { BODY_FIELDS_OF } from '../sync/authored-content.js';
import { equalSeqSwapGuard } from '../sync/upsert-plan.js';
import { turnWrittenDates } from './stated-dates.js';
import { ABSENT_KEEPS_STORED } from '../sync/incoming-schemas.js';
import { readMetaForWrite, stampOpIfUnmoved, foldStampOp, type MetaForWrite } from '../spaces/schema-stamp.js';
import { convertedOpOfUpdate, foldConvertedOp, kindOfCollection, ERA_OF_PAIR } from './converted-values.js';
import { owedUnitSet } from './unit-stamp-on-touch.js';
import {
  classifyEntityUpsertAgainst, classifyEdgeUpsertAgainst, classifyFactUpsertAgainst, classifyChronoUpsertAgainst, recordAfterPatch,
  SchemaViolationError, type UpdateValidation,
} from './write-validation.js';
import { resolveEdgeEndsForWrite, guardsIn } from './write-plan/plan-edge.js';
import { isOpenEnded, periodOf, type EdgePeriod } from './edge-validity.js';
import { labelReadingsFor } from '../spaces/schema-closure-memo.js';
import { WRITE_GUARD_FIELDS, UNSET_GUARD, type EdgeGuards } from '../sync/local-only-fields.js';
import type { BrainCollection, EdgeDoc } from '../config/types.js';

/** A stored row of any forking family, as the keep reads and returns it. */
type StoredRow = Record<string, unknown>;

/**
 * The fields an edge's identity is made of: equal in a fork and its subject by construction, never written by the keep. The start of the period
 * is one of them (Q-879): `edgeIdFor` derives the id from it, so a keep that stored another start would leave the row under the id the old one derives
 * (or collide with the edge already at the other start); a fork that differs there is refused (`delete it instead`) like one naming other ends.
 */
export const EDGE_IDENTITY_FIELDS = Object.freeze(['from', 'to', 'fromKind', 'toKind', 'label', 'validFrom'] as const);

/**
 * What a re-mint may change in the body of an edge's fork: its identity, never a property (`properties` is refused by name). A function that answers
 * one states this as its return type: left to be inferred, several answers are merged and the compiler no longer sees a property in one of them.
 * The rule on properties writers (`PROPERTYLESS_WRITES`) rests on this type for `remintForks`.
 */
export type EdgeIdentityPatch = Readonly<Partial<Pick<EdgeDoc, (typeof EDGE_IDENTITY_FIELDS)[number]>>> & { readonly properties?: never };

/**
 * What the keep's `$set`/`$unset` leave of `parent`, judged as the family's own update judges its patch, with the pair the keep-writer read
 * (`write`), handed back with the check so the keep stamps from the very meta it judged with (Q-736).
 */
async function classifyKeep(
  spaceId: string, family: BrainCollection, parent: Record<string, unknown>, $set: Record<string, unknown>, $unset: Record<string, ''>,
  write: MetaForWrite,
): Promise<{ write: MetaForWrite; check: UpdateValidation }> {
  const left = recordAfterPatch(parent, $set, $unset);
  const judged = (check: UpdateValidation) => ({ write, check });
  switch (family) {
    case 'entities': return judged(classifyEntityUpsertAgainst(write.meta, parent as never, left));
    case 'facts': return judged(classifyFactUpsertAgainst(write.meta, parent as never, left));
    case 'chrono': return judged(classifyChronoUpsertAgainst(write.meta, parent as never, left));
    case 'edges': {
      // The keep never writes an edge's identity, so its ends and label are the parent's, as the family's own update resolves them.
      const ends = await resolveEdgeEndsForWrite(spaceId, {
        from: parent['from'] as string, to: parent['to'] as string, label: parent['label'] as string,
        opts: { ...(parent['fromKind'] ? { fromKind: parent['fromKind'] as never } : {}), ...(parent['toKind'] ? { toKind: parent['toKind'] as never } : {}) },
      });
      return judged(classifyEdgeUpsertAgainst(write.meta, parent as never, left, ends));
    }
    default: throw new Error(`a keep of the '${family}' family is not a keep of a forking kind`);
  }
}

/**
 * Write `kept`'s whole body onto `parent` as a local edit stamped above `aboveVersion` (both versions), filtered by the parent's listed version
 * (`ifMatchSeq`) and by the content `parent` was read with. One `$set`/`$unset` over the family's body (`BODY_FIELDS_OF`); `blank` (a redaction's
 * fields) is not written. Returns the parent as stored, or null when it moved since it was listed or its content was replaced since it was read.
 * Throws a {@link SchemaViolationError} when the space's schema refuses the body it would leave.
 */
export async function writeKeptBody(
  spaceId: string, family: BrainCollection, parent: Record<string, unknown> & { _id: string }, kept: Record<string, unknown>,
  { aboveVersion, ifMatchSeq, blank }: { aboveVersion: number; ifMatchSeq: number; blank: readonly string[] },
): Promise<Record<string, unknown> | null> {
  const now = new Date().toISOString();
  const $set: Record<string, unknown> = { updatedAt: now };
  const $unset: Record<string, ''> = {};
  for (const f of BODY_FIELDS_OF[family] ?? []) {
    // An edge's identity is never written, so the parent edge's own write guard (`_functionalGuard`, a function of from and label) is carried: it
    // still names the edge, and it is never touched here (it is no body field).
    if (blank.includes(f) || (family === 'edges' && (EDGE_IDENTITY_FIELDS as readonly string[]).includes(f)) || WRITE_GUARD_FIELDS.has(f)) continue;
    if (kept[f] !== undefined) $set[f] = kept[f];
    // A field an absent key does not state (`sourceAddresses`) is never removed because the kept side lacks it: the comparison reads the two as one
    // body, and the removal would replicate as a copy without the key, which every other member reads as "keep what you hold".
    else if (parent[f] !== undefined && !ABSENT_KEEPS_STORED.has(f)) $unset[f] = '';
  }
  if (family === 'chrono') turnWrittenDates($set);
  // The meta and the schema stamp in ONE read (Q-736): the keep is judged with it and stamped from it.
  const write = readMetaForWrite(spaceId);
  // Q-879: the end of the period decides whether the edge carries the cardinality guards (an open-ended one does), so a keep that opens or closes
  // it restamps them in the same write, as a patch does (`updateEdgeById`): the parent's ends and label are the kept side's, its start is too.
  const restamp: EdgeGuards | undefined = family === 'edges' && isOpenEnded(kept) !== isOpenEnded(parent)
    ? guardsIn(write.meta, labelReadingsFor(write), {
      from: parent['from'] as string, to: parent['to'] as string, label: parent['label'] as string, fromKind: parent['fromKind'] as string | undefined,
      toKind: parent['toKind'] as string | undefined, ...periodOf(kept as EdgePeriod),
    })
    : undefined;
  // Q-1002: the unit each unit-less quantity of the stored record was stored in, when its stamp is older than the usual unit.
  // The keep is classified against the parent as it means (Q5): a bound the owed unit exposes is pre-existing, never introduced by the keep.
  const keptKind = kindOfCollection(family);
  let meant: object = parent;
  if (keptKind !== undefined) {
    const owed = await owedUnitSet(spaceId, write, keptKind, parent, $set['properties'] as Record<string, unknown> | undefined, []);
    if (owed.properties && !('properties' in $unset)) $set['properties'] = owed.properties;
    meant = owed.meant;
  }
  const { check } = await classifyKeep(spaceId, family, meant as typeof parent, $set, $unset, write);
  if (check.blocked) throw new SchemaViolationError(check);
  // The converted quantities (Q-992) of the body the keep leaves, from the pair it was judged with, in the same write; every owed unit written above.
  const kind = kindOfCollection(family);
  if (kind !== undefined) foldConvertedOp(convertedOpOfUpdate(write, kind, parent, $set, $unset, ERA_OF_PAIR), $set, $unset);
  const coll = col<Record<string, unknown> & { _id: string }>(spaceCollection(spaceId, family));
  const validatedSeq = readSeqOf(parent);
  return admitSpaceWrite(spaceId, family, () => writeAtReadVersion<StoredRow>(spaceId, family, parent._id, ifMatchSeq, (at) => {
    // Stamped only when the parent it lands on is the one judged (DI-4); the kept side's own stamp is never what is written.
    const stamp = stampOpIfUnmoved(at, validatedSeq, write, check);
    foldStampOp(stamp, $set, $unset);
    const update: Record<string, unknown> = { $set: { ...$set, ...at.patch, ...restamp } };
    // The restamp sets each guard the edge now earns and drops every other one in the same write.
    const unset = restamp ? { ...$unset, ...Object.fromEntries(Object.keys(UNSET_GUARD).filter(f => !(f in restamp)).map(f => [f, ''])) } : $unset;
    if (Object.keys(unset).length > 0) update['$unset'] = unset;
    // Its version alone does not name the parent that was read: an arriving copy that wins a tie replaces a record at the same one.
    const asRead = equalSeqSwapGuard(family, parent._id, ifMatchSeq, parent);
    return coll.findOneAndUpdate(asFilter<{ _id: string }>({ $and: [writeFilterFor(parent._id, { readSeq: at.readSeq, ifMatchSeq }), asRead] }), update as never,
      { returnDocument: 'after', projection: NEVER_RETURNED_PROJECTION }) as Promise<Record<string, unknown> | null>;
  }, 'fork.resolve', aboveVersion));
}
