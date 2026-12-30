/**
 * The staged ranges of uploads in a real folder, with a measurement of a space that reads that folder: what the tests of `files/upload-room.ts` stand on.
 *
 * The upload door's own functions run (`files/chunks.ts`), and the room is asked for as every writer asks. Only the measurement is this module's: it adds
 * up the files it finds, so that an oracle can compare the server's sums with the folder, and no database is needed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { tempInstanceDir, removeInstanceDir, bootInstance } from './_vote-round-instance.mjs';
import { importOrFail } from '../_shared/import-or-fail.mjs';

const GiB = 1024 ** 3;

export const filesBelow = (at) => (fs.existsSync(at) ? fs.readdirSync(at, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)) : []);
export const bytesBelow = (at) => filesBelow(at).reduce((sum, file) => { try { return sum + fs.statSync(file).size; } catch { return sum; } }, 0);

/** Boot an instance of its own. `close` removes it. */
export async function openStagedUploads(prefix) {
  const dir = tempInstanceDir(prefix);
  const loader = await bootInstance(dir, { instanceId: 'staged-uploads', spaces: [{ id: 'first', label: 'first', folders: [] }] });
  const room = await importOrFail('server/dist/quota/space-room.js', 'the question a write asks for room');
  const chunks = await importOrFail('server/dist/files/chunks.js', 'the staged ranges of an upload');
  const treeOf = (space) => path.join(dir, 'data', 'files', space);
  const stagingOf = (space) => chunks.stagedUploadsRoot(space);
  const sources = {
    measureSpace: async (id) => {
      const uploads = bytesBelow(stagingOf(id)), files = uploads + bytesBelow(treeOf(id));
      return { files, uploads, brain: 0, records: 0, pending: 0, incomplete: [] };
    },
    dropIdleUploads: (of) => chunks.dropIdleUploads(of),
  };
  room.defineRoomSources(sources);
  return {
    loader, room, chunks, treeOf, stagingOf,
    /** What the room is measured with, for a case that puts something in between. */
    sources,
    /** `limit`: in bytes; without it the space has none. */
    addSpace: (id, limit) => loader.mutateConfig((cfg) => { cfg.spaces.push({ id, label: id, folders: [], ...(limit === undefined ? {} : { maxGiB: limit / GiB }) }); }),
    setLimit: (id, limit) => loader.mutateConfig((cfg) => { cfg.spaces.find((s) => s.id === id).maxGiB = limit / GiB; }),
    removeSpace: (id) => loader.mutateConfig((cfg) => { cfg.spaces = cfg.spaces.filter((s) => s.id !== id); }),
    /** Where the ranges of one upload are staged. */
    folderOf: (space, name, total) => path.join(stagingOf(space), chunks.uploadId(space, name, total)),
    close: () => removeInstanceDir(dir),
  };
}

/** Make every staged upload of a space look as if its last range came `ms` ago. */
export function ageUploads(staging, ms) {
  const then = new Date(Date.now() - ms);
  if (fs.existsSync(staging)) for (const upload of fs.readdirSync(staging)) fs.utimesSync(path.join(staging, upload), then, then);
}
