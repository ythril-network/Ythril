/**
 * What an edge label READS as, from the declarations its schema makes (`inverseOf`, `symmetric`, `transitive`, Q-765), and which of those
 * declarations contradict themselves or each other.
 *
 * ## What it prevents
 *
 * A label must read one way. An inverse name that is also a label, a name two labels claim, an inverse that is also symmetric: each makes a
 * label mean two things, and every traversal and edge write that reads the label would pick one by accident (key order, the first one
 * read). One table, {@link labelDeclarationIssues}, decides the contradictions; the save doors refuse what it finds, the arrival reader drops
 * exactly the fields it names, and {@link labelReadings} ignores them. So a refusal at a write, a drop at arrival and an ignored field at read
 * are the same set, and none depends on the order keys arrived in: every claimant of a twice-claimed name is named, never "the second".
 *
 * A leaf: pure, imports nothing but types, and reads no library and no instance. A caller resolves a `$ref` before handing a map in; a `$ref`
 * left unresolved declares nothing here. The labels the server writes itself (`reserved`) are the caller's to hand in.
 */
import type { TypeSchema } from './vocabulary.js';
import { RDF_TYPE_RELATION_FIELDS } from './rdf-fixed-definitions.js';

/** What one label reads as: the stored label it is, whether it is that label's inverse name, and the stored label's flags. */
export interface LabelReading {
  /** The label an edge read under this one is stored under. */
  readonly stored: string;
  /** The label is the stored label's inverse name: its `from` is the stored edge's `to`. */
  readonly flipped: boolean;
  readonly symmetric: boolean;
  readonly transitive: boolean;
}

/** The readings of one edge-type map. */
export interface LabelReadings {
  /** What `label` reads as; `undefined` for a label the map neither declares nor names as an inverse. */
  of(label: string): LabelReading | undefined;
  /** The inverse name the stored label declares, or `undefined`. */
  inverseNameOf(stored: string): string | undefined;
  /** The labels declared symmetric. */
  symmetricLabels(): readonly string[];
  /** Each declaration the readings ignore, as `edge:<label>.<field>`: what {@link labelDeclarationIssues} found. */
  readonly ignored: readonly string[];
}

/** Why a declaration contradicts. */
export type LabelDeclarationReason =
  | 'self' | 'names-a-label' | 'reserved' | 'claimed-twice' | 'inverse-and-symmetric' | 'transitive-and-functional' | 'unequal-endpoints';

/** One contradicting declaration: the label that makes it, the field to refuse or drop, why, and the sentence a refusal says. */
export interface LabelDeclarationIssue {
  readonly label: string;
  readonly field: 'inverseOf' | 'symmetric' | 'transitive';
  readonly reason: LabelDeclarationReason;
  /** The inverse name the contradiction names, when it names one: a contradiction swapped for another of the same label and field is a new one. */
  readonly name?: string;
  readonly message: string;
}

/** A type's declaration fields, read from anything: a value that is not the field's kind declares nothing (the strict body refuses it). */
interface Declared {
  readonly inverseOf: string | undefined;
  readonly symmetric: boolean;
  readonly transitive: boolean;
  readonly functional: boolean;
  readonly endpoints: { readonly from?: unknown; readonly to?: unknown } | undefined;
  readonly isRef: boolean;
}

function declaredOf(schema: unknown): Declared {
  const o = (typeof schema === 'object' && schema !== null ? schema : {}) as Record<string, unknown>;
  const ends = o['endpoints'];
  return {
    inverseOf: typeof o['inverseOf'] === 'string' ? o['inverseOf'] : undefined,
    symmetric: o['symmetric'] === true,
    transitive: o['transitive'] === true,
    functional: o['functional'] === true,
    endpoints: typeof ends === 'object' && ends !== null ? ends as { from?: unknown; to?: unknown } : undefined,
    isRef: typeof o['$ref'] === 'string',
  };
}

