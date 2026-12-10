/**
 * What an edge label READS as, from the declarations its schema makes (`inverseOf`, `symmetric`, `transitive`, Q-765), and which of those
 * declarations contradict themselves or each other. (What the type relations of a space mean is `type-closure.ts`.)
 *
 * ## What it prevents
 *
 * A label must read one way. An inverse name that is also a label, a name two labels claim, an inverse that is also symmetric: each makes a
 * label mean two things, and every traversal and edge write that reads the label would pick one by accident (key order, the first one
 * read). One table, {@link labelDeclarationIssues}, decides the contradictions; the save doors refuse what it finds, the arrival reader drops
 * exactly the fields it names, and {@link labelReadings} ignores them. So a refusal at a write, a drop at arrival and an ignored field at read
 * are the same set, and none depends on the order keys arrived in: every claimant of a twice-claimed name is named, never "the second".
 *
 * A label hierarchy (`subLabelOf`, `equivalentLabel`, Q-778) is read by the type closure's own graph (`kindGraph` in `type-closure.ts`, over
 * the label fields), so a ring is ignored and named as a type cycle is and a label reads its sub-labels as a type reads its subtypes
 * ({@link LabelReadings.readingOf}). Its contradictions are rows of the same table.
 *
 * Pure: it imports only the type closure's graph, the fixed RDF labels and types, and reads no library and no instance (a leaf of the
 * `./closure` entry with them). A caller resolves a `$ref` before handing a map in; a `$ref` left unresolved declares nothing here. The labels
 * the server writes itself (`reserved`) are the caller's to hand in.
 */
import type { TypeSchema } from './vocabulary.js';
import { RDF_FIXED_LABELS } from './rdf-fixed-definitions.js';
import { q, quoteAll, byCodePoint, namesIn, kindGraph, classOf, ancestorsIn, subsOf, cycleRings, type HierarchyFields, type KindGraph } from './type-closure.js';

export { q };

/**
 * The fields of a label hierarchy (Q-778), as a type declares them. THE one list: the closure, the meta scope table, the RDF reader and the
 * client's mirror of it read these two names from here (`the-label-hierarchy-fields-have-one-home.test.js`).
 */
export const LABEL_HIERARCHY_FIELDS = Object.freeze(['subLabelOf', 'equivalentLabel'] as const);

/** The fields an edge label's hierarchy is read from (Q-778): `rdfs:subPropertyOf` and `owl:equivalentProperty`, the two names of {@link LABEL_HIERARCHY_FIELDS}. */
export const LABEL_HIERARCHY: HierarchyFields = Object.freeze({ parent: LABEL_HIERARCHY_FIELDS[0], equivalent: LABEL_HIERARCHY_FIELDS[1] });

/**
 * The edge labels the SERVER writes itself (the contradiction-resolution path draws `supersedes`), which an allowlist permits without naming them.
 * Declared here, in the leaf both the server and the editor read, so a label that cannot join a hierarchy or be an inverse name is judged by one list.
 */
export const SERVER_WRITTEN_EDGE_LABELS: ReadonlySet<string> = new Set([
  // Written by the contradiction-resolution path when a reviewer picks a winner (`api/contradictions.ts`).
  'supersedes',
]);

/**
 * The synthetic labels a traversal reads for a link (`<from kind>.<stored field of the target kind>`, the six of `brain/link-labels.ts`, which a
 * test holds equal to its table). A frozen token, as the link ids derived from them are.
 */
export const LINK_EDGE_LABELS: readonly string[] = Object.freeze([
  'chrono.entityIds', 'chrono.memoryIds', 'fact.entityIds', 'file.entityIds', 'file.memoryIds', 'file.chronoIds',
]);

/**
 * The edge labels no declared inverse name may take and that are neither end of a label hierarchy: the server-written labels and the link labels.
 * The server hands this set to every save door, both arrival doors and the readings memo; the editor passes it to the same table, so what it
 * marks while the operator types is what the save refuses (Q-778 final review C1).
 */
export const RESERVED_EDGE_LABELS: ReadonlySet<string> = new Set([...SERVER_WRITTEN_EDGE_LABELS, ...LINK_EDGE_LABELS]);

