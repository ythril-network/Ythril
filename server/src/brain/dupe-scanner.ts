/**
 * Background semantic-duplicate scanner + per-space action engine.
 *
 * A cron-scheduled sweep (off by default; enable via `config.dupeScanner`) walks
 * each space by `seq` and, for every near-duplicate pair, applies the space's
 * duplicate-action rules (`SpaceConfig.dupeRules`). It is deliberately
 * independent of the interactive insert-time check:
 *
 *   - It scans EVERY record, including those inserted with checkDuplicates off.
 *   - It re-scans edited records automatically (updates advance `seq`), and
 *     re-evaluates a pair whenever either record has changed since last seen.
 *   - It uses each record's STORED embedding (via findSimilar) — no re-embedding.
 *
 * Action rules (first match by descending minScore wins; no match ⇒ `flag`):
 *   - flag      → record a reviewable candidate (non-destructive).
 *   - automerge → entities only: losslessly merge (skip on a value conflict).
 *   - notify    → emit a `duplicate.detected` webhook (both records + score),
 *                 via subscriptions or a per-rule override URL.
 *
 * Cursor model: a per-(space, type) cursor in `ythril_dupe_scan_state` holds the
 * position already swept, the pair `(seq, _id)` (`brain/scan-cursor.ts`); each run scans the records after it in
 * bounded batches, capped at `maxPerRun` so the initial pass spreads over runs. A run that ends inside records
 * sharing a seq resumes there rather than skipping the rest of them.
 */

import { createHash } from 'node:crypto';
import { RECORD_COLLECTION as COLLECTION_SUFFIX } from '../config/types.js';
import { schedule, validate, type ScheduledTask } from 'node-cron';
import { col, asFilter, asUpdate, isVectorSearchAvailable } from '../db/mongo.js';
import { getConfig } from '../config/loader.js';
import { configuredSpaces } from '../spaces/space-lookup.js';
import { needsReindex } from '../spaces/_shared.js';
import { ssrfSafeFetch, STATUS_ONLY_MAX_BYTES } from '../util/ssrf.js';
import { log, outsideRequest } from '../util/log.js';
import { logInternalAudit } from '../audit/audit.js';
import { DUPLICATE_AUTOMERGE_OPERATION } from '../audit/middleware.js';
import {
  findSimilar,
  DEFAULT_DUPE_THRESHOLD,
  type RecallResult,
  type RecallKnowledgeType,
} from './recall.js';
import { mergeEntities, mergeRefusal } from './merge.js';
import { buildEmbedTextOrMarker } from './embed-record.js';
import { textIsStale } from './derived-text-on-write.js';
import { emitWebhookEvent } from '../webhooks/dispatcher.js';
import type { DupeCandidateDoc, DupeScanType, DupeActionRule } from '../config/types.js';
import { runExclusive } from '../util/single-flight.js';
import { readAfterPosition } from '../util/position-keyset.js';
import { readScanCursor, writeScanPosition, advanceScanPosition, noteScanHold, clearScanHold } from './scan-cursor.js';
import { summariseRecall } from './recall-shape.js';
import { armedSchedules } from '../util/armed-schedule.js';
import { cronArmingRefused } from '../util/cron-arming.js';
import { spaceCollection } from '../db/space-collection.js';
import { NotFoundError } from '../util/errors.js';
import { eachSpace } from '../util/housekeeping-walk.js';
import { declareStep } from '../util/housekeeping-signals.js';
import { seedsInRequest, seedsInWalk, seedSearchOutcome, type SeedRunner } from './scan-seed-runner.js';
import { CHOSEN_VERSION_ROWS } from './chosen-versions.js';
import { readStoredById } from '../db/read-by-id.js';

/**
 * The step the scan's failures are reported and counted under: one name, declared once so its counters start at 0. Exported because
 * the route's manual scan reports under it too (`scanSpacesInRequest`).
 */
export const SCAN_STEP = declareStep('Dupe scan');

const DEFAULT_SCHEDULE = '0 3 * * *';   // 03:00 daily
const DEFAULT_BATCH_SIZE = 200;
const DEFAULT_MAX_PER_RUN = 5000;
// Chrono joins the default sweep: logging the same event twice is one of the commonest ways a knowledge
// base grows redundant, and nothing else was looking for it. Override per instance with `dupeScanner.types`.
export const DEFAULT_TYPES: DupeScanType[] = ['fact', 'entity', 'chrono'];
const TOPK = 5;                          // similar records fetched per seed

