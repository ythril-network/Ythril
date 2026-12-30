/**
 * What a door takes in for one reading of a schema file: the statements of the file, or those of a data file that declare a schema (Q-955).
 *
 * ## What it prevents
 *
 * - **A file held whole before anybody asks how large it is.** The statements of a schema file are held until the mapping reads them, and a prefix makes
 *   long addresses out of few characters. So a door holds them in a {@link SchemaIntake}, which ends at the bounds the reading has itself: the number of
 *   statements, and what the reading counts for their characters ({@link SCHEMA_RDF_MAX_READS}, {@link STATED_COST}), those of a graph's address among them.
 * - **A record read as a declaration.** What makes a subject a declaration is one list of classes and predicates, never a namespace prefix.
 *
 * Pure.
 */
import type { Quad, Term } from './literals.js';
import { OWL, RDF, RDFS, SCHEMA_RDF_BOUND_NAMES, SCHEMA_RDF_MAX_QUADS, SCHEMA_RDF_MAX_READS, SH, STATED_COST, type SchemaSource } from './schema-from-rdf-store.js';

/** A bound of a schema file, by the name a refusal gives it. */
export interface SchemaBound { name: string; limit: number }

/** What a file past the bound of work is refused with, whether its statements were read or not even taken in: what was counted, the limit, and what helps. */
export const schemaReadsText = (limit: number): string =>
  `reading it counts more than ${limit} units, the most for one schema file (its statements, the length of their texts, and what is looked at or kept for each type and property): `
  + 'split the file by type, and import the parts one after the other with expand';

/** The characters of the texts a term holds. */
function charactersOf(term: Term): number {
  switch (term.kind) {
    case 'iri': return term.value.length;
    case 'blank': return term.id.length;
    case 'literal': return term.value.length + (term.datatype?.length ?? 0) + (term.language?.length ?? 0);
    case 'list': return term.items.reduce((sum, item) => sum + charactersOf(item), 0);
    case 'triple': return charactersOf(term.subject) + charactersOf(term.predicate) + charactersOf(term.object);
  }
}

/** The statements a door holds for one reading, up to the two bounds a reading has. */
export class SchemaIntake {
  readonly quads: Quad[] = [];
  #room: number;

