/**
 * All that ONE space holds, in bytes: the figure its storage limit (`maxGiB`) is compared with (Q-982).
 *
 * ## What counts
 *
 * Its files and staged uploads as they stand on disk; the data of every collection that carries its name; and what accepted writes will still derive
 * (`quota/derived-size.ts`): a vector for each waiting job, the parts of each waiting text file.
 *
 * ## What it prevents
 *
 * - **A figure that does not fall.** Indexes are not in it. Their pages keep a high-water mark after a delete, so a space that is full and then
 *   emptied would stay full. The instance's figure (`measureUsage`) counts them, so the disk stays guarded there.
 * - **A part nobody counts.** Collections are found by their name, not by a list, so one that stands beside the listed ones for a while (an index that
 *   is being built) counts too. A space id holds no underscore (`spaceCollection` refuses it), so `<id>_` is no other space's.
 * - **A figure that is read from every record.** `dataSize` with `estimate` answers from the store's own bookkeeping, for a large collection as fast as
 *   for a small one. After a hard stop of the database it can be off by what the last minute wrote, until somebody runs `validate`; a size
 *   that cannot be right counts as none ({@link sumOfSizes}).
 *
 * ## What it does not count
 *
 * Documents whose text is not their bytes (PDF, Word, EPUB) while they wait: how much text they hold is known only once they are read.
 *
 * ## What it counts too large
 *
 * A waiting job counts as one vector until it ran, also for a record that has its vector already or, by its own word or its type's or space's, takes none:
 * only the record tells, and it is not read here.
 *
 * It throws when the store does not answer: a caller that decides by it (`quota/space-room.ts`) then refuses nobody.
 */
import { getEmbeddingConfig } from '../config/loader.js';
import type { MediaJobDoc } from '../config/types.js';
import { countEmbedJobsByLane } from '../brain/embed-queue.js';
import { EMBED_LANE_NAMES } from '../brain/embed-job-names.js';
import { asFilter, col, getDb } from '../db/mongo.js';
import { spaceCollection } from '../db/space-collection.js';
import { stagedUploadsRoot } from '../files/chunks.js';
import { DEFAULT_MAX_BODY_LENGTH } from '../files/converters/section-chunker.js';
import { TEXT_FORMATS } from '../files/converters/pipeline.js';
import { NOT_A_FLAGGED_ROW } from '../files/live-file-row.js';
import { spaceRoot } from '../files/sandbox.js';
import { textPartsBytes, vectorBytes } from '../quota/derived-size.js';
import { measureDirSize, unreadPaths, type DirSize } from '../quota/quota.js';
import type { Amount } from '../quota/room-ledger.js';
import { log, peerText } from '../util/log.js';
import { mapLimit } from '../util/map-limit.js';
import { SAY_ONCE_WINDOW_MS, warnOnce } from '../util/warn-once.js';

/** Bytes. `files` and `brain` are the two parts the limits know; the others say what is in them. */
export interface SpaceFigure extends Amount {
  /** Of `files`: the parts of uploads that are not finished. */
  readonly uploads: number;
  /** Of `brain`: what the store holds for the space. */
  readonly records: number;
  /** Of `brain`: what accepted writes will still derive. */
  readonly pending: number;
  /** Why the figure is lower than what the space holds; empty when it is whole. */
  readonly incomplete: readonly string[];
}

/** The longest the store may work on one answer. A measurement is asked for by writes that wait. */
const SIZE_READ_MS = 5_000;
/** How many collections are asked for their size at once. */
const SIZES_AT_ONCE = 8;

/** The parts of the space's uploads that are not finished, as they stand on disk. */
export const measureStagedUploads = (spaceId: string): Promise<DirSize> => measureDirSize(stagedUploadsRoot(spaceId));

/** What the store holds for the space and what accepted writes will still derive. It throws when the store does not answer. */
export async function measureStoredPart(spaceId: string): Promise<Pick<SpaceFigure, 'records' | 'pending' | 'incomplete'>> {
  const [sizes, pending] = await Promise.all([collectionSizes(spaceId), pendingBytes(spaceId)]);
  const { bytes: records, incomplete } = sumOfSizes(sizes);
  return { records, pending, incomplete };
}

