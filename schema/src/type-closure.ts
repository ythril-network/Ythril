/**
 * What the type relations of a space mean (`subTypeOf`, `equivalentTo`, `disjointWith`: Q-770), which of them contradict, the closure the
 * rest make (Q-771), and the schema a type is held to once it takes its ancestors' (Q-772).
 *
 * ## What it prevents
 *
 * A relation must read one way. A cycle, a missing or other-kind target, a disjointness the hierarchy contradicts and a property the hierarchy
 * gives two meanings each make a type mean two things, and every read that walks the hierarchy would pick one by accident (key order, the first
 * one read). One table, {@link typeRelationIssues}, decides the contradictions; the save doors refuse what it finds, the arrival reader drops
 * exactly the fields it names ({@link withoutContradictoryRelations}), and {@link typeClosure} ignores them. So a refusal at a write, a drop at
 * arrival and an ignored relation at read are the same set, and none depends on the order keys arrived in.
 *
 * Property names and type names are a peer's: every map this module builds from them is a `Map`, never a plain object, so a property called
 * `toString` is a property and nothing else. And its costs are bounded in the size of the schema: the walks of one graph are memoised per type
 * ({@link KindGraph.memo}), so a chain of N types sharing a property is judged in about N^2 pair comparisons, not N^5.
 *
 * A leaf: pure, imports only the vocabulary, and reads no library and no instance. A caller resolves a `$ref` before handing a map in; a
 * `$ref` left unresolved declares nothing here.
 */
import { RDF_TYPE_RELATION_FIELDS } from './rdf-fixed-definitions.js';
import { KNOWLEDGE_TYPES } from './vocabulary.js';

/** A name as a refusal quotes it: the one quoting of every closure and declaration refusal (`schema-closure.ts` and `validate.ts` read it here). */
export const q = (name: string): string => JSON.stringify(name);

/**
 * The two fields one hierarchy is read from: a list of parents and a list of equivalents. The type hierarchy reads `subTypeOf` and
 * `equivalentTo` ({@link TYPE_HIERARCHY}); an edge label's reads `subLabelOf` and `equivalentLabel` (`schema-closure.ts`, Q-778). One graph
 * answers both, so a cycle, a class and a reading cannot be read two ways for types and labels.
 */
export interface HierarchyFields { readonly parent: string; readonly equivalent: string }

/** The type hierarchy's fields (Q-770). */
export const TYPE_HIERARCHY: HierarchyFields = Object.freeze({ parent: 'subTypeOf', equivalent: 'equivalentTo' });

/** The kinds whose types may declare a relation: every kind but the edge, whose labels read by their own declarations (`labelReadings`). */
export const RELATION_KINDS: readonly string[] = Object.freeze(KNOWLEDGE_TYPES.filter(k => k !== 'edge'));

/** Why a relation contradicts. */
export type TypeRelationReason =
  | 'edge-scoped' | 'rdf-off' | 'self' | 'missing' | 'other-kind' | 'cycle' | 'disjoint-with-equivalent' | 'disjoint-with-related'
  | 'shared-subtype' | 'redefined-type' | 'redefined-pattern' | 'redefined-carries' | 'enum-widens' | 'enum-empty' | 'parents-disagree';

/**
 * One contradicting relation: the type that makes it, the field (a relation field, or `propertySchemas.<p>` for a property the hierarchy
 * gives two meanings), why, the other type it names when it names one, and the sentence a refusal says (naming both).
 */
export interface TypeRelationIssue {
  readonly kind: string;
  readonly type: string;
  readonly field: string;
  readonly reason: TypeRelationReason;
  readonly name?: string;
  readonly message: string;
}

/** The reasons a LAYER cannot judge alone: the target may come with another layer or the own definitions, and the switch is another field. */
const NOT_A_LAYERS_TO_JUDGE: ReadonlySet<TypeRelationReason> = new Set(['missing', 'other-kind', 'rdf-off']);

/** The name an issue drops or ignores: `<kind>:<type>.<field>`. */
export const relationPlace = (issue: Pick<TypeRelationIssue, 'kind' | 'type' | 'field'>): string => `${issue.kind}:${issue.type}.${issue.field}`;

type Defs = Readonly<Record<string, unknown>>;
const objectOf = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : {});
/** The distinct strings a list holds, in order (a value that is no list names none): how every closure reads a declared list of names. */
export const namesIn = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string'))] : []);
const relationOf = (schema: unknown, field: string): string[] => namesIn(objectOf(schema)[field]);
const sorted = (xs: Iterable<string>): string[] => [...xs].sort();
/**
 * The names a type's relation `field` lists, as a sorted set: how the closure reads a list, so two orders of one list are one relation.
 * `undefined` when the type declares no such list at all (a field that is not a list is not a relation here).
 */
export const relationTargetsOf = (schema: unknown, field: string): string[] | undefined => (Array.isArray(objectOf(schema)[field]) ? sorted(relationOf(schema, field)) : undefined);
/** Order two texts by their code points (never UTF-16 units, where an astral character sorts before U+FF5E). */
export function byCodePoint(a: string, b: string): number {
  const x = Array.from(a);
  const y = Array.from(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i]!.codePointAt(0)! - y[i]!.codePointAt(0)!;
    if (d !== 0) return d;
  }
  return x.length - y.length;
}

/** Names as a refusal quotes them, in code-point order (the order the readings list them in): the one quoting of a list in every sentence. */
export const quoteAll = (xs: Iterable<string>): string => [...xs].sort(byCodePoint).map(q).join(', ');

/**
 * The relation fields (of `among`: all three by default) a type schema declares, each a non-empty list. THE one reading of "does this type
 * declare a relation": the switch-off warning's list, the arrival check, a rule's "inherits" and an extraction's proposal all ask it, so
 * none can read a list that is not empty differently.
 */
export function declaredRelationFields(schema: unknown, among: readonly string[] = RDF_TYPE_RELATION_FIELDS): string[] {
  const o = objectOf(schema);
  return among.filter(f => Array.isArray(o[f]) && (o[f] as unknown[]).length > 0);
}

