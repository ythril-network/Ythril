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
 * - The **primary** address is the first: the path of `T`'s shape and what `resolveTermIri` answers. So a namer's is its own.
 * - What a type declares is read from the types as they are stored (`storedFormOf`). A folded type repeats what it inherits, so read by itself it would
 *   seem to declare it, and an Update would name another primary address than the export (Q-1256).
 *
 * The spelling of an address stays with the resolver (`term-iri.ts`, the only module that joins a vocab to a name): the functions that answer
 * addresses take it as `spell`, the address a type gives the property as its own.
 *
 * Not `inheritedFromOf` (the fold's record, which `er-model.ts` reads): it names one first declarer per property, never a second namer or an `iri`.
 *
 * ## What it costs
 *
 * One step for each definition a type inherits, which is what the limit of a hierarchy counts (`HIERARCHY_SIZE_MAX`): what a group of types hands down is
 * made from what the group above it hands down, and is the same set where the group adds no name. Asked through all types above it for each property, a line
 * of types cost the square of its length (Q-1256).
 *
 * Pure: it reads only the meta it is handed, and keeps its answers per meta object, bounded by the schema.
 */
import { declaredRelationFields, LruMap, storedFormOf, typeClosure, type TypeClosure } from '@ythril-network/schema/internal';
import { typeSchemasOf } from './literals.js';

type Meta = { typeSchemas?: unknown };
type Properties = Record<string, { iri?: unknown } | undefined>;

/** The address a type gives a property as its own (its `iri`, else its derived fragment), spelled by the resolver; `null` names an untyped record or a file. */
export type OwnAddressSpelling = (namer: string | null) => string;

/** For how many types of one meta the namers of every property are kept, the least recently asked dropped first, and how many properties those may have together. */
const KEPT_TYPES_MAX = 4_096;
const KEPT_PROPERTIES_MAX = 200_000;

const NOTHING: ReadonlySet<string> = new Set();
const NO_PROPERTIES: Properties = Object.freeze({});

/** The names of the properties declared above a group of equivalent types, and those it hands down itself: these with its own. */
interface Names { readonly above: ReadonlySet<string>; readonly handedDown: ReadonlySet<string> }

/** The types of one meta: what each declares itself and, where they declare a relation, what lies above it. */
class Home {
  private readonly stored: { readonly typeSchemas: Readonly<Record<string, unknown>> };
  /** null: no type declares a relation. */
  private readonly closure: TypeClosure | null;
  private readonly names = new Map<string, Names>();
  private readonly namers = new LruMap<string, ReadonlyMap<string, readonly string[]>>(KEPT_TYPES_MAX, undefined,
    { weigh: properties => properties.size, maxWeight: KEPT_PROPERTIES_MAX });

  constructor({ typeSchemas }: Meta) {
    this.stored = { typeSchemas: typeSchemas && typeof typeSchemas === 'object' ? storedFormOf(typeSchemas as Record<string, unknown>) : {} };
    const values = (bag: unknown): unknown[] => (bag && typeof bag === 'object' ? Object.values(bag) : []);
    const declares = values(this.stored.typeSchemas).some(map => values(map).some(def => declaredRelationFields(def).length > 0));
    this.closure = declares ? typeClosure(this.stored.typeSchemas, true) : null;
  }

  /** The property schemas `type` of `kind` declares itself, own keys only. */
  declaredBy(kind: string, type: string): Properties {
    const types = typeSchemasOf(this.stored, kind);
    const def = Object.hasOwn(types, type) ? types[type] : undefined;
    const props = def && typeof def === 'object' ? (def as { propertySchemas?: unknown }).propertySchemas : undefined;
    return props && typeof props === 'object' ? props as Properties : NO_PROPERTIES;
  }

  /**
   * Does `declarer` name the address of `prop`: it declares the property and sets an `iri` on it, or no strict ancestor of it declares the property?
   * Its equivalents are no ancestors: two equivalent types that both declare a property both name it.
   */
  isNamer(kind: string, declarer: string, prop: string): boolean {
    const own = this.declaredBy(kind, declarer);
    if (!Object.hasOwn(own, prop)) return false;
    return typeof own[prop]?.iri === 'string' || this.closure === null || !this.namesOf(kind, declarer, this.closure).above.has(prop);
  }

  /** The namers of `prop` for a record of `type`, in the module's order. */
  namersFor(kind: string, type: string, prop: string): readonly string[] {
    return (this.closure === null ? undefined : this.namersByProperty(kind, type, this.closure).get(prop)) ?? [type];
  }

  /** `type`, its equivalents and every type below either: whoever holds what `type` declares. */
  holders(kind: string, type: string): readonly string[] {
    return this.closure === null ? [type] : this.closure.readingOf(kind, type);
  }

  /** What is declared above the group of `type` and what the group hands down. A line of types within the limit is short enough for a call for each. */
  private namesOf(kind: string, type: string, closure: TypeClosure): Names {
    const key = (t: string): string => `${kind}\u0000${t}`;
    const held = this.names.get(key(type));
    if (held) return held;
    const group = [type, ...closure.equivalentsOf(kind, type)];
    const parents = [...new Set(group.flatMap(t => closure.parentsOf(kind, t)))].filter(p => !group.includes(p));
    const [parent] = parents;
    // Below one group: what that hands down. Below several: from every type above, once each.
    const above = parent === undefined ? NOTHING
      : parents.every(p => p === parent || closure.equivalentsOf(kind, parent).includes(p)) ? this.namesOf(kind, parent, closure).handedDown
        : new Set(closure.ancestorsOf(kind, type).flatMap(a => Object.keys(this.declaredBy(kind, a))));
    const added = group.flatMap(t => Object.keys(this.declaredBy(kind, t))).filter(name => !above.has(name));
    const made: Names = { above, handedDown: added.length === 0 ? above : new Set([...above, ...added]) };
    for (const t of group) this.names.set(key(t), made);
    return made;
  }

  /**
   * The namers of each property `type` holds, in the order `[type, ...inheritanceOrder(type)]`: the fold's own order, so the first namer is the one
   * the effective schema takes the property's fields from, also where the way to it runs through an equivalent.
   */
  private namersByProperty(kind: string, type: string, closure: TypeClosure): ReadonlyMap<string, readonly string[]> {
    const key = `${kind}\u0000${type}`, held = this.namers.get(key);
    if (held) return held;
    const out = new Map<string, string[]>();
    for (const declarer of [type, ...closure.inheritanceOrder(kind, type)]) {
      for (const prop of Object.keys(this.declaredBy(kind, declarer))) {
        if (this.isNamer(kind, declarer, prop)) (out.get(prop) ?? out.set(prop, []).get(prop)!).push(declarer);
      }
    }
    this.namers.set(key, out);
    return out;
  }
}

/** Made once per meta object (the meta handed in is the resolved one and is never edited). */
const HOMES = new WeakMap<object, Home>();

function homeOf(meta: Meta): Home {
  const held = HOMES.get(meta);
  if (held) return held;
  const made = new Home(meta);
  HOMES.set(meta, made);
  return made;
}

/** Only an entity, a fact or a chrono entry of a type holds a property from another type: an edge's label and a file inherit nothing. */
const inherits = (kind: string, type: string | null): type is string => type !== null && kind !== 'edge' && kind !== 'file';

/**
 * The types whose addresses a record of `type` writes `prop` at, in order (see the module's rule): `[type]` for a property no type along the
 * hierarchy declares, and for an edge, a file (`type` null) or an untyped record.
 */
export function namersOfProperty(meta: Meta, kind: string, type: string | null, prop: string): readonly (string | null)[] {
  return inherits(kind, type) ? homeOf(meta).namersFor(kind, type, prop) : [type];
}

/** Does `type` itself name the address of `prop`: is it a namer, so it states the property's OWL axioms and counts among the owners of its address? */
export function namesPropertyAddress(meta: Meta, kind: string, type: string, prop: string): boolean {
  const home = homeOf(meta);
  return inherits(kind, type) ? home.isNamer(kind, type, prop) : Object.hasOwn(home.declaredBy(kind, type), prop);
}

/** The `iri` that `type` sets on `prop` itself, or undefined: never one that the fold took over from a type it inherits from. */
export function ownIriOfProperty(meta: Meta, kind: string, type: string, prop: string): string | undefined {
  const own = homeOf(meta).declaredBy(kind, type), iri = Object.hasOwn(own, prop) ? own[prop]?.iri : undefined;
  return typeof iri === 'string' ? iri : undefined;
}

/** The types whose records hold a property at the address `namer` names it by, in the order of their names: `namer`, its equivalents and every type below either. */
export function holdersOfNamer(meta: Meta, kind: string, namer: string): readonly string[] {
  return inherits(kind, namer) ? homeOf(meta).holders(kind, namer) : [namer];
}

/** Every address a record of `type` writes `prop` at: its namers' own, as `spell` gives them, in the namers' order, each once. */
export function addressesOfProperty(meta: Meta, kind: string, type: string | null, prop: string, spell: OwnAddressSpelling): string[] {
  return [...new Set(namersOfProperty(meta, kind, type, prop).map(spell))];
}

/** The primary address of `prop` for a record of `type`: the first of {@link addressesOfProperty}, a shape's path. A namer comes first for itself. */
export function primaryAddressOfProperty(meta: Meta, kind: string, type: string | null, prop: string, spell: OwnAddressSpelling): string {
  if (type !== null && namesPropertyAddress(meta, kind, type, prop)) return spell(type);
  return spell(namersOfProperty(meta, kind, type, prop)[0] ?? type);
}
