/**
 * Shared file-processing dispatch — the single decision point for what happens to a freshly
 * written file's embedding pipeline.
 *
 * The REST single-request upload (`api/files.ts`), the REST chunked-complete finaliser, and the
 * MCP `write_file` tool were three inline copies of the same
 * `resolveInputFormat → media-branch | document-branch` sequence, and they had drifted:
 *   - the chunked path only recorded `pending` for media, never `disabled`/`skipped`;
 *   - MCP `write_file` converted documents **synchronously inline** (`runConversionPipeline` +
 *     `storeConversionResults`) while REST enqueued an async worker job — same work, two mechanisms;
 *   - the 500 MiB media size cap was a magic `524_288_000` literal in three places.
 *
 * All three now call {@link dispatchFileProcessing}. One policy: documents are always converted by
 * the background worker (never inline), so REST and MCP behave identically and every write inherits
 * the worker's retry/backoff/404-flagging/restart-survival. The file must already be on disk before
 * calling this (the worker reads it back).
 */

import { col, asFilter } from '../db/mongo.js';
import type { FileMetaDoc } from '../config/types.js';
import { getMediaEmbeddingConfig, DEFAULT_MEDIA_MAX_FILE_SIZE_BYTES } from '../config/loader.js';
import { sameKnownHash } from './same-known-hash.js';
import { resolveInputFormat, deleteConversionArtifacts, isMediaFormat, type ResolvedFormat } from './converters/pipeline.js';
import { replaceContent, cancelMediaJob, reportDoorFailure } from './media/job-queue.js';
import { setFileProcessingState, NO_PROCESSING_STATE, type FileProcessingState } from './derived-fields.js';
import { documentsAreOff } from './converters/extraction-level.js';
import { mediaIsOff } from './converters/media-level.js';
import { mimeTypeForPath } from './mime.js';
import { toDocId } from '../util/paths.js';
import { log, peerText } from '../util/log.js';
import { spaceCollection } from '../db/space-collection.js';
import { NOT_A_FLAGGED_ROW } from './live-file-row.js';

/** Embedding-pipeline state surfaced to the HTTP/MCP response after a write. */
/**
 * The statuses this dispatcher can put a file into — plus `complete`, which it REPORTS without setting: identical bytes that
 * already embedded are left exactly as they are, and the caller is told the truth about the file rather than a status
 * describing work that did not happen.
 */
export type FileEmbeddingStatus = 'disabled' | 'skipped' | 'pending' | 'complete';

/**
 * What a file's row said about its processing BEFORE the write that brought these bytes: the hash it held and the status the
 * pipeline had left. Never read here: it is handed over by the caller that wrote the row ({@link readPriorProcessing}),
 * because by the time the dispatcher runs the row already holds the ARRIVING hash, and a comparison against it compares the
 * arriving bytes with themselves.
 */
export interface PriorProcessing {
  sha256?: string | undefined;
  embeddingStatus?: string | undefined;
}

/**
 * Read a file's processing state as it is NOW, for {@link DispatchInput.prior}. Private on purpose: it is read by
 * {@link recordAndDispatchFile} and nowhere else, so no door can write a row first and read the prior one after. Called BEFORE
 * the write that records the new
 * bytes — the one guard a hand-written sequence drops, and the cause of the defect it prevents: the dispatcher used to read the
 * row itself, after the write, and a changed file on a `complete` row was skipped and left `complete` under the new hash
 * with the old analysis (bundle-48, Q-260; probe A ran it). `null` when there is no row.
 */
async function readPriorProcessing(spaceId: string, filePath: string): Promise<PriorProcessing | null> {
  return await col<FileMetaDoc>(spaceCollection(spaceId, 'files')).findOne(
    // NOT a flagged row: a file flagged by a release before the strip can still hold `sha256` and `complete`, and
    // "the same bytes are already processed" is then answered from the audit record of a DELETED file. No row means
    // "unknown, so process", which is the direction this read already fails in.
    asFilter<FileMetaDoc>({ _id: toDocId(filePath), ...NOT_A_FLAGGED_ROW }), { projection: { sha256: 1, embeddingStatus: 1 } },
  ) as PriorProcessing | null;
}