// The record-to-collection map is imported: it was declared here and in four other modules, all five
// byte-identical, beside a sixth in `brain/ttl.ts` whose own comment said the mapping "was open-coded in
// five places". It had been extracted once and the copies came back.

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(Math.max(n, lo), hi);
}

/** Which of `ids` are fork rows (unchosen versions) of the record kind: one `_id` read of the collection, for the counterparts a seed found. */
async function unchosenVersionsAmong(spaceId: string, type: DupeScanType, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await readStoredById<{ forkOf?: unknown }>(spaceCollection(spaceId, COLLECTION_SUFFIX[type]), ids, { forkOf: 1 });
  return new Set([...rows].filter(([, row]) => typeof row.forkOf === 'string').map(([id]) => id));
}

/** Canonical, collision-resistant candidate key. Length-prefixing aId disambiguates
 *  ids that themselves contain the ':' separator. */
function pairKey(type: DupeScanType, aId: string, bId: string): string {
  return `${type}:${aId.length}:${aId}:${bId}`;
}

// ── Content fingerprint (sticky-dismissal support) ───────────────────────────

/** The exact text a record contributed to its embedding (`matchedText`), or '' if absent (older
 *  records / types that never stored it — a stable empty hash keeps such a pair sticky, the safe way). */
async function recordMatchedText(spaceId: string, type: DupeScanType, id: string): Promise<string> {
  const doc = await col<{ _id: string; matchedText?: string }>(`${spaceId}_${COLLECTION_SUFFIX[type]}`)
    .findOne(asFilter<{ _id: string }>({ _id: id }), { projection: { matchedText: 1 } }) as { matchedText?: string } | null;
  return doc?.matchedText ?? '';
}

/**
 * Is this record owed its embed job — does its stored `matchedText` differ from the text its builder gives now?
 *
 * ## What it prevents
 *
 * A write that changes a record's text (an update, a converge, an arrival) bumps its seq at once, but the stored text follows when the
 * queued job has run (a vector is stored only beside the text it was made from). A fingerprint taken from the stored text in that window
 * is the fingerprint of the OLD content, so a dismissed pair that took it as its new baseline could never be reopened by the job's
 * text write, which bumps no seq. The same predicate (`textIsStale`) is the one the worker's classifier, and so the backfill, asks.
 *
 * A record that is gone, has no text to build, or whose text cannot be built (a field of the wrong type), owes nothing here.
 */
async function owesItsJob(spaceId: string, type: DupeScanType, id: string): Promise<boolean> {
  const doc = await col<{ _id: string }>(`${spaceId}_${COLLECTION_SUFFIX[type]}`)
    .findOne(asFilter<{ _id: string }>({ _id: id }), { projection: { embedding: 0 } }) as Record<string, unknown> | null;
  if (!doc) return false;
  // Guarded: a record whose own field has the wrong type answers the marker, owes nothing here, and does not throw the scan.
  return textIsStale(doc, await buildEmbedTextOrMarker(spaceId, type, doc));
}

/**
 * Fingerprint of a pair's *content* — a hash of both records' embedded text. Invariant under a
 * re-embed / re-sync / index rebuild that rewrites a record with the SAME content (matchedText
 * unchanged); changes only when the text that drives similarity actually changes. This is what lets a
 * dismissed pair stay dismissed against noise yet resurface on a real edit. `aId < bId` is guaranteed
 * by the caller, so the input order is stable.
 */
export async function pairContentHash(spaceId: string, type: DupeScanType, aId: string, bId: string): Promise<string> {
  const [aText, bText] = await Promise.all([
    recordMatchedText(spaceId, type, aId),
    recordMatchedText(spaceId, type, bId),
  ]);
  return createHash('sha1').update(`${aText}\u0000${bText}`).digest('hex');
}

/**
 * Policy for an EXISTING dismissed pair the scanner has re-encountered. Pure (no DB) so it is
 * exhaustively unit-testable — the crux of "don't resurface on noise, do resurface on real change":
 *
 *   - seqs unchanged            → nothing happened          → 'keep'   (stay dismissed, no write)
 *   - no baseline hash (legacy) → pre-feature dismissal     → 'refresh' (stay dismissed, back-fill)
 *   - baseline hash matches     → seq bumped, same content  → 'refresh' (stay dismissed, update seqs)
 *   - baseline hash differs     → content materially changed → 'reopen'  (back onto the review list)
 */
