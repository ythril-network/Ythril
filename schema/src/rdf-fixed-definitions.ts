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

/** The fixed definitions, frozen: the merge hands these very objects in; {@link isFixedDefinition} knows them, and any copy of them, from an own one. */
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

/** What a merge answered for one input meta: the parts it read, so a changed meta is merged afresh, and the merged meta handed back. */
interface Merged { readonly rdf: unknown; readonly typeSchemas: unknown; readonly edges: unknown; readonly missing: string; readonly out: object }
const mergedByMeta = new WeakMap<object, Merged>();

/**
 * `meta` with each fixed definition its edge map does not hold, while RDF is on; any other meta is returned as itself (the same object), so
 * a space that is not switched on reads byte for byte what it read before. An own definition of a fixed label is never overwritten (the
 * save doors refuse one while RDF is on; a peer's layer may still bring one, and it is the space's to keep).
 *
 * The same input meta gives the same merged object (a WeakMap on the input), so the caches keyed on the meta object (the type closure, the
 * label readings, the claimed term addresses) are hit by every request after the first, never rebuilt per request. The answer is made afresh
 * when the input's rdf, type schemas or edge map is another object, or a fixed label's presence has changed.
 */
export function withRdfFixedDefinitions<M extends { readonly rdf?: SpaceMeta['rdf']; readonly typeSchemas?: SpaceMeta['typeSchemas'] }>(meta: M): M {
  if (!rdfIsOn(meta)) return meta;
  const edges = meta.typeSchemas?.edge;
  const missing = RDF_FIXED_LABELS.filter(label => !(edges && Object.hasOwn(edges, label)));
  if (missing.length === 0) return meta;
  const held = mergedByMeta.get(meta);
  const key = missing.join(',');
  if (held && held.rdf === meta.rdf && held.typeSchemas === meta.typeSchemas && held.edges === edges && held.missing === key) return held.out as M;
  const edge: Record<string, TypeSchema> = { ...(edges ?? {}) };
  for (const label of missing) edge[label] = RDF_FIXED_DEFINITIONS[label as keyof typeof RDF_FIXED_DEFINITIONS] as TypeSchema;
  const out = { ...meta, typeSchemas: { ...(meta.typeSchemas ?? {}), edge } };
  mergedByMeta.set(meta, { rdf: meta.rdf, typeSchemas: meta.typeSchemas, edges, missing: key, out });
  return out;
}

/**
 * Whether `def`, under `kind` and `label`, is the fixed definition: the one the merge put there, or one equal to it by CONTENT, never an own
 * one. By content, not identity: a definition read back from a version text (`versionMetaOf`, the stamp-mode dry run, the version diff) is
 * an object of its own with the fixed content, and counted as an own edge type it closed the allowlist of a space that declared none
 * The fixed definitions hold plain values only, so each field is compared as it is.
 */
export function isFixedDefinition(kind: string, label: string, def: unknown): boolean {
  if (kind !== 'edge' || !Object.hasOwn(RDF_FIXED_DEFINITIONS, label)) return false;
  if (typeof def !== 'object' || def === null || Array.isArray(def)) return false;
  const fixed = RDF_FIXED_DEFINITIONS[label as keyof typeof RDF_FIXED_DEFINITIONS] as Readonly<Record<string, unknown>>;
  const keys = Object.keys(def);
  return keys.length === Object.keys(fixed).length && keys.every(k => Object.hasOwn(fixed, k) && (def as Record<string, unknown>)[k] === fixed[k]);
}
