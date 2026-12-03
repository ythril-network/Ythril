/**
 * The edge labels a space with RDF on has by construction (Q-769), and the type fields that only mean something there (Q-770).
 *
 * ## What it prevents
 *
 * `sameAs` and `differentFrom` are OWL's identity labels: a space that switches RDF on reads them as declared, symmetric (both) and
 * transitive (`sameAs`), without writing them into its schema. Seeded into each stored meta they would travel to every peer, move the
 * fingerprint of a space that never switched, and leave a space behind that switched before the seed; merged where the schema is READ
 * ({@link withRdfFixedDefinitions}: the effective meta every validator is handed, and the fingerprint text) they exist exactly while the
 * switch is on, and nowhere a peer or a store sees them.
 *
 * A leaf of the package: the server's resolve step and fingerprint, and the package's own save refusal ({@link isFixedDefinition}, the
 * own-definition refusal) read one table, so an app checking a schema offline is told what the server tells it.
 */
import type { SpaceMeta, TypeSchema } from './vocabulary.js';

/** The fixed definitions, frozen: the merge hands these very objects in, which is how {@link isFixedDefinition} knows them from an own one. */
export const RDF_FIXED_DEFINITIONS: Readonly<Record<'sameAs' | 'differentFrom', Readonly<TypeSchema>>> = Object.freeze({
  sameAs: Object.freeze({
    description: 'owl:sameAs: the two records describe one thing. Fixed while RDF is on; read symmetric and transitive.',
    symmetric: true, transitive: true,
  }),
  differentFrom: Object.freeze({
    description: 'owl:differentFrom: the two records describe different things. Fixed while RDF is on; read symmetric.',
    symmetric: true,
  }),
});

/** The fixed labels, in the order a refusal names them. */
export const RDF_FIXED_LABELS: readonly string[] = Object.freeze(Object.keys(RDF_FIXED_DEFINITIONS));

/** The type fields of the hierarchy (Q-770): entity, fact and chrono types only, and only while RDF is on. */
export const RDF_TYPE_RELATION_FIELDS = Object.freeze(['subTypeOf', 'equivalentTo', 'disjointWith'] as const);
export type TypeRelationField = typeof RDF_TYPE_RELATION_FIELDS[number];

/** Whether a meta has RDF switched on: the one reading of the switch, `rdf.enabled === true` (absent is off). */
export const rdfIsOn = (meta: { readonly rdf?: SpaceMeta['rdf'] } | undefined | null): boolean => meta?.rdf?.enabled === true;

/**
 * `meta` with each fixed definition its edge map does not hold, while RDF is on; any other meta is returned as itself (the same object), so
 * a space that is not switched on reads byte for byte what it read before. An own definition of a fixed label is never overwritten (the
 * save doors refuse one while RDF is on; a peer's layer may still bring one, and it is the space's to keep).
 */
export function withRdfFixedDefinitions<M extends { readonly rdf?: SpaceMeta['rdf']; readonly typeSchemas?: SpaceMeta['typeSchemas'] }>(meta: M): M {
  if (!rdfIsOn(meta)) return meta;
  const edges = meta.typeSchemas?.edge;
  const missing = RDF_FIXED_LABELS.filter(label => !(edges && Object.hasOwn(edges, label)));
  if (missing.length === 0) return meta;
  const edge: Record<string, TypeSchema> = { ...(edges ?? {}) };
  for (const label of missing) edge[label] = RDF_FIXED_DEFINITIONS[label as keyof typeof RDF_FIXED_DEFINITIONS] as TypeSchema;
  return { ...meta, typeSchemas: { ...(meta.typeSchemas ?? {}), edge } };
}

/** Whether `def`, under `kind` and `label`, is the fixed definition itself (by identity): what the merge put there, never an own one. */
export function isFixedDefinition(kind: string, label: string, def: unknown): boolean {
  return kind === 'edge' && Object.hasOwn(RDF_FIXED_DEFINITIONS, label)
    && def === RDF_FIXED_DEFINITIONS[label as keyof typeof RDF_FIXED_DEFINITIONS];
}
