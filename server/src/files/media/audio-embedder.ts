/**
 * Audio embedding pipeline.
 *
 * Strategy:
 *   1. Detect natural chunk boundaries using ffmpeg `silencedetect`.
 *   2. For each chunk, extract the audio segment and call the STT provider.
 *   3. Apply an overlap window (overlapMs, default 5 s) by extending each
 *      chunk to include the tail of the previous and the head of the next.
 *      Boundaries are pushed to the nearest natural pause — never mid-sentence.
 *   4. Embed each chunk's transcript with nomic-embed-text-v1.5.
 *   5. Store one FileMetaDoc chunk record per segment.
 */

import { runFfmpeg } from './transcode.js';
import type { PlaintextFile } from '../plaintext-file.js';
import { authorRef } from '../../config/author.js';
import { withoutModelKeys } from '../../config/model-keys.js';
import fs from 'fs/promises';
import path from 'path';
import { scratchDir } from '../stored-bytes.js';
import { chunkVectorsFor } from '../chunk-vectors.js';
import { embedTextForProducer } from '../../brain/embed-text.js';
import type { FileMetaDoc } from '../../config/types.js';
import type { SttProvider, SttSegment } from './providers.js';
import { log, peerText } from '../../util/log.js';
import { AUDIO_STEPS, type MediaRunOpts } from './progress.js';
import { isAbandonment, stopIfLeaseLost } from './lease.js';
import { upsertDerivedFileRow } from '../derived-fields.js';
import { assertSpaceTakesWrites } from '../../spaces/space-write-gate.js';
import { EmbedderUnavailableForRun, newEmbedTally, tallyEmbed, unavailableThroughout } from './embedder-unavailable.js';

// ── ffmpeg helpers ────────────────────────────────────────────────────────

/**
 * The longest audio a single segment may carry, in seconds — the number the chunk loop's own comment has promised all
 * along. A CHOSEN bound, not a measured one: five minutes of speech is a transcription call of a size every provider
 * takes, and a segment is read into memory twice on its way to one.
 */
const MAX_SEGMENT_S = 300;

interface SilenceBoundary {
  start: number;  // seconds
  end: number;    // seconds
}

/**
 * Parse silence_start / silence_end lines from ffmpeg silencedetect stderr.
 * Returns an array of silence intervals in chronological order.
 */
function parseSilenceDetect(stderr: string, totalDurationS: number): SilenceBoundary[] {
  const silences: SilenceBoundary[] = [];
  const startRe = /silence_start:\s*([\d.]+)/g;
  const endRe = /silence_end:\s*([\d.]+)/g;

  const starts: number[] = [];
  const ends: number[] = [];

  let m: RegExpExecArray | null;
  while ((m = startRe.exec(stderr)) !== null) starts.push(parseFloat(m[1]!));
  while ((m = endRe.exec(stderr)) !== null) ends.push(parseFloat(m[1]!));

  // Pair starts with ends; if unbalanced (silence runs to end of file) cap at totalDurationS
  for (let i = 0; i < Math.max(starts.length, ends.length); i++) {
    const s = starts[i] ?? 0;
    const e = ends[i] ?? totalDurationS;
    silences.push({ start: s, end: e });
  }
  return silences;
}

/**
 * Convert silence boundaries into content chunk time windows.
 * Content lies between the *end* of one silence and the *start* of the next.
 */
function silencesToChunks(
  silences: SilenceBoundary[],
  totalDurationS: number,
): Array<{ startS: number; endS: number }> {
  const chunks: Array<{ startS: number; endS: number }> = [];
  let cursor = 0;

  for (const sil of silences) {
    if (sil.start > cursor + 0.5) {
      // There is audible content before this silence
      chunks.push({ startS: cursor, endS: sil.start });
    }
    cursor = sil.end;
  }
  // Content after the last silence (or the whole file if no silences found)
  if (cursor < totalDurationS - 0.5) {
    chunks.push({ startS: cursor, endS: totalDurationS });
  }
  // If nothing was found (no silence), treat whole file as one chunk
  if (chunks.length === 0) {
    chunks.push({ startS: 0, endS: totalDurationS });
  }
  return chunks.flatMap(c => splitToCap(c));
}

/**
 * Cut one span into pieces no longer than {@link MAX_SEGMENT_S}, covering all of it.
 *
 * A silence is what the segmenter looks for, and a recording can simply not have one: a lecture, a meeting, music, a
 * phone call. Those became ONE segment of the whole recording, which is then extracted to a wav, read whole into a
 * buffer and copied again into a request body — the memory this bundle is about, on the commonest input rather than a
 * corner case. The 300 s the comment above the loop promised was never in the code.
 *
 * Covering all of it is the half to be careful about: a cap that drops audio is not a cap, it is a loss. The last piece
 * ends where the span ended, whatever that leaves it shorter by.
 */
