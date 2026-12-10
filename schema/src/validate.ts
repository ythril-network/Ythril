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
  parseSpaceMeta, findBrokenLibraryRefs, brokenRefsError, findWrongKindLibraryRefs, wrongKindRefsError, type MetaParse, TypeSchemasZ,
} from './space-meta.js';
import { labelDeclarationIssues, typeDeclarationIssues, type LabelDeclarationIssue, type LabelDeclarationReason } from './schema-closure.js';
import {
  typeRelationIssues, typeClosure, entityAncestorsIn, relationPlace, relationTargetsOf, declaredRelationFields, RELATION_KINDS, q, type TypeRelationIssue, type TypeRelationReason,
} from './type-closure.js';
import { withRdfFixedDefinitions, isFixedDefinition, RDF_FIXED_LABELS, rdfIsOn } from './rdf-fixed-definitions.js';
import { typeRuleIssues, rulesIn, MAX_APPLICABLE_RULES } from './rules.js';
import type { PropertySchema, TypeSchema } from './vocabulary.js';
import { libraryEntryNameOf } from './library-ref-name.js';
import type { z } from 'zod';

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

/** What `type_relation_refused` names: every relation the write left contradicting, each one cause. */
export interface TypeRelationCauses {
  readonly relations: readonly TypeRelationCause[];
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
 * What `label_declaration_refused` names: every label declaration the write left contradicting, and, when the same save left relations
 * contradicting too, those beside them (so one refusal names every cause, Q-769's rule).
 */
export interface LabelDeclarationCauses {
  readonly labels: readonly LabelDeclarationCause[];
  readonly relations?: readonly TypeRelationCause[];
}

/**
 * A save refusal: the message, the failing parts and, for label declarations or for relations that contradict, its code and causes. A refusal that holds a part no cause names (an inherited rule, U-7; an own definition of a fixed label) has no code: its prose
 * stands, so a code never hides a part a client cannot word. The causes carry no member named `issues`: a client reads that as zod issues.
 */
export type TypeSchemasRefusal = { message: string; failed: string[] } & (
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
function relationMessage(issue: TypeRelationIssue, map: TypeSchemaMap, library: readonly SchemaLibraryEntryLike[]): string {
  if (issue.reason !== 'missing' || issue.name === undefined) return issue.message;
  const target = issue.name;
  const group = entryOf(map, issue.kind, issue.type, library)?.schemaGroup;
  const suppliers = [...new Set(library.filter(e => e.knowledgeType === issue.kind && e.typeName === target && typeof e.schemaGroup === 'string')
    .map(e => e.schemaGroup!))].sort();
  const head = `${issue.kind} ${q(issue.type)}${group ? ` (library group ${q(group)})` : ''} declares ${issue.field} ${q(target)}, which this space has no ${issue.kind} type of`;
  return suppliers.length === 0 ? `${head}: declare ${q(target)} first`
    : `${head}: library group ${suppliers.map(q).join(' or ')} supplies ${q(target)}; apply it first`;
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

/** One issue as the wire says it (the label that makes it, the field, why, and the name it names): the one place an issue becomes a cause. */
const labelCauseOf = (i: LabelDeclarationIssue, label: string = i.label): LabelDeclarationCause =>
  ({ label, field: i.field, reason: i.reason, ...(i.name === undefined ? {} : { other: i.name }) });

/**
 * What a schema-library entry contradicts alone, refused as every save door refuses a label declaration: `label_declaration_refused`, each cause
 * by id (Q-775 review F1). The entry's `schema` is the one definition; `typeName` is the label it would be a type of, which the causes name. A
 * name an entry cannot know is not judged here: "names itself" is judged where the entry is referenced, under that space's key, and the
 * cross-label contradictions are judged by {@link typeSchemasRefusal} when a group is applied. `null` when the entry contradicts nothing, and
 * for any kind but an edge (only an edge has these fields).
 */
export function entryDeclarationRefusal(kind: string, typeName: string, schema: unknown): TypeSchemasRefusal | null {
  const issues = typeDeclarationIssues(kind, schema);
  if (issues.length === 0) return null;
  return {
    message: [...new Set(issues.map(i => i.message))].join(' '),
    failed: [...new Set(issues.map(i => `edge:${typeName} — ${i.field}`))],
    code: LABEL_DECLARATION_REFUSED,
    causes: { labels: issues.map(i => labelCauseOf(i, typeName)) },
  };
}

/**
 * The label-declaration refusal (Q-765): the edge labels of `after` whose `inverseOf`, `symmetric`, `transitive` or hierarchy (`subLabelOf`,
 * `equivalentLabel`, Q-778) contradict, each `$ref`
 * judged by its library definition and, with RDF on, the fixed definitions merged in (Q-769: no inverse may name `sameAs`), less any
 * contradiction `before` already held. And, with RDF on after the write, an own definition of a fixed label: both orders (declaring it while
 * on, switching on while it is declared) are this one check on the state the write leaves.
 */
function labelDeclarationRefusal(
  after: ResolvedMap, before: ResolvedMap | undefined, rdf: RdfSwitch, reserved: ReadonlySet<string>, layers?: Record<string, unknown>,
): { message: string; failed: string[]; labels: LabelDeclarationCause[]; onlyLabels: boolean } | null {
  const key = (i: LabelDeclarationIssue): string => `${i.label}\u0000${i.field}\u0000${i.reason}\u0000${i.name ?? ''}`;
  // Q-778: a sub-label's endpoint is within its parent's when it is a subtype of one, as the space's closure reads its entity types. Read as RDF
  // on reads them whatever the switch says: a label hierarchy is no RDF read, so a switch-off never refuses one (Q-1069) and arrival judges it alike.
  const held = new Set(labelDeclarationIssues(readEdges(before, rdf.before, layers), reserved, entityAncestorsIn(before, true)).map(key));
  const issues = labelDeclarationIssues(readEdges(after, rdf.after, layers), reserved, entityAncestorsIn(after, true)).filter(i => !held.has(key(i)));
  const messages = issues.map(i => i.message);
  const failed = issues.map(i => `edge:${i.label} — ${i.field}`);
  // The causes are the issues themselves, by id: the sentence above is the server's English, the client words these.
  const labels = issues.map(i => labelCauseOf(i));
  let onlyLabels = true;
  if (rdf.after) {
    for (const label of RDF_FIXED_LABELS) {
      const own = after['edge']?.[label];
      if (own === undefined) continue;
      const before_ = before?.['edge']?.[label];
      if (rdf.before && before_ !== undefined && JSON.stringify(before_) === JSON.stringify(own)) continue;
      messages.push(`'${label}' is a fixed definition of a space with RDF on: remove the space's own '${label}' or leave RDF off.`);
      failed.push(`edge:${label} — fixed definition`);
      onlyLabels = false;
    }
  }
  return messages.length === 0 ? null : { message: [...new Set(messages)].join(' '), failed: [...new Set(failed)], labels, onlyLabels };
}

/**
 * The reasons whose issue refuses a relation field AS WRITTEN and names no other type: judged by the field's value, never by its place
 * (Q-1069 review L1). A place that held the issue before is no excuse for a list the write changed.
 */
const WRITTEN_AS_ISSUES: ReadonlySet<TypeRelationReason> = new Set<TypeRelationReason>(['rdf-off', 'edge-scoped']);

/** The rule refusals of each type that inherits, judged against what it inherits (see {@link typeRelationRefusal}). */
function inheritedRuleIssues(map: ResolvedMap): Array<{ message: string; failed: string }> {
  const closure = typeClosure(map, true);
  const out: Array<{ message: string; failed: string }> = [];
  for (const kind of RELATION_KINDS) {
    const defs = map[kind] ?? {};
    for (const [type, schema] of Object.entries(defs)) {
      const others = [...closure.ancestorsOf(kind, type), ...closure.equivalentsOf(kind, type)];
      if (others.length === 0) continue;
      const declared = new Map<string, PropertySchema>();
      for (const owner of [type, ...others]) {
        const props = (defs[owner] as { propertySchemas?: Record<string, PropertySchema> } | undefined)?.propertySchemas ?? {};
        for (const [p, ps] of Object.entries(props)) if (!declared.has(p)) declared.set(p, ps);
      }
      const where = `the ${kind} type ${q(type)}`;
      for (const issue of typeRuleIssues(kind, schema, declared)) out.push({ message: `${where}: ${issue.message}.`, failed: `${kind}:${type} — rules` });
      const own = rulesIn((schema as { rules?: unknown } | undefined)?.rules).length;
      const inherited = others.reduce((n, o) => n + rulesIn((defs[o] as { rules?: unknown } | undefined)?.rules).length, 0);
      if (own + inherited > MAX_APPLICABLE_RULES) {
        out.push({ message: `${own + inherited} rules apply to ${where} (its own ${own} and ${inherited} it inherits from ${others.map(q).join(', ')}): `
          + `at most ${MAX_APPLICABLE_RULES} rules may apply to one record.`, failed: `${kind}:${type} — rules` });
      }
    }
  }
  return out;
}

/**
 * The type-relation refusal (Q-770): what `typeRelationIssues` finds in `after` under `rdf.after`, less what `before` held under `rdf.before`;
 * and, with RDF on, the rules of each type that inherits, judged against what it inherits (a rule may read an inherited property, and the
 * rules that apply to it count its ancestors' and equivalents').
 */
function typeRelationRefusal(
  after: ResolvedMap, before: ResolvedMap | undefined, rdf: RdfSwitch, named: TypeSchemaMap, library: readonly SchemaLibraryEntryLike[],
): { message: string; failed: string[]; relations: TypeRelationCause[]; onlyRelations: boolean } | null {
  const key = (i: TypeRelationIssue): string => `${relationPlace(i)}\u0000${i.reason}\u0000${i.name ?? ''}`;
  const held = new Set(before ? typeRelationIssues(before, rdf.before).filter(i => !WRITTEN_AS_ISSUES.has(i.reason)).map(key) : []);
  // Q-1069 (S3): a relation a write keeps exactly as it was is plain data while RDF is off, so its `rdf-off` is not this write's (a switch-off
  // keeps every declaration); one the write adds or changes is still refused. By the field's value as the closure reads it, a SET (L2: the same
  // names in another order are the same relation), never by its place alone; the issues of `WRITTEN_AS_ISSUES` are excused only so.
  const targets = (m: ResolvedMap | undefined, i: TypeRelationIssue): string | undefined => JSON.stringify(relationTargetsOf(m?.[i.kind]?.[i.type], i.field));
  const kept = (i: TypeRelationIssue): boolean => WRITTEN_AS_ISSUES.has(i.reason) && before !== undefined && targets(before, i) !== undefined
    && (targets(before, i) === targets(after, i) || (i.reason === 'rdf-off' && onlyWeakened(before, after, i)));
  /**
   * Final review F1: while RDF is off a removal or a rename of a type follows into the lists that name it, and no control of the pane can
   * undo that. A list that only LOST entries weakens a declaration, and a name that stands where a renamed type stood keeps its meaning;
   * neither adds a declaration. Each new name needs its own lost entry of a type the write took out, and must be a type the write put in.
   */
  const onlyWeakened = (was: ResolvedMap, now: ResolvedMap, i: TypeRelationIssue): boolean => {
    const stored = new Set(relationTargetsOf(was[i.kind]?.[i.type], i.field));
    const written = relationTargetsOf(now[i.kind]?.[i.type], i.field) ?? [];
    const added = written.filter(n => !stored.has(n));
    const lost = [...stored].filter(n => !written.includes(n) && was[i.kind]?.[n] !== undefined && now[i.kind]?.[n] === undefined);
    return added.every(n => was[i.kind]?.[n] === undefined && now[i.kind]?.[n] !== undefined) && added.length <= lost.length;
  };
  const issues = typeRelationIssues(after, rdf.after).filter(i => !held.has(key(i)) && !kept(i));
  const messages = issues.map(i => `${relationMessage(i, named, library)}.`);
  const failed = issues.map(i => `${i.kind}:${i.type} — ${i.field}`);
  // The causes are the issues themselves, by id: the sentence above is the server's English, the client words these.
  const relations = issues.map((i): TypeRelationCause => ({ kind: i.kind, type: i.type, field: i.field, reason: i.reason, ...(i.name === undefined ? {} : { other: i.name }) }));
  let onlyRelations = true;
  if (rdf.after) {
    const heldRules = new Set(before && rdf.before ? inheritedRuleIssues(before).map(r => r.message) : []);
    for (const issue of inheritedRuleIssues(after).filter(r => !heldRules.has(r.message))) {
      messages.push(issue.message);
      failed.push(issue.failed);
      onlyRelations = false;
    }
  }
  return messages.length === 0 ? null : { message: [...new Set(messages)].join(' '), failed: [...new Set(failed)], relations, onlyRelations };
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
  if (refs) return refs;
  const library = options.library ?? currentSchemaLibrary();
  const named = options.after ?? written;
  const after = resolvedMap(named, library) ?? {};
  const before = resolvedMap(options.before, library);
  const { rdf } = options;
  const layers = options.layerEdges === undefined ? undefined : resolvedMap({ edge: options.layerEdges }, library)?.['edge'];
  const labels = labelDeclarationRefusal(after, before, rdf, options.reserved ?? new Set(), layers);
  const relations = typeRelationRefusal(after, before, rdf, named, library);
  const parts = [labels, relations].filter((p): p is NonNullable<typeof p> => p !== null);
  if (parts.length === 0) return null;
  const refusal = { message: parts.map(p => p.message).join(' '), failed: parts.flatMap(p => p.failed) };
  // A code only when every part of the refusal is a cause the client can word; anything beside them (an inherited rule, U-7; an own fixed
  // label) keeps the prose. Labels name the refusal and carry the relations beside them; relations alone keep their own code.
  if ((labels !== null && !labels.onlyLabels) || (relations !== null && !relations.onlyRelations)) return refusal;
  if (labels !== null && labels.labels.length > 0) {
    const beside = relations !== null && relations.relations.length > 0 ? { relations: relations.relations } : {};
    return { ...refusal, code: LABEL_DECLARATION_REFUSED, causes: { labels: labels.labels, ...beside } };
  }
  return labels === null && relations !== null && relations.relations.length > 0
    ? { ...refusal, code: TYPE_RELATION_REFUSED, causes: { relations: relations.relations } }
    : refusal;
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
    return refusal ? { ok: false, ...refusal } : parsed;
  });
}
