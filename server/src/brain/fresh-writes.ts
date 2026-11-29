/**
 * The records the vector index has not seen yet.
 *
 * ## The defect this exists for
 *
 * `checkDuplicates` asks "is anything already in this space very similar to what I am about to write?" —
 * and it asked the **vector index**, which is eventually consistent. A document committed a moment ago is
 * not in it. So the one check whose entire job is to compare against the neighbourhood of a record being
 * written *now* was the one check guaranteed not to see that neighbourhood.
 *
 * Reported independently by two integrators, symptoms an order of magnitude apart: a 0.98-similar record
 * missed at ~14 s and caught at ~2 min on the **same** threshold (which is what proves elapsed time was
 * the variable, not the threshold), and a record invisible to recall for **150 s** while write-time
 * duplicate detection saw new records immediately.
 *
 * It bites exactly where it hurts. An agent writing a set of related records in one turn is *when*
 * duplicates get created, and that is precisely the window in which the check could not fire — every
 * warning named an older record, none named anything from the same batch.
 *
 * ## Why not `exact: true`
 *
 * The obvious fix, and it does not work. `$vectorSearch` with `exact: true` is an exhaustive scan of the
 * **index**, not of the collection — it skips the approximate traversal, it does not skip mongot. Measured
 * against the test stack (MongoDB 8.3.4, atlas-local), inserting a document and polling both paths:
 *
 * | path | first saw the fresh write |
 * |---|---|
 * | ANN (`numCandidates`) | 1088 ms |
 * | ENN (`exact: true`) | 1083 ms |
 *
 * Identical. Anything that goes through the search index inherits the lag, so the only thing that can see
 * a fresh write is the collection.
 *
 * ## What this does instead
 *
 * Scores the newest records **in the collection**, bounded twice over so the cost cannot run away:
 *
 *  - `$sort { seq: -1 }` + `$limit` — `seq` is already indexed (sync depends on it) and is monotonic per
 *    space, so "the newest N" is an index walk whose cost does not grow with the collection;
 *  - then a time window, applied *before* the vector math, so a quiet space scores nothing.
 *
 * Measured on 20,000 entities at 768 dimensions: **8.9 ms** when the window is empty, **51.8 ms** when it
 * is full. The existing ANN query costs 13.5 ms, so a busy space pays roughly four times one search — and
 * a busy space is the one that needs this. Both numbers are flat in collection size.
 *
 * The pipeline computes `dot` and the document's norm and **nothing else**: the mapping from those to a
 * score lives once, in {@link atlasScoreFromParts}. Restating Atlas's formula in MQL would have been the
 * two-implementations-of-one-rule shape that keeps costing this repo bugs.
 *
 * ## Records with no vector yet (Q-980)
 *
 * A save that does not wait stores the record with no vector and queues its job, so the vector branch cannot score it. Given the
 * query text, the scan has a second branch over the same window: the records with NO vector, matched by their words
 * (`fresh-text-match.ts`), kept only while they hold an embed job ({@link embedJobsOwed}: a suppressed record or an attributed claim
 * holds none and stays unrankable), and scored from a vector of the job's own text made at recall time (`unembedded-score.ts`),
 * capped and cached. The duplicate check passes no text and gets neither the branch nor a model call.
 */
import { col } from '../db/mongo.js';
import { readRowsById } from '../db/read-by-id.js';
import { getEmbeddingConfig } from '../config/loader.js';
import { atlasScoreFromParts, atlasVectorScore, norm } from './vector-score.js';
import { log, peerText } from '../util/log.js';
import { warnOnce } from '../util/warn-once.js';
import { HOLDS_VECTOR, HOLDS_NO_VECTOR, vectorLengthExpr } from './holds-vector.js';
import { envInt } from '../config/env-num.js';
import {
  recallFreshWritesFoundTotal, recallFreshScanCappedTotal, recallFreshUnembeddedFoundTotal, recallFreshUnembeddedEmbedFailedTotal,
} from '../metrics/recall-fresh-unembedded-metrics.js';
import { matchFreshText } from './fresh-text-match.js';
import { embedJobsOwed } from './embed-queue.js';
import { scoreUnembedded } from './unembedded-score.js';
import { buildEmbedTexts } from './embed-record.js';
import { embed, prepareInput } from './embedding.js';
import type { BrainEmbedRecordType } from '../config/types.js';