  constructor(private readonly maxQuads: number = SCHEMA_RDF_MAX_QUADS, private readonly maxReads: number = SCHEMA_RDF_MAX_READS) { this.#room = maxReads; }

  /** Hold `quad`, or answer the bound it passes. */
  add(quad: Quad): SchemaBound | null {
    if (this.quads.length >= this.maxQuads) return { name: SCHEMA_RDF_BOUND_NAMES.quads, limit: this.maxQuads };
    this.#room -= STATED_COST * (charactersOf(quad.subject) + charactersOf(quad.predicate) + charactersOf(quad.object) + (quad.graph?.value.length ?? 0));
    if (this.#room < 0) return { name: SCHEMA_RDF_BOUND_NAMES.reads, limit: this.maxReads };
    this.quads.push(quad);
    return null;
  }
}

// -- the schema groups of a data file (Q-955) ------------------------------------------------------------------------------------------------

const SOURCES: readonly SchemaSource[] = Object.freeze(['declared', 'shacl']);

/**
 * The classes a subject is typed with when it declares something the mapping reads, by the source that reads it: the one list, never a namespace
 * prefix (an `owl:NamedIndividual` or an `owl:Thing` instance is a record, and so is a SHACL validation report). The classes the mapping asks the
 * file for (`withType` in `schema-from-rdf-owl.ts` and `-shacl.ts`) are all here, which `the-rdf-import-takes-as-schema-only-what-declares-one`
 * holds against their source, so the selector and the mapping cannot drift apart. `owl:Restriction` and `rdfs:Datatype` are the nodes a class or a
 * range is built from; the other OWL property kinds are declarations a file states beside the two the mapping builds from.
 */
export const SCHEMA_DECLARING_CLASSES: Readonly<Record<SchemaSource, readonly string[]>> = Object.freeze({
  declared: Object.freeze([
    OWL('Ontology'), OWL('Class'), OWL('ObjectProperty'), OWL('DatatypeProperty'), OWL('AnnotationProperty'), OWL('FunctionalProperty'), OWL('Restriction'),
    OWL('AllDisjointClasses'),
    RDFS('Class'), RDFS('Datatype'), RDF('Property'),
  ]),
  shacl: Object.freeze([SH('NodeShape'), SH('PropertyShape')]),
});
/** The predicates only a declaration states, by source: an RDFS declaration of a class or property, and what makes a shape of one with no type. */
export const SCHEMA_DECLARING_PREDICATES: Readonly<Record<SchemaSource, readonly string[]>> = Object.freeze({
  declared: Object.freeze([RDFS('subClassOf'), RDFS('subPropertyOf'), RDFS('domain'), RDFS('range')]),
  shacl: Object.freeze([SH('targetClass'), SH('targetSubjectsOf'), SH('targetObjectsOf'), SH('targetNode'), SH('path'), SH('property')]),
});

/** The test of a declaring group for the sources asked: the sets are made once, the test is called per group. */
function declaringTest(from: readonly SchemaSource[]): (quads: readonly Quad[]) => boolean {
  const classes = new Set(from.flatMap(source => SCHEMA_DECLARING_CLASSES[source]));
  const predicates = new Set(from.flatMap(source => SCHEMA_DECLARING_PREDICATES[source]));
  const type = RDF('type');
  return (quads) => quads.some(q => predicates.has(q.predicate.value) || (q.predicate.value === type && q.object.kind === 'iri' && classes.has(q.object.value)));
}

/**
 * Is the subject of `quads` a declaration of a source in `from` (both by default): typed with one of {@link SCHEMA_DECLARING_CLASSES}, or stating
 * one of {@link SCHEMA_DECLARING_PREDICATES} of its own (a shape with no type, a property with only a domain). A data record is typed with a
 * class of a vocabulary, never with one of these.
 */
export function isSchemaGroup(quads: readonly Quad[], from: readonly SchemaSource[] = SOURCES): boolean {
  return declaringTest(from)(quads);
}

/** A group of a sorted file as the selector reads it: its key, its graph, its subject and its quads. */
export interface SchemaGroupInput { key: string; graph?: { value: string }; subject: { kind: string }; quads: Quad[] }

/**
 * The schema groups of a file: the keys of every declaring group (never a record with `schema` set), those of a source `from` did not ask for
 * (`notAsked`: skipped, never mapped), and the quads of the asked ones; or `over` when those quads pass a bound.
 */
export type SchemaGroups = { kind: 'groups'; keys: Set<string>; notAsked: Set<string>; quads: Quad[] } | { kind: 'over'; bound: SchemaBound };

/**
 * The groups of a data file the schema option skips and builds from (Q-955; Q-755 design revision 3), read in two passes over `groups` (a
 * sorted file, read again for each pass): every {@link isSchemaGroup} of either source, and every blank node such a group reaches through its
 * objects, followed through blank nodes to any depth (a blank-node property shape, `sh:property [ ... ]`, its `sh:in` list, an OWL restriction).
 * A declaring group is never a record, whichever source `from` asks for: the groups (and the blank nodes only they reach) of a source `from`
 * does not ask for are `notAsked`, skipped and never mapped. `keyOfBlank` gives a blank object's group key in its graph (the spool's own key).
 * The asked groups' quads are collected up to `max` and to what a reading may cost (`maxReads`); the first past a bound answers `over`, before anything
 * maps them. `max` null: the keys alone, in one pass (an act that skips the groups a door already bounded).
 */
export async function schemaGroupsOf(
  groups: () => AsyncIterable<SchemaGroupInput>, keyOfBlank: (id: string, graph: { value: string } | undefined) => string, max: number | null,
  from: readonly SchemaSource[] = SOURCES, maxReads: number = SCHEMA_RDF_MAX_READS,
): Promise<SchemaGroups> {
  const asked = declaringTest(from);
  const declares = declaringTest(SOURCES);
  const askedRoots: string[] = [];
  const otherRoots: string[] = [];
  /** A declaring group's or a blank subject's blank objects, by key: only these edges are kept, so a file of records holds nothing here. */
  const blankEdges = new Map<string, string[]>();
  const blankObjectsOf = (g: SchemaGroupInput): string[] =>
    g.quads.filter(q => q.object.kind === 'blank').map(q => keyOfBlank((q.object as { id: string }).id, g.graph));
  for await (const g of groups()) {
    const declaring = declares(g.quads);
    if (declaring) (asked(g.quads) ? askedRoots : otherRoots).push(g.key);
    if (declaring || g.subject.kind === 'blank') {
      const objects = blankObjectsOf(g);
      if (objects.length > 0) blankEdges.set(g.key, objects);
    }
  }
  const reach = (roots: readonly string[], into: Set<string>, besides: ReadonlySet<string>): void => {
    const todo = [...roots];
    while (todo.length > 0) {
      const key = todo.pop()!;
      if (into.has(key) || besides.has(key)) continue;
      into.add(key);
      for (const next of blankEdges.get(key) ?? []) todo.push(next);
    }
  };
  const askedKeys = new Set<string>();
  reach(askedRoots, askedKeys, new Set());
  const notAsked = new Set<string>();
  reach(otherRoots, notAsked, askedKeys);
  const keys = new Set([...askedKeys, ...notAsked]);
  if (askedKeys.size === 0 || max === null) return { kind: 'groups', keys, notAsked, quads: [] };
  const intake = new SchemaIntake(max, maxReads);
  for await (const g of groups()) {
    if (!askedKeys.has(g.key)) continue;
    for (const quad of g.quads) {
      const bound = intake.add(quad);
      if (bound !== null) return { kind: 'over', bound };
    }
  }
  return { kind: 'groups', keys, notAsked, quads: intake.quads };
}
