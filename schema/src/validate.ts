/**
 * The one call an app makes to ask "would Ythril store this space meta?" — offline, with no instance, and with the server's own words.
 *
 * ## What it prevents
 *
 * An app that writes a schema (a space template, a generator, a flow) learned whether it was valid only when an instance answered
 * 400 — at deploy time, on a live space. A hand-made mirror of the validator in the app's own repository drifts from the server on the
 * first change to either, and nothing in either repository can see the drift. This runs the server's parse, unchanged: the same bodies,
 * the same CEL rule checks, the same refusal text, and — when the app hands in the library entries it references — the same `$ref`
 * checks the server makes before it stores a meta (an entry that does not exist, an entry filed under another kind).
 *
 * It is DRY: it stores nothing, reads no config, and answers what `parseSpaceMeta` answers, plus the two library refusals — which are
 * {@link libraryRefRefusal}, the one `$ref` refusal every Ythril door that stores or dry-runs a schema calls.
 */
import { withSchemaLibrary, currentSchemaLibrary, type SchemaLibraryEntryLike } from './library.js';
import {
  parseSpaceMeta, findBrokenLibraryRefs, brokenRefsError, findWrongKindLibraryRefs, wrongKindRefsError, FAILED_PARTS_MAX, type MetaParse, TypeSchemasZ,
} from './space-meta.js';
import {
  LabelContradictions, typeDeclarationIssues, type LabelContradiction, type LabelDeclarationIssue, type LabelDeclarationReason, type LabelDeclarationRow,
} from './schema-closure.js';
import {
  TypeRelations, entityAncestorsIn, relationTargetsOf, declaredRelationFields, PROPERTY_PLACE, REASONS_IN_THE_LINES, RELATION_KINDS,
  type EntityAncestors, type TypeRelationReason, type TypeRelationRow,
} from './type-closure.js';
import { lineKept } from './hierarchy.js';
import { firstOf, q, REFUSAL_NAMES_MAX } from './names-in-a-refusal.js';
import { objectOf } from './plain-object.js';
import { firstParts, RefusalRows, REFUSAL_ROWS_MAX } from './refusal-rows.js';
import { withRdfFixedDefinitions, isFixedDefinition, RDF_FIXED_LABELS, rdfIsOn } from './rdf-fixed-definitions.js';
import { typeRuleIssues, rulesIn, MAX_APPLICABLE_RULES } from './rules.js';
import type { PropertySchema, TypeSchema } from './vocabulary.js';
import { libraryEntryNameOf } from './library-ref-name.js';
import type { z } from 'zod';
import { isDeepStrictEqual } from 'node:util';

/**
 * The `$ref` refusal: whether `typeSchemas` references a library entry that does not exist, or one filed under another kind than the
 * type that references it — `{ message, failed }` with the refusal Ythril answers (at 422), or `null` when every reference holds.
 * Broken references are asked first: a missing entry has no kind to compare.
 *
 * ## What it prevents
 *
 * The sequence — find the broken refs, say so; find the wrong-kind refs, say so — was written at five doors, two of them with the
 * sentence typed out by hand, and one door that claimed to refuse what a save refuses did not run it at all. It is written here once;
 * the finders and their wording are package-internal, so a door cannot assemble a sixth copy from them.
 *
 * `library` is the entries the references are read against; absent, the library a parse would read now (scoped, else installed — and
 * with neither, the read throws "no schema library installed").
 */
export function libraryRefRefusal(
  typeSchemas: z.infer<typeof TypeSchemasZ> | Readonly<Record<string, Readonly<Record<string, unknown>> | undefined>> | undefined,
  library?: readonly SchemaLibraryEntryLike[],
): { message: string; failed: string[] } | null {
  if (!typeSchemas) return null;
  const entries = library ?? currentSchemaLibrary();
  const map = typeSchemas as z.infer<typeof TypeSchemasZ>;
  const broken = findBrokenLibraryRefs(map, entries);
  if (broken.length > 0) return { message: brokenRefsError(broken), failed: broken.map(name => `$ref — ${name}`) };
  const wrong = findWrongKindLibraryRefs(map, entries);
  if (wrong.length > 0) return { message: wrongKindRefsError(wrong), failed: wrong.map(w => `${w.kind}:${w.type} — $ref`) };
  return null;
}

type TypeSchemaMap = z.infer<typeof TypeSchemasZ> | Readonly<Record<string, Readonly<Record<string, unknown>> | undefined>> | undefined;

