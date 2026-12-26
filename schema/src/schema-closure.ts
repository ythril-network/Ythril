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
 * A label hierarchy (`subLabelOf`, `equivalentLabel`, Q-778) is calculated as the types' is (`hierarchy.ts`), so a ring is ignored and named as a
 * type cycle is and a label reads its sub-labels as a type reads its subtypes ({@link LabelReadings.readingOf}). Its contradictions are rows of
 * the same table. It has the types' limit too (`HIERARCHY_SIZE_MAX`, Q-1256): past it a save is refused, and what is stored reads each label by itself.
 *
 * Pure: it imports only that calculation, the type closure's naming, the fixed RDF labels and types, and reads no library and no instance (a leaf of
 * the `./closure` entry with them). A caller resolves a `$ref` before handing a map in; a `$ref` left unresolved declares nothing here. The labels
 * the server writes itself (`reserved`) are the caller's to hand in.
 */
import type { TypeSchema } from './vocabulary.js';
import { RDF_FIXED_LABELS } from './rdf-fixed-definitions.js';
import { ascending, Hierarchy, HIERARCHY_SIZE_MAX, keptByContent, numbered, numbersOf, tooLargeSentence } from './hierarchy.js';
import { byCodePoint, firstOf, q, quoteAll, quoteOthers, REFUSAL_NAMES_MAX } from './names-in-a-refusal.js';
import { namesIn, type EntityAncestors } from './type-closure.js';

/**
 * The fields of a label hierarchy (Q-778), as a type declares them. THE one list: the closure, the meta scope table, the RDF reader and the
 * client's mirror of it read these two names from here (`the-label-hierarchy-fields-have-one-home.test.js`).
 */
export const LABEL_HIERARCHY_FIELDS = Object.freeze(['subLabelOf', 'equivalentLabel'] as const);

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
  /** Whether the hierarchy is past `HIERARCHY_SIZE_MAX`, so each label reads as itself alone (Q-1256). */
  readonly tooLarge: boolean;
}

/** Why a declaration contradicts. */
export type LabelDeclarationReason =
  | 'self' | 'names-a-label' | 'reserved' | 'claimed-twice' | 'inverse-and-symmetric' | 'transitive-and-functional' | 'unequal-endpoints'
  | 'transitive-and-inverse-functional' | 'inverse-functional-and-symmetric' | 'functional-on-inverse-name'
  | 'sub-label-self' | 'sub-label-missing' | 'sub-label-cycle' | 'functional-hierarchy' | 'fixed-in-hierarchy' | 'equivalent-reads-differently'
  | 'endpoints-outside-parent' | 'hierarchy-too-large';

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

/** A {@link LabelDeclarationIssue} without its sentence. */
export type LabelContradiction = Omit<LabelDeclarationIssue, 'message'>;
/** A {@link LabelDeclarationIssue} whose sentence is made when somebody asks for it; rows that say one sentence together follow one another with the same `say`. */
export interface LabelDeclarationRow extends LabelContradiction { readonly say: () => string }
type Visit = (row: LabelDeclarationRow) => void;
/** An issue with its sentence, as a refusal carries it. */
const issueOf = ({ say, ...row }: LabelDeclarationRow): LabelDeclarationIssue => ({ ...row, message: say() });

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
  const issues: LabelDeclarationIssue[] = [];
  if (collection === 'edge') eachOfOneLabel(declaredOf(schema), name, row => { issues.push(issueOf(row)); });
  return issues;
}