export function decideDismissed(
  existing: Pick<DupeCandidateDoc, 'aSeq' | 'bSeq' | 'dismissedContentHash'>,
  aSeq: number, bSeq: number, currentHash: string,
): 'keep' | 'refresh' | 'reopen' {
  if (existing.aSeq === aSeq && existing.bSeq === bSeq) return 'keep';
  if (existing.dismissedContentHash === undefined) return 'refresh';
  if (existing.dismissedContentHash === currentHash) return 'refresh';
  return 'reopen';
}

// ── Cursor state: `brain/scan-cursor.ts` (a position is the pair `(seq, _id)`) ─────────────────────────────────

const cursorId = (spaceId: string, type: DupeScanType): string => `${spaceId}:${type}`;

// ── Rule evaluation + actions ────────────────────────────────────────────────

/** First matching rule by descending minScore, or null (⇒ flag). */
function pickRule(rules: DupeActionRule[] | undefined, type: DupeScanType, score: number): DupeActionRule | null {
  if (!rules || rules.length === 0) return null;
  const sorted = [...rules].sort((a, b) => b.minScore - a.minScore);
  for (const r of sorted) {
    if (score >= r.minScore && (!r.types || r.types.includes(type))) return r;
  }
  return null;
}

async function upsertCandidate(
  spaceId: string, type: DupeScanType, a: RecallResult, b: RecallResult,
  aSeq: number, bSeq: number, score: number,
  status: DupeCandidateDoc['status'], resolution?: DupeCandidateDoc['resolution'],
): Promise<void> {
  const _id = pairKey(type, a._id, b._id);
  const now = new Date().toISOString();
  await col<DupeCandidateDoc>(spaceCollection(spaceId, 'dupeCandidates')).updateOne(
    asFilter<DupeCandidateDoc>({ _id }),
    asUpdate<DupeCandidateDoc>({
      $setOnInsert: { spaceId, type, aId: a._id, bId: b._id, detectedAt: now },
      $set: {
        aSummary: summariseRecall(a), bSummary: summariseRecall(b),
        aSeq, bSeq, score, status, updatedAt: now,
        ...(resolution ? { resolution } : {}),
      },
    }),
    { upsert: true },
  );
}

/**
 * The audit row of a merge the scanner landed: the survivor is the entry, the absorbed entity's id is its change (`to: null`: it no longer exists,
 * and every peer deletes it too). Written only for a merge that landed, so a refused or conflicting pair leaves none.
 */
function auditAutoMerge(spaceId: string, survivorId: string, absorbedId: string, startedAt: number): void {
  logInternalAudit({
    method: 'SWEEP', path: 'internal:dupe-scanner', spaceId, operation: DUPLICATE_AUTOMERGE_OPERATION, entryId: survivorId, startedAt,
    changes: [{ field: 'absorbed', from: absorbedId, to: null }],
  });
}

/**
 * Attempt a lossless entity merge. Returns true only if it actually merged.
 *
 * Through `mergeEntities`, the sequence every merge door runs, with no resolutions: a plan with a property conflict
 * is not lossless, so it is left for review rather than resolved by a rule nobody chose.
 */