/** The walks of one graph, each made once per type. */
interface GraphMemo {
  readonly classOf: Map<string, ReadonlySet<string>>;
  readonly ancestors: Map<string, ReadonlySet<string>>;
  readonly conflicts: Map<string, readonly PropertyConflict[]>;
}

/** The relations the names of one map declare (targets that exist and are not the name itself), and every name on a cycle of its parent field. */
export interface KindGraph {
  readonly map: Defs;
  readonly parents: ReadonlyMap<string, readonly string[]>;
  readonly equivalents: ReadonlyMap<string, ReadonlySet<string>>;
  readonly onCycle: ReadonlySet<string>;
  /** Each type's equivalence class (its smallest member), and the classes each class lies below (a link inside a class is none). */
  readonly classes: ReadonlyMap<string, string>;
  readonly classParents: ReadonlyMap<string, ReadonlySet<string>>;
  readonly memo: GraphMemo;
}

/** The graph of one map's hierarchy, read from `fields`; a field `keep` refuses is read as absent. */
export function kindGraph(map: Defs, keep: (type: string, field: string) => boolean, fields: HierarchyFields = TYPE_HIERARCHY): KindGraph {
  const parents = new Map<string, string[]>();
  const equivalents = new Map<string, Set<string>>();
  const link = (a: string, b: string): void => {
    (equivalents.get(a) ?? equivalents.set(a, new Set()).get(a)!).add(b);
    (equivalents.get(b) ?? equivalents.set(b, new Set()).get(b)!).add(a);
  };
  for (const [t, s] of Object.entries(map)) {
    const exists = (x: string): boolean => x !== t && Object.hasOwn(map, x);
    if (keep(t, fields.parent)) parents.set(t, relationOf(s, fields.parent).filter(exists));
    if (keep(t, fields.equivalent)) for (const e of relationOf(s, fields.equivalent).filter(exists)) link(t, e);
  }
  // A cycle is a cycle of the equivalence CLASSES: types that are equivalent are one node, so `A below B below C` with `C` equivalent to `A` is
  // a ring of two nodes. A type below its own equivalent is one node with a link to itself, redundant and no cycle, so a link inside a class
  // is no link.
  const classes = classIndex(map, equivalents);
  const classParents = new Map<string, Set<string>>();
  for (const [t, ps] of parents) {
    const from = classes.get(t) ?? t;
    for (const p of ps) {
      const to = classes.get(p) ?? p;
      if (to !== from) (classParents.get(from) ?? classParents.set(from, new Set()).get(from)!).add(to);
    }
  }
  const onCycle = new Set<string>();
  for (const t of Object.keys(map)) if (reachedByClass(classParents, classes.get(t) ?? t).has(classes.get(t) ?? t)) onCycle.add(t);
  return { map, parents, equivalents, onCycle, classes, classParents, memo: { classOf: new Map(), ancestors: new Map(), conflicts: new Map() } };
}

/** The name of each type's equivalence class (its smallest member), for the types the map holds. */
function classIndex(map: Defs, equivalents: ReadonlyMap<string, ReadonlySet<string>>): Map<string, string> {
  const out = new Map<string, string>();
  for (const t of Object.keys(map)) {
    if (out.has(t)) continue;
    const members = new Set([t]);
    const stack = [t];
    while (stack.length > 0) for (const e of equivalents.get(stack.pop()!) ?? []) if (!members.has(e)) { members.add(e); stack.push(e); }
    const name = sorted(members)[0]!;
    for (const m of members) out.set(m, name);
  }
  return out;
}

/** Every class the parent links lead to from class `c`, the links of a cycle walked too (each class once). */
function reachedByClass(classParents: ReadonlyMap<string, ReadonlySet<string>>, c: string): Set<string> {
  const out = new Set<string>();
  const stack = [...(classParents.get(c) ?? [])];
  while (stack.length > 0) {
    const n = stack.pop()!;
    if (out.has(n)) continue;
    out.add(n);
    stack.push(...(classParents.get(n) ?? []));
  }
  return out;
}

/** Whether `a` and `b` are on one ring: each is reached by the other's class, or they are one class on a ring. */
function onOneRing(g: KindGraph, a: string, b: string): boolean {
  const ca = g.classes.get(a) ?? a, cb = g.classes.get(b) ?? b;
  return ca === cb || (reachedByClass(g.classParents, ca).has(cb) && reachedByClass(g.classParents, cb).has(ca));
}

/** `t` and every type equivalent to it, transitively. */
export function classOf(g: KindGraph, t: string): ReadonlySet<string> {
  const held = g.memo.classOf.get(t);
  if (held) return held;
  const out = new Set([t]);
  const stack = [t];
  while (stack.length > 0) for (const e of g.equivalents.get(stack.pop()!) ?? []) if (!out.has(e)) { out.add(e); stack.push(e); }
  g.memo.classOf.set(t, out);
  return out;
}

/** Every ancestor of `t` (the parents of its class, their classes, and so on), never `t`'s own class; a type on a cycle ends the walk. */
export function ancestorsIn(g: KindGraph, t: string): ReadonlySet<string> {
  const held = g.memo.ancestors.get(t);
  if (held) return held;
  const own = classOf(g, t);
  const out = new Set<string>();
  const stack = [...own];
  const walked = new Set<string>();
  while (stack.length > 0) {
    const n = stack.pop()!;
    if (walked.has(n)) continue;
    walked.add(n);
    if (g.onCycle.has(n)) continue;
    for (const p of g.parents.get(n) ?? []) for (const c of classOf(g, p)) if (!out.has(c) && !own.has(c)) { out.add(c); stack.push(c); }
  }
  g.memo.ancestors.set(t, out);
  return out;
}