/** The RDF switch a save is judged by: as the space had it before the write, and as the write leaves it. */
export interface RdfSwitch { readonly before: boolean; readonly after: boolean }

/** How {@link typeSchemasRefusal} reads. */
export interface TypeSchemasRefusalOptions {
  /** The library entries the `$ref`s are read against and resolved from; absent, the library a parse would read now. */
  library?: readonly SchemaLibraryEntryLike[];
  /** The edge labels the server writes itself: no inverse may name one. */
  reserved?: ReadonlySet<string>;
  /** The whole map as the write leaves it, when the write names only part of it (a merge, one type): the declarations are judged on it. */
  after?: TypeSchemaMap;
  /** The map before the write: a contradiction it already held is not this write's (a library edit or two merged layers made it, U8). */
  before?: TypeSchemaMap;
  /**
   * The edge types the space's network layers declare, for a door that judges the own definitions alone (`after` is the own map): laid under
   * the own edge types in the label judgement, so an own sub-label of a label only a layer declares is no `sub-label-missing` (Q-778 A7).
   * Absent for a door whose `after` already is the map the space runs.
   */
  layerEdges?: Readonly<Record<string, unknown>> | undefined;
  /**
   * REQUIRED, so every door says it (Q-769/Q-770): a NEW or CHANGED type relation is refused while RDF is off, an own `sameAs` while it is
   * on, and `before` is judged under the switch BEFORE the write. A relation a switch-off keeps unchanged is plain data while RDF is off
   * (Q-1069), not this write's to refuse.
   */
  rdf: RdfSwitch;
}

/** The code of the refusal of type relations that contradict (a cycle, a disjointness, a dangling target, a target of another kind, ...). */
export const TYPE_RELATION_REFUSED = 'type_relation_refused';

/**
 * One refused relation, as the wire says it: the kind, the type that declares it, the field (a relation field, or `propertySchemas.<name>`
 * for a property the hierarchy gives two meanings), why, and the other type it names when it names one. Ids and codes only: the client words
 * it in the reader's language (`type-relation-words.ts`), so no sentence rides in it.
 */
export interface TypeRelationCause {
  readonly kind: string;
  readonly type: string;
  readonly field: string;
  readonly reason: TypeRelationReason;
  readonly other?: string;
}

/** What `type_relation_refused` names: the relations the write left contradicting, each one cause, the first {@link REFUSAL_ROWS_MAX} of them. */
export interface TypeRelationCauses {
  readonly relations: readonly TypeRelationCause[];
  /** How many causes there are, those the list leaves out among them. */
  readonly total: number;
}

/** The code of the refusal of edge-label declarations that contradict (Q-775), with any relations the same save left contradicting. */
export const LABEL_DECLARATION_REFUSED = 'label_declaration_refused';

/**
 * One refused label declaration, as the wire says it: the label that makes it, the field, why, and the name it names when it names one (an
 * inverse name). The `LabelDeclarationIssue` without its sentence, as {@link TypeRelationCause} is the relation issue without its own: the
 * client finds the field by `declarationPlace` and words the reason in the reader's language.
 */
export interface LabelDeclarationCause {
  readonly label: string;
  readonly field: LabelDeclarationIssue['field'];
  readonly reason: LabelDeclarationReason;
  readonly other?: string;
}

/**
 * What `label_declaration_refused` names: the label declarations the write left contradicting, and, when the same save left relations
 * contradicting too, those beside them (so one refusal names the causes of both, Q-769's rule): the first {@link REFUSAL_ROWS_MAX} together, the
 * labels before the relations, which are absent when the labels leave them no row.
 */
export interface LabelDeclarationCauses {
  readonly labels: readonly LabelDeclarationCause[];
  readonly relations?: readonly TypeRelationCause[];
  /** How many causes there are of both, those the lists leave out among them. */
  readonly total: number;
}

/**
 * A save refusal: the message (its first sentences, and how many more there are), the first {@link REFUSAL_ROWS_MAX} failing parts and how many fail (`parts`), and,
 * for label declarations or for relations that contradict, its code and causes. A refusal that holds a part no cause names (an inherited rule, U-7; an own
 * definition of a fixed label) has no code: its prose stands, so a code never hides a part a client cannot word. The causes carry no member named `issues`:
 * a client reads that as zod issues.
 */
export type TypeSchemasRefusal = { message: string; failed: string[]; parts: number } & (
  | { code?: undefined; causes?: undefined }
  | { code: typeof TYPE_RELATION_REFUSED; causes: TypeRelationCauses }
  | { code: typeof LABEL_DECLARATION_REFUSED; causes: LabelDeclarationCauses }
);

