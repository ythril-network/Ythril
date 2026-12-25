/**
 * The contradiction queue's acts (Q-364, Q-1042): list, dismiss, reopen, resolve and scan. The REST router (`api/contradictions.ts`) and the
 * MCP tools translate them; every parameter, refusal and right is decided here (`review-answer.ts`).
 *
 * Mirrors the duplicate queue deliberately: same space-scoping, same sticky-dismissal contract, same shapes. Where it differs is what a
 * candidate MEANS. A duplicate carries a similarity `score`; a contradiction carries a **basis** — `structured-field` (deterministic: the
 * records set the same single-valued property to different values, and the offending fields are listed) or `nli` (a model's opinion, with
 * its confidence). Resolution differs too. Duplicates merge; contradictions do not — two records that disagree are both real, and which one
 * is wrong is a judgement call. So `resolve` records HOW it was settled (`edited`, `linked`, `superseded`) and leaves the records to the
 * normal edit paths, except that `superseded` draws the `supersedes` edge and marks the loser.
 *
 * These acts take no space in their path: they walk every space the token can reach, and every walk names its area and rung at the call
 * (`Q-304`). A resolve, and a dismiss or reopen that undoes a claim, change KNOWLEDGE (an edge, a record's mark), so they also need
 * `knowledge: write` in the pair's space (Q-364): a resolve asks it in its lookup, unconditionally, since which writes a takeover undoes is
 * not known before the claim; a dismiss or reopen asks it in the update's own filter, so a token without it matches only a claim that
 * recorded no write, and a claim's record of what it wrote is never lost to a release that could not undo it.
 */
import { z } from 'zod';
import { spacesWhereTokenMay, holdsRung } from '../auth/reachable-spaces.js';
import { findWhereTokenMayActOn } from '../auth/find-where-token-may.js';
import { col, asFilter, asUpdate } from '../db/mongo.js';
import { pairContentHash } from '../brain/dupe-scanner.js';
import { scanSpace, SCAN_STEP } from '../brain/contradiction-scanner.js';
import { scanSpacesInRequest } from '../brain/scan-spaces-in-request.js';
import { nliConfigured } from '../brain/nli-client.js';
import { upsertEdge, deleteEdge, EdgeSchemaViolation } from '../brain/edges.js';
import { retireRecord, reinstateRecord, canBeRetired } from '../brain/retire-record.js';
import { RECORD_SUPERSEDED_FIELD } from '../brain/record-flag.js';
import { WriteConflict } from '../brain/write-plan/types.js';
import { COLLECTION } from '../brain/embed-record.js';
import { readStoredById } from '../db/read-by-id.js';
import { notFlaggedIfFile } from '../files/live-file-row.js';
import { storeFailureAnswer, type StoreFailureAnswer } from '../brain/store-failure.js';
import { isRefKind } from '../config/types-knowledge.js';
import type { ContradictionCandidateDoc, ContradictionChoice, ContradictionClaim, ContradictionResolveNote } from '../config/types.js';
import type { TokenRights } from '../config/rights-shape.js';
import { edgeIdFor } from '../brain/edge-id.js';
import { spaceCollection } from '../db/space-collection.js';
import { CHOSEN_VERSION_ROWS } from '../brain/chosen-versions.js';
import { pageMemberList, resolveListPaging } from '../brain/list-page.js';
import { defaultBudgetChars } from '../brain/result-budget.js';
import { type ReviewCaller, type ReviewAnswer, MAX_REVIEW_ID_LENGTH, writerOf, HTTP, REVIEW_LIST_DEFAULT_LIMIT, REVIEW_LIST_MAX_LIMIT, REVIEW_LIST_MAX_SKIP, REVIEW_LIST_CEILING, withSkipCap, mayReadAreaOf } from './review-answer.js';
import { refusalOfParse } from '../util/log.js';
import { unreachableSpaceAnswer } from './conflict-acts.js';

/**
 * The edge label a `superseded` resolution draws.
 *
 * Their vocabulary, not a new one — `supersedes` was already how this codebase described "this record overtook that one" in prose, and the
 * reviewer's alternative was to draw it by hand. A constant rather than a string literal because the client filters on it and a second
 * spelling would be invisible.
 */
export const SUPERSEDES_LABEL = 'supersedes';

const collectionFor = (spaceId: string) => col<ContradictionCandidateDoc>(spaceCollection(spaceId, 'contradictionCandidates'));

/** The door's not-found sentences: an unknown id and an id the token may not act on answer alike. */
const NOT_FOUND = 'Contradiction candidate not found';
const NOT_DISMISSED = 'Dismissed contradiction candidate not found';

/**
 * A candidate as listed. Its summaries and the `fields` it names (the two records' values) are KNOWLEDGE content, so they are shown only to a
 * token that may read knowledge in the candidate's space (M5): the queue itself is read at `dataQuality`.
 */
function toRecord(c: ContradictionCandidateDoc, showContent: boolean) {
  return {
    id: c._id,
    spaceId: c.spaceId,
    type: c.type,
    aId: c.aId,
    ...(showContent ? { aSummary: c.aSummary } : {}),
    bId: c.bId,
    ...(showContent ? { bSummary: c.bSummary } : {}),
    basis: c.basis,
    confidence: c.confidence,
    // Present only for a structured verdict — this is what lets the UI name the disagreement instead of just asserting one. The values are
    // the two records' own, KNOWLEDGE content, shown with the summaries (M5).
    ...(showContent && c.fields ? { fields: c.fields } : {}),
    // A confident verdict on the first page of a long record reads exactly like a confident verdict on the record, so the reviewer is
    // told which one they are looking at.
    ...(c.truncated ? { truncated: true } : {}),
    status: c.status,
    ...(c.resolution ? { resolution: c.resolution } : {}),
    // Who settled it and which record they judged stale. A resolution is a judgement between two real records, so the next reviewer
    // needs to know whether to ask, and whom — the audit log has the actor, but nobody reading the Review tab is reading the audit log.
    ...(c.resolvedBy ? { resolvedBy: c.resolvedBy } : {}),
    ...(c.supersededId ? { supersededId: c.supersededId } : {}),
    // What the resolve could not do as asked (`Q-442`): a reviewer reading the resolved list later sees the refused link too.
    ...(c.notes?.length ? { notes: c.notes } : {}),
    // A resolve that has claimed this pair and not closed it — in flight, or abandoned (L3). Without it the card looks open while every
    // other choice is refused `409`.
    ...(c.resolving ? { resolving: c.resolving } : {}),
    detectedAt: c.detectedAt,
    updatedAt: c.updatedAt,
  };
}

