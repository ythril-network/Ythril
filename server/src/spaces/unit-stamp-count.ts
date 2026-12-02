/**
 * What a changed usual unit tells its caller (Q-1002): each `stampUnit` the save added, said as the change it keeps (`from` the unit the stored
 * values are in, `to` the new usual unit), with the records it keeps counted on this instance, within a bound.
 *
 * ## What it prevents
 *
 * A save that rewrites every record of a type and says nothing about it: the answer names the step and counts the records (`412 Product records keep
 * what they say`), on REST in `convert.unitStamps` and in the tool's words. A count that cannot finish in its bound, or a store that cannot answer,
 * never fails the save: it answers the rows it has as `at_least`.
 *
 * The count is the same filter the run stamps by: records of the type, chosen versions, whose property is a number with no unit companion.
 * A leaf over the store helpers: the planner imports it, so it imports nothing of the conversion run.
 */
import type { ConversionStep, ConversionMeta } from '@ythril-network/schema/internal';
import { ucumConvert } from '@ythril-network/schema';
import type { KnowledgeType } from '../config/types.js';
import { COLLECTION_SUFFIX } from '../config/types-knowledge.js';
import { col, asFilter } from '../db/mongo.js';
import { spaceCollection } from '../db/space-collection.js';
import { CHOSEN_VERSION_ROWS } from '../brain/chosen-versions.js';
import { TYPE_FIELD } from '../brain/ttl.js';
import { peerText, NAME_QUOTED } from '../util/log.js';

/** The longest one count may take: as long as the run status's own count of what is left. */
const UNIT_STAMP_COUNT_MS = 2_000;

/** One unit stamp as an answer says it. */
export interface UnitStampNotice {
  kind: KnowledgeType;
  type: string;
  property: string;
  from: string;
  to: string;
  /** The new declaration's bounds, in `to` (Q5): what the count of records a stamp leaves out of bounds reads. Never in an answer. */
  bounds?: { minimum?: number; maximum?: number };
}

/** A count of records, within the count's bound: `all` counted, or `at_least` when the count was cut or failed. */
export interface RecordCount { records: number; counted: 'all' | 'at_least' }

/**
 * {@link UnitStampNotice} with the records it keeps on this instance, and (Q5, owner ruling P-6) when the new declaration has bounds, the records whose
 * stored value is out of them once read in its unit: the save is accepted, and the answer says how many records now break the bound.
 */
export interface CountedUnitStamp extends Omit<UnitStampNotice, 'bounds'>, RecordCount { outOfBounds?: RecordCount }

/** The notices of the `stampUnit` steps of `steps`, the new unit read from `after` (resolved), through the type and rename steps. */
export function unitStampNotices(steps: readonly ConversionStep[], after: ConversionMeta | undefined): UnitStampNotice[] {
  const kinds = (after?.typeSchemas ?? {}) as Record<string, Record<string, { propertySchemas?: Record<string, { carries?: { kind?: string; unit?: string } }> }> | undefined>;
  const out: UnitStampNotice[] = [];
  for (const s of steps) {
    if (s.op !== 'stampUnit') continue;
    const typeStep = steps.find(t => (t.op === 'renameType' || t.op === 'splitType') && t.kind === s.kind && t.from === s.type);
    // A split moves records to several types: each is a target of the stamp, in the order the split reads them (its cases, then `otherwise`).
    const targets = typeStep?.op === 'renameType' ? [typeStep.to]
      : typeStep?.op === 'splitType' ? [...new Set([...typeStep.cases.map(c => c.to), ...(typeStep.otherwise !== undefined ? [typeStep.otherwise] : [])])]
      : [s.type];
    const noticeOf = (target: string): UnitStampNotice => {
      const rename = steps.find(t => t.op === 'renameProperty' && t.kind === s.kind && t.type === target && t.from === s.property);
      const name = rename?.op === 'renameProperty' ? rename.to : s.property;
      const ofKind = kinds[s.kind];
      const declaration = (ofKind && Object.hasOwn(ofKind, target) ? ofKind[target]?.propertySchemas?.[name] : undefined) as
        { carries?: { unit?: string }; minimum?: unknown; maximum?: unknown } | undefined;
      const bounds = {
        ...(typeof declaration?.minimum === 'number' ? { minimum: declaration.minimum } : {}),
        ...(typeof declaration?.maximum === 'number' ? { maximum: declaration.maximum } : {}),
      };
      return {
        kind: s.kind, type: s.type, property: s.property, from: s.unit, to: declaration?.carries?.unit ?? s.unit,
        ...(Object.keys(bounds).length > 0 ? { bounds } : {}),
      };
    };
    // One notice per target whose unit changes (a split's first case reading `kg` to `kg` said nothing of the Heavy case's `g` and bounds); when none
    // changes, the first target's, as before.
    const all = targets.map(noticeOf);
    const changed = all.filter(n => n.to !== n.from);
    out.push(...(changed.length > 0 ? changed : [all[0]!]));
  }
  return out;
}