/** The rows of {@link typeDeclarationIssues}, one after another. */
function eachOfOneLabel(d: Declared, name: string | undefined, visit: Visit): void {
  if (d.isRef) return;
  const label = name ?? 'this label';
  const shown = name === undefined ? label : q(label);
  if (d.inverseOf !== undefined && name !== undefined && d.inverseOf === name) {
    visit({ label, field: 'inverseOf', reason: 'self',
      say: () => `edge ${shown} declares inverseOf ${shown}, itself: a label that reads the same from both ends is one to declare symmetric: true` });
  }
  // Q-778: a label is its own sub-label and its own equivalent already; naming itself declares nothing and is refused as a slip.
  for (const field of LABEL_HIERARCHY_FIELDS) {
    if (name !== undefined && d[field].includes(name)) {
      visit({ label, field, reason: 'sub-label-self', name,
        say: () => `edge ${shown} declares ${field} ${shown}, itself: a label already reads as itself, so remove it` });
    }
  }
  if (d.inverseOf !== undefined && d.symmetric) {
    visit({ label, field: 'symmetric', reason: 'inverse-and-symmetric',
      say: () => `edge ${shown} declares both inverseOf ${q(d.inverseOf!)} and symmetric: a symmetric label is its own inverse, so declare one of the two` });
  }
  if (d.transitive && d.functional) {
    visit({ label, field: 'transitive', reason: 'transitive-and-functional',
      say: () => `edge ${shown} declares both transitive and functional: a functional label holds one edge per subject, and a transitive one implies an edge to every step of the chain` });
  }
  // Q-773: inverse-functional is functional read from the other end, so OWL 2's reason (§11.2: a simple property only) holds for it too.
  if (d.transitive && d.inverseFunctional) {
    visit({ label, field: 'transitive', reason: 'transitive-and-inverse-functional',
      say: () => `edge ${shown} declares both transitive and inverseFunctional: an inverse-functional label holds one edge per object, and a transitive one implies an edge from every step of the chain` });
  }
  if (d.symmetric && d.inverseFunctional) {
    visit({ label, field: 'inverseFunctional', reason: 'inverse-functional-and-symmetric',
      say: () => `edge ${shown} declares both symmetric and inverseFunctional: a symmetric label reads the same from both ends, so its inverse-functional is its functional: declare functional` });
  }
  if (d.symmetric && d.endpoints !== undefined && !sameMembers(d.endpoints.from, d.endpoints.to)) {
    visit({ label, field: 'symmetric', reason: 'unequal-endpoints',
      say: () => `edge ${shown} declares symmetric with endpoints.from and endpoints.to that differ: a symmetric edge read from its other end must fit both, so the two lists must name the same types` });
  }
}

type HierarchyField = typeof LABEL_HIERARCHY_FIELDS[number];
type Side = 'from' | 'to';
const SIDES: readonly Side[] = ['from', 'to'];
const NO_LABELS: readonly string[] = Object.freeze([]);
const NO_NUMBERS: readonly number[] = Object.freeze([]);

/** One label with the links of it that are read: its parents and its equivalents. */
type Linked = readonly [label: string, parents: readonly string[], equivalents: readonly string[]];

/** The hierarchy `linked` makes, calculated once for one content (`keptByContent`), so the check of a save and the readings of what it stored share it. */
class LabelLines {
  readonly hierarchy: Hierarchy;
  readonly weight: number;

  constructor(copy: unknown) {
    const linked = copy as readonly Linked[], all = new Set<string>();
    for (const [label, parents, equivalents] of linked) for (const name of [label, ...parents, ...equivalents]) all.add(name);
    const { names, ids } = numbered([...all], byCodePoint);
    const up = new Array<readonly number[]>(names.length).fill(NO_NUMBERS), beside = up.slice();
    for (const [label, parents, equivalents] of linked) {
      const i = ids.get(label)!;
      up[i] = numbersOf(ids, parents, i);
      beside[i] = numbersOf(ids, equivalents, i);
    }
    this.hierarchy = new Hierarchy({ names, ids, parents: up, equivalents: beside });
    this.weight = this.hierarchy.size;
  }

  static of(linked: readonly Linked[]): Hierarchy | undefined {
    // The links say the same in every order of the labels, so they are kept in one.
    const inOrder = [...linked].sort(([a], [b]) => (a < b ? -1 : 1));
    return linked.length === 0 ? undefined : keptByContent('edge', inOrder, copy => new LabelLines(copy)).hierarchy;
  }
}

/** The cardinality a label declares, and how a sentence says it. */
const cardinalityOf = (d: Declared): 'functional' | 'inverseFunctional' | undefined => (d.functional ? 'functional' : d.inverseFunctional ? 'inverseFunctional' : undefined);
const inWords = (cardinality: 'functional' | 'inverseFunctional'): string => (cardinality === 'functional' ? 'functional' : 'inverse-functional');

