/**
 * What the type editor shows of a draft's D-75 declarations (Q-775): each contradiction at its field, and what a type inherits.
 *
 * ## What it prevents
 *
 * A contradiction found only when the server refuses the save, in a sentence that names no field. The draft is judged here by the schema
 * package's own tables (`labelDeclarationIssues`, `typeRelationIssues`, `effectiveTypeSchemas`, read through the lazy rules module), the
 * very ones every save door asks, so what the editor marks while the operator types is what the save would refuse, and a refusal the
 * server still answers (a stale client) is mapped by its causes onto the same fields.
 */
import type { KnowledgeType, PropertySchema } from '../../core/api.types';
import type { CompanionRules } from '../../core/companion-rules.service';
import type { DeclarationMark } from '../../core/declaration-refusal-words';
import type { SchemaLayersView } from '../../core/schema-api.service';
import { typeSchemaFromState, type TypeSchemaState } from './space-settings-state.service';

/** The tables the editor judges a draft by: the lazy module's declaration half. */
export type DeclarationTables = Pick<CompanionRules,
  'labelDeclarationIssues' | 'labelReadings' | 'typeRelationIssues' | 'typeClosure' | 'entityAncestorsIn' | 'effectiveTypeSchemas' | 'inheritedFromOf'
  | 'withRdfFixedDefinitions' | 'RESERVED_EDGE_LABELS'>;

/** The edge types the space's network layers declare, by label (Q-778): what a draft's sub-labels may join besides the draft's own labels. */
export type LayerEdges = Readonly<Record<string, unknown>>;

/** No layer's labels: the editor of a space in no network. */
export const NO_LAYER_EDGES: LayerEdges = Object.freeze({});

/**
 * The edge types the layers of `view` declare, laid as the server lays them (`layerEdgeTypesOf`): the lowest precedence first, so the layer first in
 * `view.layers` wins a label two layers declare. A label of the draft outranks these in the judgement (the save judges the own map over them).
 */
export function layerEdgesOf(view: SchemaLayersView | null): LayerEdges {
  if (!view || view.layers.length === 0) return NO_LAYER_EDGES;
  const out = new Map<string, unknown>();
  for (const layer of [...view.layers].reverse()) {
    const typeSchemas = layer.meta?.['typeSchemas'];
    const edge = typeof typeSchemas === 'object' && typeSchemas !== null ? (typeSchemas as Record<string, unknown>)['edge'] : undefined;
    if (typeof edge === 'object' && edge !== null) for (const [label, def] of Object.entries(edge)) out.set(label, def);
  }
  return Object.fromEntries(out);
}

/** The staged type definitions of every kind, as the settings state holds them. */
export type DraftMap = Partial<Record<KnowledgeType, Record<string, TypeSchemaState>>>;

type WireMap = Record<string, Record<string, Record<string, unknown>>>;

/** The meta the fixed-label fold takes: the package's own typing of a wire map, which `wireOf` builds by `typeSchemaFromState`. */
type FixedDefinitionsIn = Parameters<DeclarationTables['withRdfFixedDefinitions']>[0];

/** The draft as the save would send it, every kind (a linked type is its `$ref`, which the tables do not judge). */
function wireOf(map: DraftMap): WireMap {
  const out: WireMap = {};
  for (const [kt, defs] of Object.entries(map) as [KnowledgeType, Record<string, TypeSchemaState>][]) {
    out[kt] = Object.fromEntries(Object.entries(defs ?? {}).map(([name, s]) => [name,
      s._libRef ? { $ref: `library:${s._libRef}` } : typeSchemaFromState(kt, s) as Record<string, unknown>]));
  }
  return out;
}

/**
 * The contradictions of type `name` of kind `kt` in the draft: for an edge label, its declarations judged with every label (RDF on adds the
 * fixed labels, as the save does); for any other kind, its relations judged over every kind. Empty while RDF is off for a non-edge type:
 * the relations mean nothing then, and the pane shows none of them.
 */
export function draftMarks(t: DeclarationTables, map: DraftMap, rdfOn: boolean, kt: KnowledgeType, name: string, layerEdges: LayerEdges = NO_LAYER_EDGES): DeclarationMark[] {
  const wire = wireOf(map);
  if (kt === 'edge') {
    const { edges, entityAncestorsOf } = labelsAsSaved(t, wire, rdfOn, layerEdges);
    return t.labelDeclarationIssues(edges, t.RESERVED_EDGE_LABELS, entityAncestorsOf)
      .filter(i => i.label === name)
      .map(i => ({ kind: 'edge', type: i.label, field: i.field, reason: i.reason, ...(i.name ? { other: i.name } : {}) }));
  }
  if (!rdfOn) return [];
  return t.typeRelationIssues(wire, true)
    .filter(i => i.kind === kt && i.type === name)
    .map(i => ({ kind: i.kind, type: i.type, field: i.field, reason: i.reason, ...(i.name ? { other: i.name } : {}) }));
}

/**
 * The other edge labels asking for `label` also reads in the draft (Q-778): the package's own `readingOf` over the draft's edge labels, folded
 * as the save folds them, without `label` itself, in its order. Empty for a label that reads only itself; a contradicting declaration (a ring)
 * is ignored there, as at every read, so the line never names what the server would not read.
 */