/** Every name of the map `t` is an ancestor of (never one of `t`'s own class): what the subtypes, or the sub-labels, of `t` are. */
export function subsOf(g: KindGraph, t: string): string[] {
  const own = classOf(g, t);
  return Object.keys(g.map).filter(x => !own.has(x) && ancestorsIn(g, x).has(t));
}

/** Every name on a cycle of `g`, sorted, each with the other names of its ring, sorted. */
export function cycleRings(g: KindGraph): Array<{ readonly member: string; readonly ring: readonly string[] }> {
  return sorted(g.onCycle).map(member => ({ member, ring: sorted([...g.onCycle].filter(o => o !== member && onOneRing(g, o, member))) }));
}

const propertyOf = (schema: unknown, p: string): Record<string, unknown> | undefined => {
  const props = objectOf(objectOf(schema)['propertySchemas']);
  return Object.hasOwn(props, p) ? objectOf(props[p]) : undefined;
};
const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** How a declarer says a property, in the words of the reason it disagrees for. */
function saidBy(reason: TypeRelationReason, ps: Record<string, unknown>): string {
  switch (reason) {
    case 'redefined-type': return `as ${String(ps['type'])}`;
    case 'redefined-carries': return `carrying ${JSON.stringify(ps['carries'])}`;
    default: return `with enum ${JSON.stringify(ps['enum'])}`;
  }
}

/** How many declarers make a pair to compare; an enum shared by more than a pair can be empty though every pair of them meets. */
const A_PAIR = 2;

/** One property two declarers say two ways: the property, why, and the two declarers in the order of the type's chain. */
interface PropertyConflict {
  readonly property: string;
  readonly reason: TypeRelationReason;
  readonly first: string;
  readonly later: string;
  /** The conflict as it is wherever it is read from, so a subtype does not name again what an ancestor already holds. */
  readonly key: string;
  /** For an enum with no value in common across more than two declarers: all of them, in the chain's order. */
  readonly among?: readonly string[];
}

/** The reason two declarers' definitions of one property disagree, or `undefined`. `x` is the type the chain is of, or below it, as `below` says. */
function disagreement(g: KindGraph, t: string, p: string, x: string, y: string): TypeRelationReason | undefined {
  const a = propertyOf(g.map[x], p)!, b = propertyOf(g.map[y], p)!;
  if (a['type'] !== undefined && b['type'] !== undefined && a['type'] !== b['type']) return 'redefined-type';
  if (a['carries'] !== undefined && b['carries'] !== undefined && !sameJson(a['carries'], b['carries'])) return 'redefined-carries';
  const ea = Array.isArray(a['enum']) ? a['enum'] as unknown[] : undefined, eb = Array.isArray(b['enum']) ? b['enum'] as unknown[] : undefined;
  if (!ea || !eb) return undefined;
  if (!ea.some(v => eb.includes(v))) return 'enum-empty';
  const below = (lower: string, upper: string): boolean => lower === t || ancestorsIn(g, lower).has(upper);
  const widens = (lowerEnum: unknown[], upperEnum: unknown[]): boolean => lowerEnum.some(v => !upperEnum.includes(v));
  if (below(x, y) && widens(ea, eb)) return 'enum-widens';
  return !below(x, y) && below(y, x) && widens(eb, ea) ? 'enum-widens' : undefined;
}

/**
 * The property conflicts of one type's effective schema: the type, then each ancestor and equivalent sorted; for each property EVERY pair of
 * its declarers is compared (a conflict between the second and the third parent is a conflict, and so is one between two parents when the
 * type declares the property itself), and an enum that no value satisfies across all of its declarers, though each pair shares one, is refused
 * as well. Patterns are a conjunction (every declarer's must match), so they conflict with nothing. A widening is a conflict only of a type
 * below another (or of the type itself): two unrelated parents' enums are intersected, and that is no widening. Made once per type and graph.
 */
function propertyConflicts(g: KindGraph, t: string): readonly PropertyConflict[] {
  const held = g.memo.conflicts.get(t);
  if (held) return held;
  const chain = [t, ...sorted(new Set([...ancestorsIn(g, t), ...classOf(g, t)].filter(x => x !== t)))];
  const declarers = new Map<string, string[]>();
  for (const owner of chain) {
    for (const p of Object.keys(objectOf(objectOf(g.map[owner])['propertySchemas']))) (declarers.get(p) ?? declarers.set(p, []).get(p)!).push(owner);
  }
  const out: PropertyConflict[] = [];
  const add = (property: string, reason: TypeRelationReason, first: string, later: string, among?: readonly string[]): void => {
    out.push({ property, reason, first, later, key: `${property}\u0000${reason}\u0000${sorted(among ?? [first, later]).join('\u0000')}`, ...(among ? { among } : {}) });
  };
  for (const [p, owners] of declarers) {
    if (owners.length < A_PAIR) continue;
    let emptyPair = false;
    for (let i = 0; i < owners.length; i++) {
      for (let j = i + 1; j < owners.length; j++) {
        const reason = disagreement(g, t, p, owners[i]!, owners[j]!);
        if (reason) add(p, reason, owners[i]!, owners[j]!);
        if (reason === 'enum-empty') emptyPair = true;
      }
    }
    // Each pair of three enums may share a value while no value is in all three: the fold would intersect them to nothing, which the validator skips.
    const enums = owners.filter(o => Array.isArray(propertyOf(g.map[o], p)?.['enum']));
    if (!emptyPair && enums.length > A_PAIR) {
      let left = (propertyOf(g.map[enums[0]!], p)!['enum'] as unknown[]);
      for (const o of enums.slice(1)) {
        left = left.filter(v => (propertyOf(g.map[o], p)!['enum'] as unknown[]).includes(v));
        if (left.length === 0) { add(p, 'enum-empty', enums[0]!, o, enums); break; }
      }
    }
  }
  g.memo.conflicts.set(t, out);
  return out;
}