/**
 * Every contradicting declaration of an edge-type map: each type's own ({@link typeDeclarationIssues}), and those across labels: an inverse
 * name that is already a label of the map, a name two or more labels claim (every claimant), a name the server writes itself (`reserved`),
 * and the label hierarchy's (Q-778, design c, A6), each at the label that makes it:
 * - `fixed-in-hierarchy`: a fixed RDF label or one the server writes (`reserved`) is neither end of a hierarchy, by NAME whatever the RDF switch
 *   says (with RDF off `sameAs` is no key, and would otherwise read as merely missing);
 * - `sub-label-missing`: a name that is no label key of the map (an inverse name is none: a hierarchy joins stored relationships);
 * - `sub-label-cycle`: every label on a ring of `subLabelOf` (through equivalents too);
 * - `hierarchy-too-large`: every label that joins a hierarchy past `HIERARCHY_SIZE_MAX` (Q-1256);
 * - `functional-hierarchy`: a functional or inverse-functional label with a sub-label or an equivalent, named at BOTH labels, each naming the
 *   other: the declarer at its hierarchy field, the functional label at its cardinality (or, declaring no link, at the link's field);
 * - `equivalent-reads-differently`: an equivalent that differs in `symmetric` or `transitive`, so one class reads one way;
 * - `endpoints-outside-parent`: a sub-label whose ends its parent does not allow ({@link LabelContradictions.endpointsOutside}).
 * A label's naming itself is the type's own (`sub-label-self`, {@link typeDeclarationIssues}).
 *
 * `entityAncestorsOf` answers an endpoint type's ancestors (the space's type closure), so a sub-label's endpoint that is a subtype of its parent's is
 * within it; without it only the parent's own types are. A `$ref` type is not judged: the caller resolves it first, or it declares nothing.
 *
 * They are given one at a time ({@link each}) and their sentences are made on demand, since a schema can hold far more of them than an answer says.
 */
export class LabelContradictions {
  /** What every label declares, a `$ref` nobody resolved among them. */
  readonly all = new Map<string, Declared>();
  /** The labels that name a parent or an equivalent that is read. */
  private readonly linked: Linked[] = [];
  private readonly stated: Hierarchy | undefined;
  /** Whether the hierarchy is past the limit: its own size, with the types above the ends that are held against a parent's. */
  readonly tooLarge: boolean;
  private readonly ends = new Map<string, Partial<Record<Side, ReadonlySet<unknown>>>>();
  private byInverseName: Map<string, string[]> | undefined;

  constructor(
    edgeTypes: Readonly<Record<string, unknown>> | undefined, private readonly reserved: ReadonlySet<string>, private readonly entityAncestorsOf: EntityAncestors,
  ) {
    for (const [label, schema] of Object.entries(edgeTypes ?? {})) this.all.set(label, declaredOf(schema));
    for (const [label, d] of this.all) {
      const parents = this.read(label, d, 'subLabelOf'), equivalents = this.read(label, d, 'equivalentLabel');
      if (parents.length > 0 || equivalents.length > 0) this.linked.push([label, parents, equivalents]);
    }
    this.stated = LabelLines.of(this.linked);
    this.tooLarge = this.stated !== undefined && (this.stated.tooLarge || this.stated.size + this.typesAboveEnds() > HIERARCHY_SIZE_MAX);
  }

  /** Whether both labels are on one ring of parents, which is known whatever the size is. */
  areOnOneRing(a: string, b: string): boolean {
    return this.stated?.areOnOneRing(a, b) === true;
  }

  /** Every contradiction, one after another: each label's own and its inverse name, the names claimed twice, then the hierarchy's. */
  each(visit: Visit): void {
    const claimants = new Map<string, string[]>();
    for (const [label, d] of this.all) {
      if (d.isRef) continue;
      eachOfOneLabel(d, label, visit);
      if (d.inverseOf === undefined || d.inverseOf === label || this.inverseTaken(label, d.inverseOf, visit)) continue;
      const held = claimants.get(d.inverseOf);
      if (held) held.push(label); else claimants.set(d.inverseOf, [label]);
    }
    for (const [inv, labels] of claimants) {
      if (labels.length <= 1) continue;
      const say = (): string => `edges ${firstOf(labels.slice(0, REFUSAL_NAMES_MAX).map(q), ' and ', labels.length)} each declare inverseOf ${q(inv)}: an inverse name reads as one label backwards, so only one of them may claim it`;
      for (const label of labels) visit({ label, field: 'inverseOf', reason: 'claimed-twice', name: inv, say });
    }
    for (const [label, d] of this.all) if (!d.isRef) for (const field of LABEL_HIERARCHY_FIELDS) this.unreadable(label, d, field, visit);
    this.onRings(visit);
    if (this.tooLarge) this.pastTheLimit(visit);
    for (const [label, d] of this.all) if (!d.isRef && !this.isFixed(label)) this.withTheOther(label, d, visit);
  }

