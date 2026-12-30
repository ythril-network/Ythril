/**
 * How much bigger does a file make its space? The size every door that stores one asks for with `withRoom` (Q-982).
 *
 * A file brings its bytes and its row, and a text brings its parts once it is processed: each holds the text again and a vector, which together are more
 * than the file. So they are asked for here, as the figure of a space counts them while the file waits (`spaces/space-figure.ts`).
 *
 * How many parts there are is known only once the file is read, and of a PDF or a Word document not even how much text it holds. So the worker asks a second
 * time, for what it has made of the file and before it stores the first of it ({@link conversionGrowth}). What it derives from a picture or a recording is
 * small: nothing is asked for it, and the next measurement sees it.
 *
 * A file over a stored one takes its place, and what that one holds is read only when the new one does not fit beside it.
 */
import { storedFileEmbeddingSuppressed } from '../brain/suppress-embeddings.js';
import { getEmbeddingConfig } from '../config/loader.js';
import type { FileMetaDoc } from '../config/types.js';
import { readStoredById } from '../db/read-by-id.js';
import { spaceCollection } from '../db/space-collection.js';
import { textPartsBytes } from '../quota/derived-size.js';
import { bodiesGrowth, growthTogether } from '../quota/record-growth.js';
import type { Growth } from '../quota/room-ledger.js';
import { toDocId } from '../util/paths.js';
import { documentsAreOff } from './converters/extraction-level.js';
import { picturesToStore, resolveInputFormat, TEXT_FORMATS, type ConversionResult, type ResolvedFormat } from './converters/pipeline.js';
import { DEFAULT_MAX_BODY_LENGTH } from './converters/section-chunker.js';
import { NOT_A_FLAGGED_ROW } from './live-file-row.js';

/** What a door was told about the file beside its bytes: `meta` with its links, as a request states them. */
export interface StatedFile { meta?: object | undefined; contentType?: string | undefined; inputFormat?: string | undefined }

export function fileGrowth(spaceId: string, filePath: string, bytes: number, { meta = {}, contentType, inputFormat }: StatedFile = {}): Growth {
  const key = toDocId(filePath);
  const isCut = TEXT_FORMATS.includes(resolveInputFormat(filePath, contentType, inputFormat)) && !documentsAreOff(spaceId);
  const parts = (size: number): number => (isCut ? waitingTextBytes(size) : 0);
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

/** What the parts of a text are taken for by its size alone, as `spaces/space-figure.ts` counts them while it waits. */
const waitingTextBytes = (size: number): number => textPartsBytes(size, Math.ceil(size / DEFAULT_MAX_BODY_LENGTH), getEmbeddingConfig().dimensions);

/**
 * What a document that was read brings beside itself: its parts, the converted text and the pictures, both with a row of their own. It takes the place of what
 * the space counts for a text that waits, so a text whose parts were foreseen always has room.
 */
export async function conversionGrowth(
  spaceId: string, filePath: string, format: ResolvedFormat, { chunks, convertedMarkdown, extractedImages }: ConversionResult,
): Promise<Growth> {
  const key = toDocId(filePath);
  const dimensions = await storedFileEmbeddingSuppressed(spaceId, key) ? 0 : getEmbeddingConfig().dimensions;
  const text = chunks.reduce((sum, { headingText, content }) => sum + Buffer.byteLength(headingText ?? '') + Buffer.byteLength(content), 0);
  const { pictures, bytes } = picturesToStore(extractedImages);
  const rows = pictures.length + (convertedMarkdown === null ? 0 : 1);
  return growthTogether([
    bodiesGrowth(spaceId, Array.from({ length: rows }, () => ({ kind: 'file', body: {} }))),
    {
      files: Buffer.byteLength(convertedMarkdown ?? '') + bytes, brain: textPartsBytes(text, chunks.length, dimensions),
      replaced: async () => {
        if (!TEXT_FORMATS.includes(format)) return {};
        const stored = await readStoredById<FileMetaDoc>(spaceCollection(spaceId, 'files'), [key], { sizeBytes: 1 }, { filter: NOT_A_FLAGGED_ROW });
        return { brain: waitingTextBytes(stored.get(key)?.sizeBytes ?? 0) };
      },
    },
  ]);
}