/** `GET /api/contradictions`'s parameters. `limit` and `skip` are integers in range, which a tool states; the act reads the value a door sends (`ListContradictionsInput`). */
export const ListContradictionsParams = z.object({
  status: z.unknown().optional(),
  space: z.string().max(MAX_REVIEW_ID_LENGTH).optional(),
  limit: z.number().int().min(1).max(REVIEW_LIST_MAX_LIMIT).optional(),
  skip: z.number().int().min(0).max(REVIEW_LIST_MAX_SKIP).optional(),
});

/** What the list act is given: `limit` and `skip` as a door has them (a number, or a query string's text), which the act reads. */
export type ListContradictionsInput = Omit<z.input<typeof ListContradictionsParams>, 'limit' | 'skip'> & { limit?: unknown; skip?: unknown };

/** The candidates of every space the token may read the queue of, or of the one it names (`403` when it may not read that one, M4). */
export async function listContradictionsAct(caller: ReviewCaller, params: ListContradictionsInput): Promise<ReviewAnswer> {
  // `limit` and `skip` arrive as sent: read by the one list rule (the sentence a caller has always read, a `limit` over the largest page held
  // to it), and then held to the schema's bounds, which are the ones a tool declares.
  const pageOptions = { defaultLimit: REVIEW_LIST_DEFAULT_LIMIT, maxLimit: REVIEW_LIST_MAX_LIMIT, budgetChars: defaultBudgetChars('rest') };
  const paging = resolveListPaging({ limit: params.limit, skip: params.skip }, pageOptions);
  if (!paging.ok) return { status: HTTP.BAD_REQUEST, body: { error: paging.error } };
  const parsed = ListContradictionsParams.safeParse({ ...params, limit: paging.limit, skip: paging.skip });
  if (!parsed.success) return { status: HTTP.BAD_REQUEST, body: refusalOfParse(parsed.error) };
  const statusRaw = parsed.data.status;
  const status = statusRaw === 'dismissed' || statusRaw === 'resolved' || statusRaw === 'all' ? statusRaw : 'open';
  const spaceFilter = parsed.data.space || undefined;
  const reachable = spacesWhereTokenMay(caller.rights, 'dataQuality', 'read');
  if (spaceFilter && !reachable.includes(spaceFilter)) return unreachableSpaceAnswer(spaceFilter);
  const spaces = spaceFilter ? [spaceFilter] : reachable;

  const q = (spaceId: string) => (status === 'all' ? { spaceId } : { spaceId, status });
  // Q-127: a page through the one list rule, never a list stopped at 500 with nothing saying so.
  const page = await pageMemberList<ContradictionCandidateDoc>({
    members: spaces,
    // Deterministic findings first (confidence 1), then the model's most confident. Within a tie the newest, so a reviewer meets fresh
    // disagreements rather than re-reading the same old ones.
    readMember: async (spaceId, limit, skip) => await collectionFor(spaceId).find(asFilter<ContradictionCandidateDoc>(q(spaceId)))
      .sort({ confidence: -1, detectedAt: -1 }).skip(skip).limit(limit).toArray() as ContradictionCandidateDoc[],
    countMember: spaceId => collectionFor(spaceId).countDocuments(asFilter<ContradictionCandidateDoc>(q(spaceId))),
    compare: (a, b) => (b.confidence - a.confidence) || b.detectedAt.localeCompare(a.detectedAt) || a._id.localeCompare(b._id),
    req: { limit: parsed.data.limit, skip: parsed.data.skip },
    page: pageOptions,
    ceiling: REVIEW_LIST_CEILING,
  });
  if (!page.ok) return { status: HTTP.BAD_REQUEST, body: { error: page.error } };
  const mayRead = mayReadAreaOf(caller, 'knowledge');
  // `nliConfigured` rides along because the client has to explain an EMPTY list, and it cannot tell "nothing disagrees" from "the judge
  // never ran" without knowing this. It is NOT "is detection running": the structured pass runs with no model at all.
  return { status: HTTP.OK, body: { contradictions: page.rows.map(c => toRecord(c, mayRead(c.spaceId))), ...withSkipCap(page.fields), nliConfigured: nliConfigured() } };
}

/** The parameters of dismiss and reopen: the candidate's id. */
export const ContradictionIdParams = z.object({ id: z.string().min(1).max(MAX_REVIEW_ID_LENGTH) });

/**
 * The update filter's clause for a release (Q-364, M1): a token without `knowledge: write` in the space matches only a candidate whose
 * claim recorded no write, because releasing a claim undoes what it wrote. Asked in the filter, never in a read before it, so a resolve
 * recording a write between the two cannot be released by a token that may not undo it.
 */
function releasableBy(rights: TokenRights | undefined, spaceId: string): Record<string, unknown> {
  const mayUndo = !!rights && holdsRung(rights, spaceId, 'knowledge', 'write');
  return mayUndo ? {} : { 'resolving.wrote': { $exists: false } };
}

