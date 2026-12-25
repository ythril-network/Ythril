/**
 * The duplicate queue's acts (Q-1041): list, dismiss, reopen, merge and scan. The REST router (`api/duplicates.ts`) and the MCP tools
 * translate them; every parameter, refusal and right is decided here (`review-answer.ts`).
 *
 * Lists the near-duplicate pairs found by the background scanner (`brain/dupe-scanner.ts`), lets a reviewer dismiss them, merge an entity
 * pair, and trigger an on-demand re-scan. These acts take no space in their path: they walk every space the token can reach, and every walk
 * names its area and rung at the call, because a default rung is how the merge came to walk at `read` (`Q-304`). A merge also deletes a
 * knowledge record, so it is found only where the token holds `knowledge: write` too (`findWhereTokenMayActOn`).
 */
import { z } from 'zod';
import { col, asFilter, asUpdate } from '../db/mongo.js';
import { spacesWhereTokenMay } from '../auth/reachable-spaces.js';
import { findWhereTokenMay, findWhereTokenMayActOn } from '../auth/find-where-token-may.js';
import { readStoredById } from '../db/read-by-id.js';
import { getConfig } from '../config/loader.js';
import { configuredSpaces } from '../spaces/space-lookup.js';
import { scanSpace, pairContentHash, SCAN_STEP } from '../brain/dupe-scanner.js';
import { scanSpacesInRequest } from '../brain/scan-spaces-in-request.js';
import { mergeEntities, mergeRefusal } from '../brain/merge.js';
import { nliConfigured } from '../brain/nli-client.js';
import type { DupeCandidateDoc, ContradictionCandidateDoc } from '../config/types.js';
import { spaceCollection } from '../db/space-collection.js';
import { pageMemberList, resolveListPaging } from '../brain/list-page.js';
import { defaultBudgetChars } from '../brain/result-budget.js';
import { notFoundSentence } from '../util/errors.js';
import { type ReviewCaller, type ReviewAnswer, MAX_REVIEW_ID_LENGTH, writerOf, HTTP, REVIEW_LIST_DEFAULT_LIMIT, REVIEW_LIST_MAX_LIMIT, REVIEW_LIST_MAX_SKIP, REVIEW_LIST_CEILING, withSkipCap, mayReadAreaOf } from './review-answer.js';
import { refusalOfParse } from '../util/log.js';
import { unreachableSpaceAnswer } from './conflict-acts.js';

/** The door's not-found sentences: an unknown id and an id the token may not act on answer alike. */
const NOT_FOUND = 'Duplicate candidate not found';
const NOT_DISMISSED = 'Dismissed duplicate candidate not found';

/**
 * The canonical key both candidate collections use for a pair: the two ids, lower first.
 *
 * `{space}_dupe_candidates` keys rows `${type}:${aId}:${bId}` and `{space}_contradiction_candidates` keys them `${aId}:${bId}`, both with
 * `aId < bId` already enforced by the scanners. Deriving the key here rather than trusting field order means a pair found in either order
 * joins the same way — and a row written before that ordering was enforced still joins.
 */
function pairKey(c: Pick<DupeCandidateDoc, 'aId' | 'bId'>): string {
  return c.aId < c.bId ? `${c.aId}:${c.bId}` : `${c.bId}:${c.aId}`;
}

/**
 * For one space's duplicate pairs, what is known about each pair being a CONTRADICTION.
 *
 * The two lists have always held this between them and never been joined: a pair can sit in `open` on both, and only the duplicates list
 * is what a nightly merge pass reads. So a reversal of opinion arrives labelled as redundancy, and merging it destroys the fact that
 * someone changed their mind — the most valuable thing a fact store holds.
 *
 * One batched `$in` per space, not a query per pair. **When nothing has judged the pair, that is reported rather than omitted**: the caller
 * must be able to tell "checked, they do not disagree" from "nobody has looked".
 */