/** The causes any coded refusal carries: the one type a door's refusal body names, so a code added here reaches every door's type. */
export type TypeSchemasRefusalCauses = NonNullable<TypeSchemasRefusal['causes']>;

/**
 * The body every door answers a refusal of {@link typeSchemasRefusal} with: the sentence as `error`, and the code and causes when the
 * refusal has them. THE one place a refusal becomes a body (`every-schema-save-door-asks-the-label-declaration-refusal.test.js` holds it),
 * so a door that wrote `{ error: refusal.message }` by hand, and dropped the code a client words the refusal by, cannot be written.
 */
export function typeSchemasRefusalBody(refusal: TypeSchemasRefusal): { error: string; code?: string; causes?: TypeSchemasRefusalCauses } {
  return refusal.code === undefined ? { error: refusal.message } : { error: refusal.message, code: refusal.code, causes: refusal.causes };
}

type ResolvedMap = Record<string, Record<string, unknown>>;

/** Each kind's map of `typeSchemas` with every `$ref` replaced by its library definition (a `$ref` to no entry declares nothing). */
function resolvedMap(typeSchemas: TypeSchemaMap, library: readonly SchemaLibraryEntryLike[]): ResolvedMap | undefined {
  if (!typeSchemas) return undefined;
  const out: ResolvedMap = {};
  for (const [kind, defs] of Object.entries(typeSchemas as Readonly<Record<string, Readonly<Record<string, unknown>> | undefined>>)) {
    if (!defs) continue;
    const kindOut: Record<string, unknown> = {};
    for (const [name, schema] of Object.entries(defs)) {
      const ref = typeof schema === 'object' && schema !== null ? (schema as { $ref?: unknown }).$ref : undefined;
      const entry = libraryEntryNameOf(ref);
      kindOut[name] = entry === undefined ? schema : (library.find(e => e.name === entry)?.schema ?? {});
    }
    out[kind] = kindOut;
  }
  return out;
}

/** The library entry a type of `map` references, when it references one. */
function entryOf(map: TypeSchemaMap, kind: string, type: string, library: readonly SchemaLibraryEntryLike[]): SchemaLibraryEntryLike | undefined {
  const def = (map as Readonly<Record<string, Readonly<Record<string, unknown>> | undefined>> | undefined)?.[kind]?.[type];
  const name = libraryEntryNameOf(typeof def === 'object' && def !== null ? (def as { $ref?: unknown }).$ref : undefined);
  return name === undefined ? undefined : library.find(e => e.name === name);
}

/**
 * A relation's sentence where the library can say more: a type that came from a group names its group, and a missing target names every
 * group of the library that supplies a type of that name and kind (Q-770: `pets`' `Cat` under `zoo`'s `Animal`), so the operator learns
 * which group to apply first. Built here, in the one refusal, so every door that judges a `$ref` says it.
 */
function relationMessage(issue: TypeRelationRow, map: TypeSchemaMap, library: readonly SchemaLibraryEntryLike[]): string {
  if (issue.reason !== 'missing' || issue.name === undefined) return issue.say();
  const target = issue.name;
  const group = entryOf(map, issue.kind, issue.type, library)?.schemaGroup;
  const suppliers = [...new Set(library.filter(e => e.knowledgeType === issue.kind && e.typeName === target && typeof e.schemaGroup === 'string')
    .map(e => e.schemaGroup!))].sort();
  const head = `${issue.kind} ${q(issue.type)}${group ? ` (library group ${q(group)})` : ''} declares ${issue.field} ${q(target)}, which this space has no ${issue.kind} type of`;
  return suppliers.length === 0 ? `${head}: declare ${q(target)} first`
    : `${head}: library group ${firstOf(suppliers.slice(0, REFUSAL_NAMES_MAX).map(q), ' or ', suppliers.length)} supplies ${q(target)}; apply it first`;
}

/** Every relation declaration of a map, `kind:Type.field`, sorted: what RDF stops reading while it is off. */
function relationDeclarations(map: ResolvedMap): string[] {
  const out: string[] = [];
  for (const kind of RELATION_KINDS) {
    for (const [type, schema] of Object.entries(map[kind] ?? {})) {
      for (const field of declaredRelationFields(schema)) out.push(`${kind}:${type}.${field}`);
    }
  }
  return out.sort();
}