/** Two endpoint lists name the same members; one side absent counts as unequal (a symmetric edge read backwards must still fit). */
function sameMembers(a: unknown, b: unknown): boolean {
  if (!Array.isArray(a) || !Array.isArray(b)) return false;
  // `entity:Person` and `Person` are one member (the reserved prefix; `endpointAllows` in the server's validator reads it the same way).
  const bare = (v: unknown): unknown => (typeof v === 'string' && v.startsWith('entity:') ? v.slice('entity:'.length) : v);
  const x = new Set(a.map(bare)), y = new Set(b.map(bare));
  return x.size === y.size && [...x].every(v => y.has(v));
}

const q = (name: string): string => JSON.stringify(name);

/**
 * The contradictions ONE type decides alone, for the strict body (`TypeSchemasZ`) and the library's entry parse: an inverse naming the
 * label itself (when `name` is known), an inverse that is also symmetric, a transitive functional label, a symmetric label whose ends differ.
 * Only an edge has these fields; on another collection the scope table refuses them, so this answers nothing there.
 */
export function typeDeclarationIssues(collection: string, schema: unknown, name?: string): LabelDeclarationIssue[] {
  if (collection !== 'edge') return [];
  const d = declaredOf(schema);
  if (d.isRef) return [];
  const label = name ?? 'this label';
  const shown = name === undefined ? label : q(label);
  const issues: LabelDeclarationIssue[] = [];
  if (d.inverseOf !== undefined && name !== undefined && d.inverseOf === name) {
    issues.push({ label, field: 'inverseOf', reason: 'self',
      message: `edge ${shown} declares inverseOf ${shown}, itself: a label that reads the same from both ends is one to declare symmetric: true` });
  }
  if (d.inverseOf !== undefined && d.symmetric) {
    issues.push({ label, field: 'symmetric', reason: 'inverse-and-symmetric',
      message: `edge ${shown} declares both inverseOf ${q(d.inverseOf)} and symmetric: a symmetric label is its own inverse, so declare one of the two` });
  }
  if (d.transitive && d.functional) {
    issues.push({ label, field: 'transitive', reason: 'transitive-and-functional',
      message: `edge ${shown} declares both transitive and functional: a functional label holds one edge per subject, and a transitive one implies an edge to every step of the chain` });
  }
  if (d.symmetric && d.endpoints !== undefined && !sameMembers(d.endpoints.from, d.endpoints.to)) {
    issues.push({ label, field: 'symmetric', reason: 'unequal-endpoints',
      message: `edge ${shown} declares symmetric with endpoints.from and endpoints.to that differ: a symmetric edge read from its other end must fit both, so the two lists must name the same types` });
  }
  return issues;
}

/**
 * Every contradicting declaration of an edge-type map: each type's own ({@link typeDeclarationIssues}), and those across labels: an inverse
 * name that is already a label of the map, a name two or more labels claim (every claimant), a name the server writes itself (`reserved`).
 * A `$ref` type is not judged: the caller resolves it first, or it declares nothing.
 */
export function labelDeclarationIssues(
  edgeTypes: Readonly<Record<string, unknown>> | undefined, reserved: ReadonlySet<string> = new Set(),
): LabelDeclarationIssue[] {
  if (!edgeTypes) return [];
  const issues: LabelDeclarationIssue[] = [];
  const claimants = new Map<string, string[]>();
  for (const [label, schema] of Object.entries(edgeTypes)) {
    const d = declaredOf(schema);
    if (d.isRef) continue;
    issues.push(...typeDeclarationIssues('edge', schema, label));
    const inv = d.inverseOf;
    if (inv === undefined || inv === label) continue;
    if (Object.hasOwn(edgeTypes, inv)) {
      issues.push({ label, field: 'inverseOf', reason: 'names-a-label', name: inv,
        message: `edge ${q(label)} declares inverseOf ${q(inv)}, which is already an edge label of this schema: one relationship is one label read from both ends, so declare it on one of the two` });
    } else if (reserved.has(inv)) {
      issues.push({ label, field: 'inverseOf', reason: 'reserved', name: inv,
        message: `edge ${q(label)} declares inverseOf ${q(inv)}, a label the server writes itself: it cannot also be read as ${q(label)} backwards` });
    } else {
      const held = claimants.get(inv);
      if (held) held.push(label); else claimants.set(inv, [label]);
    }
  }
  for (const [inv, labels] of claimants) {
    if (labels.length <= 1) continue;
    const all = labels.map(q).join(' and ');
    for (const label of labels) {
      issues.push({ label, field: 'inverseOf', reason: 'claimed-twice', name: inv,
        message: `edges ${all} each declare inverseOf ${q(inv)}: an inverse name reads as one label backwards, so only one of them may claim it` });
    }
  }
  return issues;
}

