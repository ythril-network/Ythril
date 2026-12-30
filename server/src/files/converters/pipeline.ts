/**
 * Conversion pipeline orchestration.
 *
 * Exports:
 *   resolveInputFormat(filePath, mimeType?, inputFormat?) → ResolvedFormat
 *   runConversionPipeline(fileBytes, filePath, format, opts) → ConversionResult
 *   storeConversionResults(spaceId, originalFilePath, chunks, convertedMarkdown) → { chunkCount, convertedFileId }
 *   deleteConversionArtifacts(spaceId, originalFilePath) → void
 */

import path from 'path';
import { toDocId } from '../../util/paths.js';
import { authorRef } from '../../config/author.js';
import { removeTree } from '../remove-tree.js';
import { bytesPresentAt } from '../stored-bytes.js';
import { UnstructuredConverter } from './unstructured.js';
import type { ExtractedImage } from './unstructured.js';
import { HtmlConverter } from './html.js';
import { MarkdownPassthrough, PlainTextPassthrough } from './passthrough.js';
import { normaliseMarkdown } from './normaliser.js';
import { sectionChunk } from './section-chunker.js';
import { paragraphChunk } from './paragraph-chunker.js';
import type { Chunk } from './types.js';
import { ConversionUnavailableError } from './types.js';
import { listDir, writeFile, writeFileBytes } from '../files.js';
import { resolveSafePathChecked } from '../sandbox.js';
import { col, asFilter } from '../../db/mongo.js';
import { chunkVectorsFor } from '../chunk-vectors.js';
import { embedTextFor, embedTextForProducer } from '../../brain/embed-text.js';
import type { StoredVectorFields } from '../../brain/stored-vector-fields.js';
import { boundChunks } from './bound-chunks.js';
import { getConfig, getDocumentProcessingConfig, getEmbeddingConfig } from '../../config/loader.js';
import { vlmExtractDocument } from './vlm-extract.js';
import type { FileMetaDoc, DocExtractionMode, TextLevel } from '../../config/types.js';
import type { StepProgress } from './types.js';
import { log, peerText } from '../../util/log.js';
import { enqueueMediaJob, cancelJobsOwnedBy } from '../media/job-queue.js';
import { convertedFileOf, extractedTreeOf, isAtOrUnder, movedRoot, sidecarsOf, type PathKind, type Sidecar } from '../moved-paths.js';
import { sidecarsOwnedBy } from '../sidecar-disk.js';
import { deleteRowsDerivedFrom, rootsOfDirectoryPages, rowsOfFiles, type FileRowSet } from '../derived-rows.js';
import { retireFileMetaMany } from '../file-meta.js';
import { READ_CHUNK, readStoredById } from '../../db/read-by-id.js';
import { NOT_A_FLAGGED_ROW } from '../live-file-row.js';
import { embedConcurrency } from './embed-concurrency.js';
import { embedderLooksDead, newEmbedTally, tallyEmbed } from '../media/embedder-unavailable.js';
import { isAbandonment, shouldHeartbeat, stopIfLeaseLost, fenceOnClaim, writeUnderClaim, type JobClaim } from '../media/lease.js';
import { embedChunksTotal, conversionChunksUnembeddedTotal } from '../../metrics/registry.js';
import { spaceCollection } from '../../db/space-collection.js';
import { markFileProcessing, replaceDerivedFileRows, type DerivedWriteOutcome } from '../derived-fields.js';
import { mapLimit } from '../../util/map-limit.js';
import { inChunks } from '../../util/chunks.js';
import { assertSpaceTakesWrites } from '../../spaces/space-write-gate.js';
import { forgetPathKeyedCache } from '../path-keyed-cache.js';
import { retireEmbedWorkOfRemovedRows } from '../file-embed-work.js';

export type InputFormat = 'pdf' | 'docx' | 'epub' | 'html' | 'md' | 'txt' | 'text' | 'auto';

/** The resolved, concrete format used for dispatching. */
export type ResolvedFormat = 'pdf' | 'docx' | 'epub' | 'html' | 'md' | 'txt' | 'text' | 'image' | 'audio' | 'video';

/** The set of resolved formats that represent binary media files (handled by the async media pipeline). */
export const MEDIA_FORMATS = new Set<ResolvedFormat>(['image', 'audio', 'video']);
/** The formats that are cut into parts and whose bytes are their text: how much they will hold then is known before they are read. */
export const TEXT_FORMATS: readonly ResolvedFormat[] = ['md', 'txt', 'html'];

export function isMediaFormat(fmt: ResolvedFormat): fmt is 'image' | 'audio' | 'video' {
  return MEDIA_FORMATS.has(fmt);
}

const EXT_MAP: Record<string, ResolvedFormat> = {
  '.pdf': 'pdf',
  '.docx': 'docx',
  '.epub': 'epub',
  '.html': 'html',
  '.htm': 'html',
  '.md': 'md',
  '.markdown': 'md',
  '.txt': 'txt',
  // Images
  '.jpg': 'image',
  '.jpeg': 'image',
  '.png': 'image',
  '.webp': 'image',
  '.gif': 'image',
  '.svg': 'image',
  '.bmp': 'image',
  '.tiff': 'image',
  '.tif': 'image',
  // Audio
  '.mp3': 'audio',
  '.wav': 'audio',
  '.ogg': 'audio',
  '.m4a': 'audio',
  '.aac': 'audio',
  '.flac': 'audio',
  // Video
  '.mp4': 'video',
  '.webm': 'video',
  '.mkv': 'video',
  '.mov': 'video',
  '.avi': 'video',
  '.ogv': 'video',
};

const MIME_MAP: Record<string, ResolvedFormat> = {
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/epub+zip': 'epub',
  'text/html': 'html',
  'text/markdown': 'md',
  'text/plain': 'txt',
};

// MIME type prefix → media format (checked separately since Map iteration order is not guaranteed for prefixes)
const MIME_PREFIX_MAP: Array<[string, 'image' | 'audio' | 'video']> = [
  ['image/', 'image'],
  ['audio/', 'audio'],
  ['video/', 'video'],
];

