/**
 * The refusal of a schema write that would change what a stored value of a marked property means (`carries`, Q-991): a changed usual unit,
 * or a mark removed or changed on a property the write keeps. Asked by every door that replaces a type: the planner and the routes of named
 * types (`meta-update.ts`), and the doors that replace a schema-library entry (`api/schema-library.ts`), so no door lets a unit change
 * silently. Moved out of `meta-update.ts`, which is held under its size limit, when the library doors began asking it.
 */
import { isDeepStrictEqual } from 'node:util';
import type { SpaceMeta, TypeSchema } from '../config/types.js';
import { NAME_QUOTED, peerText } from '../util/log.js';

/** The code of a save refused for changing what a stored value of a marked property means ({@link carriesChangeRefusal}). */
export const CARRIES_FIXED_CODE = 'carries_fixed_until_conversion';

/** The status of the refusal: the body is understood and says what may not be stored yet. */
const BAD_BODY = 400 as const;

/** The refusal, in the shape every schema door answers (`MetaUpdateRefusal` in `meta-update.ts`), declared here so the two modules form no cycle. */
export interface CarriesRefusal { status: typeof BAD_BODY; body: { error: string; code: typeof CARRIES_FIXED_CODE } }

/**
 * The refusal of a save that changes the usual unit of a quantity, or removes or changes the mark (`carries`, Q-991) of a property it keeps,
 * or undefined. Both would silently change what stored values mean: a unit-less weight stored under `kg` read in `g`, companion keys
 * `label@de` turned into undeclared keys. Until the conversion step exists (E1, `stampUnit`), the save is refused; E1 replaces this refusal
 * with its conversion, and `every-schema-door-takes-a-property-mark.test.js` is the test it turns round. Asked of the save's own before and
 * after (the base it is merged over, and the merged meta), since the body sees one meta. A type or property the save removes is not this
 * refusal; a first mark on a property is accepted.
 */
export function carriesChangeRefusal(base: Partial<SpaceMeta>, merged: SpaceMeta): CarriesRefusal | undefined {
  for (const [kind, types] of Object.entries(base.typeSchemas ?? {})) {
    for (const [type, def] of Object.entries(types ?? {})) {
      const after = merged.typeSchemas?.[kind as keyof NonNullable<SpaceMeta['typeSchemas']>]?.[type];
      for (const [property, was] of Object.entries(def?.propertySchemas ?? {})) {
        const mark = was?.carries;
        const now = after?.propertySchemas;
        if (!mark || !now || !Object.hasOwn(now, property)) continue;
        const kept = now[property]?.carries;
        if (isDeepStrictEqual(kept, mark)) continue;
        const where = `${peerText(type, { max: NAME_QUOTED })}.${peerText(property, { max: NAME_QUOTED })}`;
        const unit = mark.kind === 'quantity' ? peerText(mark.unit, { max: NAME_QUOTED }) : '';
        const error = mark.kind === 'quantity' && kept?.kind === 'quantity'
          ? `the usual unit of ${where} cannot change yet: it is ${unit}, and the values stored without a unit are in it. `
            + 'Keep the unit; a later release converts stored values when it changes.'
          : `the mark on ${where} cannot be removed or changed yet: it is ${mark.kind === 'quantity' ? `a quantity in ${unit}` : 'text in several languages'}, `
            + 'and the values stored under it would lose their meaning. Keep the mark; a later release converts stored values when it changes.';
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
