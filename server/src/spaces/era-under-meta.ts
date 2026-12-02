/**
 * The era resolver (`unitless-unit.ts`) for a reader that holds a meta and no write pair: the converted-value sweep and the arrival writer (Q-1002).
 *
 * ## Why its own module
 *
 * It names the meta's fingerprint (`schema-stamp.ts`), and the resolver must not: the writers that ask the resolver sit in the server's largest
 * import cycle with the stamp module, and a resolver that named it would join that cycle (`check-i-architecture-dependency-direction`).
 *
 * ## What it prevents
 *
 * A keep writer naming a stamp of its own: the pair is `meta` and the fingerprint of exactly that meta, with the space's unfinished run as the
 * fallback of a row that has no era of its own.
 */
import type { KnowledgeType, SpaceMeta } from '../config/types.js';
import { schemaFingerprintOf } from './schema-stamp.js';
import { eraResolverFor, UNFINISHED_RUN, type EraReading, type EraResolver } from './unitless-unit.js';

/**
 * {@link eraResolverFor} under `meta` and its fingerprint, with the space's run as the fallback: one batched read for the page of `rows`.
 * `reading.arriving`: the rows ARRIVE (the arrival writer's and the recorder's documents), so they land now, above every floor, and never
 * take the unit of a unit-stamp step a run holds for rows that landed before it began.
 */
export function eraResolverUnder(spaceId: string, meta: SpaceMeta | undefined, kind: KnowledgeType, rows: readonly object[], reading?: EraReading): Promise<EraResolver> {
  return eraResolverFor(spaceId, { meta, stamp: { fp: schemaFingerprintOf({ ...(meta ? { meta } : {}) }) } }, kind, rows, UNFINISHED_RUN, reading);
}