/** The refusals of the relation fields as written: on an edge type, while RDF is off, a type naming itself, a target the kind does not hold. */
function fieldShapeIssues(maps: Record<string, unknown>, rdfEnabled: boolean): TypeRelationIssue[] {
  const issues: TypeRelationIssue[] = [];
  for (const [kind, defs] of Object.entries(maps)) {
    for (const [type, schema] of Object.entries(objectOf(defs))) {
      if (typeof objectOf(schema)['$ref'] === 'string') continue;
      const where = `${kind} ${q(type)}`;
      for (const field of RDF_TYPE_RELATION_FIELDS) {
        const targets = relationOf(schema, field);
        if (targets.length === 0) continue;
        if (!RELATION_KINDS.includes(kind)) {
          issues.push({ kind, type, field, reason: 'edge-scoped',
            message: `${where} declares ${field}: an edge label's hierarchy is not declared this way, only an entity, fact or chrono type's` });
          continue;
        }
        if (!rdfEnabled) {
          issues.push({ kind, type, field, reason: 'rdf-off',
            message: `${where} declares ${field} ${quoteAll(targets)} while the space has RDF off: a type relation is an RDF declaration, so switch RDF on first or remove it` });
          continue;
        }
        for (const t of sorted(targets)) {
          if (t === type) {
            issues.push({ kind, type, field, reason: 'self', name: t, message: `${where} declares ${field} ${q(t)}, itself: remove it` });
          } else if (!Object.hasOwn(objectOf(defs), t)) {
            const other = RELATION_KINDS.find(k => k !== kind && Object.hasOwn(objectOf(maps[k]), t));
            issues.push(other
              ? { kind, type, field, reason: 'other-kind', name: t,
                message: `${where} declares ${field} ${q(t)}, which is a ${other} type, not a ${kind} type: a relation joins types of one kind` }
              : { kind, type, field, reason: 'missing', name: t, message: `${where} declares ${field} ${q(t)}, which this space has no ${kind} type of` });
          }
        }
      }
    }
  }
  return issues;
}

/** Every type on a cycle of `g`'s parent field, each named with the ring it is on. */
function cycleIssues(kind: string, g: KindGraph, fields: HierarchyFields = TYPE_HIERARCHY): TypeRelationIssue[] {
  return cycleRings(g).map(({ member: t, ring }): TypeRelationIssue => ({ kind, type: t, field: fields.parent, reason: 'cycle', name: ring[0],
    message: `${kind} ${q(t)} is on a ${fields.parent} cycle with ${quoteAll(ring)}: types that are each other's subtypes are one type, so declare ${fields.equivalent} instead` }));
}

/** The disjointness the hierarchy contradicts: with an equivalent, with an ancestor or subtype, or beside a type below both. */
function disjointnessIssues(kind: string, g: KindGraph, flagged: ReadonlySet<string>): TypeRelationIssue[] {
  const issues: TypeRelationIssue[] = [];
  const map = g.map;
  const where = (t: string): string => `${kind} ${q(t)}`;
  const below = (t: string): Set<string> => new Set(Object.keys(map).filter(x => classOf(g, x).has(t) || ancestorsIn(g, x).has(t)));
  for (const [t, schema] of Object.entries(map)) {
    if (flagged.has(relationPlace({ kind, type: t, field: 'disjointWith' }))) continue;
    for (const d of sorted(relationOf(schema, 'disjointWith').filter(x => x !== t && Object.hasOwn(map, x)))) {
      if (classOf(g, t).has(d)) {
        issues.push({ kind, type: t, field: 'disjointWith', reason: 'disjoint-with-equivalent', name: d,
          message: `${where(t)} declares disjointWith ${q(d)}, which it is equivalent to: a type cannot share no member with itself` });
      } else if (ancestorsIn(g, t).has(d) || ancestorsIn(g, d).has(t)) {
        const [sub, sup] = ancestorsIn(g, t).has(d) ? [t, d] : [d, t];
        issues.push({ kind, type: t, field: 'disjointWith', reason: 'disjoint-with-related', name: d,
          message: `${where(t)} declares disjointWith ${q(d)}, but ${q(sub)} is a subtype of ${q(sup)}: every ${q(sub)} is a ${q(sup)}, so the two cannot be disjoint` });
      } else {
        const theirs = below(d);
        const shared = [...below(t)].filter(x => theirs.has(x));
        if (shared.length > 0) {
          issues.push({ kind, type: t, field: 'disjointWith', reason: 'shared-subtype', name: d,
            message: `${where(t)} declares disjointWith ${q(d)}, but ${quoteAll(shared)} ${shared.length === 1 ? 'is a subtype' : 'are subtypes'} of both: disjoint types share no member` });
        }
      }
    }
  }
  return issues;
}

/** The properties the hierarchy gives two meanings, named where the conflict begins (see {@link typeRelationIssues}). */
function propertyConflictIssues(kind: string, g: KindGraph): TypeRelationIssue[] {
  const issues: TypeRelationIssue[] = [];
  const map = g.map;
  const where = (t: string): string => `${kind} ${q(t)}`;
  for (const t of sorted(Object.keys(map))) {
    const heldAbove = new Set([...ancestorsIn(g, t)].flatMap(a => propertyConflicts(g, a).map(c => c.key)));
    for (const { property: p, reason, first: at, later: owner, key, among } of propertyConflicts(g, t)) {
      // Named where the conflict begins: at the type that is one of the two declarers, or, being neither, where no ancestor already holds it.
      const involved = at === t || owner === t;
      if (!involved && heldAbove.has(key)) continue;
      const said = (o: string): string => saidBy(reason, propertyOf(map[o], p)!);
      if (among) {
        issues.push({ kind, type: t, field: `propertySchemas.${p}`, reason, name: owner,
          message: `${where(t)} gives property ${q(p)} enums with no value in common: ${among.map(o => `${q(o)} ${said(o)}`).join(', ')}: every value would be refused, so declare them so that one value is in all of them` });
      } else if (involved) {
        const other = at === t ? owner : at;
        issues.push({ kind, type: t, field: `propertySchemas.${p}`, reason, name: other,
          message: `${where(t)} declares property ${q(p)} ${said(t)}, and ${q(other)}, which it inherits, declares it ${said(other)}: a subtype may narrow a property, never redefine it` });
      } else {
        issues.push({ kind, type: t, field: `propertySchemas.${p}`, reason: 'parents-disagree', name: at,
          message: `${where(t)} inherits property ${q(p)} ${said(at)} from ${q(at)} and ${said(owner)} from ${q(owner)}: declare it one way in both` });
      }
    }
  }
  return issues;
}