/**
 * Dismiss: reviewed, not a real disagreement. Captures the pair's content fingerprint so a later re-embed, re-sync or index rebuild (which
 * bump seq without changing content) will NOT resurface it, while a real edit to either record will.
 *
 * A RESOLVED candidate is refused `409 alreadyResolved` (round 5): dismissing one left it `dismissed` with its resolution, its
 * `supersededId`, the edge and the mark all standing. The refusal is in the update's own filter (`status: {$ne: 'resolved'}`), not a read
 * before it, so a dismiss racing a resolve's close cannot land on the resolved document.
 */
export async function dismissContradictionAct(caller: ReviewCaller, params: z.input<typeof ContradictionIdParams>): Promise<ReviewAnswer> {
  const parsed = ContradictionIdParams.safeParse(params);
  if (!parsed.success) return { status: HTTP.NOT_FOUND, body: { error: NOT_FOUND } };
  const { id } = parsed.data;
  // Every space where the token writes the queue and the id is stored, as a reopen walks them (an id may live in two spaces, and a refusal in
  // the first, a resolved candidate or a claim the token may not undo, must not hide a second where it may dismiss). A refusal is answered
  // only once no space dismissed: `409` when a candidate it met was resolved, else `404`.
  let resolved: { resolution?: string } | null = null;
  for (const spaceId of spacesWhereTokenMay(caller.rights, 'dataQuality', 'write')) {
    const coll = collectionFor(spaceId);
    const doc = await coll.findOne(asFilter<ContradictionCandidateDoc>({ _id: id }));
    if (!doc) continue;
    const dismissedContentHash = await pairContentHash(spaceId, doc.type, doc.aId, doc.bId);
    const released = await coll.findOneAndUpdate(
      asFilter<ContradictionCandidateDoc>({ _id: id, status: { $ne: 'resolved' }, ...releasableBy(caller.rights, spaceId) }),
      // A dismiss releases a resolve's claim (L3): the pair is judged no disagreement, so no choice about it stands, and what the claim
      // recorded it wrote is undone.
      asUpdate<ContradictionCandidateDoc>({ $set: { status: 'dismissed', dismissedContentHash, updatedAt: new Date().toISOString() }, $unset: { resolving: '' } }),
      { returnDocument: 'before' },
    ) as ContradictionCandidateDoc | null;
    if (released) {
      if (released.status !== 'dismissed') caller.onActed?.(spaceId);
      const notes = await releaseClaim(caller, spaceId, released);
      return { status: HTTP.OK, body: { status: 'dismissed', ...(notes.length > 0 ? { notes } : {}) } };
    }
    const now = await coll.findOne(asFilter<ContradictionCandidateDoc>({ _id: id }), { projection: { status: 1, resolution: 1 } });
    if (now?.status === 'resolved') resolved ??= { resolution: now.resolution };
  }
  if (resolved) {
    return { status: HTTP.CONFLICT, body: {
      error: `this contradiction is already resolved (as '${resolved.resolution}'); a resolved finding cannot be dismissed`,
      code: 'alreadyResolved', retryable: false, resolution: resolved.resolution,
    } };
  }
  return { status: HTTP.NOT_FOUND, body: { error: NOT_FOUND } };
}

/**
 * Reopen: bring a dismissed pair back onto the review list. Only matches a currently dismissed pair: reopening an open or resolved one is a
 * `404`, not a silent no-op.
 */
export async function reopenContradictionAct(caller: ReviewCaller, params: z.input<typeof ContradictionIdParams>): Promise<ReviewAnswer> {
  const parsed = ContradictionIdParams.safeParse(params);
  if (!parsed.success) return { status: HTTP.NOT_FOUND, body: { error: NOT_DISMISSED } };
  const { id } = parsed.data;
  for (const spaceId of spacesWhereTokenMay(caller.rights, 'dataQuality', 'write')) {
    const released = await collectionFor(spaceId).findOneAndUpdate(
      asFilter<ContradictionCandidateDoc>({ _id: id, status: 'dismissed', ...releasableBy(caller.rights, spaceId) }),
      // A reopen releases any claim too (L3): the pair comes back to be judged afresh, and what the claim wrote is undone.
      asUpdate<ContradictionCandidateDoc>({ $set: { status: 'open', updatedAt: new Date().toISOString() }, $unset: { dismissedContentHash: '', resolving: '' } }),
      { returnDocument: 'before' },
    ) as ContradictionCandidateDoc | null;
    if (released) {
      caller.onActed?.(spaceId);
      const notes = await releaseClaim(caller, spaceId, released);
      return { status: HTTP.OK, body: { status: 'open', ...(notes.length > 0 ? { notes } : {}) } };
    }
  }
  return { status: HTTP.NOT_FOUND, body: { error: NOT_DISMISSED } };
}

/** `POST /api/contradictions/:id/resolve`'s parameters: the candidate, the resolution, and the side kept, which only `superseded` takes. */
export const ResolveContradictionParams = z.object({
  id: z.string().min(1).max(MAX_REVIEW_ID_LENGTH),
  resolution: z.enum(['edited', 'linked', 'superseded'], { error: "resolution must be 'edited', 'linked' or 'superseded'" }),
  winner: z.enum(['a', 'b'], { error: "resolution 'superseded' requires winner: 'a' or 'b'" }).optional(),
}).superRefine((v, ctx) => {
  // A winner is meaningless without `superseded`, and REQUIRED with it. Refused rather than defaulted: guessing which record a reviewer
  // meant to keep is the one mistake this act must never make.
  if (v.resolution === 'superseded' && v.winner === undefined) ctx.addIssue({ code: 'custom', message: "resolution 'superseded' requires winner: 'a' or 'b'", path: ['winner'] });
  if (v.resolution !== 'superseded' && v.winner !== undefined) ctx.addIssue({ code: 'custom', message: "`winner` applies only to resolution 'superseded'", path: ['winner'] });
});