/** What one label reads as: the stored label it is, whether it is that label's inverse name, and the stored label's flags. */
export interface LabelReading {
  /** The label an edge read under this one is stored under. */
  readonly stored: string;
  /** The label is the stored label's inverse name: its `from` is the stored edge's `to`. */
  readonly flipped: boolean;
  readonly symmetric: boolean;
  readonly transitive: boolean;
  /** Q-773: one edge per object under the stored label; read backwards (an inverse name), the stored label's `functional`. */
  readonly inverseFunctional: boolean;
}

/** The readings of one edge-type map. */
export interface LabelReadings {
  /** What `label` reads as; `undefined` for a label the map neither declares nor names as an inverse. */
  of(label: string): LabelReading | undefined;
  /** The inverse name the stored label declares, or `undefined`. */
  inverseNameOf(stored: string): string | undefined;
  /** The labels declared symmetric. */
  symmetricLabels(): readonly string[];
  /**
   * Q-778: what asking for `label` selects: the label, its equivalents and every sub-label of either, transitively, in code-point order;
   * `[label]` for one with none, or one the map does not declare (an inverse name reads only itself here).
   */
  readingOf(label: string): readonly string[];
  /** Q-778: what a statement under `label` also stands under: its ancestors and the equivalents of it and of each, without `label`; `[]` for none. */
  superOf(label: string): readonly string[];
  /**
   * Q-778 (A2): whether `member` of `reading` (one `readingOf` answer) is also read from its other end: it, or a label above it within the
   * reading, is symmetric (OWL entails `relatedTo(b, a)` from `owns(a, b)` when `owns` is below a symmetric `relatedTo`). THE one place that rule is
   * written: the walk and the SPARQL door ask it, so neither reads a member from one end where the other reads it from both.
   */
  readFromBothEnds(member: string, reading: readonly string[]): boolean;
  /** Each declaration the readings ignore, as `edge:<label>.<field>`: what {@link labelDeclarationIssues} found. */
  readonly ignored: readonly string[];
}

/** Why a declaration contradicts. */
export type LabelDeclarationReason =
  | 'self' | 'names-a-label' | 'reserved' | 'claimed-twice' | 'inverse-and-symmetric' | 'transitive-and-functional' | 'unequal-endpoints'
  | 'transitive-and-inverse-functional' | 'inverse-functional-and-symmetric' | 'functional-on-inverse-name'
  | 'sub-label-self' | 'sub-label-missing' | 'sub-label-cycle' | 'functional-hierarchy' | 'fixed-in-hierarchy' | 'equivalent-reads-differently'
  | 'endpoints-outside-parent';

/** One contradicting declaration: the label that makes it, the field to refuse or drop, why, and the sentence a refusal says. */
export interface LabelDeclarationIssue {
  readonly label: string;
  /**
   * The field refused or dropped. `functional` (or `inverseFunctional`) is a functional label's in a `functional-hierarchy` pair whose other
   * label declares the link: that other label's hierarchy field is the one an arrival drops.
   */
  readonly field: 'inverseOf' | 'symmetric' | 'transitive' | 'inverseFunctional' | 'functional' | 'subLabelOf' | 'equivalentLabel';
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
  readonly inverseFunctional: boolean;
  readonly endpoints: { readonly from?: unknown; readonly to?: unknown } | undefined;
  /** Q-778: the names `subLabelOf` and `equivalentLabel` list, each once (a value that is no list names none). */
  readonly subLabelOf: readonly string[];
  readonly equivalentLabel: readonly string[];
  readonly isRef: boolean;
}

function declaredOf(schema: unknown): Declared {
  const o = (typeof schema === 'object' && schema !== null ? schema : {}) as Record<string, unknown>;
  const ends = o['endpoints'];
  return {
    subLabelOf: namesIn(o['subLabelOf']),
    equivalentLabel: namesIn(o['equivalentLabel']),
    inverseOf: typeof o['inverseOf'] === 'string' ? o['inverseOf'] : undefined,
    symmetric: o['symmetric'] === true,
    transitive: o['transitive'] === true,
    functional: o['functional'] === true,
    inverseFunctional: o['inverseFunctional'] === true,
    endpoints: typeof ends === 'object' && ends !== null ? ends as { from?: unknown; to?: unknown } : undefined,
    isRef: typeof o['$ref'] === 'string',
  };
}

