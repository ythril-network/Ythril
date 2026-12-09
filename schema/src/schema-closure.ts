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
 * A leaf: pure, imports nothing but types, and reads no library and no instance. A caller resolves a `$ref` before handing a map in; a `$ref`
 * left unresolved declares nothing here. The labels the server writes itself (`reserved`) are the caller's to hand in.
 */
import type { TypeSchema } from './vocabulary.js';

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
  /** Each declaration the readings ignore, as `edge:<label>.<field>`: what {@link labelDeclarationIssues} found. */
  readonly ignored: readonly string[];
}

/** Why a declaration contradicts. */
export type LabelDeclarationReason =
  | 'self' | 'names-a-label' | 'reserved' | 'claimed-twice' | 'inverse-and-symmetric' | 'transitive-and-functional' | 'unequal-endpoints'
  | 'transitive-and-inverse-functional' | 'inverse-functional-and-symmetric' | 'functional-on-inverse-name';

/** One contradicting declaration: the label that makes it, the field to refuse or drop, why, and the sentence a refusal says. */
export interface LabelDeclarationIssue {
  readonly label: string;
  /** The field refused or dropped. `functional` is the union's for a row that refuses it (D-80's edge-end row), none yet. */
  readonly field: 'inverseOf' | 'symmetric' | 'transitive' | 'inverseFunctional' | 'functional';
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
    inverseFunctional: o['inverseFunctional'] === true,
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

/** A name as a refusal quotes it. */
export const q = (name: string): string => JSON.stringify(name);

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
    ignored,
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