/**
 * Resolve: record how a human settled the disagreement (`edited`, `linked`), or keep one side (`superseded`): name the loser on the
 * finding, mark the loser itself, and draw the `supersedes` edge. **Nothing is deleted or absorbed**: that is the line between this and a
 * duplicate merge.
 *
 * The judgement is kept, and a resolve converges (`Q-442`). The steps are: read the pair, CLAIM the candidate for this choice, draw the
 * edge, mark the loser, close.
 *  - A link the space's rules refuse does not undo the judgement (D-25): the loser is still marked, the candidate closed, and the answer
 *    says `linkRefused`.
 *  - A record of the pair that is gone skips the link and says which (`winnerGone`, `loserGone`).
 *  - The claim is written before the first effect, under a status guard: a second resolve with a DIFFERENT choice is refused
 *    `409 resolvedOtherwise` before it writes anything. The SAME choice converges.
 *  - A store failure part-way is a `503` that says what was written (`written: {edge, markedRecord, closed}`).
 *  - The claim records what it writes, as it writes it (`resolving.wrote`), so a claim taken over as stale or released by a dismiss or
 *    reopen is undone EXACTLY, and the undo is said (`oppositeChoiceUndone`).
 *
 * Found only where the token holds `dataQuality: write` AND `knowledge: write` (Q-364), whatever the resolution: any choice that takes
 * over a stale claim undoes knowledge writes, and the claim's state is not known before the lookup.
 */
export async function resolveContradictionAct(caller: ReviewCaller, params: z.input<typeof ResolveContradictionParams>): Promise<ReviewAnswer> {
  const parsed = ResolveContradictionParams.safeParse(params);
  if (!parsed.success) return { status: HTTP.BAD_REQUEST, body: refusalOfParse(parsed.error) };
  const { id, resolution, winner } = parsed.data;
  const choice: ContradictionChoice = resolution === 'superseded' ? { resolution, winner: winner! } : { resolution };
  const found = await findWhereTokenMayActOn<ContradictionCandidateDoc>(caller.rights, 'dataQuality', 'write', 'knowledge', 'write', 'contradictionCandidates', id);
  if (!found) return { status: HTTP.NOT_FOUND, body: { error: NOT_FOUND } };
  return resolveCandidate(caller, found.doc, found.spaceId, choice);
}

const RESOLVE_WHERE = 'POST /api/contradictions/:id/resolve';

/** What one claim recorded it was about to write: the edge it drew, the record it marked. */
type ClaimWrote = NonNullable<ContradictionClaim['wrote']>;

/**
 * What a resolve has written so far: the `503` for a failure part-way carries it, so a caller knows what its retry finishes. `undone` —
 * present only when something was — is what this request undid of an abandoned claim's writes, or of its own after losing its claim.
 */
interface Written { edge: boolean; markedRecord: boolean; closed: boolean; undone?: Undone }

/** This request's claim was taken over by another choice, or released, between two of its writes. */
class ClaimLost extends Error {}

/**
 * How old a claim must be before another choice may take it over (L3). A resolve is a handful of writes, each bounded by the store's own
 * deadline, so a claim this old belongs to a request that crashed or a `503` nobody retried — not one in flight. Ten minutes rather than the
 * write bound itself, because taking over a claim that IS in flight is the race the claim exists to prevent; and a slow resolver that is
 * overtaken all the same stops at its next write and undoes its own.
 */
export const RESOLVE_CLAIM_STALE_MS = 10 * 60_000;

/**
 * The candidates this choice may claim: one nobody has claimed, one already claimed by the SAME choice, or one whose claim is older than
 * {@link RESOLVE_CLAIM_STALE_MS}. Never a resolved one: a resolved candidate is answered from what it recorded (`sameResolved`) and gets
 * no claim, which a crash would otherwise leave on it for good.
 */
function claimableBy(id: string, choice: ContradictionChoice): Record<string, unknown> {
  const staleBefore = new Date(Date.now() - RESOLVE_CLAIM_STALE_MS).toISOString();
  return {
    _id: id,
    status: { $ne: 'resolved' },
    $or: [
      { resolving: { $exists: false } },
      sameClaim(choice),
      // `$not: {$gte}` also takes a claim with no time on it, which only an unreleased build wrote.
      { 'resolving.at': { $not: { $gte: staleBefore } } },
    ],
  };
}

/** The candidate's claim is this choice. `null` matches an absent winner, which is how `edited` and `linked` are stored. */
const sameClaim = (choice: ContradictionChoice) => ({ 'resolving.resolution': choice.resolution, 'resolving.winner': choice.winner ?? null });
const isSameChoice = (claim: ContradictionChoice | undefined, choice: ContradictionChoice) =>
  claim !== undefined && claim.resolution === choice.resolution && (claim.winner ?? null) === (choice.winner ?? null);

/** The candidate is already closed by this choice: its resolution, and for `superseded` the same loser. */
const sameResolved = (choice: ContradictionChoice, loserId: string | undefined) =>
  ({ status: 'resolved', resolution: choice.resolution, supersededId: loserId ?? null });

/**
 * Undo exactly what a claim recorded: delete the edge it drew, lift the mark it set — through the writers, so each travels and is audited,
 * carrying the caller's token id and label to the webhooks. Nothing a claim did not record is ever deleted or lifted. Returns what was
 * undone, or `undefined` when nothing was.
 *
 * **A recorded mark another pair has since come to depend on stays** (`markKept`): when a `supersedes` edge other than the claim's own
 * points at the record, or another resolved candidate names it as its loser, that pair relies on the mark.
 *
 * Idempotent, and writes nothing it need not — which is what lets a takeover run it twice (`resolveCandidate`, before its close).
 */