/** The name an issue drops or ignores: `edge:<label>.<field>`. */
export const declarationPlace = (issue: Pick<LabelDeclarationIssue, 'label' | 'field'>): string => `edge:${issue.label}.${issue.field}`;

/**
 * The readings of an edge-type map. TOLERANT: a declaration {@link labelDeclarationIssues} flags is ignored and named in `ignored`, never
 * thrown, so a contradiction that reaches an effective meta (two network layers that each pass alone, merged) changes no reading.
 */
export function labelReadings(
  edgeTypes: Readonly<Record<string, TypeSchema | undefined>> | undefined, reserved: ReadonlySet<string> = new Set(),
): LabelReadings {
  const issues = labelDeclarationIssues(edgeTypes, reserved);
  const dropped = new Set(issues.map(declarationPlace));
  const readings = new Map<string, LabelReading>();
  const inverseOf = new Map<string, string>();
  const symmetric: string[] = [];
  for (const [label, schema] of Object.entries(edgeTypes ?? {})) {
    const d = declaredOf(schema);
    const keep = (field: LabelDeclarationIssue['field']): boolean => !dropped.has(declarationPlace({ label, field }));
    const sym = d.symmetric && keep('symmetric');
    const trans = d.transitive && keep('transitive');
    readings.set(label, { stored: label, flipped: false, symmetric: sym, transitive: trans });
    if (sym) symmetric.push(label);
    if (d.inverseOf !== undefined && keep('inverseOf')) inverseOf.set(label, d.inverseOf);
  }
  for (const [stored, inv] of inverseOf) {
    readings.set(inv, { stored, flipped: true, symmetric: false, transitive: readings.get(stored)?.transitive ?? false });
  }
  const ignored = Object.freeze([...dropped]);
  return {
    of: (label) => readings.get(label),
    inverseNameOf: (stored) => inverseOf.get(stored),
    symmetricLabels: () => symmetric,
    ignored,
  };
}

// ── Type relations (Q-770): `subTypeOf`, `equivalentTo`, `disjointWith` ──────────────────────────────────────────────────────────────────

/** The kinds whose types may declare a relation: an edge label's hierarchy is DEC-75-2 (row E1), not this. */
export const RELATION_KINDS: readonly string[] = Object.freeze(['entity', 'fact', 'chrono']);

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
const namesIn = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string'))] : []);
const relationOf = (schema: unknown, field: string): string[] => namesIn(objectOf(schema)[field]);
const sorted = (xs: Iterable<string>): string[] => [...xs].sort();
const quoteAll = (xs: Iterable<string>): string => sorted(xs).map(q).join(', ');

/** The relations the types of one kind declare (targets that exist and are not the type itself), and every type on a subTypeOf cycle. */
interface KindGraph {
  readonly map: Defs;
  readonly parents: ReadonlyMap<string, readonly string[]>;
  readonly equivalents: ReadonlyMap<string, ReadonlySet<string>>;
  readonly onCycle: ReadonlySet<string>;
  /** Each type's equivalence class (its smallest member), and the classes each class lies below (a link inside a class is none). */
  readonly classes: ReadonlyMap<string, string>;
  readonly classParents: ReadonlyMap<string, ReadonlySet<string>>;
}

