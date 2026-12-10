import type { RecordKind } from './record-kinds';

/**
 * The filter of an edge end by the kind of record it names: the one spelling of "this end is a record of kind K" that the client sends to the
 * filter door (bundle-443, A2).
 *
 * ## What it prevents
 *
 * Three spellings of "this end is an entity": the server's `endIsRecord` (`$in` with `null`), the edge panel's and the relations module's own.
 * An edge names the kind of an end only when it is not an entity, so an entity end is stored with no kind or, from an older writer, `entity`;
 * `$in` with `null` matches both, and unlike `$nin` or `$exists: false` it can use the `from`/`to` index prefix. A reader that spelled it another
 * way would list another set of edges for the same record than the server's own walk counts.
 */

/** The stored `fromKind` or `toKind` of an entity end: absent (the edge names no kind) or `entity`, in the server's `$in` form. */
export const ENTITY_END = { $in: [null, 'entity'] } as const;

/** The value of `fromKind` or `toKind` that selects an end of record kind `kind`. */
export function endKindFilter(kind: RecordKind): RecordKind | typeof ENTITY_END {
  return kind === 'entity' ? ENTITY_END : kind;
}
