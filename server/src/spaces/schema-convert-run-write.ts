/**
 * How the run document of a space is written over the document a start or a restart read (`schema-convert-run.ts`), and what it keeps of the one it
 * replaces.
 *
 * ## What it prevents
 *
 * - **A replace of a document the writer did not read.** A new run is inserted where none exists (a duplicate key means another start wrote first), and
 *   any other write is a replace of exactly the generation read: it answers `false` when the document moved, and the caller reads again.
 * - **A tally lost to a restart (F13, R2).** A pass counts each record as it lands, one `$inc` of the counts (and of `unconvertedNotListed`, the
 *   unconverted records the run did not list) on its generation. A restart of an UNFINISHED run replaces that run, so a record counted between the
 *   restart's read and its write was written away. Over an unfinished run the replace keeps the counts and the unlisted tally the store holds now, in
 *   one atomic step on the stored document.
 * - **The old run's tally in a new run (R1).** The run document is never deleted: a finished run (`complete`, or `failed` and given up) stays as the
 *   status, and a later start replaces it. No pass counts on a finished run, so there is nothing to keep, and the new run starts from zero: a plain
 *   replace. Keeping the stored counts there added the old run's tally to the new one and started its listing at the old count.
 *
 * It names the run document only by the three fields it reads ({@link StoredRun}), so it imports nothing from the run module that imports it.
 */
import type { Document } from 'mongodb';
import { col, asFilter } from '../db/mongo.js';
import { spaceCollection } from '../db/space-collection.js';
import { isDuplicateKeyOnly } from '../db/write-errors.js';

/** The fields of the run document this module reads; the document itself is `SchemaConvertRunDoc` (`schema-convert-run.ts`). */
export interface StoredRun {
  readonly _id: string;
  readonly generation: number;
  readonly state: 'running' | 'complete' | 'failed';
}

const stored = (spaceId: string) => col<StoredRun>(spaceCollection(spaceId, 'schemaConvertRun'));

/** A run that still has work: `running` (an owed run is never set `failed`, so it stays running; a failed one is a status a new start replaces). */
export const unfinished = <R extends StoredRun>(run: R | null): run is R => run !== null && run.state === 'running';

/**
 * Write `doc` as the run of `spaceId` over exactly the document `read` was: inserted where none existed, or replaced where the stored one is still the
 * generation read. Answers whether it was written.
 */
export async function writeRunOver<R extends StoredRun>(spaceId: string, read: R | null, doc: R): Promise<boolean> {
  if (read === null) {
    try {
      await stored(spaceId).insertOne(doc);
      return true;
    } catch (err) {
      if (isDuplicateKeyOnly(err)) return false;
      throw err;
    }
  }
  const filter = asFilter<StoredRun>({ _id: read._id, generation: read.generation });
  if (!unfinished(read)) return (await stored(spaceId).replaceOne(filter, doc)).matchedCount === 1;
  // `$literal`: nothing in the document (a step's value, a type's name) is read as an expression. `$mergeObjects` lays the stored tally over it; a stored
  // `unconvertedNotListed` that is absent leaves the document's, which is absent too (it is only ever raised by an `$inc` that creates it).
  const keep = [{ $replaceWith: { $mergeObjects: [{ $literal: doc }, { counts: '$counts', unconvertedNotListed: '$unconvertedNotListed' }] } }];
  return (await stored(spaceId).updateOne(filter, keep as unknown as Document[])).matchedCount === 1;
}