export function labelAlsoReadAs(t: DeclarationTables, map: DraftMap, rdfOn: boolean, label: string, layerEdges: LayerEdges = NO_LAYER_EDGES): readonly string[] {
  const { edges, entityAncestorsOf } = labelsAsSaved(t, wireOf(map), rdfOn, layerEdges);
  return t.labelReadings(edges, t.RESERVED_EDGE_LABELS, entityAncestorsOf).readingOf(label).filter(n => n !== label);
}

/**
 * The draft's edge labels as a save judges them: the network layers' labels under the draft's own (a sub-label of a label only a layer declares
 * is no missing label, Q-778 A7), RDF on adds the fixed labels, and a sub-label's end types are judged with the entity types' own hierarchy, read
 * as RDF on reads it whatever the switch says (`endpoints-outside-parent` accepts a subtype of a parent's end type), so the editor marks no end the
 * save keeps, also where the entity types inherit too much to be read (Q-1256). The reserved labels are the package's own list, which the save hands the
 * same table.
 */
function labelsAsSaved(t: DeclarationTables, wire: WireMap, rdfOn: boolean, layerEdges: LayerEdges) {
  const laid = { ...wire, edge: { ...layerEdges, ...wire['edge'] } } as WireMap;
  const meta = t.withRdfFixedDefinitions({ rdf: { enabled: rdfOn }, typeSchemas: laid as FixedDefinitionsIn['typeSchemas'] });
  return { edges: meta.typeSchemas?.edge, entityAncestorsOf: t.entityAncestorsIn(meta.typeSchemas as Readonly<Record<string, unknown>> | undefined, true) };
}

/**
 * The marks shown at the fields of type `name`: the draft's own once the tables are loaded, then the last refused save's about this type,
 * unless the type was edited after that refusal (`editedAfter` is that list), as those marks are about the draft the server saw (final
 * review F4). Each field, reason and other type once.
 */
export function typeMarks(t: DeclarationTables | null | undefined, map: DraftMap, rdfOn: boolean, kt: KnowledgeType, name: string,
  refusal: readonly DeclarationMark[], editedAfter: readonly DeclarationMark[] | null, layerEdges: LayerEdges = NO_LAYER_EDGES): DeclarationMark[] {
  const live = t ? draftMarks(t, map, rdfOn, kt, name, layerEdges) : [];
  const refused = refusal === editedAfter ? [] : refusal.filter(m => m.kind === kt && m.type === name);
  const seen = new Set<string>();
  const own = kt === 'edge' ? map.edge?.[name] : undefined;
  const hasEndCheck = own?.functional === true || own?.inverseFunctional === true;
  return [...live, ...refused].filter(m => { const k = `${m.field}\u0000${m.reason}\u0000${m.other ?? ''}`; return !seen.has(k) && !!seen.add(k); })
    // An equivalent partner of a functional label has no "at most one" box to untick: its words send the user to the other label's (C3).
    .map((m): DeclarationMark => (m.kind === 'edge' && m.field === 'equivalentLabel' && m.reason === 'functional-hierarchy' && !hasEndCheck ? { ...m, partner: true } : m));
}

/** One source a type inherits from, and what it gives: the properties it holds that the type does not declare, and its rules. */
export interface InheritedGroup {
  readonly source: string;
  /** How the type reaches it: a kind of it (directly, or through `through`), or the same as it. */
  readonly relation: 'kindOf' | 'sameAs';
  readonly through?: string;
  readonly props: readonly { key: string; s: PropertySchema }[];
  readonly rules: readonly string[];
}

/**
 * What type `name` inherits while RDF is on, grouped by the type each part comes from (`inheritedFromOf` over the folded schema), nearest
 * source first. Only properties the type does not declare itself: a constraint folded onto its own property shows on that property's row.
 */
export function inheritedGroups(t: DeclarationTables, map: DraftMap, rdfOn: boolean, kt: KnowledgeType, name: string): InheritedGroup[] {
  if (!rdfOn || kt === 'edge') return [];
  const wire = wireOf(map);
  const folded = (t.effectiveTypeSchemas(wire, true) as WireMap)[kt]?.[name];
  const from = folded ? t.inheritedFromOf(folded) : undefined;
  if (!folded || !from) return [];
  const closure = t.typeClosure(wire, true);
  const props = (folded['propertySchemas'] ?? {}) as Record<string, PropertySchema>;
  const rules = Object.keys((folded['rules'] ?? {}) as Record<string, unknown>);
  const groups = new Map<string, { props: { key: string; s: PropertySchema }[]; rules: string[] }>();
  const group = (source: string) => groups.get(source) ?? groups.set(source, { props: [], rules: [] }).get(source)!;
  for (const [place, source] of Object.entries(from)) {
    if (Object.hasOwn(props, place)) group(source).props.push({ key: place, s: props[place]! });
  }
  for (const rule of rules) {
    const dot = rule.indexOf('.');
    if (dot > 0 && Object.hasOwn(map[kt] ?? {}, rule.slice(0, dot)) && rule.slice(0, dot) !== name) group(rule.slice(0, dot)).rules.push(rule.slice(dot + 1));
  }
  const parents = closure.parentsOf(kt, name);
  const equivalents = new Set(closure.equivalentsOf(kt, name));
  return [...groups].map(([source, g]) => {
    if (equivalents.has(source)) return { source, relation: 'sameAs' as const, ...g };
    const through = parents.includes(source) ? undefined
      : parents.find(p => closure.ancestorsOf(kt, p).includes(source) || closure.equivalentsOf(kt, p).includes(source));
    return { source, relation: 'kindOf' as const, ...(through ? { through } : {}), ...g };
  });
}
