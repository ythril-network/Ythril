/**
 * The vector score of a record that is not embedded yet (Q-980).
 *
 * ## What it prevents
 *
 * A record saved without waiting has no vector until its job runs. Recall's fresh-write scan picks such a record as a candidate by
 * its words (`fresh-text-match.ts`), and it must then rank by a REAL score: a fixed or invented one would let `minScore`, the fusion
 * and the merge act on a number nobody measured. So the record's text is embedded here, with the worker's own builder
 * (`buildEmbedTexts`) and the worker's task (`'document'`), and scored with `atlasVectorScore`, the mapping the index reports. The
 * record therefore sits where it will sit once its job has run and the index has it.
 *
 * ## The bounds
 *
 * - The caller caps how many records reach this (`RECALL_FRESH_EMBED_CAP` in `fresh-writes.ts`).
 * - Each vector is kept per (space, type, record, prepared text, model, endpoint) for the fresh window, so twenty recalls of one record
 *   cost one model call. The cache is `QueryEmbeddingCache`: keys are hashed, only a vector is kept, a failed call is asked again.
 * - Nothing starts with less than the floor of the recall's budget left, and every call is ended at what is left of it.
 * - A failed embed leaves the record out (today's outcome for it) and is counted by the caller; it is never added with a stand-in.
 */
import { atlasVectorScore } from './vector-score.js';
import { QueryEmbeddingCache, type QueryVector } from './query-embedding-cache.js';
import type { BrainEmbedRecordType } from '../config/types.js';

/**
 * The worker's own pieces, handed in by the caller (`fresh-writes.ts` passes `buildEmbedTexts`, `embed` and the configured model), so this
 * module imports none of the server's import cycle (`check-i-architecture-dependency-direction`).
 */
export interface UnembeddedScoreDeps {
  /** The job's text builder: `buildEmbedTexts`. A non-string answer has no text and is left out. */
  buildTexts: (spaceId: string, recordType: BrainEmbedRecordType, docs: ReadonlyArray<Record<string, unknown>>) => Promise<unknown[]>;
  /** One document embed, with the worker's task: `embed(text, 'document')`. */
  embedDocument: (text: string) => Promise<QueryVector>;
  /** The string the model is sent for `text` (the task prefix included), the configured model and endpoint, and the similarity. */
  prepared: (text: string) => string;
  model: string;
  endpoint: string;
  similarity: string;
}

/** The most record vectors kept. */
export const UNEMBEDDED_VECTORS_MAX = 512;

let cache: QueryEmbeddingCache<QueryVector> | undefined;
/** The one cache, made on first use with the caller's window as its time (the window lives in `fresh-writes.ts`, which imports this). */
function vectors(ttlMs: number): QueryEmbeddingCache<QueryVector> {
  cache ??= new QueryEmbeddingCache<QueryVector>({ max: UNEMBEDDED_VECTORS_MAX, ttlMs });
  return cache;
}

/** `p`, or a rejection once `ms` have passed: the recall's budget ends a model call it is still waiting on. */
function within<T>(p: Promise<T>, ms: number): Promise<T> {
  // No budget, no clock: `setTimeout` reads a delay past 2^31 - 1 (Infinity included) as 1 ms and would fail every call at once.
  if (!Number.isFinite(ms)) return p;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`embed did not answer within the recall's remaining ${ms} ms`)), Math.max(0, ms));
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

export interface UnembeddedScoreOptions {
  /** How long a vector is kept: the fresh window, past which the record is the index's to serve. */
  ttlMs: number;
  /** What is left of the recall's budget, in milliseconds. */
  remainingMs: () => number;
  /** Below this much budget no embed starts. */
  floorMs: number;
}

/**
 * Score each document (of one type, holding no vector) against the query vector from a vector of its own text. Answers the scored
 * ids and how many embeds failed; a document whose text cannot be built, or whose vector is of another width, is left out uncounted.
 */
export async function scoreUnembedded(
  spaceId: string,
  recordType: BrainEmbedRecordType,
  docs: ReadonlyArray<Record<string, unknown>>,
  queryVector: number[],
  opts: UnembeddedScoreOptions,
  deps: UnembeddedScoreDeps,
): Promise<{ scored: Array<{ _id: string; score: number }>; failed: number }> {
  if (docs.length === 0 || opts.remainingMs() < opts.floorMs) return { scored: [], failed: 0 };
  const texts = await deps.buildTexts(spaceId, recordType, docs);
  let failed = 0;
  const scored = await Promise.all(docs.map(async (doc, i) => {
    const text = texts[i];
    if (typeof text !== 'string') return null;
    const left = opts.remainingMs();
    if (left < opts.floorMs) return null;
    const id = String(doc['_id']);
    try {
      const v = await within(vectors(opts.ttlMs).get(
        { caller: JSON.stringify([spaceId, recordType, id]), input: deps.prepared(text), model: deps.model, endpoint: deps.endpoint },
        () => deps.embedDocument(text)), left);
      if (v.vector.length !== queryVector.length) return null;   // another model's width: no comparable score
      const score = atlasVectorScore(v.vector, queryVector, deps.similarity);
      return score === null ? null : { _id: id, score };
    } catch {
      failed++;
      return null;
    }
  }));
  return { scored: scored.filter((s): s is { _id: string; score: number } => s !== null), failed };
}