function splitToCap(c: { startS: number; endS: number }): Array<{ startS: number; endS: number }> {
  const span = c.endS - c.startS;
  if (span <= MAX_SEGMENT_S) return [c];
  const out: Array<{ startS: number; endS: number }> = [];
  for (let at = c.startS; at < c.endS; at += MAX_SEGMENT_S) {
    out.push({ startS: at, endS: Math.min(at + MAX_SEGMENT_S, c.endS) });
  }
  return out;
}

/**
 * Apply overlap windows to chunk boundaries.
 * Each chunk is extended backward by `overlapMs / 2` and forward by `overlapMs / 2`,
 * clamped to file duration.  Never crosses a natural silence boundary.
 */
function applyOverlap(
  chunks: Array<{ startS: number; endS: number }>,
  overlapMs: number,
  totalDurationS: number,
): Array<{ startMs: number; endMs: number; overlapMs: number }> {
  const halfS = overlapMs / 2 / 1000;
  return chunks.map(c => ({
    startMs: Math.round(Math.max(0, c.startS - halfS) * 1000),
    endMs: Math.round(Math.min(totalDurationS, c.endS + halfS) * 1000),
    overlapMs,
  }));
}

const DURATION_LINE = /Duration:\s*(\d+):(\d+):([\d.]+)/;
const PROGRESS_TIME = /time=(\d+):(\d+):([\d.]+)/g;

/** `HH`, `MM` and `SS.ss` of a matched ffmpeg clock as seconds. */
const clockSeconds = (m: RegExpMatchArray): number =>
  parseInt(m[1]!, 10) * 3600 + parseInt(m[2]!, 10) * 60 + parseFloat(m[3]!);

/**
 * The input's length in seconds, read off the stderr of the ONE decode pass an audio job makes (Q-984), or `null`.
 *
 * ## What it prevents
 *
 * The job used to decode its whole input twice: a "duration probe" to the null muxer, then the silencedetect pass, which
 * prints the same `Duration:` line. Reading the length here, from the pass that maps the silences, halves the decode.
 *
 * The order: the input's `Duration: HH:MM:SS.ss` line; else the LAST `time=` progress line, how far the decode got (an
 * input whose container states no length, `Duration: N/A`, was still decoded to its end); else `null`, and the caller
 * falls back to the file's size. The size guess is right only for 16 kHz mono 16-bit PCM and under-reads compressed
 * audio, which dropped its tail from the last chunk, so it comes last.
 */
export function durationFromFfmpegLog(stderr: string): number | null {
  const stated = DURATION_LINE.exec(stderr);
  // A stated length of zero is no length (the caller reads one of zero or less as none): it falls through to `time=` like `Duration: N/A`.
  if (stated && clockSeconds(stated) > 0) return clockSeconds(stated);
  let last: RegExpMatchArray | undefined;
  for (const m of stderr.matchAll(PROGRESS_TIME)) last = m;
  return last ? clockSeconds(last) : null;
}

/**
 * Extract an audio segment [startS, endS] from an audio file.
 * Returns raw PCM wav bytes.
 */
async function extractSegment(
  inputPath: string,
  startS: number,
  endS: number,
  outPath: string,
  signal?: AbortSignal,
): Promise<void> {
  const duration = endS - startS;
  await runFfmpeg([
    '-ss', String(startS),
    '-t', String(duration),
    '-i', inputPath,
    '-acodec', 'pcm_s16le',
    '-ar', '16000',
    '-ac', '1',
    outPath,
  ], { signal });
}

// ── Main export ───────────────────────────────────────────────────────────

export interface AudioChunkRecord {
  chunkId: string;
  startMs: number;
  endMs: number;
  transcript: string;
}

/**
 * Process an audio file: detect silence boundaries, chunk, transcribe each
 * chunk, embed, and store chunk records.
 *
 * @param overlapMs  Overlap window in milliseconds (default 5000)
 * @returns array of produced chunk records (for logging / video pipeline reuse)
 */
/**
 * What an audio job actually achieved.
 *
 * `failed` exists because it did not before: chunk failures were logged and swallowed, only the
 * successes were returned, and the worker — having no way to tell the difference — recorded the job
 * `complete`. An operator saw success over audio that was never transcribed. The document path already
 * models this correctly with a `partial` status; audio simply never carried the number.
 */
export interface AudioEmbedResult {
  records: AudioChunkRecord[];
  /** Chunks whose transcription failed. Any non-zero value makes the job `partial`, never `complete`. */
  failed: number;
  total: number;
}

