/**
 * Each marked quantity of a record in its usual unit, under the record's type schema: what is `weight` in kg when the record says
 * `weight: 300, weight@unit: "g"` (Q-992, Q-993). The one conversion of a record's quantities: the stored converted value
 * (`brain/converted-values.ts`), a quantity's `minimum`/`maximum` (`schema-validation.ts`) and a CEL rule's `self.properties`
 * (`schema-rules.ts`) all read it, so a bound, a rule and a sorted value cannot each convert their own way.
 *
 * Only the CODE's refusal is "no value": a unit the converter does not read, or a unit of another kind. Anything else (a table that cannot
 * load, a fault) is the instance's and propagates, so a write is refused and a sweep unfinished, never a record with its value taken away.
 *
 * A leaf over the schema package, so the validator, the rules engine and the converted-value module may all import it.
 */
import { companionsOf, ucumConvert, UcumRefused } from '@ythril-network/schema';
import type { TypeSchema } from '../config/types.js';

/** A quantity whose unit does not convert to its usual unit. */
export interface QuantityNotConverted {
  readonly property: string;
  readonly unit: unknown;
  readonly usualUnit: string;
}

/** Each quantity of `properties` under `type`: its value in the usual unit, or why it has none. A number with no unit is in the usual unit. */
export function quantitiesInUsualUnit(type: TypeSchema | undefined, properties: unknown): { converted: Record<string, number>; notConverted: QuantityNotConverted[] } {
  const converted: Record<string, number> = {};
  const notConverted: QuantityNotConverted[] = [];
  const props = type?.propertySchemas;
  if (!props || typeof properties !== 'object' || properties === null || Array.isArray(properties)) return { converted, notConverted };
  const read = companionsOf(properties as Record<string, unknown>, type);
  for (const [property, schema] of Object.entries(props)) {
    const mark = schema?.carries;
    if (mark?.kind !== 'quantity') continue;
    const found = read.byProperty.get(property);
    const value = found?.value;
    if (typeof value !== 'number' || !Number.isFinite(value)) continue;
    const unit = found?.unit?.value;
    if (unit === undefined) { converted[property] = value; continue; }
    if (typeof unit !== 'string') { notConverted.push({ property, unit, usualUnit: mark.unit }); continue; }
    try {
      const v = ucumConvert(value, unit, mark.unit);
      if (Number.isFinite(v)) converted[property] = v;
      else notConverted.push({ property, unit, usualUnit: mark.unit });
    } catch (err) {
      if (!(err instanceof UcumRefused)) throw err;
      notConverted.push({ property, unit, usualUnit: mark.unit });
    }
  }
  return { converted, notConverted };
}