/** Resolve the input format to a concrete format. */
export function resolveInputFormat(
  filePath: string,
  mimeType?: string,
  inputFormat?: string,
): ResolvedFormat {
  const declared = (inputFormat ?? 'auto') as InputFormat;

  if (declared !== 'auto') {
    return declared === 'text' ? 'text' :
           declared === 'pdf' ? 'pdf' :
           declared === 'docx' ? 'docx' :
           declared === 'epub' ? 'epub' :
           declared === 'html' ? 'html' :
           declared === 'md' ? 'md' :
           declared === 'txt' ? 'txt' : 'text';
  }

  // Auto-detect from MIME type first, then extension
  if (mimeType) {
    const base = mimeType.split(';')[0]?.trim() ?? '';
    if (MIME_MAP[base]) return MIME_MAP[base]!;
    // Check MIME prefix for media types (image/*, audio/*, video/*)
    for (const [prefix, fmt] of MIME_PREFIX_MAP) {
      if (base.startsWith(prefix)) return fmt;
    }
  }

  const ext = path.extname(filePath).toLowerCase();
  if (EXT_MAP[ext]) return EXT_MAP[ext]!;

  return 'text'; // fallback: no conversion
}

export interface ConversionPipelineOptions {
  minChunkBodyLength?: number;
  maxParagraphChunkLength?: number;
  /** F11-c: per-space document-extraction mode override. When set, it wins over the instance-wide
   *  `documentProcessing.mode`; when absent, the instance default applies. */
  mode?: DocExtractionMode;
  /** Per-space text level. Governs what happens to the text that comes OUT of conversion, which is a
   *  separate question from how the document was read: `chunk` splits it into passages, `embed`
   *  keeps it whole, `off` indexes nothing. Absent = the instance level applies. */
  textLevel?: TextLevel;
  /** Called as each unit of work completes, so a long conversion reads as slow rather than wedged.
   *  The worker uses it to advance the job's stall heartbeat. */
  onProgress?: (p: StepProgress) => void;
}

export interface ConversionResult {
  chunks: Chunk[];
  convertedMarkdown: string | null; // null for md/txt (source IS the markdown)
  extractedImages: ExtractedImage[];  // populated for pdf/docx/epub when hi_res extraction is on
  extractionPath?: string;            // F11: which extraction path ran (ocr / ocr+vlm / ocr+vlm→ocr / …)
}

/**
 * Run the conversion pipeline for a file:
 *  1. Convert to Markdown (or passthrough)
 *  2. Normalise
 *  3. Chunk
 *  Returns the produced chunks and the full converted Markdown (null for md/txt).
 */
// Conversion runs in-process (jsdom for HTML) or ships the whole file to the
// sidecar — an unbounded input pins CPU/RAM for the duration. Documents over
// the cap are rejected up front with reason 'too_large' (never retried).
const DEFAULT_MAX_CONVERSION_BYTES = 100 * 1024 * 1024;

/**
 * Turn converted text into the units that get embedded, per the space's text level.
 *
 *   off    nothing — the file is stored and its content is never findable by search
 *   embed  ONE unit for the whole document: cheaper, and enough to find the FILE
 *   chunk  a unit per section/paragraph: finds the PASSAGE, which is what makes a recall quotable
 *   auto   as much as possible, i.e. chunk
 *
 * `embed` is not a degraded `chunk` — it is a real trade. One vector per document costs a fraction
 * of the storage and index time, and for a space full of short notes it loses almost nothing. It
 * matters for long documents, where a single averaged vector answers "which file mentions this?" but
 * can no longer answer "where does it say that?".
 */
export function chunkForLevel(normalised: string, format: ResolvedFormat, opts: ConversionPipelineOptions): Chunk[] {
  const level = opts.textLevel ?? 'auto';
  if (level === 'off') return [];
  if (level === 'embed') {
    // Whole document as a single unit. An empty body would produce a vector of nothing, so treat it
    // as having no content rather than storing an embedding that matches everything weakly.
    // One vector for the whole document, as documented: it is NOT split. Its vector is made from the beginning of the text
    // (`embedTextForProducer` cuts it where it is embedded) and the stored `content` stays whole for the lexical channel. The
    // marker tells a rebuild it is this, and not a chunker's chunk that the ceiling should have bounded.
    return normalised.trim() ? [{ headingText: null, content: normalised, chunkIndex: 0, wholeDocument: true }] : [];
  }
  // THE bounding pass: the chunkers keep their soft cap and leave an indivisible block whole; this splits what the embedder
  // would still refuse, after both chunkers' overlaps are in (`bound-chunks.ts`). Every chunk the conversion makes leaves here.
  return boundChunks(format === 'txt'
    ? paragraphChunk(normalised, { maxChunkLength: opts.maxParagraphChunkLength })
    : sectionChunk(normalised, { minBodyLength: opts.minChunkBodyLength }));
}

export async function runConversionPipeline(
  fileBytes: Buffer,
  filePath: string,
  format: ResolvedFormat,
  opts: ConversionPipelineOptions = {},
): Promise<ConversionResult> {
  const fileName = path.basename(filePath);
  let markdown: string;
  let convertedMarkdown: string | null = null;

  if (format !== 'text' && !isMediaFormat(format)) {
    const cap = getConfig().maxDocumentConversionBytes ?? DEFAULT_MAX_CONVERSION_BYTES;
    if (fileBytes.length > cap) {
      throw new ConversionUnavailableError(
        'too_large',
        `Document is ${fileBytes.length} bytes; conversion is capped at ${cap} bytes`,
      );
    }
  }

  switch (format) {
    case 'text':
      // Bypass: caller handles single-record storage
      return { chunks: [], convertedMarkdown: null, extractedImages: [] };

    case 'image':
    case 'audio':
    case 'video':
      // Media formats are handled by the async media embedding pipeline, not here
      return { chunks: [], convertedMarkdown: null, extractedImages: [] };

    case 'md': {
      const conv = new MarkdownPassthrough();
      markdown = await conv.convert(fileBytes, fileName);
      // No _converted/ copy needed
      break;
    }

    case 'txt': {
      const conv = new PlainTextPassthrough();
      markdown = await conv.convert(fileBytes, fileName);
      break;
    }

    case 'html': {
      const conv = new HtmlConverter();
      markdown = await conv.convert(fileBytes, fileName);
      convertedMarkdown = markdown;
      break;
    }

    case 'pdf':
    case 'docx':
    case 'epub': {
      // F11: `ocr` mode (default) is the unchanged path; `vlm`/`auto`/`max` run the capability extractor,
      // which itself falls back to OCR when render/VLM are absent or the VLM output fails validation.
      // F11-c: a per-space override (opts.mode) wins over the instance-wide default.
      const mode = opts.mode ?? getDocumentProcessingConfig().mode;
      let extractionPath: string | undefined;
      let richMarkdown: string;
      let images = [] as ExtractedImage[];
      if (mode === 'ocr') {
        const result = await new UnstructuredConverter().convertRich(fileBytes, fileName);
        richMarkdown = result.markdown;
        images = result.extractedImages;
      } else {
        const result = await vlmExtractDocument(fileBytes, fileName, mode, opts.onProgress);
        richMarkdown = result.markdown;
        images = result.extractedImages;
        extractionPath = result.extractionPath;
      }
      return {
        chunks: chunkForLevel(normaliseMarkdown(richMarkdown), format, opts),
        convertedMarkdown: richMarkdown,
        extractedImages: images,
        ...(extractionPath ? { extractionPath } : {}),
      };
    }
  }

  const normalised = normaliseMarkdown(markdown);
  const chunks = chunkForLevel(normalised, format, opts);

  return { chunks, convertedMarkdown, extractedImages: [] };
}

