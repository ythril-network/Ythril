/**
 * The price of the rewrite a changed usual unit starts (Q-1002, design D4, amendment A3): the price of `space_schema_convert` (`schemaConvertPrice`:
 * the knowledge admin rung, the space's admin right, one heavy call), asked by every door a CALLER changes a usual unit through, before it writes
 * or proposes, and refused in words that name the records the change would rewrite.
 *
 * ## What it prevents
 *
 * A changed usual unit writes the old unit onto every value stored without one: a rewrite of every record of the type, on every peer. A door that
 * wrote it without the price would let a schema right buy what the Convert act prices. Every caller door asks this one helper:
 * `every-caller-door-asks-the-unit-stamp-price.test.js` holds each door that plans a schema write to it. A start with no caller (a layer pull, a
 * round, the config reload, the change follower) never refuses: a stamp refused there would be a silent change of meaning.
 */
import { schemaConvertPrice, type SchemaConvertActResult, type SchemaConvertCaller } from './schema-convert-acts.js';
import { countUnitStamps, type UnitStampNotice } from './unit-stamp-count.js';
import { NAME_QUOTED, peerText } from '../util/log.js';

/** What the price reads of a plan: its space and the unit stamps it adds (none: nothing to price). */
export interface UnitStampPlan { readonly spaceId: string; readonly unitStamps?: readonly UnitStampNotice[] }

/**
 * The refusal of `caller` for the unit stamps of `plan`, or `null` when it may (or the plan adds none). Spends the heavy call only for a caller the
 * rights admit, as `schemaConvertPrice` does; ask it after every other refusal of the door and before anything is written.
 */
export async function unitStampPrice(caller: SchemaConvertCaller, plan: UnitStampPlan): Promise<SchemaConvertActResult | null> {
  const stamps = plan.unitStamps ?? [];
  if (stamps.length === 0) return null;
  const refused = schemaConvertPrice(plan.spaceId, caller);
  if (!refused) return null;
  const counted = await countUnitStamps(plan.spaceId, stamps);
  const said = counted.map(c => `${c.counted === 'at_least' ? 'at least ' : ''}${c.records} ${peerText(c.type, { max: NAME_QUOTED })} records`).join(', ');
  const why = typeof refused.body['error'] === 'string' ? refused.body['error'] : '';
  return { status: refused.status, body: { ...refused.body, error: `changing the usual unit rewrites ${said}: ${why}` } };
}
