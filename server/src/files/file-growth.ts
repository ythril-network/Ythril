/**
 * How much bigger does a file make its space? The size every door that stores one asks for with `withRoom` (Q-982).
 *
 * A file brings its bytes and its row, and a text brings its parts once it is processed: each holds the text again and a vector, which together are more
 * than the file. So they are asked for here, as the figure of a space counts them while the file waits (`spaces/space-figure.ts`). What a PDF, a Word
 * document or a picture will hold is known only once it is read: nothing is asked for it, and the next measurement sees it.
 *
 * A file over a stored one takes its place, and what that one holds is read only when the new one does not fit beside it.
 */
import { getEmbeddingConfig } from '../config/loader.js';
import type { FileMetaDoc } from '../config/types.js';
import { readStoredById } from '../db/read-by-id.js';
import { spaceCollection } from '../db/space-collection.js';
import { textPartsBytes } from '../quota/derived-size.js';
import { bodiesGrowth, growthTogether } from '../quota/record-growth.js';
import type { Growth } from '../quota/room-ledger.js';
import { toDocId } from '../util/paths.js';
import { documentsAreOff } from './converters/extraction-level.js';
import { resolveInputFormat, TEXT_FORMATS } from './converters/pipeline.js';
import { DEFAULT_MAX_BODY_LENGTH } from './converters/section-chunker.js';

/** What a door was told about the file beside its bytes: `meta` with its links, as a request states them. */
export interface StatedFile { meta?: object | undefined; contentType?: string | undefined; inputFormat?: string | undefined }

export function fileGrowth(spaceId: string, filePath: string, bytes: number, { meta = {}, contentType, inputFormat }: StatedFile = {}): Growth {
  const key = toDocId(filePath);
  const isCut = TEXT_FORMATS.includes(resolveInputFormat(filePath, contentType, inputFormat)) && !documentsAreOff(spaceId);
  const parts = (size: number): number => (isCut ? textPartsBytes(size, Math.ceil(size / DEFAULT_MAX_BODY_LENGTH), getEmbeddingConfig().dimensions) : 0);
  const content: Growth = {
    files: bytes, brain: parts(bytes),
    replaced: async () => {
      const stored = (await readStoredById<FileMetaDoc>(spaceCollection(spaceId, 'files'), [key], { sizeBytes: 1, deletedAt: 1 })).get(key);
      // The row of a deleted file stands for bytes that are gone.
      const held = stored?.deletedAt === undefined ? stored?.sizeBytes ?? 0 : 0;
      return { files: held, brain: parts(held) };
    },
  };
  return growthTogether([bodiesGrowth(spaceId, [{ kind: 'file', id: key, body: meta }]), content]);
}