/**
 * Refuse to write a file's converted Markdown over bytes that are not its own (Q-467).
 *
 * ## What it prevents
 *
 * The converted copy is written at a path derived from the file's. A move that finished without its sidecar (something stood at the
 * destination) leaves the occupant at exactly the path a later conversion of the moved file would write, and a reprocess would overwrite it
 * for good. **Whose bytes are those is told by the rows**: bytes at the path are the file's own when a row derived from the file (its
 * `parentFileId`) stands at that id — the row an earlier run of this conversion wrote with them — and anyone's otherwise. A conversion
 * the lease still holds fails here once, with the path named, and a delete of that path (or of the file's stale copy) lets a reprocess go through.
 * A path with no bytes, or with the file's own, is written as before.
 */
async function refuseConvertedPathHeldByOthers(spaceId: string, originalId: string, convertedPath: string): Promise<void> {
  if (!await bytesPresentAt(spaceId, convertedPath)) return;
  const own = await readStoredById<{ parentFileId?: string }>(spaceCollection(spaceId, 'files'), [toDocId(convertedPath)], { parentFileId: 1 }, { filter: NOT_A_FLAGGED_ROW });
  if (own.get(toDocId(convertedPath))?.parentFileId === originalId) return;
  throw new Error(`The converted copy of '${peerText(originalId)}' was not written: '${peerText(toDocId(convertedPath))}' already holds bytes that no record derived from this file owns (another file's, or one that arrived there). `
    + `Delete that path if it is not wanted, then reprocess the file.`);
}

const MAX_EXTRACTED_IMAGES = 50;
const MAX_EXTRACTED_IMAGE_BYTES = 100 * 1024 * 1024;

/**
 * The pictures of a document that are stored, and what they take: the first ones, up to a number and a size, since a crafted document can hold
 * thousands. Their size is read from the text they arrive as, so what is stored is never more.
 */
export function picturesToStore(extracted: readonly ExtractedImage[]): { pictures: readonly ExtractedImage[]; bytes: number } {
  let bytes = 0;
  const pictures: ExtractedImage[] = [];
  for (const picture of extracted.slice(0, MAX_EXTRACTED_IMAGES)) {
    const size = Buffer.byteLength(picture.base64, 'base64');
    if (bytes + size > MAX_EXTRACTED_IMAGE_BYTES) break;
    bytes += size;
    pictures.push(picture);
  }
  return { pictures, bytes };
}

/**
 * What {@link storeConversionResults} stored: its passages, the converted copy, how many passages are stored without a vector (`embedFailures`),
 * how many of those met an UNAVAILABLE embedder (`unavailableFailures`, called or not), and how many were not sent at all because the embedder
 * already looked dead (`skippedEmbeds`). The run waits for the embedder instead of spending an attempt when every passage was unavailable or
 * any was skipped (`files/media/embedder-unavailable.ts`): a run cut short never ends `partial` with passages it never sent. Of a run that kept what was
 * there before (`replaces`) these are the figures of what it did not store.
 */
export interface ConversionStoreResult {
  chunkCount: number;
  convertedFileId: string | null;
  embedFailures: number;
  unavailableFailures: number;
  skippedEmbeds: number;
}

/**
 * Store a converted file's chunk records in the {spaceId}_files collection.
 * Each chunk gets its own record with a per-chunk embedding.
 * Extracted images (from hi_res PDF/DOCX/EPUB conversion) are written as
 * `_extracted/{originalId}/image-{N}.{ext}` subfiles and enqueued for the
 * full media pipeline (caption + face recognition).
 *
 * @param spaceId           Space ID
 * @param originalFilePath  Relative path of the original file (its _id in filemeta)
 * @param chunks            Chunk array from the pipeline
 * @param convertedMarkdown If not null, write to _converted/<originalFileId>.md and return its path
 * @param extractedImages   Embedded images extracted during hi_res conversion
 * @returns what it stored ({@link ConversionStoreResult})
 *
 * Every record this writes lands in ONE commit at the end, fenced on the job's claim (`writeUnderClaim`). They used
 * to be inserted as they were produced, unconditionally — so a conversion that finished after its file was moved
 * wrote its chunk records under the path the file had just left, where nothing would ever delete them. A claim
 * taken away before the commit now means nothing is written; after it, the records are there for whoever took it.
 *
 * **What it replaces goes in that same commit** (`opts.replaces`, Q-982), and so does what the file's own row says of its parts. A run that fails on the way (the
 * model, the disk, the commit) leaves the earlier records whole, and a search never finds the file without its text. Its sidecar files lie at the same paths
 * as those of the earlier run, which was made of the same bytes, so they are written over them before the commit, and what is no longer among them goes after
 * it ({@link removeWhatWasNotStoredAgain}).
 */