async function contradictionSignalsFor(
  spaceId: string,
  pairs: DupeCandidateDoc[],
): Promise<Map<string, ContradictionSignal>> {
  const out = new Map<string, ContradictionSignal>();
  if (pairs.length === 0) return out;

  // Without a judge there is no NLI pass at all, so a clean contradiction list says nothing about semantics — only that no structured
  // field conflicted. Say so instead of implying agreement.
  if (!nliConfigured()) {
    for (const p of pairs) out.set(pairKey(p), { checked: false, reason: 'no-judge-configured' });
    return out;
  }

  const keys = [...new Set(pairs.map(pairKey))];
  const byKey = await readStoredById<ContradictionCandidateDoc>(
    spaceCollection(spaceId, 'contradictionCandidates'), keys, { basis: 1, confidence: 1, status: 1 });

  // "The collection is empty" is not "these pairs are clean" — an unscanned space and a clean space look identical from a per-pair
  // lookup, and only one of them licenses a merge.
  const everScanned = await col(spaceCollection(spaceId, 'contradictionCandidates')).estimatedDocumentCount() > 0;

  for (const p of pairs) {
    const key = pairKey(p);
    const hit = byKey.get(key);
    if (hit) {
      out.set(key, {
        checked: true, found: true,
        basis: hit.basis, confidence: hit.confidence, status: hit.status, id: hit._id,
      });
    } else {
      out.set(key, everScanned ? { checked: true, found: false } : { checked: false, reason: 'never-scanned' });
    }
  }
  return out;
}

/**
 * Negation tokens, for the lexical asymmetry cue.
 *
 * Deliberately short and English-only. This is not a semantic analyser and must not grow into one that looks like a judgement: it answers
 * "does one side say a not-word the other does not?", which is a reason to READ the pair, never a verdict on it.
 */
const NEGATION_TOKENS = [
  'not', 'never', 'no', 'none', 'cannot', "can't", 'cant', "won't", 'wont', "don't", 'dont',
  "doesn't", 'doesnt', "didn't", 'didnt', "shouldn't", 'shouldnt', "isn't", 'isnt', "aren't", 'arent',
  'without', 'avoid', 'stop', 'refuse', 'reject', 'neither', 'nor',
];

