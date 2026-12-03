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
import type { Response } from 'express';
import type { SpaceConfig } from '../config/types.js';
import { referencesOf, type AppliedReference } from './library-references.js';
import { carriesRefusalOfOwnTypeEdit, unitStampsOfOwnTypeEdit } from './meta-update.js';
import { unitStampPrice } from './schema-convert-acts.js';
import { schemaConvertCallerOf } from './schema-convert-terms.js';
import { countUnitStamps, unitStampAnswer } from './unit-stamp-count.js';

/**
 * Ask the refusal, the price and the count of the references `applied` lays over `space`'s own definitions, as the caller of `req`. A refusal is answered
 * on `res` and answers `null`; otherwise the answer's own part (`convert.unitStamps` and the out-of-bounds warnings, empty when no unit changes).
 */
export async function unitCheckOfOwnTypeEdit(
  res: Response, space: SpaceConfig, applied: readonly AppliedReference[], req: { authToken?: unknown; ip?: string },
): Promise<Record<string, unknown> | null> {
  const types = referencesOf(applied);
  const caller = schemaConvertCallerOf(req);
  const marked = carriesRefusalOfOwnTypeEdit(space, types, 'merge');
  if (marked) { res.status(marked.status).json(marked.body); return null; }
  // `unitStampPrice` asks nothing of a plan with no stamp: a save that changes no unit costs no heavy call.
  const notices = unitStampsOfOwnTypeEdit(space, types, 'merge');
  const priced = await unitStampPrice(caller, { spaceId: space.id, unitStamps: notices });
  if (priced) { res.status(priced.status).json(priced.body); return null; }
  return unitStampAnswer(await countUnitStamps(space.id, notices));
}
