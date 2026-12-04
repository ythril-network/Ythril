/**
 * A question put to a read set that its load was never asked for: a stale read, answered as a lost race.
 *
 * ## What it prevents
 *
 * A write is planned against a read the WANT built from the schema, and judged by the schema as it stands when the plan runs. A schema save between
 * the two (a label gained `functional`, RDF was switched on) makes the plan ask for a count or an identity walk the want did not name. That is no bug of
 * the caller and no 500: the planner's loop answers it as it answers a lost race (`WriteConflict`, 409), and asked again the want is the new schema's.
 *
 * Its own leaf, so the read set and the identity check (which the read set imports) both throw the one class without importing each other.
 */
import type { RefKind } from '../../config/types-knowledge.js';

/** The edge a stale question was about: its triplet, with the end kinds when it names them. */
export interface MissedEdge { from: string; to: string; label: string; fromKind?: RefKind | undefined; toKind?: RefKind | undefined }

export class ReadSetMiss extends Error {
  constructor(message: string, readonly edge: MissedEdge) {
    super(message);
    this.name = 'ReadSetMiss';
  }
}