/**
 * The cancel form of the write door, for bytes that replace a file's and are NOT analysed (over the size cap, the class off for the
 * space, documents off, stored as plain text): revoke the job of the old bytes, then remove the rows and sidecars made from them, and only
 * then record the terminal `row`. With no new run, nothing would ever clear them: recall would keep finding the replaced picture by the
 * caption of the one before, and the face gallery would keep matching a person the new file may not show. The job goes FIRST, so nothing is
 * claimable at the path to write a row after the delete (the removal is `deleteConversionArtifacts`: chunked by `READ_CHUNK` at every level).
 *
 * `row` is all the file's record says of its processing afterwards: whatever it does not name was said of the replaced bytes, and goes.
 *
 * A FIRST write (`prior` is `null`: the door read no row) with no job at the path has nothing of older bytes to remove, so the removal is
 * skipped; an unknown `prior` (absent) removes, which is the direction that fails safe.
 *
 * Answers whether it was done. A failure marks the row `failed` and logs ERROR (`reportDoorFailure`) and answers `false`: a row that
 * reads `skipped` over the caption of other bytes is the state this exists to end.
 */
async function declineReplacement(spaceId: string, id: string, row: FileProcessingState, prior: PriorProcessing | null | undefined): Promise<boolean> {
  try {
    const hadJob = await cancelMediaJob(spaceId, id);
    if (hadJob || prior !== null) await deleteConversionArtifacts(spaceId, id);
  } catch (err) {
    await reportDoorFailure(spaceId, id, 'removing the job and the rows of the replaced bytes', err);
    return false;
  }
  // Through the one writer of a file's processing state (`files/derived-fields.ts`): it stamps no `updatedAt` and no `seq`.
  await setFileProcessingState(spaceId, id, { ...NO_PROCESSING_STATE, ...row });
  return true;
}

/** The statuses under which identical bytes are left exactly as they are: the work is done, or is under way. */
const SETTLED = new Set<string>(['complete', 'pending', 'processing']);
/** The same for bytes that are not going to be processed: what a run made only in part stays too, because no run would make it again. */
const SETTLED_WHERE_NOTHING_RUNS = new Set<string>([...SETTLED, 'partial']);

/**
 * Do these bytes need no processing because the same bytes already have it?
 *
 * The three conditions are a conjunction on purpose, and each is the safe direction on its own:
 *   - a hash from the CALLER, so an unknown hash processes rather than assumes;
 *   - the SAME hash on the prior row, which is the identity — same bytes through the same pipeline;
 *   - a status in {complete, pending, processing}: the work is done, or a job is under way and a second arrival must not reset it
 *     (`replaceContent` resets a job for other bytes, and half a conversion is thrown away). A file that failed, was skipped, or finished only
 *     partly (`failed`, `skipped`, `partial`) is retried: those are exactly the states a retry exists for.
 *
 * Getting this wrong in the other direction is invisible: a file silently never processed, discovered only when someone
 * searches for it and it is not there. So the rule refuses to guess, and one function holds it for EVERY branch of the dispatcher. A branch
 * that is going to process nothing says `settled` itself ({@link SETTLED_WHERE_NOTHING_RUNS}), and asks before it declines the bytes.
 */
function settledAndIdentical(
  prior: PriorProcessing | null | undefined, sha256: string | undefined, settled: ReadonlySet<string> = SETTLED,
): prior is PriorProcessing {
  return sameKnownHash(sha256, prior?.sha256) && settled.has(prior?.embeddingStatus ?? '');
}

export interface DispatchInput {
  /** File size in bytes (used for the media size cap). */
  bytes: number;
  /**
   * SHA-256 of the bytes just written, when the caller has it.
   *
   * Absent means "unknown" and the file is processed, which is the safe direction: the alternative — assuming
   * unchanged — would leave a file silently unembedded, and that is invisible until someone searches for it.
   */
  sha256?: string;
  /**
   * The row as it was before this write ({@link readPriorProcessing}). With the hash above it decides whether identical bytes
   * are left alone. Absent or `null` means "unknown" and the file is processed, for the same reason.
   */
  prior?: PriorProcessing | null;
  /**
   * Raw `Content-Type` header, if any — used to resolve the format and as the enqueue MIME type.
   * Generic values (`application/octet-stream` and friends) are treated as "not stated" and the
   * file extension decides instead; see {@link mimeTypeForPath}.
   */
  contentType?: string;
  /** Caller-declared `inputFormat` hint (`auto` when omitted). */
  inputFormat?: string;
  /**
   * The bytes ARRIVED from a peer (only `files/bytes-arrived.ts` says so). Carried on the media job, where it decides whether an
   * image is analysed for faces (`MediaJobDoc.arrival`); nothing else in the dispatch changes with it.
   */
  arrival?: boolean;
}