  /**
   * The hierarchy without the fields `without` names (`edge:<label>.<field>`): what the readings read. `undefined` when no link is left, or past the limit.
   */
  hierarchyWithout(without: ReadonlySet<string>): Hierarchy | undefined {
    if (this.tooLarge) return undefined;
    const kept = (label: string, field: HierarchyField, names: readonly string[]): readonly string[] => (without.has(declarationPlace({ label, field })) ? NO_LABELS : names);
    return LabelLines.of(this.linked.map(([label, parents, equivalents]): Linked => [label, kept(label, 'subLabelOf', parents), kept(label, 'equivalentLabel', equivalents)])
      .filter(([, parents, equivalents]) => parents.length > 0 || equivalents.length > 0));
  }

  /** Each hierarchy field that is read, as `edge:<label>.<field>`: what a hierarchy past the limit leaves unread. */
  linkedFields(): string[] {
    return this.linked.flatMap(([label, parents, equivalents]) => [
      ...(parents.length > 0 ? [declarationPlace({ label, field: 'subLabelOf' })] : []), ...(equivalents.length > 0 ? [declarationPlace({ label, field: 'equivalentLabel' })] : [])]);
  }

  private isFixed(label: string): boolean { return RDF_FIXED_LABELS.includes(label) || this.reserved.has(label); }

  /** The names `field` of `label` joins it with, as far as they are read: a field that joins a fixed label is not, and a missing name costs only itself. */
  private read(label: string, d: Declared, field: HierarchyField): readonly string[] {
    const names = d[field].filter(n => n !== label);
    if (names.length === 0 || (!d.isRef && (this.isFixed(label) || names.some(n => this.isFixed(n))))) return NO_LABELS;
    return names.filter(n => this.all.has(n));
  }

  /** An inverse name that cannot be one: a label of the map, or a name the server writes itself. Answers whether it is. */
  private inverseTaken(label: string, inv: string, visit: Visit): boolean {
    const named = this.all.get(inv), at = { label, field: 'inverseOf', name: inv } as const;
    if (named && !named.isRef && (named.functional || named.inverseFunctional)) {
      // Q-773: an inverse name is never a key of its own, so this is the one shape in which a cardinality is declared "on" it: name the stored
      // label, the one place the rule can be declared, and the rule it is there.
      const [said, means] = named.functional ? ['functional', 'inverseFunctional'] : ['inverse-functional', 'functional'];
      visit({ ...at, reason: 'functional-on-inverse-name',
        say: () => `${q(inv)} is the inverse name of ${q(label)}: a ${said} ${q(inv)} is a${means === 'functional' ? '' : 'n'} ${means === 'functional' ? 'functional' : 'inverse-functional'} ${q(label)}; declare ${means}: true on ${q(label)} and remove the type ${q(inv)}` });
    } else if (named) {
      visit({ ...at, reason: 'names-a-label',
        say: () => `edge ${q(label)} declares inverseOf ${q(inv)}, which is already an edge label of this schema: one relationship is one label read from both ends, so declare it on one of the two` });
    } else if (this.reserved.has(inv)) {
      visit({ ...at, reason: 'reserved', say: () => `edge ${q(label)} declares inverseOf ${q(inv)}, a label the server writes itself: it cannot also be read as ${q(label)} backwards` });
    } else return false;
    return true;
  }

  /** A hierarchy field that joins a label the server fixes, or names one the map does not hold. */
  private unreadable(label: string, d: Declared, field: HierarchyField, visit: Visit): void {
    const names = d[field].filter(n => n !== label);
    if (names.length === 0) return;
    const fixed = this.isFixed(label) ? [label] : names.filter(n => this.isFixed(n));
    if (fixed.length > 0) {
      visit({ label, field, reason: 'fixed-in-hierarchy', name: firstByCodePoint(this.isFixed(label) ? names : fixed),
        say: () => `edge ${q(label)} declares ${field} ${quoteAll(names)}, but ${quoteAll(fixed)} ${fixed.length === 1 ? 'is a label' : 'are labels'} the server fixes or writes itself: such a label is neither end of a label hierarchy` });
      return;
    }
    const missing = names.filter(n => !this.all.has(n));
    if (missing.length === 0) return;
    visit({ label, field, reason: 'sub-label-missing', name: firstByCodePoint(missing), say: () => {
      // An inverse name is read backwards from its stored label, so the sentence names that label: the one a hierarchy can join.
      const said: string[] = [];
      let inverses = 0;
      for (const n of missing) {
        const stored = this.storedUnder(n);
        inverses += stored.length;
        for (const s of stored.slice(0, REFUSAL_NAMES_MAX - said.length)) said.push(`${q(n)} is the inverse name of ${q(s)}`);
      }
      return `edge ${q(label)} declares ${field} ${quoteAll(missing)}, which ${missing.length === 1 ? 'is no edge label' : 'are no edge labels'} of this schema${inverses > 0 ? ` (${firstOf(said, '; ', inverses)})` : ''}: a hierarchy joins declared labels, so declare ${missing.length === 1 ? 'it' : 'them'} first`;
    } });
  }

