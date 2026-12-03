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
import { labelReadings, type LabelReadings } from '@ythril-network/schema/internal';
import { LruMap } from '../util/lru-map.js';
import { reservedEdgeNames } from './reserved-edge-names.js';

/**
 * What the memo reads of a write's `MetaForWrite` (`schema-stamp.ts`): its edge types and its stamp's fingerprint. Named structurally and
 * never imported, so this leaf stays out of the import cycle `schema-stamp.ts` sits in when the edge planner imports it (Q-767;
 * check-i-architecture-dependency-direction).
 */
export interface ReadingsSource {
  readonly meta?: { readonly typeSchemas?: { readonly edge?: Parameters<typeof labelReadings>[0] } } | undefined;
  readonly stamp: { readonly fp: string };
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
  const readings = labelReadings(write.meta?.typeSchemas?.edge, reservedEdgeNames());
  memo.set(key, readings);
  return readings;
}

/** How many times the readings were computed. For the test that holds the memo to computing once per schema version. */
export function _closureBuildCount(): number { return builds; }