/** A map as the space runs it: each `$ref` resolved from the installed library, which is read only when a type names one. */
function resolvedOf(typeSchemas: TypeSchemaMap): ResolvedMap | undefined {
  const named = typeof typeSchemas === 'object' && typeSchemas !== null
    && Object.values(typeSchemas as Record<string, Record<string, unknown> | undefined>).some(defs => defs !== undefined && Object.values(defs)
      .some(d => typeof d === 'object' && d !== null && typeof (d as { $ref?: unknown }).$ref === 'string'));
  return resolvedMap(typeSchemas, named ? currentSchemaLibrary() : []);
}

/**
 * The relation declarations (`kind:Type.field`, sorted) of a map as the space runs it: what RDF stops reading while it is off. The one list
 * a switch warning names (`rdfSwitchWarning`, Q-1069), at a save door and in a network's pull log.
 */
export function relationDeclarationsOf(typeSchemas: TypeSchemaMap): string[] {
  const map = resolvedOf(typeSchemas);
  return map === undefined ? [] : relationDeclarations(map);
}

/**
 * The fixed labels (`sameAs`, `differentFrom`) a map defines of its own, as the space runs it: a definition that is not the fixed one, which
 * switching RDF on would give a second meaning (the save doors refuse it in both orders).
 */
export function ownFixedLabelsOf(typeSchemas: TypeSchemaMap): string[] {
  const edges = resolvedOf(typeSchemas)?.['edge'];
  return RDF_FIXED_LABELS.filter(label => edges?.[label] !== undefined && !isFixedDefinition('edge', label, edges[label]));
}

/** The edge map of a resolved map as the space reads it: with the fixed definitions while RDF is on (Q-769). */
const readEdges = (map: ResolvedMap | undefined, rdfOn: boolean, layers?: Record<string, unknown>): Record<string, unknown> | undefined =>
  withRdfFixedDefinitions({ rdf: { enabled: rdfOn }, typeSchemas: { edge: { ...layers, ...map?.['edge'] } as Record<string, TypeSchema> } }).typeSchemas?.edge;

/**
 * What a save leaves contradicting, told one contradiction at a time in the order a reader is told it, and the refusal they make together: the one place a
 * contradiction becomes a cause on the wire.
 */
class Contradictions {
  private readonly rows = new RefusalRows();
  private readonly labels: LabelDeclarationCause[] = [];
  private readonly relations: TypeRelationCause[] = [];
  private total = 0;
  /** A part was told that no cause names, so the refusal has no code. */
  private isProse = false;

  label({ label, field, reason, name, say }: LabelDeclarationRow): void {
    this.rows.add({ kind: 'edge', type: label, field, say });
    this.total += 1;
    if (this.total <= REFUSAL_ROWS_MAX) this.labels.push({ label, field, reason, ...(name === undefined ? {} : { other: name }) });
  }

  /** `write`: the sentence, where the library can say more than the contradiction does ({@link relationMessage}). */
  relation({ kind, type, field, reason, name, say }: TypeRelationRow, write: () => string): void {
    this.rows.add({ kind, type, field, say, inOneRun: field.startsWith(PROPERTY_PLACE) }, write);
    this.total += 1;
    if (this.total <= REFUSAL_ROWS_MAX) this.relations.push({ kind, type, field, reason, ...(name === undefined ? {} : { other: name }) });
  }

  /** What no cause names: an own definition of a fixed label, a rule that does not hold for what a type inherits. */
  inProse(kind: string, type: string, field: string, sentence: string): void {
    this.rows.add({ kind, type, field, say: () => sentence });
    this.isProse = true;
  }

  /**
   * `null` when nothing was told. A code only when every part is a cause the client can word; anything beside them keeps the prose. Labels name the refusal
   * and carry the relations beside them; relations alone keep their own code.
   */
  get refusal(): TypeSchemasRefusal | null {
    const { rows, labels, relations, total } = this;
    if (rows.isEmpty) return null;
    const said = { message: rows.message, failed: rows.failed, parts: rows.parts };
    if (this.isProse) return said;
    return labels.length === 0 ? { ...said, code: TYPE_RELATION_REFUSED, causes: { relations, total } }
      : { ...said, code: LABEL_DECLARATION_REFUSED, causes: { labels, ...(relations.length === 0 ? {} : { relations }), total } };
  }
}