  /** The labels that declare `inverseName` as theirs. */
  private storedUnder(inverseName: string): readonly string[] {
    if (!this.byInverseName) {
      this.byInverseName = new Map();
      for (const [label, { isRef, inverseOf }] of this.all) {
        if (isRef || inverseOf === undefined) continue;
        const held = this.byInverseName.get(inverseOf);
        if (held) held.push(label); else this.byInverseName.set(inverseOf, [label]);
      }
    }
    return this.byInverseName.get(inverseName) ?? NO_LABELS;
  }

  /** Every label on a ring of parents, named with the others on it. */
  private onRings(visit: Visit): void {
    for (const ring of this.stated?.rings ?? []) {
      const names = ring.map(i => this.stated!.names[i]!), others = quoteOthers(names);
      for (const label of names) {
        visit({ label, field: 'subLabelOf', reason: 'sub-label-cycle', name: names[0] === label ? names[1]! : names[0]!,
          say: () => `edge ${q(label)} is on a subLabelOf cycle with ${others(label)}: labels that are each other's sub-labels read as one, so declare equivalentLabel instead` });
      }
    }
  }

  /** Every label that joins a hierarchy past the limit, since each is part of what is too much. */
  private pastTheLimit(visit: Visit): void {
    const say = (): string => tooLargeSentence('edge labels', 'inherited labels and the types above their endpoints',
      'Shorten long lines of sub-labels, name the parent\'s own types as the endpoints of its sub-labels, or split the types over two spaces');
    for (const [label, parents] of this.linked) visit({ label, field: parents.length > 0 ? 'subLabelOf' : 'equivalentLabel', reason: 'hierarchy-too-large', say });
  }

  /** What `label` contradicts in a label it names as its parent or its equivalent. */
  private withTheOther(label: string, d: Declared, visit: Visit): void {
    const joined = (field: HierarchyField): Array<readonly [string, Declared]> => (d[field].length === 0 ? [] : d[field]
      .filter(n => n !== label && !this.isFixed(n) && this.all.get(n)?.isRef === false).sort(byCodePoint).map(n => [n, this.all.get(n)!] as const));
    const parents = joined('subLabelOf'), told = new Set<string>();
    for (const [parent, p] of parents) {
      const card = cardinalityOf(p);
      if (card !== undefined) {
        told.add(parent);
        visit({ label, field: 'subLabelOf', reason: 'functional-hierarchy', name: parent,
          say: () => `edge ${q(label)} declares subLabelOf ${q(parent)}, which is ${inWords(card)}: a functional label has no sub-label, since each sub-label's edges would count against it; declare ${q(label)} beside it instead` });
        visit({ label: parent, field: card, reason: 'functional-hierarchy', name: label,
          say: () => `edge ${q(parent)} is ${inWords(card)} and ${q(label)} declares it as its parent: a functional label has no sub-label, so remove one of the two` });
      }
      if (this.endpointsOutside(label, parent)) {
        visit({ label, field: 'subLabelOf', reason: 'endpoints-outside-parent', name: parent,
          say: () => `edge ${q(label)} declares subLabelOf ${q(parent)}, but its endpoints are not among ${q(parent)}'s: every ${q(label)} edge is a ${q(parent)} edge, so declare endpoints whose every type is one of ${q(parent)}'s or a subtype of one` });
      }
    }
    const mine = cardinalityOf(d);
    for (const [other, o] of joined('equivalentLabel')) {
      const theirs = cardinalityOf(o), at = { label, field: 'equivalentLabel', name: other } as const;
      if (mine !== undefined || theirs !== undefined) {
        const functional = mine !== undefined ? label : other;
        // Two labels that each name the other say one thing twice: what the first of them has told is not told again.
        const before = o.equivalentLabel.includes(label) && this.isBefore(other, label);
        if (!before || mine !== undefined) visit({ ...at, reason: 'functional-hierarchy',
          say: () => `edge ${q(label)} declares equivalentLabel ${q(other)}, and ${q(functional)} is functional or inverse-functional: a functional label has no equivalent, so declare the two apart` });
        if (theirs === undefined ? !before : !told.has(other)) visit({ label: other, field: theirs ?? 'equivalentLabel', reason: 'functional-hierarchy', name: label,
          say: () => `edge ${q(other)} is declared equivalent to ${q(label)}, and ${q(functional)} is functional or inverse-functional: a functional label has no equivalent, so remove one of the two` });
      } else if (d.symmetric !== o.symmetric || d.transitive !== o.transitive) {
        visit({ ...at, reason: 'equivalent-reads-differently',
          say: () => `edge ${q(label)} declares equivalentLabel ${q(other)}, but the two differ in symmetric or transitive: equivalent labels read as one, so declare both alike` });
      }
    }
  }