/**
 * Every contradiction of the type relations in `typeSchemas` (every kind; a caller resolves each `$ref` first, or it declares nothing), with
 * RDF `rdfEnabled`. Decided from the map alone and free of key order: every type on a cycle is named, and a property conflict is named at
 * the type that declares the property or, declaring none, at the type whose parents first disagree. The save doors refuse what it finds
 * (`typeSchemasRefusal`), the arrival reader drops what a layer holds alone ({@link withoutContradictoryRelations}), and {@link typeClosure}
 * ignores and names whatever reaches an effective meta.
 */
export function typeRelationIssues(typeSchemas: Readonly<Record<string, unknown>> | undefined, rdfEnabled: boolean): TypeRelationIssue[] {
  const maps = objectOf(typeSchemas);
  const issues = fieldShapeIssues(maps, rdfEnabled);
  const flagged = new Set(issues.map(relationPlace));
  for (const kind of RELATION_KINDS) {
    const g = kindGraph(objectOf(maps[kind]), (type, field) => !flagged.has(relationPlace({ kind, type, field })));
    issues.push(...cycleIssues(kind, g), ...disjointnessIssues(kind, g, flagged), ...propertyConflictIssues(kind, g));
  }
  return issues;
}

/**
 * `typeSchemas` with every relation field an issue `admit`s removed, until {@link typeRelationIssues} finds none it admits, and each field
 * removed, named. A property conflict takes the `subTypeOf` and `equivalentTo` of the type it is named at, so the type stands with its own
 * properties. Bounded: each round removes at least one of the relation fields the map holds.
 */
function withoutRelations(
  typeSchemas: Readonly<Record<string, unknown>> | undefined, rdfEnabled: boolean, admit: (issue: TypeRelationIssue) => boolean,
): { typeSchemas: Record<string, unknown>; dropped: string[] } {
  let maps: Record<string, unknown> = { ...objectOf(typeSchemas) };
  const dropped = new Set<string>();
  for (;;) {
    const fresh: Array<{ kind: string; type: string; field: string }> = [];
    const note = (at: { kind: string; type: string; field: string }): void => {
      if (dropped.has(relationPlace(at))) return;
      dropped.add(relationPlace(at));
      fresh.push(at);
    };
    for (const issue of typeRelationIssues(maps, rdfEnabled)) {
      if (!admit(issue)) continue;
      // A type on a ring through an equivalence may hold no `subTypeOf` itself (it is on the ring by its class): nothing of it to drop.
      if ((RDF_TYPE_RELATION_FIELDS as readonly string[]).includes(issue.field)) {
        if (relationOf(objectOf(maps[issue.kind])[issue.type], issue.field).length > 0) note(issue);
        continue;
      }
      for (const field of ['subTypeOf', 'equivalentTo']) {
        if (relationOf(objectOf(maps[issue.kind])[issue.type], field).length > 0) note({ kind: issue.kind, type: issue.type, field });
      }
    }
    if (fresh.length === 0) break;
    const next: Record<string, unknown> = { ...maps };
    for (const { kind, type, field } of fresh) {
      const defs: Record<string, unknown> = { ...objectOf(next[kind]) };
      const def: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(objectOf(defs[type]))) if (k !== field) def[k] = v;
      defs[type] = def;
      next[kind] = defs;
    }
    maps = next;
  }
  return { typeSchemas: maps, dropped: sorted(dropped) };
}

/**
 * `typeSchemas` without the relation fields a LAYER contradicts alone, for the arrival reader before its strict parse, and their names:
 * every reason but a missing or other-kind target and RDF off, which a layer cannot judge (the target may come with another layer or the
 * own definitions, and the switch is the space's). Judged with RDF on, so the switch of the space it lands in decides nothing here.
 */
export function withoutContradictoryRelations(typeSchemas: Readonly<Record<string, unknown>> | undefined): { typeSchemas: Record<string, unknown>; dropped: string[] } {
  return withoutRelations(typeSchemas, true, issue => !NOT_A_LAYERS_TO_JUDGE.has(issue.reason));
}

/** What the type relations of one meta read as. Every list is sorted, so no answer depends on key order. */
export interface TypeClosure {
  /** Every ancestor of `t` (through equivalents too); `[]` for a type with none, or one the space does not declare. */
  ancestorsOf(kind: string, t: string): readonly string[];
  /** Every type `t` is an ancestor of. */
  subtypesOf(kind: string, t: string): readonly string[];
  /** The types `t` itself declares `subTypeOf`: its direct parents, which the closure's ancestors are made of. */
  parentsOf(kind: string, t: string): readonly string[];
  /** The types that declare `subTypeOf` `t`: its direct children. */
  childrenOf(kind: string, t: string): readonly string[];
  /** Every type equivalent to `t`, declared on either side. */
  equivalentsOf(kind: string, t: string): readonly string[];
  /** What "a `t`" selects: `t`, its equivalents and every subtype of either; `[t]` for a type the space does not declare. */
  readingOf(kind: string, t: string): readonly string[];
  /** Whether a declared disjointness holds between `a` and `b` (either side, through equivalents and ancestors). */
  disjoint(kind: string, a: string, b: string): boolean;
  /** The types `t` is declared disjoint with on either side (`t` declares it, or it declares `t`): direct links, never through the closure. */
  disjointsOf(kind: string, t: string): readonly string[];
  /** Each relation the closure ignores, as `kind:Type.field`: what {@link typeRelationIssues} flags in this meta. */
  readonly ignored: readonly string[];
  /** How many answers the closure holds. Only a declared type is ever held, so it is bounded by the schema, never by what a caller asks. */
  memoSize(): number;
}