async function undoClaim(
  caller: ReviewCaller, spaceId: string, candidate: Pick<ContradictionCandidateDoc, '_id' | 'type'>, wrote: ClaimWrote | undefined,
): Promise<Undone | undefined> {
  if (!wrote) return undefined;
  const undone: Undone = {};
  if (wrote.edgeId && await deleteEdge(spaceId, wrote.edgeId, writerOf(caller))) undone.edgeId = wrote.edgeId;
  const markedId = wrote.markedId;
  if (markedId && canBeRetired(candidate.type)) {
    const marked = await col<{ _id: string; superseded?: boolean }>(spaceCollection(spaceId, COLLECTION[candidate.type]))
      .findOne(asFilter<{ _id: string }>({ _id: markedId, [RECORD_SUPERSEDED_FIELD]: true, ...notFlaggedIfFile(candidate.type) }), { projection: { _id: 1 } });
    if (marked) {
      const edgeInto = await col<{ _id: string }>(spaceCollection(spaceId, 'edges')).findOne(asFilter<{ _id: string }>({
        to: markedId, label: SUPERSEDES_LABEL, ...(wrote.edgeId ? { _id: { $ne: wrote.edgeId } } : {}),
        // A fork of a supersedes edge is an unchosen version of one, not another edge into the record: it must not keep the mark (Q-624).
        ...CHOSEN_VERSION_ROWS,
      }), { projection: { _id: 1 } });
      const pairOn = edgeInto ? null : await collectionFor(spaceId).findOne(asFilter<ContradictionCandidateDoc>({
        _id: { $ne: candidate._id }, status: 'resolved', supersededId: markedId,
      }), { projection: { _id: 1 } });
      if (edgeInto || pairOn) undone.markKept = markedId;
      else if (await reinstateRecord(spaceId, candidate.type, markedId, writerOf(caller))) undone.markedId = markedId;
    }
  }
  return undone.edgeId || undone.markedId || undone.markKept ? undone : undefined;
}

/** What an undo did: the edge deleted, the mark lifted, or the mark KEPT because another pair depends on it. */
type Undone = ClaimWrote & { markKept?: string };

/** Fold a second run of the undo into the first: whatever either took back. */
const undoneEither = (a: Undone | undefined, b: Undone | undefined): Undone | undefined => (a || b ? { ...a, ...b } : undefined);

/**
 * The undo of an unfinished resolve, as notes — one code per thing that is TRUE, because a client says each code in its own words and
 * those words must hold in every case the code is sent (round 5):
 *   `oppositeChoiceUndone`  something it wrote was taken back (its edge deleted, its mark lifted — `detail` says which);
 *   `markKept`              a mark it set was KEPT, because another resolved pair relies on it.
 */
function undoneNotes(undone: Undone | undefined): ContradictionResolveNote[] {
  if (!undone) return [];
  const took = [
    undone.edgeId ? `its edge '${undone.edgeId}' was deleted` : '',
    undone.markedId ? `the mark on '${undone.markedId}' was lifted` : '',
  ].filter(Boolean);
  return [
    ...(took.length > 0 ? [{ code: 'oppositeChoiceUndone' as const, detail: `an unfinished resolve of this pair was undone first: ${took.join(' and ')}` }] : []),
    ...(undone.markKept ? [{ code: 'markKept' as const,
      detail: `an unfinished resolve of this pair had marked '${undone.markKept}'; the mark was kept, because another pair's resolve depends on it` }] : []),
  ];
}

/** Refuse a resolve whose choice differs from the one the candidate is already resolving or resolved by: `409 resolvedOtherwise`. */
async function resolvedOtherwiseAnswer(spaceId: string, id: string, written?: Written): Promise<ReviewAnswer> {
  const now = await collectionFor(spaceId).findOne(asFilter<ContradictionCandidateDoc>({ _id: id }));
  if (!now) return { status: HTTP.NOT_FOUND, body: { error: NOT_FOUND } };
  const taken = now.resolving ?? { resolution: now.resolution, ...(now.supersededId ? { winner: now.supersededId === now.aId ? 'b' : 'a' } : {}) };
  return { status: HTTP.CONFLICT, body: {
    error: `this contradiction is already ${now.resolving ? 'being resolved' : 'resolved'} otherwise (as '${taken.resolution}'`
      + `${taken.winner ? `, keeping ${taken.winner}` : ''}); `
      + (written ? 'what this request wrote, and undid, is in `written`' : 'nothing was written by this request'),
    code: 'resolvedOtherwise', retryable: false, resolution: taken.resolution,
    ...(taken.winner ? { winner: taken.winner } : {}),
    ...(written ? { written } : {}),
  } };
}

/**
 * The answer to a failure on the store's side part-way through a resolve: the store's own answer (status, `Retry-After`, body) with
 * `written` added. A `WriteConflict` — another write kept moving a record — is the same condition for this caller: nothing it did was wrong
 * and a retry converges. Anything else is not answered here (`null`), and is thrown on to the door's failure answer.
 */
function partWayFailureAnswer(err: unknown, written: Written): ReviewAnswer | null {
  const answer: StoreFailureAnswer | null = storeFailureAnswer(err, RESOLVE_WHERE)
    ?? (err instanceof WriteConflict ? { status: 503, retryAfterSeconds: 5, body: { error: err.message, retryable: true } } : null);
  if (!answer) return null;
  return {
    status: answer.status, body: { ...answer.body, written },
    ...(answer.retryAfterSeconds !== undefined ? { headers: { 'Retry-After': String(answer.retryAfterSeconds) } } : {}),
  };
}