export async function storeConversionResults(
  spaceId: string,
  originalFilePath: string,
  chunks: Chunk[],
  convertedMarkdown: string | null,
  extractedImages: ExtractedImage[] = [],
  /**
   * Progress + lease, for the phase that takes the longest and reported neither.
   *
   * Conversion heartbeats per page; embedding did not heartbeat at all, so on a document with more than
   * `stalledJobTimeoutMs` worth of chunks the queue concluded the job was wedged and re-queued it while it
   * was still running. `onProgress` is what stops that, and `shouldStop` is what makes the *loser* of a
   * recovery stop instead of racing the new claimant.
   */
  opts: {
    /**
     * The run these results belong to. REQUIRED, not optional: an unfenced caller is exactly the writer that
     * resurrected a moved file's records, and a default would make that the path of least resistance.
     */
    claim: JobClaim;
    onProgress?: (p: StepProgress) => void;
    /** Checked between chunks; true means the claim is gone and this run throws `JobLeaseLostError`. */
    shouldStop?: () => boolean;
    /**
     * What is there was made of these same bytes. It stays until all that this run made can be stored, and goes in the commit that stores it. When no passage
     * got a vector or the run was cut short nothing is stored, and what was there stays.
     */
    replaces?: boolean;
  },
): Promise<ConversionStoreResult> {
  const originalId = toDocId(originalFilePath);
  // Asked ONCE for the job, before anything is embedded: `suppressEmbeddings` is the absence of a vector, so a
  // suppressed file's passages are stored below with their text and no vector, and the embedder is asked nothing
  // (Q-255). A file that is no longer there counts as suppressed and is not an embed failure.
  const vectors = await chunkVectorsFor(spaceId, originalId);
  const now = new Date().toISOString();
  let embedFailures = 0;
  // The run's embed calls (`embedder-unavailable.ts`), and the passages not called because the embedder already looked dead: together, the
  // passages that met an unavailable embedder. The worker hands the job back when they are all of them, or when any passage was skipped.
  const tally = newEmbedTally();
  let skippedCalls = 0;
  // Every record this run derives, committed together at the end — see the fence in the docblock.
  const derivedDocs: FileMetaDoc[] = [];
  const writesBeside = convertedMarkdown !== null || extractedImages.length > 0;

  // Asked before a model is, and again before the write. A run that replaces something writes over what stands at the file's own sidecar, also over a copy that
  // a member sent: it goes with the rest of what is replaced.
  const convertedPath = convertedFileOf(originalId);
  const ownSidecars = async (): Promise<readonly Sidecar[]> => {
    const owned = await sidecarsOwnedBy(spaceId, originalId, 'file');
    const goesToo = opts.replaces === true && owned.some(s => s.path === convertedPath);
    if (convertedMarkdown !== null && !goesToo) await refuseConvertedPathHeldByOthers(spaceId, originalId, convertedPath);
    return owned;
  };
  await ownSidecars();

  // 1. Embed the chunks, before anything is written or replaced: it takes the longest, and it can fail.
  //
  // This used to embed ONE chunk at a time and insertOne() each — a 500-chunk PDF meant 1000
  // sequential awaits, and the embed call dominates. Chunks are independent, so they are now
  // embedded with bounded concurrency and inserted with insertMany.
  //
  // Concurrency is bounded rather than unbounded: a large document would otherwise fire
  // hundreds of simultaneous requests at the embedding provider (or at the bundled ONNX
  // model), which throttles or OOMs rather than going faster.
  //
  // Per-chunk failure isolation is preserved (B3): one chunk failing to embed must not poison
  // the batch. It is still stored WITHOUT a vector — its text is preserved but it is invisible
  // to $vectorSearch — and counted, so the caller reports the job as partial/failed rather
  // than silently "complete".
  // Sized per embedder, because the two are different problems: an external endpoint is network-bound and
  // wants sockets in flight, while the bundled local model is CPU-bound and runs one embed at a time in its own
  // process, so eight at once only queue in front of every recall and write. (Before the model moved out of this
  // process, one chunk embed blocked the event loop for ~200 ms and eight concurrent ones on a small CPU allocation
  // left nothing for the thread that answers /health — a 358 KB document turned into a liveness-probe crash loop with
  // no error anywhere. `embed-concurrency.ts` has the measurements.)
  const EMBED_CONCURRENCY = embedConcurrency(getEmbeddingConfig());
  const INSERT_BATCH = 200;

  const chunkDocs: FileMetaDoc[] = new Array(chunks.length);

  // Heartbeat bookkeeping for this phase. `embedded` counts finished chunks across all workers, so the
  // report is the document's progress rather than one worker's.
  const EMBED_STEPS = ['embed'];
  let embedded = 0;
  let lastBeatAt = Date.now();
  function reportChunk(): void {
    embedded++;
    // Motion, in a form a dashboard can rate(). Unthrottled on purpose: the heartbeat below is a database
    // write and this is an in-process increment, and it is the counter that distinguishes slow from stuck.
    embedChunksTotal.labels({ space: spaceId }).inc();
    const isLast = embedded === chunks.length;
    if (!opts.onProgress || !shouldHeartbeat(lastBeatAt, Date.now(), isLast)) return;
    lastBeatAt = Date.now();
    opts.onProgress({ step: 'embed', steps: EMBED_STEPS, done: embedded, total: chunks.length });
  }

  // EMBED_CONCURRENCY chunks in flight at a time, through the shared bounded pool; each result lands at its
  // own index, so chunkDocs keeps the chunk order whatever order the embeds finish in.
  await mapLimit(chunks, EMBED_CONCURRENCY, async (chunk, i) => {
    const chunkId = `${originalId}#chunk${chunk.chunkIndex}`;
    // The one builder a rebuild uses too (`derivedText`, `embed-record.ts`), so a reindexed chunk embeds this exact string. A chunker's chunk
    // is already bounded (`bound-chunks.ts`), so it comes out whole; the `embed` level's one chunk is the whole document and is cut here,
    // counted, with `content` kept whole for the lexical channel.
    const embedText = chunk.wholeDocument
      ? embedTextForProducer(chunk.headingText, chunk.content, 'whole-document')
      : embedTextFor(chunk.headingText, chunk.content);

    // A suppressed file keeps the text the lexical channel searches (`matchedText`, the queue path's rule, Q-94) and
    // holds no vector: the model is not called and nothing is counted as failed.
    let embeddingFields: Partial<StoredVectorFields> & { matchedText?: string } = {};
    if (embedderLooksDead(tally, EMBED_CONCURRENCY)) {
      // A dead embedder is not called once per passage, each a timeout: past as many unavailable failures as there are calls in flight, with
      // nothing embedded, the rest are stored without a vector and without a call, said once at the end. A run that skipped one is handed back
      // whatever a call still in flight brought back (`skippedEmbeds`), so its rows do not last; they are not counted as refused passages either.
      embedFailures++;
      skippedCalls++;
    } else {
      try {
        embeddingFields = { ...(await vectors.fieldsFor(embedText)), matchedText: embedText };
        tallyEmbed(tally);
      } catch (err) {
        embedFailures++;
        // Per passage, and isolated: one busy answer for one passage of a long document stores the others and ends the file `partial`. The
        // tally counts apart a failure whose embedder was unavailable, so the run waits for it only when that was the case for every passage.
        tallyEmbed(tally, err);
        // The message is the embedder's (an HTTP body can echo the document's own text), so it is peer text.
        log.warn(`Chunk embed failed for ${peerText(spaceId)}/${peerText(chunkId)}: ${peerText(err)}`);
      }
    }

    // There used to be a `setImmediate` yield here, to hand the event loop a turn between chunks. It existed because
    // an embed ran INSIDE this process and blocked it for ~200 ms (measured), and `await` on an already-settled
    // promise does not yield to the macrotask queue. The embed no longer runs here: the local model is in a child
    // process (`brain/local-inference.ts`) and an external endpoint is a socket, so every `await embed(...)` above is
    // a real I/O round trip that returns to the event loop before it resumes. What is left on this thread between
    // two chunks is a few string operations and an awaited database write, so the yield bought nothing and is gone.

    // Say so, and check we are still the run that is allowed to. Both ride on the same tick: the
    // heartbeat is throttled to one write per 2 s, and the lease answer it returns is what `shouldStop`
    // reports here. A recovered job's old holder stops within a beat instead of embedding the same file
    // alongside its replacement.
    reportChunk();
    stopIfLeaseLost(spaceId, opts);

    chunkDocs[i] = {
      _id: chunkId,
      spaceId,
      path: chunkId,
      tags: [],
      createdAt: now,
      updatedAt: now,
      sizeBytes: Buffer.byteLength(chunk.content, 'utf8'),
      author: authorRef(),
      parentFileId: originalId,
      chunkIndex: chunk.chunkIndex,
      headingText: chunk.headingText,
      content: chunk.content,
      ...(chunk.wholeDocument ? { wholeDocument: true as const } : {}),
      ...embeddingFields,
    };
  });

  if (skippedCalls > 0) {
    log.warn(`Chunk embeds of ${peerText(spaceId)}/${peerText(originalId)}: the embedder was unavailable for the first ${tally.unavailable} with none embedded, `
      + `so ${skippedCalls} more are left without a vector and without a call`);
  }
  const unavailableFailures = tally.unavailable + skippedCalls;

  // Parts that a search finds do not go for parts that it cannot find: the job runs again, or fails and says so.
  if (opts.replaces && (skippedCalls > 0 || (chunks.length > 0 && embedFailures === chunks.length))) {
    return { chunkCount: chunks.length, convertedFileId: null, embedFailures, unavailableFailures, skippedEmbeds: skippedCalls };
  }

  const owned = await ownSidecars();
  // The bytes below are written before the commit, so a run that lost its claim stops here: the run that has the file now writes at the same paths.
  await fenceOnClaim(spaceId, opts.claim);
  const before = opts.replaces ? await rowsLeftBy(spaceId, [originalId], owned) : undefined;

  // 2. Write what stands beside the document: the converted text (binary formats only) and its pictures.
  // 3. The commit, through the one writer of a file's derived rows: it holds the claim and reads the PARENT in the same transaction, so
  // a conversion that finishes after the file was deleted or moved stores nothing rather than leaving passages under a path that is
  // gone. The claim is the earlier, cheaper stop; the row's flag is the authoritative one (see that module).
  let beside: Beside;
  let stored: DerivedWriteOutcome;
  let commitBeganAt: string;
  try {
    beside = await writeBeside(spaceId, originalId, { convertedPath, convertedMarkdown, extractedImages, now, stoodBefore: new Set(before?.derived) });
    derivedDocs.push(...beside.rows, ...chunkDocs.filter(Boolean));
    commitBeganAt = new Date().toISOString();
    stored = await replaceDerivedFileRows(spaceId, opts.claim, originalId, derivedDocs, {
      batch: INSERT_BATCH, insteadOf: before?.derived ?? [], parts: { chunkCount: chunks.length, convertedFileId: beside.convertedFileId ?? undefined },
    });
  } catch (err) {
    // The sidecar FILES are written before the commit, so a run that ends without one can leave them at a path whose file has
    // gone — moved or deleted mid-run — where sync would advertise them for ever. Only when the file is gone: under a
    // claim lost to stall recovery the file is still there, and the same paths now belong to the run that replaced us.
    // Gone means the path does not exist (`bytesPresentAt`). A failure to look is NOT gone: it keeps the sidecars, which
    // is what every case but a deleted source wants (preship-4 P4-5). What ended the run does not matter: a write of a sidecar fails too when its folder
    // is removed with the file.
    let sourceGone = false;
    try {
      sourceGone = !(await bytesPresentAt(spaceId, originalId));
    } catch (lookErr) {
      log.warn(`Could not tell whether ${peerText(spaceId)}/${peerText(originalId)} is still here; its sidecars are kept: ${peerText(lookErr)}`);
    }
    if (sourceGone && writesBeside) {
      // For a caller with no failure to give: what cannot be looked at (a failure to tell whether a path is a directory means
      // "not known to be the file's", which keeps it) is logged and the sidecars stay.
      // Both steps inside the one catch: listing what the file owns can fail to look too, and must not replace `err`.
      await sidecarsOwnedBy(spaceId, originalId, 'file').then(owned => removeSidecarBytes(spaceId, owned)).catch(cleanupErr =>
        log.warn(`Could not remove the sidecars of ${peerText(spaceId)}/${peerText(originalId)}: ${peerText(cleanupErr)}`));
    }
    throw err;
  }

  /*
   * THE SOURCE WENT WHILE WE WERE CONVERTING IT, and that is not a failure.
   *
   * The writer read the file's row and found it gone or flagged deleted, so the passages were not stored — storing them
   * would leave a document's text under a path that no longer holds a document. The sidecar BYTES were written before
   * the commit, so they are removed here for the same reason a claim lost over a gone source removes them: nothing names
   * them any more, and sync would otherwise advertise them for ever. Nothing is enqueued for the extracted images, which
   * have no parent to belong to, and the count is honestly zero.
   */
  if (stored === 'gone') {
    if (writesBeside) {
      await sidecarsOwnedBy(spaceId, originalId, 'file').then(owned => removeSidecarBytes(spaceId, owned)).catch(cleanupErr =>
        log.warn(`Could not remove the sidecars of ${peerText(spaceId)}/${peerText(originalId)}: ${peerText(cleanupErr)}`));
    }
    return { chunkCount: 0, convertedFileId: null, embedFailures, unavailableFailures, skippedEmbeds: skippedCalls };
  }

  // Counted once they are stored, because a passage without a vector surfaces nowhere unless EVERY passage failed. Those that were not sent are not counted: the
  // run is handed back, and its rows do not last.
  conversionChunksUnembeddedTotal.inc(embedFailures - skippedCalls);
  let notCleared: { readonly err: unknown } | undefined;
  if (before) {
    try {
      await removeWhatWasNotStoredAgain(spaceId, opts.claim, originalId, owned, before, { ids: new Set(derivedDocs.map(d => d._id)), commitBeganAt });
    } catch (err) {
      // Its claim was taken, or its space takes no writes any more: a job queued now would outlive the wipe that empties the space.
      if (isAbandonment(err)) throw err;
      notCleared = { err };
    }
  }

  // Behind the step above, which cancels every job of the document's pictures; and also when it failed, since this may have been the last try.
  for (const job of beside.pictures) {
    await enqueueMediaJob(spaceId, job.path, job.mimeType, 'image').catch(err =>
      log.warn(`Failed to enqueue extracted image ${spaceId}/${job.path}: ${err instanceof Error ? err.message : String(err)}`),
    );
  }
  if (notCleared) throw notCleared.err;

  return { chunkCount: chunks.length, convertedFileId: beside.convertedFileId, embedFailures, unavailableFailures, skippedEmbeds: skippedCalls };
}