const NONE: readonly string[] = Object.freeze([]);

/**
 * The type closure of `typeSchemas` (refs resolved) with RDF `rdfEnabled`. TOLERANT: a relation the table flags (a cycle two layers made
 * together, a missing target, RDF off) is ignored and named, never thrown, and comes back to life when what it lacked arrives.
 */
export function typeClosure(typeSchemas: Readonly<Record<string, unknown>> | undefined, rdfEnabled: boolean): TypeClosure {
  const kept = withoutRelations(typeSchemas, rdfEnabled, () => true);
  const graphs = new Map(RELATION_KINDS.map(k => [k, kindGraph(objectOf(kept.typeSchemas[k]), () => true)]));
  const memo = new Map<string, readonly string[]>();
  const cached = (key: string, make: () => Iterable<string>): readonly string[] => {
    const held = memo.get(key);
    if (held) return held;
    const out = Object.freeze(sorted(make()));
    memo.set(key, out);
    return out;
  };
  /** The graph of `kind` when it declares `t`: an answer for a type it does not declare is made and held by no one. */
  const known = (kind: string, t: string): KindGraph | undefined => {
    const g = graphs.get(kind);
    return g && Object.hasOwn(g.map, t) ? g : undefined;
  };
  const childrenIndex = new Map<string, ReadonlyMap<string, readonly string[]>>();
  const childrenOfKind = (kind: string, g: KindGraph): ReadonlyMap<string, readonly string[]> => {
    const held = childrenIndex.get(kind);
    if (held) return held;
    const byParent = new Map<string, string[]>();
    for (const [child, ps] of g.parents) for (const p of ps) (byParent.get(p) ?? byParent.set(p, []).get(p)!).push(child);
    const out = new Map([...byParent].map(([p, cs]) => [p, Object.freeze(sorted(cs))] as const));
    childrenIndex.set(kind, out);
    return out;
  };
  const ancestorsOf = (kind: string, t: string): readonly string[] => {
    const g = known(kind, t);
    return g ? cached(`a\u0000${kind}\u0000${t}`, () => ancestorsIn(g, t)) : NONE;
  };
  const equivalentsOf = (kind: string, t: string): readonly string[] => {
    const g = known(kind, t);
    return g ? cached(`e\u0000${kind}\u0000${t}`, () => [...classOf(g, t)].filter(x => x !== t)) : NONE;
  };
  const subtypesOf = (kind: string, t: string): readonly string[] => {
    const g = known(kind, t);
    return g ? cached(`s\u0000${kind}\u0000${t}`, () => subsOf(g, t)) : NONE;
  };
  const parentsOf = (kind: string, t: string): readonly string[] => {
    const g = known(kind, t);
    return g ? cached(`p\u0000${kind}\u0000${t}`, () => g.parents.get(t) ?? []) : NONE;
  };
  const childrenOf = (kind: string, t: string): readonly string[] => {
    const g = known(kind, t);
    return g ? cached(`c\u0000${kind}\u0000${t}`, () => childrenOfKind(kind, g).get(t) ?? []) : NONE;
  };
  const readingOf = (kind: string, t: string): readonly string[] => {
    if (!known(kind, t)) return Object.freeze([t]);
    return cached(`r\u0000${kind}\u0000${t}`, () => {
      const out = new Set([t, ...equivalentsOf(kind, t)]);
      for (const x of [...out]) for (const s of subtypesOf(kind, x)) out.add(s);
      return out;
    });
  };
  const disjoint = (kind: string, a: string, b: string): boolean => {
    const g = known(kind, a);
    if (!g || !known(kind, b)) return false;
    const as = new Set([...classOf(g, a), ...ancestorsIn(g, a)]), bs = new Set([...classOf(g, b), ...ancestorsIn(g, b)]);
    const declares = (xs: Set<string>, ys: Set<string>): boolean => [...xs].some(x => relationOf(g.map[x], 'disjointWith').some(d => ys.has(d)));
    return declares(as, bs) || declares(bs, as);
  };
  const disjointsOf = (kind: string, t: string): readonly string[] => {
    const g = known(kind, t);
    return g ? cached(`d\u0000${kind}\u0000${t}`, () => Object.keys(g.map).filter(x => x !== t
      && (relationOf(g.map[t], 'disjointWith').includes(x) || relationOf(g.map[x], 'disjointWith').includes(t)))) : NONE;
  };
  return {
    ancestorsOf, subtypesOf, parentsOf, childrenOf, equivalentsOf, readingOf, disjoint, disjointsOf, ignored: Object.freeze(kept.dropped), memoSize: () => memo.size,
  };
}

/**
 * The entity ancestors of a type of `typeSchemas` (the space's type closure, RDF `rdfEnabled`): what a sub-label's endpoint is read against its
 * parent's endpoints (`endpoints-outside-parent`, Q-778). The closure is made on the first ask, since only a sub-label under a parent with
 * endpoints asks; without type schemas there is none to make and every type has no ancestors. THE one getter: the save doors, the readings
 * memo and the RDF reader each ask it, so none can read a type's ancestors from another closure.
 */
export function entityAncestorsIn(typeSchemas: Readonly<Record<string, unknown>> | undefined, rdfEnabled: boolean): (type: string) => readonly string[] {
  if (typeSchemas === undefined) return () => NONE;
  let closure: TypeClosure | undefined;
  return (type) => (closure ??= typeClosure(typeSchemas, rdfEnabled)).ancestorsOf('entity', type);
}

// ── The effective schema of a type (Q-772): its own definition and every ancestor's and equivalent's, as a conjunction ────────────────────

/** What each folded type took from another, by the folded object: see {@link inheritedFromOf}. */
const INHERITED = new WeakMap<object, Readonly<Record<string, string>>>();