/**
 * An endpoint member without the reserved `entity:` prefix (`entity:Person` and `Person` are one member); anything that is no such string stays as
 * it is. THE one place the prefix is stripped: the label table here and `endpointAllows` in the server's validator both read it.
 */
export function withoutEntityPrefix(v: string): string;
export function withoutEntityPrefix(v: unknown): unknown;
export function withoutEntityPrefix(v: unknown): unknown {
  return typeof v === 'string' && v.startsWith('entity:') ? v.slice('entity:'.length) : v;
}

/** Two endpoint lists name the same members; one side absent counts as unequal (a symmetric edge read backwards must still fit). */
function sameMembers(a: unknown, b: unknown): boolean {
  if (!Array.isArray(a) || !Array.isArray(b)) return false;
  const x = new Set(a.map(m => withoutEntityPrefix(m))), y = new Set(b.map(m => withoutEntityPrefix(m)));
  return x.size === y.size && [...x].every(v => y.has(v));
}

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
  // Q-778: a label is its own sub-label and its own equivalent already; naming itself declares nothing and is refused as a slip.
  for (const field of LABEL_HIERARCHY_FIELDS) {
    if (name !== undefined && d[field].includes(name)) {
      issues.push({ label, field, reason: 'sub-label-self', name,
        message: `edge ${shown} declares ${field} ${shown}, itself: a label already reads as itself, so remove it` });
    }
  }
  if (d.inverseOf !== undefined && d.symmetric) {
    issues.push({ label, field: 'symmetric', reason: 'inverse-and-symmetric',
      message: `edge ${shown} declares both inverseOf ${q(d.inverseOf)} and symmetric: a symmetric label is its own inverse, so declare one of the two` });
  }
  if (d.transitive && d.functional) {
    issues.push({ label, field: 'transitive', reason: 'transitive-and-functional',
      message: `edge ${shown} declares both transitive and functional: a functional label holds one edge per subject, and a transitive one implies an edge to every step of the chain` });
  }
  // Q-773: inverse-functional is functional read from the other end, so OWL 2's reason (§11.2: a simple property only) holds for it too.
  if (d.transitive && d.inverseFunctional) {
    issues.push({ label, field: 'transitive', reason: 'transitive-and-inverse-functional',
      message: `edge ${shown} declares both transitive and inverseFunctional: an inverse-functional label holds one edge per object, and a transitive one implies an edge from every step of the chain` });
  }
  if (d.symmetric && d.inverseFunctional) {
    issues.push({ label, field: 'inverseFunctional', reason: 'inverse-functional-and-symmetric',
      message: `edge ${shown} declares both symmetric and inverseFunctional: a symmetric label reads the same from both ends, so its inverse-functional is its functional: declare functional` });
  }
  if (d.symmetric && d.endpoints !== undefined && !sameMembers(d.endpoints.from, d.endpoints.to)) {
    issues.push({ label, field: 'symmetric', reason: 'unequal-endpoints',
      message: `edge ${shown} declares symmetric with endpoints.from and endpoints.to that differ: a symmetric edge read from its other end must fit both, so the two lists must name the same types` });
  }
  return issues;
}

/**
 * Every contradicting declaration of an edge-type map: each type's own ({@link typeDeclarationIssues}), and those across labels: an inverse
 * name that is already a label of the map, a name two or more labels claim (every claimant), a name the server writes itself (`reserved`),
 * and the label hierarchy's ({@link hierarchyIssues}). `entityAncestorsOf` answers an endpoint type's ancestors (the space's type closure),
 * so a sub-label's endpoint that is a subtype of its parent's is within it; without it only the parent's own types are.
 * A `$ref` type is not judged: the caller resolves it first, or it declares nothing.
 */
