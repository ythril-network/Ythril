/**
 * What a changed usual unit tells its caller (Q-1002): each `stampUnit` the save added, said as the change it keeps (`from` the unit the stored
 * values are in, `to` the new usual unit), with the records it keeps counted on this instance, within a bound.
 *
 * ## What it prevents
 *
 * A save that rewrites every record of a type and says nothing about it: the answer names the step and counts the records (`412 Product records keep
 * what they say`), on REST in `convert.unitStamps` and in the tool's words. A count that cannot finish in its bound, or a store that cannot answer,
 * never fails the save: it answers `counted: 'unknown'` with no number (never "at least 0", which on the largest spaces is exactly the count that timed
 * out), and the sentences say the records could not be counted.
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
import { log, peerText, NAME_QUOTED } from '../util/log.js';
import { targetsOf, afterNameOf } from '@ythril-network/schema/internal';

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

/** A count of records, within the count's bound: `all` of them counted, or `unknown` when the count was cut or failed (no number then). */
export type RecordCount = { records: number; counted: 'all' } | { counted: 'unknown' };

/**
 * {@link UnitStampNotice} with the records it keeps on this instance, and (Q5, owner ruling P-6) when the new declaration has bounds, the records whose
 * stored value is out of them once read in its unit: the save is accepted, and the answer says how many records now break the bound.
 */
export type CountedUnitStamp = Omit<UnitStampNotice, 'bounds'> & RecordCount & { outOfBounds?: RecordCount };

/** The notices of the `stampUnit` steps of `steps`, the new unit read from `after` (resolved), through the type and rename steps. */
export function unitStampNotices(steps: readonly ConversionStep[], after: ConversionMeta | undefined): UnitStampNotice[] {
  const kinds = (after?.typeSchemas ?? {}) as Record<string, Record<string, { propertySchemas?: Record<string, { carries?: { kind?: string; unit?: string } }> }> | undefined>;
  const out: UnitStampNotice[] = [];
  for (const s of steps) {
    if (s.op !== 'stampUnit') continue;
    const typeStep = steps.find(t => (t.op === 'renameType' || t.op === 'splitType') && t.kind === s.kind && t.from === s.type);
    // A split moves records to several types: each is a target of the stamp, in the order the split reads them (its cases, then `otherwise`).
    const targets = typeStep?.op === 'renameType' || typeStep?.op === 'splitType' ? targetsOf(typeStep) : [s.type];
    const noticeOf = (target: string): UnitStampNotice => {
      const name = afterNameOf(steps, s.kind, target, s.property);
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
    // ONE notice per stamp, whose records are counted once: the first target whose unit changes (a split's first case reading `kg` to `kg` said nothing of the
    // Heavy case's `g`), else the first target's. A split's targets share the source type's records, so no bounds are counted for one of them: the split's
    // conditions are not a filter the store applies, and a target's bounds read over the other target's records would be wrong (final review, N10).
    const all = targets.map(noticeOf);
    const { bounds, ...unbounded } = all.find(n => n.to !== n.from) ?? all[0]!;
    out.push(targets.length > 1 ? unbounded : { ...unbounded, ...(bounds ? { bounds } : {}) });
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
 * One count of `filter` in `kind`'s records, within {@link UNIT_STAMP_COUNT_MS}; `unknown` when it was cut or failed, the caught error said once. Never throws.
 * It counts chosen versions only (`CHOSEN_VERSION_ROWS`, held here so no caller can drop it): the run stamps no fork row, so a fork row is no
 * record the stamp keeps, and an edge's fork is not a second relationship to count.
 */
async function boundedCount(spaceId: string, kind: KnowledgeType, filter: Record<string, unknown>): Promise<RecordCount> {
  try {
    const chosen = asFilter<{ _id: string }>({ ...filter, ...CHOSEN_VERSION_ROWS });
    const records = await col<{ _id: string }>(spaceCollection(spaceId, COLLECTION_SUFFIX[kind])).countDocuments(chosen, { maxTimeMS: UNIT_STAMP_COUNT_MS });
    return { records, counted: 'all' };
  } catch (err) {
    log.warn(`a unit stamp's records of '${peerText(spaceId)}' could not be counted: ${peerText(err)}`);
    return { counted: 'unknown' };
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
  return (stamps ?? []).flatMap((s): Record<string, unknown>[] => {
    const beyond = s.outOfBounds;
    if (beyond === undefined || ('records' in beyond && beyond.records === 0)) return [];
    // The names and the unit are a caller's or a peer layer's: quoted through the bounded renderer, as every other sentence about them is.
    const names = `${peerText(s.type, { max: NAME_QUOTED })} records hold a ${peerText(s.property, { max: NAME_QUOTED })}`;
    const row = { code: 'unit_stamp_leaves_bounds', kind: s.kind, type: s.type, property: s.property };
    if (!('records' in beyond)) {
      return [{ ...row, counted: beyond.counted, message: `Could not count how many ${names} outside its new bounds once read in ${peerText(s.from, { max: NAME_QUOTED })}, the unit it was stored in. `
        + 'The schema is saved; those records keep their values and report a bound they break until changed.' }];
    }
    return [{ ...row, records: beyond.records, counted: beyond.counted, message: `${beyond.records} ${names} outside its new bounds once read in ${peerText(s.from, { max: NAME_QUOTED })}, `
      + 'the unit it was stored in. The schema is saved; those records keep their values and report the bound until changed.' }];
  });
}