export interface DispatchResult {
  resolvedFormat: ResolvedFormat;
  /**
   * Present for media (all cases) and documents (`pending`); undefined for plain text, for unchanged bytes that stay analysed only in part
   * ({@link leftAsTheyAre}), and for a file the door could not queue or clean up after (its row then reads `failed`).
   */
  embeddingStatus?: FileEmbeddingStatus;
}

/**
 * The answer for bytes that are left as they are ({@link settledAndIdentical}): `complete`, or `pending` while their job is under way. For a
 * file analysed only in part the answer has no word, and `pending` would promise a run that nobody starts: it carries none, and the record
 * says `partial`.
 */
function leftAsTheyAre(resolvedFormat: ResolvedFormat, prior: PriorProcessing): DispatchResult {
  if (prior.embeddingStatus === 'partial') return { resolvedFormat };
  return { resolvedFormat, embeddingStatus: prior.embeddingStatus === 'complete' ? 'complete' : 'pending' };
}

/**
 * Decide and enqueue the embedding work for a just-written file, and record media state on its
 * metadata record. Returns the resolved format (so the caller can pick a 202/201 status code) and
 * the embedding status (for the response body).
 *
 * **What throws and what does not.** A failure to QUEUE the job (`replaceContent`), and to remove what a class it declines left
 * (the cancel form, `declineReplacement`), does not fail the write itself, so a transient worker or queue error cannot lose bytes: it is
 * logged at ERROR and the file's row reads `failed` with the reason, never `pending` with no job behind it (that row would make the
 * re-upload of the same bytes look like work under way, and skip it). The answer then carries no `embeddingStatus`. A failure to clear a
 * document's stale conversion artifacts is logged and swallowed. The processing STATE of a class it declines (the terminal `skipped`) is
 * written with an awaited write (`setFileProcessingState`) and is NOT guarded: a store failure there throws out of this function. That is
 * deliberate — a row left with no state is one the pull's lazy repair would offer for ever — and the caller is the door's record step
 * (`recordAndDispatchFile`), whose failure takes the bytes back (`removeUnrecordedBytes`) and is answered or retried by that door.
 *
 * Every class it declines is left in a terminal state (`skipped`: an unknown extension or a caller who asks for plain text, a media file
 * over the size cap, a media class or the documents turned off for the space), with nothing left of the bytes it replaces
 * ({@link declineReplacement}); identical bytes whose processing settled are not processed again ({@link DispatchInput.prior}).
 */