/**
 * Where each inherited constraint of a folded type came from, by place: `<property>` for a property the type does not declare itself,
 * `<property>.<field>` for a field of a property it declares (`legs.required`), `namingPattern`. `undefined` for a type that inherits
 * nothing (it is handed back as its own object). A refusal names the ancestor from it ("required by Animal").
 */
export function inheritedFromOf(schema: unknown): Readonly<Record<string, string>> | undefined {
  return typeof schema === 'object' && schema !== null ? INHERITED.get(schema) : undefined;
}

/** The patterns of a folded property beyond the one it carries as `pattern`: a pattern is a conjunction, every declarer's must match. */
const ALSO_PATTERNS = new WeakMap<object, readonly string[]>();

/**
 * The patterns a folded property schema must ALSO match, beside its own `pattern` (the nearest declarer's): those of the other ancestors and
 * equivalents that declare one, nearest first. `[]` for a property with one pattern or none, and for anything not made by the fold.
 */
export function alsoPatternsOf(propertySchema: unknown): readonly string[] {
  return typeof propertySchema === 'object' && propertySchema !== null ? ALSO_PATTERNS.get(propertySchema) ?? [] : [];
}

/** The property fields a fold combines: each other field is the nearest declarer's. */
const COMBINED = new Set(['required', 'enum', 'minimum', 'maximum', 'pattern']);
/** The property fields a fold never takes: what a property says about itself to readers and to the storage's history, not what a record must meet. */
const NOT_INHERITED = new Set(['description', 'renamedFrom']);

/**
 * The types `t` inherits from (`others`: its ancestors and equivalents), nearest first: a breadth-first walk over the `subTypeOf` and
 * `equivalentTo` links (an equivalent read both ways), one level at a time, each level sorted, so no answer depends on key order.
 */
function nearestFirst(map: Defs, t: string, others: ReadonlySet<string>): string[] {
  const out: string[] = [];
  const seen = new Set([t]);
  let level = [t];
  while (level.length > 0) {
    const next = new Set<string>();
    for (const x of level) {
      const linked = [...relationOf(map[x], 'subTypeOf'), ...relationOf(map[x], 'equivalentTo'),
        ...[...others].filter(o => relationOf(map[o], 'equivalentTo').includes(x))];
      for (const y of linked) if (others.has(y) && !seen.has(y)) next.add(y);
    }
    level = sorted(next);
    for (const y of level) { seen.add(y); out.push(y); }
  }
  // A member the links do not reach (none does, the closure is made of them) still folds, last and in order.
  return [...out, ...sorted([...others].filter(o => !seen.has(o)))];
}

/**
 * The types `type` of `kind` inherits from (its ancestors and equivalents in `closure`), nearest first, in the order the fold of
 * {@link effectiveTypeSchemas} reads them. Every reader that asks "the nearest that declares it" (a property's address, bundle-277 H2) takes this
 * order, so no reader keeps a second walk that could name another declarer than the fold.
 */
export function inheritanceOrder(typeSchemas: Readonly<Record<string, unknown>> | undefined, closure: TypeClosure, kind: string, type: string): string[] {
  const others = new Set([...closure.ancestorsOf(kind, type), ...closure.equivalentsOf(kind, type)]);
  others.delete(type);
  return others.size === 0 ? [] : nearestFirst(objectOf(typeSchemas?.[kind]), type, others);
}

/** The properties of a folded type, where each constraint came from, and every declarer's pattern per property (the type's own first). */
interface FoldedProperties {
  readonly props: Map<string, Record<string, unknown>>;
  readonly from: Map<string, string>;
  readonly patterns: Map<string, string[]>;
}

/** The property half of the fold: see {@link effectiveTypeSchemas}. Keyed by Maps, since a property name is a peer's. */
function foldProperties(own: Record<string, unknown>, chain: ReadonlyArray<readonly [string, Record<string, unknown>]>): FoldedProperties {
  const from = new Map<string, string>();
  const props = new Map<string, Record<string, unknown>>();
  const ownProps = objectOf(own['propertySchemas']);
  const patterns = new Map<string, string[]>();
  const patternOf = (p: string, ps: Record<string, unknown>): void => {
    if (typeof ps['pattern'] !== 'string') return;
    const found = patterns.get(p) ?? patterns.set(p, []).get(p)!;
    if (!found.includes(ps['pattern'])) found.push(ps['pattern']);
  };
  const fromFirst = (place: string, owner: string): void => { if (!from.has(place)) from.set(place, owner); };
  for (const [p, ps] of Object.entries(ownProps)) { props.set(p, { ...objectOf(ps) }); patternOf(p, objectOf(ps)); }
  for (const [owner, schema] of chain) {
    for (const [p, raw] of Object.entries(objectOf(schema['propertySchemas']))) {
      const ps = objectOf(raw);
      const held = props.get(p);
      patternOf(p, ps);
      if (held === undefined) {
        const constraints: Record<string, unknown> = {};
        for (const [field, v] of Object.entries(ps)) if (!NOT_INHERITED.has(field)) constraints[field] = v;
        props.set(p, constraints);
        fromFirst(p, owner);
        // A requirement is recorded by the type that makes it, whichever of the type's own properties or inherited ones it sits on.
        if (ps['required'] === true) fromFirst(`${p}.required`, owner);
        continue;
      }
      // What the type took from `owner`, named per constraint: the type that contributed it, not the first declarer of the property.
      // `required` is named for an inherited property too, since a row "required by" names it.
      const took = (field: string): void => { if (Object.hasOwn(ownProps, p) || field === 'required') fromFirst(`${p}.${field}`, owner); };
      if (ps['required'] === true && held['required'] !== true) { held['required'] = true; took('required'); }
      if (typeof ps['pattern'] === 'string' && typeof held['pattern'] !== 'string') { held['pattern'] = ps['pattern']; took('pattern'); }
      if (Array.isArray(ps['enum'])) {
        const theirs = ps['enum'] as unknown[];
        const before = Array.isArray(held['enum']) ? held['enum'] as unknown[] : undefined;
        const narrowed = before === undefined ? [...theirs] : before.filter(v => theirs.includes(v));
        if (before === undefined || narrowed.length < before.length) { held['enum'] = narrowed; took('enum'); }
      }
      if (typeof ps['minimum'] === 'number' && !(typeof held['minimum'] === 'number' && held['minimum'] >= ps['minimum'])) { held['minimum'] = ps['minimum']; took('minimum'); }
      if (typeof ps['maximum'] === 'number' && !(typeof held['maximum'] === 'number' && held['maximum'] <= ps['maximum'])) { held['maximum'] = ps['maximum']; took('maximum'); }
      for (const [field, v] of Object.entries(ps)) {
        if (COMBINED.has(field) || NOT_INHERITED.has(field) || held[field] !== undefined) continue;
        held[field] = v;
        took(field);
      }
    }
  }
  return { props, from, patterns };
}