/** The refused link, as a note: the label it carried and the rules that refused it, in the validator's words. */
export function linkRefusedNote(err: EdgeSchemaViolation): ContradictionResolveNote {
  // The rows the refusal names, in the verdict's own cut (`refusing`, `refusingPreExisting`: in `warn` and `off` only the every-mode rows), the lists
  // `check.message` is built from: never `introduced` and `all`, which name rows this space does not refuse.
  const rules = [...new Set(err.check.refusing.concat(err.check.refusingPreExisting).map(v => v.field))];
  return {
    code: 'linkRefused', label: SUPERSEDES_LABEL, rule: rules.join(', '),
    detail: `no edge drawn: the space's edge schema refused '${SUPERSEDES_LABEL}' (${err.check.message}); the decision was kept and the record marked`,
  };
}

/** The pair's ends as stored: whether each exists and carries the mark. A soft-deleted file's row is gone for this question. */
type Stored = Map<string, { _id: string; superseded?: boolean }>;

/** A resolve whose candidate is already resolved by the same choice: answered from what it recorded, writing nothing. */
async function alreadyResolvedAnswer(
  spaceId: string, now: ContradictionCandidateDoc, choice: ContradictionChoice, stored: Stored, edgeId: string | undefined,
): Promise<ReviewAnswer> {
  const superseding = choice.resolution === 'superseded';
  const e = edgeId ? await col<{ _id: string; from: string; to: string; label: string }>(spaceCollection(spaceId, 'edges'))
    .findOne(asFilter<{ _id: string }>({ _id: edgeId }), { projection: { _id: 1, from: 1, to: 1, label: 1 } }) : null;
  const notes = now.notes ?? [];
  return { status: HTTP.OK, body: {
    status: 'resolved', resolution: choice.resolution,
    ...(now.resolvedBy ? { resolvedBy: now.resolvedBy } : {}),
    ...(now.supersededId ? { supersededId: now.supersededId } : {}),
    ...(e ? { edge: { id: e._id, from: e.from, to: e.to, label: e.label } } : {}),
    ...(superseding ? { markedRecord: stored.get(now.supersededId ?? '')?.superseded === true } : {}),
    notes,
    ...(notes.length > 0 ? { note: notes.map(n => n.detail).join('; ') } : {}),
  } };
}