async function tryAutoMerge(spaceId: string, seed: RecallResult, match: RecallResult): Promise<boolean> {
  const pref = getConfig().spaces.find(s => s.id === spaceId)?.dupeMergeSurvivor ?? 'older';
  const seedOlder = (seed.seq ?? 0) <= (match.seq ?? 0);
  const olderId = seedOlder ? seed._id : match._id;
  const newerId = seedOlder ? match._id : seed._id;
  const survivorId = pref === 'newer' ? newerId : olderId;
  const absorbedId = pref === 'newer' ? olderId : newerId;

  const startedAt = Date.now();
  try {
    const outcome = await mergeEntities(spaceId, survivorId, absorbedId, [], { tokenLabel: 'dupe-scanner' });
    if (outcome.kind !== 'merged') return false;   // gone, or a property value conflict — not lossless
    auditAutoMerge(spaceId, survivorId, absorbedId, startedAt);
    log.info(`Auto-merged entity ${absorbedId} → ${survivorId} in '${spaceId}' (score ${(match.score ?? 0).toFixed(3)})`);
    return true;
  } catch (err) {
    /*
     * A REFUSAL is not a failure, and reporting it as one is how the strict ruling becomes silent inaction.
     *
     * A `strict` space refuses a merge whose survivor would violate its schema, and a hub over `MERGE_MAX_RELINKS`
     * is refused before anything is written: the duplicates stay, deliberately. Nobody is watching an automerge, so
     * the line has to say WHICH rule refused and WHICH records are still duplicated — `mergeRefusal`'s reason, the
     * one every merge door gives. ONE line per pair: the pair is recorded open with the seqs it was seen at, so the
     * next scan skips it until either record changes (`handlePair`), and it is not asked again until then.
     */
    const refusal = mergeRefusal(err);
    if (refusal) {
      log.warn(`Auto-merge REFUSED in '${spaceId}': '${absorbedId}' and '${survivorId}' remain as separate records — `
        + `${refusal.refusal.message} Resolve by hand, or change what the merge would have broken.`);
      return false;
    }
    log.warn(`Auto-merge failed in '${spaceId}': ${err}`);
    return false;
  }
}

/**
 * How long a notify sink gets to answer.
 *
 * Ten seconds because nothing waits on this: the duplicate has already been recorded, and the POST is a
 * courtesy. A sink that cannot acknowledge in ten seconds is a sink whose reply we do not need, and the
 * alternative — the previous behaviour — was an unbounded wait inside a scheduled sweep.
 */
const NOTIFY_TIMEOUT_MS = 10_000;
async function fireNotify(spaceId: string, type: DupeScanType, a: RecallResult, b: RecallResult, score: number, overrideUrl?: string): Promise<void> {
  const entry = { type, score, a, b };
  if (overrideUrl) {
    try {
      // allowPrivate stays false: this is a notification sink, not a model endpoint. The two look alike
      // — both are operator-configured URLs this server POSTs to — but only one of them is a place the
      // operator deliberately sends data to be processed. A notify URL is a place we send data ABOUT the
      // instance, so pointing it inward is the SSRF primitive itself, not a self-hosting arrangement.
      const resp = await ssrfSafeFetch(overrideUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event: 'duplicate.detected', spaceId, timestamp: new Date().toISOString(), ...entry }),
        // No timeout at all until now. `ssrfSafeFetch` guards WHERE the request may go, not how long it may
        // take — it passes `init` straight through — so a sink that accepted the connection and never
        // answered hung this await forever, inside a scheduled sweep, with no error to show for it.
        signal: AbortSignal.timeout(NOTIFY_TIMEOUT_MS),
      }, { maxBytes: STATUS_ONLY_MAX_BYTES });
      resp.body?.cancel?.();
    } catch (err) {
      log.warn(`Dupe notify (override URL) failed for '${spaceId}': ${err}`);
    }
  } else {
    emitWebhookEvent({ event: 'duplicate.detected', spaceId, entry });
  }
}

/**
 * Apply the space's rules to one detected pair, respecting the change-detection
 * lifecycle: an unchanged pair (same seqs as last time) is skipped so a
 * dismissed pair stays dismissed and notifications don't repeat; a changed pair
 * is re-evaluated (and re-opened).
 */