/**
 * What a schema-library entry contradicts alone, refused as every save door refuses a label declaration: `label_declaration_refused`, each cause
 * by id (Q-775 review F1). The entry's `schema` is the one definition; `typeName` is the label it would be a type of, which the causes name. A
 * name an entry cannot know is not judged here: "names itself" is judged where the entry is referenced, under that space's key, and the
 * cross-label contradictions are judged by {@link typeSchemasRefusal} when a group is applied. `null` when the entry contradicts nothing, and
 * for any kind but an edge (only an edge has these fields).
 */
export function entryDeclarationRefusal(kind: string, typeName: string, schema: unknown): TypeSchemasRefusal | null {
  const found = new Contradictions();
  for (const { message, ...issue } of typeDeclarationIssues(kind, schema)) found.label({ ...issue, label: typeName, say: () => message });
  return found.refusal;
}

/** Whether the write adds, changes or removes a type, asked by its kind and name. */
type IsChanged = (kind: string, type: string) => boolean;

/**
 * One save as its judges read it: the maps before and after it with every `$ref` resolved, and the switch.
 *
 * Where a hierarchy of `before` held more than can be read (Q-1256), nobody can say which of the contradictions that only its lines show were there: a type
 * moved, renamed or put in between leaves an old one at another place. So none of them refuses the save, whoever wrote it. The space leaves it out and names
 * it, as one that arrives from a network, and from the next save on the hierarchy is read. What is found whatever the size is refuses as ever: what a type or
 * label contradicts by itself, a sub-label that lists no types where its parent lists some, a ring the save adds, and what it adds to a hierarchy past the
 * limit.
 */
interface Save { readonly after: ResolvedMap; readonly before: ResolvedMap | undefined; readonly rdf: RdfSwitch; readonly isChanged: IsChanged }

/** The reason of a type or label that joins a hierarchy past the limit: one row for each, at whichever of its fields it joins by. */
const PAST_THE_LIMIT = 'hierarchy-too-large';

/** One type is asked for by every contradiction it is part of, so its two definitions are compared once. */
function changesOf(after: ResolvedMap, before: ResolvedMap | undefined): IsChanged {
  const compared = new Map<string, boolean>();
  const definitionIn = (map: ResolvedMap | undefined, kind: string, type: string): unknown => {
    const defs = objectOf(map?.[kind]);
    return Object.hasOwn(defs, type) ? defs[type] : undefined;
  };
  return (kind, type) => {
    const key = `${kind}\u0000${type}`;
    let changed = compared.get(key);
    if (changed === undefined) {
      changed = !isDeepStrictEqual(definitionIn(before, kind, type), definitionIn(after, kind, type));
      compared.set(key, changed);
    }
    return changed;
  };
}

/**
 * The label-declaration refusal (Q-765): the edge labels of `after` whose `inverseOf`, `symmetric`, `transitive` or hierarchy (`subLabelOf`,
 * `equivalentLabel`, Q-778) contradict, each `$ref`
 * judged by its library definition and, with RDF on, the fixed definitions merged in (Q-769: no inverse may name `sameAs`), less any
 * contradiction `before` already held. And, with RDF on after the write, an own definition of a fixed label: both orders (declaring it while
 * on, switching on while it is declared) are this one check on the state the write leaves.
 */