/** Each notice with the records it keeps in `spaceId`, counted now, one bounded count each. Never throws. */
export async function countUnitStamps(spaceId: string, notices: readonly UnitStampNotice[]): Promise<CountedUnitStamp[]> {
  return Promise.all(notices.map(async ({ bounds, ...n }) => {
    const stamped = { [TYPE_FIELD[n.kind]]: n.type, [`properties.${n.property}@unit`]: { $exists: false } };
    const records = await boundedCount(spaceId, n.kind, { ...stamped, [`properties.${n.property}`]: { $type: 'number' } });
    const beyond = bounds ? outOfBoundsFilter(n, bounds) : undefined;
    return { ...n, ...records, ...(beyond ? { outOfBounds: await boundedCount(spaceId, n.kind, { ...stamped, [`properties.${n.property}`]: beyond }) } : {}) };
  }));
}

/**
 * One count of `filter` in `kind`'s records, within {@link UNIT_STAMP_COUNT_MS}; `at_least` 0 when it was cut or failed. Never throws.
 * It counts chosen versions only (`CHOSEN_VERSION_ROWS`, held here so no caller can drop it): the run stamps no fork row, so a fork row is no
 * record the stamp keeps, and an edge's fork is not a second relationship to count.
 */
async function boundedCount(spaceId: string, kind: KnowledgeType, filter: Record<string, unknown>): Promise<RecordCount> {
  try {
    const chosen = asFilter<{ _id: string }>({ ...filter, ...CHOSEN_VERSION_ROWS });
    const records = await col<{ _id: string }>(spaceCollection(spaceId, COLLECTION_SUFFIX[kind])).countDocuments(chosen, { maxTimeMS: UNIT_STAMP_COUNT_MS });
    return { records, counted: 'all' };
  } catch {
    return { records: 0, counted: 'at_least' };
  }
}

/**
 * The stored values (unit-less, in `from`) out of the new bounds (in `to`): each bound read in `from` (`ucumConvert(bound, to, from)`), so
 * `maximum: 1000` g on a kg-era value is `> 1`. `undefined` when no bound converts (a unit pair the table does not read is the save's own refusal).
 */
function outOfBoundsFilter(n: UnitStampNotice, bounds: NonNullable<UnitStampNotice['bounds']>): Record<string, unknown> | undefined {
  const inFrom = (bound: number | undefined): number | undefined => {
    if (bound === undefined) return undefined;
    try { const v = ucumConvert(bound, n.to, n.from); return Number.isFinite(v) ? v : undefined; } catch { return undefined; }
  };
  const max = inFrom(bounds.maximum);
  const min = inFrom(bounds.minimum);
  const sides = [...(max !== undefined ? [{ $gt: max }] : []), ...(min !== undefined ? [{ $lt: min }] : [])];
  if (sides.length === 0) return undefined;
  return sides.length === 1 ? { $type: 'number', ...sides[0] } : { $type: 'number', $not: { $gte: min, $lte: max } };
}

/** What a solo schema PUT adds to its answer for its unit stamps: `convert.unitStamps`, and the out-of-bounds warnings PATCH answers too (Q5). */
export function unitStampAnswer(unitStamps: readonly CountedUnitStamp[]): Record<string, unknown> {
  const warnings = unitStampWarnings(unitStamps);
  return { ...(unitStamps.length > 0 ? { convert: { unitStamps } } : {}), ...(warnings.length > 0 ? { warnings } : {}) };
}

/**
 * The `warnings` rows of a save whose unit stamps leave records out of the new bounds (Q5, owner ruling P-6: tighten, accept, report): one
 * `unit_stamp_leaves_bounds` per stamp that counted any, beside the members' rows on both doors. Empty when none does.
 */
export function unitStampWarnings(stamps: readonly CountedUnitStamp[] | undefined): Record<string, unknown>[] {
  return (stamps ?? []).filter(s => (s.outOfBounds?.records ?? 0) > 0).map(s => ({
    code: 'unit_stamp_leaves_bounds', kind: s.kind, type: s.type, property: s.property, records: s.outOfBounds!.records, counted: s.outOfBounds!.counted,
    // The names and the unit are a caller's or a peer layer's: quoted through the bounded renderer, as every other sentence about them is.
    message: `${s.outOfBounds!.counted === 'at_least' ? 'At least ' : ''}${s.outOfBounds!.records} ${peerText(s.type, { max: NAME_QUOTED })} records hold a `
      + `${peerText(s.property, { max: NAME_QUOTED })} outside its new bounds once read in ${peerText(s.from, { max: NAME_QUOTED })}, the unit it was stored in. `
      + 'The schema is saved; those records keep their values and report the bound until changed.',
  }));
}
