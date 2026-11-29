/**
 * The refusal of a schema write that would change what a stored value of a marked property means (`carries`, Q-991): a changed usual unit,
 * or a mark removed or changed, also by removing its property or its type. Asked by every door that replaces a type: the planner and the routes of named
 * types (`meta-update.ts`), and the doors that replace a schema-library entry (`api/schema-library.ts`), so no door lets a unit change
 * silently. Moved out of `meta-update.ts`, which is held under its size limit, when the library doors began asking it.
 */
import { isDeepStrictEqual } from 'node:util';
import type { SpaceMeta, TypeSchema, PropertySchema } from '../config/types.js';
import type { ConversionStep } from '@ythril-network/schema/internal';
import { NAME_QUOTED, peerText } from '../util/log.js';
import { inlineResolvableRefs } from './schema-validation.js';

/** The code of a save refused for changing what a stored value of a marked property means ({@link carriesChangeRefusal}). */
export const CARRIES_FIXED_CODE = 'carries_fixed_until_conversion';

/** The status of the refusal: the body is understood and says what may not be stored yet. */
const BAD_BODY = 400 as const;

/** The refusal, in the shape every schema door answers (`MetaUpdateRefusal` in `meta-update.ts`), declared here so the two modules form no cycle. */
export interface CarriesRefusal { status: typeof BAD_BODY; body: { error: string; code: typeof CARRIES_FIXED_CODE } }

/** Whether a declared rewrite of the save moves the stored values of `type`'s `property` (or of the whole type) somewhere else. */
function stepsMove(steps: readonly ConversionStep[], kind: string, type: string, property: string): boolean {
  return steps.some(s => (s.op === 'renameType' || s.op === 'splitType') ? s.kind === kind && s.from === type
    : s.op === 'renameProperty' && s.kind === kind && s.type === type && s.from === property);
}

/**
 * The refusal of a save that changes the usual unit of a quantity, or removes or changes the mark (`carries`, Q-991) of a property, or undefined.
 * Both would silently change what stored values mean: a unit-less weight stored under `kg` read in `g`, companion keys `label@de` turned into
 * undeclared keys. Until the conversion step exists (E1, `stampUnit`), the save is refused; E1 replaces this refusal with its conversion, and
 * `every-schema-door-takes-a-property-mark.test.js` is the test it turns round.
 *
 * Asked of the schema the space RUNS before and after the save (`before` and `after`: own definitions under each network's layer, as
 * `effectiveMeta` lays them), each read with its library `$ref`s resolved, because a type that is a `$ref` carries the entry's marks, and a
 * layer outranks the own definitions. Read as stored, a `$ref` held no marks to compare and a mark moved in or out of one went unseen. A
 * property or type the save removes counts as a removed mark: a property marked kg, removed and marked again in g, would otherwise read
 * the values stored in kg as grams. A first mark on a property the schema did not mark is accepted. `steps` are the save's declared
 * rewrites: a type or property one of them moves records out of is the conversion itself, not a removal.
 */
export function carriesChangeRefusal(before: Partial<SpaceMeta>, after: Partial<SpaceMeta>, steps: readonly ConversionStep[] = []): CarriesRefusal | undefined {
  const ran = inlineResolvableRefs(before).typeSchemas ?? {};
  const runs = inlineResolvableRefs(after).typeSchemas;
  for (const [kind, types] of Object.entries(ran)) {
    for (const [type, def] of Object.entries(types ?? {})) {
      const now = runs?.[kind as keyof NonNullable<SpaceMeta['typeSchemas']>]?.[type];
      for (const [property, was] of Object.entries(def?.propertySchemas ?? {})) {
        const mark = was?.carries;
        if (!mark || stepsMove(steps, kind, type, property)) continue;
        const kept = Object.hasOwn(now?.propertySchemas ?? {}, property) ? (now?.propertySchemas as Record<string, PropertySchema | undefined>)[property]?.carries : undefined;
        if (isDeepStrictEqual(kept, mark)) continue;
        const where = `${peerText(type, { max: NAME_QUOTED })}.${peerText(property, { max: NAME_QUOTED })}`;
        const unit = mark.kind === 'quantity' ? peerText(mark.unit, { max: NAME_QUOTED }) : '';
        const error = mark.kind === 'quantity' && kept?.kind === 'quantity'
          ? `the usual unit of ${where} cannot change yet: it is ${unit}, and the values stored without a unit are in it. `
            + 'Keep the unit; a later release converts stored values when it changes.'
          : `the mark on ${where} cannot be removed or changed yet: it is ${mark.kind === 'quantity' ? `a quantity in ${unit}` : 'text in several languages'}, `
            + 'and the values stored under it would lose their meaning. Keep the mark, and the property and type that carry it; a later release converts stored values when it changes.';
        return { status: BAD_BODY, body: { error, code: CARRIES_FIXED_CODE } };
      }
    }
  }
  return undefined;
}

/**
 * {@link carriesChangeRefusal} of an edit of a schema-library entry: the entry is the type of every space that references it, so replacing
 * its schema changes what their stored values mean as an inline save does, and is refused in the same words, the type named `typeName`.
 * Asked by every door that replaces an entry's schema (its PUT and PATCH, and `export-space`), so none of them lets a usual unit change.
 */
export function carriesChangeRefusalOfEntry(typeName: string, was: TypeSchema, now: TypeSchema): CarriesRefusal | undefined {
  const as = (def: TypeSchema): SpaceMeta => ({ typeSchemas: { entity: { [typeName]: def } } }) as SpaceMeta;
  return carriesChangeRefusal(as(was), as(now));
}