function judgeLabels(
  found: Contradictions, { after, before, rdf }: Save, reserved: ReadonlySet<string>, layers?: Record<string, unknown>,
): void {
  const key = (i: LabelContradiction): string => `${i.label}\u0000${i.reason === PAST_THE_LIMIT ? '' : i.field}\u0000${i.reason}\u0000${i.name ?? ''}`;
  // Q-778: a sub-label's endpoint is within its parent's when it is a subtype of one, as the space's closure reads its entity types. Read as RDF
  // on reads them whatever the switch says: a label hierarchy is no RDF read, so a switch-off never refuses one (Q-1069) and arrival judges it alike.
  const labelsOf = (map: ResolvedMap | undefined, rdfOn: boolean, types: EntityAncestors): LabelContradictions =>
    new LabelContradictions(readEdges(map, rdfOn, layers), reserved, types);
  const typesNow = entityAncestorsIn(after, true), is = labelsOf(after, rdf.after, typesNow);
  let was: { readonly held: ReadonlySet<string>; readonly labels: LabelContradictions; readonly hadUnreadTypes: boolean } | undefined;
  const isHeld = (row: LabelDeclarationRow): boolean => {
    if (!was) {
      const types = entityAncestorsIn(before, true), hadUnreadTypes = types.areTooLarge?.() === true, held = new Set<string>();
      // What lies above the ends of a label counts to the size of the labels. Where that could not be read, it is counted as it is read now: labels that
      // are too much with it are no larger by this save.
      const labels = labelsOf(before, rdf.before, hadUnreadTypes ? typesNow : types);
      labels.each(r => { held.add(key(r)); });
      was = { held, labels, hadUnreadTypes };
    }
    const isHeldAsItWas = was.held.has(key(row));
    // Nobody could read what an end lies below, so what it leaves was no answer then: only a side the save opens itself refuses it.
    if (row.reason === 'endpoints-outside-parent' && (was.hadUnreadTypes || was.labels.tooLarge)) {
      return !is.leavesASideOpen(row.label, row.name!) || (isHeldAsItWas && was.labels.leavesASideOpen(row.label, row.name!));
    }
    if (isHeldAsItWas) return true;
    return row.reason === 'sub-label-cycle' && was.labels.tooLarge && was.labels.areOnOneRing(row.label, row.name!);
  };
  is.each(row => { if (!isHeld(row)) found.label(row); });
  if (!rdf.after) return;
  for (const label of RDF_FIXED_LABELS) {
    const own = after['edge']?.[label];
    if (own === undefined) continue;
    const before_ = before?.['edge']?.[label];
    if (rdf.before && before_ !== undefined && JSON.stringify(before_) === JSON.stringify(own)) continue;
    found.inProse('edge', label, 'fixed definition', `'${label}' is a fixed definition of a space with RDF on: remove the space's own '${label}' or leave RDF off.`);
  }
}

/**
 * The reasons whose issue refuses a relation field AS WRITTEN and names no other type: judged by the field's value, never by its place
 * (Q-1069 review L1). A place that held the issue before is no excuse for a list the write changed.
 */
const WRITTEN_AS_ISSUES: ReadonlySet<TypeRelationReason> = new Set<TypeRelationReason>(['rdf-off', 'edge-scoped']);
/** What the rules of a type and of all it inherits from break together. */
interface RuleBreach { readonly kind: string; readonly type: string; readonly message: string }

/**
 * The rule refusals of each type that inherits, judged against what it inherits (see {@link judgeRelations}). The properties it inherits are gathered only
 * for a type with rules of its own, and the rules it inherits are counted group by group, so neither costs more than the size of the hierarchy counts.
 */
function inheritedRuleIssues(map: ResolvedMap): RuleBreach[] {
  const relations = new TypeRelations(map, true), out: RuleBreach[] = [];
  for (const kind of RELATION_KINDS) {
    const lines = relations.of(kind), defs = objectOf(map[kind]);
    const rules = lines?.stated.names.map(type => rulesIn(objectOf(defs[type])['rules']).length);
    if (!lines || !rules?.some(n => n > 0) || lines.tooLarge) continue;
    const { settled } = lines, { names, groups, groupOf } = settled;
    const ofGroup = groups.map(group => group.members.reduce((n, i) => n + rules[i]!, 0));
    for (const [type, schema] of Object.entries(defs)) {
      const i = settled.ids.get(type)!, group = groups[groupOf[i]!]!, own = rules[i]!;
      if (group.above.length === 0 && group.members.length === 1) continue;
      const others = (): readonly number[] => [...settled.above(i), ...group.members.filter(m => m !== i)];
      const where = `the ${kind} type ${q(type)}`;
      if (own > 0) {
        const declared = new Map<string, PropertySchema>();
        for (const owner of [i, ...others()]) {
          for (const [p, ps] of Object.entries(objectOf(objectOf(defs[names[owner]!])['propertySchemas']))) if (!declared.has(p)) declared.set(p, ps as PropertySchema);
        }
        for (const issue of typeRuleIssues(kind, schema, declared)) out.push({ kind, type, message: `${where}: ${issue.message}.` });
      }
      let inherited = ofGroup[groupOf[i]!]! - own;
      for (const above of group.above) inherited += ofGroup[above]!;
      if (own + inherited > MAX_APPLICABLE_RULES) {
        const from = others();
        out.push({ kind, type, message: `${own + inherited} rules apply to ${where} (its own ${own} and ${inherited} it inherits from `
          + `${firstOf(from.slice(0, REFUSAL_NAMES_MAX).map(o => q(names[o]!)), ', ', from.length)}): at most ${MAX_APPLICABLE_RULES} rules may apply to one record.` });
      }
    }
  }
  return out;
}