  private places: Map<string, number> | undefined;
  /** Whether `a` stands before `b` in the map. */
  private isBefore(a: string, b: string): boolean {
    this.places ??= new Map([...this.all.keys()].map((label, i) => [label, i]));
    return this.places.get(a)! < this.places.get(b)!;
  }

  /** The types `label` lists on `side`, each once; `undefined` when it lists none. */
  private endsOf(label: string, side: Side): ReadonlySet<unknown> | undefined {
    const held = this.ends.get(label) ?? {};
    if (!(side in held)) {
      const listed = this.all.get(label)?.endpoints?.[side];
      held[side] = Array.isArray(listed) ? new Set(listed.map(m => withoutEntityPrefix(m))) : undefined;
      this.ends.set(label, held);
    }
    return held[side];
  }

  /** How many types stand above the ends of the sub-labels that their parents do not list themselves: what holding them against the parents reads. */
  private typesAboveEnds(): number {
    let above = 0;
    for (const [label, parents] of this.linked) for (const parent of parents) for (const side of SIDES) {
      const within = this.endsOf(parent, side), mine = within && this.endsOf(label, side);
      for (const t of mine ?? []) if (typeof t === 'string' && !within!.has(t)) above += this.entityAncestorsOf(t).length;
    }
    return above;
  }

  /** Whether a sub-label lists no types on a side where its parent lists some, or lists what is no name: it leaves its parent, whatever lies above its types. */
  leavesASideOpen(label: string, parent: string): boolean {
    return SIDES.some((side) => {
      if (!this.endsOf(parent, side)) return false;
      const mine = this.endsOf(label, side);
      return !mine || [...mine].some(t => typeof t !== 'string');
    });
  }

  /**
   * Whether a sub-label's endpoints leave its parent's: on each side the parent lists, the sub-label lists types too, each one of the parent's or a
   * subtype of one. A side the parent leaves open binds nothing; a sub-label that lists none under a parent that lists some leaves it. While the entity
   * types inherit too much to be read, or the labels do, nobody can say what a type lies below, so an end the parent does not list is not judged.
   * The types are asked for such an end only: to ask whether they can be read is to read them all.
   */
  private endpointsOutside(label: string, parent: string): boolean {
    if (this.leavesASideOpen(label, parent)) return true;
    return SIDES.some((side) => {
      const within = this.endsOf(parent, side), mine = within && this.endsOf(label, side);
      for (const t of mine ?? []) {
        if (typeof t !== 'string' || within!.has(t)) continue;
        if (this.tooLarge || this.entityAncestorsOf.areTooLarge?.() === true) return false;
        if (!this.entityAncestorsOf(t).some(a => within!.has(a))) return true;
      }
      return false;
    });
  }
}

/** The first of `names` in code-point order. */
const firstByCodePoint = (names: readonly string[]): string => names.reduce((a, b) => (byCodePoint(b, a) < 0 ? b : a));

/** Every contradicting declaration of an edge-type map ({@link LabelContradictions}), each with its sentence. */
export function labelDeclarationIssues(
  edgeTypes: Readonly<Record<string, unknown>> | undefined, reserved: ReadonlySet<string> = new Set(), entityAncestorsOf: EntityAncestors = () => NO_LABELS,
): LabelDeclarationIssue[] {
  const issues: LabelDeclarationIssue[] = [];
  new LabelContradictions(edgeTypes, reserved, entityAncestorsOf).each(row => { issues.push(issueOf(row)); });
  return issues;
}

const CARDINALITY_FIELDS: ReadonlySet<LabelDeclarationIssue['field']> = new Set(['functional', 'inverseFunctional']);