/**
 * Once per minute per collection that its fresh-write scan was capped — see the warning (`util/warn-once.ts`). The
 * minute is the report's VERSION, read off the injected clock, so a test that sets `now` sets the window too.
 */
const capWarnings = warnOnce<string>();
const CAP_WARN_WINDOW_MS = 60_000;

/**
 * How far back "fresh" reaches.
 *
 * Sized from the worst report rather than the local measurement: index lag was ~1 s on an idle test stack
 * and **150 s** on the loaded deployment that reported it. A window shorter than the lag it compensates
 * for would close exactly when the deployment is busy enough to need it.
 */
export const FRESH_WINDOW_MS = envInt('DUPE_FRESH_WINDOW_MS', 180_000);

/**
 * Hard ceiling on documents scored per check, whatever the window says.
 *
 * The window alone is not a bound: a bulk import writes thousands of records inside it. 200 costs ~52 ms
 * at 768 dimensions and covers the newest — which, ordered by `seq`, are the ones a just-written record is
 * most likely to duplicate. When it truncates, that is logged rather than swallowed: a silent cap reads as
 * "checked everything" to whoever is looking at the result.
 */
export const FRESH_SCAN_CAP = envInt('DUPE_FRESH_SCAN_CAP', 200);

/**
 * The most records with no vector a recall embeds, per space recall (Q-980). Each is one model call the first time its text is seen
 * (kept for the window after, `unembedded-score.ts`); the candidates sharing the most of the query's words go first.
 */
export const RECALL_FRESH_EMBED_CAP = envInt('RECALL_FRESH_EMBED_CAP', 8);

/** How much of a record's stored text the scan carries for the word match: enough for any query's words, bounded per record. */
const TEXT_MATCH_CHARS = 4096;

/** A candidate found in the collection rather than the index. */
export interface FreshMatch {
  _id: string;
  /** On the same scale as `$meta: 'vectorSearchScore'` — see {@link atlasScoreFromParts}. */
  score: number;
}

/** The query text, asked of the records with no vector, and the space and type whose embed jobs say which of them are owed one. */
export interface FreshTextAsk {
  query: string;
  spaceId: string;
  type: BrainEmbedRecordType;
}

/** A record with no vector that shares words with the query: its fields (as the job's text builder reads them) and its coverage. */
export interface FreshTextRow {
  _id: string;
  pos: number;
  coverage: number;
  doc: Record<string, unknown>;
}

/** What one scan found: the records holding a vector, scored; and the word-matched records with no vector, owed one or not. */
export interface FreshScan {
  matches: FreshMatch[];
  /** Still holding an embed job: saved without waiting, and not embedded yet. Best first. */
  owed: FreshTextRow[];
  /** Holding no job: owed no vector (suppressed, an attributed claim), or the job ended after the scan read the record (the race). */
  unowed: FreshTextRow[];
}

/**
 * The fields the job's text builder reads (`buildEmbedText`), per type, so a candidate's text is built from the scan's own read. The
 * stored `matchedText` comes cut (`TEXT_MATCH_CHARS`); a derived file row's `content` is not carried, since its vector comes from the
 * media producer and it holds no brain job.
 */
const TEXT_FIELDS: Record<string, unknown> = Object.fromEntries([
  'pos', 'fact', 'name', 'type', 'title', 'status', 'label', 'description', 'tags', 'properties',
  'from', 'to', 'fromKind', 'toKind', 'excerpt', 'parentFileId',
].map(f => [f, 1]));
const TEXT_PROJECTION = {
  ...TEXT_FIELDS,
  matchedText: { $cond: [{ $eq: [{ $type: '$matchedText' }, 'string'] }, { $substrCP: ['$matchedText', 0, TEXT_MATCH_CHARS] }, null] },
};