export async function dispatchFileProcessing(
  spaceId: string,
  filePath: string,
  input: DispatchInput,
): Promise<DispatchResult> {
  const resolvedFormat = resolveInputFormat(filePath, input.contentType, input.inputFormat ?? 'auto');
  const normId = toDocId(filePath);
  // Derive from the name when the caller gave nothing usable. The previous `?? 'application/octet-stream'`
  // never consulted the extension — on the line directly above, `resolveInputFormat` classifies the same
  // file BY that extension, so the pipeline knew it was a PNG while telling every provider it was a byte
  // blob. That is what made external vision fail 100% of the time (`Invalid uri format:
  // data:application/octet-stream;base64`). Not a vision bug: the web UI sent octet-stream for every
  // upload and MCP `write_file` sends no Content-Type at all, so this line was the whole answer.
  const mimeType = mimeTypeForPath(filePath, input.contentType);

  if (isMediaFormat(resolvedFormat)) {
    // Media (image/audio/video): enqueue an async embedding job, or record why we didn't.
    // `mediaType` is the guard-narrowed format so it satisfies FileMetaDoc's media subset.
    const mediaType = resolvedFormat;
    // Identical bytes that already completed, or whose job is under way: nothing to do, and this is the most expensive thing
    // on the instance to redo. `replaceContent` deliberately resets a terminal job "so re-upload triggers
    // re-processing" — right when the bytes are new, waste when they are not. The rule is `settledAndIdentical`'s.
    // Read before the guard below: it is a type predicate, and narrows `input.prior` to `never` on the path that goes on.
    const priorSha256 = input.prior?.sha256;
    const mediaCfg = getMediaEmbeddingConfig();
    const maxBytes = mediaCfg.maxFileSizeBytes ?? DEFAULT_MEDIA_MAX_FILE_SIZE_BYTES;
    const tooLarge = input.bytes > maxBytes;
    // No master switch any more: whether this class runs is decided entirely by its per-class level
    // (`mediaIsOff`). A whole-instance "off" is now `levels.<class> = off`, which lands as
    // 'skipped' with a reason — not the old blanket 'disabled'. (Existing 'disabled' records still
    // render; that status just has no producer now.)
    const classIsOff = mediaIsOff(spaceId, mediaType);
    if (settledAndIdentical(input.prior, input.sha256, tooLarge || classIsOff ? SETTLED_WHERE_NOTHING_RUNS : SETTLED)) {
      log.debug(`Media file ${peerText(spaceId)}/${peerText(filePath)}: identical bytes already ${peerText(input.prior.embeddingStatus)} — pipeline skipped`);
      return leftAsTheyAre(resolvedFormat, input.prior);
    }

    if (tooLarge) {
      if (!await declineReplacement(spaceId, normId, { mediaType, embeddingStatus: 'skipped' }, input.prior)) return { resolvedFormat };
      log.info(`Media file ${peerText(spaceId)}/${peerText(filePath)} skipped: ${input.bytes} bytes exceeds maxFileSizeBytes (${maxBytes})`);
      return { resolvedFormat, embeddingStatus: 'skipped' };
    }
    // This class is off for this space: store the file, analyse nothing, and say so terminally.
    // Enqueuing a job that will do nothing leaves the file at `pending` forever — indistinguishable
    // from a stuck queue, and the reason recall comes back empty would be nowhere to be found.
    if (classIsOff) {
      if (!await declineReplacement(spaceId, normId, { mediaType, embeddingStatus: 'skipped' }, input.prior)) return { resolvedFormat };
      log.info(`Media file ${peerText(spaceId)}/${peerText(filePath)} not analysed: ${mediaType} analysis is off for this space`);
      return { resolvedFormat, embeddingStatus: 'skipped' };
    }
    // The write door's one call (`replaceContent`): the job for these bytes, the row `pending` after it, a failure on the row.
    const queued = await replaceContent(spaceId, filePath, {
      mimeType, mediaType, sha256: input.sha256, priorSha256, arrival: input.arrival === true,
    });
    return queued === 'queued' ? { resolvedFormat, embeddingStatus: 'pending' } : { resolvedFormat };
  }

  if (resolvedFormat !== 'text') {
    const documentsOff = documentsAreOff(spaceId);
    // The same rule as the media branch (`settledAndIdentical`): the same bytes on a document that converted, or whose job is
    // under way, are not converted again. Before it, the document branch had no skip at all: a repeat arrival deleted the
    // conversion the file held and the text enqueue RESET a job that was `pending` or `processing`, throwing away a
    // conversion that was half done every time the same bytes came again. Asked BEFORE the documents are found switched off: asked
    // after it, the same bytes sent again took away a conversion that nothing would make again.
    if (settledAndIdentical(input.prior, input.sha256, documentsOff ? SETTLED_WHERE_NOTHING_RUNS : SETTLED)) {
      log.debug(`Document ${peerText(spaceId)}/${peerText(filePath)}: identical bytes already ${peerText(input.prior.embeddingStatus)} — conversion skipped`);
      return leftAsTheyAre(resolvedFormat, input.prior);
    }
    // Documents are off for this space: the file is stored but never analysed. Record a terminal
    // state instead of queueing work that will do nothing — a job that is enqueued and then produces
    // no chunks leaves the file at `pending` forever, which is indistinguishable from a stuck queue.
    // That is precisely the silent-failure shape the vector-index work was about: the UI shows a
    // spinner, recall returns nothing, and neither says why.
    if (documentsOff) {
      if (!await declineReplacement(spaceId, normId, { embeddingStatus: 'skipped' }, input.prior)) return { resolvedFormat };
      log.info(`Document ${peerText(spaceId)}/${peerText(filePath)} not analysed: document extraction is off for this space`);
      return { resolvedFormat, embeddingStatus: 'skipped' };
    }
    // Document (md/txt/html/pdf/docx/epub): always converted by the background worker.
    // NO delete here: the stale conversion (passages, sidecar rows, extracted images' jobs, sidecar bytes) is cleared by the NEW run at its
    // start, under its own claim and in chunks (`deleteConversionArtifactsUnderClaim`, before any model call). A delete made here had no claim,
    // so an old run still going over the replaced bytes could write its rows after it; the job below is already the new bytes' (`replaceContent`
    // revokes the old run's claim), and its settle delay orders the clear after this write.
    const queued = await replaceContent(spaceId, filePath, {
      mimeType, mediaType: 'text', resolvedFormat, sha256: input.sha256, arrival: input.arrival === true,
    });
    return queued === 'queued' ? { resolvedFormat, embeddingStatus: 'pending' } : { resolvedFormat };
  }

  // Plain text ('text': an extension the pipeline does not convert): stored as-is, no embedding pipeline — and SAID so. Every
  // class this function declines is left in a terminal state, because the lazy repair of a pulled file asks "did processing
  // run on a class that processes" and cannot tell a file nothing will ever process from one whose processing never ran;
  // an unstamped row would be offered to it for ever (bundle-48, P9). The ANSWER is unchanged (no status for plain text: the
  // write responses and the tools have never carried one for it); the row says it.
  // The rule of the two branches above for the same bytes sent again: this time neither the name nor the type says what they are, or the caller
  // named a format there is not, and neither is a reason to take away what was made of them. Only the word `text` asks for plain text.
  if (input.inputFormat !== 'text' && settledAndIdentical(input.prior, input.sha256, SETTLED_WHERE_NOTHING_RUNS)) return { resolvedFormat };
  await declineReplacement(spaceId, normId, { embeddingStatus: 'skipped' }, input.prior);
  return { resolvedFormat };
}