/** The name an issue drops or ignores: `edge:<label>.<field>`. */
export const declarationPlace = (issue: Pick<LabelDeclarationIssue, 'label' | 'field'>): string => `edge:${issue.label}.${issue.field}`;

/**
 * The places a tolerant reader drops for `issues`: each issue's place, but never a functional label's cardinality in a `functional-hierarchy`
 * pair (its partner's hierarchy field goes, which settles both), so a hierarchy that contradicts a cardinality never costs the write guard.
 * One exception, by A7: where the receiver HOLDS the hierarchy and the incoming map introduces the cardinality (`functional: true` on a held
 * parent), `settledAgainstHeld` (space-meta.ts) has already taken the introduced cardinality out, so the held hierarchy stays.
 */
export function placesToDrop(issues: readonly LabelContradiction[]): string[] {
  return [...new Set(issues.filter(isDropped).map(declarationPlace))];
}
const isDropped = (issue: LabelContradiction): boolean => !(issue.reason === 'functional-hierarchy' && CARDINALITY_FIELDS.has(issue.field));

/**
 * The contradictions a LAYER of edge types holds alone. Two reasons are not a layer's to judge: a hierarchy's target may come with another layer or the own
 * definitions (Q-778, A7), and the limit is this release's, not the schema's (Q-1256).
 */
export function layerContradictions(edgeTypes: Readonly<Record<string, unknown>>, reserved: ReadonlySet<string>, entityAncestorsOf: EntityAncestors): LabelContradiction[] {
  const issues: LabelContradiction[] = [];
  new LabelContradictions(edgeTypes, reserved, entityAncestorsOf).each(({ label, field, reason, name }) => {
    if (reason !== 'sub-label-missing' && reason !== 'hierarchy-too-large') issues.push(name === undefined ? { label, field, reason } : { label, field, reason, name });
  });
  return issues;
}

/**
 * What of an incoming map contradicts, ACROSS labels, a label the reader holds unchanged (`stays`), and is not held itself: the part the incoming map
 * introduced, so it goes and the held declaration stays (Q-775 fix round 3, Ha; Q-778, A7). `issues` are the map's contradictions.
 * - a name that is already a label, or one a functional label takes: the label of that name;
 * - a name claimed twice: the `inverseOf` of each claimant that is not held;
 * - a ring: every ring field of a label that is not held, whichever member the held one names (Q-778 R2);
 * - a pair (a functional hierarchy): the field named at the other label;
 * - else what the other label declares that the held one is judged by: an equivalent's differing `symmetric` or `transitive`, a parent's `endpoints`.
 */
export function introducedAgainstHeld(
  issues: readonly LabelContradiction[], edges: Readonly<Record<string, unknown>>, stays: (label: string) => boolean,
): { readonly labels: ReadonlySet<string>; readonly fields: ReadonlySet<string> } {
  const labels = new Set<string>(), fields = new Set<string>(), heldClaims = new Set<string>();
  let holdsRing = false;
  const pairKey = (reason: string, label: string, name: string): string => `${reason}\u0000${label}\u0000${name}`;
  let pairs: Map<string, string[]> | undefined;
  const namedAtTheOther = ({ reason, label, name }: LabelContradiction): readonly string[] => {
    if (!pairs) {
      pairs = new Map();
      for (const o of issues) {
        if (o.name === undefined) continue;
        const key = pairKey(o.reason, o.label, o.name), held = pairs.get(key);
        if (held) held.push(declarationPlace(o)); else pairs.set(key, [declarationPlace(o)]);
      }
    }
    return pairs.get(pairKey(reason, name!, label)) ?? NO_LABELS;
  };
  for (const issue of issues) {
    const { reason, label, name } = issue;
    if (name === undefined || !stays(label)) continue;
    if (reason === 'sub-label-cycle') { holdsRing = true; continue; }
    if (reason === 'claimed-twice') { heldClaims.add(name); continue; }
    if (stays(name) || !Object.hasOwn(edges, name)) continue;
    if (reason === 'names-a-label' || reason === 'functional-on-inverse-name') { labels.add(name); continue; }
    const other = edges[name] as object | null;
    const declares = (field: string): boolean => typeof other === 'object' && other !== null && Object.hasOwn(other, field);
    if (reason === 'equivalent-reads-differently') {
      // A differing flag is what the incoming map introduced, also when the pair is declared both ways (the issue is then named at each label, and the
      // pair says nothing of which field is new): the flag goes, the held equivalents stay (Q-778 R3).
      const theirs = declaredOf(other), mine = declaredOf(edges[label]);
      const flags = (['symmetric', 'transitive'] as const).filter(f => theirs[f] !== mine[f] && declares(f));
      for (const field of flags) fields.add(declarationPlace({ label: name, field }));
      if (flags.length > 0) continue;
    } else if (reason !== 'functional-hierarchy' && reason !== 'endpoints-outside-parent') continue;
    const pair = namedAtTheOther(issue);
    for (const place of pair) fields.add(place);
    if (pair.length === 0 && reason === 'endpoints-outside-parent' && declares('endpoints')) fields.add(`edge:${name}.endpoints`);
  }
  for (const o of issues) {
    const settled = o.reason === 'sub-label-cycle' ? holdsRing : o.reason === 'claimed-twice' && heldClaims.has(o.name!);
    if (settled && !stays(o.label)) fields.add(declarationPlace(o));
  }
  return { labels, fields };
}