/** A record's own words for the match: its stored text, or (an edge insert stores none) its fields, endpoint names left out. */
function ownText(doc: Record<string, unknown>): string {
  const stored = doc['matchedText'];
  if (typeof stored === 'string' && stored.length > 0) return stored;
  const parts: unknown[] = ['fact', 'name', 'type', 'title', 'status', 'label', 'description', 'excerpt'].map(f => doc[f]);
  if (Array.isArray(doc['tags'])) parts.push(...doc['tags']);
  if (doc['properties'] && typeof doc['properties'] === 'object') parts.push(...Object.values(doc['properties'] as Record<string, unknown>));
  return parts.filter(p => typeof p === 'string' || typeof p === 'number').join(' ');
}

/**
 * Score the most recently written records in a collection against a query vector.
 *
 * Best-effort by design: every caller already has the index result in hand, so a failure here degrades to
 * exactly today's behaviour rather than failing the write it was invoked from.
 *
 * The duplicate check's scan: no query text, so no text branch and no model call on the write path ({@link scanFreshWrites}).
 *
 * @param collName full collection name, e.g. `general_entities`
 * @param queryVector the vector being checked
 * @param now injectable clock — the window is the thing under test, so a test must be able to set it
 */
export async function matchFreshWrites(
  collName: string,
  queryVector: number[],
  now: number = Date.now(),
  predicate?: Record<string, unknown>,
): Promise<FreshMatch[]> {
  return (await scanFreshWrites(collName, queryVector, now, predicate)).matches;
}

/**
 * The scan behind {@link matchFreshWrites}, and, given query text, its second branch: the records in the window with NO vector that
 * share words with the query, split by whether they still hold an embed job (Q-980).
 *
 * One read of each document inside one aggregate: a record holding a vector is in `matches` and never in the text branch, so the two
 * are disjoint by construction.
 */