/**
 * Write a file's row for bytes that are on disk, then dispatch their processing — with the row read FIRST. The one sequence
 * every door that records bytes goes through: a person's upload (`files/store-file.ts`) and a peer's arrival
 * (`files/bytes-arrived.ts`), which differ only in HOW the row is written, and that is the one parameter.
 *
 * ## What it prevents
 *
 * The prior read. By the time the dispatcher runs, the row already holds the ARRIVING hash, so a dispatcher (or a caller) that
 * reads it afterwards compares the new bytes with themselves: a changed file on a `complete` row was skipped and left `complete`
 * under the new hash, with the old analysis (bundle-48, Q-260). The read was written out by hand at each door beside the row
 * write, and the second door was the one that forgot it. Here it cannot be forgotten, because it is not a thing a caller does:
 * `readPriorProcessing` is private to this module, and a caller cannot hand a `prior` of its own.
 *
 * `writeRow` is awaited between the read and the dispatch and its failure propagates, so a row that was not written is never
 * dispatched. `input.sha256` is required: an unknown hash means "process" and the skip never fires.
 *
 * `placeBytes`, when given, puts the bytes the row names into the tree AFTER the row write committed and BEFORE the dispatch, whose worker
 * reads them back (`files/store-file.ts` builds it from a staged file, bundle-380, Q-979): placed before the row, a lost race left them under
 * the old row; placed after the dispatch, the worker could read the old bytes under the new hash. It answers `false` when another write's row
 * names the path by then: that write dispatches its own bytes, so this one dispatches nothing. A caller whose bytes are already in place (the
 * manifest pull) passes none.
 */
export async function recordAndDispatchFile(
  spaceId: string,
  filePath: string,
  input: Omit<DispatchInput, 'prior' | 'sha256'> & { sha256: string },
  writeRow: () => Promise<unknown>,
  placeBytes?: () => Promise<boolean>,
): Promise<DispatchResult> {
  const prior = await readPriorProcessing(spaceId, filePath);
  await writeRow();
  if (placeBytes && !await placeBytes()) return { resolvedFormat: resolveInputFormat(filePath, input.contentType, input.inputFormat ?? 'auto') };
  return await dispatchFileProcessing(spaceId, filePath, { ...input, sha256: input.sha256, prior });
}
