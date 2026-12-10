/**
 * A space's label readings (Q-765: what each edge label and each declared inverse name reads as), computed once per schema version.
 *
 * ## What it prevents
 *
 * The owners' cost rule for D-75: no extra document read for any flag, and the closure computed once per schema version and cached. A
 * traversal hop or an edge write asks "what does this label read as" every time; computing the readings per ask is work per hop that grows
 * with the schema. Keyed by anything but the schema's version, the memo answers with a schema the space no longer has.
 *
 * ## The key
 *
 * The schema FINGERPRINT the write already holds (`MetaForWrite.stamp.fp`, `schema-stamp.ts`). It hashes the inlined `typeSchemas`, `$ref`
 * definitions included, and the stamp is re-checked against the library per `$ref`, so equal fingerprints mean equal declarations and a
 * library edit of a referenced edge entry is a new key. A plan schema (`planMetaFor`) carries its own stamp and keys the same way. Readings
 * depend on the schema alone, so two spaces with one schema share an entry. The reserved names (`reservedEdgeNames`) are fixed per build.
 */
import { labelReadings, typeClosure, type LabelReadings } from '@ythril-network/schema/internal';import { LruMap } from '../util/lru-map.js';
import { reservedEdgeNames } from './reserved-edge-names.js';

/**
 * What the memo reads of a write's `MetaForWrite` (`schema-stamp.ts`): its edge types and its stamp's fingerprint. Named structurally and
 * never imported, so this leaf stays out of the import cycle `schema-stamp.ts` sits in when the edge planner imports it (Q-767;
 * check-i-architecture-dependency-direction).
 */
export interface ReadingsSource {
  readonly meta?: TypesOwner | undefined;
  readonly stamp: { readonly fp: string };
}

/** What the readings read of a meta: its edge types, and (Q-778) its whole type map and RDF switch for the entity closure. */
export interface TypesOwner {
  readonly typeSchemas?: { readonly edge?: Parameters<typeof labelReadings>[0] } | undefined;
  readonly rdf?: { readonly enabled?: boolean } | undefined;
}

/**
 * The entity ancestors of `owner`'s types, made on the first ask (only a sub-label under a parent with endpoints asks): a sub-label's endpoint
 * that is a subtype of its parent's is within it (Q-778, `endpoints-outside-parent`), as the save doors judge it. Without an owner, none.
 */
function entityAncestorsIn(owner: TypesOwner | undefined): (type: string) => readonly string[] {
  const typeSchemas = owner?.typeSchemas as Readonly<Record<string, unknown>> | undefined;
  if (typeSchemas === undefined) return () => [];
  let closure: ReturnType<typeof typeClosure> | undefined;
  return (type) => (closure ??= typeClosure(typeSchemas, owner?.rdf?.enabled === true)).ancestorsOf('entity', type);
}

/** Schema versions whose readings are kept, least recently read dropped first: the bound the space-shape cache keeps (`space-shape.ts`). */
const LABEL_READINGS_VERSIONS = 256;
const memo = new LruMap<string, LabelReadings>(LABEL_READINGS_VERSIONS);
let builds = 0;

/** The label readings of the schema `write` validates with, computed once per schema version (its fingerprint). */
export function labelReadingsFor(write: ReadingsSource): LabelReadings {
  const key = write.stamp.fp;
  const held = memo.get(key);
  if (held) return held;
  builds++;
  const readings = labelReadings(write.meta?.typeSchemas?.edge, reservedEdgeNames(), entityAncestorsIn(write.meta));
  memo.set(key, readings);
  return readings;
}

/** The readings of a schema with no edge types: one shared answer. */
const NO_EDGE_TYPES = labelReadings(undefined, new Set());
/**
 * The readings of an edge-type map by its identity (a meta object lives for its schema version and is replaced, never edited, when the schema
 * changes), for the callers that hold a meta and no fingerprint: the validator, the stored-edge report, the schema summary. The same reserved
 * names as {@link labelReadingsFor}, so one label never reads two ways. A map built fresh per call (a `$ref` resolved) misses and is computed.
 * `owner` is the meta `edgeTypes` belongs to (Q-778): its entity closure judges a sub-label's endpoints, so a reader of the hierarchy
 * (`readingOf`, `superOf`) hands it in and reads the hierarchy the save doors kept. Held per owner, so a reading made without one is never
 * answered to a caller that gave one.
 */
const byEdgeTypes = new WeakMap<object, LabelReadings>();
const byOwner = new WeakMap<object, LabelReadings>();
export function labelReadingsOfEdgeTypes(edgeTypes: Parameters<typeof labelReadings>[0], owner?: TypesOwner): LabelReadings {
  if (edgeTypes === undefined) return NO_EDGE_TYPES;
  const memoOf = owner === undefined ? byEdgeTypes : byOwner;
  const keyOf: object = owner ?? edgeTypes;
  const held = memoOf.get(keyOf);
  if (held) return held;
  builds++;
  const readings = labelReadings(edgeTypes, reservedEdgeNames(), entityAncestorsIn(owner));
  memoOf.set(keyOf, readings);
  return readings;
}

/** How many times the readings were computed. For the test that holds the memo to computing once per schema version. */
export function _closureBuildCount(): number { return builds; }