export async function scanFreshWrites(
  collName: string,
  queryVector: number[],
  now: number = Date.now(),
  /**
   * The caller's own predicate, applied with the freshness window.
   *
   * **Required for correctness, not an optimisation.** This scan adds records the index has not ingested,
   * and it used to add them UNFILTERED — which was survivable while it was opt-in and became a silent
   * wrong answer the moment it ran on every recall: `filter: {type: 'x'}` came back with a record whose
   * type is not `x`, at 200. A filtered search returning unfiltered results is the defect class this whole
   * area keeps producing, and the fix has to live here because this is the only `$match` the scan has.
   */
  predicate?: Record<string, unknown>,
  text?: FreshTextAsk,
): Promise<FreshScan> {
  const none: FreshScan = { matches: [], owed: [], unowed: [] };
  if (queryVector.length === 0) return none;

  // Everything, including reading the config, is inside the try.
  //
  // `getEmbeddingConfig()` throwing here would propagate into `checkDuplicates`, whose own catch returns
  // `[]` for the WHOLE check — discarding the index results it had already collected. A best-effort
  // addition that can take the working half down with it is not best-effort, and the two lines that used
  // to sit above this were the only way that could happen.
  try {
    const similarity = getEmbeddingConfig().similarity;
    const queryNorm = norm(queryVector);
    const cutoff = new Date(now - FRESH_WINDOW_MS).toISOString();

    const narrowed = predicate ? [{ $match: predicate }] : [];
    const [facet] = await col(collName).aggregate<{
      inWindow: Array<{ n: number }>;
      rows: Array<{ _id: string; dot: number; norm: number; dims: number }>;
      textRows?: Array<Record<string, unknown> & { _id: string; pos?: number }>;
    }>([
      // Newest first, capped, BEFORE anything expensive. This is the index walk that keeps the cost flat.
      // Landing order, served by the non-partial `(pos, _id)` index (a partial one is ignored by a sort that names no predicate, and this scan swallows
      // the sort-memory failure it would raise and answers nothing).
      { $sort: { pos: -1 } },
      { $limit: FRESH_SCAN_CAP },
      // Then the window, so a quiet space pays for nothing below it.
      { $match: { updatedAt: { $gte: cutoff } } },
      // Counted over EVERY record in the window, with a vector or not, and BEFORE the caller's predicate: whether the cap cut the window
      // off is a fact about the window. Counting after the vector guard missed a window full of records saved without waiting (Q-980).
      //
      // Each branch takes its own vector guard and then the caller's predicate, as separate stages: ANDed, never spread in, or a filter
      // naming `updatedAt` replaced the window and one naming `embedding` let a vectorless record reach `$size` and fail the whole scan
      // (Q-102), or moved a record holding a vector into the text branch.
      { $facet: {
        inWindow: [{ $count: 'n' }],
        ...(text ? { textRows: [{ $match: HOLDS_NO_VECTOR }, ...narrowed, { $project: TEXT_PROJECTION }] } : {}),
        rows: [{ $match: HOLDS_VECTOR }, ...narrowed, {
        $project: {
          _id: 1,
          dot: {
            $reduce: {
              input: { $zip: { inputs: ['$embedding', queryVector] } },
              initialValue: 0,
              in: {
                $add: ['$$value', {
                  $multiply: [{ $arrayElemAt: ['$$this', 0] }, { $arrayElemAt: ['$$this', 1] }],
                }],
              },
            },
          },
          norm: {
            $sqrt: {
              $reduce: {
                input: '$embedding',
                initialValue: 0,
                in: { $add: ['$$value', { $multiply: ['$$this', '$$this'] }] },
              },
            },
          },
          // `$zip` truncates to the shorter input, so a document embedded by a different model would score
          // against a prefix of itself and land anywhere. Carry the length and drop those below.
          dims: vectorLengthExpr,
        },
      }] } },
    ]).toArray();
    const rows = facet?.rows ?? [];

    if ((facet?.inWindow?.[0]?.n ?? 0) >= FRESH_SCAN_CAP) {
      recallFreshScanCappedTotal.inc();
      // Once a minute per collection: a space that sustains the write rate hits this on EVERY recall, and a
      // warning per call buries the one line that says what to change.
      capWarnings(collName, () => {
        log.warn(
          `Fresh-write scan hit its ${FRESH_SCAN_CAP}-document cap on ${peerText(collName)}: only the newest ` +
          `${FRESH_SCAN_CAP} records of the last ${Math.round(FRESH_WINDOW_MS / 1000)}s were compared, so a record ` +
          'written in that window and not yet indexed may be missing from a search or a duplicate check. ' +
          'Raise DUPE_FRESH_SCAN_CAP if this space sustains that write rate.',
        );
      }, Math.floor(now / CAP_WARN_WINDOW_MS));
    }

    const out: FreshMatch[] = [];
    for (const r of rows) {
      if (r.dims !== queryVector.length) continue;    // mid-migration between embedding models
      const score = atlasScoreFromParts(r.dot, r.norm, queryNorm, similarity);
      if (score === null) continue;                    // unrecognised metric — no opinion
      out.push({ _id: r._id, score });
    }
    if (!text || !facet?.textRows?.length) return { ...none, matches: out };

    const matched = matchFreshText(text.query, facet.textRows.map(d => ({ _id: d._id, pos: Number(d.pos ?? 0), text: ownText(d), doc: d })));
    if (matched.length === 0) return { ...none, matches: out };
    const jobs = await embedJobsOwed(text.spaceId, text.type, matched.map(m => m._id));
    const rowOf = (m: typeof matched[number]): FreshTextRow => ({ _id: m._id, pos: m.pos, coverage: m.coverage, doc: m.doc });
    return {
      matches: out,
      owed: matched.filter(m => jobs.has(m._id)).map(rowOf),
      unowed: matched.filter(m => !jobs.has(m._id)).map(rowOf),
    };
  } catch (err) {
    log.debug(`Fresh-write scan skipped for ${peerText(collName)}: ${peerText(err)}`);
    return none;
  }
}

/** What {@link resolveFreshCandidates} needs of the recall: its embed cap and what is left of its budget. */
export interface FreshResolveOptions {
  /** The most owed candidates embedded; the best by coverage go first. Defaults to {@link RECALL_FRESH_EMBED_CAP}. */
  cap?: number;
  /** What is left of the recall's budget in ms. Absent: unbounded (a caller with no budget of its own). */
  remainingMs?: () => number;
  /** Below this much budget no embed starts (the recall's `MIN_SEARCH_DEADLINE_MS`). */
  floorMs?: number;
}

