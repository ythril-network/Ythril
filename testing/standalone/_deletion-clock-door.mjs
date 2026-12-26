/**
 * What the cases about the clock of a space's file deletions share: a pull door that serves files, a file with its bytes and its row, and what is
 * left of both and of the deletions afterwards.
 *
 * The clock of a space is read once per process, so every case has a space of its own that nothing stamped in before: a test file opens the door
 * with the spaces of its own cases only, since each one is set up as production does it, and a pass over all spaces goes through each.
 */
import { createHash } from 'node:crypto';
import { build } from './_push-door.mjs';
import { openPullDoor } from './_pull-door.mjs';

/** The clock of the deletions, to `_b81c-seed-fault.mjs`: without it the clock of the records is meant. */
export const FIELD = { field: 'positionAt' };
export const HOUR_MS = 3_600_000;
export const LONG_AGO = '2026-09-01T00:00:00.000Z';
/** What `leftOf` answers for a file that is there, and for one that went. */
export const WHOLE = Object.freeze({ bytes: true, row: true });
export const GONE = Object.freeze({ bytes: false, row: false });

const hashOf = text => createHash('sha256').update(text).digest('hex');

/** Open the door on `spaces`, and what the cases ask of it. */
export async function openDeletionClockDoor({ suite, spaces }) {
  const door = await openPullDoor({ suite, spaces, files: true, lateral: true });
  const tombs = await import('../../server/dist/files/tombstones.js');
  const coll = (space, name) => door.coll(space, name);
  return {
    door,
    tombs,
    coll,
    deletionsOf: space => coll(space, 'file_tombstones').find({}).toArray(),
    servedPaths: async (space, after) => (await tombs.publishedFileTombstones(space, after ? { after } : undefined)).map(t => t.path),
    /** A file with its bytes and its row, as one that was uploaded here (or, with `extra.author`, written by a member). */
    async seedFile(space, p, extra = {}, text = `bytes of ${space}/${p}`) {
      door.writeLocalFile(space, p, text);
      await coll(space, 'files').replaceOne({ _id: p }, build.filemeta(space, p, 3, { sizeBytes: text.length, sha256: hashOf(text), ...extra }), { upsert: true });
    },
    /** What is left of the file at `p`: its bytes and its live row. */
    leftOf: async (space, p) => ({ bytes: door.localFileExists(space, p), row: (await coll(space, 'files').findOne({ _id: p, deletedAt: { $exists: false } })) !== null }),
  };
}