/** The files that a run wrote beside its document, by their rows, and which of them are pictures that somebody has to look at. */
interface Beside {
  readonly rows: readonly FileMetaDoc[];
  readonly convertedFileId: string | null;
  readonly pictures: readonly { readonly path: string; readonly mimeType: string }[];
}

/** Write a document's converted text and its pictures, up to the bounds of {@link picturesToStore}. Their rows are the caller's to store, all in its commit. */
async function writeBeside(spaceId: string, originalId: string, { convertedPath, convertedMarkdown, extractedImages, now, stoodBefore }: {
  convertedPath: string;
  convertedMarkdown: string | null;
  extractedImages: readonly ExtractedImage[];
  now: string;
  stoodBefore: ReadonlySet<string>;
}): Promise<Beside> {
  const rows: FileMetaDoc[] = [];
  const jobs: { path: string; mimeType: string }[] = [];
  /** A minimal record, so that the file can be found. */
  const wrote = (id: string, sizeBytes: number): void => {
    rows.push({ _id: id, spaceId, path: id, tags: [], createdAt: now, updatedAt: now, sizeBytes, author: authorRef(), parentFileId: originalId });
  };

  if (convertedMarkdown !== null) {
    await writeFile(spaceId, convertedPath, convertedMarkdown);
    wrote(toDocId(convertedPath), Buffer.byteLength(convertedMarkdown, 'utf8'));
  }

  const { pictures } = picturesToStore(extractedImages);
  if (pictures.length < extractedImages.length) {
    log.warn(`Conversion of ${peerText(spaceId)}/${peerText(originalId)} extracted ${extractedImages.length} images; storing only the first ${pictures.length} `
      + `(at most ${MAX_EXTRACTED_IMAGES}, and ${MAX_EXTRACTED_IMAGE_BYTES} bytes together)`);
  }
  for (const img of pictures) {
    const imgPath = `${extractedTreeOf(originalId)}/image-${img.index}.${img.ext}`;
    const imgId = toDocId(imgPath);
    try {
      const imgBytes = Buffer.from(img.base64, 'base64');
      await writeFileBytes(spaceId, imgPath, imgBytes);
      wrote(imgId, imgBytes.length);
      // Enqueued for the media pipeline (caption + face recognition) once the commit has landed — a job for a
      // record the fence then refused would retry against metadata that was never written.
      jobs.push({ path: imgPath, mimeType: `image/${img.ext === 'jpg' ? 'jpeg' : img.ext}` });
    } catch (err) {
      // A picture the document has is not given up for a fault of the storage: the run ends, and what is there stays.
      if (stoodBefore.has(imgId)) throw err;
      // Non-fatal: log and continue; other images and chunks still processed
      log.warn(`Failed to store extracted image ${imgId}:`, err);   // as meta: a write's file-system fault says "see the log", and the log line is where its cause is
    }
  }
  if (pictures.length > 0) log.info(`Stored ${jobs.length} extracted image(s) from ${spaceId}/${originalId}`);
  return { rows, convertedFileId: convertedMarkdown === null ? null : toDocId(convertedPath), pictures: jobs };
}