/**
 * Score the text branch's candidates of one type with a measured vector score (Q-980).
 *
 * - An owed candidate (its job is still there) is embedded from the job's own text (`unembedded-score.ts`), at most `cap` of them.
 * - An unowed candidate is re-read for a vector: the worker writes the vector and then deletes the job, so a candidate whose job ended
 *   after the scan may hold its vector by now, and is scored from it. One that still holds none is owed none and is left out.
 *
 * Each candidate is answered at most once. `failed` counts the owed candidates whose embed failed; they are left out, never scored with
 * a stand-in.
 */
export async function resolveFreshCandidates(
  spaceId: string,
  type: BrainEmbedRecordType,
  collName: string,
  candidates: Pick<FreshScan, 'owed' | 'unowed'>,
  queryVector: number[],
  opts: FreshResolveOptions = {},
): Promise<{ matches: FreshMatch[]; failed: number }> {
  const similarity = getEmbeddingConfig().similarity;
  const found = new Map<string, number>();
  if (candidates.unowed.length > 0) {
    const landed = await readRowsById<Record<string, unknown>>(collName, candidates.unowed.map(c => c._id), { embedding: 1 }, { filter: HOLDS_VECTOR });
    for (const d of landed) {
      const v = d['embedding'] as number[];
      if (v.length !== queryVector.length) continue;
      const score = atlasVectorScore(v, queryVector, similarity);
      if (score !== null) found.set(String(d['_id']), score);
    }
  }
  const owed = [...candidates.owed].sort((a, b) => b.coverage - a.coverage || b.pos - a.pos)
    .filter(c => !found.has(c._id)).slice(0, Math.max(0, opts.cap ?? RECALL_FRESH_EMBED_CAP));
  const cfg = getEmbeddingConfig();
  const { scored, failed } = await scoreUnembedded(spaceId, type, owed.map(c => c.doc), queryVector, {
    ttlMs: FRESH_WINDOW_MS, remainingMs: opts.remainingMs ?? (() => Number.POSITIVE_INFINITY), floorMs: opts.floorMs ?? 0,
  }, {
    buildTexts: buildEmbedTexts, embedDocument: (text) => embed(text, 'document'), prepared: (text) => prepareInput(text, 'document', cfg),
    model: cfg.model, endpoint: cfg.baseUrl ?? 'local', similarity,
  });
  for (const s of scored) if (!found.has(s._id)) found.set(s._id, s.score);
  return { matches: [...found].map(([_id, score]) => ({ _id, score })), failed };
}

/**
 * Add the records the vector index has not ingested yet to a recall's results, in place.
 *
 * ## Why this is here and not in `recall.ts`
 *
 * *"What has the index not caught up with"* is one question, and {@link matchFreshWrites} — the scan that
 * answers it — already lives in this file. The orchestration around it sat in `recall.ts` instead, which is
 * the largest file in the brain and the last place a reader looks for the fresh-write behaviour. The
 * god-file ratchet objected to it growing there, correctly.
 *
 * ## Best-effort in the strongest sense
 *
 * A failure here contributes nothing rather than taking the index results down with it: a search that
 * answers less is a worse outcome than a search that answers without the newest few seconds. That is why
 * the per-collection scan catches, and why this function has no failure mode of its own to report.
 *
 * ## It runs unconditionally since 5.0
 *
 * It was `includeFreshWrites`, opt-in, and the flag was removed. Measured: a plain recall answered nothing
 * for three seconds after a write, then found the record. The cost with 220 records inside the window is
 * 91–101 ms against 159–167 ms, and nothing at all on a quiet space — the time filter matches no documents
 * and no vector arithmetic runs. Owner: *"if checking the parameter takes >10ms remove the parameter and
 * just always do it."*
 *
 * @param hydrate the caller's loader, so a fresh hit comes back through the SAME projection the index
 *   results did. A caller must not be able to tell which channel found a record — the moment they can, this
 *   stops being "search harder" and becomes a second result type to handle.
 * @param collectionOf maps a knowledge type to its per-space collection suffix. Passed in rather than
 *   imported, so this module keeps its one question — *what has the index not caught up with* — and does
 *   not acquire an opinion about how a space names its collections.
 */