export async function handlePair(spaceId: string, type: DupeScanType, seed: RecallResult, match: RecallResult): Promise<void> {
  const [a, b] = seed._id < match._id ? [seed, match] : [match, seed];
  const aSeq = a.seq ?? 0;
  const bSeq = b.seq ?? 0;
  const _id = pairKey(type, a._id, b._id);

  const existing = await col<DupeCandidateDoc>(spaceCollection(spaceId, 'dupeCandidates')).findOne(asFilter<DupeCandidateDoc>({ _id }));
  if (existing) {
    if (existing.status === 'resolved' && existing.resolution === 'merged') return; // absorbed record gone
    if (existing.status === 'dismissed') {
      // A dismissed pair no longer re-opens on a bare seq bump — seq advances on ANY re-write (edit,
      // peer re-sync, re-embed, index rebuild), which used to resurface every dismissed pair after a
      // routine re-embed. It re-opens only when the pair's CONTENT materially changed; a re-write that
      // leaves the embedded text identical keeps it dismissed. (Manual re-rate is the other way back.)
      if (existing.aSeq === aSeq && existing.bSeq === bSeq) return;                  // untouched — no read
      // A record whose stored text is not its current text is owed its job: the hash below would be of the OLD content, and taking it as
      // the new baseline would stop the job's text write (no seq bump) from ever reopening the pair. Stay dismissed, change nothing, and
      // let the first scan after the job see the new text.
      if (await owesItsJob(spaceId, type, a._id) || await owesItsJob(spaceId, type, b._id)) return;
      const currentHash = await pairContentHash(spaceId, type, a._id, b._id);
      if (decideDismissed(existing, aSeq, bSeq, currentHash) !== 'reopen') {
        // Content unchanged (or a legacy baseline): stay dismissed, but advance the baseline + seqs so
        // we don't recompute the hash on every subsequent scan.
        await col<DupeCandidateDoc>(spaceCollection(spaceId, 'dupeCandidates')).updateOne(
          asFilter<DupeCandidateDoc>({ _id }),
          asUpdate<DupeCandidateDoc>({ $set: { aSeq, bSeq, dismissedContentHash: currentHash, updatedAt: new Date().toISOString() } }),
        );
        return;
      }
      // else: content changed → fall through to normal evaluation, which re-opens the pair.
    } else if (existing.aSeq === aSeq && existing.bSeq === bSeq) {
      return;                                                                       // open + unchanged
    }
  }

  const rule = pickRule(getConfig().spaces.find(s => s.id === spaceId)?.dupeRules, type, match.score ?? 0);
  const action = rule?.action ?? 'flag';
  const score = match.score ?? 0;

  if (action === 'automerge' && type === 'entity') {
    if (await tryAutoMerge(spaceId, seed, match)) {
      await upsertCandidate(spaceId, type, a, b, aSeq, bSeq, score, 'resolved', 'merged');
      return;
    }
    // value conflict or error — fall back to a reviewable candidate
    await upsertCandidate(spaceId, type, a, b, aSeq, bSeq, score, 'open');
    return;
  }

  if (action === 'notify') {
    await upsertCandidate(spaceId, type, a, b, aSeq, bSeq, score, 'open', 'notified');
    await fireNotify(spaceId, type, a, b, score, rule?.webhookUrl);
    return;
  }

  await upsertCandidate(spaceId, type, a, b, aSeq, bSeq, score, 'open');
}

/**
 * Find and rule-process the near-duplicates of one record. Returns the pair count.
 *
 * THROWS for anything but the expected skip: a record with no stored vector yet, or merged away, is `findSimilar`'s
 * `NotFoundError` and is not a failure. Everything else (a read that fails, a write that fails, a TIMEOUT) belongs to the caller,
 * which isolates a seed from its neighbours and ends the space on a timeout (`scan-seed-runner.ts`). This used to be an empty
 * `catch`, which read a hung space's timeout as one record's trouble and paid a bound for every record in it.
 *
 * `indexNotReady` says the answer came from an index still being built over records it should serve (`seedSearchOutcome` of
 * `findSimilar`'s `degraded` is `hold`, `Q-326`): the record's duplicates were not all looked for, so the caller must not
 * mark it scanned. An index that will not serve (`index_unavailable`) is not this: waiting does not help, the scan moves
 * on, and recall warns about the index (throttled, once per collection per ten minutes).
 */
async function evalOneRecord(spaceId: string, type: DupeScanType, recordId: string, threshold: number):
  Promise<{ pairs: number; indexNotReady: boolean }> {
  let n = 0;
  let indexNotReady = false;
  try {
    const { source, results, degraded } = await findSimilar(spaceId, recordId, type as RecallKnowledgeType, TOPK, [type as RecallKnowledgeType], threshold);
    indexNotReady = seedSearchOutcome(degraded) === 'hold';
    // A fork is an unchosen version of a record, not a duplicate of it, and automerge would absorb it with nobody having chosen (Q-624): never a counterpart.
    const unchosen = await unchosenVersionsAmong(spaceId, type, results.filter(m => m.type === type).map(m => m._id));
    for (const match of results) {
      if (match.type !== type || unchosen.has(match._id)) continue;
      await handlePair(spaceId, type, source, match);
      n++;
    }
  } catch (err) {
    if (!(err instanceof NotFoundError)) throw err;
  }
  return { pairs: n, indexNotReady };
}