async function resolveCandidate(
  caller: ReviewCaller, doc: ContradictionCandidateDoc, spaceId: string, choice: ContradictionChoice,
): Promise<ReviewAnswer> {
  const coll = collectionFor(spaceId);
  const superseding = choice.resolution === 'superseded';
  const winnerId = choice.winner === 'a' ? doc.aId : doc.bId;
  const loserId = choice.winner === 'a' ? doc.bId : doc.aId;
  // The edge's id is its identity (`edgeIdFor`), so it is known — and recorded on the claim — before it is drawn.
  const kind = isRefKind(doc.type) && doc.type !== 'entity' ? doc.type : undefined;
  const edgeId = superseding && isRefKind(doc.type) ? edgeIdFor(winnerId, loserId, SUPERSEDES_LABEL, kind, kind) : undefined;

  // 1. The pair as stored now: whether each end exists, and whether the loser already carries the mark.
  const readPair = (): Promise<Stored> => readStoredById<{ _id: string; superseded?: boolean }>(spaceCollection(spaceId, COLLECTION[doc.type]),
    [winnerId, loserId], { [RECORD_SUPERSEDED_FIELD]: 1 }, { filter: notFlaggedIfFile(doc.type) });
  const stored: Stored = superseding ? await readPair() : new Map();

  // 2. The claim, before the first effect: a different choice is refused here, having written nothing. The candidate as it was BEFORE the
  //    claim says whether this took over another choice's abandoned claim, and what that claim recorded. The claim's fields are set one by
  //    one, never `resolving` whole: a same-choice re-claim must keep what the earlier claim recorded (`wrote`) on the claim at every moment,
  //    or a dismiss in between would find nothing to undo and orphan a crashed request's edge and mark (N1). A takeover clears the old
  //    `wrote` itself, after undoing it.
  const at = new Date().toISOString();
  const before = await coll.findOneAndUpdate(
    asFilter<ContradictionCandidateDoc>(claimableBy(doc._id, choice)),
    asUpdate<ContradictionCandidateDoc>({
      $set: { 'resolving.resolution': choice.resolution, 'resolving.at': at, updatedAt: at, ...(choice.winner ? { 'resolving.winner': choice.winner } : {}) },
      ...(choice.winner ? {} : { $unset: { 'resolving.winner': '' } }),
    }),
    { returnDocument: 'before' },
  ) as ContradictionCandidateDoc | null;
  if (!before) {
    // The candidate as it is now: already resolved by this choice → 200 from its record; anything else → 409.
    const now = await coll.findOne(asFilter<ContradictionCandidateDoc>({ _id: doc._id, ...sameResolved(choice, superseding ? loserId : undefined) }));
    return now ? alreadyResolvedAnswer(spaceId, now, choice, stored, edgeId) : resolvedOtherwiseAnswer(spaceId, doc._id);
  }

  const written: Written = { edge: false, markedRecord: false, closed: false };
  const notes: ContradictionResolveNote[] = [];
  /** What THIS request recorded and wrote, which it undoes itself if it loses its claim. */
  const mine: ClaimWrote = {};
  /** Record `entry` on the claim, under it: the effect after this lands only while this request still holds the claim. */
  const record = async (entry: ClaimWrote): Promise<void> => {
    const r = await coll.updateOne(asFilter<ContradictionCandidateDoc>({ _id: doc._id, ...sameClaim(choice) }),
      asUpdate<ContradictionCandidateDoc>({ $set: Object.fromEntries(Object.entries(entry).map(([k, v]) => [`resolving.wrote.${k}`, v])) }));
    if (r.matchedCount === 0) throw new ClaimLost();
  };
  let edge: { id: string; from: string; to: string; label: string } | null = null;
  try {
    // The same choice's earlier claim (a retry, or a second request at once) needs nothing: what it recorded stayed on the claim, so a
    // later takeover still undoes all of it.
    const prior = before.resolving;
    const tookOver = prior !== undefined && !isSameChoice(prior, choice);
    if (tookOver) {
      // 2b. Another choice's claim, stale: undo exactly what it recorded, say so, and only then drop its record from the claim.
      written.undone = await undoClaim(caller, spaceId, doc, prior.wrote);
      const r = await coll.updateOne(asFilter<ContradictionCandidateDoc>({ _id: doc._id, ...sameClaim(choice) }),
        asUpdate<ContradictionCandidateDoc>({ $unset: { 'resolving.wrote': '' } }));
      if (r.matchedCount === 0) throw new ClaimLost();
    }

    if (superseding) {
      // Re-read after an undo: the record the abandoned claim marked may be the one this choice keeps.
      const now = written.undone?.markedId ? await readPair() : stored;
      const winner = now.get(winnerId);
      const loser = now.get(loserId);
      if (!winner) notes.push({ code: 'winnerGone', detail: `no edge drawn: the record kept, '${winnerId}', no longer exists` });
      if (!loser) notes.push({ code: 'loserGone', detail: `nothing marked and no edge drawn: the record judged stale, '${loserId}', no longer exists` });

      /*
       * 3. The edge. from → to reads "winner supersedes loser", keyed on (from, to, label), so resolving the same choice again lands on the
       * same edge. An edge that is already there is reported and not written again, and only an edge this request draws is recorded as the
       * claim's. DRAWN FOR EVERY PAIR KIND SINCE 5.0; an EDGE pair keeps the judgement and says why there is no link (`edgePairUnlinkable`).
       * Only the writer's own refusal is caught: a store failure, a lost race (`WriteConflict`) or a held space is not a refusal.
       */
      if (winner && loser) {
        if (edgeId) {
          const edges = col<{ _id: string; from: string; to: string; label: string }>(spaceCollection(spaceId, 'edges'));
          // The edge THIS claim draws is the subject under its derived id, never a fork row (`CHOSEN_VERSION_ROWS`, Q-624).
          const there = await edges.findOne(asFilter<{ _id: string }>({ _id: edgeId, ...CHOSEN_VERSION_ROWS }), { projection: { _id: 1, from: 1, to: 1, label: 1 } });
          if (there) {
            edge = { id: there._id, from: there.from, to: there.to, label: there.label };
            written.edge = true;
          } else {
            await record({ edgeId });
            mine.edgeId = edgeId;
            try {
              const e = await upsertEdge(spaceId, winnerId, loserId, SUPERSEDES_LABEL,
                undefined, undefined, undefined, undefined, undefined, writerOf(caller),
                undefined, { fromKind: kind, toKind: kind });
              edge = { id: e._id, from: e.from, to: e.to, label: e.label };
              written.edge = true;
            } catch (err) {
              if (!(err instanceof EdgeSchemaViolation)) throw err;
              notes.push(linkRefusedNote(err));
              // Nothing was drawn, so nothing is this claim's to delete: an edge of that id drawn by hand afterwards must not be taken by a
              // later undo of this claim (N2).
              await coll.updateOne(asFilter<ContradictionCandidateDoc>({ _id: doc._id, ...sameClaim(choice) }),
                asUpdate<ContradictionCandidateDoc>({ $unset: { 'resolving.wrote.edgeId': '' } }));
              delete mine.edgeId;
            }
          }
        } else {
          notes.push({ code: 'edgePairUnlinkable', detail: `no edge drawn: an edge cannot be the endpoint of an edge, and this pair is of type '${doc.type}'` });
        }
      }

      /*
       * 4. THE MARK GOES ON THE RECORD (`Q-35`). `supersededId` names the loser on the CANDIDATE, which no retrieval path reads. The loser
       * keeps its vector and keeps ranking — see `RECORD_SUPERSEDED_FIELD`. A loser already marked is not written again, and not recorded:
       * the mark is not this request's to take back.
       */
      if (loser && canBeRetired(doc.type)) {
        if (loser.superseded === true) written.markedRecord = true;
        else {
          await record({ markedId: loserId });
          mine.markedId = loserId;
          written.markedRecord = await retireRecord(spaceId, doc.type, loserId, writerOf(caller));
        }
      }
    }

    /*
     * 4b. A takeover runs the abandoned claim's undo once more, just before it closes: the overtaken request may still have been alive, past
     * its last check, and landed an effect after the first undo. The undo is idempotent and writes only what is there.
     *
     * The windows this does NOT close, stated rather than hidden:
     *  - a dismiss or reopen undoes once, with no second pass: an effect the released request lands after that undo stays until that
     *    request's next check fails and it undoes its own — or for good, if it crashes in between;
     *  - the existence read and the write are not one step: an edge or a mark set by hand between this request reading "not there" and
     *    writing it is recorded as this claim's, and a later undo of the claim takes it.
     */
    if (tookOver) written.undone = undoneEither(written.undone, await undoClaim(caller, spaceId, doc, prior.wrote));
    notes.unshift(...undoneNotes(written.undone));

    // 5. Close, under the claim: a candidate whose claim was taken over since is not closed by this request. A candidate another request
    //    of the SAME choice closed first is closed again, idempotently: that race is not a conflict (L2).
    const set: Partial<ContradictionCandidateDoc> = {
      status: 'resolved', resolution: choice.resolution, updatedAt: new Date().toISOString(),
      ...(superseding ? { supersededId: loserId } : {}),
      ...(notes.length > 0 ? { notes } : {}),
    };
    // The token's NAME, never the token. Absent when the token is unnamed rather than stored as ''.
    if (caller.tokenLabel) set.resolvedBy = caller.tokenLabel;
    const closed = await coll.updateOne(
      asFilter<ContradictionCandidateDoc>({ _id: doc._id, $or: [sameClaim(choice), sameResolved(choice, superseding ? loserId : undefined)] }),
      asUpdate<ContradictionCandidateDoc>({ $set: set, $unset: { resolving: '', ...(notes.length > 0 ? {} : { notes: '' }) } }),
    );
    if (closed.matchedCount === 0) throw new ClaimLost();
    written.closed = true;
    // Here and not at the answer: the same choice sent again is answered `200` too, and settles nothing.
    caller.onActed?.(spaceId);

    return { status: HTTP.OK, body: {
      status: 'resolved', resolution: choice.resolution,
      ...(set.resolvedBy ? { resolvedBy: set.resolvedBy } : {}),
      ...(set.supersededId ? { supersededId: set.supersededId } : {}),
      ...(edge ? { edge } : {}),
      // Whether the LOSER itself carries the mark. Reported rather than assumed (`Q-35`).
      ...(superseding ? { markedRecord: written.markedRecord } : {}),
      notes,
      ...(written.undone ? { written } : {}),
      // The notes' sentences as one string, for a client older than `notes`.
      ...(notes.length > 0 ? { note: notes.map(n => n.detail).join('; ') } : {}),
    } };
  } catch (err) {
    if (err instanceof ClaimLost) {
      // Closed by the same choice meanwhile: what this request wrote is that choice's too, and stays.
      const sameNow = await coll.findOne(asFilter<ContradictionCandidateDoc>({ _id: doc._id, ...sameResolved(choice, superseding ? loserId : undefined) }));
      if (sameNow) return alreadyResolvedAnswer(spaceId, sameNow, choice, stored, edgeId);
      // Taken over by another choice, or released: take back what this request wrote, so its judgement is not left beside the standing
      // one, and say what it wrote and undid.
      const undone = await undoClaim(caller, spaceId, doc, mine);
      if (undone) written.undone = undone;
      return resolvedOtherwiseAnswer(spaceId, doc._id, written);
    }
    const partWay = partWayFailureAnswer(err, written);
    if (partWay) return partWay;
    throw err;
  }
}