/** The negation tokens present in a summary, as a set. */
function negationsIn(text: string): Set<string> {
  const words = new Set(text.toLowerCase().split(/[^a-z']+/).filter(Boolean));
  return new Set(NEGATION_TOKENS.filter(t => words.has(t)));
}

/**
 * Does exactly one side of the pair carry negation the other lacks?
 *
 * Their own example is the case: *"ship the rough version today"* vs *"take the extra days and **never** ship a rough version"* — 0.97
 * similar, opposite meaning, and no structured property in conflict. A lexical asymmetry is the cheapest thing that separates those two
 * from ordinary redundancy.
 *
 * **What it is not:** semantic. Two records can disagree with no negation word at all ("approved" vs "rejected"), and two can share a
 * negation and agree completely. So this is reported as a cue with a name that says what it measured, absent when false so it cannot read
 * as a per-pair verdict, and documented as "a reason to look".
 */
function negationAsymmetry(a: string, b: string): boolean {
  const na = negationsIn(a);
  const nb = negationsIn(b);
  if (na.size === 0 && nb.size === 0) return false;
  // Asymmetry, not mere presence: both sides negating is not a signal.
  return (na.size === 0) !== (nb.size === 0);
}

/**
 * Exported for the standalone test only.
 *
 * The cue is a pure function of two strings and is the one part of this file worth testing directly — the rest needs a database. Named
 * `…ForTest` rather than exporting the internal, so nothing outside imports it by accident and starts depending on a heuristic as if it
 * were an API.
 */
export const negationAsymmetryForTest = negationAsymmetry;

/**
 * How the contradiction question was answered for this pair — never a bare absence.
 *
 * `not-checked` and `none-found` are different facts and the caller cannot act on the first as if it were the second: an unconfigured
 * optional endpoint looks identical to "checked, nothing found" from outside.
 */
type ContradictionSignal =
  | { checked: false; reason: 'no-judge-configured' | 'never-scanned' }
  | { checked: true; found: false }
  | { checked: true; found: true; basis: 'structured-field' | 'nli'; confidence: number; status: string; id: string };

/**
 * A candidate as listed. Its summaries are the two records' text, KNOWLEDGE content, so they are shown only to a token that may read
 * knowledge in the candidate's space (M5): the queue itself is read at `dataQuality`. The negation cue is computed from the summaries, so
 * it is shown with them: a cue shown alone tells a reader whether the text holds a negation word.
 */
function toRecord(c: DupeCandidateDoc, showContent: boolean, contradiction?: ContradictionSignal) {
  return {
    id: c._id,
    spaceId: c.spaceId,
    type: c.type,
    aId: c.aId,
    ...(showContent ? { aSummary: c.aSummary } : {}),
    bId: c.bId,
    ...(showContent ? { bSummary: c.bSummary } : {}),
    score: c.score,
    status: c.status,
    ...(c.resolution ? { resolution: c.resolution } : {}),
    // A cue, not a verdict — absent when false so it cannot be read as a judgement on every pair.
    ...(showContent && negationAsymmetry(c.aSummary, c.bSummary) ? { negationAsymmetry: true } : {}),
    ...(contradiction ? { contradiction } : {}),
    detectedAt: c.detectedAt,
    updatedAt: c.updatedAt,
  };
}

/** `GET /api/duplicates`'s parameters. `limit` and `skip` are integers in range, which a tool states; the act reads the value a door sends (`ListDuplicatesInput`). */
export const ListDuplicatesParams = z.object({
  status: z.unknown().optional(),
  space: z.string().max(MAX_REVIEW_ID_LENGTH).optional(),
  limit: z.number().int().min(1).max(REVIEW_LIST_MAX_LIMIT).optional(),
  skip: z.number().int().min(0).max(REVIEW_LIST_MAX_SKIP).optional(),
});

/** What the list act is given: `limit` and `skip` as a door has them (a number, or a query string's text), which the act reads. */
export type ListDuplicatesInput = Omit<z.input<typeof ListDuplicatesParams>, 'limit' | 'skip'> & { limit?: unknown; skip?: unknown };

/** The candidate pairs of every space the token may read the queue of, or of the one it names (`403` when it may not read that one, M4). */
export async function listDuplicatesAct(caller: ReviewCaller, params: ListDuplicatesInput): Promise<ReviewAnswer> {
  // `limit` and `skip` arrive as sent: read by the one list rule (the sentence a caller has always read, a `limit` over the largest page held
  // to it), and then held to the schema's bounds, which are the ones a tool declares.
  const pageOptions = { defaultLimit: REVIEW_LIST_DEFAULT_LIMIT, maxLimit: REVIEW_LIST_MAX_LIMIT, budgetChars: defaultBudgetChars('rest') };
  const paging = resolveListPaging({ limit: params.limit, skip: params.skip }, pageOptions);
  if (!paging.ok) return { status: HTTP.BAD_REQUEST, body: { error: paging.error } };
  const parsed = ListDuplicatesParams.safeParse({ ...params, limit: paging.limit, skip: paging.skip });
  if (!parsed.success) return { status: HTTP.BAD_REQUEST, body: refusalOfParse(parsed.error) };
  const statusRaw = parsed.data.status;
  const status = statusRaw === 'dismissed' || statusRaw === 'all' ? statusRaw : 'open';
  const spaceFilter = parsed.data.space || undefined;
  const reachable = spacesWhereTokenMay(caller.rights, 'dataQuality', 'read');
  if (spaceFilter && !reachable.includes(spaceFilter)) return unreachableSpaceAnswer(spaceFilter);
  const spaces = spaceFilter ? [spaceFilter] : reachable;

  // Served by the {status, score, detectedAt} index: `status` is the leading equality field and the sort by (score desc, detectedAt desc)
  // follows it. The redundant `spaceId` equality is a harmless residual (the collection is already per-space).
  const q = (spaceId: string) => (status === 'all' ? { spaceId } : { spaceId, status });
  const coll = (spaceId: string) => col<DupeCandidateDoc>(spaceCollection(spaceId, 'dupeCandidates'));
  // Q-127: a page, never a list stopped at 500 with nothing saying so. Whole rows, `total`, `truncated`, `nextSkip`, through the one list
  // rule; a many-space merge is bounded by its ceiling, refused past it.
  const page = await pageMemberList<DupeCandidateDoc>({
    members: spaces,
    readMember: async (spaceId, limit, skip) => await coll(spaceId).find(asFilter<DupeCandidateDoc>(q(spaceId)))
      .sort({ score: -1, detectedAt: -1 }).skip(skip).limit(limit).toArray() as DupeCandidateDoc[],
    countMember: spaceId => coll(spaceId).countDocuments(asFilter<DupeCandidateDoc>(q(spaceId))),
    compare: (a, b) => (b.score - a.score) || b.detectedAt.localeCompare(a.detectedAt) || a._id.localeCompare(b._id),
    req: { limit: parsed.data.limit, skip: parsed.data.skip },
    page: pageOptions,
    ceiling: REVIEW_LIST_CEILING,
  });
  if (!page.ok) return { status: HTTP.BAD_REQUEST, body: { error: page.error } };
  /** Per space, the contradiction signal for each pair on THIS page — see `contradictionSignalsFor`. */
  const signals = new Map<string, Map<string, ContradictionSignal>>();
  for (const spaceId of new Set(page.rows.map(r => r.spaceId))) {
    signals.set(spaceId, await contradictionSignalsFor(spaceId, page.rows.filter(r => r.spaceId === spaceId)));
  }
  const mayRead = mayReadAreaOf(caller, 'knowledge');
  return { status: HTTP.OK, body: { duplicates: page.rows.map(c => toRecord(c, mayRead(c.spaceId), signals.get(c.spaceId)?.get(pairKey(c)))), ...withSkipCap(page.fields) } };
}

/** The parameters of dismiss, reopen and merge: the candidate's id. */
export const DuplicateIdParams = z.object({ id: z.string().min(1).max(MAX_REVIEW_ID_LENGTH) });

/**
 * Dismiss: mark a candidate pair reviewed, not a duplicate. Captures the pair's content fingerprint so a later re-embed, re-sync or index
 * rebuild (which bump seq without changing content) will NOT resurface it — but a real content edit will.
 */
export async function dismissDuplicateAct(caller: ReviewCaller, params: z.input<typeof DuplicateIdParams>): Promise<ReviewAnswer> {
  const parsed = DuplicateIdParams.safeParse(params);
  if (!parsed.success) return { status: HTTP.NOT_FOUND, body: { error: NOT_FOUND } };
  const { id } = parsed.data;
  const found = await findWhereTokenMay<DupeCandidateDoc>(caller.rights, 'dataQuality', 'write', 'dupeCandidates', id);
  if (!found) return { status: HTTP.NOT_FOUND, body: { error: NOT_FOUND } };
  const { doc, spaceId } = found;
  const dismissedContentHash = await pairContentHash(spaceId, doc.type, doc.aId, doc.bId);
  await col<DupeCandidateDoc>(spaceCollection(spaceId, 'dupeCandidates')).updateOne(
    asFilter<DupeCandidateDoc>({ _id: id }),
    asUpdate<DupeCandidateDoc>({ $set: { status: 'dismissed', dismissedContentHash, updatedAt: new Date().toISOString() } }),
  );
  if (doc.status !== 'dismissed') caller.onActed?.(spaceId);
  return { status: HTTP.OK, body: { status: 'dismissed' } };
}

/**
 * Reopen: re-rate a dismissed pair back onto the open review list. Dismissal is sticky, so bringing a pair back is a deliberate action. Only
 * matches a pair that is currently `dismissed` — reopening a resolved or already-open pair is a `404`.
 */
export async function reopenDuplicateAct(caller: ReviewCaller, params: z.input<typeof DuplicateIdParams>): Promise<ReviewAnswer> {
  const parsed = DuplicateIdParams.safeParse(params);
  if (!parsed.success) return { status: HTTP.NOT_FOUND, body: { error: NOT_DISMISSED } };
  for (const spaceId of spacesWhereTokenMay(caller.rights, 'dataQuality', 'write')) {
    const r = await col<DupeCandidateDoc>(spaceCollection(spaceId, 'dupeCandidates')).updateOne(
      asFilter<DupeCandidateDoc>({ _id: parsed.data.id, status: 'dismissed' }),
      asUpdate<DupeCandidateDoc>({ $set: { status: 'open', updatedAt: new Date().toISOString() } }),
    );
    if (r.matchedCount > 0) {
      caller.onActed?.(spaceId);
      return { status: HTTP.OK, body: { status: 'open' } };
    }
  }
  return { status: HTTP.NOT_FOUND, body: { error: NOT_DISMISSED } };
}

/**
 * Merge an entity candidate pair (lossless). Survivor = the older record (lower seq), or the space's `dupeMergeSurvivor` policy. A pair with
 * a property-value conflict is `409` with the merge plan.
 *
 * Governed like every merge (Q-304): the candidate is found only where the token holds `dataQuality: write` AND `knowledge: write` (a merge
 * deletes a knowledge record, as the REST entity merge and MCP `graph_merge` do). A candidate the token may not merge answers `404`, as
 * dismiss and reopen do, so the refusal does not tell the caller the candidate exists. A merge refusal answers as on every door; anything
 * else is thrown (a store failure is a `503` at the door's failure answer).
 */
export async function mergeDuplicateAct(caller: ReviewCaller, params: z.input<typeof DuplicateIdParams>): Promise<ReviewAnswer> {
  const parsed = DuplicateIdParams.safeParse(params);
  if (!parsed.success) return { status: HTTP.NOT_FOUND, body: { error: NOT_FOUND } };
  const found = await findWhereTokenMayActOn<DupeCandidateDoc>(caller.rights, 'dataQuality', 'write', 'knowledge', 'write', 'dupeCandidates', parsed.data.id);
  if (!found) return { status: HTTP.NOT_FOUND, body: { error: NOT_FOUND } };
  const { doc, spaceId } = found;
  if (doc.type !== 'entity') return { status: HTTP.BAD_REQUEST, body: { error: 'Merge is only supported for entity candidates' } };

  const pref = getConfig().spaces.find(s => s.id === spaceId)?.dupeMergeSurvivor ?? 'older';
  const olderId = doc.aSeq <= doc.bSeq ? doc.aId : doc.bId;
  const newerId = doc.aSeq <= doc.bSeq ? doc.bId : doc.aId;
  const survivorId = pref === 'newer' ? newerId : olderId;
  const absorbedId = pref === 'newer' ? olderId : newerId;

  try {
    // The one merge sequence every door runs (`mergeEntities`); a refusal answers as it does on every door.
    const outcome = await mergeEntities(spaceId, survivorId, absorbedId, [], writerOf(caller));
    if (outcome.kind === 'not-found') return { status: outcome.status, body: { error: outcome.error } };
    if (outcome.kind !== 'merged') {
      return { status: HTTP.CONFLICT, body: { error: 'Property value conflict — resolve manually', ...(outcome.kind === 'unresolved' ? { plan: outcome.plan } : {}) } };
    }
    caller.onActed?.(spaceId);
    await col<DupeCandidateDoc>(spaceCollection(spaceId, 'dupeCandidates')).updateOne(
      asFilter<DupeCandidateDoc>({ _id: doc._id }),
      asUpdate<DupeCandidateDoc>({ $set: { status: 'resolved', resolution: 'merged', updatedAt: new Date().toISOString() } }),
    );
    return { status: HTTP.OK, body: { status: 'merged', survivorId: outcome.entity._id } };
  } catch (err) {
    const refusal = mergeRefusal(err);
    if (refusal) return { status: refusal.status, body: refusal.body };
    throw err;
  }
}

/** `POST /api/duplicates/scan`'s parameters: the one space to scan, else every space the token may write the queue of. */
export const ScanDuplicatesParams = z.object({ space: z.string().max(MAX_REVIEW_ID_LENGTH).optional() });

/**
 * Trigger an on-demand full re-scan. Intersected with the spaces the token may write the queue of BEFORE anything runs: a scan runs the
 * space's `dupeRules`, whose automerge and notify a token must not trigger on spaces it cannot reach. A space that fails is named in
 * `failedSpaces` and the rest are still scanned; a store that is not answering ends the request (thrown).
 */
export async function scanDuplicatesAct(caller: ReviewCaller, params: z.input<typeof ScanDuplicatesParams>): Promise<ReviewAnswer> {
  const parsed = ScanDuplicatesParams.safeParse(params);
  if (!parsed.success) return { status: HTTP.BAD_REQUEST, body: refusalOfParse(parsed.error) };
  const spaceFilter = parsed.data.space || undefined;
  const allowed = new Set(spacesWhereTokenMay(caller.rights, 'dataQuality', 'write'));
  const targets = configuredSpaces()
    .filter(s => allowed.has(s.id) && (!spaceFilter || s.id === spaceFilter))
    .map(s => s.id);
  if (spaceFilter && targets.length === 0) return { status: HTTP.NOT_FOUND, body: { error: notFoundSentence('Space', spaceFilter, { after: ' or not accessible' }) } };
  const { results, failedSpaces } = await scanSpacesInRequest(SCAN_STEP, targets, (spaceId) => scanSpace(spaceId, { reset: true }));
  const scanned = results.reduce((n, r) => n + r.scanned, 0);
  const pairs = results.reduce((n, r) => n + r.pairs, 0);
  // The types whose neighbour search ran over an index that was not ready, in the spaces the scan covered: `targets` is already the
  // token's own reach.
  const indexHeld = results.flatMap(r => r.indexHeld.map(h => ({ spaceId: r.spaceId, type: h.type })));
  return { status: HTTP.OK, body: { scannedSpaces: results.length, scanned, pairs, indexHeld, failedSpaces } };
}
