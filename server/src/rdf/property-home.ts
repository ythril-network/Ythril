/**
 * Which type's address a property of a type has: its own, or the nearest ancestor's that declares it (bundle-277 final review, H2).
 *
 * ## What it prevents
 *
 * A record of a sub-type held to a super-type's shape and writing its inherited property at the sub-type's own address. `Employee subTypeOf
 * Person`, with `name2` declared by `Person` alone: an Employee record's `name2` is the property `Person` declares (06i, "What a record of a
 * subtype is held to": `type`, `default`, `mergeFn`, `iri`, `carries` come "from the nearest that declares them"), so its address is
 * `.../Person#name2` (or the `iri` `Person` gives it). Written at `.../Employee#name2`, the Employee record fails Person's property shape and
 * the import cannot tell it from a property of another type. One property has one address along a hierarchy, and every reader of an address
 * (the export, the reverse rule, SPARQL's narrowing, the import's reading) asks this module which type that address belongs to, so none keeps a
 * second rule.
 *
 * ## The rule
 *
 * A property's home is the type whose definition gives its address, by the first of:
 * 1. the type itself when it sets an `iri` on the property (its own address wins);
 * 2. the home of the nearest ancestor that declares the property, so an ancestor's `iri` is inherited, a redeclaration with no `iri` of its own
 *    keeps the ancestor's address, and a property only an ancestor declares has the ancestor's;
 * 3. the type itself (a property no ancestor declares: a dynamic key of a record, or the type's own).
 *
 * The ancestors are walked nearest first (`subTypeOf` and `equivalentTo` links, one level at a time, each level in code-unit order, as the fold
 * of the effective schema does), and never an equivalent of the type: two equivalent types are one class and each names its own properties, so
 * the walk cannot go in a circle. An edge type, a file and an untyped entity have no ancestors, so their home is themselves: the rule before this
 * module.
 *
 * Pure: it reads only the meta it is handed, and keeps its closure per meta object.
 */
import { declaredRelationFields, typeClosure, type TypeClosure } from '@ythril-network/schema/internal';
import { typeSchemasOf } from './literals.js';

type Meta = { typeSchemas?: unknown };

/** The closure of a meta's type relations, made once per meta object (the meta handed in is the resolved one and is never edited); null: no relation. */
const CLOSURES = new WeakMap<object, TypeClosure | null>();

function closureOf(meta: Meta): TypeClosure | null {
  const held = CLOSURES.get(meta);
  if (held !== undefined) return held;
  const values = (bag: unknown): unknown[] => (bag && typeof bag === 'object' ? Object.values(bag) : []);
  const declares = values(meta.typeSchemas).some(map => values(map).some(def => declaredRelationFields(def).length > 0));
  const made = declares ? typeClosure(meta.typeSchemas as Record<string, unknown>, true) : null;
  CLOSURES.set(meta, made);
  return made;
}

const byCode = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The chains already walked, by closure then kind and type: bounded by the schema, never by what a record holds. */
const CHAINS = new WeakMap<TypeClosure, Map<string, readonly string[]>>();

/** The ancestors of `type` that are no equivalent of it, nearest first, each level in code-unit order. */
function chainOf(closure: TypeClosure, kind: string, type: string): readonly string[] {
  const memo = CHAINS.get(closure) ?? CHAINS.set(closure, new Map()).get(closure)!;
  const key = `${kind}\u0000${type}`;
  const held = memo.get(key);
  if (held !== undefined) return held;
  const equivalents = new Set(closure.equivalentsOf(kind, type));
  const wanted = new Set(closure.ancestorsOf(kind, type).filter(a => !equivalents.has(a) && a !== type));
  const out: string[] = [];
  const seen = new Set<string>([type]);
  let level = [type];
  while (level.length > 0) {
    const next = new Set<string>();
    for (const x of level) for (const y of [...closure.parentsOf(kind, x), ...closure.equivalentsOf(kind, x)]) if (wanted.has(y) && !seen.has(y)) next.add(y);
    level = [...next].sort(byCode);
    for (const y of level) { seen.add(y); out.push(y); }
  }
  // A member the links do not reach folds last, in order (the closure is made of them, so none does).
  for (const a of [...wanted].sort(byCode)) if (!seen.has(a)) out.push(a);
  memo.set(key, out);
  return out;
}

/** The property schemas `type` of `kind` declares itself, own keys only. */
function declaredBy(meta: Meta, kind: string, type: string): Record<string, { iri?: unknown } | undefined> {
  const types = typeSchemasOf(meta, kind);
  const def = Object.hasOwn(types, type) ? types[type] : undefined;
  const props = def && typeof def === 'object' ? (def as { propertySchemas?: unknown }).propertySchemas : undefined;
  return props && typeof props === 'object' ? props as Record<string, { iri?: unknown } | undefined> : {};
}

/**
 * The type whose address the property `prop` of `type` has: `type` itself, or the nearest ancestor that declares it (see the module's rule). The
 * address is then that type's `iri` for the property, or its derived fragment (`resolveTermIri`).
 */
export function propertyHomeOf(meta: Meta, kind: string, type: string, prop: string): string {
  const closure = closureOf(meta);
  if (closure === null) return type;
  const own = declaredBy(meta, kind, type);
  if (Object.hasOwn(own, prop) && typeof own[prop]?.iri === 'string') return type;
  for (const ancestor of chainOf(closure, kind, type)) {
    if (Object.hasOwn(declaredBy(meta, kind, ancestor), prop)) return propertyHomeOf(meta, kind, ancestor, prop);
  }
  return type;
}

/** The names of the properties `type` holds: its own and every ancestor's, in code-unit order. Bounded by the schema. */
export function propertiesHeldBy(meta: Meta, kind: string, type: string): string[] {
  const closure = closureOf(meta);
  const names = new Set(Object.keys(declaredBy(meta, kind, type)));
  if (closure !== null) for (const ancestor of chainOf(closure, kind, type)) for (const name of Object.keys(declaredBy(meta, kind, ancestor))) names.add(name);
  return [...names].sort(byCode);
}