export async function measureSpaceFigure(spaceId: string): Promise<SpaceFigure> {
  const [files, uploads, { records, pending, incomplete }] = await Promise.all([
    measureDirSize(spaceRoot(spaceId)), measureStagedUploads(spaceId), measureStoredPart(spaceId),
  ]);
  return {
    files: files.bytes + uploads.bytes, uploads: uploads.bytes,
    brain: records + pending, records, pending,
    incomplete: [...unreadPaths([...files.unreadable, ...uploads.unreadable]), ...incomplete],
  };
}

/** What the store said one collection holds. `size` is its word, not yet known to be a size. */
export interface CollectionSize { readonly collection: string; readonly size: unknown }

const wrongSizeSaid = warnOnce<string>({ every: SAY_ONCE_WINDOW_MS });

/**
 * The sum of the sizes that can be right. One below zero, or no number, counts as none. That is said in the log, since `validate` on that collection puts it
 * right, and as a reason beside the sum, which is only the least the space holds then.
 */
export function sumOfSizes(sizes: readonly CollectionSize[]): { bytes: number; incomplete: string[] } {
  let bytes = 0;
  const incomplete: string[] = [];
  for (const { collection, size } of sizes) {
    if (typeof size === 'number' && Number.isFinite(size) && size >= 0) { bytes += size; continue; }
    incomplete.push(`records: the database gave no usable size for ${peerText(collection)}`);
    wrongSizeSaid(collection, () => log.warn(`The database says that ${peerText(collection)} holds ${peerText(size)} bytes; it counts as empty for its space's `
      + 'storage limit until the validate command has run on it (a hard stop of the database can leave such a size)'));
  }
  return { bytes, incomplete };
}

async function collectionSizes(spaceId: string): Promise<CollectionSize[]> {
  const db = getDb();
  // The name of a listed collection less its part: `spaceCollection` is what refuses an id that would reach into another space's.
  const prefix = spaceCollection(spaceId, 'facts').slice(0, -'facts'.length);
  const names = (await db.listCollections({ name: { $regex: `^${prefix}` } }, { nameOnly: true, maxTimeMS: SIZE_READ_MS }).toArray()).map(c => c.name);
  return mapLimit(names, SIZES_AT_ONCE, async (collection) => {
    const { size } = await db.command({ dataSize: `${db.databaseName}.${collection}`, estimate: true, maxTimeMS: SIZE_READ_MS }) as { size?: unknown };
    return { collection, size };
  });
}

/** A re-index replaces vectors that are counted, so its jobs bring nothing. */
const LANES_THAT_ADD = EMBED_LANE_NAMES.filter(lane => lane !== 'rebuild');
const WAITING: readonly MediaJobDoc['status'][] = ['pending', 'processing'];

async function pendingBytes(spaceId: string): Promise<number> {
  const { dimensions } = getEmbeddingConfig();
  const [lanes, texts] = await Promise.all([countEmbedJobsByLane(spaceId, { maxTimeMS: SIZE_READ_MS }), waitingTexts(spaceId)]);
  const vectors = LANES_THAT_ADD.reduce((n, lane) => n + lanes[lane].pending + lanes[lane].processing, 0);
  return vectors * vectorBytes(dimensions) + textPartsBytes(texts.bytes, texts.parts, dimensions);
}

/** The bytes of the text files that wait to be cut into parts, and how many parts that makes. */
async function waitingTexts(spaceId: string): Promise<{ bytes: number; parts: number }> {
  const size = '$file.sizeBytes';
  const [found] = await col<MediaJobDoc>(spaceCollection(spaceId, 'mediaJobs')).aggregate<{ bytes: number; parts: number }>([
    { $match: asFilter<MediaJobDoc>({ status: { $in: WAITING }, mediaType: 'text', resolvedFormat: { $in: TEXT_FORMATS } }) },
    { $lookup: { from: spaceCollection(spaceId, 'files'), localField: '_id', foreignField: '_id',
      pipeline: [{ $match: NOT_A_FLAGGED_ROW }, { $project: { sizeBytes: 1 } }], as: 'file' } },
    { $unwind: '$file' },
    { $group: { _id: null, bytes: { $sum: size }, parts: { $sum: { $ceil: { $divide: [size, DEFAULT_MAX_BODY_LENGTH] } } } } },
  ], { maxTimeMS: SIZE_READ_MS }).toArray();
  return found ?? { bytes: 0, parts: 0 };
}
