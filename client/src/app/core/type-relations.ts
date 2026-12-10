/**
 * The three lists a type declares to place itself among the others (`subTypeOf`, `equivalentTo`, `disjointWith`, Q-770), and what the
 * client reads from them.
 *
 * ## What it prevents
 *
 * A name written in each place that walks the lists: a rename that follows `subTypeOf` and forgets `disjointWith`, or a switch warning
 * that words two of the three. The list of fields is one constant here; a place that needs a field's words or its list takes it from it.
 */

import { isPlainObject } from './plain-object';

/** The relation fields of an entity, fact or chrono type, each a list of the same kind's type keys. */
export const TYPE_RELATION_FIELDS = ['subTypeOf', 'equivalentTo', 'disjointWith'] as const;
export type TypeRelationField = (typeof TYPE_RELATION_FIELDS)[number];

/** What a type's editable state holds of the three lists. */
export type RelationLists = { [F in TypeRelationField]?: string[] };

/**
 * The two lists an edge label declares to place itself in the label hierarchy (`subLabelOf`, `equivalentLabel`, Q-778), each a list of the
 * space's other edge labels. A label hierarchy is no type hierarchy: an edge label holds none of the three type lists, and no type these two.
 *
 * The one client mirror of the package's `LABEL_HIERARCHY_FIELDS` (`schema/src/schema-closure.ts`): only the lazy `companion-rules.ts` may import
 * the package, and this list is needed at load (a template loop, a rename). `the-label-hierarchy-fields-have-one-home.test.js` holds it equal
 * to the package's, and every other client site takes it from here.
 */
export const LABEL_HIERARCHY_FIELDS = ['subLabelOf', 'equivalentLabel'] as const;
export type LabelHierarchyField = (typeof LABEL_HIERARCHY_FIELDS)[number];

/** What an edge label's editable state holds of the two lists. */
export type LabelHierarchyLists = { [F in LabelHierarchyField]?: string[] };

/** The lists that name other types of `kind`: the label hierarchy's for an edge label, the type hierarchy's for every other kind. */
export function relationFieldsOf(kind: string): readonly (TypeRelationField | LabelHierarchyField)[] {
  return kind === 'edge' ? LABEL_HIERARCHY_FIELDS : TYPE_RELATION_FIELDS;
}

/**
 * Follows a type's rename or removal into the relations of every type of its kind (the lists {@link relationFieldsOf} names for `kind`, so
 * an edge label's rename reaches `subLabelOf` and `equivalentLabel` and never a type's lists): `from` becomes `to` in each list that names it, or is
 * dropped from it when `to` is null (a list left empty goes with it, as a save sends no empty list). Edits the states in place, as the editor
 * does, and answers the types it changed, in the map's order.
 *
 * ## What it prevents
 *
 * A dangling target. The server refuses a relation naming a type the space lacks, and while RDF is off the editor shows no control for the
 * three lists, so a rename or removal that left them alone would make the next Save refuse with nothing the user could do about it.
 */
export function followRelations(
  kind: string, types: Readonly<Record<string, RelationLists & LabelHierarchyLists>>, from: string, to: string | null,
): string[] {
  const touched: string[] = [];
  for (const [name, state] of Object.entries(types)) {
    let changed = false;
    for (const field of relationFieldsOf(kind)) {
      const list = state[field];
      if (!list?.includes(from)) continue;
      const next = [...new Set(to === null ? list.filter(n => n !== from) : list.map(n => (n === from ? to : n)))];
      if (next.length > 0) state[field] = next; else delete state[field];
      changed = true;
    }
    if (changed) touched.push(name);
  }
  return touched;
}

const hasOwn = (o: object, key: string): boolean => Object.prototype.hasOwnProperty.call(o, key);
const namesOf = (def: unknown, field: TypeRelationField): readonly string[] => {
  const list = isPlainObject(def) ? def[field] : undefined;
  return Array.isArray(list) ? list.filter((n): n is string => typeof n === 'string') : [];
};

/**
 * Whether asking for `type` of `kind` answers more than that type's own records (Q-771): a type another type of its kind names in `subTypeOf`
 * or `equivalentTo`, or one that names an equivalent. A `disjointWith` widens nothing. It reads the schema the page already holds
 * (`typeSchemas` of the meta answer), so a Brain list says "(and its subtypes)" without a call of its own; a schema that is missing or
 * not shaped as expected reads as "not wider", never as a failure.
 */
export function typeReadsWider(typeSchemas: unknown, kind: string, type: string): boolean {
  if (!type || !isPlainObject(typeSchemas) || !hasOwn(typeSchemas, kind)) return false;
  const types = typeSchemas[kind];
  if (!isPlainObject(types)) return false;
  if (hasOwn(types, type) && namesOf(types[type], 'equivalentTo').length > 0) return true;
  return Object.keys(types).some(other => other !== type && (namesOf(types[other], 'subTypeOf').includes(type) || namesOf(types[other], 'equivalentTo').includes(type)));
}
