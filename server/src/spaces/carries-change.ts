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
import { ucumComparable } from '@ythril-network/schema';
import { getConfig } from '../config/loader.js';
import { libraryUsages } from './library-usages.js';

/** The code of a save refused for changing what a stored value of a marked property means ({@link carriesChangeRefusal}). */
export const CARRIES_FIXED_CODE = 'carries_fixed_until_conversion';
/** Q-1002: the code of a save refused for a usual unit that does not compare with the one the stored values are in (kg to m). */
export const USUAL_UNIT_NOT_COMPARABLE_CODE = 'usual_unit_not_comparable';

/** The status of the refusal: the body is understood and says what may not be stored yet. */
const BAD_BODY = 400 as const;

/** The refusal, in the shape every schema door answers (`MetaUpdateRefusal` in `meta-update.ts`), declared here so the two modules form no cycle. */
export interface CarriesRefusal { status: typeof BAD_BODY; body: { error: string; code: typeof CARRIES_FIXED_CODE | typeof USUAL_UNIT_NOT_COMPARABLE_CODE } }

/** Whether a declared rewrite of the save moves the stored values of `type`'s `property` (or of the whole type) somewhere else. */
function stepsMove(steps: readonly ConversionStep[], kind: string, type: string, property: string): boolean {
  return steps.some(s => (s.op === 'renameType' || s.op === 'splitType') ? s.kind === kind && s.from === type
    : s.op === 'renameProperty' && s.kind === kind && s.type === type && s.from === property);
}

/**
 * The refusal of a save that removes or changes the mark (`carries`, Q-991) of a property, or changes a usual unit to one that does not compare,
 * or undefined. A removed mark would silently change what stored values mean (companion keys `label@de` turned into undeclared keys). A usual unit
 * that changes to a comparable one is accepted (Q-1002): the door and the change follower add the step `stampUnit` (`unitStampsOf`), which writes
 * the old unit onto the values stored without one; a library entry (`opts.entry`) keeps refusing it, naming the door that converts (D2).
 *
 * Asked of the schema the space RUNS before and after the save (`before` and `after`: own definitions under each network's layer, as
 * `effectiveMeta` lays them), each read with its library `$ref`s resolved, because a type that is a `$ref` carries the entry's marks, and a
 * layer outranks the own definitions. Read as stored, a `$ref` held no marks to compare and a mark moved in or out of one went unseen. A
 * property or type the save removes counts as a removed mark: a property marked kg, removed and marked again in g, would otherwise read
 * the values stored in kg as grams. A first mark on a property the schema did not mark is accepted. `steps` are the save's declared
 * rewrites: a type or property one of them moves records out of is the conversion itself, not a removal.
 */
export function carriesChangeRefusal(
  before: Partial<SpaceMeta>, after: Partial<SpaceMeta>, steps: readonly ConversionStep[] = [], opts: { entry?: { spaces: number } } = {},
): CarriesRefusal | undefined {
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
        if (mark.kind === 'quantity' && kept?.kind === 'quantity') {
          // Q-1002: a usual unit that changes converts (the step `stampUnit` writes the old unit onto the values stored without one), unless the
          // library keeps it fixed (`entry`), or the two units do not compare: then every value would be `unit_not_convertible`.
          if (opts.entry !== undefined) return { status: BAD_BODY, body: { error: entryUnitSentence(where, unit, opts.entry.spaces), code: CARRIES_FIXED_CODE } };
          const compares = ucumComparable(mark.unit, kept.unit);
          if (compares === true) continue;
          return { status: BAD_BODY, body: {
            error: `the usual unit of ${where} cannot become ${peerText(kept.unit, { max: NAME_QUOTED })}: ${compares.sentence}`, code: USUAL_UNIT_NOT_COMPARABLE_CODE,
          } };
        }
        const error = `the mark on ${where} cannot be removed or changed yet: it is ${mark.kind === 'quantity' ? `a quantity in ${unit}` : 'text in several languages'}, `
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
export function carriesChangeRefusalOfEntry(typeName: string, was: TypeSchema, now: TypeSchema, entryName?: string): CarriesRefusal | undefined {
  const as = (def: TypeSchema): SpaceMeta => ({ typeSchemas: { entity: { [typeName]: def } } }) as SpaceMeta;
  const spaces = entryName === undefined ? 0 : new Set((libraryUsages(getConfig().spaces).get(entryName) ?? []).map(u => u.spaceId)).size;
  return carriesChangeRefusal(as(was), as(now), [], { entry: { spaces } });
}

/**
 * D2: the library keeps refusing a usual-unit change of an entry (a library edit of a networked space would change its schema with no vote and no
 * proposal to carry the step), and says where it can be done.
 */
function entryUnitSentence(where: string, unit: string, spaces: number): string {
  return `the usual unit of ${where} cannot change in a library entry: ${spaces} ${spaces === 1 ? 'space uses' : 'spaces use'} it, and `
    + `${spaces === 1 ? 'its' : 'their'} stored values are in ${unit}. Copy the type into the space and change it there, which writes ${unit} onto the values stored without a unit.`;
}
