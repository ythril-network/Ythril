/**
 * What does the RDF side keep in memory for one space, and how is it forgotten when the space is deleted?
 *
 * Two things: the triple counts that the query planner reads, and the verdict on the space's RDF schema. Both are bounded for the whole process. A deleted
 * space's would take a slot from the others.
 *
 * What it prevents: a deletion that forgets one of them and not the other. A third one is added here, and the deletion stays as it is.
 */
import { forgetSchemaVerdict } from './rdf-schema-verdict.js';
import { forgetKeptCounts } from './triple-index/kept-counts.js';

/** Forget what the RDF side keeps in memory for the deleted space `spaceId`. */
export function forgetRdfMemoryOf(spaceId: string): void {
  forgetKeptCounts(spaceId);
  forgetSchemaVerdict(spaceId);
}