/**
 * Release a candidate's claim and undo exactly what it recorded (dismiss, reopen): the claim is taken off atomically FIRST, so a resolver
 * still holding it stops at its next write and undoes its own, and two releases cannot both undo. The release matched only if the caller
 * may undo what the claim wrote (`releasableBy`). Returns the note saying what was undone, if anything.
 */
async function releaseClaim(caller: ReviewCaller, spaceId: string, released: ContradictionCandidateDoc | null): Promise<ContradictionResolveNote[]> {
  const undone = released?.resolving ? await undoClaim(caller, spaceId, released, released.resolving.wrote) : undefined;
  return undoneNotes(undone);
}

/** `POST /api/contradictions/scan`'s parameters: the one space to scan, else every space the token may write the queue of. */
export const ScanContradictionsParams = z.object({ space: z.string().max(MAX_REVIEW_ID_LENGTH).optional() });

/**
 * Run the sweep now instead of waiting for the schedule. A model-spending operation over whole spaces; its doors ask a second factor where
 * the instance requires one. A space that fails is named in `failedSpaces` and the rest are still scanned; a store that is not answering
 * ends the request (thrown).
 */
export async function scanContradictionsAct(caller: ReviewCaller, params: z.input<typeof ScanContradictionsParams>): Promise<ReviewAnswer> {
  const parsed = ScanContradictionsParams.safeParse(params);
  if (!parsed.success) return { status: HTTP.BAD_REQUEST, body: refusalOfParse(parsed.error) };
  const spaceFilter = parsed.data.space || undefined;
  const spaces = spacesWhereTokenMay(caller.rights, 'dataQuality', 'write').filter(id => !spaceFilter || id === spaceFilter);
  let scanned = 0, found = 0, nliStalled = false, judgedPairs = 0, modelCalls = 0, budgetExhausted = false;
  const { results, failedSpaces } = await scanSpacesInRequest(SCAN_STEP, spaces, (spaceId) => scanSpace(spaceId));
  // Built from the spaces the scan covered, which are the token's own: a token that cannot scan a space is never told that space's index
  // is not ready.
  const indexHeld: Array<{ spaceId: string; type: string; pass: string }> = [];
  for (const r of results) {
    scanned += r.scanned; found += r.found; judgedPairs += r.judgedPairs; modelCalls += r.modelCalls;
    nliStalled = nliStalled || r.nliStalled;
    budgetExhausted = budgetExhausted || r.budgetExhausted;
    for (const h of r.indexHeld) indexHeld.push({ spaceId: r.spaceId, type: h.type, pass: h.pass });
  }
  // Three different reasons the list may be incomplete, and they are NOT interchangeable:
  //   nliStalled       the judge was unreachable — nothing was settled, the cursor is parked.
  //   indexHeld        a type's neighbour search ran over an index that was not ready — its position was kept, so what the scan looked at
  //                    is PART of the records, and the next run reads the rest once the index serves.
  //   budgetExhausted  the pair budget ran out — what was judged IS settled; the next run continues.
  // Two counts, because they answer different questions: `judgedPairs` is what the sweep SETTLED, `modelCalls` is what it SPENT.
  return { status: HTTP.OK, body: { scannedSpaces: results.length, scanned, found, judgedPairs, modelCalls, nliStalled, indexHeld, budgetExhausted, failedSpaces } };
}
