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
 */
import type { Collection, Document } from 'mongodb';
import { asFilter } from '../db/mongo.js';
import { isDuplicateKeyOnly } from '../db/write-errors.js';
import type { SchemaConvertRunDoc } from './schema-convert-run.js';

/** A run that still has work: `running` (an owed run is never set `failed`, so it stays running; a failed one is a status a new start replaces). */
export const unfinished = (run: SchemaConvertRunDoc | null): run is SchemaConvertRunDoc => run !== null && run.state === 'running';

/**
 * Write `doc` as the run of its space over exactly the document `read` was: inserted where none existed, or replaced where the stored one is still the
 * generation read. Answers whether it was written.
 */
export async function writeRunOver(runs: Collection<SchemaConvertRunDoc>, read: SchemaConvertRunDoc | null, doc: SchemaConvertRunDoc): Promise<boolean> {
  if (read === null) {
    try {
      await runs.insertOne(doc);
      return true;
    } catch (err) {
      if (isDuplicateKeyOnly(err)) return false;
      throw err;
    }
  }
  const filter = asFilter<SchemaConvertRunDoc>({ _id: read._id, generation: read.generation });
  if (!unfinished(read)) return (await runs.replaceOne(filter, doc)).matchedCount === 1;
  // `$literal`: nothing in the document (a step's value, a type's name) is read as an expression. `$mergeObjects` lays the stored tally over it; a stored
  // `unconvertedNotListed` that is absent leaves the document's, which is absent too (it is only ever raised by an `$inc` that creates it).
  const keep = [{ $replaceWith: { $mergeObjects: [{ $literal: doc }, { counts: '$counts', unconvertedNotListed: '$unconvertedNotListed' }] } }];
  return (await runs.updateOne(filter, keep as unknown as Document[])).matchedCount === 1;
}