/** Effective detection threshold for a space: the scanner floor, lowered to the
 *  lowest rule minScore so a rule can fire at its own threshold. */
function effectiveThreshold(spaceId: string): number {
  const cfg = getConfig();
  const dc = cfg.dupeScanner ?? {};
  const base = typeof dc.threshold === 'number' ? clamp(dc.threshold, 0, 1) : DEFAULT_DUPE_THRESHOLD;
  const rules = cfg.spaces.find(s => s.id === spaceId)?.dupeRules ?? [];
  return rules.length > 0 ? Math.min(base, ...rules.map(r => clamp(r.minScore, 0, 1))) : base;
}

/**
 * Real-time hook: evaluate a single freshly-written record against the space's
 * duplicate rules — only when `dupeRulesOnInsert` is enabled. Fire-and-forget
 * safe (never throws). The scheduled scan covers everything else.
 */
export async function evaluateRecordForDuplicates(spaceId: string, type: DupeScanType, recordId: string): Promise<void> {
  const cfg = getConfig();
  const space = cfg.spaces.find(s => s.id === spaceId);
  if (!space || !space.dupeRulesOnInsert) return;
  if (!isVectorSearchAvailable() || needsReindex(spaceId)) return;
  try {
    await evalOneRecord(spaceId, type, recordId, effectiveThreshold(spaceId));
  } catch { /* never let insert-time evaluation surface an error */ }
}

// ── Sweep ────────────────────────────────────────────────────────────────────

export interface DupeScanResult {
  scanned: number;
  pairs: number;
  /** The types whose neighbour search ran over an index that was not ready, so their position was kept for the next run (`Q-326`, `Q-697`). Empty when nothing held. */
  indexHeld: Array<{ type: DupeScanType }>;
}

/**
 * Sweep one space for duplicate pairs, for a REQUEST (`POST /api/duplicates/scan`): incremental by default (resumes from the
 * per-type cursor); pass `reset: true` for an on-demand full re-scan. No walk is above a request, so a seed's failure is reported
 * here and the scan goes on. The scheduled sweep runs {@link scanOneSpace} inside a walk instead.
 */
export function scanSpace(spaceId: string, opts?: { reset?: boolean }): Promise<DupeScanResult> {
  return scanOneSpace(spaceId, opts, seedsInRequest(SCAN_STEP, spaceId));
}

async function scanOneSpace(spaceId: string, opts: { reset?: boolean } | undefined, runSeeds: SeedRunner): Promise<DupeScanResult> {
  const cfg = getConfig();
  const dc = cfg.dupeScanner ?? {};
  const space = cfg.spaces.find(s => s.id === spaceId);
  if (!space) return { scanned: 0, pairs: 0, indexHeld: [] };
  if (!isVectorSearchAvailable() || needsReindex(spaceId)) return { scanned: 0, pairs: 0, indexHeld: [] };

  const threshold = effectiveThreshold(spaceId);
  const batchSize = clamp(dc.batchSize ?? DEFAULT_BATCH_SIZE, 1, 1000);
  const maxPerRun = clamp(dc.maxPerRun ?? DEFAULT_MAX_PER_RUN, 1, 1_000_000);
  const types = (dc.types && dc.types.length > 0 ? dc.types : DEFAULT_TYPES);

  let scanned = 0;
  let pairs = 0;
  const indexHeld: DupeScanResult['indexHeld'] = [];

  for (const type of types) {
    if (scanned >= maxPerRun) break;
    if (opts?.reset) await writeScanPosition(cursorId(spaceId, type), { spaceId, type }, null);
    const { start, carriesHold } = await readScanCursor(cursorId(spaceId, type));
    let cursor = opts?.reset ? { pos: 0 } : start;
    let heldThisType = false;

    while (scanned < maxPerRun) {
      const take = Math.min(batchSize, maxPerRun - scanned);
      // The collection is the space's own, so no `spaceId` in the filter: the keyset index leads with `pos`, and a filter on a
      // constant field would stop it covering the read. Ties at the cursor's position are read by `_id` (`util/position-keyset.ts`), and a
      // space that owes its positions throws `PositionsBuilding` here: the walk reads it as "not ready, skipped this tick".
      // Never a fork row as a seed: an unchosen version is not a duplicate candidate (Q-624, `CHOSEN_VERSION_ROWS`).
      const read = await readAfterPosition<{ _id: string }>(spaceId, COLLECTION_SUFFIX[type], cursor,
        { limit: take, projection: { _id: 1 }, extra: CHOSEN_VERSION_ROWS });
      const batch = read.rows.map(r => ({ _id: r.row._id, pos: r.pos }));
      if (batch.length === 0) break;

      /*
       * Set when a seed's answer came from an index still being built (`index_not_ready`, `Q-326`, vet A-S8). The position is
       * one keyset cursor per type, not a mark per record, so the record cannot be held back alone: the type ENDS for this run
       * without writing its position, as a timeout ends it, and the next run reads the same records once the index serves.
       * Every seed after it in the batch is skipped, not counted: it would meet the same index.
       */
      let held = false;
      await runSeeds(batch, async (rec) => {
        if (held) return;
        // The cursor moves past a seed that FAILED too: one record that fails every night would otherwise hold it for ever.
        // (A timeout that ends the space skips the `setCursor` below, so nothing past it is claimed as scanned.)
        try {
          const one = await evalOneRecord(spaceId, type, rec._id, threshold);
          pairs += one.pairs;
          held = one.indexNotReady;
        } finally {
          cursor = advanceScanPosition(cursor, rec);
          scanned++;
        }
      }, type);
      if (held) {
        // The hold's clock, count and line (`noteScanHold`); the position is NOT written, and the clock survives the next position write.
        heldThisType = true;
        indexHeld.push({ type });
        await noteScanHold(cursorId(spaceId, type), { scanner: 'dupe', spaceId, type, now: Date.now() });
        break;
      }
      await writeScanPosition(cursorId(spaceId, type), { spaceId, type }, cursor);
    }
    // The pass ended WITHOUT a hold (an empty batch included): a clock an earlier run started is over. Once per type, and only for a row that
    // carried one, so a healthy instance writes nothing here.
    if (!heldThisType && carriesHold) await clearScanHold(cursorId(spaceId, type));
  }

  return { scanned, pairs, indexHeld };
}