/**
 * The type-relation refusal (Q-770): what `typeRelationIssues` finds in `after` under `rdf.after`, less what `before` held under `rdf.before`;
 * and, with RDF on, the rules of each type that inherits, judged against what it inherits (a rule may read an inherited property, and the
 * rules that apply to it count its ancestors' and equivalents'). What `before` held is asked of the type a contradiction is found at, never gathered whole:
 * a schema can hold far more contradictions than it has types.
 */
function judgeRelations(
  found: Contradictions, { after, before, rdf, isChanged }: Save, named: TypeSchemaMap, library: readonly SchemaLibraryEntryLike[],
): void {
  const was = new TypeRelations(before, rdf.before), wasUnread = (kind: string): boolean => was.of(kind)?.tooLarge === true;
  let asked = '', held = new Set<string>();
  const isHeld = (row: TypeRelationRow): boolean => {
    if (before === undefined) return false;
    if (row.reason === PAST_THE_LIMIT) return was.joinsUnread(row.kind, row.type);
    const { kind, type, name = '' } = row, inProperties = row.field.startsWith(PROPERTY_PLACE), about = `${kind}\u0000${type}\u0000${inProperties}`;
    if (wasUnread(kind) && (REASONS_IN_THE_LINES.has(row.reason) || (row.reason === 'cycle' && was.of(kind)!.stated.areOnOneRing(type, name)))) return true;
    const key = (r: TypeRelationRow): string => `${r.field}\u0000${r.reason}\u0000${r.name ?? ''}`;
    if (about !== asked) {
      asked = about;
      held = new Set();
      was.eachOf(kind, type, inProperties, r => { if (!WRITTEN_AS_ISSUES.has(r.reason)) held.add(key(r)); });
    }
    return held.has(key(row));
  };
  // Q-1069 (S3): a relation a write keeps exactly as it was is plain data while RDF is off, so its `rdf-off` is not this write's (a switch-off
  // keeps every declaration); one the write adds or changes is still refused. By the field's value as the closure reads it, a SET (L2: the same
  // names in another order are the same relation), never by its place alone; the issues of `WRITTEN_AS_ISSUES` are excused only so.
  const targets = (m: ResolvedMap | undefined, i: TypeRelationRow): string | undefined => JSON.stringify(relationTargetsOf(m?.[i.kind]?.[i.type], i.field));
  const kept = (i: TypeRelationRow): boolean => WRITTEN_AS_ISSUES.has(i.reason) && before !== undefined && targets(before, i) !== undefined
    && (targets(before, i) === targets(after, i) || (i.reason === 'rdf-off' && onlyWeakened(before, after, i)));
  /**
   * Final review F1: while RDF is off a removal or a rename of a type follows into the lists that name it, and no control of the pane can
   * undo that. A list that only LOST entries weakens a declaration, and a name that stands where a renamed type stood keeps its meaning;
   * neither adds a declaration. Each new name needs its own lost entry of a type the write took out, and must be a type the write put in.
   */
  const onlyWeakened = (stands: ResolvedMap, now: ResolvedMap, i: TypeRelationRow): boolean => {
    const stored = new Set(relationTargetsOf(stands[i.kind]?.[i.type], i.field));
    const written = relationTargetsOf(now[i.kind]?.[i.type], i.field) ?? [];
    const added = written.filter(n => !stored.has(n));
    const lost = [...stored].filter(n => !written.includes(n) && stands[i.kind]?.[n] !== undefined && now[i.kind]?.[n] === undefined);
    return added.every(n => stands[i.kind]?.[n] === undefined && now[i.kind]?.[n] !== undefined) && added.length <= lost.length;
  };
  const is = new TypeRelations(after, rdf.after), lines = new Map<string, (type: string) => boolean>();
  /** Nothing of the type's line changed, so its properties contradict what they did before: a whole answer that saves asking for each contradiction. */
  const hasLineKept = (kind: string, type: string): boolean => {
    let answer = lines.get(kind);
    if (!answer) {
      const then = was.of(kind)?.stated, now = is.of(kind)?.stated;
      answer = then && now ? lineKept(then, now, name => isChanged(kind, name)) : () => false;
      lines.set(kind, answer);
    }
    return answer(type);
  };
  is.each(row => {
    if (!isHeld(row) && !kept(row)) found.relation(row, () => `${relationMessage(row, named, library)}.`);
  }, hasLineKept);
  if (!rdf.after) return;
  // The space held a contradiction and may keep it. What it reads is the schema without it, and that can be larger than what is written: a save that brings
  // it past the limit would switch the hierarchy off, so it is refused as any other that does. Only where nothing else refuses the save, or that is said first.
  if (found.refusal === null) {
    for (const kind of RELATION_KINDS) {
      is.eachPastTheLimitWhenSettled(kind, row => { if (!isHeld(row)) found.relation(row, () => `${relationMessage(row, named, library)}.`); });
    }
  }
  const breaches = inheritedRuleIssues(after).filter(({ kind }) => !wasUnread(kind));
  if (breaches.length === 0) return;
  const heldRules = new Set(before && rdf.before ? inheritedRuleIssues(before).map(r => r.message) : []);
  for (const { kind, type, message } of breaches) if (!heldRules.has(message)) found.inProse(kind, type, 'rules', message);
}