export function labelDeclarationIssues(
  edgeTypes: Readonly<Record<string, unknown>> | undefined, reserved: ReadonlySet<string> = new Set(),
  entityAncestorsOf: (type: string) => readonly string[] = () => [],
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
    const named = Object.hasOwn(edgeTypes, inv) ? declaredOf(edgeTypes[inv]) : undefined;
    if (named && !named.isRef && (named.functional || named.inverseFunctional)) {
      // Q-773: an inverse name is never a key of its own, so this is the one shape in which a cardinality is declared "on" it: name the stored
      // label, the one place the rule can be declared, and the rule it is there.
      const [said, means] = named.functional ? ['functional', 'inverseFunctional'] : ['inverse-functional', 'functional'];
      issues.push({ label, field: 'inverseOf', reason: 'functional-on-inverse-name', name: inv,
        message: `${q(inv)} is the inverse name of ${q(label)}: a ${said} ${q(inv)} is a${means === 'functional' ? '' : 'n'} ${means === 'functional' ? 'functional' : 'inverse-functional'} ${q(label)}; declare ${means}: true on ${q(label)} and remove the type ${q(inv)}` });
    } else if (Object.hasOwn(edgeTypes, inv)) {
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
  issues.push(...hierarchyIssues(edgeTypes, reserved, entityAncestorsOf));
  return issues;
}

const CARDINALITY_FIELDS: ReadonlySet<LabelDeclarationIssue['field']> = new Set(['functional', 'inverseFunctional']);

/**
 * Whether a sub-label's endpoints leave its parent's: on each side the parent lists, the sub-label lists types too, each one of the parent's or a
 * subtype of one (`entityAncestorsOf`). A side the parent leaves open binds nothing; a sub-label that lists none under a parent that lists some leaves it.
 */
function endpointsOutside(child: Declared, parent: Declared, entityAncestorsOf: (type: string) => readonly string[]): boolean {
  const theirs = parent.endpoints;
  if (theirs === undefined) return false;
  return (['from', 'to'] as const).some((side) => {
    const allowed = theirs[side];
    if (!Array.isArray(allowed)) return false;
    const within = new Set(allowed.map(m => withoutEntityPrefix(m)));
    const mine = child.endpoints?.[side];
    if (!Array.isArray(mine)) return true;
    return mine.some((m) => {
      const t = withoutEntityPrefix(m);
      return typeof t !== 'string' || !(within.has(t) || entityAncestorsOf(t).some(a => within.has(a)));
    });
  });
}

/**
 * The contradictions of the label hierarchy (Q-778, design c, A6), each at the label that makes it:
 * - `fixed-in-hierarchy`: a fixed RDF label or one the server writes (`reserved`) is neither end of a hierarchy, by NAME whatever the RDF switch
 *   says (with RDF off `sameAs` is no key, and would otherwise read as merely missing);
 * - `sub-label-missing`: a name that is no label key of the map (an inverse name is none: a hierarchy joins stored relationships);
 * - `sub-label-cycle`: every label on a ring of `subLabelOf` (through equivalents too), read by the type closure's own graph;
 * - `functional-hierarchy`: a functional or inverse-functional label with a sub-label or an equivalent, named at BOTH labels, each naming the
 *   other: the declarer at its hierarchy field, the functional label at its cardinality (or, declaring no link, at the link's field);
 * - `equivalent-reads-differently`: an equivalent that differs in `symmetric` or `transitive`, so one class reads one way;
 * - `endpoints-outside-parent`: see {@link endpointsOutside}.
 * A label's naming itself is the type's own (`sub-label-self`, {@link typeDeclarationIssues}).
 */
function hierarchyIssues(
  edgeTypes: Readonly<Record<string, unknown>>, reserved: ReadonlySet<string>, entityAncestorsOf: (type: string) => readonly string[],
): LabelDeclarationIssue[] {
  const issues: LabelDeclarationIssue[] = [];
  const seen = new Set<string>();
  const add = (issue: LabelDeclarationIssue): void => {
    const key = `${declarationPlace(issue)}\u0000${issue.reason}\u0000${issue.name ?? ''}`;
    if (!seen.has(key)) { seen.add(key); issues.push(issue); }
  };
  const isFixed = (label: string): boolean => RDF_FIXED_LABELS.includes(label) || reserved.has(label);
  const declared = new Map<string, Declared>();
  for (const [label, schema] of Object.entries(edgeTypes)) { const d = declaredOf(schema); if (!d.isRef) declared.set(label, d); }
  /** The fields the graph does not read: a hierarchy that joins a fixed label. */
  const unread = new Set<string>();
  for (const [label, d] of declared) {
    for (const field of LABEL_HIERARCHY_FIELDS) {
      const names = d[field].filter(n => n !== label);
      if (names.length === 0) continue;
      const fixed = isFixed(label) ? [label] : names.filter(isFixed);
      if (fixed.length > 0) {
        unread.add(declarationPlace({ label, field }));
        add({ label, field, reason: 'fixed-in-hierarchy', name: isFixed(label) ? [...names].sort(byCodePoint)[0] : [...fixed].sort(byCodePoint)[0],
          message: `edge ${q(label)} declares ${field} ${quoteAll(names)}, but ${quoteAll(fixed)} ${fixed.length === 1 ? 'is a label' : 'are labels'} the server fixes or writes itself: such a label is neither end of a label hierarchy` });
        continue;
      }
      const missing = names.filter(n => !Object.hasOwn(edgeTypes, n));
      if (missing.length > 0) {
        // An inverse name is read backwards from its stored label, so the sentence names that label: the one a hierarchy can join.
        const inverses = missing.flatMap(n => [...declared].filter(([, o]) => o.inverseOf === n).map(([stored]) => `${q(n)} is the inverse name of ${q(stored)}`));
        add({ label, field, reason: 'sub-label-missing', name: [...missing].sort(byCodePoint)[0],
          message: `edge ${q(label)} declares ${field} ${quoteAll(missing)}, which ${missing.length === 1 ? 'is no edge label' : 'are no edge labels'} of this schema${inverses.length > 0 ? ` (${inverses.join('; ')})` : ''}: a hierarchy joins declared labels, so declare ${missing.length === 1 ? 'it' : 'them'} first` });
      }
    }
  }
  const g = kindGraph(edgeTypes, (label, field) => !unread.has(declarationPlace({ label, field: field as LabelDeclarationIssue['field'] })), LABEL_HIERARCHY);
  for (const { member, ring } of cycleRings(g)) {
    add({ label: member, field: 'subLabelOf', reason: 'sub-label-cycle', name: ring[0],
      message: `edge ${q(member)} is on a subLabelOf cycle with ${quoteAll(ring)}: labels that are each other's sub-labels read as one, so declare equivalentLabel instead` });
  }
  const cardinalityOf = (d: Declared): 'functional' | 'inverseFunctional' | undefined => (d.functional ? 'functional' : d.inverseFunctional ? 'inverseFunctional' : undefined);
  for (const [label, d] of declared) {
    if (isFixed(label)) continue;
    const linked = (field: typeof LABEL_HIERARCHY_FIELDS[number]): Array<[string, Declared]> => d[field]
      .filter(n => n !== label && !isFixed(n) && declared.has(n)).sort(byCodePoint).map(n => [n, declared.get(n)!]);
    for (const [parent, p] of linked('subLabelOf')) {
      const card = cardinalityOf(p);
      if (card !== undefined) {
        add({ label, field: 'subLabelOf', reason: 'functional-hierarchy', name: parent,
          message: `edge ${q(label)} declares subLabelOf ${q(parent)}, which is ${card === 'functional' ? 'functional' : 'inverse-functional'}: a functional label has no sub-label, since each sub-label's edges would count against it; declare ${q(label)} beside it instead` });
        add({ label: parent, field: card, reason: 'functional-hierarchy', name: label,
          message: `edge ${q(parent)} is ${card === 'functional' ? 'functional' : 'inverse-functional'} and ${q(label)} declares it as its parent: a functional label has no sub-label, so remove one of the two` });
      }
      if (endpointsOutside(d, p, entityAncestorsOf)) {
        add({ label, field: 'subLabelOf', reason: 'endpoints-outside-parent', name: parent,
          message: `edge ${q(label)} declares subLabelOf ${q(parent)}, but its endpoints are not among ${q(parent)}'s: every ${q(label)} edge is a ${q(parent)} edge, so declare endpoints whose every type is one of ${q(parent)}'s or a subtype of one` });
      }
    }
    for (const [other, o] of linked('equivalentLabel')) {
      const mine = cardinalityOf(d), theirs = cardinalityOf(o);
      if (mine !== undefined || theirs !== undefined) {
        add({ label, field: 'equivalentLabel', reason: 'functional-hierarchy', name: other,
          message: `edge ${q(label)} declares equivalentLabel ${q(other)}, and ${q(mine !== undefined ? label : other)} is functional or inverse-functional: a functional label has no equivalent, so declare the two apart` });
        add({ label: other, field: theirs ?? 'equivalentLabel', reason: 'functional-hierarchy', name: label,
          message: `edge ${q(other)} is declared equivalent to ${q(label)}, and ${q(mine !== undefined ? label : other)} is functional or inverse-functional: a functional label has no equivalent, so remove one of the two` });
      } else if (d.symmetric !== o.symmetric || d.transitive !== o.transitive) {
        add({ label, field: 'equivalentLabel', reason: 'equivalent-reads-differently', name: other,
          message: `edge ${q(label)} declares equivalentLabel ${q(other)}, but the two differ in symmetric or transitive: equivalent labels read as one, so declare both alike` });
      }
    }
  }
  return issues;
}

/** The name an issue drops or ignores: `edge:<label>.<field>`. */
export const declarationPlace = (issue: Pick<LabelDeclarationIssue, 'label' | 'field'>): string => `edge:${issue.label}.${issue.field}`;

/**
 * The places a tolerant reader drops for `issues`: each issue's place, but never a functional label's cardinality in a `functional-hierarchy`
 * pair (its partner's hierarchy field goes, which settles both), so a hierarchy that contradicts a cardinality never costs the write guard.
 * One exception, by A7: where the receiver HOLDS the hierarchy and the incoming map introduces the cardinality (`functional: true` on a held
 * parent), `settledAgainstHeld` (space-meta.ts) has already taken the introduced cardinality out, so the held hierarchy stays.
 */
export function placesToDrop(issues: readonly LabelDeclarationIssue[]): string[] {
  return [...new Set(issues.filter(i => !(i.reason === 'functional-hierarchy' && CARDINALITY_FIELDS.has(i.field))).map(declarationPlace))];
}

/** The label reasons a LAYER cannot judge alone (Q-778, A7): a hierarchy's target may come with another layer or the own definitions. */
export const NOT_A_LAYERS_LABEL_REASONS: ReadonlySet<LabelDeclarationReason> = new Set<LabelDeclarationReason>(['sub-label-missing']);

/** The hierarchy reasons a held label settles at arrival (Q-778, A7): the part the incoming map introduced goes, the held one stays. */
export const HIERARCHY_SETTLED_REASONS: ReadonlySet<LabelDeclarationReason> = new Set<LabelDeclarationReason>(
  ['sub-label-cycle', 'functional-hierarchy', 'equivalent-reads-differently', 'endpoints-outside-parent']);

/**
 * The places of the label `issue.name` (one the incoming map introduced or changed) that make `issue`, held at a label the reader holds
 * unchanged (`stays`): for a cycle, every ring field of a label that does not stay; for a pair, the issue at the other label that names the held
 * one (a functional hierarchy); else what the other label declares that the held one is judged by (an equivalent's differing `symmetric` or
 * `transitive`, a parent's `endpoints`). The arrival reader (`settledAgainstHeld`, space-meta.ts) drops them, so the held declaration stays.
 */
export function introducedHierarchyFields(
  issue: LabelDeclarationIssue, issues: readonly LabelDeclarationIssue[], edges: Readonly<Record<string, unknown>>, stays: (label: string) => boolean,
): string[] {
  if (issue.reason === 'sub-label-cycle') return issues.filter(o => o.reason === issue.reason && !stays(o.label)).map(declarationPlace);
  if (issue.name === undefined) return [];
  const other = edges[issue.name];
  // A differing flag is what the incoming map introduced, also when the pair is declared both ways (the issue is then named at each label, and the
  // pair says nothing of which field is new): the flag goes, the held equivalents stay (Q-778 R3).
  if (issue.reason === 'equivalent-reads-differently' && typeof other === 'object' && other !== null) {
    const theirs = declaredOf(other), mine = declaredOf(edges[issue.label]);
    const flags = (['symmetric', 'transitive'] as const).filter(f => theirs[f] !== mine[f] && Object.hasOwn(other, f)).map(f => `edge:${issue.name!}.${f}`);
    if (flags.length > 0) return flags;
  }
  const pair = issues.filter(o => o.reason === issue.reason && o.label === issue.name && o.name === issue.label);
  if (pair.length > 0) return pair.map(declarationPlace);
  return issue.reason === 'endpoints-outside-parent' && typeof other === 'object' && other !== null && Object.hasOwn(other, 'endpoints') ? [`edge:${issue.name}.endpoints`] : [];
}

/**
 * The readings of an edge-type map. TOLERANT: a declaration {@link labelDeclarationIssues} flags is ignored and named in `ignored`, never
 * thrown, so a contradiction that reaches an effective meta (two network layers that each pass alone, merged) changes no reading.
 */
export function labelReadings(
  edgeTypes: Readonly<Record<string, TypeSchema | undefined>> | undefined, reserved: ReadonlySet<string> = new Set(),
  entityAncestorsOf: (type: string) => readonly string[] = () => [],
): LabelReadings {
  const issues = labelDeclarationIssues(edgeTypes, reserved, entityAncestorsOf);
  const dropped = new Set(placesToDrop(issues));
  // A missing target is not read (the graph reads only keys), and the rest of its field still is: it comes to life when the label arrives (A7).
  const unread = new Set(placesToDrop(issues.filter(i => i.reason !== 'sub-label-missing')));
  const hierarchy = labelHierarchyOf(edgeTypes ?? {}, (label, field) => !unread.has(`edge:${label}.${field}`));
  const readings = new Map<string, LabelReading>();
  const inverseOf = new Map<string, string>();
  const symmetric: string[] = [];
  const functionalLabels = new Set<string>();
  for (const [label, schema] of Object.entries(edgeTypes ?? {})) {
    const d = declaredOf(schema);
    const keep = (field: LabelDeclarationIssue['field']): boolean => !dropped.has(declarationPlace({ label, field }));
    const sym = d.symmetric && keep('symmetric');
    const trans = d.transitive && keep('transitive');
    const invFunctional = d.inverseFunctional && keep('inverseFunctional');
    readings.set(label, { stored: label, flipped: false, symmetric: sym, transitive: trans, inverseFunctional: invFunctional });
    if (d.functional) functionalLabels.add(label);
    if (sym) symmetric.push(label);
    if (d.inverseOf !== undefined && keep('inverseOf')) inverseOf.set(label, d.inverseOf);
  }
  for (const [stored, inv] of inverseOf) {
    readings.set(inv, { stored, flipped: true, symmetric: false, transitive: readings.get(stored)?.transitive ?? false, inverseFunctional: functionalLabels.has(stored) });
  }
  const ignored = Object.freeze([...dropped]);
  return {
    of: (label) => readings.get(label),
    inverseNameOf: (stored) => inverseOf.get(stored),
    symmetricLabels: () => symmetric,
    readingOf: hierarchy.readingOf,
    superOf: hierarchy.superOf,
    readFromBothEnds: (member, reading) => [member, ...hierarchy.superOf(member)].some(x => reading.includes(x) && readings.get(x)?.symmetric === true),
    ignored,
  };
}

const NO_LABELS: readonly string[] = Object.freeze([]);

/** The two answers of a label hierarchy, each made once per label the map declares. */
function labelHierarchyOf(
  edgeTypes: Readonly<Record<string, unknown>>, keep: (label: string, field: string) => boolean,
): Pick<LabelReadings, 'readingOf' | 'superOf'> {
  let graph: KindGraph | undefined;
  const g = (): KindGraph => (graph ??= kindGraph(edgeTypes, keep, LABEL_HIERARCHY));
  const memo = new Map<string, readonly string[]>();
  const cached = (key: string, make: () => Iterable<string>): readonly string[] => {
    const held = memo.get(key);
    if (held) return held;
    const out = Object.freeze([...new Set(make())].sort(byCodePoint));
    memo.set(key, out);
    return out;
  };
  // Only a declared label is held, so the memo is bounded by the schema, never by what a caller asks.
  const declares = (label: string): boolean => Object.hasOwn(edgeTypes, label);
  return {
    readingOf: (label) => (!declares(label) ? Object.freeze([label]) : cached(`r\u0000${label}`, () => {
      const out = new Set(classOf(g(), label));
      for (const x of [...out]) for (const s of subsOf(g(), x)) out.add(s);
      return out;
    })),
    superOf: (label) => (!declares(label) ? NO_LABELS : cached(`s\u0000${label}`,
      () => [...ancestorsIn(g(), label), ...classOf(g(), label)].filter(x => x !== label))),
  };
}

/** The end types of an edge as a caller resolved them: `null` is resolved and untyped, absent is not looked at. */
export interface EdgeEndTypes { readonly fromType?: string | null; readonly toType?: string | null }

/**
 * `ends` as the edge's DECLARED form reads them. A row stored under an inverse name states its ends the other way round (its `from` is the
 * declared edge's `to`), so for a `flipped` reading the two types are exchanged and for any other reading they stay; an end the caller did not
 * look at stays not looked at. Exchanging twice gives the row's own ends back (a plan answers a row's ends in the row's own orientation).
 * The one place the end types are turned: a writer that judges or plans a row stored under an inverse name asks here and never swaps them by hand.
 */
export function endTypesAsDeclared<E extends EdgeEndTypes>(ends: E, flipped: boolean): E {
  if (!flipped) return ends;
  const { fromType, toType, ...rest } = ends;
  const turned: EdgeEndTypes = { ...(toType !== undefined ? { fromType: toType } : {}), ...(fromType !== undefined ? { toType: fromType } : {}) };
  // The rest of the caller's shape (counts, flags) is kept as it is: only the two types are this module's to turn.
  return { ...rest, ...turned } as unknown as E;
}

/** The label a row read under `reading` is stored under: the declared label of an inverse name, `label` itself for any other reading. */
export function declaredLabelOf(reading: Pick<LabelReading, 'stored' | 'flipped'> | undefined, label: string | undefined): string | undefined {
  return reading?.flipped ? reading.stored : label;
}

/** One property of an `owl:inverseOf` pair, as the direction rule reads it: its address and the label it is read to. */
export interface InverseSide { readonly iri: string; readonly label: string }

/**
 * Which property of an `owl:inverseOf` pair is the stored label, the other being its inverse name (Q-776, design 3B, F9, amendments A6, A13).
 * `owl:inverseOf` is symmetric, so this is a storage choice, and it keeps the edges a space already stores readable as they are:
 *
 * - one triple (`bothWays` false): its subject, as the schema export writes a pair, unless only the object's label holds data;
 * - the pair stated both ways: the side whose label holds data; with data on both or on neither, the address first in code-point order.
 *
 * `labelsWithData` is what the caller probed (the labels with stored edges); a stored declaration of the space wins before this is asked. Pure.
 */
export function storedSideOfInversePair(
  pair: { readonly subject: InverseSide; readonly object: InverseSide; readonly bothWays: boolean }, labelsWithData: ReadonlySet<string>,
): InverseSide {
  const { subject, object } = pair;
  const data = (side: InverseSide): boolean => labelsWithData.has(side.label);
  if (!pair.bothWays) return data(object) && !data(subject) ? object : subject;
  if (data(subject) !== data(object)) return data(subject) ? subject : object;
  return byCodePoint(subject.iri, object.iri) <= 0 ? subject : object;
}