/**
 * Scan every space once, incrementally. Used by the scheduled sweep.
 *
 * A walk (`eachSpace`, `util/housekeeping-walk.ts`): a space whose read fails is reported once and the next is still scanned, and
 * every DATABASE operation inside a space ends at the housekeeping bound, so a hung space costs one bound and not the night. The
 * bound is on the database only: a notify POST is not a database operation and has its own timeout (`NOTIFY_TIMEOUT_MS`). (This
 * scanner asks no model: it ranks by the stored vectors. The contradiction scanner's judge calls are the named exemption.)
 */
export async function runDupeScanAllSpaces(): Promise<void> {
  await eachSpace(SCAN_STEP, configuredSpaces(), async (s) => {
    const r = await scanOneSpace(s.id, undefined, seedsInWalk);
    if (r.scanned > 0) log.info(`Dupe scan '${s.id}': scanned ${r.scanned}, pairs ${r.pairs}`);
  });
}

// ── Scheduler (node-cron, mirrors backup-scheduler) ──────────────────────────

let _task: ScheduledTask | null = null;
/** See `util/armed-schedule.ts`: re-arming an unchanged expression resets the task's phase. */
const _armed = armedSchedules('duplicate scanner');
const ARMED = 'the one task';

export function startDupeScanner(): void {
  if (cronArmingRefused('the duplicate scanner')) return;   // the process is ending (`util/cron-arming.ts`)
  const dc = getConfig().dupeScanner;
  const cron = dc?.enabled ? (dc.schedule ?? DEFAULT_SCHEDULE) : null;
  if (cron !== null && _task && _armed.isArmed(ARMED, cron)) return;   // already running on exactly this expression
  stopDupeScanner();
  if (cron === null) return;
  if (!validate(cron)) {
    log.warn(`Invalid dupeScanner.schedule '${cron}' — duplicate scanner not started`);
    return;
  }
  // `outsideRequest`: a reload request re-arms this task, and a tick must not run (and log) under that request's id.
  _task = schedule(cron, () => outsideRequest(() => {
    void runExclusive('Dupe scan', () => runDupeScanAllSpaces());
  }));
  _armed.note(ARMED, cron);
  log.info(`Duplicate scanner scheduled (${cron})`);
}

export function stopDupeScanner(): void {
  _armed.forget();
  _task?.stop();
  _task = null;
}
