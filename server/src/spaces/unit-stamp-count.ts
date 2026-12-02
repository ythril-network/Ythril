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
import type { KnowledgeType } from '../config/types.js';
import { COLLECTION_SUFFIX } from '../config/types-knowledge.js';
import { col, asFilter } from '../db/mongo.js';
import { spaceCollection } from '../db/space-collection.js';
import { CHOSEN_VERSION_ROWS } from '../brain/chosen-versions.js';
import { TYPE_FIELD } from '../brain/ttl.js';

/** The longest one count may take: as long as the run status's own count of what is left. */
const UNIT_STAMP_COUNT_MS = 2_000;

/** One unit stamp as an answer says it. */
export interface UnitStampNotice {
  kind: KnowledgeType;
  type: string;
  property: string;
  from: string;
  to: string;
}

/** {@link UnitStampNotice} with the records it keeps on this instance: `all` counted, or `at_least` when the count was cut or failed. */
export interface CountedUnitStamp extends UnitStampNotice { records: number; counted: 'all' | 'at_least' }

/** The notices of the `stampUnit` steps of `steps`, the new unit read from `after` (resolved), through the type and rename steps. */
export function unitStampNotices(steps: readonly ConversionStep[], after: ConversionMeta | undefined): UnitStampNotice[] {
  const kinds = (after?.typeSchemas ?? {}) as Record<string, Record<string, { propertySchemas?: Record<string, { carries?: { kind?: string; unit?: string } }> }> | undefined>;
  const out: UnitStampNotice[] = [];
  for (const s of steps) {
    if (s.op !== 'stampUnit') continue;
    const typeStep = steps.find(t => (t.op === 'renameType' || t.op === 'splitType') && t.kind === s.kind && t.from === s.type);
    const target = typeStep?.op === 'renameType' ? typeStep.to : typeStep?.op === 'splitType' ? (typeStep.cases[0]?.to ?? s.type) : s.type;
    const rename = steps.find(t => t.op === 'renameProperty' && t.kind === s.kind && t.type === target && t.from === s.property);
    const name = rename?.op === 'renameProperty' ? rename.to : s.property;
    const ofKind = kinds[s.kind];
    const declaration = ofKind && Object.hasOwn(ofKind, target) ? ofKind[target]?.propertySchemas?.[name] : undefined;
    out.push({ kind: s.kind, type: s.type, property: s.property, from: s.unit, to: declaration?.carries?.unit ?? s.unit });
  }
  return out;
}

/** Each notice with the records it keeps in `spaceId`, counted now, one bounded count each. Never throws. */
export async function countUnitStamps(spaceId: string, notices: readonly UnitStampNotice[]): Promise<CountedUnitStamp[]> {
  return Promise.all(notices.map(async (n) => {
    try {
      const records = await col<{ _id: string }>(spaceCollection(spaceId, COLLECTION_SUFFIX[n.kind])).countDocuments(asFilter<{ _id: string }>({
        [TYPE_FIELD[n.kind]]: n.type, ...CHOSEN_VERSION_ROWS,
        [`properties.${n.property}`]: { $type: 'number' }, [`properties.${n.property}@unit`]: { $exists: false },
      }), { maxTimeMS: UNIT_STAMP_COUNT_MS });
      return { ...n, records, counted: 'all' as const };
    } catch {
      return { ...n, records: 0, counted: 'at_least' as const };
    }
  }));
}
