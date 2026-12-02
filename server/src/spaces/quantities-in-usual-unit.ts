/**
 * Each marked quantity of a record in its usual unit, under the record's type schema: what is `weight` in kg when the record says
 * `weight: 300, weight@unit: "g"` (Q-992, Q-993). The one conversion of a record's quantities: the stored converted value
 * (`brain/converted-values.ts`), a quantity's `minimum`/`maximum` (`schema-validation.ts`), a CEL rule's `self.properties`
 * (`schema-rules.ts`) and a merge of two records (`brain/merge.ts`) all read it, so a bound, a rule, a merge and a sorted value cannot each
 * convert their own way.
 *
 * Two questions, each answered once and written nowhere else:
 *
 * - {@link quantityMarks}: which properties of a type are quantities, and in which usual unit (the scan of `carries`).
 * - {@link quantityInUsualUnit}: one number measured in one unit, in the usual unit (the conversion, with its finiteness check).
 *
 * Only the CODE's refusal is "no value": a unit the converter does not read, or a unit of another kind. Anything else (a table that cannot
 * load, a fault) is the instance's and propagates, so a write is refused and a sweep unfinished, never a record with its value taken away.
 *
 * A leaf over the schema package, so the validator, the rules engine, the converted-value module and the merge may all import it.
 */
import { companionsOf, ucumConvert, UcumRefused } from '@ythril-network/schema';
import type { TypeSchema } from '../config/types.js';

/**
 * A record's era (Q-1002): the unit each unit-less marked quantity of it is in, when that is not the usual unit now. Empty: none. Declared in this
 * leaf so every converted-value reader can require one without importing the resolver (`unitless-unit.ts`), which the stamp module's cycle forbids.
 */
export type EraOf = (record: object) => Readonly<Record<string, string>>;

/** The era a reader uses when every unit-less value of the record it reads is in the usual unit of the meta it reads with: none. */
export const ERA_OF_PAIR: EraOf = () => ({});

/**
 * The era of a record planned or checked under `planned` (a meta) when it is read under another: each marked quantity of its type in `planned`'s
 * usual unit. A unit-less value of such a record means that unit; one that is the same as the usual unit now converts to itself. Pure.
 */
export function eraPlannedUnder(planned: { typeSchemas?: unknown } | undefined, kind: string): EraOf {
  return (record) => {
    const r = record as { type?: unknown; label?: unknown };
    const name = kind === 'edge' ? r.label : r.type;
    const ofKind = (planned?.typeSchemas as Record<string, Record<string, TypeSchema> | undefined> | undefined)?.[kind];
    if (typeof name !== 'string' || !ofKind || !Object.hasOwn(ofKind, name)) return {};
    return Object.fromEntries(quantityMarks(ofKind[name]?.propertySchemas));
  };
}

/** The marked quantities of a type's property schemas: property -> its usual unit. Empty for a type with none, or no type. */
export function quantityMarks(schemas: TypeSchema['propertySchemas'] | undefined): Map<string, string> {
  const out = new Map<string, string>();
  for (const [property, schema] of Object.entries(schemas ?? {})) {
    const mark = schema?.carries;
    if (mark?.kind === 'quantity') out.set(property, mark.unit);
  }
  return out;
}

/**
 * `value`, a number measured in `unit` (in the usual unit when `unit` is `undefined`), in `usualUnit`; `undefined` when it has no value
 * there: not a finite number, a unit that is not text, a unit the converter does not read or of another kind, or a result that is not finite.
 *
 * @throws what is not the converter's refusal (a UCUM table that cannot load): the instance's fault, never "no value".
 */
export function quantityInUsualUnit(value: unknown, unit: unknown, usualUnit: string): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  if (unit === undefined) return value;
  if (typeof unit !== 'string') return undefined;
  try {
    const converted = ucumConvert(value, unit, usualUnit);
    return Number.isFinite(converted) ? converted : undefined;
  } catch (err) {
    if (err instanceof UcumRefused) return undefined;
    throw err;
  }
}

/**
 * Each quantity of `properties` under `type` that has a value in its usual unit, by property. A number with no unit is in the usual unit, unless
 * `assumed` (the record's era, Q-1002: `spaces/unitless-unit.ts`) names the unit it was stored in.
 */
export function quantitiesInUsualUnit(
  type: TypeSchema | undefined, properties: unknown, assumed: Readonly<Record<string, string>> = {},
): { converted: Record<string, number> } {
  const converted: Record<string, number> = {};
  if (!type?.propertySchemas || typeof properties !== 'object' || properties === null || Array.isArray(properties)) return { converted };
  const read = companionsOf(properties as Record<string, unknown>, type);
  for (const [property, usual] of quantityMarks(type.propertySchemas)) {
    const found = read.byProperty.get(property);
    const unit = found?.unit !== undefined ? found.unit.value : (Object.hasOwn(assumed, property) ? assumed[property] : undefined);
    const value = quantityInUsualUnit(found?.value, unit, usual);
    if (value !== undefined) converted[property] = value;
  }
  return { converted };
}