/** Best-effort recursive delete of a space-relative path. Never throws (missing = success). */
async function rmArtifactPath(spaceId: string, relPath: string): Promise<void> {
  try {
    const abs = await resolveSafePathChecked(spaceId, relPath);
    await removeTree(abs);
  } catch (err) {
    log.warn(`Failed to remove conversion artifact path ${peerText(spaceId)}/${peerText(relPath)}: ${peerText(err)}`);
  }
}

/**
 * THE byte step of every sidecar removal: the bytes of `owned`, whatever cannot be removed logged and left (`rmArtifactPath`
 * never throws). `deleteConversionArtifacts` and the directory's remover reach it through {@link removeWhatSidecarsLeft}; a
 * conversion that lost its lease reaches it directly, for the sidecars it wrote.
 */
async function removeSidecarBytes(spaceId: string, owned: readonly Sidecar[]): Promise<void> {
  for (const sidecar of owned) await rmArtifactPath(spaceId, sidecar.path);
}

/**
 * Delete everything a single original file's conversion — and the peers that delivered its sidecars — left behind: the rows
 * derived from it at EVERY level, the rows an ARRIVED sidecar made, the queued jobs of its extracted images, and the sidecar
 * bytes (`_converted/<id>.md`, `_extracted/<id>/`; `sidecarsOwnedBy`, which spares a directory `<id>.md/`'s tree).
 *
 * ## What it takes, and why each is on the list (bundle-71, Q-349)
 *
 *  - **Rows derived at every level**: the file's chunk and sidecar rows (`parentFileId` = the file) AND the caption and face
 *    rows of each extracted image, whose `parentFileId` is the image — two levels down (`rowsDerivedFrom`, the walk the vector
 *    sweep reads too). The delete used to read the first level, so a deleted document left its images' captions and faces,
 *    searchable, belonging to nothing.
 *  - **The rows arrived sidecars made**: a peer that never converted holds a sidecar as an ordinary file — a top-level row, no
 *    `parentFileId`, authored by whoever's bytes landed first — and derived rows never replicate, so nothing that removed
 *    derived rows removed it. It takes the file's own treatment (`retireFileMeta`: flagged under `softDeleteFileMeta`, else
 *    removed), and the rows beneath it go with it.
 *  - **The extracted images' jobs**: a queued caption or face job retries for ever against a path nothing holds.
 *
 * The one list for a local delete, a peer's tombstone for the file, the media worker's reconcile and a re-conversion's clean-up
 * (`removeFileHere`, `dispatch`, the worker), so the rows a peer's apply removes are the rows the owner's delete does.
 */
export async function deleteConversionArtifacts(
  spaceId: string,
  originalFilePath: string,
): Promise<void> {
  const originalId = toDocId(originalFilePath);
  // The jobs go first, so none starts over what is being removed. The queue derives the trees a path owns (`_extracted/<id>/…`,
  // an extracted image's jobs) from the path itself: the rule is its, and is not spelled a second time here.
  await cancelJobsOwnedBy(spaceId, originalId, 'file');
  await removeWhatSidecarsLeft(spaceId, [originalId], await sidecarsOwnedBy(spaceId, originalId, 'file'));

  log.info(`Deleted conversion artifacts for ${peerText(spaceId)}/${peerText(originalId)}`);
}

