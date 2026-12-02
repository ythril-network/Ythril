/**
 * What a write of named types to a space's own definitions asks about a usual unit it may change, before it stores (Q-1002, design D4, amendment A3;
 * review of E1, F6): the refusal of a unit that does not compare (or of a mark that goes), then the price of the rewrite a changed unit starts, then the count
 * the answer carries.
 *
 * ## What it prevents
 *
 * A door that replaces types through `commitOwnMetaEdit` with no planner (the library's group apply) and asks none of the three: a group entry in m over an
 * inline kg type was accepted and every value then read as m, a g entry converted with no price and no count in its answer. The three questions are one
 * function, so a door cannot ask two of them; `PUT /schema` asks them in the same order, and `every-caller-door-asks-the-unit-stamp-price` holds each such
 * door to this function, `unitStampPrice` or the mark refusal.
 */
import type { SpaceConfig, SpaceMeta } from '../config/types.js';
import { carriesRefusalOfOwnTypeEdit, unitStampsOfOwnTypeEdit } from './meta-update.js';
import { unitStampPrice } from './schema-convert-acts.js';
import type { SchemaConvertCaller } from './schema-convert-terms.js';
import { countUnitStamps, type CountedUnitStamp } from './unit-stamp-count.js';

/** A refusal in the shape every schema door answers, or the counted unit stamps the write adds (none: nothing owed). */
export type OwnTypeEditUnitCheck = { refusal: { status: number; body: Record<string, unknown> } } | { unitStamps: CountedUnitStamp[] };

/** Ask the refusal, the price and the count of `typeSchemas` laid over (`merge`) or in place of (`replace`) `space`'s own definitions, as `caller`. */
export async function unitCheckOfOwnTypeEdit(
  space: SpaceConfig, typeSchemas: SpaceMeta['typeSchemas'], mode: 'merge' | 'replace', caller: SchemaConvertCaller,
): Promise<OwnTypeEditUnitCheck> {
  const marked = carriesRefusalOfOwnTypeEdit(space, typeSchemas, mode);
  if (marked) return { refusal: marked };
  const notices = unitStampsOfOwnTypeEdit(space, typeSchemas, mode);
  const priced = notices.length === 0 ? null : await unitStampPrice(caller, { spaceId: space.id, unitStamps: notices });
  if (priced) return { refusal: priced };
  return { unitStamps: await countUnitStamps(space.id, notices) };
}
