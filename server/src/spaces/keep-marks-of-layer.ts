/**
 * The marks (`carries`, Q-991) a network layer that ARRIVES must not lose: a property the layer states without its mark keeps the mark the
 * space already runs on.
 *
 * ## What it prevents
 *
 * A member on a release before the property mark reads a layer with its tolerant reader, which strips `carries` from every property (named in the
 * layer's `unread`), keeps its own copy without it, and serves that copy to the next member and proposes edits from it. A layer taken from it, and a
 * round it passed, store each property it names whole, so the member that holds `weight` in kg took the layer and ran `weight` unmarked: stored
 * unit-less values read as plain numbers, `weight@unit` companions as undeclared keys, and two members that agree on the schema on paper read one
 * number differently. No door refuses it: a door refuses a save of ITS OWN member, and this is a layer arriving by sync or a vote (S1 of the
 * bundle-388 review).
 *
 * ## Why keeping the mark is right, and when it stops being
 *
 * No door lets a member remove a mark (`carries-change.ts`), so a layer that states a property without it was written by a member that cannot read the
 * mark, never by one that removed it. A changed UNIT arrives stated (the layer marks the property with the new unit) and is kept as it arrives: the
 * change follower (`unit-stamp-start.ts`) converts it by the step `stampUnit` when the effective meta moves (Q-1002).
 *
 * ## What is inside so no caller drops it
 *
 * Only a property the layer states with NO `carries` key is given the mark: a property the layer marks otherwise (a newer member's unit) is left as it
 * states it, and a property or type the layer leaves out is left out (a layer is the network's own schema, not this space's). The marks come from
 * every definition the space runs on and the arriving layer replaces: the stored layer and the own definitions, the stored layer first.
 */
import type { SpaceMeta } from '../config/types.js';

type Types = NonNullable<SpaceMeta['typeSchemas']>;
type Marked = Record<string, Record<string, { propertySchemas?: Record<string, { carries?: unknown } | undefined> } | undefined> | undefined>;

/** The mark `sources` give to `property` of `type` of `kind`, the first source that marks it. */
function markOf(sources: readonly (Partial<SpaceMeta> | undefined)[], kind: string, type: string, property: string): unknown {
  for (const source of sources) {
    const def = (source?.typeSchemas as Marked | undefined)?.[kind]?.[type]?.propertySchemas;
    const carries = def && Object.hasOwn(def, property) ? def[property]?.carries : undefined;
    if (carries !== undefined) return carries;
  }
  return undefined;
}

/**
 * `incoming` with the mark `sources` hold on each property it states without one. `incoming` itself when it needs none, so a layer that carries
 * its marks (every current member's) is stored byte for byte as it arrived.
 */
export function keepMarksOfLayer<M extends Partial<SpaceMeta>>(incoming: M, ...sources: readonly (Partial<SpaceMeta> | undefined)[]): M {
  const types = incoming.typeSchemas as Marked | undefined;
  if (!types) return incoming;
  let kept: Types | undefined;
  for (const [kind, ofKind] of Object.entries(types)) {
    for (const [type, def] of Object.entries(ofKind ?? {})) {
      for (const [property, stated] of Object.entries(def?.propertySchemas ?? {})) {
        if (!stated || Object.hasOwn(stated, 'carries')) continue;
        const mark = markOf(sources, kind, type, property);
        if (mark === undefined) continue;
        kept ??= structuredClone(incoming.typeSchemas) as Types;
        ((kept as Marked)[kind]![type]!.propertySchemas![property] as { carries?: unknown }).carries = mark;
      }
    }
  }
  return kept ? { ...incoming, typeSchemas: kept } : incoming;
}
