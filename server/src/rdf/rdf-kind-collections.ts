/**
 * The collection each RDF record kind lives in, in the mapper's walk order: the one list the records export, the quad source, the triple index's
 * follower, journal and change stream, and the verify read name a kind's collection from.
 *
 * ## What it prevents
 *
 * - **A kind the mapper adds that some reader does not walk.** The list is built from the mapper's `RDF_RECORD_KINDS` and keyed by kind, so a new kind is
 *   a compile error here until it names its collection, and every reader walks it.
 * - **An import cycle through the readers.** It imports only the mapper's kinds: the triple index's change stream reads it without importing the members of
 *   an RDF read (`rdf-members.ts`), whose rights and config reach back to the space lifecycle that stops the stream.
 */
import { RDF_RECORD_KINDS, type RdfRecordKind } from './record-triples.js';
import type { BrainCollection } from '../config/types-knowledge.js';

/** The collection each kind lives in: keyed by kind, so a kind the mapper adds is a compile error here until it names its collection. */
const COLLECTION_OF: Readonly<Record<RdfRecordKind, BrainCollection>> = Object.freeze({
  entity: 'entities', fact: 'facts', chrono: 'chrono', edge: 'edges', link: 'links', file: 'files',
});

/** The kinds a member's records are read in, in walk order (the mapper's `RDF_RECORD_KINDS`), each with its collection. */
export const RDF_KIND_COLLECTIONS: ReadonlyArray<{ readonly kind: RdfRecordKind; readonly collection: BrainCollection }> = Object.freeze(
  RDF_RECORD_KINDS.map(kind => Object.freeze({ kind, collection: COLLECTION_OF[kind] })));

/** The collection the records of `kind` live in. */
export function rdfKindCollection(kind: RdfRecordKind): BrainCollection {
  return RDF_KIND_COLLECTIONS.find(w => w.kind === kind)!.collection;
}