/** The rules of a folded type: its own, and each ancestor's under `<owner>.<rule>`. */
function foldRules(own: Record<string, unknown>, chain: ReadonlyArray<readonly [string, Record<string, unknown>]>): Record<string, unknown> {
  const rules: Record<string, unknown> = { ...objectOf(own['rules']) };
  for (const [owner, schema] of chain) {
    // Under `<owner>.<rule>`: a rule name holds no dot (`RULE_NAME_PATTERN`), so an inherited rule never meets an own one.
    for (const [name, r] of Object.entries(objectOf(schema['rules']))) rules[`${owner}.${name}`] ??= r;
  }
  return rules;
}

/** `own` folded with `chain` (nearest first): see {@link effectiveTypeSchemas}. */
function folded(own: Record<string, unknown>, chain: ReadonlyArray<readonly [string, Record<string, unknown>]>): Record<string, unknown> {
  const { props, from, patterns } = foldProperties(own, chain);
  const out: Record<string, unknown> = { ...own };
  if (props.size > 0) out['propertySchemas'] = Object.fromEntries(props);
  for (const [p, found] of patterns) { const folded_ = props.get(p); if (found.length > 1 && folded_) ALSO_PATTERNS.set(folded_, Object.freeze(found.slice(1))); }
  const rules = foldRules(own, chain);
  if (Object.keys(rules).length > 0) out['rules'] = rules;
  if (typeof own['namingPattern'] !== 'string') {
    const named = chain.find(([, s]) => typeof s['namingPattern'] === 'string');
    if (named) { out['namingPattern'] = named[1]['namingPattern']; from.set('namingPattern', named[0]); }
  }
  INHERITED.set(out, Object.freeze(Object.fromEntries(from)));
  return out;
}

/**
 * The type schemas of a space as its records are held to them (Q-772): under each entity, fact and chrono type that has ancestors or
 * equivalents in {@link typeClosure} (refs resolved, RDF `rdfEnabled`), its own definition folded with theirs, nearest first, as a
 * conjunction:
 * - `propertySchemas`: every property of every one of them; `required` united, `enum` intersected, `minimum` and `maximum` tightened,
 *   `pattern` a conjunction (the nearest declarer's is `pattern`, the others are {@link alsoPatternsOf}), every other field (`type`,
 *   `default`, `mergeFn`, `iri`, `carries`) the nearest declarer's. Never taken: a property's `description` and `renamedFrom`, what it says of
 *   itself and of the storage's history. Declarers that disagree where no fold can be right (a type, a unit, an enum nothing satisfies) are
 *   refused at save ({@link typeRelationIssues}) and fold nothing, so the effective schema holds no empty enum;
 * - `rules`: its own, and each one's under `<Type>.<rule>`;
 * - `namingPattern`: its own, else the nearest declarer's.
 *
 * Not inherited, as OWL subclassing constrains membership only: `retention`, `whenDuePasses`, `suppressEmbeddings`, `description`, the type's
 * `iri` and `renamedFrom` (its storage and presentation policy). An ancestor's own schema is unchanged by its subtypes. What each folded type
 * took from where is {@link inheritedFromOf}.
 *
 * Pure and in memory. A relation the closure ignores (a cycle, a missing target, RDF off) folds nothing, so a space with RDF off, or with no
 * relation, gets `typeSchemas` itself back; a type with nothing to inherit keeps its own object.
 */
export function effectiveTypeSchemas<T extends Readonly<Record<string, unknown>> | undefined>(typeSchemas: T, rdfEnabled: boolean): T {
  if (!rdfEnabled || typeSchemas === undefined) return typeSchemas;
  const closure = typeClosure(typeSchemas, rdfEnabled);
  let out: Record<string, unknown> | undefined;
  for (const kind of RELATION_KINDS) {
    const map = objectOf(typeSchemas[kind]);
    let kindOut: Record<string, unknown> | undefined;
    for (const [t, schema] of Object.entries(map)) {
      const others = new Set([...closure.ancestorsOf(kind, t), ...closure.equivalentsOf(kind, t)]);
      if (others.size === 0 || typeof objectOf(schema)['_unresolvedRef'] === 'string') continue;
      const chain = nearestFirst(map, t, others).map(o => [o, objectOf(map[o])] as const);
      kindOut ??= { ...map };
      // An ancestor whose `$ref` does not resolve says nothing a record could be held to, and is never skipped: the type is an unresolved one
      // itself, as the ancestor is, naming the ancestor, so no record of it is judged by its own schema alone.
      const broken = chain.find(([, s]) => typeof s['_unresolvedRef'] === 'string');
      if (broken) {
        const unresolved = { ...objectOf(schema), _unresolvedRef: broken[1]['_unresolvedRef'] };
        INHERITED.set(unresolved, Object.freeze({ _unresolvedRef: broken[0] }));
        kindOut[t] = unresolved;
        continue;
      }
      kindOut[t] = folded(objectOf(schema), chain);
    }
    if (kindOut) (out ??= { ...typeSchemas })[kind] = kindOut;
  }
  return (out ?? typeSchemas) as T;
}