function kindGraph(map: Defs, keep: (type: string, field: string) => boolean): KindGraph {
  const parents = new Map<string, string[]>();
  const equivalents = new Map<string, Set<string>>();
  const link = (a: string, b: string): void => {
    (equivalents.get(a) ?? equivalents.set(a, new Set()).get(a)!).add(b);
    (equivalents.get(b) ?? equivalents.set(b, new Set()).get(b)!).add(a);
  };
  for (const [t, s] of Object.entries(map)) {
    const exists = (x: string): boolean => x !== t && Object.hasOwn(map, x);
    if (keep(t, 'subTypeOf')) parents.set(t, relationOf(s, 'subTypeOf').filter(exists));
    if (keep(t, 'equivalentTo')) for (const e of relationOf(s, 'equivalentTo').filter(exists)) link(t, e);
  }
  // A cycle is a cycle of the equivalence CLASSES (slice 1 review F5): types that are equivalent are one node, so `A below B below C` with `C`
  // equivalent to `A` is a ring of two nodes, and was walked past. A type below its own equivalent is one node with a link to itself, redundant
  // and no cycle, so a link inside a class is no link.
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
  return { map, parents, equivalents, onCycle, classes, classParents };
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
function classOf(g: KindGraph, t: string): Set<string> {
  const out = new Set([t]);
  const stack = [t];
  while (stack.length > 0) for (const e of g.equivalents.get(stack.pop()!) ?? []) if (!out.has(e)) { out.add(e); stack.push(e); }
  return out;
}

/** Every ancestor of `t` (the parents of its class, their classes, and so on), never `t`'s own class; a type on a cycle ends the walk. */
function ancestorsIn(g: KindGraph, t: string): Set<string> {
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
  return out;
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

/**
 * The property conflicts of one type's effective schema (slice 2 review G1): the type, then each ancestor and equivalent sorted; for each
 * property EVERY pair of its declarers is compared (a conflict between the second and the third parent is a conflict, and so is one between
 * two parents when the type declares the property itself), and an enum that no value satisfies across all of its declarers, though each pair
 * shares one, is refused as well. Patterns are a conjunction (every declarer's must match), so they conflict with nothing. A widening is a
 * conflict only of a type below another (or of the type itself): two unrelated parents' enums are intersected, and that is no widening.
 */
function propertyConflicts(g: KindGraph, t: string): PropertyConflict[] {
  const chain = [t, ...sorted(new Set([...ancestorsIn(g, t), ...classOf(g, t)].filter(x => x !== t)))];
  const declarers = new Map<string, string[]>();
  for (const owner of chain) {
    for (const p of Object.keys(objectOf(objectOf(g.map[owner])['propertySchemas']))) (declarers.get(p) ?? declarers.set(p, []).get(p)!).push(owner);
  }
  const below = (x: string, y: string): boolean => x === t || ancestorsIn(g, x).has(y);
  const out: PropertyConflict[] = [];
  const add = (property: string, reason: TypeRelationReason, first: string, later: string, among?: readonly string[]): void => {
    out.push({ property, reason, first, later, key: `${property}\u0000${reason}\u0000${sorted(among ?? [first, later]).join('\u0000')}`, ...(among ? { among } : {}) });
  };
  for (const [p, owners] of declarers) {
    if (owners.length < A_PAIR) continue;
    let emptyPair = false;
    for (let i = 0; i < owners.length; i++) {
      for (let j = i + 1; j < owners.length; j++) {
        const x = owners[i]!, y = owners[j]!;
        const a = propertyOf(g.map[x], p)!, b = propertyOf(g.map[y], p)!;
        const ea = Array.isArray(a['enum']) ? a['enum'] as unknown[] : undefined, eb = Array.isArray(b['enum']) ? b['enum'] as unknown[] : undefined;
        const widens = (lowerEnum: unknown[], upperEnum: unknown[]): boolean => lowerEnum.some(v => !upperEnum.includes(v));
        const reason: TypeRelationReason | undefined =
          a['type'] !== undefined && b['type'] !== undefined && a['type'] !== b['type'] ? 'redefined-type'
          : a['carries'] !== undefined && b['carries'] !== undefined && !sameJson(a['carries'], b['carries']) ? 'redefined-carries'
          : ea && eb && !ea.some(v => eb.includes(v)) ? 'enum-empty'
          : ea && eb && ((below(x, y) && widens(ea, eb)) || (!below(x, y) && below(y, x) && widens(eb, ea))) ? 'enum-widens'
          : undefined;
        if (reason) add(p, reason, x, y);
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
  return out;
}

/**
 * Every contradiction of the type relations in `typeSchemas` (every kind; a caller resolves each `$ref` first, or it declares nothing), with
 * RDF `rdfEnabled`. Decided from the map alone and free of key order: every type on a cycle is named, and a property conflict is named at
 * the type that declares the property or, declaring none, at the type whose parents first disagree. The save doors refuse what it finds
 * (`typeSchemasRefusal`), the arrival reader drops what a layer holds alone ({@link withoutContradictoryRelations}), and {@link typeClosure}
 * ignores and names whatever reaches an effective meta.
 */
export function typeRelationIssues(typeSchemas: Readonly<Record<string, unknown>> | undefined, rdfEnabled: boolean): TypeRelationIssue[] {
  const issues: TypeRelationIssue[] = [];
  const maps = objectOf(typeSchemas);
  for (const [kind, defs] of Object.entries(maps)) {
    for (const [type, schema] of Object.entries(objectOf(defs))) {
      if (typeof objectOf(schema)['$ref'] === 'string') continue;
      const where = `${kind} ${q(type)}`;
      for (const field of RDF_TYPE_RELATION_FIELDS) {
        const targets = relationOf(schema, field);
        if (targets.length === 0) continue;
        if (!RELATION_KINDS.includes(kind)) {
          issues.push({ kind, type, field, reason: 'edge-scoped',
            message: `${where} declares ${field}: an edge label's hierarchy is not declared this way (DEC-75-2, row E1), only an entity, fact or chrono type's` });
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
  const flagged = new Set(issues.map(relationPlace));
  for (const kind of RELATION_KINDS) {
    const map = objectOf(maps[kind]);
    const g = kindGraph(map, (type, field) => !flagged.has(relationPlace({ kind, type, field })));
    const where = (t: string): string => `${kind} ${q(t)}`;
    for (const t of sorted(g.onCycle)) {
      const ring = sorted([...g.onCycle].filter(o => o !== t && onOneRing(g, o, t)));
      issues.push({ kind, type: t, field: 'subTypeOf', reason: 'cycle', name: ring[0],
        message: `${where(t)} is on a subTypeOf cycle with ${quoteAll(ring)}: types that are each other's subtypes are one type, so declare equivalentTo instead` });
    }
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
          const shared = [...below(t)].filter(x => below(d).has(x));
          if (shared.length > 0) {
            issues.push({ kind, type: t, field: 'disjointWith', reason: 'shared-subtype', name: d,
              message: `${where(t)} declares disjointWith ${q(d)}, but ${quoteAll(shared)} ${shared.length === 1 ? 'is a subtype' : 'are subtypes'} of both: disjoint types share no member` });
          }
        }
      }
    }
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
  /** Every type equivalent to `t`, declared on either side. */
  equivalentsOf(kind: string, t: string): readonly string[];
  /** What "a `t`" selects: `t`, its equivalents and every subtype of either. */
  readingOf(kind: string, t: string): readonly string[];
  /** Whether a declared disjointness holds between `a` and `b` (either side, through equivalents and ancestors). */
  disjoint(kind: string, a: string, b: string): boolean;
  /** Each relation the closure ignores, as `kind:Type.field`: what {@link typeRelationIssues} flags in this meta. */
  readonly ignored: readonly string[];
}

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
  const known = (kind: string, t: string): KindGraph | undefined => {
    const g = graphs.get(kind);
    return g && Object.hasOwn(g.map, t) ? g : undefined;
  };
  const ancestorsOf = (kind: string, t: string): readonly string[] =>
    cached(`a\u0000${kind}\u0000${t}`, () => { const g = known(kind, t); return g ? ancestorsIn(g, t) : []; });
  const equivalentsOf = (kind: string, t: string): readonly string[] =>
    cached(`e\u0000${kind}\u0000${t}`, () => { const g = known(kind, t); return g ? [...classOf(g, t)].filter(x => x !== t) : []; });
  const subtypesOf = (kind: string, t: string): readonly string[] => cached(`s\u0000${kind}\u0000${t}`, () => {
    const g = known(kind, t);
    return g ? Object.keys(g.map).filter(x => !classOf(g, t).has(x) && ancestorsIn(g, x).has(t)) : [];
  });
  const readingOf = (kind: string, t: string): readonly string[] => cached(`r\u0000${kind}\u0000${t}`, () => {
    const out = new Set([t, ...equivalentsOf(kind, t)]);
    for (const x of [...out]) for (const s of subtypesOf(kind, x)) out.add(s);
    return out;
  });
  const disjoint = (kind: string, a: string, b: string): boolean => {
    const g = known(kind, a);
    if (!g || !known(kind, b)) return false;
    const as = new Set([...classOf(g, a), ...ancestorsIn(g, a)]), bs = new Set([...classOf(g, b), ...ancestorsIn(g, b)]);
    const declares = (xs: Set<string>, ys: Set<string>): boolean => [...xs].some(x => relationOf(g.map[x], 'disjointWith').some(d => ys.has(d)));
    return declares(as, bs) || declares(bs, as);
  };
  return { ancestorsOf, subtypesOf, equivalentsOf, readingOf, disjoint, ignored: Object.freeze(kept.dropped) };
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

/** `own` folded with `chain` (nearest first): see {@link effectiveTypeSchemas}. */
function folded(own: Record<string, unknown>, chain: ReadonlyArray<readonly [string, Record<string, unknown>]>): Record<string, unknown> {
  const from: Record<string, string> = {};
  const props: Record<string, Record<string, unknown>> = {};
  const ownProps = objectOf(own['propertySchemas']);
  /** Every declarer's pattern per property, the type's own first, in the order the chain gives them. */
  const patterns: Record<string, string[]> = {};
  const patternOf = (p: string, ps: Record<string, unknown>): void => {
    if (typeof ps['pattern'] === 'string' && !(patterns[p] ??= []).includes(ps['pattern'])) patterns[p]!.push(ps['pattern']);
  };
  for (const [p, ps] of Object.entries(ownProps)) { props[p] = { ...objectOf(ps) }; patternOf(p, objectOf(ps)); }
  for (const [owner, schema] of chain) {
    for (const [p, raw] of Object.entries(objectOf(schema['propertySchemas']))) {
      const ps = objectOf(raw);
      const held = props[p];
      patternOf(p, ps);
      if (held === undefined) {
        const constraints: Record<string, unknown> = {};
        for (const [field, v] of Object.entries(ps)) if (!NOT_INHERITED.has(field)) constraints[field] = v;
        props[p] = constraints;
        from[p] ??= owner;
        // A requirement is recorded by the type that makes it, whichever of the type's own properties or inherited ones it sits on.
        if (ps['required'] === true) from[`${p}.required`] ??= owner;
        continue;
      }
      // What the type took from `owner`, named per constraint: the type that contributed it, not the first declarer of the property (slice 2
      // review G6). `required` is named for an inherited property too, since a row "required by" names it.
      const took = (field: string): void => { if (Object.hasOwn(ownProps, p) || field === 'required') from[`${p}.${field}`] ??= owner; };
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
  const out: Record<string, unknown> = { ...own };
  if (Object.keys(props).length > 0) out['propertySchemas'] = props;
  for (const [p, found] of Object.entries(patterns)) if (found.length > 1 && props[p]) ALSO_PATTERNS.set(props[p], Object.freeze(found.slice(1)));
  const rules: Record<string, unknown> = { ...objectOf(own['rules']) };
  for (const [owner, schema] of chain) {
    // Under `<owner>.<rule>`: a rule name holds no dot (`RULE_NAME_PATTERN`), so an inherited rule never meets an own one.
    for (const [name, r] of Object.entries(objectOf(schema['rules']))) rules[`${owner}.${name}`] ??= r;
  }
  if (Object.keys(rules).length > 0) out['rules'] = rules;
  if (typeof own['namingPattern'] !== 'string') {
    const named = chain.find(([, s]) => typeof s['namingPattern'] === 'string');
    if (named) { out['namingPattern'] = named[1]['namingPattern']; from['namingPattern'] = named[0]; }
  }
  INHERITED.set(out, Object.freeze(from));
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
      // An ancestor whose `$ref` does not resolve says nothing a record could be held to, and is never skipped (slice 2 review G5): the type is
      // an unresolved one itself, as the ancestor is, naming the ancestor, so no record of it is judged by its own schema alone.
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