/**
 * {@link deleteConversionArtifacts} for the TEXT RUN that is about to convert the file again: the same set (every derived row at every level,
 * the sidecar rows an arrival made, the jobs of the extracted images, the sidecar bytes), taken UNDER THE RUN'S CLAIM and in chunks.
 *
 * ## What it prevents
 *
 * The clear used to be unfenced and one command per level. A run that had lost its claim (the file was written again, which revokes it) and
 * reached the clear late deleted the rows of the run that replaced it. Here the rows go per `READ_CHUNK` ids through `writeUnderClaim`, so a
 * run that lost its claim stops at the next chunk with `JobLeaseLostError` and what the new run wrote is still there; and a conversion of
 * 1 200 passages is three transactions, not one command of unbounded size.
 *
 * The steps that cannot join a transaction (the queue's cancel of the extracted images' jobs, the retire of an arrived sidecar's row, the
 * byte removal) are each preceded by the fence's write (`fenceOnClaim`): a run that lost its claim does none of them. The window that remains
 * is one step long, and a new run reaches those bytes and jobs only after its own clear and a whole conversion.
 *
 * What the file's own row says of its parts goes before them, so it never names any that are not there.
 *
 * `deleteConversionArtifacts` stays for the callers that hold no claim and own no run: a delete, a remove, a peer's tombstone, a
 * declined replacement. The file's OWN job is never cancelled here (`cancelJobsOwnedBy`): it is the claim this run holds.
 */
export async function deleteConversionArtifactsUnderClaim(spaceId: string, claim: JobClaim, originalFilePath: string): Promise<void> {
  assertSpaceTakesWrites(spaceId, 'files');
  const originalId = toDocId(originalFilePath);
  const owned = await sidecarsOwnedBy(spaceId, originalId, 'file');

  // The jobs go first, so none starts over what is being removed — after the fence, so a run that lost its claim cancels none.
  await fenceOnClaim(spaceId, claim);
  await cancelJobsOwnedBy(spaceId, originalId, 'file');
  await markFileProcessing(spaceId, claim, { chunkCount: undefined, convertedFileId: undefined });
  // The rows and the bytes by the same step every remover takes: the claim is the fence INSIDE it, so no step of it runs unfenced.
  await removeWhatSidecarsLeft(spaceId, [originalId], owned, claim);

  log.info(`Cleared the conversion artifacts of ${peerText(spaceId)}/${peerText(originalId)} under its run's claim`);
}

/**
 * What an earlier run of the same bytes left and this one did not store again, once the new rows are in (the old ones went with that commit: `before`).
 *
 * The jobs of its pictures go first, so none of them makes more. Then the rows that such a job stored since `before` was read, and those that an arrival made.
 * Then the bytes: the converted copy when there is none now, and each picture that is not among the new ones. `stored`: the ids of the new rows, and when the
 * commit that stored them began.
 *
 * Each step stands behind the fence, as in {@link deleteConversionArtifactsUnderClaim}. A run that fails here is tried again while its job has tries left, and
 * finds what is left. After the last one that stays until the file is processed again.
 */
async function removeWhatWasNotStoredAgain(
  spaceId: string, claim: JobClaim, fileId: string, owned: readonly Sidecar[], before: RowsLeft,
  stored: { readonly ids: ReadonlySet<string>; readonly commitBeganAt: string },
): Promise<void> {
  await fenceOnClaim(spaceId, claim);
  await cancelJobsOwnedBy(spaceId, fileId, 'file');
  await removeSidecarRows(spaceId, [fileId], owned, claim, stored.ids);
  // Of every row that went, also where one of the same id is stored now: what its job waited for, or failed at, was the old text. A job that was queued since
  // is the new row's.
  await retireEmbedWorkOfRemovedRows(spaceId, { ids: [...before.derived, ...before.arrived], queuedBefore: stored.commitBeganAt });
  await fenceOnClaim(spaceId, claim);
  const isStored = (at: string): boolean => stored.ids.has(toDocId(at));
  for (const { path: at, shape } of owned) {
    const inside = shape === 'tree' && [...stored.ids].some(id => isAtOrUnder(id, toDocId(at)))
      ? (await listDir(spaceId, at)).map(({ name }) => `${at}/${name}`)
      : [at];
    for (const p of inside) if (!isStored(p)) await rmArtifactPath(spaceId, p);
  }
  await forgetSidecarCache(spaceId, owned);
}

/**
 * THE one step both removers share, for a file and for a directory's whole tree: take the rows and the bytes that `owned`
 * sidecars and `roots` (the file rows they belong to) left behind.
 *
 *  1. **Every row derived from the roots or from a sidecar row, at every level** (`rowsOfFiles`): rows whose parent is one of
 *     them, found by `parentFileId $in` — chunks, converted and extracted rows, and the caption and face rows beneath an image,
 *     whose parent is the image and not the file.
 *  2. **A derived row at a sidecar path whose parent is gone** (an orphan the walk cannot reach from a root), by id.
 *  3. **The rows an arrival made** at a sidecar path — top-level, no `parentFileId` — each retired as the file's own row is
 *     (`retireFileMeta`: flagged under `softDeleteFileMeta`, else removed). Their children went in step 1: they were roots of it.
 *  4. **The embed jobs of every row taken** (`retireEmbedWorkOfRemovedRows`), never the roots': the file a re-conversion keeps is the caller's.
 *  5. **The sidecar bytes**, and the hash cache entries of their paths: `deleteMany` does not touch disk, and the trees would otherwise be
 *     orphaned on the filesystem.
 *
 * A file's remover and a directory's used to each hand-write a part of this, one level deep, and each missed a different half:
 * the file's left the arrivals' rows, the directory's left those and the rows two levels down (bundle-71, Q-349).
 */
async function removeWhatSidecarsLeft(spaceId: string, roots: readonly string[], owned: readonly Sidecar[], claim?: JobClaim): Promise<void> {
  await removeSidecarRows(spaceId, roots, owned, claim);
  if (claim) await fenceOnClaim(spaceId, claim);
  await removeSidecarBytesAndCache(spaceId, owned);
}

/** What stands of some files and of their sidecars, the files' own rows aside: the rows derived from them, at every level, and those that an arrival made. */
interface RowsLeft extends FileRowSet { readonly derived: readonly string[]; readonly arrived: readonly string[] }