export async function embedAudio(
  spaceId: string,
  fileId: string,
  /**
   * The file's PLAINTEXT, as a path and a size (`files/plaintext-file.ts`) — never its bytes (`Q-425`).
   *
   * ffmpeg opens it several times over (the silence pass, one extract per segment), so a path is
   * what it wanted all along: this used to be handed the whole file in memory and write it straight back to disk.
   */
  audio: PlaintextFile,
  /**
   * Unused since the input stopped being written here: ffmpeg guesses its demuxer from the handle's own extension,
   * which the worker set when it opened it. Kept in the signature because it is what the JOB says the file is, and a
   * caller that stops passing it is a caller that has stopped knowing.
   */
  _mimeType: string,
  stt: SttProvider,
  overlapMs = 5000,
  opts: MediaRunOpts,
): Promise<AudioEmbedResult> {
  assertSpaceTakesWrites(spaceId, 'files');
  // Asked ONCE for the job, at its entry — never per segment. A suppressed file keeps its transcript chunks as text and
  // holds no vector on any of them; the embedder is asked nothing, and that is not a failed chunk (Q-255).
  const vectors = await chunkVectorsFor(spaceId, fileId);
  // The SEGMENTS still need somewhere to go; the input does not — it is the caller's handle, already a plaintext path
  // under the swept scratch directory (or a hard link to the stored file, which is the snapshot ffmpeg needs across its
  // several passes). Under the data root's temp directory, not `os.tmpdir()`, so the boot sweep can remove it after a
  // kill: a `finally` does not run when the process is killed, and an out-of-memory kill is this path's own failure mode.
  const tmpDir = await scratchDir('ythril-audio');
  const inputPath = audio.path;

  try {
    // Step 1: the ONE full decode (Q-984). The silencedetect pass prints the input's length as well as its silences, so
    // nothing else decodes the whole input. A pass that fails is not caught: it decoded nothing, so no chunk can be
    // placed, and chunking the file as one silence-free piece of a guessed length is what the old catch did.
    const { stderr } = await runFfmpeg([
      '-i', inputPath,
      '-af', 'silencedetect=n=-30dB:d=0.5',
      '-f', 'null', '-',
    ], { signal: opts.signal });

    // The last fallback is a guess from the SIZE (16 kHz mono 16-bit is 32 000 bytes a second), from the handle's stat.
    const decodedS = durationFromFfmpegLog(stderr);
    if (decodedS === null || decodedS <= 0) {
      log.warn(`Audio embedder: the decode of ${fileId} printed no length; its length is guessed from its size`);
    }
    const totalDurationS = decodedS !== null && decodedS > 0 ? decodedS : audio.size / 32000;
    const silences = parseSilenceDetect(stderr, totalDurationS);
    const rawChunks = silencesToChunks(silences, totalDurationS);
    const chunks = applyOverlap(rawChunks, overlapMs, totalDurationS);

    // Step 3: for each chunk, extract audio → transcribe → embed → store
    const results: AudioChunkRecord[] = [];
    let failed = 0;
    let lastError = '';
    // The run's ATTEMPTED embeds (`embedder-unavailable.ts`): a silent chunk is skipped before its embed and a failed transcription never reaches
    // one, so neither can make a dead embedder look like a partial result, nor a speech-to-text failure look like an outage.
    const embeds = newEmbedTally();
    const now = new Date().toISOString();

    // One `stt.transcribe` per chunk, and a hop budget bounds ONE of them: an hour of speech is dozens of
    // chunks at 300 s each, all inside a single job step. Without a beat the sweep re-queues the job mid-loop
    // however high that budget is; without the lease check the recovered run and this one transcribe the same
    // audio into the same chunk ids at the same time.
    const beat = (done: number): void =>
      opts.onProgress?.({ step: 'transcribe', steps: [...(opts.steps ?? AUDIO_STEPS)], done, total: chunks.length });
    beat(0);
    for (let i = 0; i < chunks.length; i++) {
      // Before the call, not after: afterwards this run has already spent a full STT budget producing a chunk
      // the recovering run is about to overwrite. It THROWS the lost lease, so the worker ends the run as abandoned: returning what
      // was transcribed so far would report a partial result for a file that is another run's now.
      stopIfLeaseLost(spaceId, opts);
      // Every embed so far met an unavailable embedder: the next speech-to-text call would be paid for a chunk that cannot be stored either.
      if (unavailableThroughout(embeds)) break;
      const { startMs, endMs } = chunks[i]!;
      const startS = startMs / 1000;
      const endS = endMs / 1000;
      const segPath = path.join(tmpDir, `seg${i}.wav`);

      try {
        await extractSegment(inputPath, startS, endS, segPath, opts.signal);
        const segBytes = await fs.readFile(segPath);

        const sttResult = await stt.transcribe(segBytes, 'audio/wav');
        const transcript = buildTranscript(sttResult.segments, sttResult.text);

        if (!transcript.trim()) {
          log.debug(`Audio embedder: chunk ${i} produced empty transcript, skipping`);
          continue;
        }

        // Hard guard: embedding input must be a string
        if (typeof transcript !== 'string') {
          throw new Error('STT returned non-string transcript; refusing to embed');
        }

        // What is embedded is the ONE builder's text (the beginning of a transcript over the embedder's ceiling), and `matchedText` is
        // exactly that: a rebuild of this chunk embeds the same string. `content` keeps the whole transcript.
        const embedded = embedTextForProducer(null, transcript, 'media');
        const vectorFields = await vectors.fieldsFor(embedded).then(
          fields => { tallyEmbed(embeds); return fields; },
          (err: unknown) => { tallyEmbed(embeds, err); throw err; },
        );
        const chunkId = `${fileId}#media-chunk${i}`;

        const chunkDoc: FileMetaDoc = {
          _id: chunkId,
          spaceId,
          path: chunkId,
          tags: [],
          createdAt: now,
          updatedAt: now,
          sizeBytes: Buffer.byteLength(transcript, 'utf8'),
          author: authorRef(),
          parentFileId: fileId,
          chunkIndex: i,
          content: transcript,
          matchedText: embedded,
          ...vectorFields,
          chunkOffsetMs: startMs,
          chunkDurationMs: endMs - startMs,
        };

        // Through the one writer of a derived row, which holds the claim and reads the PARENT in the same transaction: a transcript
        // segment written after the file was deleted, or by a run whose claim went, is an orphan row nothing removes.
        await upsertDerivedFileRow(spaceId, opts.claim, chunkDoc);

        results.push({ chunkId, startMs, endMs, transcript });
      } catch (err) {
        // An abandonment is not a chunk that failed: the claim is gone (or the space is no longer writable), and counting it as a failed
        // chunk let the run go on transcribing, and paying for, a file that is not its own. The `finally` below still removes the
        // segment and beats.
        if (isAbandonment(err)) throw err;
        failed++;
        // Without our model keys, then `peerText` (redacted, escaped, bounded): a provider's error text is its own words, and `lastError` is stored and logged.
        lastError = peerText(withoutModelKeys(err instanceof Error ? err.message : String(err)));
        log.warn(`Audio embedder: chunk ${i} of ${fileId} failed: ${lastError}`);
        // Continue processing remaining chunks — a partial transcript beats none. The COUNT is what the
        // caller needs, though: without it the worker marked the job `complete` over audio that was
        // never transcribed, which is a silent loss and worse than the error that caused it.
      } finally {
        await fs.unlink(segPath).catch(() => {});
        // In the `finally`, so a chunk the provider refused still counts as one this run got through. A beat
        // that only fired on success would go silent exactly when a provider starts failing — the moment the
        // stall detector most needs to know the worker is alive, and the moment it would instead re-queue a
        // job that is working correctly through a list of failures.
        beat(i + 1);
      }
    }

    // Every embed this run attempted met an unavailable embedder (and the loop stopped before paying for the next transcription): the job waits
    // for the embedder instead of spending an attempt. Decided here, at the end of the run, and never in the per-chunk catch.
    if (unavailableThroughout(embeds)) {
      throw new EmbedderUnavailableForRun(`every one of the ${embeds.attempted} audio chunk(s) it was asked to embed`, embeds.lastCause);
    }

    // Every chunk failed. That is not a partial result, it is a failed job, and reporting success over an
    // empty transcript hides it forever. Throwing puts it back on the queue's retry/backoff path — which
    // matters for a cause that is the run's own (a rejected request shape, a speech-to-text provider that refuses) and
    // will clear once the operator fixes it.
    if (chunks.length > 0 && failed === chunks.length) {
      throw new Error(`every audio chunk failed to transcribe (${chunks.length}/${chunks.length}); last error: ${lastError}`);
    }

    return { records: results, failed, total: chunks.length };
  } finally {
    // Cleanup temp files
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────

/**
 * Build a clean transcript string from STT segments, falling back to the
 * full transcript text if no segments are available.
 *
 * Ensures sentence boundaries are respected (no mid-sentence truncation)
 * by using the segment-level text returned by the STT provider.
 */
function buildTranscript(segments: SttSegment[], fallbackText: string): string {
  if (segments.length === 0) return fallbackText.trim();
  return segments.map(s => s.text.trim()).filter(Boolean).join(' ');
}
