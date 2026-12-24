/**
 * Removing the edges that name a record that is gone: a file, a fact or a chrono entry this instance removed (Q-1141).
 *
 * ## The question it answers
 *
 * *"These records are gone. Which edges say something about them, and which of those may this instance take?"* Those that name one at EITHER end and
 * that were written here. One answer, asked by the delete of a file (`removeEdgesOfDeletedFiles`, `files/remove-file-here.ts`) and by the removal of a
 * fact or a chrono entry, or of an unresolved version of one (`record-removal.ts`, `forks.ts`).
 *
 * ## Why either end, where a link goes only with the record it starts at
 *
 * A link belongs to the record it starts at: it is a line in that record's own list, so removing the record it points at would edit somebody's list.
 * An edge belongs to neither end. It says how two things relate, and says nothing once one of them is gone. A link pointing at a removed record
 * is therefore left, and an edge is not.
 *
 * ## What it prevents, and what it leaves
 *
 *  - An edge left behind names nothing, and what is stored under the same id next inherits it: a new file at the old path is cited for what the old
 *    one said.
 *  - **An edge another instance wrote stays** (`writtenHereFilter`, ADR 05): no action here decides what another instance holds.
 *  - **An edge written since stays.** The record can be stored under its id again while this runs, so only edges last written by `writtenUntil` go. By
 *    `updatedAt`, not `createdAt`: an edge that is saved again keeps the time it was made and is the new record's all the same.
 *
 * An entity's edges are not asked about here: an entity delete is refused while something names it, or removes what does by its own cascade
 * (`entity-delete-cascade.ts`, `gone-entity-references.ts`).
 */
import { col, asFilter } from '../db/mongo.js';
import { andPredicates } from '../db/and-predicates.js';
import { READ_CHUNK } from '../db/read-by-id.js';
import { spaceCollection } from '../db/space-collection.js';
import { endIsOneOf } from './edge-ends-of-record.js';
import { LANDING_ORDER } from './list-sort.js';
import { writtenHereFilter } from '../sync/written-here.js';
import { inChunks } from '../util/chunks.js';
import type { WebhookActor } from '../webhooks/webhook-actor.js';
import type { RefKind } from '../config/types-knowledge.js';
import type { EdgeDoc } from '../config/types.js';

/** The kinds of record whose edges go with it. */
export type EdgeEndKind = Exclude<RefKind, 'entity'>;

/** The edge ids one read answers: the edges of one record have no cap, so they are read and removed a page at a time. */
const EDGES_PER_READ = 1_000;

/**
 * Remove the edges written here, last written by `writtenUntil` (any time when absent), that name one of `ids` (records of `kind`) at either end, each
 * with its tombstone and, for an `actor`, its `edge.deleted`. A failure is thrown. A file's delete is then still owed and its retry finishes it; a fact or a chrono
 * entry is gone by then, so its remover says in the log what may be left (`record-removal.ts`). Returns how many went.
 */
export async function removeEdgesNaming(
  spaceId: string, kind: EdgeEndKind, ids: readonly string[], { writtenUntil, actor }: { writtenUntil?: string | undefined; actor?: WebhookActor | undefined } = {},
): Promise<number> {
  if (ids.length === 0) return 0;
  // Imported where it runs: `record-removal.ts` removes through this module after a fact or a chrono entry went.
  const { removeRecords } = await import('./record-removal.js');
  const edges = col<EdgeDoc>(spaceCollection(spaceId, 'edges'));
  let removed = 0;
  for (const part of inChunks(ids, READ_CHUNK)) {
    // The whole condition again in the delete itself (`filter`): an edge moved or saved again since it was read is not removed.
    const filter = andPredicates(
      { $or: [endIsOneOf('from', part, kind), endIsOneOf('to', part, kind)] },
      writtenHereFilter(),
      writtenUntil === undefined ? undefined : { $or: [{ updatedAt: { $lte: writtenUntil } }, { updatedAt: { $exists: false }, createdAt: { $lte: writtenUntil } }] },
    )!;
    for (;;) {
      // The latest to land first: the embedder works through its jobs from the oldest, so the two meet once and not at every edge.
      const page = (await edges.find(asFilter<EdgeDoc>(filter), { projection: { _id: 1 } }).sort(LANDING_ORDER).limit(EDGES_PER_READ).toArray()).map(e => String(e._id));
      const gone = page.length === 0 ? 0 : (await removeRecords(spaceId, 'edge', page, actor, { filter })).size;
      removed += gone;
      // A full page of which nothing went would be read again for ever: every edge of it was moved or saved again meanwhile, so it is not this act's.
      if (page.length < EDGES_PER_READ || gone === 0) break;
    }
  }
  return removed;
}