async function rowsLeftBy(spaceId: string, roots: readonly string[], owned: readonly Sidecar[]): Promise<RowsLeft> {
  // The selection a move carries as well (`rowsOfFiles`): what the roots and the sidecars' rows leave, at every level.
  const rows = await rowsOfFiles(spaceId, roots, owned);
  const arrived = rows.atSidecars.filter(r => r.parentFileId === undefined).map(r => r._id);
  // Not the roots: a root is the caller's (a re-conversion keeps its file).
  const others = new Set([...roots, ...arrived]);
  return { ...rows, arrived, derived: [...rows.ids].filter(id => !others.has(id)) };
}

/**
 * The ROW half of {@link removeWhatSidecarsLeft}: steps 1 to 4, for `roots` and `owned`, which a directory's delete runs once per page of roots.
 *
 * With a `claim` (the text run that is converting the file again, `deleteConversionArtifactsUnderClaim`) the rows go through the claim's
 * fence: the deletes `READ_CHUNK` ids per transaction inside `writeUnderClaim` (a conversion of 1 200 passages is three transactions, not one
 * command whose size is the file's, so the derived rows are taken BY ID here and by parent, a command per level, without a claim), the steps
 * that cannot join a transaction (the retire of an arrival's row, of the embed work) each after a fence. A run that lost its claim stops at the
 * next step and what the run that replaced it wrote stays. The fence is inside, so a caller that passes a claim cannot drop it; without one
 * the removal is the unfenced delete of a caller that owns no run. A run that stored its new rows already keeps them (`keep`, read with a claim only).
 */
async function removeSidecarRows(
  spaceId: string, roots: readonly string[], owned: readonly Sidecar[], claim?: JobClaim, keep: ReadonlySet<string> = new Set(),
): Promise<void> {
  assertSpaceTakesWrites(spaceId, 'files');
  const files = col<FileMetaDoc>(spaceCollection(spaceId, 'files'));
  const { atSidecars, parents, ...left } = await rowsLeftBy(spaceId, roots, owned);
  const arrived = left.arrived.filter(id => !keep.has(id)), derived = left.derived.filter(id => !keep.has(id));
  if (claim) {
    for (const part of inChunks(derived, READ_CHUNK)) {
      await writeUnderClaim(spaceId, claim, session => files.deleteMany(asFilter<FileMetaDoc>({ _id: { $in: part } }), { session }));
      await retireEmbedWorkOfRemovedRows(spaceId, { ids: part });
    }
  } else {
    await deleteRowsDerivedFrom(spaceId, parents);
    const derivedHere = atSidecars.filter(r => r.parentFileId !== undefined).map(r => r._id);
    for (const part of inChunks(derivedHere, READ_CHUNK)) await files.deleteMany(asFilter<FileMetaDoc>({ _id: { $in: part } }));
  }
  // The rows an arrival made, retired as the file's own is: ONE write per chunk of ids, however many there are.
  if (claim && arrived.length > 0) await fenceOnClaim(spaceId, claim);
  await retireFileMetaMany(spaceId, arrived);
  // The embed jobs of every row taken, read from the rows and never by an id prefix: with a claim the derived rows' went with their chunks above.
  await retireEmbedWorkOfRemovedRows(spaceId, { ids: claim ? arrived : [...derived, ...arrived] });
}

/** The BYTES and cache half of {@link removeWhatSidecarsLeft} (step 5), run once after the last row page. */
async function removeSidecarBytesAndCache(spaceId: string, owned: readonly Sidecar[]): Promise<void> {
  await removeSidecarBytes(spaceId, owned);
  await forgetSidecarCache(spaceId, owned);
}

async function forgetSidecarCache(spaceId: string, owned: readonly Sidecar[]): Promise<void> {
  await forgetPathKeyedCache(spaceId, {
    ids: owned.filter(s => s.shape === 'file').map(s => s.path), under: owned.filter(s => s.shape === 'tree').map(s => s.path),
  });
}

/**
 * Take what a move could not place of its sidecars (Q-467): the jobs, the rows and the bytes of the sidecars of `src` named by `paths`
 * (their paths AT THE SOURCE), and nothing of the file itself or of the sidecars that were placed.
 *
 * ## What it prevents
 *
 * A move whose sidecar met an occupant at its destination finishes without that sidecar. What stays behind at the source is the moved
 * file's own, and nothing can ever move it: the bytes, the row that describes them and the jobs that would work on them. Carried on
 * with the rest, that row would be stored at the destination id and call the OCCUPANT's bytes the file's own sidecar — which is exactly
 * what lets a reprocess of the file write over them (`storeConversionResults` refuses a converted path held by bytes no row derived
 * from the file owns). The jobs go first (the claim is the fence), as for every remover of file rows.
 */
export async function removeSidecarsAMoveCouldNotPlace(spaceId: string, src: string, kind: PathKind, paths: readonly string[]): Promise<void> {
  const owned = (await sidecarsOwnedBy(spaceId, src, kind)).filter(s => paths.includes(s.path));
  await cancelJobsOwnedBy(spaceId, src, kind, owned.map(s => s.path));
  await removeWhatSidecarsLeft(spaceId, [], owned);
}

/**
 * Delete conversion artifacts for EVERY original file under `dirPath/` — used
 * when a directory is deleted recursively. The sidecar records/files live under
 * the separate `_converted/<path>` and `_extracted/<path>` top-level prefixes,
 * so a `<dirPath>/`-only cleanup (deleteFileMetaByPrefix + fs.rm) leaves them
 * orphaned; this removes them — every row derived from a file under the folder at every level, the rows an arrival made under
 * the sidecar trees, and the trees — by the same step a single file's delete takes (`removeWhatSidecarsLeft`).
 */
export async function deleteConversionArtifactsByPrefix(
  spaceId: string,
  dirPath: string,
): Promise<void> {
  const dir = movedRoot(dirPath);
  if (!dir) return; // guard: empty path would match everything

  // The roots are the move's too (`rootsOfDirectory`). What derives from them — chunks, the rows of their sidecars, the caption and
  // face rows of an extracted image — is found by the walk the single file's remover shares.
  // The roots a page at a time: the rows of each page go before the next is read, and the bytes and the cache once after the last (the sidecar trees' own rows
  // come with the first page's call: they depend on the directory, not on a page).
  const owned = sidecarsOf(dir, 'directory');
  await removeSidecarRows(spaceId, [], owned);
  for await (const roots of rootsOfDirectoryPages(spaceId, dir)) await removeSidecarRows(spaceId, roots, []);
  await removeSidecarBytesAndCache(spaceId, owned);

  log.info(`Deleted conversion artifacts under ${peerText(spaceId)}/${peerText(dir)}/`);
}