export async function addFreshWrites<T extends BrainEmbedRecordType, R extends { _id: string }>(
  spaceId: string,
  activeTypes: readonly T[],
  queryVector: number[],
  results: R[],
  collectionOf: (type: T) => string,
  hydrate: (spaceId: string, hits: { type: T; id: string; score: number }[]) => Promise<R[]>,
  /**
   * The recall's own predicate FOR ONE TYPE — see {@link matchFreshWrites}. Omitted means unfiltered.
   *
   * Per type rather than one for the whole scan, because the predicate is per type: a file recall's predicate carries
   * the clause that keeps the audit record of a deleted file out of the answer, and this scan reads straight from the
   * collection, so a shared predicate would have been the one channel that let it through.
   */
  predicateOf?: (type: T) => Record<string, unknown> | undefined,
  /**
   * The recall's query text and budget (Q-980). Given, the scan also looks at the records in the window with NO vector: those that
   * share words with the query and still hold an embed job (saved without waiting) are embedded, at most
   * {@link RECALL_FRESH_EMBED_CAP} per call, and ranked by that measured score. Absent, the scan is the vector branch alone.
   */
  text?: { query: string; remainingMs: () => number; floorMs: number },
): Promise<void> {
  const seen = new Set(results.map(r => r._id));
  const empty: FreshScan = { matches: [], owed: [], unowed: [] };
  const perType = await Promise.all(activeTypes.map(async type => ({
    type,
    scan: await scanFreshWrites(`${spaceId}_${collectionOf(type)}`, queryVector, Date.now(), predicateOf?.(type),
      text ? { query: text.query, spaceId, type } : undefined).catch(() => empty),
  })));
  const missing = new Map<string, { type: T; id: string; score: number }>();
  for (const { type, scan } of perType) {
    for (const m of scan.matches) if (!seen.has(m._id)) missing.set(m._id, { type, id: m._id, score: m.score });
  }

  // The text branch: the cap is per space recall, so the owed candidates of every type compete for it by coverage.
  const fromText = new Set<string>();
  if (text) {
    const unseen = (r: FreshTextRow) => !seen.has(r._id) && !missing.has(r._id);
    const embedded = new Set(perType.flatMap(({ scan }) => scan.owed.filter(unseen))
      .sort((a, b) => b.coverage - a.coverage || b.pos - a.pos).slice(0, RECALL_FRESH_EMBED_CAP).map(r => r._id));
    const resolved = await Promise.all(perType.map(async ({ type, scan }) => {
      const owed = scan.owed.filter(r => embedded.has(r._id));
      const unowed = scan.unowed.filter(unseen);
      if (owed.length === 0 && unowed.length === 0) return { type, matches: [], failed: 0 };
      return { type, ...await resolveFreshCandidates(spaceId, type, `${spaceId}_${collectionOf(type)}`, { owed, unowed }, queryVector,
        { remainingMs: text.remainingMs, floorMs: text.floorMs }).catch(() => ({ matches: [], failed: 0 })) };
    }));
    for (const { type, matches, failed } of resolved) {
      recallFreshUnembeddedEmbedFailedTotal.inc(failed);
      for (const m of matches) {
        if (seen.has(m._id) || missing.has(m._id)) continue;
        missing.set(m._id, { type, id: m._id, score: m.score });
        fromText.add(m._id);
      }
    }
  }
  if (missing.size === 0) return;

  const hydrated = await hydrate(spaceId, [...missing.values()]);
  results.push(...hydrated);
  recallFreshUnembeddedFoundTotal.inc(hydrated.filter(h => fromText.has(h._id)).length);
  /*
   * Counted, NOT reported as `degraded`. This search found MORE than the index could offer, which is the
   * opposite of degradation, and `ythril_recall_degraded_total` documents its own reason set as closed
   * precisely so it does not accumulate labels that mean unrelated things.
   *
   * What the count is worth is turning "the index lags" from an anecdote into a measurement: every
   * increment is a record a plain recall would have missed.
   */
  recallFreshWritesFoundTotal.inc(hydrated.length);
}