/**
 * The readings of an edge-type map. TOLERANT: a declaration {@link labelDeclarationIssues} flags is ignored and named in `ignored`, never
 * thrown, so a contradiction that reaches an effective meta (two network layers that each pass alone, merged) changes no reading.
 */
export function labelReadings(
  edgeTypes: Readonly<Record<string, TypeSchema | undefined>> | undefined, reserved: ReadonlySet<string> = new Set(), entityAncestorsOf: EntityAncestors = () => NO_LABELS,
): LabelReadings {
  const contradictions = new LabelContradictions(edgeTypes, reserved, entityAncestorsOf), { tooLarge } = contradictions;
  const dropped = new Set<string>(tooLarge ? contradictions.linkedFields() : []), unread = new Set<string>();
  contradictions.each((row) => {
    if (!isDropped(row)) return;
    dropped.add(declarationPlace(row));
    // A missing target is not read, and the rest of its field still is: it comes to life when the label arrives (A7).
    if (row.reason !== 'sub-label-missing') unread.add(declarationPlace(row));
  });
  const readings = new Map<string, LabelReading>();
  const hierarchy = labelHierarchyOf(contradictions, unread, label => readings.get(label)?.symmetric === true);
  const inverseOf = new Map<string, string>();
  const symmetric: string[] = [];
  const functionalLabels = new Set<string>();
  for (const [label, d] of contradictions.all) {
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
    ...hierarchy,
    ignored,
    tooLarge,
  };
}

/** The answers of a label hierarchy without the fields `unread`, each made once per label the map declares. */
function labelHierarchyOf(
  contradictions: LabelContradictions, unread: ReadonlySet<string>, isSymmetric: (label: string) => boolean,
): Pick<LabelReadings, 'readingOf' | 'superOf' | 'readFromBothEnds'> {
  const memo = new Map<string, readonly string[]>(), membersOf = new WeakMap<readonly string[], ReadonlySet<string>>();
  let hierarchy: Hierarchy | undefined, isMade = false;
  // Only a declared label is held, so the memo is bounded by the schema, never by what a caller asks.
  const answer = (ask: string, label: string, make: (h: Hierarchy, id: number) => readonly number[], without: () => readonly string[]): readonly string[] => {
    if (!contradictions.all.has(label)) return without();
    const key = `${ask}\u0000${label}`, held = memo.get(key);
    if (held) return held;
    if (!isMade) { hierarchy = contradictions.hierarchyWithout(unread); isMade = true; }
    const h = hierarchy, id = h?.ids.get(label);
    const out = h === undefined || id === undefined ? without() : Object.freeze(make(h, id).map(i => h.names[i]!));
    memo.set(key, out);
    return out;
  };
  const superOf = (label: string): readonly string[] => answer('s', label, (h, i) => ascending([...h.above(i), ...h.alike(i).filter(x => x !== i)]), () => NO_LABELS);
  const symmetricFrom = new Map<string, readonly string[]>();
  return {
    readingOf: label => answer('r', label, (h, i) => ascending([...h.alike(i), ...h.under(i)]), () => Object.freeze([label])),
    superOf,
    readFromBothEnds: (member, reading) => {
      let members = membersOf.get(reading);
      if (!members) { members = new Set(reading); if (Object.isFrozen(reading)) membersOf.set(reading, members); }
      let symmetric = symmetricFrom.get(member);
      if (!symmetric) {
        symmetric = [member, ...superOf(member)].filter(isSymmetric);
        if (contradictions.all.has(member)) symmetricFrom.set(member, symmetric);
      }
      return symmetric.some(x => members.has(x));
    },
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
