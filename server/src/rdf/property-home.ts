/**
 * Which addresses a property of a type has: the address of every type that names it along the hierarchy (bundle-277, the H2 design answer).
 *
 * ## What it prevents
 *
 * A record that fails a shape its own type is held to. Each declarer of a property writes a property shape at its address, and that shape
 * targets the declarer's class, and so every sub-type's records. A record that wrote an inherited property at one address only (the nearest
 * declarer's, the rule before this one) failed the shape of a second parent that declares it too (`Employee subTypeOf [Person, Worker]`, both
 * declaring `name2`), and of an ancestor's equivalent (`Person equivalentTo Human`, `Human.ssn`); a narrowing (`Employee.name2 {enum}` under
 * `Person.name2 {type: string}`) was exported as a second definition of the ancestor's term. Every reader of an address (the records export,
 * the address a shape and the resolver give, the ontology's axioms, the reverse reading, the import, SPARQL's narrowing, the clash rule, the
 * prefixes) asks this module, so none keeps a second rule.
 *
 * ## The invariant
 *
 * A record carries the value at the path of every exported property shape that targets it.
 *
 * ## The rule
 *
 * - A **namer** of a property is a type that declares it and either sets an `iri` on it or has no strict ancestor (`ancestorsOf`, never its
 *   equivalents) that declares it. A declarer that is no namer narrows an inherited property: it has a shape and names no address.
 * - The **addresses** of a property for a record of type `T` are the addresses of its namers among `T` and the types `T` inherits from (an
 *   equivalent counts like any of them), in the order `[T, ...inheritanceOrder(T)]` (the fold's own order, so the walk is kept once),
 *   de-duplicated. A namer's address is its `iri`, else its own derived fragment. A property no such type declares, and every property of an
 *   edge, a file or an untyped record, has `T`'s own address.
 * - The **primary** address is the first: the path of `T`'s shape and what `resolveTermIri` answers.
 *
 * The spelling of an address stays with the resolver (`term-iri.ts`, the only module that joins a vocab to a name): the functions that answer
 * addresses take it as `spell`, the address a type gives the property as its own.
 *
 * Not `inheritedFromOf` (the fold's record, which `er-model.ts` reads): it names one first declarer per property, never a second namer or an `iri`.
 *
 * Pure: it reads only the meta it is handed, and keeps its answers per meta object, bounded by the schema.
 */
import { byCodePoint, declaredRelationFields, inheritanceOrder, typeClosure, type TypeClosure } from '@ythril-network/schema/internal';
import { typeSchemasOf } from './literals.js';

type Meta = { typeSchemas?: unknown };

/** The address a type gives a property as its own (its `iri`, else its derived fragment), spelled by the resolver; `null` names an untyped record or a file. */
export type OwnAddressSpelling = (namer: string | null) => string;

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

/** The property schemas `type` of `kind` declares itself, own keys only. */
function declaredBy(meta: Meta, kind: string, type: string): Record<string, { iri?: unknown } | undefined> {
  const types = typeSchemasOf(meta, kind);
  const def = Object.hasOwn(types, type) ? types[type] : undefined;
  const props = def && typeof def === 'object' ? (def as { propertySchemas?: unknown }).propertySchemas : undefined;
  return props && typeof props === 'object' ? props as Record<string, { iri?: unknown } | undefined> : {};
}

/**
 * Does `declarer` name the address of `prop`: it declares the property and sets an `iri` on it, or no strict ancestor of it declares the property?
 * Its equivalents are no ancestors: two equivalent types that both declare a property both name it.
 */
function namesItsOwnAddress(meta: Meta, closure: TypeClosure | null, kind: string, declarer: string, prop: string): boolean {
  const own = declaredBy(meta, kind, declarer);
  if (!Object.hasOwn(own, prop)) return false;
  if (typeof own[prop]?.iri === 'string') return true;
  return closure === null || !closure.ancestorsOf(kind, declarer).some(a => Object.hasOwn(declaredBy(meta, kind, a), prop));
}

/** The namers of every property declared along a type's hierarchy, by property, made once per closure, kind and type: bounded by the schema. */
const NAMERS = new WeakMap<TypeClosure, Map<string, ReadonlyMap<string, readonly string[]>>>();

/**
 * The namers of each property `type` holds, in the order `[type, ...inheritanceOrder(type)]`: the fold's own order, so the first namer is the one
 * the effective schema takes the property's fields from, also where the way to it runs through an equivalent.
 */
function namersByProperty(meta: Meta, closure: TypeClosure, kind: string, type: string): ReadonlyMap<string, readonly string[]> {
  const memo = NAMERS.get(closure) ?? NAMERS.set(closure, new Map()).get(closure)!;
  const key = `${kind}\u0000${type}`;
  const held = memo.get(key);
  if (held !== undefined) return held;
  const out = new Map<string, string[]>();
  for (const declarer of [type, ...inheritanceOrder(meta.typeSchemas as Record<string, unknown> | undefined, closure, kind, type)]) {
    for (const prop of Object.keys(declaredBy(meta, kind, declarer))) {
      if (namesItsOwnAddress(meta, closure, kind, declarer, prop)) (out.get(prop) ?? out.set(prop, []).get(prop)!).push(declarer);
    }
  }
  memo.set(key, out);
  return out;
}

/**
 * The types whose addresses a record of `type` writes `prop` at, in order (see the module's rule): `[type]` for a property no type along the
 * hierarchy declares, and for an edge, a file (`type` null) or an untyped record.
 */
export function namersOfProperty(meta: Meta, kind: string, type: string | null, prop: string): readonly (string | null)[] {
  if (type === null || kind === 'edge' || kind === 'file') return [type];
  const closure = closureOf(meta);
  if (closure === null) return [type];
  return namersByProperty(meta, closure, kind, type).get(prop) ?? [type];
}

/** Does `type` itself name the address of `prop`: is it a namer, so it states the property's OWL axioms and counts among the owners of its address? */
export function namesPropertyAddress(meta: Meta, kind: string, type: string, prop: string): boolean {
  return namesItsOwnAddress(meta, kind === 'edge' || kind === 'file' ? null : closureOf(meta), kind, type, prop);
}

/** Every address a record of `type` writes `prop` at: its namers' own, as `spell` gives them, in the namers' order, each once. */
export function addressesOfProperty(meta: Meta, kind: string, type: string | null, prop: string, spell: OwnAddressSpelling): string[] {
  return [...new Set(namersOfProperty(meta, kind, type, prop).map(spell))];
}

/** The primary address of `prop` for a record of `type`: the first of {@link addressesOfProperty}, a shape's path. */
export function primaryAddressOfProperty(meta: Meta, kind: string, type: string | null, prop: string, spell: OwnAddressSpelling): string {
  return spell(namersOfProperty(meta, kind, type, prop)[0] ?? type);
}

/** The names of the properties `type` holds: its own and every type's it inherits from, in code-point order. Bounded by the schema. */
export function propertiesHeldBy(meta: Meta, kind: string, type: string): string[] {
  const closure = closureOf(meta);
  const names = new Set(Object.keys(declaredBy(meta, kind, type)));
  if (closure !== null) {
    for (const from of inheritanceOrder(meta.typeSchemas as Record<string, unknown> | undefined, closure, kind, type)) {
      for (const name of Object.keys(declaredBy(meta, kind, from))) names.add(name);
    }
  }
  return [...names].sort(byCodePoint);
}