/**
 * The refusal every door that stores or dry-runs a type schema asks (Q-765, Q-769, Q-770): the `$ref` refusal ({@link libraryRefRefusal})
 * of what the write names; then, on the map the write leaves with every kind's `$ref`s resolved, the label declarations (with the fixed
 * definitions while RDF is on, and an own definition of a fixed label refused) and the type relations (a switch-off that keeps them is no
 * refusal, Q-1069: the door answers a warning, `rdfSwitchWarning`). One call, so a door cannot ask one part and skip another
 * (`every-schema-save-door-asks-the-label-declaration-refusal.test.js`): the cross-type contradictions are not the strict body's to refuse,
 * since a stored meta is parsed by that body, so a door that skips this stores one that nothing refuses later.
 *
 * `written` is what the write names (a whole map, a merge fragment, one type); `options.after` is the whole map it leaves, when that differs.
 */
export function typeSchemasRefusal(written: TypeSchemaMap, options: TypeSchemasRefusalOptions): TypeSchemasRefusal | null {
  const refs = libraryRefRefusal(written, options.library);
  if (refs) return { message: refs.message, failed: refs.failed.slice(0, REFUSAL_ROWS_MAX), parts: refs.failed.length };
  const library = options.library ?? currentSchemaLibrary();
  const named = options.after ?? written;
  const after = resolvedMap(named, library) ?? {};
  const before = resolvedMap(options.before, library);
  const { rdf } = options;
  const layers = options.layerEdges === undefined ? undefined : resolvedMap({ edge: options.layerEdges }, library)?.['edge'];
  const save: Save = { after, before, rdf, isChanged: changesOf(after, before) }, found = new Contradictions();
  judgeLabels(found, save, options.reserved ?? new Set(), layers);
  judgeRelations(found, save, named, library);
  return found.refusal;
}

/** How {@link validateSpaceMeta} reads. */
export interface ValidateSpaceMetaOptions {
  /**
   * The schema-library entries the meta's `$ref`s may name. Given, each `$ref` must name one of them, filed under the kind the type is
   * filed under, and a `{ $ref, ...definition }` round trip is compared with it. Absent, the library is EMPTY (`[]`), never the
   * installed one: a `$ref` naming an entry is refused as one that does not exist, and this call never meets the "no schema library
   * installed" throw a direct parse outside `withSchemaLibrary` does.
   */
  library?: readonly SchemaLibraryEntryLike[];
  /**
   * Read the meta as a peer's: name the keys this release does not know in the answer's `unknown` instead of refusing them. Off for an
   * app's own schema, where an unknown key is a typo the server would refuse.
   */
  tolerant?: boolean;
}

/**
 * Whether `meta` is a space meta Ythril would store: `{ ok: true, meta, unknown }` with the parsed meta, or `{ ok: false, message,
 * failed }` with the refusal the server would give (`failed` names each failing part, `kind:Type — reason`).
 */
export function validateSpaceMeta(meta: unknown, options: ValidateSpaceMetaOptions = {}): MetaParse {
  const library = options.library ?? [];
  return withSchemaLibrary(library, () => {
    const parsed = parseSpaceMeta(meta, { tolerant: options.tolerant === true });
    if (!parsed.ok) return parsed;
    // Offline there is no "before": the meta is judged as a space that holds it with its own switch.
    const on = rdfIsOn(parsed.meta);
    const refusal = typeSchemasRefusal(parsed.meta.typeSchemas as z.infer<typeof TypeSchemasZ> | undefined, { library, rdf: { before: on, after: on } });
    if (!refusal) return parsed;
    const { parts, ...said } = refusal;
    return { ok: false, ...said, failed: firstParts(refusal.failed, FAILED_PARTS_MAX, parts) };
  });
}
